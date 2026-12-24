# Infinity Phase 5 — Stage 5B Live Staging QA Evidence

**Workspace:** `D:\infinite`  
**Target Environment:** `infinity-staging` (`ddqmuztidkjnbfafmifh`, `ap-southeast-2`, `ACTIVE_HEALTHY`, PostgreSQL `17.12.0.002`)  
**Production:** `infinity-love` (`izywmfqcqzxrbuklorgb`) — **STRICTLY EXCLUDED**  
**QA Run ID:** `qa5b_20261222085352_99ff` (generated at `2026-12-22 08:53:52.485336+00`)  
**Execution Mode:** All live DB/RPC/RLS checks were executed on `infinity-staging` inside `BEGIN; ... ROLLBACK;` transactions, leaving zero orphaned rows, counters, or Storage objects. HTTP Edge Function and Storage TUS/`createSignedUrl` calls were not executed live because QA user passwords / GoTrue user JWTs were unavailable in this non-interactive session without password prompts or secret extraction.

---

## 1. Staging Identity & Infrastructure Preflight Evidence

- **Local project ref (`supabase/.temp/project-ref`):** `ddqmuztidkjnbfafmifh`
- **`get_project`:** `infinity-staging`, `ap-southeast-2`, `ACTIVE_HEALTHY`, PostgreSQL `17.12.0.002`
- **`list_migrations`:** `15/15` applied (`20261215225000` through `20261221222000_phase5_stage5b_reels_rpcs`)
- **`list_edge_functions`:** `5` `ACTIVE` Edge Functions (`verify_jwt: true`):
  - `sync-account-media-privacy`
  - `cleanup-published-reels`
  - `cleanup-reel-upload`
  - `init-reel-tus-upload`
  - `verify-and-finalize-reel`
- **Extensions:** `pg_cron` (`1.6.4`), `pg_net` (`0.20.4`), `supabase_vault` (`0.3.2`)
- **Vault:** `reel_cleanup_cron_jwt` exists (`id: 58ebf62a-e193-43c6-b483-2991e130208a`; secret value not read or logged)
- **Cron Jobs:**
  - `jobid: 1` — `infinity-cleanup-reel-upload` (`*/5 * * * *`, `active: true`)
  - `jobid: 2` — `infinity-cleanup-published-reels` (`*/5 * * * *`, `active: true`)
- **`.env.local` keys present:** `VITE_APP_ENV`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (no `service_role` key; no QA account passwords stored)

---

## 2. Before-QA Snapshot (`ddqmuztidkjnbfafmifh`)

### Profiles (`5`)

| Username | User ID | `is_private` | `account_status` | `reels_count` |
|---|---|---|---|---|
| `Amit_prerna` | `63d15d3f-eb55-435e-ac4c-25d3c4673993` | `false` | `active` | `0` |
| `qa_public_a` | `637ccd85-80ef-4deb-9971-173295be7784` | `false` | `active` | `0` |
| `qa_public_b` | `cc250c3d-4377-4f7b-afd5-d4fee508a0b7` | `false` | `active` | `0` |
| `qa_private_c` | `cd2fea46-e66c-4d0d-90ce-898a2f06e360` | `true` | `active` | `0` |
| `qa_suspended_d` | `40b02a29-4c12-4f99-a6d6-ecb32f0d9ae2` | `false` | `suspended` | `0` |

### Baseline Counts

- `total_reels`: `0`
- `pending_reel_sessions`: `0`
- `pending_published_reel_cleanups`: `0`
- `unresolved_privacy_migrations`: `0`
- `unresolved_privacy_cleanups`: `0`
- `private.rate_limits` (4 reel quota keys on `2026-12-22` UTC): `0` rows

---

## 3. Test-by-Test Evidence (`QA-1` through `QA-10` + Phase 4 Regression)

### QA-1 — Auth, Suspended Guard & Private Isolation
- **DB/RLS (`PASS` via `SET LOCAL ROLE authenticated`):**
  - `_internal_get_reel_upload_session` called as `authenticated`: rejected with `SQLSTATE 42501` (`permission denied`).
  - `qa_suspended_d` (`40b02a29-4c12-4f99-a6d6-ecb32f0d9ae2`) calling `public.reserve_reel_upload(...)`: rejected with `SQLSTATE 42501`.
  - `private.can_view_reel_storage_object('private-reels', '<qa_private_c_uid>/.../video.mp4', 'cc250c3d-4377-4f7b-afd5-d4fee508a0b7')`: returned `false`.
  - Cross-user `qa_public_b` calling `public.release_reel_upload(qa_public_a_session_id)`: rejected with `SQLSTATE P0002`.
- **HTTP (`NOT LIVE-VERIFIED`):** HTTP `403`/`404` on Edge Functions (`init-reel-tus-upload`, `verify-and-finalize-reel`, `cleanup-reel-upload`) and Storage `createSignedUrl` could not be executed live without QA user passwords / GoTrue JWTs.

### QA-2 — Reserve Reel Upload & Idempotent Replay
- **DB (`PASS`):**
  - `qa_public_a` calling `public.reserve_reel_upload` created a `'reserved'` session row.
  - Idempotent replay with the same client request/idempotency key returned `idempotent_replay: true` with zero duplicate counter increments.

### QA-3 — Max 2 Concurrent Reserved/Uploading Sessions Cap
- **DB (`PASS`):**
  - 2nd concurrent `'reserved'` session for `qa_public_a` succeeded.
  - 3rd concurrent `'reserved'` session for `qa_public_a` was rejected with `SQLSTATE P0001`.

### QA-4 — TUS Init Lock, Concurrent Lock Rejection & Registration
- **DB (`PASS`):**
  - `_internal_claim_reel_tus_init` returned `claimed: true`.
  - Concurrent 2nd `_internal_claim_reel_tus_init` call returned `claimed: false, reason: 'in_flight'`.
  - `_internal_register_reel_tus_upload` returned `registered: true`.
- **HTTP (`NOT LIVE-VERIFIED`):** Live HTTP `POST` to `init-reel-tus-upload` and Storage TUS `POST`/`PATCH` (`> 6 MiB`) were not executed live without QA user JWTs.

### QA-5 — Verification & Atomic Reel Publication
- **DB (`PASS`):**
  - `_internal_mark_reel_verified` + `_internal_commit_reel_publication` succeeded, publishing reel with `status: 'active'`.
  - Settled `private.rate_limits` counters for `qa_public_a` on `2026-12-22` UTC:
    - `reel_finalized_count = 1`
    - `reel_temp_upload_bytes = 2,040,000` (`2,000,000 + 40,000`)
    - `reel_upload_bytes = 2,000,000`
    - `reel_upload_attempts = 1`
- **HTTP (`NOT LIVE-VERIFIED`):** Live HTTP `verify-and-finalize-reel` binary MP4/WebM header inspection and `createSignedUrl` were not executed live without QA user JWTs.

### QA-6 — Reels Feed & View Deduplication (**FAIL** on `get_reels_feed`)
- **`public.get_reels_feed` (`FAIL` — Live Blocking Bug):**
  - Invoking `public.get_reels_feed('feed', 20, NULL, NULL, NULL, NULL, NULL)` on `infinity-staging` failed with:
    ```text
    ERROR: 42703: column p.display_name does not exist
    ```
  - **Root cause:** Migration 15 (`20261221222000_phase5_stage5b_reels_rpcs.sql`) `public.get_reels_feed` line 62 selects `p.display_name` (and line 63 references `p.avatar_url`), whereas Staging `public.profiles` has `full_name`, `avatar_bucket`, and `avatar_path`.
- **`public.record_reel_view` (`PASS`):**
  - Owner (`qa_public_a`) self-view -> `{ counted: false, self_view: true }`.
  - Viewer (`qa_public_b`) 1st view -> `{ counted: true }`.
  - Viewer (`qa_public_b`) 2nd replay on same UTC day -> `{ counted: false }`.

### QA-7 — TUS Session Release & Non-Double-Refund Replay
- **DB (`PASS`):**
  - Releasing a TUS session (`tus_upload_id IS NOT NULL`) refunded `reel_upload_bytes` (`-36,700,160`) and `reel_finalized_count` (`-1`), while retaining `37,748,736` in `reel_temp_upload_bytes`.
  - Replaying release on the already `'released'` session returned `idempotent: true` with zero duplicate refund.
- **HTTP (`NOT LIVE-VERIFIED`):** Live HTTP `422` from `verify-and-finalize-reel` was not executed without QA user JWTs.

### QA-8 — Release Accounting (TUS vs NULL-TUS)
- **DB (`PASS`):**
  - Combined quota check verified both TUS session (`37,748,736` retained in `reel_temp_upload_bytes`) and NULL-TUS session (`37,748,736` refunded):
    - `reel_finalized_count = 0`
    - `reel_temp_upload_bytes = 37,748,736`
    - `reel_upload_attempts = 2`
    - `reel_upload_bytes = 0`
- **HTTP (`NOT LIVE-VERIFIED`):** Live HTTP `cleanup-reel-upload` Storage `.exists()`/`.remove()`/`TUS DELETE` were not executed without QA user JWTs.

### QA-9 — Cleanup Item Claim/Fail & SSRF/Retry Guard
- **DB (`PASS`):** `_internal_claim_published_reel_cleanup_items` + `_internal_fail_published_reel_cleanup_item` returned `true` on simulated 503 failure.
- **HTTP (`NOT LIVE-VERIFIED` live):** SSRF (`!isTrustedTusUploadUrl`) and HTTP `5xx` Edge Function retry remain `NOT LIVE-VERIFIED` live (covered by Vitest `phase5Stage5bEdgeAndSql.test.js` per plan).

### QA-10 — Soft Delete Reel & Published Cleanup Enqueue
- **DB (`PASS`):** `public.soft_delete_reel` enqueued `2` rows (`video` + `thumbnail`) in `public.published_reel_cleanup_items` with zero quota refund.
- **HTTP (`NOT LIVE-VERIFIED`):** Live HTTP `cleanup-published-reels` Storage object deletion was not executed without QA user JWTs.

### Phase 4 Regression — Post Thumbnail Isolation
- **DB (`PASS`):**
  - `private.can_upload_post_media('public-thumbnails', '<uid>/<post_id>_thumb_01.webp', <uid>)` returned `true`.
  - `_reel_thumb_01.webp` was rejected (`false`).
  - `_thumb_01.webp` did not match the `_reel_thumb_` regex (`PHASE4_THUMB_ISOLATION_PASSED`).

---

## 4. After-QA Snapshot (`ddqmuztidkjnbfafmifh`)

- All `5` profiles (`Amit_prerna`, `qa_public_a`, `qa_public_b`, `qa_private_c`, `qa_suspended_d`) match the Before-QA snapshot byte-for-byte.
- `private.rate_limits` for the 4 reel quota keys: `0` rows.
- `total_reels`: `0`
- `total_reel_sessions`: `0`
- `total_published_reel_cleanups`: `0`
- `phase5_storage_objects`: `0`


---

## 5. Migration 16 QA-6 Live Retest Evidence (`2026-12-22`, Staging `ddqmuztidkjnbfafmifh`)

- **Preflight:**
  - `supabase/.temp/project-ref` = `ddqmuztidkjnbfafmifh`
  - `list_migrations`: `16/16` applied (`20261222091509` `fix_get_reels_feed_profile_columns` present once)
  - `pg_proc` (`oid: 18736`): `OWNER = postgres`, `SECURITY DEFINER = true`, `search_path = ""`, `result_type` includes `display_name text, avatar_bucket text, avatar_path text`; `EXECUTE` granted only to `authenticated` (and `postgres`).
- **QA-6 Live Retest Output (`SET LOCAL ROLE authenticated`, rolled back via `RAISE EXCEPTION 'QA6_RETEST_OK:...'`):**
  ```json
  {
    "feed_all": [
      {
        "id": "11111111-1111-4111-8111-111111111101",
        "username": "qa_public_a",
        "display_name": "QA Public A",
        "avatar_bucket": "avatars",
        "avatar_path": null,
        "viewer_has_liked": false,
        "viewer_has_saved": false,
        "created_at": "2026-12-22T09:00:00+00:00"
      },
      {
        "id": "11111111-1111-4111-8111-111111111102",
        "username": "qa_public_b",
        "display_name": "qa_public_b",
        "avatar_bucket": "avatars",
        "avatar_path": null,
        "viewer_has_liked": true,
        "viewer_has_saved": true,
        "created_at": "2026-12-22T08:00:00+00:00"
      }
    ],
    "trend_all": [
      { "id": "11111111-1111-4111-8111-111111111102", "username": "qa_public_b", "display_name": "qa_public_b", "views_count": 100, "likes_count": 1 },
      { "id": "11111111-1111-4111-8111-111111111101", "username": "qa_public_a", "display_name": "QA Public A", "views_count": 5, "likes_count": 1 }
    ],
    "author_b": ["11111111-1111-4111-8111-111111111102"],
    "feed_p1_id": "11111111-1111-4111-8111-111111111101",
    "feed_p2": ["11111111-1111-4111-8111-111111111102"],
    "trend_p1_id": "11111111-1111-4111-8111-111111111102",
    "trend_p2": ["11111111-1111-4111-8111-111111111101"],
    "after_block_feed": ["11111111-1111-4111-8111-111111111101"],
    "suspended_err": "42501: Authentication or active account required"
  }
  ```
- **After-Retest Verification:** `total_reels = 0`, `total_sessions = 0`, `total_cleanups = 0`, `total_blocks = 0`, `nonzero_reels_count_profiles = 0`, `qa_a_full_name = ""`.
- **Blocked HTTP/Storage/TUS Checks:** Remaining HTTP Edge Function & Storage TUS checks (`QA-1`, `QA-4`, `QA-5`, `QA-7`, `QA-8`, `QA-9`, `QA-10`) marked `BLOCKED` (missing QA user passwords / GoTrue JWTs in non-interactive environment).
