# Infinity Phase 5B — QA-9 Privileged Cleanup Test Plan (`cleanup-published-reels` v2)

**Workspace:** `D:\infinite`  
**Target Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production Environment:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**Target Function:** `cleanup-published-reels` (`ACTIVE`, `version: 2`, `verify_jwt: true`, `ezbr_sha256: 49b38c8da9f6166ef4564ef430892c5d6fe70d98a18a333774ad2df0e72e2d4d`)  
**Status:** **QA-9 NOT EXECUTED / PENDING EXECUTION APPROVAL**

---

## 1. Source-Backed Migration 15 & Worker Semantics

All SQL assertions below map directly to `supabase/migrations/20261221222000_phase5_stage5b_reels_rpcs.sql`:

- **`_internal_claim_published_reel_cleanup_items(p_limit, p_claim_token)` (`lines 1217–1256`):**
  - Limit clamping (`line 1227`): `LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)`.
  - Global claim eligibility (`lines 1233–1238`): `c.retry_count < 10 AND (c.status = 'pending' OR (c.status = 'failed' AND (c.next_retry_at IS NULL OR c.next_retry_at <= pg_catalog.now())) OR (c.status = 'processing' AND c.lease_expires_at < pg_catalog.now()))`.
  - Locking (`lines 1239–1241`): `ORDER BY c.created_at ASC LIMIT v_limit FOR UPDATE OF c SKIP LOCKED`.
  - Claim mutation (`lines 1243–1250`): sets `status = 'processing'`, `claim_token = p_claim_token`, `lease_expires_at = pg_catalog.now() + interval '5 minutes'`.
- **`_internal_complete_published_reel_cleanup_item(p_item_id, p_claim_token)` (`lines 1258–1283`):**
  - Updates `status = 'deleted'`, `lease_expires_at = NULL` only `WHERE id = p_item_id AND claim_token = p_claim_token AND status = 'processing' AND lease_expires_at > pg_catalog.now()` (`lines 1272–1275`), returning `FOUND`.
- **`_internal_fail_published_reel_cleanup_item(p_item_id, p_claim_token, p_error)` (`lines 1285–1313`):**
  - Updates `status = 'failed'`, `lease_expires_at = NULL`, `retry_count = retry_count + 1`, `next_retry_at = pg_catalog.now() + (interval '1 minute' * pg_catalog.power(2, LEAST(retry_count, 6)))` (`1m`, `2m`, `4m`, `8m`, `16m`, `32m`, capped at `64m` for `retry_count >= 6`), `last_error = pg_catalog.left(COALESCE(p_error, ''), 300)` (`lines 1296–1302`), gated by `WHERE id = p_item_id AND claim_token = p_claim_token AND status = 'processing'` (`lines 1303–1305`).
  - Terminal state (`line 1233`): when `retry_count = 10` (`status = 'failed'`), `c.retry_count < 10` excludes the row from all future claims.
- **`cleanup-published-reels/worker.ts` (`lines 28–66, 82–138`):**
  - Runs `validatePublishedCleanupItemLocation(item)` (`line 94`) before `reserveObjectForDeletion` (`line 97`), `objectExists` (`line 110`), and `removeObject` (`line 112`).

---

## 2. Test Classification (No Conflation of Local/SQL vs. Live Runtime)

1. **A. Deployed Edge Function Execution (Live Staging HTTP / `pg_net`):** `QA-9.1`, `QA-9.3`.
2. **B. Rollback-Isolated Database RPC Tests (`DO $$ ... RAISE EXCEPTION 'ROLLBACK_QA9'; $$`):** `QA-9.2` *(sequential ordering only — NOT concurrency proof)*, `QA-9.4` *(SQL RPC fail/truncation/backoff)*, `QA-9.5`, `QA-9.6`, `QA-9.8A`, `QA-9.10`.
3. **C. Local Vitest Fault-Injection (`src/tests/phase5Qa9CleanupRemediation.test.js`):** `QA-9.4` *(Storage `500`)*, `QA-9.7`, `QA-9.8B`, `QA-9.9`. *(Does NOT prove live Deno runtime behavior.)*
4. **D. Genuine Concurrency Tests (Requires 2 Independent DB Connections):** `QA-9.2` (`FOR UPDATE SKIP LOCKED` with overlapping lock lifetimes). **Currently `BLOCKED` on single-session MCP `execute_sql`.**
5. **E. Not Executable With Available Tooling:** Live Deno Edge Runtime fault injection (`QA-9.4` Storage `500`, `QA-9.7` `false` returns) cannot be injected into the deployed function without modifying deployed code (prohibited).

---

## 3. Global Cleanup Queue Safety & Race Prerequisite (`QA-9.1`, `QA-9.3`)

`_internal_claim_published_reel_cleanup_items` claims **globally eligible** rows across `public.published_reel_cleanup_items` (`ORDER BY c.created_at ASC`), **not** per-user items; `limit` does **not** provide per-user isolation. Even when the initial inventory is clean, global worker execution can affect any unrelated eligible queue items that become eligible before or during execution.

1. **Read-Only Queue Inventory (Necessary, Not Sufficient):** Query `public.published_reel_cleanup_items` for all rows where `status IN ('pending', 'processing')` or `(status = 'failed' AND retry_count < 10)`. A clean preflight inventory is necessary, **but does not guarantee isolation** during the subsequent worker invocation.
2. **Baseline & Stop Conditions:** Record baseline IDs and statuses. **STOP immediately** if any unrelated eligible item exists, or if unexplained queue changes (unexpected new rows, unexpected status transitions, or unexpected `claim_token`s) occur before or during the run.
3. **Cron Non-Modification & Race Attribution:** Do **not** disable, pause, reschedule, or modify `jobid: 2` (`infinity-cleanup-published-reels`, `*/5 * * * *`). Because scheduled cron may claim the QA fixture before a manual QA invocation, **do not require `claimed >= 2`** from a manual invocation unless the exact QA fixture rows are independently proven to have been claimed by that invocation. Instead, explicitly distinguish:
   - **Successful cleanup by scheduled cron** (`jobid: 2` `cron.job_run_details` + `status = 'deleted'` timestamps matching cron run).
   - **Successful cleanup by controlled manual invocation** (manual `net._http_response` + matching `updated_at`/`claim_token`).
   - **Concurrent claim by another worker** (manual call returns `claimed: 0` because cron already claimed/completed the fixture).
   - **Unattributable outcome (`BLOCKED`):** If safe attribution of which worker executed the cleanup cannot be established, mark the invocation-specific assertion **`BLOCKED`** rather than claiming `PASS`.

---

## 4. Corrected QA-9 Test Case Matrix

| ID | Class | Case & Exact Preconditions | Execution Method | Expected HTTP / RPC | Expected DB & Storage State | Cleanup / Rollback | Evidence Required |
|---|---|---|---|---|---|---|---|
| **QA-9.1** | **A** | `service_role` auth & HTTP validation; global queue verified empty (`0` eligible rows) | `GET`, unauth `POST`, `qa_public_a` `POST`; `pg_net` `POST` `"{bad"` and `'{"limit":5}'` with inline `vault.decrypted_secrets` (`reel_cleanup_cron_jwt`) | `GET` -> `405`; unauth -> `401`; `qa_public_a` -> `403`; `service_role` + `"{bad"` -> `400`; `service_role` + `'{"limit":5}'` -> `200` | `0` queue rows altered; unrelated rows unchanged | Read-only `net._http_response` check | Exact statuses (`405`, `401`, `403`, `400`, `200`) + JSON summary |
| **QA-9.2** | **D** (`BLOCKED`) / **B** | Genuine `SKIP LOCKED` concurrency requires 2 independent DB sessions with overlapping lock lifetimes | **Requires 2 simultaneous `psql` sessions** (`TX1` claims `2` & holds lock; `TX2` claims `2` concurrently). *(Sequential calls in 1 session are NOT concurrency proof.)* | `TX1` & `TX2` return disjoint item IDs and distinct `claim_token`s | Both sessions hold `status = 'processing'` simultaneously without blocking | `ROLLBACK` both sessions | Disjoint IDs + overlapping `pg_stat_activity` / lock timestamps (**`BLOCKED` on single-session MCP**) |
| **QA-9.3** | **A** | Dedicated `qa_public_b` reel (`qaRunId`) soft-deleted; global queue clean before run; 2 synthetic objects (`<qa_b_uid>/<reel_id>/video.mp4` in `private-reels`, `<qa_b_uid>/<reel_id>_reel_thumb_01.webp` in `private-thumbnails`) | Trigger `cleanup-published-reels` via `pg_net` + inline Vault secret between cron ticks (without modifying cron) | `200` `{ claimed, completed, failed: 0, errors: [] }` — require `claimed >= 2` **only** if proven claimed by this invocation; if cron claimed first (`claimed: 0`) or attribution is ambiguous, classify invocation-specific assertion **`BLOCKED`** | Both `published_reel_cleanup_items` rows `status = 'deleted'`, `retry_count = 0`, `last_error = null`; `0` unrelated rows changed | Automatic via worker; verify `0` `storage.objects` rows | Exact `reel_id`, item IDs, `status = 'deleted'` timestamps, `claim_token`/worker attribution (`cron` vs manual), `0` `storage.objects` rows |
| **QA-9.4** | **B** + **C** | **C (Local):** `worker.ts` `objectExists` -> `500`<br>**B (SQL `ROLLBACK`):** synthetic `processing` item (`retry_count = 0`) | Vitest suite 3 + SQL `_internal_fail_published_reel_cleanup_item(id, tok, repeat('E', 450))` | SQL returns `true`; Vitest `failed === 1` | `status = 'failed'`, `retry_count = 1`, `next_retry_at = now() + 1m` (max `64m`), `length(last_error) = 300` | `ROLLBACK` (SQL) | Vitest pass + SQL `retry_count`, `next_retry_at`, `length(last_error) = 300` |
| **QA-9.5** | **B** | Synthetic item with `status = 'failed'`, `retry_count = 10`, `next_retry_at = now() - 1m` | `_internal_claim_published_reel_cleanup_items(25, tok)` in `ROLLBACK` block | Returns `0` rows for exhausted item | Remains `status = 'failed'`, `retry_count = 10`, `last_error` preserved | `ROLLBACK` | Empty claim result for `retry_count = 10` |
| **QA-9.6** | **B** | Synthetic `processing` item claimed by `tok_a`; then `lease_expires_at = now() - 1s` | Call `complete(id, tok_wrong)`, `fail(id, tok_wrong, 'x')`, then `complete(id, tok_a)` after expiry | All `3` calls return `false` | Item remains `status = 'processing'`, `claim_token = tok_a` | `ROLLBACK` | All `3` boolean returns = `false` |
| **QA-9.7** | **C** *(E live)* | `worker.ts` mocked `confirmObjectDeleted(false)` & `completeItem(false)` | Vitest suite 5 (`phase5Qa9CleanupRemediation.test.js`) | `completed === 0`, `failed === 1`, `failItem` called once | `completed` never incremented | N/A (local mock) | Vitest suite 5 pass *(live Edge fault injection `BLOCKED`)* |
| **QA-9.8A** | **B** | Invalid bucket-role insert (`media_role = 'video'`, `storage_bucket = 'private-thumbnails'`) | `INSERT INTO public.published_reel_cleanup_items ...` inside `ROLLBACK` block | Raises SQLSTATE `23514` (`published_reel_cleanup_bucket_role_chk`) | Row rejected at `INSERT` (does NOT transition to `failed`) | `ROLLBACK` | Caught `23514` SQLSTATE |
| **QA-9.8B** | **C** | Worker receives `PublishedCleanupItem` with wrong owner prefix or invalid bucket | Vitest suite 1 (`validatePublishedCleanupItemLocation` / `runCleanupPublishedReelsBatch`) | Throws validation error; `failItem` called | `objectExists` & `removeObject` never called | N/A (local mock) | Vitest suite 1 pass |
| **QA-9.9** | **C** | Paths (`..`, `\`, `%2e`, `?`, `#`) + untrusted TUS URLs (`http://`, `user:pass@`, `/resumable-evil`) | Vitest (`phase5Qa9CleanupRemediation.test.js`, `phase5Stage5bEdgeAndSql.test.js`) | Validation throws / `isTrustedTusUploadUrl` -> `false` | `removeObject` not called | N/A (local) | Vitest pass |
| **QA-9.10** | **B** | Synthetic item stuck in `status = 'processing'`, `claim_token = tok_a`, `lease_expires_at = now() - 1m` | Call `_internal_claim_published_reel_cleanup_items(25, tok_b)` then `complete(id, tok_b)` | Claim returns item (`claim_token = tok_b`); `complete` returns `true` | `status = 'deleted'`, `lease_expires_at = NULL` | `ROLLBACK` | Re-claimed by `tok_b` and completed (`true`) |

---

## 5. Explicitly Blocked Tests & Proposed Execution Sequence

- **Blocked Tests:**
  1. **`QA-9.2` (Genuine Two-Connection `SKIP LOCKED` Concurrency):** Blocked on single-session MCP `execute_sql`; requires two independent simultaneous DB connections.
  2. **Live Edge Runtime Fault Injection (`QA-9.4` live Storage `500`, `QA-9.7` live `confirmObjectDeleted(false)`/`completeItem(false)`):** Cannot be injected into the deployed Staging function without modifying deployed code (covered locally by Vitest).
- **Proposed Execution Sequence (Pending Review & Approval):**
  1. Read-only global queue inventory (`pending`, `failed`, `processing` baseline).
  2. Rollback-isolated SQL RPC tests (`QA-9.4`, `QA-9.5`, `QA-9.6`, `QA-9.8A`, `QA-9.10`).
  3. Live `pg_net` HTTP tests (`QA-9.1` -> `QA-9.3` with dedicated `qa_public_b` fixture, verifying `0` unrelated rows affected).
  4. Final read-only DB, Storage, and `Amit_prerna` verification.

**Final Status: QA-9 NOT EXECUTED / PENDING EXECUTION APPROVAL**
