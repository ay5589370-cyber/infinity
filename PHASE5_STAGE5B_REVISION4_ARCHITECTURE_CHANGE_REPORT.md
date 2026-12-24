# Infinity Phase 5 — Stage 5B Revision 4 Architecture Change Report

**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Target:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — strictly forbidden  
**Final Verdict:** **`READY FOR FINAL STAGE 5B ARCHITECTURE VERIFICATION`**

---

## 1. Original Blocker
`BLOCKED — ORPHAN RECOVERY MECHANISM UNSUPPORTED` (from `PHASE5_STAGE5B_TUS_ORPHAN_RECOVERY_FINAL_CLARIFICATION.md`).

## 2. Root Cause
Revision 3 relied on client-side TUS `POST` followed by `register_reel_tus_upload`, creating a crash window where `tus_upload_id IS NULL`, and proposed recovering that incomplete TUS upload using an unsupported deterministic `<bucket>/<object_path>` TUS key and `.remove()`/`.exists()` (which only inspect/delete finalized `storage.objects` rows).

## 3. Revised TUS Initialization Architecture (`init-reel-tus-upload`)
1. `reserve_reel_upload` creates `reel_upload_sessions` (`status = 'reserved'`).
2. Client calls `init-reel-tus-upload` (`verify_jwt = true`).
3. Edge Function verifies JWT, ownership, `status = 'reserved'`, `expires_at > now()`, and eligibility. If `tus_upload_id IS NOT NULL`, returns `uploadUrl` idempotently.
4. Otherwise, Edge Function issues TUS `POST` (`Tus-Resumable: 1.0.0`, `Upload-Length`, `Upload-Metadata`, `x-upsert: false`, caller JWT) to `https://<project-ref>.storage.supabase.co/storage/v1/upload/resumable`, extracts `Location` `tus_upload_id`, and persists it via `public._internal_register_reel_tus_upload` (`service_role` only).
5. Only after DB persistence succeeds does `init-reel-tus-upload` return `{ uploadUrl, tusUploadId }` to `tus-js-client` for `PATCH` chunks.
6. If TUS `POST` succeeds (`201`) but DB persistence fails, `init-reel-tus-upload` immediately issues TUS `DELETE` for that `tus_upload_id` and returns `503` without exposing `uploadUrl`.

## 4. Orphan Recovery Behavior (`tus_upload_id IS NULL`)
- Deterministic TUS key reconstruction is completely removed.
- `.remove()` and `.exists()` are never claimed to delete or verify incomplete TUS resources.
- If `tus_upload_id IS NULL`, wait until `expires_at <= now()` (`2h`), transition to `cleanup_pending` (blocking all `POST`/`PATCH` via `can_upload_reel_media`), check finalized object state separately via `.remove()`/`.exists()`, retain `temp_settled_bytes = 37,748,736` permanently, and rely on Supabase Storage's built-in S3 multipart/TUS expiration for any unfinalized orphan data.

## 5. Quota Safety Analysis
- `reel_temp_upload_bytes` (`37,748,736`) is never refunded on failed/abandoned/expired sessions.
- `reel_upload_bytes` (`36,700,160`) is refunded once (`WHERE status = 'cleanup_pending'`) only after: (a) if `tus_upload_id IS NOT NULL`, TUS `DELETE` (`204`/`404`/`410`) + finalized `.remove()`/`.exists()` `404` + `confirm_object_deleted`; or (b) if `tus_upload_id IS NULL`, `expires_at <= now()` + finalized `.remove()`/`.exists()` `404` + `confirm_object_deleted`. No double refunds are possible.

## 6. Exact Sections Changed
- **`PHASE5_STAGE5B_IMPLEMENTATION_PLAN.md`:** Header (Revision 4), Section 4 (11 `public._internal_*` wrappers adding `_internal_register_reel_tus_upload`), Section 5 (5 public RPCs), Section 9 (added `init-reel-tus-upload`), Section 10 (updated test matrix), Section 11 (server-controlled TUS initialization & `tus_upload_id IS NULL` fallback).
- **`PHASE5_STAGE5B_ARCHITECTURE_REVISION_REPORT.md`:** Header (Revision 4) and Section 2 (TUS Security & Server-Controlled Initialization).

## 7. Verified Capabilities vs. Unresolved Assumptions
- **Verified locally:** `@supabase/storage-js@2.120.1` has no TUS support; `.remove()`/`.exists()` apply only to finalized `storage.objects`; `supabase/config.toml` exposes `["public", "graphql_public"]`.
- **Unresolved assumptions (require live Staging verification):** Supabase Storage TUS `POST` `201` `Location` header format from Edge Function, `tus-js-client` resuming directly from `uploadUrl` without issuing a second `POST`, and TUS `DELETE` status codes.

## 8. Local Implementation Requirements
1. Implement `init-reel-tus-upload`, `verify-and-finalize-reel`, `cleanup-reel-upload`, `cleanup-published-reels`, and `_shared/mediaValidator.ts`.
2. Implement Migration 15 (`tus_upload_id`, 5 `public.*` RPCs, 11 `public._internal_*` wrappers) and pass all unit/parser/mock tests.

## 9. Mandatory Live Staging Tests
1. `init-reel-tus-upload` `POST` -> `Location` -> `_internal_register_reel_tus_upload` -> `tus-js-client` `PATCH` resume without duplicate `POST`.
2. `init-reel-tus-upload` idempotent replay and concurrent call handling.
3. TUS `DELETE` + `PATCH` racing with `cleanup_pending` and `tus_upload_id IS NULL` expiry fallback.
4. `pg_cron` + `pg_net` + Vault cron JWT auth and `public._internal_*` `403` denial for `authenticated`.

## 10. Remaining Blockers
- **None** at the architecture level (implementation & live Staging TUS verification remain pending user approval).
