# Infinity Phase 5B — QA-9 Gate 2 Rollback-Isolated SQL Execution Report

**Workspace:** `D:\infinite`  
**Target Project:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED (UNTOUCHED)**  
**Gate 2 Verdict:** **PASS (Rollback-Isolated SQL RPCs Verified; Genuine 2-Connection Concurrency `BLOCKED`)**  
**Overall QA-9 / Stage 5B Status:** **OPEN / NOT CLOSED** (Gate 3 HTTP/`pg_net` remains unauthorized; secondary session `476ae374-...` expiry verification pending after `12:30:05Z`).

---

## 1. Preflight Verification

- **Workspace & Project Ref:** `D:\infinite`, `supabase/.temp/project-ref = ddqmuztidkjnbfafmifh`.
- **Migrations (`list_migrations`):** `16/16` applied (`20261221222000` Migration 15 and `20261222091509` Migration 16 present).
- **Live `pg_proc` Definitions:** `_internal_claim_published_reel_cleanup_items`, `_internal_complete_published_reel_cleanup_item`, and `_internal_fail_published_reel_cleanup_item` match Migration 15 verbatim.
- **Queue Baseline (`public.published_reel_cleanup_items`):** `total_rows = 2`, `pending = 0`, `processing = 0`, `failed = 0`, `deleted = 2` (`e8bd5a02-...` and `0c6dba4c-...`).

---

## 2. Gate 2 Test Results (Executed inside `DO $$ ... RAISE EXCEPTION 'ROLLBACK_GATE2_OK:...'; $$`)

| Test ID | SQL / RPC Tested | Expected Behavior | Observed Staging Result | Rollback Confirmed | Status |
|---|---|---|---|---|---|
| **QA-9.2** *(Sequential)* | `public._internal_claim_published_reel_cleanup_items(2, tok_a)` then `(2, tok_b)` | Sequential calls return disjoint ordered pairs (`[1,2]` then `[3,4]`). *Not genuine concurrency proof.* | `c1 = [99999999-0002-...-0001, 0002]`, `c2 = [99999999-0002-...-0003, 0004]` | Yes (`synthetic_rows = 0`) | **PASS (Sequential)**; Genuine 2-session `SKIP LOCKED` **`BLOCKED`** |
| **QA-9.4** | `public._internal_fail_published_reel_cleanup_item` across 10 failures (`repeat('E', 450)`) | `retry_count` increments `1..10`, exponential backoff `[1,2,4,8,16,32,64,64,64,64]` min, `last_error` truncated to `300` chars | `delays_min = [1,2,4,8,16,32,64,64,64,64]`, `err_len = 300`, `retry_count = 10` | Yes | **PASS** |
| **QA-9.5** | `public._internal_claim_published_reel_cleanup_items(25, tok_a)` on `retry_count = 10` `failed` row | Exhausted row excluded (`0` rows claimed); `status`, `retry_count`, `last_error` preserved | `claimed_cnt = 0`, `row = { status: "failed", retry_count: 10, last_error: "terminal_err" }` | Yes | **PASS** |
| **QA-9.6** | `complete(id, tok_wrong)`, `fail(id, tok_wrong, 'stale')`, and `complete(id, tok_a)` after `lease_expires_at < now()` | All `3` calls return `false` | `comp_wrong = false`, `fail_wrong = false`, `comp_expired = false` | Yes | **PASS** |
| **QA-9.8A** | `INSERT INTO public.published_reel_cleanup_items` with `media_role = 'video'`, `storage_bucket = 'private-thumbnails'` | Rejected by `published_reel_cleanup_bucket_role_chk` with SQLSTATE `23514`; row never persists | `SQLSTATE = 23514` caught; `0` rows persisted | Yes | **PASS** |
| **QA-9.10** | `_internal_claim_published_reel_cleanup_items(1, tok_b)` on expired `processing` row + `_internal_complete_published_reel_cleanup_item(id, tok_b)` | Expired row re-claimed by `tok_b`, completed (`true`), `status = 'deleted'`, `lease_expires_at = NULL` | `reclaimed = 99999999-0010-...-0001`, `comp_ok = true`, `final_status = 'deleted'`, `lease_cleared = true` | Yes | **PASS** |

---

## 3. Post-Test Read-Only Verification

- `public.published_reel_cleanup_items`: `total_cleanup_rows = 2`, `synthetic_rows = 0`; existing rows (`e8bd5a02-...`, `0c6dba4c-...`) match pre-test baseline byte-for-byte.
- `cron.job`: `jobid: 1` (`infinity-cleanup-reel-upload`, `*/5 * * * *`, `active = true`) and `jobid: 2` (`infinity-cleanup-published-reels`, `*/5 * * * *`, `active = true`) untouched.
- `Amit_prerna` (`63d15d3f-eb55-435e-ac4c-25d3c4673993`): `active:false:0` (untouched).
- Production (`izywmfqcqzxrbuklorgb`): Never accessed.
