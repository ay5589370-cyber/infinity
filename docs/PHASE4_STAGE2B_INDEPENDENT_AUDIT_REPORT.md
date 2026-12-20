# Phase 4 Stage 2B — Independent Security & Implementation Audit Report

**Audit Date:** 2026-12-19  
**Workspace:** `D:\infinite` (branch `main`, checkpoint `815669a` baseline + local Stage 2B working tree)  
**Target Environment Audited Against Architecture:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, 9/9 applied baseline) — **Read-only local source audit; zero remote DB or Production (`izywmfqcqzxrbuklorgb`) operations performed.**

---

## 1. Executive Summary

- **Overall Audit Result:** **REJECTED — CRITICAL/HIGH ISSUES FOUND**
- **Ready for Migration Review / Execution:** **No.** Two **High** severity defects were identified:
  1. A guaranteed runtime failure in `sync-account-media-privacy` (`deleteSourceObjectVerified`) caused by misreading `@supabase/storage-js` `.exists()` return and throw semantics—masked locally by an inaccurate Vitest mock.
  2. A live-media deletion hazard when an account toggles `is_private` back after a `'failed'` migration job and an earlier `jobId` is subsequently retried.
- **Finding Counts by Severity:**
  - **Critical:** `0`
  - **High:** `2` *(both block Staging deployment/migration approval)*
  - **Medium:** `1`
  - **Low:** `1`
- **Database & Code State During Audit:** Completely read-only. Zero application code, SQL migrations, Edge Functions, or tests were modified, and neither Staging nor Production was touched.

---

## 2. File Inspection Record

All listed target files, Phase 2–3 baseline files, profile services, and Storage SDK sources were inspected in full or across all relevant sections:

| Category | Inspected File | Status |
| :--- | :--- | :--- |
| Migration 10 | [20261219065835_phase4_rate_limits_and_privacy_migrations.sql](file:///D:/infinite/supabase/migrations/20261219065835_phase4_rate_limits_and_privacy_migrations.sql) | Read lines 1–212 (100%) |
| Migration 11 | [20261219070229_phase4_posts_media_interactions_and_hashtags.sql](file:///D:/infinite/supabase/migrations/20261219070229_phase4_posts_media_interactions_and_hashtags.sql) | Read lines 1–788 (100%) |
| Migration 12 | [20261219070236_phase4_posts_storage_foundation.sql](file:///D:/infinite/supabase/migrations/20261219070236_phase4_posts_storage_foundation.sql) | Read lines 1–251 (100%) |
| Migration 13 | [20261219070243_phase4_posts_feed_and_action_rpcs.sql](file:///D:/infinite/supabase/migrations/20261219070243_phase4_posts_feed_and_action_rpcs.sql) | Read lines 1–992 (100%) |
| Edge Entrypoint | [index.ts](file:///D:/infinite/supabase/functions/sync-account-media-privacy/index.ts) | Read lines 1–28 (100%) |
| Edge Worker | [worker.ts](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts) | Read lines 1–735 (100%) |
| Deno Import Map | [deno.json](file:///D:/infinite/supabase/functions/sync-account-media-privacy/deno.json) | Read lines 1–6 (100%) |
| Supabase Config | [config.toml](file:///D:/infinite/supabase/config.toml) | Read lines 1–426 (100%) |
| Staging SQL Suite | [phase4_stage2b_staging_verification.sql](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) | Read lines 1–104 (100%) |
| Vitest Regression Suite | [phase4Stage2bSecurity.test.js](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js) | Read lines 1–603 (100%) |
| Phase 2–3 Baselines | [20261215225000](file:///D:/infinite/supabase/migrations/20261215225000_phase2_core_schemas_and_tables.sql), [20261215225100](file:///D:/infinite/supabase/migrations/20261215225100_phase2_security_helpers_rls_and_rpcs.sql), [20261215225200](file:///D:/infinite/supabase/migrations/20261215225200_phase2_avatars_storage_bucket.sql), [20261215230400](file:///D:/infinite/supabase/migrations/20261215230400_phase2_table_grants.sql), [20261216095148](file:///D:/infinite/supabase/migrations/20261216095148_phase2_security_remediation.sql), [20261216102727](file:///D:/infinite/supabase/migrations/20261216102727_phase3_social_security_triggers_and_rpcs.sql) | Read relevant sections & helpers (100% of files/blocks audited) |
| Frontend Integration | [profileService.js](file:///D:/infinite/src/services/profileService.js) | Read lines 1–202 (100%) |
| Storage SDK Semantics | [StorageFileApi.ts](file:///D:/infinite/node_modules/@supabase/storage-js/src/packages/StorageFileApi.ts) | Read lines 60–180, 960–1230, 1520–1606 |

No listed files were missing.

---

## 3. Security Findings

### Finding 1 — `HIGH` (Blocker): Edge Function `.exists()` Error/Throw Mismatch Causes Every Real Source Cleanup to Fail Forever

- **Severity:** High
- **File & Symbol:** [`worker.ts`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L201-L240) — `deleteSourceObjectVerified()`; mock divergence in [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js#L46-L51)
- **Line Reference:** `worker.ts` lines 211–231; `StorageFileApi.ts` lines 1015–1041 (`exists`)
- **Actual Behavior:**
  In `@supabase/storage-js` ([`StorageFileApi.ts#L1027-L1040`](file:///D:/infinite/node_modules/@supabase/storage-js/src/packages/StorageFileApi.ts#L1027-L1040)), `.exists(path)` returns `{ data: false, error: StorageApiError }` when an object does **not** exist (`NoSuchKey` or HTTP `404`), and **throws** `error` on any non-404 error (5xx, `InvalidJWT`, `NoSuchBucket`, network failure).
  However, `deleteSourceObjectVerified()` in `worker.ts` writes:
  ```ts
  const { data: stillExists, error: existsError } = await supabaseAdmin.storage
    .from(bucket)
    .exists(objectPath);

  if (existsError) {
    return {
      deleted: false,
      errorMessage: sanitizeErrorMessage(...),
    };
  }
  ```
  Meanwhile, `phase4Stage2bSecurity.test.js` line 50 mocked `.exists()` to return `{ data: false, error: null }`.
- **Exploitation / Failure Scenario:**
  1. Against real Supabase Storage, after `.remove([objectPath])` deletes a source object, `.exists(objectPath)` returns `{ data: false, error: StorageApiError('NoSuchKey') }`. Because `existsError` is truthy, `deleteSourceObjectVerified()` reports `{ deleted: false }` on **100% of successful deletions**, forcing every non-empty privacy migration permanently into `'cleanup_pending'` / `privacy_sync_status = 'failed'`.
  2. Conversely, if Storage returns a transient `500` during `.exists()`, the SDK **throws** synchronously out of the `for (const cleanupItem ...)` cleanup loop into the outer `catch` block, aborting cleanup of remaining items and regressing the job from `'processing'` to `'failed'` instead of recording `'failed'` on that item and transitioning cleanly to `'cleanup_pending'`.
- **Recommended Correction:**
  Replace `.exists(objectPath)` with `.info(objectPath)` wrapped in `try/catch` (which cleanly returns `{ data, error }` via `handleOperation`):
  - If `info` succeeds with `data` (`!error`), the source object still exists (`deleted: false`).
  - If `info` fails with `error` where `error.status === 404 || error.statusCode === '404' || error.code === 'NoSuchKey' || /not\s*found|no\s*such\s*key/i.test(error.message ?? '')`, the source object is absent (`deleted: true`).
  - Any other `error` or thrown exception returns `{ deleted: false, errorMessage }` so per-item failure tracking (`media_privacy_cleanup_items.status = 'failed'`) and `'cleanup_pending'` state transitions work deterministically.
  Update `phase4Stage2bSecurity.test.js` to mock realistic `.info()` / `.exists()` SDK responses (`StorageApiError` on 404; throw on non-404 `.exists()`).
- **Blocks Migration Approval:** **Yes.**

---

### Finding 2 — `HIGH` (Blocker): Reversing Privacy After a `'failed'` Migration Enables Live-Media Deletion on Stale `jobId` Retry

- **Severity:** High
- **File & Symbol:** [`20261219070229_phase4_posts_media_interactions_and_hashtags.sql`](file:///D:/infinite/supabase/migrations/20261219070229_phase4_posts_media_interactions_and_hashtags.sql#L704-L723) — `private.guard_profile_privacy_transition()`; [`worker.ts`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L330-L337) & [`L550-L570`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L550-L570)
- **Line Reference:** Migration 11 lines 715–718; `worker.ts` lines 330–337, 381, 550–570
- **Actual Behavior:**
  `private.guard_profile_privacy_transition()` only blocks `is_private` flips when `m.status IN ('pending', 'processing', 'cleanup_pending')`—it allows flips when `m.status = 'failed'`. Simultaneously, `worker.ts` accepts `body.jobId` matching any `user_id = targetUserId` regardless of whether a newer job or privacy direction supersedes it, computes `nextDirection` from the **current** `targetProfile.is_private`, skips Stage 1 if `post_media` already matches `targetBucket`, and executes Stage 2 cleanup blindly for every pending/failed row in `media_privacy_cleanup_items` belonging to that `jobId`.
- **Exploitation / Failure Scenario:**
  1. User (`is_private = false`) has Item 1 in `public-posts` and Item 2 in `public-posts`, and toggles `is_private = true` (Job `J1`, `direction = 'to_private'`).
  2. `J1` copies Item 1 to `private-posts`, inserts `(J1, 'public-posts', P1, 'pending')` into `media_privacy_cleanup_items`, updates `post_media` for Item 1 to `'private-posts'`, and fails while copying Item 2 -> `J1.status = 'failed'`.
  3. Because `'failed'` is not guarded, user toggles `is_private = false`. `enqueue_profile_privacy_migration` creates Job `J2` (`direction = 'to_public'`), which completes (`post_media` for Item 1 points to `'public-posts'` again).
  4. User or Admin retries `J1` passing `{ jobId: J1 }`. `worker.ts` locks `J1` (`'failed'` -> `'processing'`), sees zero mismatched `post_media` for `public-posts`, enters Stage 2 cleanup for `J1`'s `media_privacy_cleanup_items`, and **deletes `'public-posts'/P1` — destroying live production media still referenced by `public.post_media`!**
- **Recommended Correction:**
  1. In `worker.ts`, verify `job.direction === nextDirection` before processing a job (rejecting or closing stale superseded jobs whose `direction` mismatches current `targetProfile.is_private`), **and** before deleting any `(cleanupItem.source_bucket, cleanupItem.object_path)` in Stage 2, query `public.post_media` and refuse deletion if any row actively references that `(bucket, path)` as `storage_bucket/object_path` or `thumbnail_bucket/thumbnail_path`.
  2. In `guard_profile_privacy_transition()` (Migration 11), also prevent `is_private` reversal while a `'failed'` migration still has uncleaned `media_privacy_cleanup_items` (`status IN ('pending', 'failed')`) unless reconciled first, or reconcile stale failed jobs inside `enqueue_profile_privacy_migration()`.
- **Blocks Migration Approval:** **Yes.**

---

### Finding 3 — `MEDIUM` (Non-Blocker / Recommended Before Deployment): Defensive Gaps in Empty-Job Idle Reset & Retry Thumbnail Size Verification

- **Severity:** Medium
- **File & Symbol:** [`worker.ts`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L74-L80), [`L344-L357`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L344-L357), [`L467-L474`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts#L467-L474)
- **Actual Behavior:**
  1. At `worker.ts` lines 345–357 (`if (!job || job.status === "completed")`), when `job` is `null` and `targetProfile.privacy_sync_status !== 'idle'`, it resets `privacy_sync_status = 'idle'` without verifying that zero mismatched `post_media` rows or uncleaned `media_privacy_cleanup_items` remain.
  2. At lines 467–474, thumbnails pass `expectedSize = null` to `copyStorageObjectSafely()`. If an incomplete/corrupt `image/webp` file already existed at destination on retry, the pre-download check (lines 132–138) only enforces `minSize: 1` without comparing destination size to the source thumbnail's `.info()` size.
  3. At lines 74–75, `if (normalizedName && normalizedName !== objectPath)` skips validation if `data.name` is missing/empty.
- **Exploitation / Failure Scenario:**
  An anomalous missing-job state could prematurely reset `privacy_sync_status` to `'idle'` even if mismatched `post_media` rows existed; a pre-existing corrupt 10-byte WebP at destination on retry could bypass size parity verification.
- **Recommended Correction:**
  Verify `remainingCount === 0` and active uncleaned items `=== 0` before resetting `idle` when `!job`; resolve source thumbnail size via `.info()` when `expectedSize == null` if a pre-existing destination thumbnail exists; require `Boolean(normalizedName) && normalizedName === objectPath` (or log/handle Storage V2 `name` format explicitly).
- **Blocks Migration Approval:** No (recommend fixing alongside Findings 1–2).

---

### Finding 4 — `LOW` (Non-Blocker): Unexecuted Staging SQL Script, Partial Matrix Coverage & Unescaped `LIKE` Underscore Pattern

- **Severity:** Low
- **File & Symbol:** [`phase4_stage2b_staging_verification.sql`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql#L66-L78), [`20261219070243_phase4_posts_feed_and_action_rpcs.sql`](file:///D:/infinite/supabase/migrations/20261219070243_phase4_posts_feed_and_action_rpcs.sql#L160), [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js)
- **Actual Behavior:**
  1. [`phase4_stage2b_staging_verification.sql`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql#L66-L78) has not been executed against Staging, and section 3 (`can_upload_post_media` matrix) is comments-only rather than executable SQL assertions; concurrent `create_photo_post` vs `UPDATE profiles` race tests are absent.
  2. `create_photo_post` line 160 uses unescaped `_` inside `NOT LIKE (v_uid::text || '/' || p_post_id::text || '_thumb_%')`. Although `post_media_thumb_path_chk` (`Migration 11` line 101) rejects invalid patterns at insert time, `NOT LIKE` evaluates `_` as a single-character wildcard before failing on the table constraint.
  3. `phase4Stage2bSecurity.test.js` does not test a `409` atomic lock collision (`lockError || !lockedJob`) or privacy reversal after a `'failed'` job.
- **Recommended Correction:**
  Escape `!_` with `ESCAPE '!'` (or use `~`) at `Migration 13` line 160; convert Staging verification section 3 into executable transactional assertions + concurrent RPC test instructions; add `409` lock-race and stale-`jobId` tests to `phase4Stage2bSecurity.test.js`.
- **Blocks Migration Approval:** No.

---

## 4. Security Checklist

| Area | Check | Status | Audit Evidence / Notes |
| :--- | :--- | :---: | :--- |
| **A. Storage Privacy** | `can_upload_post_media` binds `auth.uid()`, active profile, folder ownership & `is_private` bucket match | **PASS** | `Migration 12` lines 133–195 (`p_uid IS DISTINCT FROM (select auth.uid())`, `account_status = 'active'`, `NOT v_is_private` vs `v_is_private`, anchored regex). |
| **A. Storage Privacy** | `INSERT` policies invoke `can_upload_post_media`; no `UPDATE`/upsert; `DELETE` active-owner isolated; `avatars` unchanged | **PASS** | `Migration 12` lines 204–251. No `UPDATE` policy created; `DELETE` checks `array_length(foldername) >= 1`, `folder[1] = uid`, `is_active_user`. Live client Storage `DELETE` + `SELECT` policy interaction on `private-posts` is **UNVERIFIED** against hosted Storage. |
| **B. Privacy Race** | `create_photo_post` locks `public.profiles(id) FOR UPDATE` first; reads `is_private` & `account_status` post-lock | **PASS** | `Migration 13` lines 48–81. Lock order (`profiles` -> `posts`/`post_media`) matches `UPDATE public.profiles` triggers (which do not lock `posts`). Live Postgres lock testing is **UNVERIFIED**. |
| **B. Privacy Race** | `cleanup_pending` handled consistently; no privacy reversal race on incomplete migrations | **PARTIAL** | `guard_profile_privacy_transition` & `create_photo_post` block `pending`, `processing`, `cleanup_pending`, but allow `is_private` reversal during `'failed'` (see **Finding 2**). |
| **C. Edge Function** | JWT validation, active account, owner/admin authorization, atomic job lock | **PASS** | `config.toml` `verify_jwt = true`; `worker.ts` lines 259–310 (`auth.getUser(token)`, `account_status === 'active'`, owner or admin); lines 382–393 atomic `.in('status', ['pending','failed','cleanup_pending'])` lock (`202` / `409`). |
| **C. Edge Function** | Durable cleanup queue persisted pre-`post_media` mutation; source deletion & `.exists()` semantics; stale retry safety | **FAIL** | Persist-before-update is correct (`worker.ts:486–517`), **but** `.exists()` returns `error` on 404 and throws on non-404 (**Finding 1**), and stale `jobId` retry after `is_private` reversal can delete live objects (**Finding 2**). |
| **D. Dest Verification** | `verifyDestinationObject` checks path, bucket, size & Content-Type via `.info()`, honest non-pixel-decode doc | **PARTIAL** | Core checks (`worker.ts:55–119`) work and non-pixel limitation is documented, **but** retry thumbnail size parity & non-empty `data.name` guards have gaps (**Finding 3**). |
| **E. Rate Limits** | Atomic upsert window, bounded `cleanup_expired_rate_limits` with `>= 48h` floor & `service_role` only | **PASS** | `Migration 10` lines 18–114: atomic `ON CONFLICT DO UPDATE`, `GREATEST(..., interval '48 hours')`, `ctid` batch (`1..50000`), `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role`. Live Postgres execution **UNVERIFIED**. |
| **F. Storage Buckets** | Explicit create-or-validate without `DO UPDATE`; checks `public`, `file_size_limit`, sorted MIME list; `avatars` untouched | **PASS** | `Migration 12` lines 5–54; `ARRAY['image/jpeg', 'image/png', 'image/webp']` is lexicographically sorted, matching `array_agg(m ORDER BY m)`. Live `storage.buckets` test **UNVERIFIED**. |
| **G. RLS & Definers** | RLS enabled, minimal grants, `OWNER TO postgres`, `SET search_path = ''`, qualified refs, active checks before admin | **PASS** | Verified across all 14 `SECURITY DEFINER` and 6 `SECURITY INVOKER` functions in Migrations 10–13 and all new tables (`media_privacy_migrations`, `media_privacy_cleanup_items`, `posts`, `post_media`, `post_likes`, `comments`, `saved_posts`, `hashtags`, `post_hashtags`). |
| **H. Phase 2–3 Integration** | Compatible with `profiles` 17-col `SELECT` / 8-col `UPDATE`, `is_active_user`, `is_admin`, `can_view_user_content`, `profileService.js` | **PASS** | `profileService.js` uses `SELF_PROFILE_COLUMNS` (excludes `privacy_sync_status`); triggers run `SECURITY DEFINER` without breaking `authenticated` privileges; migration timestamps order strictly after `20261219053029`. |

---

## 5. Edge Function State Machine

Actual execution lifecycle implemented in [`worker.ts`](file:///D:/infinite/supabase/functions/sync-account-media-privacy/worker.ts):

```mermaid
flowchart TD
    Req["POST + Bearer JWT -> auth.getUser() -> active & owner/admin"]
    NoJob{"Job found & status != completed?"}
    Proc{"status == 'processing'?"}
    Lock["Atomic UPDATE: pending|failed|cleanup_pending -> processing"]
    Copy["Stage 1: Batch post_media mismatch -> copyStorageObjectSafely -> info() verify"]
    Queue["Upsert media_privacy_cleanup_items (status='pending') BEFORE post_media update"]
    MutDB["Update post_media buckets + migrated_items"]
    Inv1{"Remaining mismatched post_media == 0?"}
    Clean["Stage 2: Loop cleanup_items (pending|failed) -> remove() + exists() [BUG: Finding 1]"]
    Inv2{"Uncleaned cleanup_items == 0?"}
    CP["status = 'cleanup_pending', profile.privacy_sync_status = 'failed' (HTTP 500)"]
    Done["status = 'completed', profile.privacy_sync_status = 'idle' (HTTP 200)"]
    Fail["catch: status = 'failed', retry_count + 1, profile.privacy_sync_status = 'failed' (HTTP 500)"]

    Req --> NoJob
    NoJob -->|"No job / completed -> reset idle [Finding 3]"| Done
    NoJob -->|"pending|failed|cleanup_pending|processing"| Proc
    Proc -->|"Yes"| R202["HTTP 202 processing"]
    Proc -->|"No"| Lock
    Lock -->|"0 rows"| R409["HTTP 409 conflict"]
    Lock -->|"Locked"| Copy
    Copy --> Queue --> MutDB --> Inv1
    Inv1 -->|"error / > 0"| Fail
    Inv1 -->|"0"| Clean
    Clean -->|"exists() throws on 5xx [Finding 1]"| Fail
    Clean -->|"exists() returns error on 404 [Finding 1]"| Inv2
    Inv2 -->|"> 0"| CP
    Inv2 -->|"== 0"| Done
```

- **State & Sync Coupling:** `media_privacy_migrations` and `profiles.privacy_sync_status` stay coupled on explicit `cleanup_pending`/`failed`/`completed` exits (each DB update checks `.error` individually without blind `Promise.all`). However, `cleanup_pending` currently triggers spuriously on **every** real deletion because of Finding 1, and retrying a stale `jobId` after a `'failed'` job + `is_private` reversal threatens live data because of Finding 2.

---

## 6. Concurrency Analysis

1. **`create_photo_post` vs `UPDATE public.profiles(is_private)` Lock Order:**
   - **Tx A (`create_photo_post`):** Acquires row lock on `public.profiles(id = v_uid)` via `SELECT ... FOR UPDATE` (`Migration 13` lines 51–55), checks `account_status`, `client_upload_id`, `media_privacy_migrations`, validates `v_is_private` bucket alignment, then inserts into `public.posts` (trigger `trg_posts_sync_count` updates the already-locked `public.profiles` row) and `public.post_media`.
   - **Tx B (`UPDATE public.profiles SET is_private = ...`):** PostgreSQL locks `public.profiles(id = v_uid)` first on `UPDATE`, executes `BEFORE UPDATE` `guard_profile_privacy_transition()` (reads `media_privacy_migrations`), executes `AFTER UPDATE` `enqueue_profile_privacy_migration()` (MVCC snapshot read of `post_media JOIN posts` with no row lock; inserts into `media_privacy_migrations`; updates `profiles.privacy_sync_status` on the already-locked row).
   - **Result:** Consistent `public.profiles(id)`-first locking prevents ABBA deadlocks and TOCTOU privacy/bucket mismatches between `create_photo_post` and `is_private` flips.
2. **Duplicate / Concurrent Worker Invocations:**
   - While a worker holds `status = 'processing'`, new calls return `202` (`worker.ts:369–379`).
   - Two simultaneous callers racing past `job.status !== 'processing'` compete on `UPDATE media_privacy_migrations SET status = 'processing' WHERE id = job.id AND status IN ('pending', 'failed', 'cleanup_pending')`. PostgreSQL's row lock allows exactly one winner; the loser receives `null` from `.maybeSingle()` and exits cleanly with `409`.
   - **Caveat:** If a worker crashes mid-execution without reaching `catch` (hard runtime timeout / OOM kill), `job.status` can stay `'processing'` with no stale-lock lease timeout recovery (an operational reliability consideration for Phase 7/11).
3. **Upload-Time vs Flip Race:**
   - Storage uploads (`INSERT INTO storage.objects`) run in separate HTTP transactions before `create_photo_post`. If privacy flips mid-upload (when prior posts = `0`), subsequent `create_photo_post` locks `profiles` and rejects the mismatched bucket cleanly.

---

## 7. RLS and Storage Audit

### Tables (Migrations 10 & 11)

| Table | RLS | Client Grants (`authenticated` / `anon`) | Policy Summary | Helpers Used |
| :--- | :---: | :--- | :--- | :--- |
| `private.rate_limits` | N/A (`private`) | **None** (`REVOKE ALL`) | Not exposed to Data API (`schemas = ["public", "graphql_public"]`) | `check_rate_limit`, `cleanup_expired_rate_limits` |
| `public.media_privacy_migrations` | Yes | `SELECT` (`authenticated`); `anon`: None | `is_active_user` AND (`user_id = uid` OR `is_admin`) | `is_active_user`, `is_admin` |
| `public.media_privacy_cleanup_items` | Yes | `SELECT` (`authenticated`); `anon`: None | `is_active_user` AND (`user_id = uid` OR `is_admin`) | `is_active_user`, `is_admin` |
| `public.posts` | Yes | `SELECT`, `UPDATE(caption, location, comments_disabled)`; `anon`: None | `SELECT`: active caller & (`active`+viewable OR admin); `UPDATE`: active owner | `is_active_user`, `can_view_user_content`, `is_admin` |
| `public.post_media` | Yes | `SELECT` (`authenticated`); `anon`: None | `SELECT`: active caller & parent post visible/admin; client writes denied | `is_active_user`, `can_view_user_content`, `is_admin` |
| `public.post_likes` | Yes | `SELECT, INSERT, DELETE` (`authenticated`) | Active caller, unblocked liker, visible active post | `is_active_user`, `is_blocked_between`, `can_view_user_content` |
| `public.comments` | Yes | `SELECT`, `INSERT(post_id,parent_id,body)`, `UPDATE(body)` | Active caller, unblocked commenter, visible active post | `is_active_user`, `is_blocked_between`, `can_view_user_content`, `is_admin` |
| `public.saved_posts` | Yes | `SELECT, INSERT, DELETE` (`authenticated`) | Strictly owner (`user_id = uid`) + active + visible active post | `is_active_user`, `can_view_user_content` |
| `public.hashtags` / `public.post_hashtags` | Yes | `SELECT` (`authenticated`); writes trigger-only | `hashtags`: active user; `post_hashtags`: parent post visible/admin | `is_active_user`, `can_view_user_content`, `is_admin` |

### Storage Buckets & Policies (Migration 12)

| Bucket | Public | Limit | MIME Types | `SELECT` | `INSERT` | `UPDATE` | `DELETE` |
| :--- | :---: | :---: | :--- | :--- | :--- | :---: | :--- |
| `avatars` *(Phase 2, untouched)* | `true` | 2 MB | jpeg, png, webp | Public | `folder[1]=uid` + `can_upload_avatar` | Owner | Owner |
| `public-posts` | `true` | 30 MB | jpeg, png, webp | `TO public` | `can_upload_post_media` (`is_private=false`, active owner, path regex) | **Denied** | Active owner folder (`array_length >= 1`, `folder[1]=uid`) |
| `public-thumbnails` | `true` | 1 MB | jpeg, png, webp | `TO public` | `can_upload_post_media` (`is_private=false`, active owner, `_thumb_` regex) | **Denied** | Active owner folder |
| `private-posts` | `false` | 30 MB | jpeg, png, webp | `can_view_post_storage_object` (active caller, owner/follower/admin + active post) | `can_upload_post_media` (`is_private=true`, active owner, path regex) | **Denied** | Active owner folder |
| `private-thumbnails` | `false` | 1 MB | jpeg, png, webp | `can_view_post_storage_object` | `can_upload_post_media` (`is_private=true`, active owner, `_thumb_` regex) | **Denied** | Active owner folder |

---

## 8. Test Evidence

| Verification Category | Coverage Observed | Limitations / Status |
| :--- | :--- | :--- |
| **1. Static SQL / Source Assertions** | 3 assertions in [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js#L539-L603) checking substrings (`cleanup_pending`, `48 hours`, `DO UPDATE` absence, `can_upload_post_media`, `FOR UPDATE` position, `SET search_path = ''` counts). | Does **not** parse/execute PostgreSQL SQL, verify triggers/indexes, or detect the `'failed'`-reversal flaw (**Finding 2**) or `NOT LIKE` unescaped `_` (**Finding 4**). |
| **2. Mocked Edge Function Tests** | 6 tests in [`phase4Stage2bSecurity.test.js`](file:///D:/infinite/src/tests/phase4Stage2bSecurity.test.js#L286-L537) against `handlePrivacySyncRequest`, `verifyDestinationObject`, and `copyStorageObjectSafely` using in-memory `createMockSupabase`. | `.exists()` mock returns `{ data: false, error: null }` instead of SDK's `{ data: false, error: StorageApiError(NoSuchKey) }` / thrown non-404 errors — **giving a false-positive pass over Finding 1**. Missing `409` lock-race and stale-`jobId` reversal tests. |
| **3. Real PostgreSQL Integration Tests** | [`phase4_stage2b_staging_verification.sql`](file:///D:/infinite/supabase/tests/phase4_stage2b_staging_verification.sql) prepared for buckets, `search_path`, and `cleanup_expired_rate_limits`. | **UNEXECUTED.** Has not been run on Staging (`9/9` untouched). Section 3 (`can_upload_post_media` matrix) is comments only. |
| **4. Actual Concurrency Tests** | None executed. | `create_photo_post` vs `UPDATE profiles(is_private)` `FOR UPDATE` serialization and Edge Function `409` lock contention are **UNVERIFIED** under real concurrent sessions. |
| **5. Actual Supabase Storage RLS Tests** | None executed. | Real Storage API `upload()` / `remove()` / `info()` / Signed URL checks under `public`, `authenticated` (public/private/blocked/suspended/cross-user) are **UNVERIFIED**. |

---

## 9. Migration Readiness Decision

**REJECTED — CRITICAL/HIGH ISSUES FOUND**

*(Source-code audit decision only; does not authorize any migration or deployment.)*

---

## 10. Required Next Steps

Before requesting Stage 2 migration approval again:

1. **Fix Finding 1 (`worker.ts` + Vitest mock):** Replace `.exists()` in `deleteSourceObjectVerified()` with `try/catch`-wrapped `.info(objectPath)` checking explicit `404` / `NoSuchKey` as absent (`deleted: true`), and returning `{ deleted: false, errorMessage }` on all non-404 errors. Update `phase4Stage2bSecurity.test.js` mocks to match real `@supabase/storage-js` return/throw behavior.
2. **Fix Finding 2 (`Migration 11` + `worker.ts`):** Guard `worker.ts` against stale `job.direction !== nextDirection` retries and assert `NOT EXISTS` in `public.post_media` before deleting any `(source_bucket, object_path)` in Stage 2 cleanup; prevent or reconcile uncleaned `'failed'` migrations before allowing `is_private` reversal.
3. **Address Finding 3 & Finding 4:** Add `remainingCount`/`uncleaned` validation before resetting `idle` when `!job`, check source thumbnail size parity on retry and non-empty `data.name` in `verifyDestinationObject()`, escape `_` or use regex at `Migration 13` line 160, add `409`/stale-`jobId` Vitest tests, and expand `phase4_stage2b_staging_verification.sql` section 3 into executable transactional assertions.
4. **Re-audit & Run Live Staging QA:** After local fixes pass review, apply Migrations 10–13 and deploy `sync-account-media-privacy` strictly to `infinity-staging` (`ddqmuztidkjnbfafmifh`), execute the Staging SQL + live Storage SDK/concurrency suite, and inspect Security Advisors before Stage 3 begins.
