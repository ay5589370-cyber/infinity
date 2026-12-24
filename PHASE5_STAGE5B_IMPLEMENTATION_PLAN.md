# Infinity Phase 5 — Stage 5B Implementation Plan & Dependency Audit (Revision 4)

**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Target Environment:** Local preparation for `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY FORBIDDEN**  
**Task Mode:** Read-only planning & architecture correction (no code, migrations, or remote operations performed)  
**Final Verdict:** **`READY FOR IMPLEMENTATION REVIEW`**

---

## 1. Reviewed Architecture Sources
- `docs/PHASE5_STAGE1_ARCHITECTURE_AUDIT.md` & `docs/PHASE5_STAGE2_DETAILED_DESIGN.md`
- `supabase/migrations/20261220162000_phase5_reels_database_and_storage_foundation.sql` (Migration 14, applied `14/14` on Staging)
- `PHASE5_STAGE5A_MIGRATION14_INDEPENDENT_AUDIT_REPORT.md`, `PHASE5_STAGE5A_MIGRATION14_FINAL_GAP_VERIFICATION.md`, `PHASE5_STAGE5A_MIGRATION14_STAGING_EXECUTION_REPORT.md`, `PHASE5_STAGE5A_FINAL_CLOSURE_REPORT.md`
- Phase 4 migrations (`20261219065835`–`20261219070243`), `supabase/config.toml` (`schemas = ["public", "graphql_public"]`), `supabase/functions/sync-account-media-privacy/{index.ts,worker.ts,deno.json}`, `node_modules/@supabase/storage-js/dist/umd/supabase.js` (`2.120.1`), and `package.json`.

---

## 2. Current Code & Database Dependency Map
- **Applied Staging Schema (Stage 5A):** `public.reels`, `public.reel_upload_sessions`, `public.reel_likes`, `public.saved_reels`, `public.reel_views`, `public.reel_hashtags`, `public.published_reel_cleanup_items`, `private.storage_object_states`, `private.rate_limits` (`bigint DEFAULT 0`), `public.comments` (`reel_id`, XOR, `comments_insert_policy`).
- **Storage Buckets:** `private-reels` (`36,700,160` bytes, `video/mp4`, `video/webm`), `private-thumbnails` (`1,048,576` bytes, `_reel_thumb_` for Reels, `_thumb_` for Posts).
- **PostgREST Exposure (`supabase/config.toml` line 13):** Only `public` and `graphql_public` are exposed; `private` is **not** exposed to PostgREST.

---

## 3. Session State Machine (`reel_upload_sessions`)

Valid `status` values (enforced by Migration 14 line 224): `reserved`, `verified`, `publishing`, `active`, `cleanup_pending`, `released`. (Expiry is represented by `expires_at <= now()`, not a separate status value.)

| Transition | Authorized Caller | Lock Order & CAS Condition | Idempotency / Crash Recovery |
|---|---|---|---|
| `NULL -> reserved` | `public.reserve_reel_upload` (`authenticated`) | Lock `profiles` `FOR UPDATE`, upsert+lock `rate_limits`; insert session (`expires_at = now() + 2h`, `window_start = UTC day`). | Same `(user_id, idempotency_key)` + matching params in `reserved` with `expires_at > now()` returns existing session without charging. |
| `reserved -> verified` | `public._internal_mark_reel_verified` (`service_role` via `verify-and-finalize-reel`) | Lock `reel_upload_sessions` `FOR UPDATE`; CAS `status = 'reserved' AND expires_at > now()`. Stores verified metadata & settles `temp_settled_at` once. | If already `verified`/`publishing`/`active` with matching metadata, returns current state cleanly. |
| `verified -> publishing -> active` | `public._internal_commit_reel_publication` (`service_role` via `verify-and-finalize-reel`) | Lock `reel_upload_sessions` `FOR UPDATE`; CAS `status = 'verified' AND expires_at > now()`; transition to `'publishing'`, lock `(private-reels, object_path)` & `(private-thumbnails, thumbnail_path)` in sorted order via `ensure_and_lock_storage_object`, insert `public.reels`, adjust quota, set `'active'` — all in one transaction. | If already `active` and `public.reels` row exists, returns existing Reel idempotently. |
| `reserved \| verified \| publishing -> cleanup_pending` | `public.release_reel_upload` (`authenticated` owner) or `public._internal_mark_session_cleanup_pending` (`service_role`) | Lock `reel_upload_sessions` `FOR UPDATE`; CAS `status IN ('reserved', 'verified', 'publishing')`. Rejects `active` (`soft_delete_reel` must be used for published Reels). | Idempotent if already `cleanup_pending` or `released`. |
| `cleanup_pending -> released` | `public._internal_finalize_reel_upload_release` (`service_role` via `cleanup-reel-upload`) | Lock `reel_upload_sessions` `FOR UPDATE`; CAS `status = 'cleanup_pending'`; requires both `video_deleted_at` and `thumbnail_deleted_at` verified `404`/`NoSuchKey`. Refunds `36,700,160` to `reel_upload_bytes` once. | If already `released`, returns no-op without double-refund. |

---

## 4. Private RPC Wrappers (`public._internal_*` — BLOCKER RESOLVED)

Because `private` is excluded from PostgREST `schemas`, **no Edge Function may call `private.*` directly through PostgREST**. Every internal Edge Function DB operation uses a `public._internal_*` wrapper (`SECURITY DEFINER`, `SET search_path = ''`, `OWNER TO postgres`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE TO service_role`):

1. `public._internal_register_reel_tus_upload(p_session_id uuid, p_user_id uuid, p_tus_upload_id text) RETURNS public.reel_upload_sessions` -> delegates to `private.register_reel_tus_upload(...)` (locks session `FOR UPDATE`, validates `status = 'reserved'`, `expires_at > now()`, regex `^[A-Za-z0-9_=-]{8,256}$`, sets `tus_upload_id` idempotently).
2. `public._internal_mark_reel_verified(p_session_id uuid, p_user_id uuid, p_actual_video_bytes bigint, p_actual_thumb_bytes bigint, p_width integer, p_height integer, p_duration_seconds numeric, p_codec_info text) RETURNS public.reel_upload_sessions` -> delegates to `private.mark_reel_verified(...)`.
3. `public._internal_commit_reel_publication(p_session_id uuid, p_user_id uuid, p_caption text DEFAULT '', p_comments_disabled boolean DEFAULT false) RETURNS public.reels` -> delegates to `private.commit_reel_publication(...)`.
4. `public._internal_mark_session_cleanup_pending(p_session_id uuid, p_user_id uuid, p_reason text DEFAULT NULL) RETURNS public.reel_upload_sessions` -> delegates to `private.mark_session_cleanup_pending(...)`.
5. `public._internal_finalize_reel_upload_release(p_session_id uuid, p_video_deleted boolean, p_thumb_deleted boolean) RETURNS public.reel_upload_sessions` -> delegates to `private.finalize_reel_upload_release(...)`.
6. `public._internal_reserve_object_for_deletion(p_bucket text, p_path text, p_claim_token uuid, p_exclude_reel_id uuid DEFAULT NULL, p_exclude_migration_id uuid DEFAULT NULL) RETURNS boolean` -> delegates to `private.reserve_object_for_deletion(...)`.
7. `public._internal_confirm_object_deleted(p_bucket text, p_path text, p_claim_token uuid) RETURNS boolean` -> delegates to `private.confirm_object_deleted(...)`.
8. `public._internal_claim_published_reel_cleanup_items(p_batch_size integer DEFAULT 20) RETURNS SETOF public.published_reel_cleanup_items` -> delegates to `private.claim_published_reel_cleanup_items(...)`.
9. `public._internal_complete_published_reel_cleanup_item(p_item_id uuid, p_claim_token uuid) RETURNS boolean` -> delegates to `private.complete_published_reel_cleanup_item(...)`.
10. `public._internal_fail_published_reel_cleanup_item(p_item_id uuid, p_claim_token uuid, p_error text, p_retry_delay_seconds integer DEFAULT 60) RETURNS boolean` -> delegates to `private.fail_published_reel_cleanup_item(...)`.
11. `public._internal_claim_expired_reel_sessions(p_batch_size integer DEFAULT 20) RETURNS SETOF public.reel_upload_sessions` -> delegates to `private.claim_expired_reel_sessions(...)`.

---

## 5. Public RPC Specifications (Migration 15)
1. `public.reserve_reel_upload(p_idempotency_key uuid, p_expected_mime_type text, p_expected_duration_seconds numeric, p_expected_bytes bigint DEFAULT NULL)` (`authenticated`): accepts `NULL` or `1..36700160`; reserves `36,700,160` + `37,748,736`, checks `<= 2` concurrent sessions, `<= 40` attempts/UTC day, no unresolved privacy migration.
2. `public.release_reel_upload(p_session_id uuid)` (`authenticated`): transitions `reserved | verified | publishing` -> `cleanup_pending` (rejects `active`).
3. `public.get_reels_feed(...)` (`authenticated`): returns authorized Reel metadata + bucket/path pointers only (no SQL signed URL minting).
4. `public.record_reel_view(p_reel_id uuid)` (`authenticated`): excludes self-views, rate-limits (`120`/min), daily unique insert + `views_count` increment.
5. `public.soft_delete_reel(p_reel_id uuid)` (`authenticated`): marks `deleted_by_user`, soft-deletes active Reel comments, enqueues `'video'` & `'thumbnail'` rows in `published_reel_cleanup_items` with `expected_pointer_version` (**zero quota refund**).

---

## 6. UTC Quota Accounting & Worked Midnight Examples (B-4)
- **Immutable Window:** `session.window_start` stamped once at `reserve_reel_upload` (`date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`).
- **Lock Order:** Lock `profiles` `FOR UPDATE` -> `INSERT INTO private.rate_limits (...) VALUES (..., 0) ON CONFLICT DO NOTHING` -> `SELECT ... FOR UPDATE` in sorted `(action_key, window_start)` order.
- **Worked Example 1 (Cross-Midnight Publish):** Reserves `2026-12-21T23:50:00Z` (`window_start = 2026-12-21`); publishes `2026-12-22T00:15:00Z` (10 MB). Byte adjustment, temp settlement, and `reel_finalized_count += 1` settle on `2026-12-21`, leaving `2026-12-22` untouched.
- **Worked Example 2 (Cross-Midnight Failure/Release):** Reserves `2026-12-21T23:55:00Z`; fails `2026-12-22T01:00:00Z` after 20 MB upload. After `404` Storage verification, `36,700,160` is refunded to `2026-12-21` `reel_upload_bytes`; `temp_settled_bytes` remains consumed on `2026-12-21`.

---

## 7. Signed URL / CDN Semantics (B-5, B-7)
- `createSignedUrls(paths, 3600)` (with 58-minute client cache) evaluates `private.can_view_reel_storage_object` **at signing time**.
- **Separate Guarantees & Limitations:**
  1. **New signed URL issuance** is denied immediately after authorization is revoked (block, suspension, privacy change, or `status <> 'active'`).
  2. **Object deletion** (`soft_delete_reel` + `cleanup-published-reels`) triggers Storage/CDN invalidation, **but CDN/edge cache propagation is not guaranteed to be instantaneous**.
  3. **Previously downloaded or browser-cached content** cannot be recalled.
  4. The **`3600s` signed URL lifetime** remains unchanged.

---

## 8. Video Validation Parser (`_shared/mediaValidator.ts`)
- **MP4:** Requires `ftyp` + single `mdat`; rejects fMP4 (`moof`/`mvex`/`trex`/`trun`/`sidx`) and encrypted entries (`sinf`/`encv`/`enca`). Allowed codecs: `avc1`, `hev1`/`hvc1`, `mp4a`, `Opus`; max 1 video + 1 audio track. Global non-overlapping `[start, end)` chunks inside `mdat` (`<= 60s`).
- **WebM:** Requires EBML `webm` + `Segment`; rejects `ContentEncodings`; allowed codecs `V_VP8`, `V_VP9`, `V_AV1`, `A_OPUS`, `A_VORBIS`; max 1 video + 1 audio track. Streams all `Cluster`s, `SimpleBlock` vs `BlockGroup`, and No/Xiph/Fixed/EBML lacing (`<= 60s`).
- **Resource Limits (C-9):** `64 KiB` Range chunks, `32 MiB` max Range bytes, `8 MiB` metadata cap, nesting depth `<= 16`, `<= 50,000` boxes/elements, `<= 10,000` WebM clusters/frames, `BigInt` overflow checks, `10s` `AbortController` timeout. Exceeding any bound fails closed (`422` -> `cleanup_pending`).

---

## 9. Edge Functions (All Calls via `public._internal_*` Wrappers)
1. **`init-reel-tus-upload` (`verify_jwt = true`):** Authenticates caller JWT, validates `reel_upload_sessions` ownership, `status = 'reserved'`, `expires_at > now()`, and upload eligibility. If `tus_upload_id` is already persisted, returns the existing `uploadUrl` idempotently. Otherwise issues server-side TUS `POST` (`Tus-Resumable: 1.0.0`, `Upload-Length`, `Upload-Metadata`, `x-upsert: false`, caller JWT) to `https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable`, extracts `Location` `tus_upload_id`, persists it via `public._internal_register_reel_tus_upload`, and **only after persistence succeeds** returns `{ uploadUrl, tusUploadId }` to `tus-js-client`. If `POST` succeeds (`201`) but DB persistence fails, immediately issues TUS `DELETE` for the created `tus_upload_id` and returns `503` without returning `uploadUrl`.
2. **`verify-and-finalize-reel` (`verify_jwt = true`):** Verifies caller JWT + ownership, fetches Storage `.info()`, runs `mediaValidator.ts`, calls `public._internal_mark_reel_verified` + `public._internal_commit_reel_publication`. Invalid media -> `422` + `public._internal_mark_session_cleanup_pending`; transient errors -> `503`.
3. **`cleanup-reel-upload` (`verify_jwt = true`):** Handles unfinalized upload sessions (`cleanup_pending -> released`). If `tus_upload_id IS NOT NULL`, terminates via TUS `DELETE`, then reserves and deletes finalized objects (if any). If `tus_upload_id IS NULL`, follows the Section 11 fallback (no deterministic TUS key reconstruction). Calls `public._internal_finalize_reel_upload_release`.
4. **`cleanup-published-reels` (`verify_jwt = true`):** Calls `public._internal_claim_published_reel_cleanup_items`, `public._internal_reserve_object_for_deletion`, Storage `.remove()` + `.exists()`, `public._internal_confirm_object_deleted`, and `public._internal_complete_published_reel_cleanup_item` (or `public._internal_fail_published_reel_cleanup_item`). **Zero quota refund.**

---

## 10. Migration 15 Outline & Test Matrix
- **Migration 15:** Adds `tus_upload_id text` (`CHECK (tus_upload_id ~ '^[A-Za-z0-9_=-]{8,256}$')`) to `public.reel_upload_sessions`, plus the 5 `public.*` RPCs and 11 `public._internal_*` `service_role`-only wrappers; zero destructive DDL.
- **Test Matrix:** Parser unit tests (including C-9 resource limits), RPC/quota/cross-midnight tests, `public._internal_*` PostgREST `403` denial for `authenticated`, `init-reel-tus-upload` idempotency/concurrency/persistence-rollback tests, TUS `PATCH` racing with `cleanup_pending`, `tus_upload_id IS NULL` expiry fallback tests, signed URL revocation/CDN propagation tests, terminal failure/manual requeue tests, and Phase 4 regression tests.

---

## 11. TUS Security, Server Initialization & Null-ID Fallback (B-6 — REVISED)
1. **Server-Controlled TUS `POST` (`init-reel-tus-upload`):** `tus-js-client` does **not** perform client-side TUS `POST` creation. `init-reel-tus-upload` creates the TUS resource on `https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable` using the user's `Authorization: Bearer <jwt>` (never `createSignedUploadUrl`), persists `tus_upload_id` via `public._internal_register_reel_tus_upload`, and only then returns `uploadUrl` for `tus-js-client` `PATCH` chunks.
2. **POST/PATCH vs. HEAD Distinction:** `POST` (insert) and `PATCH` (update) enforce `storage.objects` RLS (`private.can_upload_reel_media`, requiring `status = 'reserved' AND expires_at > now()`). **`HEAD` is NOT treated as an RLS security boundary**—`cleanup_pending` + `can_upload_reel_media` prevents further authorized uploads/mutations.
3. **Resuming Registered Uploads:** When `tus_upload_id` is already persisted on a `reserved` non-expired session, `init-reel-tus-upload` returns the existing `uploadUrl` idempotently so `tus-js-client` resumes via `HEAD`/`PATCH` without creating a duplicate TUS resource.
4. **SSRF-Safe Termination (`tus_upload_id IS NOT NULL`):** `cleanup-reel-upload` constructs `DELETE https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable/${tus_upload_id}` (`Tus-Resumable: 1.0.0`, Service Role auth; never uses a client-supplied URL).
5. **Fallback When `tus_upload_id IS NULL`:**
   - **Do NOT** attempt deterministic `<bucket>/<object_path>` TUS URL reconstruction (unsupported by `@supabase/storage-js` and local sources).
   - **Do NOT** claim `.remove()` or `.exists()` deletes or verifies incomplete TUS resources.
   - Wait until `expires_at <= now()` (`2h`) and transition to `cleanup_pending` (revoking `can_upload_reel_media` so no new `POST`/`PATCH` can succeed).
   - Independently check finalized `storage.objects` state via `.remove([session.object_path])` + `.exists(session.object_path)` (and thumbnail).
   - Retain `temp_settled_bytes = 37,748,736` permanently on `session.window_start` (never refunded). Refund `reel_upload_bytes` (`36,700,160`) only after `status = 'cleanup_pending'`, `expires_at <= now()`, and finalized-object absence check passes (`WHERE status = 'cleanup_pending'`). Any unfinalized S3 multipart parts from a rare `POST`+crash before persistence rely on Supabase Storage's built-in S3 multipart/TUS expiration lifecycle.

---

## 12. SDK Deletion Verification Evidence (`@supabase/storage-js@2.120.1`, C-7)
Directly inspected in `node_modules/@supabase/storage-js/dist/umd/supabase.js` (`async exists(e)`):
- **Object present:** `!error` from `this.info(e)` -> returns `{ data: true, error: null }`.
- **Object absent:** `error instanceof StorageApiError && (error.code === 'NoSuchKey' || (error.status === 404 && error.code === undefined))` -> returns `{ data: false, error }`.
- **Permission denied (`403`), Server error (`5xx`), Network error / Timeout (`StorageUnknownError`):** `.exists()` **throws `error`** (never returns `{ data: false }`).
- **Rule:** Only `{ data: false, error }` matching `NoSuchKey`/`404` proves absence; thrown errors, timeouts, `5xx`, `403`, or unexpected shapes trigger retry. *(Deno Edge Function `npm:@supabase/supabase-js@2` resolution must still be verified at Stage 5B implementation time.)*

---

## 13. Cron Authentication, Vault & Terminal Failure Recovery (C-8)
- **Cron Invocation & JWT:** `pg_cron` + `pg_net` invokes `cleanup-reel-upload` and `cleanup-published-reels` (`10–25` items/batch, `FOR UPDATE SKIP LOCKED`, 5-min lease, backoff `1m/5m/15m/60m`, max `10` retries). Because `verify_jwt = true`, **do NOT assume an opaque `sb_secret_...` key is a valid Edge Function gateway JWT**. Store a valid signed cron JWT in **Supabase Vault** (`vault.decrypted_secrets`, e.g., `reel_cleanup_cron_jwt`), read dynamically inside the `pg_cron` statement (never hardcoded in migrations or logged in `cron.job_run_details`), with rotation done by updating the Vault secret.
- **Preflight & Safe Failure:** Verify `pg_cron`, `pg_net`, and `supabase_vault` availability on Staging before enabling cron. If cron auth/invocation fails (`401`/`5xx`), items remain safely in `cleanup_pending` or `pending`/`failed` with zero premature refunds.
- **Terminal Failure (`retry_count >= 10`) & Manual Requeue:**
  - `published_reel_cleanup_items` stays `'failed'` with `last_error` visible to operators.
  - `reel_upload_sessions` **remains `'cleanup_pending'`** (never `'released'`) with **zero quota refund** until Storage `404`/`NoSuchKey` is independently verified.
  - Manual requeue resets `retry_count = 0, next_retry_at = now()` while preserving `'cleanup_pending'`/`'failed'`, re-entering `reserve_object_for_deletion` -> `.remove()` -> `.exists()` `404` -> `confirm_object_deleted` -> `_internal_finalize_reel_upload_release` (which prevents duplicate refunds via `WHERE status = 'cleanup_pending'`).

---

## 14. Safety Confirmations
- Documentation only; no source code, migrations, `.env.local`, or `package.json` modified; no SQL executed; Production (`izywmfqcqzxrbuklorgb`) untouched; no commits or pushes occurred.
