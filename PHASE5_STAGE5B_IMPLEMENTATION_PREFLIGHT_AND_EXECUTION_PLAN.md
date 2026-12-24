# Infinity Phase 5 — Stage 5B Implementation Preflight & Execution Plan

**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Target Supabase:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY FORBIDDEN**  
**Mode:** Preflight & execution planning only (no source, migration, or remote changes performed)  
**Final Readiness Verdict:** **`READY FOR IMPLEMENTATION APPROVAL`**

> **Authorization Notice:** `READY FOR IMPLEMENTATION APPROVAL` is **not** authorization to implement code, create Migration 15, or touch Staging. Separate explicit user approval is required at Gates A, B, C, and D.

---

## 1. Current Project-State Audit
- **Git Baseline:** `main` @ `a482241` (`Phase 4: Home feed and photo posts verified on Staging`), `git diff --check` exited `0`, `0` tracked files modified/deleted.
- **Linked Project (`supabase/.temp/project-ref`):** `ddqmuztidkjnbfafmifh` (`infinity-staging`).
- **Database State:** Migration 14 (`20261220162000_phase5_reels_database_and_storage_foundation.sql`, `1,945` lines, SHA-256 `8072B1FBA931637AB6E934CA3F9D3068B0F19B7A609E54567B90CD2A0D2FE919`) is applied (`14/14`); Stage 5B RPCs (`reserve_reel_upload`, `get_reels_feed`, etc.) do not yet exist.
- **Edge Functions & Config:** `supabase/config.toml` exposes `["public", "graphql_public"]`, Deno 2 (`deno_version = 2`), and only `sync-account-media-privacy` exists in `supabase/functions/`.
- **Dependencies (`package.json`):** `@supabase/supabase-js: ^2.49.4` (resolved `@supabase/storage-js@2.120.1`), `vitest: ^3.1.2`, `eslint`, `vite`. `tus-js-client` is not yet installed (deferred to Stage 5C UI).
- **Untracked Files Preserved:** `phase4-review.zip`, `docs/PHASE5_STAGE1_ARCHITECTURE_AUDIT.md`, `docs/PHASE5_STAGE2_DETAILED_DESIGN.md`, Migration 14, and all Stage 5A/5B reports.

---

## 2. Complete Implementation Inventory & Frozen Limits

### Frozen Product & Architecture Limits (Verified Consistent with Migration 14)
| Setting | Approved Value |
|---|---|
| Max Reel duration | `60` seconds |
| Max individual video | `35 MiB` = `36,700,160` bytes |
| Max thumbnail | `1 MiB` = `1,048,576` bytes (`private-thumbnails`, `_reel_thumb_`) |
| Daily finalized quota | `150 MiB` = `157,286,400` bytes / UTC day |
| Daily temporary quota | `250 MiB` = `262,144,000` bytes / UTC day |
| Full temporary reservation | `36 MiB` = `37,748,736` bytes (`36,700,160 + 1,048,576`) |
| Max concurrent sessions | `2` unfinalized sessions |
| TUS / normal upload threshold | `> 6 MiB` (TUS) / `<= 6 MiB` (normal) |
| Max finalized Reels / day | `20` per reservation UTC day |
| Max reservation attempts / day | `40` per UTC day |
| Reservation lifetime | `2 hours` (`expires_at = now() + interval '2 hours'`) |
| Signed URL lifetime / client cache | `3600` seconds / `58` minutes |
| Cleanup retry limit | `10` retries (backoff `1m, 5m, 15m, 60m`) |

### Stage 5B Deliverables Inventory
1. **Database (Migration 15):** `tus_upload_id` column + `CHECK` constraint on `public.reel_upload_sessions`, 5 public RPCs, 11 `public._internal_*` `service_role`-only wrappers (plus their `private.*` implementations), and `pg_cron`/`pg_net`/Vault setup.
2. **Shared Validator:** `supabase/functions/_shared/mediaValidator.ts` + Vitest/Deno unit test fixtures.
3. **Edge Functions (4):** `init-reel-tus-upload`, `verify-and-finalize-reel`, `cleanup-reel-upload`, `cleanup-published-reels` + `supabase/config.toml` (`verify_jwt = true`, pinned Deno import maps).

---

## 3. Migration 15 Specification

### Preconditions & Schema Changes (Additive, Non-Destructive)
- Precondition: `14/14` migrations applied (`20261220162000` present).
- `ALTER TABLE public.reel_upload_sessions ADD COLUMN IF NOT EXISTS tus_upload_id text;`
- `ALTER TABLE public.reel_upload_sessions ADD CONSTRAINT reel_upload_sessions_tus_id_chk CHECK (tus_upload_id IS NULL OR tus_upload_id ~ '^[A-Za-z0-9_=-]{8,256}$');`
- Partial index: `CREATE INDEX IF NOT EXISTS idx_reel_upload_sessions_cleanup_due ON public.reel_upload_sessions (status, expires_at) WHERE status IN ('reserved', 'verified', 'publishing', 'cleanup_pending');`

### Public RPCs (`SECURITY DEFINER`, `SET search_path = ''`, `OWNER TO postgres`, `REVOKE ALL FROM PUBLIC, anon`, `GRANT EXECUTE TO authenticated`)
1. `public.reserve_reel_upload(p_idempotency_key uuid, p_expected_mime_type text, p_expected_duration_seconds numeric, p_expected_bytes bigint DEFAULT NULL) RETURNS public.reel_upload_sessions`
2. `public.release_reel_upload(p_session_id uuid) RETURNS public.reel_upload_sessions`
3. `public.get_reels_feed(p_mode text DEFAULT 'feed', p_limit integer DEFAULT 10, p_cursor_created_at timestamptz DEFAULT NULL, p_cursor_id uuid DEFAULT NULL, p_cursor_views bigint DEFAULT NULL, p_cursor_likes integer DEFAULT NULL) RETURNS TABLE (...)`
4. `public.record_reel_view(p_reel_id uuid) RETURNS jsonb`
5. `public.soft_delete_reel(p_reel_id uuid) RETURNS jsonb`

### Internal `service_role`-Only Wrappers (`SECURITY DEFINER`, `SET search_path = ''`, `OWNER TO postgres`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE TO service_role`)
1. `public._internal_register_reel_tus_upload(p_session_id uuid, p_user_id uuid, p_tus_upload_id text) RETURNS public.reel_upload_sessions`
2. `public._internal_mark_reel_verified(p_session_id uuid, p_user_id uuid, p_actual_video_bytes bigint, p_actual_thumb_bytes bigint, p_width integer, p_height integer, p_duration_seconds numeric, p_codec_info text) RETURNS public.reel_upload_sessions`
3. `public._internal_commit_reel_publication(p_session_id uuid, p_user_id uuid, p_caption text DEFAULT '', p_comments_disabled boolean DEFAULT false) RETURNS public.reels`
4. `public._internal_mark_session_cleanup_pending(p_session_id uuid, p_user_id uuid, p_reason text DEFAULT NULL) RETURNS public.reel_upload_sessions`
5. `public._internal_finalize_reel_upload_release(p_session_id uuid, p_video_deleted boolean, p_thumb_deleted boolean) RETURNS public.reel_upload_sessions`
6. `public._internal_reserve_object_for_deletion(p_bucket text, p_path text, p_claim_token uuid, p_exclude_reel_id uuid DEFAULT NULL, p_exclude_migration_id uuid DEFAULT NULL) RETURNS boolean`
7. `public._internal_confirm_object_deleted(p_bucket text, p_path text, p_claim_token uuid) RETURNS boolean`
8. `public._internal_claim_published_reel_cleanup_items(p_batch_size integer DEFAULT 20) RETURNS SETOF public.published_reel_cleanup_items`
9. `public._internal_complete_published_reel_cleanup_item(p_item_id uuid, p_claim_token uuid) RETURNS boolean`
10. `public._internal_fail_published_reel_cleanup_item(p_item_id uuid, p_claim_token uuid, p_error text, p_retry_delay_seconds integer DEFAULT 60) RETURNS boolean`
11. `public._internal_claim_expired_reel_sessions(p_batch_size integer DEFAULT 20) RETURNS SETOF public.reel_upload_sessions`

*(Cron/Vault prerequisite: verify `pg_cron`, `pg_net`, and `supabase_vault` extensions on Staging before scheduling; store signed cron JWT in `vault.decrypted_secrets`.)*

---

## 4. Edge Function Implementation Contracts (Deno 2, `verify_jwt = true`)

1. **`init-reel-tus-upload`:**
   - **Auth:** Caller JWT (`auth.getUser(jwt)`).
   - **Flow:** Validate `session_id` ownership, `status = 'reserved'`, `expires_at > now()`. If `tus_upload_id` exists, return `{ uploadUrl, tusUploadId }` idempotently. Otherwise `POST https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable` with caller JWT, `Tus-Resumable: 1.0.0`, `Upload-Length`, `Upload-Metadata`, `x-upsert: false`. Extract `Location` `tus_upload_id`, call `public._internal_register_reel_tus_upload`, then return `{ uploadUrl, tusUploadId }`. On DB registration failure after `201`, immediately issue `TUS DELETE` and return `503` without returning `uploadUrl`.
2. **`verify-and-finalize-reel`:**
   - **Auth:** Caller JWT + ownership.
   - **Flow:** Storage `.info()` on video & thumbnail -> stream Range bytes into `mediaValidator.ts` -> `public._internal_mark_reel_verified` -> `public._internal_commit_reel_publication`. Permanent failures (`422`) call `_internal_mark_session_cleanup_pending`; transient failures (`503`) do not refund.
3. **`cleanup-reel-upload`:**
   - **Auth:** Caller JWT (owner) or Vault cron JWT.
   - **Flow:** `public._internal_claim_expired_reel_sessions` (if cron) -> if `tus_upload_id IS NOT NULL`, `TUS DELETE` -> `public._internal_reserve_object_for_deletion` -> Storage `.remove()` + `.exists()` (`NoSuchKey`/`404` only) -> `public._internal_confirm_object_deleted` -> `public._internal_finalize_reel_upload_release`. If `tus_upload_id IS NULL`, wait for `expires_at <= now()` + `cleanup_pending`, verify finalized absence via `.remove()`/`.exists()`, retain `temp_settled_bytes` on `session.window_start`, refund `reel_upload_bytes` (`WHERE status = 'cleanup_pending'`). Max `10` retries leaves `cleanup_pending` with `last_error`.
4. **`cleanup-published-reels`:**
   - **Auth:** Vault cron JWT (or authorized trigger).
   - **Flow:** `_internal_claim_published_reel_cleanup_items` (`FOR UPDATE SKIP LOCKED`, 5-min lease) -> `_internal_reserve_object_for_deletion` -> `.remove()` + `.exists()` (`404`) -> `_internal_confirm_object_deleted` -> `_internal_complete_published_reel_cleanup_item` (or `_internal_fail_published_reel_cleanup_item` with backoff; max `10` retries -> terminal `failed`). **Zero quota refund.**

---

## 5. Media Validator Specification (`supabase/functions/_shared/mediaValidator.ts`)
- **MP4:** `ftyp` + single `mdat`; reject fMP4 (`moof`/`mvex`/`trex`/`trun`/`sidx`) & encryption (`sinf`/`encv`/`enca`); codecs `avc1`, `hev1`/`hvc1`, `mp4a`, `Opus`; max 1 video + 1 audio track; global non-overlapping `[start, end)` chunks inside `mdat`; `0 < duration <= 60s`.
- **WebM:** EBML `webm` + `Segment`; reject `ContentEncodings`; codecs `V_VP8`, `V_VP9`, `V_AV1`, `A_OPUS`, `A_VORBIS`; max 1 video + 1 audio track; all `Cluster`s, `SimpleBlock` vs `BlockGroup`, No/Xiph/Fixed/EBML lacing; `0 < duration <= 60s`.
- **C-9 Resource Limits:** `64 KiB` Range chunks, `32 MiB` max Range bytes, `8 MiB` metadata cap, nesting depth `<= 16`, `<= 50,000` boxes/elements, `<= 10,000` WebM clusters/frames, `BigInt` overflow protection, `10s` `AbortController` timeout.

---

## 6. Unit & Integration Test Matrix
- **Unit (`vitest`):** MP4/WebM valid fixtures, fMP4, encrypted tracks, overlapping chunks, WebM lacing modes, C-9 resource limits (`> 16` depth, `> 50k` boxes, `> 10k` clusters, `> 32 MiB` Range, `BigInt` overflow, timeout), `init-reel-tus-upload` validation/idempotency, quota math, cleanup retry/backoff, `@supabase/storage-js` `.exists()` error mapping.
- **Integration (Staging):** `init-reel-tus-upload` -> `tus-js-client` `PATCH` resume (no duplicate `POST`), `verify-and-finalize-reel`, `get_reels_feed` + `createSignedUrls(paths, 3600)`, `record_reel_view`, `soft_delete_reel` + `cleanup-published-reels`, concurrent 2-session cap, expired-session sweep, cross-midnight UTC settlement/refund, `pg_cron` + `pg_net` + Vault JWT auth.

---

## 7. Security Test Matrix
- `authenticated` calling `public._internal_*` -> `403` denied.
- Cross-user `init-reel-tus-upload` / `release_reel_upload` / `verify-and-finalize-reel` -> `403` denied.
- Suspended (`is_active_user = false`), blocked, and private-account non-follower access -> denied on feed, comments, views, and new signed URLs.
- Invalid `tus_upload_id` / arbitrary client URL -> rejected (`400`/`422`).
- Duplicate & concurrent `init-reel-tus-upload` -> single TUS resource, idempotent `uploadUrl`.
- `PATCH` racing with `cleanup_pending` -> rejected by `can_upload_reel_media`.
- Phase 4 regression: `posts`, `post_media`, `comments`, `_thumb_` uploads/deletes, and `sync-account-media-privacy` remain unaffected.

---

## 8. Staging Preflight Checklist (Before Gate B/C)
1. Confirm `supabase/.temp/project-ref` = `ddqmuztidkjnbfafmifh` (never `izywmfqcqzxrbuklorgb`).
2. Confirm Supabase CLI (`2.122.1`), `14/14` migrations, and pre-Migration-15 logical backup (`pg_dump` 17.12, `verify-full`).
3. Verify `pg_cron`, `pg_net`, `supabase_vault` extensions and Vault cron JWT secret on Staging.
4. Verify `private-reels` (`36,700,160` bytes), `private-thumbnails` (`1,048,576` bytes), `verify_jwt = true` in `supabase/config.toml`, and existing `sync-account-media-privacy` ACTIVE status.

---

## 9. Deployment Sequence & Dependency Order
1. **Local Implementation Order (Gate A):** `mediaValidator.ts` + unit tests -> Migration 15 -> `init-reel-tus-upload` -> `verify-and-finalize-reel` -> `cleanup-reel-upload` -> `cleanup-published-reels` -> `supabase/config.toml` -> local `vitest`, `eslint`, `vite build`, static SQL audit.
2. **Staging Rollout (Gates B–D):** Pre-M15 backup -> Apply Migration 15 (`supabase migration up --linked`) -> SQL verification -> Deploy 4 Edge Functions -> Run function/TUS/cron/security/Phase 4 regression tests -> Stage 5B Closure.

---

## 10. Rollback & Recovery Strategy
- Migration 15 is additive (`CREATE OR REPLACE FUNCTION` + nullable `tus_upload_id`). Rollback uses a forward-fix migration (never `db reset`).
- **Storage Limitation:** Rolling back database functions does **not** delete already-created Storage objects or TUS uploads; any created `reel_upload_sessions` / `published_reel_cleanup_items` must be drained or reconciled before dropping wrappers.

---

## 11. Git Checkpoint Plan
- **Expected New/Changed Files:** `supabase/migrations/<ts>_phase5_stage5b_reels_rpcs.sql`, `supabase/functions/_shared/mediaValidator.ts`, `supabase/functions/{init-reel-tus-upload,verify-and-finalize-reel,cleanup-reel-upload,cleanup-published-reels}/`, `supabase/config.toml`, unit tests.
- **Checkpoints:** (1) `mediaValidator.ts` + unit tests green; (2) Migration 15 + static SQL audit green; (3) Edge Functions + `vitest`/`lint`/`build` green; (4) Post-Staging verification checkpoint. Preserve `phase4-review.zip` and untracked reports untouched.

---

## 12. Approval Gates
- **Gate A:** Approve local implementation (`mediaValidator.ts`, Migration 15 SQL, 4 Edge Functions, unit tests).
- **Gate B:** Approve Migration 15 execution on Staging (`ddqmuztidkjnbfafmifh`) after pre-M15 backup.
- **Gate C:** Approve Staging Edge Function deployment (`init-reel-tus-upload`, `verify-and-finalize-reel`, `cleanup-reel-upload`, `cleanup-published-reels`).
- **Gate D:** Approve live TUS, Vault cron, and integration testing on Staging.

---

## 13. Unresolved Questions / Implementation Verification Items
- Exact Deno `npm:@supabase/supabase-js@2` pinned version matching `@supabase/storage-js@2.120.1` `.exists()` semantics.
- Live Staging confirmation of `pg_cron`/`pg_net`/`supabase_vault` and `init-reel-tus-upload` `Location` + `tus-js-client` `uploadUrl` resume.

---

## 14. Final Readiness Verdict

**`READY FOR IMPLEMENTATION APPROVAL`**
