# Infinity Phase 5 — Stage 5B Architecture Revision Report (Revision 4)

**Workspace:** `D:\infinite` (`main` @ `a482241`)  
**Updated Plan:** `PHASE5_STAGE5B_IMPLEMENTATION_PLAN.md` (Revision 4)  
**Final Verdict:** **`READY FOR FINAL STAGE 5B ARCHITECTURE VERIFICATION`** *(no unresolved architecture blockers; local and Staging verification items listed below)*

---

## 1. Revision 3 Targeted Corrections

### 1. Private RPC Wrappers (`public._internal_*`) — BLOCKER RESOLVED
- **Correction:** Defined all 10 `public._internal_*` wrappers with exact signatures, `SECURITY DEFINER`, `SET search_path = ''`, `OWNER TO postgres`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE TO service_role` (covering `mark_reel_verified`, `commit_reel_publication`, `mark_session_cleanup_pending`, `finalize_reel_upload_release`, `reserve_object_for_deletion`, `confirm_object_deleted`, `claim_published_reel_cleanup_items`, `complete_published_reel_cleanup_item`, `fail_published_reel_cleanup_item`, and `claim_expired_reel_sessions`). Updated Section 9 so no Edge Function calls `private.*` via PostgREST.

### 2. TUS Security & Server-Controlled Initialization (Revision 4)
- **Correction:** Replaced client-side TUS `POST` + `register_reel_tus_upload` with server-controlled `init-reel-tus-upload` (`POST` to `<project-ref>.storage.supabase.co/storage/v1/upload/resumable` using caller JWT, persisting `tus_upload_id` via `public._internal_register_reel_tus_upload` before returning `uploadUrl` to `tus-js-client` for `PATCH` chunks). Removed all unsupported deterministic `<bucket>/<object_path>` TUS key claims. For any `tus_upload_id IS NULL` fallback, waits for `expires_at <= now()` + `cleanup_pending`, verifies finalized absence separately via `.remove()`/`.exists()`, retains `temp_settled_bytes = 37,748,736` permanently, and refunds `reel_upload_bytes` safely.

### 3. Signed URL / CDN Semantics
- **Correction:** Removed any claim of immediate global invalidation on object deletion. Documented separately: (a) new signed URL issuance is denied immediately on revocation, (b) object deletion triggers Storage/CDN invalidation whose propagation is not guaranteed instantaneous, (c) already downloaded/browser-cached content cannot be recalled, and (d) `3600s` lifetime remains unchanged.

### 4. Cron Authentication & Deployment Prerequisites
- **Correction:** Specified `pg_cron` + `pg_net` invocation using a signed cron JWT stored in **Supabase Vault** (`vault.decrypted_secrets`, avoiding `sb_secret_...` gateway JWT assumptions and preventing credential logging), Vault rotation, extension preflight (`pg_cron`, `pg_net`, `supabase_vault`), and safe failure behavior (no premature refund on `401`/`5xx`).

### 5. Terminal Cleanup Failure & Quota Accounting
- **Correction:** After max retries (`10`), `reel_upload_sessions` remains in `cleanup_pending` (never `released`) and `published_reel_cleanup_items` remains in `failed` with `last_error` visible; finalized quota (`36,700,160`) is never refunded until Storage `404`/`NoSuchKey` is verified; manual requeue resets `retry_count = 0, next_retry_at = now()` cleanly without duplicate refunds or object recreation.

### 6. SDK Deletion Verification Evidence (`@supabase/storage-js@2.120.1`)
- **Verified locally in `node_modules/@supabase/storage-js/dist/umd/supabase.js` (`async exists(e)`):**
  - Present: `!error` -> `{ data: true, error: null }`.
  - Absent: `error instanceof StorageApiError && (error.code === 'NoSuchKey' || (error.status === 404 && error.code === undefined))` -> `{ data: false, error }`.
  - `403` / `5xx` / Network error / Timeout: **throws `error`** (never treated as absence).

---

## 2. Unresolved Verification List (Separated by Phase)

### A. Documentation Decisions
- None remaining (all Stage 5B architecture decisions closed in Revision 3).

### B. Local Implementation Checks (Before Staging Deploy)
1. Verify Deno `npm:@supabase/supabase-js@2` resolved `@supabase/storage-js` `.exists()`/`.info()`/`.remove()` behavior matches `2.120.1`.
2. Implement and pass `mediaValidator.ts` unit tests (MP4/WebM valid, fMP4, encrypted, overlapping chunks, lacing, C-9 resource limits).
3. Implement Migration 15 and statically verify all `public.*` and `public._internal_*` grants, `search_path = ''`, and `OWNER TO postgres`.

### C. Mandatory Live Staging Integration Checks (Stage 5B/5C Staging QA)
1. Verify `pg_cron`, `pg_net`, and `supabase_vault` extensions and Vault cron JWT authentication against deployed `verify_jwt = true` Edge Functions on `ddqmuztidkjnbfafmifh`.
2. Verify `public._internal_*` returns `403` to `authenticated` PostgREST callers and succeeds for `service_role`.
3. Verify live TUS `POST`/`PATCH`/`HEAD`/`DELETE` against `ddqmuztidkjnbfafmifh.storage.supabase.co`, including `PATCH` racing with `cleanup_pending` and unregistered-TUS cleanup.

---

## Safety Confirmations
- Documentation-only revision. No source code, migrations, `package.json`, or `.env.local` were modified; no SQL was executed; Production (`izywmfqcqzxrbuklorgb`) was never accessed; no commits or pushes occurred; `phase4-review.zip` remains untouched.
