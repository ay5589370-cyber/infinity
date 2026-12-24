# Infinity Phase 5 — Stage 5B QA-9.1 Execution Plan (Gate 3)

**Workspace:** `D:\infinite`  
**Target Project:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production Project:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Target Endpoint:** `https://ddqmuztidkjnbfafmifh.supabase.co/functions/v1/cleanup-published-reels` (deployed `version: 2`, `verify_jwt: true`)  
**Plan Status:** **Planning Completed — Execution NOT Authorized (`QA-9.1` not yet passed; `QA-9.3` remains `BLOCKED`; Stage 5B remains `OPEN`; Stage 5C remains `BLOCKED`)**

---

## 1. Strict Scope & Test Cases (`QA-9.1` Only)

| Case | Method & Auth Identity | Request | Expected HTTP / Body | Notes |
|---|---|---|---|---|
| **1. Method Rejection** | `GET` with valid `qa_public_a` JWT (passes `verify_jwt = true` gateway so `Deno.serve` runs) | Empty body | `405` `{ "error": "Method not allowed" }` | `cleanup-published-reels/worker.ts:172–174` |
| **2. Unauthenticated POST** | `POST` with no `Authorization` header | `{}` | `401` | Rejected by gateway (`verify_jwt = true`) / `worker.ts:176–178` |
| **3. Ordinary User POST** | `POST` with `qa_public_a` (`authenticated` JWT) | `{}` | `403` `{ "error": "Forbidden: service_role required" }` | `worker.ts:180–182` (`isServiceRoleAuthorized`) |
| **4. Malformed JSON (Privileged)** | `pg_net` (`0.20.4`) `net.http_post` with Vault `reel_cleanup_cron_jwt` | Raw malformed JSON `"{bad` | **`BLOCKED / NOT TESTABLE THROUGH PG_NET`** | `net.http_post` (`pg_net 0.20.4`) accepts `body jsonb DEFAULT '{}'::jsonb` only (no `text`/`bytea` body overload). Passing malformed `'{bad'::jsonb` (or `'"{bad'::jsonb`) fails PostgreSQL `jsonb` parsing before HTTP dispatch (`invalid input syntax for type json`), while valid JSON strings such as `'"{bad"'::jsonb` or `to_jsonb('"{bad"'::text)` serialize as valid JSON (`typeof parsed !== "object"` -> `200` in `worker.ts:162–164`), not malformed HTTP JSON. Do **not** expose the Vault JWT or introduce another privileged credential to send raw malformed JSON from a client. Covered locally by Vitest (`phase5Qa9CleanupRemediation.test.js`). |
| **5. Valid Privileged Batch (`{"limit":5}`)** | `pg_net` `POST` using inline `vault.decrypted_secrets` (`reel_cleanup_cron_jwt`) | `{"limit":5}` | `200` `{ "claimed": 0, "completed": 0, "failed": 0, "errors": [] }` | **Execute ONLY if Section 2 preflight & immediate recheck prove queue is completely clean.** |

---

## 2. Mandatory Read-Only Safety Preflight (Before Any Privileged Request)

Per `20261221222000_phase5_stage5b_reels_rpcs.sql:1233–1238`, `_internal_claim_published_reel_cleanup_items` claims rows matching:
`retry_count < 10 AND (status = 'pending' OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= now())) OR (status = 'processing' AND lease_expires_at < now()))`.

Execute these exact read-only queries first (and re-run Queries 1–4 immediately before dispatching `{"limit":5}`):

```sql
-- 1. Currently eligible rows (REQUIRE: 0 rows)
SELECT id, reel_id, user_id, media_role, storage_bucket, object_path, status, retry_count, claim_token, lease_expires_at, next_retry_at, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count < 10
  AND (
    status = 'pending'
    OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= pg_catalog.now()))
    OR (status = 'processing' AND lease_expires_at < pg_catalog.now())
  )
ORDER BY created_at ASC;

-- 2. Temporarily ineligible rows (backoff / active lease — REQUIRE: 0 rows)
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, next_retry_at, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count < 10
  AND (
    (status = 'failed' AND next_retry_at > pg_catalog.now())
    OR (status = 'processing' AND lease_expires_at >= pg_catalog.now())
  )
ORDER BY created_at ASC;

-- 3. All exhausted rows (retry_count >= 10, regardless of status — REQUIRE: 0 rows)
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, last_error, created_at
FROM public.published_reel_cleanup_items
WHERE retry_count >= 10
ORDER BY created_at ASC;

-- 4. Anomalous / unexpected queue states (REQUIRE: 0 rows)
SELECT id, reel_id, user_id, media_role, status, retry_count, claim_token, lease_expires_at, next_retry_at, last_error, created_at
FROM public.published_reel_cleanup_items
WHERE (status = 'processing' AND lease_expires_at IS NULL)
   OR (retry_count < 10 AND status NOT IN ('pending', 'processing', 'failed', 'deleted'))
ORDER BY created_at ASC;

-- 5. Confirm cron jobid = 2 remains active and unmodified, and check recent runs
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobid = 2;
SELECT runid, status, return_message, start_time, end_time FROM cron.job_run_details WHERE jobid = 2 ORDER BY start_time DESC LIMIT 5;
```

**Interpretation & Stop Conditions:**
- Nonzero counts in Query 2 or Query 3 are **not** eligible right now, **but** indicate unresolved or terminal cleanup work on Staging; for `QA-9.1` Case 5 (`{"limit":5}`), require **zero** rows across **all four** queries (Queries 1–4) because any temporarily ineligible row could become eligible mid-run and anomalous `processing` rows with `NULL` lease indicate broken state.
- If any query returns a row, **skip Case 5 (`{"limit":5}`) and mark that portion `BLOCKED`**.
- **Never** pause, disable, reschedule, modify, or delete `cron.job` `jobid = 2`.

---

## 3. Privileged `pg_net` Dispatch & Bounded Response Retrieval

- Retrieve `reel_cleanup_cron_jwt` inline from `vault.decrypted_secrets` inside `net.http_post(...)`. Never `SELECT`, return, print, or log the JWT or `Authorization` header.
- Dispatch Case 5 (`{"limit":5}`) only after clean preflight + immediate recheck, capturing `dispatch_ts` and `request_id` in one statement:

```sql
SELECT
  clock_timestamp() AS dispatch_ts,
  net.http_post(
    url := 'https://ddqmuztidkjnbfafmifh.supabase.co/functions/v1/cleanup-published-reels',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'reel_cleanup_cron_jwt' LIMIT 1)
    ),
    body := '{"limit":5}'::jsonb
  ) AS request_id;
```

- Bounded read-only response retrieval (poll up to 3 attempts, 2–3 seconds apart, max ~10 seconds):

```sql
SELECT id, status_code, content, error_msg, created
FROM net._http_response
WHERE id = <request_id>;
```

---

## 4. Attribution, Concurrency & Post-Test Verification

- Correlate `dispatch_ts`, `request_id`, `net._http_response.created`, `cron.job_run_details` (`jobid = 2`), `published_reel_cleanup_items` (`claim_token`, `updated_at`, `status`, `lease_expires_at`), and `storage.objects`.
- A shared `claim_token` alone does **not** prove manual attribution. If a `jobid = 2` cron run overlapped `[dispatch_ts, response.created]` or any unrelated queue change appeared, mark invocation-specific attribution **`BLOCKED`** (do **not** retry the privileged request to obtain a cleaner result).
- **Cleanup Expectations:** `QA-9.1` creates no fixtures, deletes no objects, and leaves `0` queue rows altered.

---

## 5. Preserved Limitations & Exclusions

- **Not Authorized:** Execution of `QA-9.1`, `pg_net` calls, HTTP requests, or SQL execution.
- **`QA-9.3`:** Remains **`BLOCKED`** (global queue architecture).
- **Genuine 2-connection `SKIP LOCKED` (`QA-9.2`) & live Deno fault injection (`QA-9.4`/`QA-9.7`):** Remain **`BLOCKED`**.
- **Stage 5B:** Remains **`OPEN`**; **Stage 5C:** Remains **`BLOCKED`**.
