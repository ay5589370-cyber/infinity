# Infinity Phase 5B — QA-9 Safety Review

**Workspace:** `D:\infinite`  
**Target:** `infinity-staging` (`ddqmuztidkjnbfafmifh`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Status:** **QA-9 NOT EXECUTED / PENDING EXECUTION APPROVAL**

---

## 1. Global Cleanup Queue Safety & Race Assessment (`QA-9.1`, `QA-9.3`)

- **Global Claim Behavior:** `public._internal_claim_published_reel_cleanup_items` (`Migration 15:1217-1256`) claims **globally eligible** rows across `public.published_reel_cleanup_items` ordered by `created_at ASC` (`FOR UPDATE OF c SKIP LOCKED`). The `limit` parameter caps batch size (`1..100`) and does **not** isolate by user or `reel_id`. Global worker execution can affect unrelated eligible queue items that become eligible before or during execution, even when the initial inventory is clean.
- **Necessary, Not Sufficient Preflight Gate:** Before any privileged `cleanup-published-reels` HTTP invocation:
  1. Perform a read-only inventory of all `pending`, `processing`, and `failed` (`retry_count < 10`) rows in `public.published_reel_cleanup_items`.
  2. Require a clean queue (`0` unrelated eligible rows) or explicitly reconciled baseline IDs.
  3. **Stop immediately** if any unrelated eligible item exists or unexplained queue changes occur.
- **Cron Non-Modification & Attribution Rule:** Scheduled `*/5 * * * *` `jobid: 2` (`infinity-cleanup-published-reels`) must **not** be disabled, paused, rescheduled, or modified. Because cron may claim the QA fixture before a manual QA invocation, outcomes must distinguish (a) successful cleanup by scheduled cron, (b) successful cleanup by the manual invocation, and (c) concurrent claim by another worker. If safe attribution cannot be established, mark the invocation-specific assertion **`BLOCKED`** rather than `PASS`.

---

## 2. Privileged Credential Safety

- **No Service-Role Keys in Code or Logs:** Neither `stage5b-qa-runner.mjs` nor any test file contains or reads `service_role` credentials.
- **Inline Vault Reference Only:** `reel_cleanup_cron_jwt` (`vault.secrets` id `58ebf62a-e193-43c6-b483-2991e130208a`) may only be referenced inline inside `net.http_post(...)` from `vault.decrypted_secrets` during an explicitly approved `QA-9.1`/`QA-9.3` run, never `SELECT`-ed, returned, or logged.
- **No New Secrets or Cron Changes:** Vault secrets, cron jobs (`jobid: 1`, `jobid: 2`), and Edge Function env vars remain untouched.

---

## 3. Fixture Isolation & Test Boundaries

- **Account Scope:** Dedicated QA accounts (`qa_public_a`, `qa_public_b`, `qa_private_c`) only. `Amit_prerna` (`63d15d3f-eb55-435e-ac4c-25d3c4673993`) is strictly excluded.
- **Fixture Verification (`QA-9.3`):** Before invoking `cleanup-published-reels`, verify that both synthetic `published_reel_cleanup_items` rows (`media_role = 'video'` -> `private-reels`, `media_role = 'thumbnail'` -> `private-thumbnails`) and their `object_path` values belong exclusively to the synthetic `qa_public_b` `reel_id`.
- **Rollback Isolation:** `QA-9.4` (SQL), `QA-9.5`, `QA-9.6`, `QA-9.8A`, and `QA-9.10` execute inside `DO $$ ... RAISE EXCEPTION 'ROLLBACK_QA9'; $$` blocks leaving zero persistent rows.
- **Concurrency & Fault-Injection Boundaries:**
  - Genuine `SKIP LOCKED` concurrency (`QA-9.2`) requires two independent simultaneous DB connections and is **`BLOCKED`** under single-session MCP `execute_sql` (sequential calls do not prove concurrency).
  - Live Edge Runtime fault injection (`QA-9.4` Storage `500`, `QA-9.7` `false` returns) is not permitted against deployed Staging and remains covered locally by Vitest (`phase5Qa9CleanupRemediation.test.js`).

**Final Status: QA-9 NOT EXECUTED / PENDING EXECUTION APPROVAL**
