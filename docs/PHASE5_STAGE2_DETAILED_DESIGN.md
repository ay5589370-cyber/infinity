# Infinity Phase 5 — Stage 2: Reels & Video Infrastructure Detailed Design (Final Closure)

> **Status:** `CLOSED — DOCUMENTATION ARCHITECTURE COMPLETE` (Documentation Only — No code, SQL migrations, buckets, Edge Functions, or remote changes executed).  
> **Baseline:** `main` @ `a482241` · Staging: `infinity-staging` (`ddqmuztidkjnbfafmifh`) · Production: `infinity-love` (`izywmfqcqzxrbuklorgb`, untouched).

---

## 1. Preserved Decisions & Limits

| Item | Specification |
|---|---|
| **Max Reel duration** | **60 seconds** (`platform_settings.max_reel_seconds = 60`). |
| **Max video size** | **35 MB** = `36,700,160` bytes (`platform_settings.max_reel_mb = 35`). |
| **Max thumbnail size** | **1 MiB** = `1,048,576` bytes (`private-thumbnails` for Reels). |
| **Finalized video quota** | **150 MB** = `157,286,400` bytes / reservation UTC day (video only; `daily_upload_mb_limit = 150`). |
| **Temporary transfer budget** | **250 MB** = `262,144,000` bytes / reservation UTC day (conservative unique accepted-payload model; `daily_temp_upload_mb_limit = 250`). |
| **Full max temp reservation** | `36,700,160 + 1,048,576 = 37,748,736` bytes per session (`2` concurrent = `75,497,472` bytes). |
| **Concurrency & daily caps** | Max **2** concurrent unfinalized sessions; max **40** reservation attempts/UTC day; max **20** finalized Reels/reservation UTC day. |
| **TUS threshold** | Strictly `> 6 MiB` (`6,291,456` bytes); conditional on mandatory live Staging QA in Stage 5C. |
| **Session ID / Reel ID** | `reel_upload_sessions.id` **is** `reels.id` (`p_session_id` for session RPCs; `p_reel_id` for published Reel RPCs). |
| **Audio tracks & fMP4** | `audio_tracks` FK/table deferred to Phase 7 (`audio_title DEFAULT 'Original Audio'`); `fMP4` rejected; Phase 4 UI & policies untouched. |

---

## 2. Private-Only Reel Storage & Signed URL Lifecycle

- **Private-Only Storage:** All Phase 5 Reel videos and thumbnails (public and private accounts) reside exclusively in **`private-reels`** and **`private-thumbnails`** (`public = false`). Phase 5 never writes to `public-reels` or `public-thumbnails`; Phase 4 photo-post policies remain unchanged.
- **Authorization (`private.can_view_reel_storage_object(p_bucket, p_name, p_viewer)` — `SECURITY DEFINER`, `SET search_path = ''`, `OWNER TO postgres`):**
  1. Reject `NULL` inputs, `p_viewer IS DISTINCT FROM (select auth.uid())`, or `NOT private.is_active_user(p_viewer)` (active-user check runs before any `is_admin` check).
  2. **Exact Quarantine Object Authorization:** If `p_viewer = v_owner_id`, allow only if an exact matching `reel_upload_sessions` row exists (`s.id = v_reel_id AND s.user_id = v_owner_id AND s.status IN ('reserved', 'verified', 'publishing') AND s.expires_at > pg_catalog.now()` and exact `(bucket, path)` match).
  3. **Published Reel Authorization (No Admin Inactive-Reel Bypass):** Require `private.can_view_user_content(p_viewer, v_owner_id)` AND `r.status = 'active'` in `public.reels` for `(p_bucket, p_name)` (mandatory for all callers including Admins; moderation review of removed media uses a separate Phase 10 audited `service_role` Edge Function).
- **Signed URL Lifecycle:** Bearer credentials (`3600s` TTL, `58m` client cache); already-issued URLs remain valid until TTL expiry; post-expiry refresh re-evaluates `can_view_reel_storage_object`.

---

## 3. Mandatory Storage-Object Serialization Protocol

Every operation that creates, changes, moves, or deletes a media pointer (`create_photo_post`, `commit_reel_publication`, `sync-account-media-privacy`, `cleanup-reel-upload`, and abandoned/expired session cleanup) **must** use `private.ensure_and_lock_storage_object(p_bucket, p_path)` on `private.storage_object_states (storage_bucket, object_path, state, claim_token, claimed_at, lease_expires_at)`:

1. **Acquire Locks:** Lock `profiles FOR UPDATE` -> `reel_upload_sessions` / `post_media` / `reels` -> `private.storage_object_states` via `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` (sorted by `(storage_bucket, object_path)`).
2. **Validate Destination State:** Reject if destination `state IN ('deleting', 'deleted')`.
3. **Verify Destination Object:** Confirm destination object exists and matches expected size/MIME via Storage `.info()` (for migrations, copy with `upsert: false` or reuse verified matching copy).
4. **Update Pointer & `pointer_version` Transactionally:** Inside one DB transaction, verify `expected_pointer_version`, update pointer + increment `pointer_version = pointer_version + 1` (or insert `reels`/`post_media`), and set destination `storage_object_states.state = 'active'`.
5. **Reserve Old Source for Deletion (Post-Update Only):** Call `private.reserve_object_for_deletion` (`state = 'active'` or expired `state = 'deleting' AND lease_expires_at < now()` -> `state = 'deleting'`, fresh `claim_token := gen_random_uuid()`, `lease_expires_at := now() + 5m`).
6. **Recheck All DB References:** Before reserving or deleting any source object, check **every** media-pointer table (`public.reels`, `public.post_media`) for references to the exact `(storage_bucket, object_path)` across **both active and inactive records** (an inactive status such as `removed_by_admin` or `deleted_by_user` is not automatically safe to ignore; status filtering and record exclusion are separate operations). Exclude **only** the exact record currently being migrated or deleted by its explicit ID (e.g., `id IS DISTINCT FROM p_exclude_reel_id` when checking `reels`, and `status = 'active' AND id IS DISTINCT FROM p_exclude_reel_id` for active-only checks, while still verifying `0` other active or unresolved inactive references in `reels`, `post_media`, `reel_upload_sessions`, pending/in-progress `media_privacy_migrations`, and `media_privacy_cleanup_items` excluding only `p_exclude_migration_id`). If any unrelated valid reference remains or cannot be safely resolved, keep the object and retry or flag it for manual review.
7. **Delete Outside DB Transaction:** Call Storage API `.remove([object_path])`.
8. **Verify Actual Deletion:** Call Storage API `.exists(object_path)` and confirm `404`/`NoSuchKey` (distinguishing `404` from `403`/5xx/timeout).
9. **Reconcile Failures & Crashes:** Call `private.confirm_object_deleted(bucket, path, claim_token)` (`WHERE state = 'deleting' AND claim_token = p_claim_token AND lease_expires_at > now() -> 'deleted'`). Stale workers fail `claim_token` check; expired leases are reclaimed with a new `claim_token`; parent `reels`/`profiles` deletion never cascades onto `storage_object_states` or `published_reel_cleanup_items` (`max_retries = 10`, exponential backoff).
- **Migration 14 `post_media.pointer_version`:** `ALTER TABLE public.post_media ADD COLUMN IF NOT EXISTS pointer_version bigint NOT NULL DEFAULT 1 CHECK (pointer_version >= 1);` + backfill `'active'` rows in `private.storage_object_states` for all existing `post_media` objects (`ON CONFLICT DO NOTHING`).

---

## 4. Upload, Publication & Quota Lifecycle

- **States (`reel_upload_sessions`):** `reserved` -> `verified` -> `publishing` -> `active` | Failure: `reserved | verified | publishing` -> `cleanup_pending` -> `released`.
- **Canonical Lock Order:** `public.profiles FOR UPDATE` -> `public.reel_upload_sessions FOR UPDATE` -> `private.storage_object_states FOR UPDATE` (sorted `(bucket, path)`) -> `private.rate_limits` in alphabetical `action_key` order (`reel_finalized_count` -> `reel_temp_upload_bytes` -> `reel_upload_attempts` -> `reel_upload_bytes`).
- **Idempotency (`p_idempotency_key`):** `UNIQUE (user_id, idempotency_key)`; same key+params returns `reserved`/`active` session without charging; different params or `cleanup_pending`/`released` key rejected.
- **Quotas (`session.window_start` UTC day):** `reserve_reel_upload` reserves `36,700,160` (`reel_upload_bytes`) + `37,748,736` (`reel_temp_upload_bytes`); `commit_reel_publication` replaces `36,700,160` with `actual_video_bytes`, increments `reel_finalized_count += 1` (`<= 20`), inserts `public.reels (id = p_session_id, status = 'active', pointer_version = 1)`, sets `session.status = 'active'`, settles `temp_settled_at` once. Failed publication refunds `reel_upload_bytes` once after both objects are verified `404`/`NoSuchKey`.
- **TUS Gate:** Live Staging `POST`, `PATCH`, `HEAD`, `DELETE` under narrow `private-reels` `reserved`-session RLS is mandatory in Stage 5C (fallback: single-request upload `<= 35 MB`).

---

## 5. Complete MP4 & WebM Parser Specifications (Fail-Closed)

Streaming `<= 256 KB` chunks (`<= 4 MB` peak RAM, `<= 1500 ms` CPU budget, `BigInt` math):

### 5.1 MP4 Global Chunk-Range & Timeline Validation (`video/mp4`, `moov <= 4 MB`, `fMP4` rejected)
- **Single `mdat` Policy:** Require **exactly 1** `mdat` box (`0` or `>= 2` `mdat` boxes explicitly rejected as unsupported MVP media).
- **Chunk Intervals (`stsc`, `stsz`, `stco`/`co64`):**
  - Validate `stsc` (`first_chunk[0] === 1`, strictly increasing, `<= chunk_count`), `stsc_total === stsz.sample_count === sum(stts.sample_count)` (`=== sum(ctts.sample_count)` if present, `<= 300,000` samples/track).
  - For every chunk `c` on every track: `start = BigInt(chunk_offset[c])`, `chunk_bytes = sum_{s in chunk c} BigInt(sample_size[s])` (`> 0n`), `end = start + chunk_bytes`.
  - Verify `mdat_data_start <= start < end <= mdat_data_end <= actual_video_bytes`.
  - Collect all `[start, end)` intervals globally across **all** audio/video tracks, sort by `(start ASC, end ASC)`, and verify `interval[i].end <= interval[i+1].start` (permitting valid interleaved A/V chunks while rejecting duplicate or overlapping ranges).
- **Timeline & `elst`:** `dts[i]`, `cts[i]` (`v0` uint32 / `v1` int32, reject `< 0`), `sample_end[i]`, `elst` (no `elst`, 1 active `rate=1.0`, or 1 leading empty edit + 1 active `rate=1.0`), 1 `vide` (`1..4096`) + `<= 1` `soun`, `|video_end_s - audio_end_s| <= 1.0`, `0 < max_end_s <= 60.0`.

### 5.2 WebM Frame Timing & Lacing (`video/webm`)
- **Block Types:** `SimpleBlock` (no `BlockDuration` allowed/applied) vs `BlockGroup` (`Block` + optional `BlockDuration > 0`).
- **Four Lacing Modes (`lacing = (flags >> 1) & 0x03`, `N = frame_count_minus_1 + 1 <= 64`):**
  1. `No lacing (0)`: `N = 1`, `size[0] = remaining > 0`.
  2. `Fixed-size (2)`: `remaining > 0`, `remaining % N === 0`, `size[k] = remaining / N`.
  3. `Xiph (1)`: Read `N - 1` `0xFF`-continued sizes (`> 0`); final frame `size[N - 1] = remaining - sum(size[0..N-2]) > 0`.
  4. `EBML (3)`: `size[0]` = unsigned VINT (`> 0`, not all-ones). For `k = 1..N-2`, signed VINT delta (`width <= 8`, `bias = (1n << (7n * BigInt(width) - 1n)) - 1n`, `delta = raw - bias`, reject overflow or `size[k] = size[k-1] + delta <= 0n`). Final frame `size[N - 1] = remaining - sum(size[0..N-2]) > 0n`.
- **Per-Frame PTS & End Timestamp (`block_start_ns = (BigInt(cluster_tc) + BigInt(block_rel_tc)) * scale_ns >= 0n`):**
  - **Unlaced (`N = 1`):** `frame_dur_ns = BlockDuration * scale_ns` (if `BlockGroup/BlockDuration` present, requiring `0.5x..2.0x` consistency if `DefaultDuration` also exists) else `Track.DefaultDuration` (reject if neither exists). `pts[0] = block_start_ns`, `end[0] = block_start_ns + frame_dur_ns`.
  - **Laced (`N > 1`):**
    - If `Track.DefaultDuration > 0n`: `pts[k] = block_start_ns + BigInt(k) * DefaultDuration`, `end[k] = block_start_ns + BigInt(k + 1) * DefaultDuration`. If `BlockDuration` also exists, require `|BlockDuration * scale_ns - BigInt(N) * DefaultDuration| <= scale_ns`.
    - Else if `BlockGroup/BlockDuration > 0n`: distribute `total_dur_ns = BlockDuration * scale_ns` as `base = total_dur_ns / BigInt(N) > 0n`, `rem = total_dur_ns % BigInt(N)`; `pts[k] = block_start_ns + BigInt(k) * base`; `end[k] = (k < N - 1) ? block_start_ns + BigInt(k + 1) * base : block_start_ns + total_dur_ns`.
    - Else: **reject** (missing timing).
- **Bounds:** `max_{all frames}(end_ns) <= 60_000_000_000n` (`60.0s`), `|video_end_ns - audio_end_ns| <= 1_000_000_000n`, `|max_end_ns - Info.Duration * scale_ns| <= 2_000_000_000n`.

---

## 6. Complete Numbered Test Matrix (30 Cases)

- **Local Mocked / Unit (`vitest`):**
  1. WebM `None`, `Xiph`, `EBML`, and `Fixed-size` lacing frame-size derivation & sum mismatch rejection.
  2. WebM EBML signed lacing-delta bias/overflow & negative frame-size rejection.
  3. WebM `SimpleBlock` vs `BlockGroup` (`BlockDuration` remainder distribution vs `DefaultDuration` conflict) rejection.
  4. WebM `> 60s` final laced-frame end, missing timing, & negative timestamp rejection.
  5. MP4 global `[start, end)` chunk-range duplicate/overlapping rejection vs valid interleaved A/V chunks passing.
  6. MP4 `0` or multiple `mdat` boxes rejected; `stsc` non-monotonic / `stsc_total !== stsz.sample_count` / out-of-`mdat` bounds rejected.
  7. MP4 `stts`/`ctts` sample-count mismatch, `> 300,000` samples, `ctts` v1 negative CTS, `elst` multiple/looping edit, & `fMP4` rejection.
  8. Parser CPU/memory bound check (`<= 4 MB` RAM) on synthetic malformed containers.
  9. `storage_object_states` expired deletion-claim takeover (`claim_token` fencing) & concurrent pointer migration vs deletion claim.
  10. Cleanup self-reference exclusion (`p_exclude_reel_id` / `p_exclude_migration_id` only).
  11. Phase 4 Storage and photo-post regression suite (`phase4Stage2bSecurity.test.js` + `posts`/`comments`/`post_media`).
- **Mandatory Live Staging QA:**
  12–30. Public bucket non-requirement (`private-reels`/`private-thumbnails` only); Admin inactive-Reel Signed URL denial; exact quarantine path matching; private-account follow/block/suspended Signed URL checks + 60m expiry; durable `published_reel_cleanup_items` & `storage_object_states` surviving Reel/profile deletion; simultaneous first-time pointer vs deletion serialization; cleanup exponential backoff & post-delete crash recovery; `post_media.pointer_version` backfill & Phase 4 `sync-account-media-privacy` 7-step migration; failed publication refund separation; `p_idempotency_key` + parameter mismatch + cross-midnight `2h` expiry; `temp_settled_at` + interrupted TUS accounting; independent video/thumbnail deletion recovery; full 4-method TUS `POST`/`PATCH`/`HEAD`/`DELETE` & post-finalization `403` denial; missing `rate_limits` row concurrency, canonical lock order, `platform_settings`, `private.*` RPC denial, & `record_reel_view` self-view exclusion.
