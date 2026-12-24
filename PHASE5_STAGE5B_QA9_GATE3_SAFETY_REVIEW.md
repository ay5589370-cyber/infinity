# Infinity Phase 5 Stage 5B — QA-9 Gate 3 Safety Review (Pre-Execution Only, Final)

**Workspace:** `D:\infinite`  
**Target Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production Environment:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Deployed Target Function (from existing evidence):** `cleanup-published-reels` (`ACTIVE`, `version: 2`, `verify_jwt: true`, `ezbr_sha256: 49b38c8da9f6166ef4564ef430892c5d6fe70d98a18a333774ad2df0e72e2d4d`)  
**Mode:** Strictly Read-Only Pre-Execution Safety Review (Gate 3 NOT executed)

---

## 1. Executive Verdict

**`SAFE WITH CONDITIONS` (for `QA-9.1` HTTP auth/method/JSON checks only); `QA-9.3` EXPLICITLY `BLOCKED` — DO NOT EXECUTE**

1. **`QA-9.3` (`BLOCKED` — Recommended NOT to execute):** `_internal_claim_published_reel_cleanup_items` claims globally across all users with no `user_id`/`reel_id` filter, and scheduled cron `jobid: 2` (`*/5 * * * *`) remains active. A read-only preflight cannot provide transactional isolation against unrelated rows becoming eligible during invocation. Because safe per-test isolation cannot be demonstrated without changing the approved architecture, **`QA-9.3` is classified `BLOCKED`**.
2. **`QA-9.1` (`SAFE WITH CONDITIONS`):** Only `GET` (`405`), unauthenticated `POST` (`401`), `qa_public_a` `POST` (`403`), and `pg_net` `POST` `"{bad"` (`400`) avoid touching the queue; `'{"limit":5}'` (`200`) must only run if the Section 4 preflight confirms `0` eligible/temporarily-ineligible/anomalous rows.
3. **`QA-9.2` (2-connection `SKIP LOCKED`), live Deno fault injection (`QA-9.4`/`QA-9.7`), `QA-9.8B`, and `QA-9.9`:** Remain **`BLOCKED`** from live Gate 3 execution.

---

## 2. Files & Source Sections Inspected

- `PHASE5_STAGE5B_QA9_TEST_PLAN.md` (lines `1–83`)
- `PHASE5_STAGE5B_QA9_SAFETY_REVIEW.md` (lines `1–38`)
- `PHASE5_STAGE5B_QA9_GATE2_EXECUTION_REPORT.md` (lines `1–38`)
- `PHASE5_STAGE5B_SECONDARY_SESSION_EXPIRY_VERIFICATION.md`
- `PHASE5_STAGE5B_PROGRESS.md` (lines `1–15`)
- `supabase/functions/cleanup-published-reels/{worker.ts,index.ts}`
- `supabase/functions/init-reel-tus-upload/worker.ts`
- `supabase/functions/verify-and-finalize-reel/worker.ts`
- `supabase/migrations/20261220162000_phase5_reels_database_and_storage_foundation.sql` (`published_reel_cleanup_items`, `reels`, `private.can_upload_reel_media` lines `1481–1554`)
- `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql` (`reserve_reel_upload`, `soft_delete_reel`, `_internal_claim_published_reel_cleanup_items` lines `1217–1256`)
- `supabase/migrations/20261222090500_fix_get_reels_feed_profile_columns.sql` (lines `1–100`)
- `src/tests/phase5Qa9CleanupRemediation.test.js` (lines `1–120`)

---

## 3. Gate 3 Test-by-Test Safety Matrix

| Test | Mechanism & Auth | Test Data & Ownership | Expected Result | Testable in Gate 3? |
|---|---|---|---|---|
| **QA-9.1** | HTTP `GET`, unauth `POST`, `qa_public_a` `POST`; `pg_net` `POST` `"{bad"` (and `'{"limit":5}'` only when queue empty) using inline Vault `reel_cleanup_cron_jwt` | `0` eligible/temporarily-ineligible/anomalous rows; no fixture created | `405`, `401`, `403`, `400`, `200` (`claimed: 0`) | **Yes (with Section 4 preflight)** |
| **QA-9.3** | Global `cleanup-published-reels` worker against `qa_public_b` synthetic fixture | Global claim cannot isolate unrelated rows transactionally | N/A — **`BLOCKED`** | **No (`BLOCKED` — do not execute)** |
| **QA-9.8B** | Worker `validatePublishedCleanupItemLocation` (`worker.ts:28–66`) | Wrong owner prefix / wrong bucket | Throws before Storage | **No (Vitest only)** |
| **QA-9.9** | Traversal / untrusted URLs (`isTrustedTusUploadUrl`) | Malformed paths/URLs | Rejects before Storage/`fetch` | **No (Vitest only)** |

---

## 4. Mandatory Read-Only Queue Preflight SQL (Exact Migration 15 Eligibility)

Per `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql:1233–1238`, `_internal_claim_published_reel_cleanup_items` claims rows matching:
```sql
c.retry_count < 10
AND (
  c.status = 'pending'
  OR (c.status = 'failed' AND (c.next_retry_at IS NULL OR c.next_retry_at <= pg_catalog.now()))
  OR (c.status = 'processing' AND c.lease_expires_at < pg_catalog.now())
)
```

Execute all five read-only queries before any Gate 3 `pg_net` invocation:

```sql
-- 1. Currently eligible rows (must be 0 unrelated rows)
SELECT id, reel_id, user_id, media_role, storage_bucket, object_path, status, retry_count, claim_token, lease_expires_at, next_retry_at, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count < 10
  AND (
    status = 'pending'
    OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= pg_catalog.now()))
    OR (status = 'processing' AND lease_expires_at < pg_catalog.now())
  )
ORDER BY created_at ASC;

-- 2. Temporarily ineligible rows (backoff / active lease — must also be 0 unrelated rows)
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, next_retry_at, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count < 10
  AND (
    (status = 'failed' AND next_retry_at > pg_catalog.now())
    OR (status = 'processing' AND lease_expires_at >= pg_catalog.now())
  )
ORDER BY created_at ASC;

-- 3. All exhausted rows (retry_count >= 10, regardless of status)
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, last_error, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count >= 10
ORDER BY created_at ASC;

-- 4. Anomalous / unexpected queue states (MUST BE 0 ROWS — STOP IMMEDIATELY IF NON-EMPTY)
--    Includes processing rows with NULL lease_expires_at (never reclaimable) and any state outside Queries 1-3 & 'deleted'
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, next_retry_at, last_error, created_at
FROM public.published_reel_cleanup_items
WHERE (status = 'processing' AND lease_expires_at IS NULL)
   OR (
     retry_count < 10
     AND status NOT IN ('pending', 'processing', 'failed', 'deleted')
   )
ORDER BY created_at ASC;

-- 5. Scheduled cron jobid = 2 state and latest runs
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobid = 2;
SELECT runid, status, return_message, start_time, end_time FROM cron.job_run_details WHERE jobid = 2 ORDER BY start_time DESC LIMIT 5;
```

**Stop Conditions:** Any row in Query 1 (unrelated eligible), Query 2 (unrelated temporarily ineligible), or Query 4 (anomalous state such as `processing` with `lease_expires_at IS NULL`) **MUST STOP Gate 3 (`BLOCKED`)**.

---

## 5. Global Queue Interference Analysis (`QA-9.3` `BLOCKED`)

- `_internal_claim_published_reel_cleanup_items` claims globally (`ORDER BY c.created_at ASC`) with **no** `user_id` or `reel_id` filter, and `jobid: 2` (`*/5 * * * *`) remains active and unmodified.
- A read-only preflight does **not** provide transactional isolation: any unrelated item becoming eligible between preflight and `cleanup-published-reels` execution will be claimed by the global worker.
- Because safe isolation cannot be guaranteed without altering the approved global-queue architecture, **`QA-9.3` is classified `BLOCKED` and recommended NOT to be executed** in Gate 3.

---

## 6. `QA-9.3` Source-Backed Upload & Cleanup Lifecycle (Reference Only — `BLOCKED`)

Per `private.can_upload_reel_media` (`Migration 14:1481–1554`), Storage `INSERT` into `private-reels` or `private-thumbnails` is **only** authorized when `auth.uid() = p_uid`, `private.is_active_user(p_uid)`, no unresolved `media_privacy_migrations`, regex matches `<uid>/<session_id>/...mp4|webm` or `<uid>/<session_id>_reel_thumb_...webp`, **and** a matching `status = 'reserved'`, `expires_at > now()` row exists in `public.reel_upload_sessions`:

1. **Reserve (`public.reserve_reel_upload`):**
   - **Call:** `public.reserve_reel_upload(p_idempotency_key uuid, 'video/mp4', <duration_s>, <byte_size>)`
   - **Response (`jsonb`):** `{ id, status: 'reserved', storage_bucket: 'private-reels', object_path, thumbnail_bucket: 'private-thumbnails', thumbnail_path, tus_upload_id: null, expires_at, idempotent_replay }`.
2. **Upload Video (`private-reels`):**
   - `<= 6 MiB`: Authenticated `storage.from('private-reels').upload(object_path, bytes, { contentType: 'video/mp4', upsert: false })` (authorized via `can_upload_reel_media`).
   - `> 6 MiB`: `POST /functions/v1/init-reel-tus-upload` (`{ sessionId, uploadLength }` -> `{ uploadUrl, tusUploadId, idempotent }`) followed by authenticated TUS `PATCH` chunks to `uploadUrl`.
3. **Upload Thumbnail (`private-thumbnails`):**
   - Authenticated `storage.from('private-thumbnails').upload(thumbnail_path, webpBytes, { contentType: 'image/webp', upsert: false })` (authorized via `can_upload_reel_media`).
4. **Verify & Commit (`POST /functions/v1/verify-and-finalize-reel`):**
   - **Request:** `{ sessionId, caption: '[<qaRunId>] QA-9.3', audioTitle: 'Original Audio', commentsDisabled: false }`
   - **Response (`200`):** `{ ok: true, reelId, idempotent }` (`public.reels` created `status = 'active'`).
5. **Soft-Delete (`public.soft_delete_reel(p_reel_id uuid)`):**
   - **Response (`jsonb`):** `{ id, status: 'deleted_by_user' }`; enqueues `2` `pending` rows in `public.published_reel_cleanup_items` (`video` -> `private-reels`, `thumbnail` -> `private-thumbnails`).

---

## 7. Authentication & Secret-Handling Review

- `handleCleanupPublishedReelsHttp` (`worker.ts:168–200`) enforces `POST` (`405`), non-empty bearer token (`401`), and `isServiceRoleAuthorized` (`403` for `authenticated`/`anon`).
- `reel_cleanup_cron_jwt` is retrieved inline inside `net.http_post(...)` from `vault.decrypted_secrets` and is never `SELECT`-ed, printed, or logged.

---

## 8. Exact `pg_net` Dispatch Attribution Protocol

1. Capture **both** exact dispatch timestamp (`clock_timestamp()`) and `pg_net` `request_id` atomically:
   ```sql
   SELECT clock_timestamp() AS dispatch_ts, net.http_post(...) AS request_id;
   ```
2. Retrieve the exact HTTP response by ID:
   ```sql
   SELECT id, status_code, content, error_msg, created
   FROM net._http_response
   WHERE id = <request_id>;
   ```
3. Establish the manual invocation window `[dispatch_ts, response.created]` and correlate **all** signals:
   - `dispatch_ts`, `request_id`, and `net._http_response.created` (confirming `dispatch_ts <= response.created` and `status_code = 200`).
   - `cron.job_run_details` (`jobid = 2`, `start_time`, `end_time`) confirming **zero** scheduled cron runs overlapped `[soft_delete_at, response.created]`.
   - `published_reel_cleanup_items.claim_token` and `updated_at` falling strictly inside `[dispatch_ts, response.created]`.
4. **A shared `claim_token` alone does NOT prove manual attribution.** If any `jobid = 2` cron run overlapped `[soft_delete_at, response.created]` or any timestamp falls outside `[dispatch_ts, response.created]`, classify attribution as **`BLOCKED`**.

---

## 9. Non-Authorization Statement

**This document is a pre-execution safety review ONLY. It does not authorize executing Gate 3, invoking Edge Functions, running `pg_net`, or modifying Staging or Production.**
