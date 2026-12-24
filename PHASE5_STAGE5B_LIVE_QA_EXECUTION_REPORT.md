# Infinity Phase 5 — Stage 5B Live Staging QA Execution Report

**Workspace:** `D:\infinite`  
**Target Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`, PostgreSQL `17.12.0.002`)  
**Production Environment:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED (UNTOUCHED)**  
**QA Run ID:** `qa5b_20261222085352_99ff`  
**Evidence Log:** [PHASE5_STAGE5B_LIVE_QA_EVIDENCE.md](file:///D:/infinite/PHASE5_STAGE5B_LIVE_QA_EVIDENCE.md)  
**Test Plan:** [PHASE5_STAGE5B_LIVE_QA_TEST_PLAN.md](file:///D:/infinite/PHASE5_STAGE5B_LIVE_QA_TEST_PLAN.md)

---

## Final Verdict: **FAIL**

Stage 5B Live Staging QA **FAILED** because **QA-6 (`public.get_reels_feed`)** crashed on live `infinity-staging` with:

```text
ERROR: 42703: column p.display_name does not exist
```

In Migration 15 (`20261221222000_phase5_stage5b_reels_rpcs.sql`), `public.get_reels_feed` selects `p.display_name` (line 62) and `p.avatar_url` (line 63) from `public.profiles`, whereas `public.profiles` on Staging defines `full_name`, `avatar_bucket`, and `avatar_path`. A forward-fix migration correcting `public.get_reels_feed` and live re-verification are required before advancing to **Stage 5C (Reels Frontend UI)**.

In addition, live HTTP calls to the deployed Edge Functions and Storage TUS/`createSignedUrl` endpoints are **`NOT LIVE-VERIFIED`** in this non-interactive session because QA account passwords / GoTrue user JWTs were unavailable.

---

## 1. QA Results Matrix

| Test ID | Scope | DB / RLS Result | HTTP / Storage Result | Overall Status | Notes |
|---|---|---|---|---|---|
| **QA-1** | Auth, suspended guard & private isolation | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | `SET LOCAL ROLE authenticated`: `_internal_get_reel_upload_session` -> `42501`, `qa_suspended_d` `reserve_reel_upload` -> `42501`, `can_view_reel_storage_object` -> `false`, cross-user `release_reel_upload` -> `P0002`. HTTP Edge `403`/`404` & `createSignedUrl` not run (no QA JWTs). |
| **QA-2** | Reserve upload & idempotent replay | `PASS` | N/A | `PASS` | `reserve_reel_upload` created `'reserved'` session; replay returned `idempotent_replay: true` without duplicate counter increments. |
| **QA-3** | Max 2 concurrent upload sessions cap | `PASS` | N/A | `PASS` | 2nd concurrent `'reserved'` session succeeded; 3rd rejected with `SQLSTATE P0001`. |
| **QA-4** | TUS init lock, contention & registration | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | `_internal_claim_reel_tus_init` (`claimed: true`), concurrent 2nd call (`claimed: false, reason: 'in_flight'`), `_internal_register_reel_tus_upload` (`registered: true`). Live `init-reel-tus-upload` & TUS `> 6 MiB` `POST`/`PATCH` not run (no QA JWTs). |
| **QA-5** | Verification & atomic publication | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | `_internal_mark_reel_verified` + `_internal_commit_reel_publication` published `'active'` reel; settled quotas (`reel_finalized_count = 1`, `reel_temp_upload_bytes = 2,040,000`, `reel_upload_bytes = 2,000,000`, `reel_upload_attempts = 1`). Live `verify-and-finalize-reel` binary check & `createSignedUrl` not run. |
| **QA-6** | Reels feed & view deduplication | **`FAIL` (`get_reels_feed`)** / `PASS` (`record_reel_view`) | N/A | **`FAIL`** | `public.get_reels_feed('feed', 20, NULL, NULL, NULL, NULL, NULL)` failed with **`42703: column p.display_name does not exist`**. `record_reel_view` passed (owner self-view `counted: false, self_view: true`; `qa_public_b` 1st view `counted: true`; same-day replay `counted: false`). |
| **QA-7** | TUS release & non-double-refund replay | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | TUS release refunded `reel_upload_bytes` (`-36,700,160`) and `reel_finalized_count` (`-1`), retaining `37,748,736` in `reel_temp_upload_bytes`; replay returned `idempotent: true` with zero duplicate refund. Live HTTP `422` not run. |
| **QA-8** | Release accounting (TUS vs NULL-TUS) | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | Combined check verified TUS (`37,748,736` retained in `reel_temp_upload_bytes`) and NULL-TUS (`37,748,736` refunded) -> `reel_finalized_count = 0`, `reel_temp_upload_bytes = 37,748,736`, `reel_upload_attempts = 2`, `reel_upload_bytes = 0`. Live `cleanup-reel-upload` Storage cleanup not run. |
| **QA-9** | Cleanup claim/fail & SSRF/retry guard | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | `_internal_claim_published_reel_cleanup_items` + `_internal_fail_published_reel_cleanup_item` returned `true` on simulated 503. SSRF (`!isTrustedTusUploadUrl`) & HTTP `5xx` retry covered by Vitest `phase5Stage5bEdgeAndSql.test.js`, not run live. |
| **QA-10** | Soft delete reel & cleanup enqueue | `PASS` | `NOT LIVE-VERIFIED` | `PARTIAL (DB PASS)` | `soft_delete_reel` enqueued `2` rows (`video` + `thumbnail`) in `published_reel_cleanup_items` with zero quota refund. Live `cleanup-published-reels` Storage delete not run. |
| **Phase 4 Regression** | Post thumbnail upload isolation | `PASS` | N/A | `PASS` | `private.can_upload_post_media('public-thumbnails', '<uid>/<post_id>_thumb_01.webp', <uid>)` -> `true`; `_reel_thumb_01.webp` -> `false` (`PHASE4_THUMB_ISOLATION_PASSED`). |

---

## 2. Before / After Snapshot & Cleanup Verification

All live DB tests ran inside `BEGIN; ... ROLLBACK;` transactions on `infinity-staging` (`ddqmuztidkjnbfafmifh`), so no cleanup mutations were needed and zero test artifacts remain:

- **Profiles (`5`):** `Amit_prerna`, `qa_public_a`, `qa_public_b`, `qa_private_c`, `qa_suspended_d` match Before-QA byte-for-byte (`reels_count = 0`, unchanged privacy and account statuses).
- **Reels & Sessions:** `total_reels = 0`, `total_reel_sessions = 0`, `total_published_reel_cleanups = 0`.
- **Storage:** `phase5_storage_objects = 0`.
- **Rate Limits:** `0` rows for the 4 reel quota keys on `2026-12-22` UTC.

---

## 3. Items `NOT LIVE-VERIFIED` & Reasons

The following HTTP-layer flows could not be executed live in this non-interactive session because QA user passwords / GoTrue user JWTs were not available (and password prompts or secret extraction were prohibited):

1. Edge Function HTTP authorization (`403`/`404`) and `createSignedUrl` checks (`QA-1`, `QA-5`).
2. `init-reel-tus-upload` HTTP `POST` and Storage TUS `POST`/`PATCH` (`> 6 MiB`) (`QA-4`).
3. `verify-and-finalize-reel` binary MP4/WebM header inspection and `422` response (`QA-5`, `QA-7`).
4. `cleanup-reel-upload` Storage `.exists()`/`.remove()`/`TUS DELETE` (`QA-8`).
5. `cleanup-published-reels` SSRF guard, `5xx` retry, and Storage object deletion (`QA-9`, `QA-10`).

---

## 4. Recommended Next Steps

1. Prepare a forward-fix migration for `public.get_reels_feed` replacing `p.display_name` / `p.avatar_url` with the actual `public.profiles` columns (`full_name`, `avatar_bucket`, `avatar_path`) to match the Staging schema and RPC return contract.
2. Apply and verify the forward-fix migration on `infinity-staging` (`ddqmuztidkjnbfafmifh`).
3. Re-run `QA-6` (`get_reels_feed`) and execute the `NOT LIVE-VERIFIED` HTTP Edge Function / Storage TUS tests with authenticated QA sessions before unblocking **Stage 5C**.
