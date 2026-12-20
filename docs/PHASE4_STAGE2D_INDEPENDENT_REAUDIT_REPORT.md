# Phase 4 Stage 2D — Independent Post-Remediation Security Re-Audit Report

**Re-Audit Date:** 2026-12-19  
**Workspace:** `D:\infinite` (branch `main`, base checkpoint `815669a`)  
**Target Environment Evaluated:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, currently at `9/9` applied baseline) — **Strictly read-only local audit; zero files modified in source/migrations/tests, zero migrations applied, zero Edge Functions deployed, Production (`izywmfqcqzxrbuklorgb`) untouched.**

---

## 1. Executive Summary

- **Independent Decision:** **APPROVED FOR STAGING MIGRATION REVIEW**
- **Summary Assessment:** Independent inspection of the modified SQL migrations (`10`, `11`, `13`), Edge Function worker (`worker.ts`), installed `@supabase/storage-js` SDK implementation (`StorageFileApi.ts`, `errors.ts`), Vitest suite (`phase4Stage2bSecurity.test.js`), and Staging SQL script (`phase4_stage2b_staging_verification.sql`) confirms that all four Stage 2B audit findings—including both **High-severity blockers**—have been genuinely resolved without introducing security regressions.
- **Unresolved Blocking Findings:** `0` Critical, `0` High.
- **New Minor Observations:** `2` Low/Informational operational & verification notes (neither blocks Staging migration review; live Staging execution remains mandatory after migration review approval).

---

## 2. Stage 2B Findings & Independent Verification Status

| Stage 2B Finding | Severity | Verification Status | Independent Source Evidence |
| :--- | :---: | :---: | :--- |
| **Finding 1** (`worker.ts` `.exists()` SDK semantics mismatch) | High | **VERIFIED FIXED** | [`worker.ts#L276-L388`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L276-L388) wraps `.remove()` and `.exists()` in `try/catch`, checks explicit `NoSuchKey`/`404` vs thrown non-404 errors and permission errors, and rejects malformed SDK shapes. [`phase4Stage2bSecurity.test.js#L69-L97`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js#L69-L97) models `StorageApiError(404, 'NoSuchKey')` and thrown non-404 errors accurately. |
| **Finding 2** (Privacy reversal during `'failed'` & stale `jobId` live deletion) | High | **VERIFIED FIXED** | [`20261219065835#L141-L143`](file:///D:/infinite/supabase/migrations/20261219065835_phase4_rate_limits_and_privacy_migrations.sql#L141-L143), [`20261219070229#L711-L720`](file:///D:/infinite/supabase/migrations/20261219070229_phase4_posts_media_interactions_and_hashtags.sql#L711-L720), and [`20261219070243#L71-L78`](file:///D:/infinite/supabase/migrations/20261219070243_phase4_posts_feed_and_action_rpcs.sql#L71-L78) block `is_private` reversal and new post creation while any `'failed'` migration remains unresolved. [`worker.ts#L658-L763`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L658-L763) & [`L390-L473`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L390-L473) reject stale `jobId`s (`409`), enforce `job.direction === expectedDirection`, and block `.remove()` if any `post_media` row still references `(source_bucket, object_path)`. |
| **Finding 3** (`!job` idle reset, retry thumbnail size check, empty `data.name`) | Medium | **VERIFIED FIXED** | [`worker.ts#L133-L140`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L133-L140) requires non-empty `normalizedName === objectPath`; [`L193-L206`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L193-L206) looks up source `.info()` size for thumbnails; [`L475-L541`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L475-L541) & [`L682-L719`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L682-L719) enforce `checkUserSyncInvariants()` before any `idle` reset. |
| **Finding 4** (Comments-only Staging SQL Section 3, unescaped `_`, missing `409`/stale tests) | Low | **VERIFIED FIXED** | [`20261219070243#L160`](file:///D:/infinite/supabase/migrations/20261219070243_phase4_posts_feed_and_action_rpcs.sql#L160) escapes `!_thumb!_%` with `ESCAPE '!'`; [`phase4_stage2b_staging_verification.sql#L65-L133`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql#L65-L133) contains executable PL/pgSQL checks inside `BEGIN ... ROLLBACK`; [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js#L511-L746) covers `409` race, stale `jobId`, active reference block, and metadata rejection. |

---

## 3. Stage 2C Fixes Verified Directly Against Source

1. **A. Storage `.exists()` Semantics (`deleteSourceObjectVerified`):** Confirmed against [`worker.ts#L282-L388`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L282-L388):
   - Permission denials (`isPermissionStorageError` on `.remove()` or thrown from `.exists()`) return `{ deleted: false, outcome: "permission_failure" }`.
   - Non-404 thrown errors return `{ deleted: false, outcome: "api_or_network_failure" }` inside per-item tracking rather than crashing out of the cleanup loop.
   - Missing boolean or non-object returns return `{ deleted: false, outcome: "unexpected_response" }`.
   - `stillExists === true` returns `{ deleted: false, outcome: "still_exists" }` (or classified `removeError`).
   - `stillExists === false` combined with a non-404 error returns `{ deleted: false, outcome: "unexpected_response" }`.
   - Only `stillExists === false` with `isNotFoundStorageError(existsError)` (`NoSuchKey` / `404`) or `null` error returns `deleted: true` (`"deleted_verified"` or `"already_absent"`).
2. **B. Privacy Reversal Protection:** Confirmed across all three SQL checkpoints (`uidx_media_privacy_migrations_active_user`, `guard_profile_privacy_transition`, `create_photo_post`): `'pending'`, `'processing'`, `'cleanup_pending'`, and `'failed'` consistently block `is_private` reversal and new post creation until retried to `'completed'`.
3. **C. Stale Job & Active-Reference Deletion Guard:** Confirmed:
   - Stale `body.jobId` check ([`worker.ts#L658-L680`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L658-L680)) returns `409` if a newer job row exists.
   - Lock query ([`worker.ts#L735-L756`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L735-L756)) asserts `job.direction === expectedDirection` without mutating `direction`.
   - `verifySafeToDeleteCleanupItem()` ([`worker.ts#L390-L473`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L390-L473)) performs two explicit equality queries (`storage_bucket + object_path` and `thumbnail_bucket + thumbnail_path`) plus parent `post_media` ownership verification before permitting `.remove()`.
4. **D. Sync Status Invariants:** Confirmed `checkUserSyncInvariants()` ([`worker.ts#L475-L541`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L475-L541)) checks unresolved migration jobs, mismatched `post_media` rows, and pending/failed `media_privacy_cleanup_items` before permitting an `idle` reset in the `!job || job.status === "completed"` branch. Self-healing on `idleProfileError` ([`worker.ts#L1056-L1089`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L1056-L1089)) also rolls `status` back from `'completed'` to `'failed'` if the `profiles` update errors.
5. **E. Destination & Thumbnail Verification:** Confirmed [`verifyDestinationObject`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L114-L178) rejects missing/empty `data.name`, mismatched bucket, invalid byte size, and mismatched Content-Type, and [`copyStorageObjectSafely`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L180-L274) fetches source `.info()` size before evaluating pre-existing destination thumbnails on retry.
6. **F & G. SQL Correctness & Staging Verification Script:** Confirmed consistent `SET search_path = ''`, explicit schema qualification, least-privilege grants, and executable rolled-back PL/pgSQL assertions across all 4 sections of [`phase4_stage2b_staging_verification.sql`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql).

---

## 4. New Findings / Observations Introduced by or Observed After Remediation

No blocking security or correctness defects were introduced by Stage 2C. Two minor **Low / Informational** observations remain:

1. **Low — `latestJobs` Query Order Without Secondary `id` Tie-Breaker (`worker.ts#L659-L664`):**
   - `order("created_at", { ascending: false }).limit(1)` assumes consecutive jobs for the same user have distinct `created_at` timestamps. While `uidx_media_privacy_migrations_active_user` guarantees sequential execution per user, adding `.order("id", { ascending: false })` would eliminate any sub-millisecond tie ambiguity. Non-blocking.
2. **Low — Staging SQL Section 3 Tests Helper Directly Rather Than `SET LOCAL ROLE authenticated` Storage Table DML (`phase4_stage2b_staging_verification.sql#L67-L133`):**
   - Section 3 sets `request.jwt.claim.sub` and `request.jwt.claims` cleanly and executes `private.can_upload_post_media(...)` + `guard_profile_privacy_transition`, which tests the helper and trigger logic inside `BEGIN ... ROLLBACK`, **but** running as `postgres` skips `storage.objects` table RLS evaluation (`public_posts_owner_insert_policy` / `private_posts_owner_insert_policy`). Live Storage SDK upload/delete tests on Staging are still needed to exercise Storage API + RLS end-to-end.

---

## 5. Concurrency & Data-Deletion Safety Analysis

- **`create_photo_post` vs `UPDATE public.profiles(is_private)`:** Both transactions acquire row locks on `public.profiles(id)` first (`SELECT ... FOR UPDATE` in `Migration 13#L51-L55` vs PostgreSQL row update lock on `UPDATE public.profiles`). Neither `guard_profile_privacy_transition` nor `enqueue_profile_privacy_migration` locks `posts` rows (they perform snapshot reads on `media_privacy_migrations` and `post_media JOIN posts`). Deadlock ordering is consistent.
- **Concurrent Privacy Reversal + Retry:** `uidx_media_privacy_migrations_active_user` (`WHERE status IN ('pending', 'processing', 'cleanup_pending', 'failed')`) and `guard_profile_privacy_transition()` prevent a second opposing-direction migration from being created until the unresolved migration completes.
- **Concurrent Workers:** The atomic `UPDATE ... .in("status", ["pending", "failed", "cleanup_pending"]).eq("direction", expectedDirection).maybeSingle()` lock ensures at most one worker claims a job (`409` returned to concurrent losers; `202` returned while `status = 'processing'`).
- **Active Media Deletion Safety:** No code path calls `.remove()` without first verifying zero `public.post_media` references (`storage_bucket + object_path` and `thumbnail_bucket + thumbnail_path`), `cleanupItem.user_id === targetUserId`, opposite-privacy `source_bucket`, matching `job.direction === expectedDirection`, and non-stale `jobId`.

---

## 6. SDK Semantics Verification

Verified directly against installed `@supabase/storage-js` ([`StorageFileApi.ts#L961-L1041`](file:///D:/infinite/node_modules/@supabase/storage-js/src/packages/StorageFileApi.ts#L961-L1041), [`L1179-L1197`](file:///D:/infinite/node_modules/@supabase/storage-js/src/packages/StorageFileApi.ts#L1179-L1197), and [`errors.ts#L58-L95`](file:///D:/infinite/node_modules/@supabase/storage-js/src/lib/common/errors.ts#L58-L95)):
- `.info(path)` uses `handleOperation` + `recursiveToCamel(data)` -> returns `{ data, error }`. Note: Exact hosted JSON field population (`data.name` full path vs relative, `data.contentType` vs `data.metadata.mimetype`) matches `FileObjectV2` TypeScript types locally and remains **UNVERIFIED** against live Supabase Storage until Staging execution.
- `.exists(path)` returns `{ data: true, error: null }` when present, `{ data: false, error: StorageApiError }` when `NoSuchKey`/`404`, and **throws** on all other errors. Both branches and throws are now handled faithfully in `worker.ts` and mocked accurately in `phase4Stage2bSecurity.test.js`.
- `.remove(paths)` uses `handleOperation` -> returns `{ data: FileObject[], error: null } | { data: null, error: StorageError }`.

---

## 7. SQL, RLS & Storage Review

- **Migrations 10–13:** All `SECURITY DEFINER` and `SECURITY INVOKER` functions pin `SET search_path = ''`; table and column grants follow least privilege (`anon` revoked across all Phase 4 tables; `post_media`, `hashtags`, `post_hashtags`, `media_privacy_migrations`, `media_privacy_cleanup_items` disallow direct client mutations); `storage.buckets` uses explicit validation rather than `ON CONFLICT DO UPDATE` and leaves `avatars` untouched.
- **Trigger Lock Order & Constraints:** `post_media` path/privacy check constraints (`post_media_bucket_privacy_sync_chk`, `post_media_object_path_chk`, `post_media_thumb_path_chk`), `create_photo_post` `ESCAPE '!'`, and `cleanup_expired_rate_limits` `48 hours` floor with `service_role`-only execution all check out cleanly.

---

## 8. Test Evidence & Limitations

Reported Stage 2C test run covers `10` files / `92` tests:

| Test File | Test Count | Evidence Category | Proof / Limitation |
| :--- | :---: | :--- | :--- |
| [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js) | `9` | **Mocked SDK & Mocked Edge Function Tests** | Exercises real `worker.ts` control flow with realistic `StorageApiError(NoSuchKey/404)` & thrown error mocks; **does NOT execute against real Supabase Storage or real Postgres**. |
| [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js) | `2` | **Static SQL Assertions** | String/index checks on local `.sql` files; **does NOT parse or execute SQL**. |
| [`env.test.js`](file:///D:/infinite/src/config/env.test.js), [`RouteGuards.test.jsx`](file:///D:/infinite/src/core/auth/RouteGuards.test.jsx), [`ThemeContext.test.jsx`](file:///D:/infinite/src/core/theme/ThemeContext.test.jsx), [`AuthPages.test.jsx`](file:///D:/infinite/src/features/auth/AuthPages.test.jsx), [`SettingsPage.test.jsx`](file:///D:/infinite/src/features/settings/SettingsPage.test.jsx), [`socialComponents.test.jsx`](file:///D:/infinite/src/features/social/socialComponents.test.jsx), [`profileService.test.js`](file:///D:/infinite/src/services/profileService.test.js), [`socialService.test.js`](file:///D:/infinite/src/services/socialService.test.js), [`App.test.jsx`](file:///D:/infinite/src/App.test.jsx) | `81` | **Unit & Mocked UI/Service Tests (Phases 1–3)** | Mocked Supabase clients/services for frontend shell, auth, profile, and social flows. |
| [`phase4_stage2b_staging_verification.sql`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) | `4` SQL blocks | **Prepared Staging Postgres Script** | **NOT EXECUTED.** Real Postgres triggers, constraints, `FOR UPDATE` locks, and RLS remain **UNVERIFIED** live. |
| Live Storage RLS & Real Concurrency | `0` executed | **Real Storage RLS / Concurrency Tests** | **NOT EXECUTED** locally (by design prior to Staging migration approval). |

---

## 9. Remaining Risks

1. **Unverified Live Runtime Behavior (Expected Until Staging Execution):** Live `storage.objects.metadata` keys, `/object/info/` JSON response fields, Storage API RLS under `authenticated` sessions, and multi-session PostgreSQL `FOR UPDATE` contention remain unverified against hosted Staging.
2. **Stuck `'processing'` on Uncaught Runtime Kill:** If the Deno worker is killed externally (e.g., hard wall-clock timeout) before reaching `catch`, `media_privacy_migrations.status` remains `'processing'` until an admin/maintenance lease-expiry reset is added in a later operational phase.
3. **Out-of-Band Client Storage Deletion Prior to Migration:** If an active owner manually deletes a Storage object via client `DELETE` policy before `sync-account-media-privacy` runs, the migration will fail on source download (`failed`) and lock `is_private` until that broken post is soft-deleted or repaired.

---

## 10. Final Migration-Readiness Decision

**APPROVED FOR STAGING MIGRATION REVIEW**

*(This decision confirms only that the local Stage 2C implementation has resolved the Stage 2B blockers and is ready for a separate Staging migration review. No migrations or Edge Functions have been executed or deployed; Staging remains at `9/9` applied baseline migrations and Production remains untouched.)*
