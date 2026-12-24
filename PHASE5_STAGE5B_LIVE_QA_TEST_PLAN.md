# Infinity Phase 5 — Stage 5B Live Staging QA Test Plan (Final)

**Workspace:** `D:\infinite`  
**Target Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production Environment:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Status:** **`READY FOR EXPLICIT LIVE-QA AUTHORIZATION`**

---

## 1. Separation of Read-Only Checks vs. Live-QA Mutations

### 1.1 Read-Only Preflight & Baseline Snapshots (No Mutation)
1. **Identity & Infrastructure:** Verify `supabase/.temp/project-ref` == `ddqmuztidkjnbfafmifh`, `15/15` migrations (`20261221222000` latest), `5` ACTIVE Edge Functions (`verify_jwt = true`), `pg_cron` (`1.6.4`), `pg_net` (`0.20.4`), `supabase_vault` (`0.3.2`), Vault `reel_cleanup_cron_jwt` metadata, and `2` active `*/5 * * * *` cron jobs.
2. **Stale / Orphaned / Pending State Checks:**
   - `public.reel_upload_sessions`: `0` rows in `status IN ('reserved', 'verified', 'publishing', 'cleanup_pending')` for the QA accounts.
   - `public.reels`: record baseline row count; `0` active rows tagged with the new `qaRunId` (`caption LIKE '%[qaRunId]%'`).
   - `public.published_reel_cleanup_items`: `0` unresolved rows (`status IN ('pending', 'processing', 'failed')`).
   - `public.media_privacy_migrations`: `0` unresolved rows (`status <> 'completed'`) for the QA accounts (historical `'completed'` rows allowed).
   - `public.media_privacy_cleanup_items`: `0` unresolved rows (`status IN ('pending', 'processing', 'failed')`).
3. **Before-QA Account & Quota Snapshot:**
   - Capture `id`, `username`, `is_private`, `account_status`, `reels_count` for `qa_public_a@example.com`, `qa_public_b@example.com`, `qa_private_c@example.com`, `qa_suspended_d@example.com`, and `Amit_prerna`.
   - Capture `private.rate_limits` rows on the current UTC day for all four QA accounts across:
     - `reel_finalized_count`
     - `reel_temp_upload_bytes`
     - `reel_upload_attempts`
     - `reel_upload_bytes`

### 1.2 Stop Conditions (Abort Immediately Without Mutation)
- `supabase/.temp/project-ref` != `ddqmuztidkjnbfafmifh` or any Production reference detected.
- Unresolved `media_privacy_migrations` (`status <> 'completed'`), stuck `publishing`/`cleanup_pending` sessions, or unresolved cleanup items exist before QA starts.
- Any QA account ownership mismatch (`Amit_prerna` ever targeted or modified) or pre-existing quota inconsistency.

### 1.3 Live-QA Run Isolation Identifier & Supported Tagging
- Generate a unique `qaRunId` (`qa5b_<YYYYMMDDHHMMSS>_<4hex>`).
- Verified `public.reels` schema (`20261220162000_phase5_reels_database_and_storage_foundation.sql:99-138`): `public.reels` has `id`, `user_id`, `caption`, `idempotency_key` (`uidx_reels_user_idempotency`), `storage_bucket`, `object_path`, `thumbnail_bucket`, `thumbnail_path`.
- Tag every QA Reel `caption` with `[<qaRunId>]` and record every `(session_id, reel_id, idempotency_key, object_path, thumbnail_path)` in an in-memory/TEMP run manifest so cleanup targets **only** the current `qaRunId`.

---

## 2. Required QA Accounts & Media Fixtures

- **QA Accounts (Staging only):** `qa_public_a@example.com` (public), `qa_public_b@example.com` (public), `qa_private_c@example.com` (private/follower-gated checks), `qa_suspended_d@example.com` (suspended). `Amit_prerna` remains **strictly untouched**.
- **Synthetic Local Fixtures (Generated in `%TEMP%`, deleted after QA):**
  1. Valid MP4 `<= 6 MiB` (`<= 60s`, `avc1`, `1080x1920`).
  2. Valid MP4 `> 6 MiB` (`7 MiB`, `<= 60s`) for TUS resumable upload.
  3. Valid WebM (`V_VP9`, `<= 60s`).
  4. Invalid MP4 fixtures: fMP4 (`moof`), encrypted (`sinf`), `> 60s` duration.
  5. Valid `.webp` thumbnail (`<= 1 MiB`) for `private-thumbnails/<uid>/<session_id>_reel_thumb_01.webp`.

---

## 3. Live Staging QA Matrix (Verified Against Actual SQL & Edge Function Implementation)

| # | Scenario | Exact Expected Behavior, Status Codes & Accounting |
|---|---|---|
| **QA-1** | Security & unauthorized viewer checks | `authenticated` calling `public._internal_*` -> `403` (`42501`); `authenticated` calling `cleanup-published-reels` or global `cleanup-reel-upload` -> `403`; cross-user `cleanup-reel-upload` (`sessionId`) -> `403`; cross-user `init-reel-tus-upload` / `verify-and-finalize-reel` -> `404`; cross-user `release_reel_upload` -> `400` (`P0002`); suspended `qa_suspended_d` -> `403` (`42501`); unauthorized viewers (`qa_public_b` when `qa_private_c` is private and not followed, or blocked user) **cannot** obtain signed URLs from `createSignedUrl` (`private.can_view_reel_storage_object` denies `SELECT`). |
| **QA-2** | Reservation & idempotency | `reserve_reel_upload` creates `'reserved'` session (`window_start` = UTC day), increments `reel_finalized_count += 1`, `reel_temp_upload_bytes += 37,748,736`, `reel_upload_attempts += 1`, `reel_upload_bytes += 36,700,160`. Replay with same `(user_id, idempotency_key)` returns `idempotent_replay: true` with zero additional increments. |
| **QA-3** | Concurrent session cap (`2`) | 3rd concurrent `'reserved'` session rejected (`P0001`). |
| **QA-4** | TUS init, conditional duplicate & concurrency | `init-reel-tus-upload` claims pre-POST lock, sends `POST` (`x-upsert: false`), persists `tus_upload_id`, returns `200` `{ uploadUrl, tusUploadId, idempotent: false }`. Duplicate init returns `200` `{ idempotent: true }` **only** when owned by caller, `status = 'reserved'`, `expires_at > now()`, and stored URL passes `isTrustedTusUploadUrl` (`409` otherwise, `404` if not owner). Concurrent `in_flight` call returns `409`; `PATCH` completes `> 6 MiB` upload. |
| **QA-5** | Validation & atomic publication | `verify-and-finalize-reel` returns `200`, calls `_internal_mark_reel_verified` (`temp_settled_at` set, `temp_settled_bytes = actual_video + actual_thumb`, refunds `37,748,736 - temp_settled_bytes` to `reel_temp_upload_bytes`), then calls `_internal_commit_reel_publication` (`verified -> publishing -> active` in one transaction, refunds `36,700,160 - verified_video_bytes` from `reel_upload_bytes`). Authorized `createSignedUrl(..., 3600)` succeeds. |
| **QA-6** | Feed, trending & views | `get_reels_feed('feed')` & `('trending')` enforce `can_view_user_content`; `record_reel_view` by owner returns `{ counted: false, self_view: true }`; viewer's first daily view returns `{ counted: true }` and increments `views_count` once. |
| **QA-7** | Invalid media (`422`), cleanup & idempotent non-double-refund | On `422` (`moof`/`sinf`/`> 60s`), `verify-and-finalize-reel` **skips** `_internal_mark_reel_verified` and calls `_internal_mark_session_cleanup_pending`, so **`temp_settled_at` is `NULL`** and **`temp_settled_bytes` is `NULL`**. Upon `'released'` in `_internal_finalize_reel_upload_release` (`Migration 15:914-921`):<br>- `reel_upload_bytes` (`-36,700,160`) and `reel_finalized_count` (`-1`) are refunded **once**.<br>- For **TUS (`tus_upload_id IS NOT NULL`)**: `reel_temp_upload_bytes` (`37,748,736`) is **retained** (not refunded).<br>- For **normal (`tus_upload_id IS NULL AND temp_settled_at IS NULL`)**: `reel_temp_upload_bytes` (`-37,748,736`) **is refunded** by the current SQL condition.<br>- Re-invoking cleanup on `'released'` returns `idempotent: true` with **zero duplicate refund**. |
| **QA-8** | Abandoned TUS vs `NULL` TUS ID cleanup | (a) Abandoned session **with `tus_upload_id`**: `cleanup-reel-upload` (`worker.ts:60–82`) checks `.exists()` first — if the Storage video object exists, it calls `.remove()` and verifies absence (`NoSuchKey`/`404`); **only if the object is already absent and `tus_upload_id` is present**, it validates `isTrustedTusUploadUrl` and attempts `TUS DELETE` (accepting `2xx`, `404`, or `410`). Failed deletion/verification preserves `cleanup_pending` with zero quota refund. Upon `'released'`, `reel_upload_bytes` (`-36,700,160`) and `reel_finalized_count` (`-1`) are refunded, while `37,748,736` in `reel_temp_upload_bytes` is **retained** (`tus_upload_id IS NOT NULL`).<br>(b) Expired session **with `tus_upload_id IS NULL`** and `temp_settled_at IS NULL`: `cleanup-reel-upload` checks `.exists()` (removing finalized object if present) and proceeds without `TUS DELETE`, transitions to `'released'`, and **refunds `37,748,736` from `reel_temp_upload_bytes`** (plus `reel_upload_bytes` and `reel_finalized_count`). |
| **QA-9** | Failure types separated (SSRF vs transient `5xx`) | - **Permanent untrusted-URL SSRF rejection (`!isTrustedTusUploadUrl`):** Blocked by `reel_upload_sessions_tus_id_chk` and `init-reel-tus-upload`; no safe Staging fault-injection path exists without DB tampering, so it remains **unit-tested in Vitest (`phase5Stage5bEdgeAndSql.test.js`)**.<br>- **Transient Storage HTTP `5xx` retry:** Deployed Edge Functions have no fault-injection toggle; unless a natural `5xx` occurs or an authorized `service_role` DB test explicitly invokes `_internal_fail_published_reel_cleanup_item` on a `qaRunId` row, transient retry (`retry_count`, `next_retry_at`, zero premature refund) is **not** claimed as live-Staging-verified (covered by Vitest). |
| **QA-10** | Soft delete & published cleanup | `soft_delete_reel` sets `status = 'deleted_by_user'`, sets active Reel `comments.status = 'deleted_by_user'`, enqueues `published_reel_cleanup_items` (`video` + `thumbnail`), and `cleanup-published-reels` deletes both objects with **zero quota refund**. |

---

## 4. Separate Phase 4 Regression Suite (Isolated From Reel Mutations)

Run only after Reel QA cleanup completes:
- Verify Phase 4 photo post creation/feed (`_thumb_` in `private-thumbnails`/`public-thumbnails`) and `sync-account-media-privacy` remain unaffected by `_reel_thumb_` isolation.

---

## 5. Scoped Post-QA Cleanup, After-Snapshot & Restoration Verification

1. **Targeted Cleanup Only:** Soft-delete only `public.reels` rows tagged with `[<qaRunId>]` and release only `reel_upload_sessions` recorded in the `qaRunId` manifest. Never bulk-delete non-QA rows.
2. **Drain & Storage Check:** Wait for `*/5` cron runs (or authorized `service_role` run) until `0` `qaRunId` sessions remain un-released, `0` `qaRunId` `published_reel_cleanup_items` remain pending/failed, and all `qaRunId` objects in `private-reels` and `private-thumbnails` return absent (`404`/`NoSuchKey`).
3. **After-QA Account & Quota Snapshot Comparison:**
   - Re-query `qa_public_a`–`qa_suspended_d` and `Amit_prerna` (`is_private`, `account_status`, `reels_count`) to confirm exact restoration (`Amit_prerna` identical).
   - Re-query `private.rate_limits` (`reel_finalized_count`, `reel_temp_upload_bytes`, `reel_upload_attempts`, `reel_upload_bytes`) and reconcile exact deltas against the Section 1.1 before-snapshot:
     - `reel_upload_attempts`: `+N` total non-idempotent reservations executed during QA (never refunded).
     - `reel_upload_bytes` & `reel_finalized_count`: increased only by published Reels (including soft-deleted QA Reels, which are never refunded), and `0` net delta from released/failed sessions.
     - `reel_temp_upload_bytes`: increased by `temp_settled_bytes` for published Reels + `37,748,736` per abandoned/failed TUS session (`tus_upload_id IS NOT NULL`), and `0` net delta for `tus_upload_id IS NULL AND temp_settled_at IS NULL` sessions.
