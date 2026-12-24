# Infinity Phase 5 — Stage 1: Reels & Video Infrastructure Architecture Audit

**Final Status:** `CONDITIONALLY APPROVED — USER DECISIONS REQUIRED`

> **Read-Only Audit Confirmation:** No source files, migrations, database records, Storage objects, Supabase secrets, or Edge Function deployments were modified. Production (`izywmfqcqzxrbuklorgb`) was not accessed. Existing untracked `phase4-review.zip` was preserved untouched.

---

## 1. Verified Git Baseline

- **Workspace:** `D:\infinite`
- **Branch:** `main`
- **HEAD:** `a482241` (`Phase 4: Home feed and photo posts verified on Staging`)
- **Parent checkpoint:** `815669a` (`Phase 3: Social graph implementation and Staging QA verified`)
- **Working tree (`git status --short`):** Clean except pre-existing untracked `phase4-review.zip` (preserved).

---

## 2. Existing Architecture Summary (Phase 5 Scope & Decisions)

From `docs/PROJECT_OVERVIEW.md`, `docs/SYSTEM_ARCHITECTURE.md`, `docs/DATABASE_DESIGN.md`, `docs/STORAGE_AND_MEDIA_PLAN.md`, `docs/UI_UX_PLAN.md`, `docs/SECURITY_PLAN.md`, `docs/DEVELOPMENT_ROADMAP.md`, and `docs/KNOWN_ISSUES_AND_DECISIONS.md`:

- **Approved Decisions Governing Phase 5:**
  - **`DEC-03`:** `max_reel_seconds = 60`, `max_reel_mb = 50` (already seeded in `public.platform_settings` via `20261215225000_phase2_core_schemas_and_tables.sql`).
  - **`DEC-04`:** Auth-gated MVP (`anon` has zero table/RPC read access; `/reels/:id` redirects unauthenticated visitors to `/login?redirect=...`).
  - **`DEC-05`:** Hybrid Storage (`public-reels`, `private-reels`, `public-thumbnails`, `private-thumbnails`), parent-inherited thumbnail privacy, `60m` Signed URLs for private Reels/thumbnails, and async `sync-account-media-privacy` migration.
  - **`DEC-06` & `DEC-07`:** Platform-independent video processing adapter; optional lazy `@ffmpeg/ffmpeg` WASM (H.264 encoder & Android benchmarks deferred to Phase 6); Tier 2 low-memory fallback (`video/webm` on Android + valid MP4 gallery upload); inspect actual MIME + magic bytes (`ftyp` vs EBML); Safari/iOS Unsupported Codec Notice for WebM-only clips; no universal 60 FPS claims.
  - **`DEC-10` & `DEC-12`:** Atomic `private.rate_limits` (`20 Reels/day`, `500 MB/day`, `120 reel_views/min`, `30 comments/min`, `60 shares/min`); server-side self-view exclusion in `record_reel_view` + daily dedup.
  - **`DEC-11`:** Mobile bottom nav visible on `/reels`, hidden on `/reels/:id` and restored on back navigation; forced `data-surface="media-dark"`.
- **Note on Phase 4 vs. Phase 5 Boundary:** Phase 4 delivered backend Migrations 10–13 and `sync-account-media-privacy` on Staging; frontend Home Feed/Post Creator UI and Reels UI are both currently placeholder pages (`HomePlaceholderPage.jsx`, `ReelsPlaceholderPage.jsx`, `CreatePlaceholderPage`).

---

## 3. Current Implementation Inventory

### Frontend (`src/`)
- **Routes (`src/App.jsx`, `src/config/constants.js`):**
  - `CONTENT_LIMITS` (`MAX_REEL_SECONDS: 60`, `MAX_REEL_MB: 50`, `MAX_CAROUSEL_PHOTOS: 5`) already defined.
  - `ROUTES.REELS` (`/reels`), `ROUTES.REEL_DETAIL` (`/reels/:id`), `ROUTES.CREATE_REEL` (`/create/reel`) already wired in `App.jsx` with `AppShell` (`isMediaSurface`, `showBottomNav={false}` on `/reels/:id` and `/create/reel`).
  - `ReelsPlaceholderPage.jsx` implements the `/reels/:id` back button and `9:16` dark placeholder frame.
  - `CreateActionSheet.jsx` already includes the `Reel Video` option routing to `/create/reel` with `registerBackHandler`.
  - `ProfilePage.jsx` renders the `Reels` tab (`activeTab === 'reels'`) and `reels_count` stat, currently showing a placeholder empty state.
- **Services & Platform (`src/services/`, `src/platform/`):**
  - `profileService.js` demonstrates Storage upload (`avatars`), `getPublicUrl`, and RPC patterns; `socialService.js` demonstrates cursor pagination & error handling.
  - `src/platform/lifecycle.js` is a `Escape`-key stub; `mediaCapabilities.js`, `cameraMedia.js`, `filesystem.js`, and `mediaService.js` do **not** exist yet.
  - `package.json` has `browser-image-compression@2.0.2`, `@supabase/supabase-js@2.49.4`, `@tanstack/react-query@5.74.3`, `lucide-react@0.503.0`, **but does not yet have `tus-js-client`**.

### Backend (`supabase/`)
- **Existing Phase 2/4 Foundations:**
  - `public.profiles.reels_count` (`>= 0`) exists.
  - `public.platform_settings` already has `max_reel_seconds` (`60`), `max_reel_mb` (`50`), `daily_reel_limit` (`20`), `daily_upload_mb_limit` (`500`), `rate_limit_reel_views_per_min` (`120`), `rate_limit_comments_per_min` (`30`), `rate_limit_shares_per_min` (`60`).
  - `private.rate_limits` & `private.check_rate_limit(p_uid, p_action_key, p_window_unit, p_limit)` exist.
  - `public-thumbnails` & `private-thumbnails` buckets (`1 MiB`, `image/jpeg|png|webp`) already exist.
  - `public.media_privacy_migrations` & `public.media_privacy_cleanup_items` exist.

---

## 4. Reusable Components vs. Missing Components

| Category | Reusable As-Is | Requires Extension / New Implementation |
|---|---|---|
| **Routing & Shell** | `App.jsx` (`/reels`, `/reels/:id`, `/create/reel`), `AppShell.jsx`, `CreateActionSheet.jsx`, `RouteGuards.jsx`, `CONTENT_LIMITS` | Replace `ReelsPlaceholderPage` and `CreatePlaceholderPage(kind="reel")`; wire `ProfilePage` Reels grid |
| **Platform & Media** | `src/config/supabase.js`, `src/config/env.js`, `src/platform/lifecycle.js` | `src/platform/mediaCapabilities.js`, `src/services/mediaService.js` (Tus + signed URL cache + magic-byte validator), `src/features/reels/*` |
| **Database Schema** | `profiles.reels_count`, `platform_settings`, `private.rate_limits`, `hashtags`, `media_privacy_migrations` | `reels`, `reel_likes`, `reel_views`, `saved_reels`, `reel_hashtags`; widen `comments` (`target_type`, `reel_id`); add `audio_tracks` (or defer FK) |
| **Storage & Privacy Sync** | `public-thumbnails`, `private-thumbnails`, `private.can_view_user_content`, `private.is_active_user` | Create `public-reels` & `private-reels` buckets (`50 MiB`, `video/mp4, video/webm`); extend `can_view_post_storage_object` / `can_upload_post_media` & `sync-account-media-privacy/worker.ts` for Reels |
| **RPCs & Triggers** | `private.check_rate_limit` (count-based) | Weighted byte-quota helper for `daily_upload_mb_limit`; `create_reel`, `get_reels_feed`, `get_profile_reels`, `get_reel_detail`, `record_reel_view`; extend `soft_delete_content`, `record_content_share`, `get_post_comments` (or `get_reel_comments`), `enqueue_profile_privacy_migration` |

---

## 5. Database & Storage Gap Analysis

### 5.1 Video Metadata Justification (`public.reels`)
- **Duration (`duration_seconds numeric(5,2)`):** **Required.** Enforces `> 0 AND <= 60` (`DEC-03`) and drives player progress/scrubbing UI without downloading the full video first.
- **Width & Height (`width integer`, `height integer`):** **Required.** Prevents layout shift (CLS) in `9:16` / aspect-ratio containers and detects non-vertical clips for `object-contain` vs `object-cover` framing.
- **MIME Type (`mime_type text`):** **Required.** Cross-checked against `storage.objects.metadata->>'mimetype'` (`video/mp4`, `video/webm`) and used by the player to detect WebM-only clips on Safari/iOS (`DEC-07`).
- **File Size (`byte_size bigint`):** **Required.** Cross-checked against `storage.objects.metadata->>'size'` (`1..52428800`) and required for `daily_upload_mb_limit` (`500 MB/day`) accounting.
- **Codec / Container Metadata (`codec_info text` or `edit_metadata jsonb`):** **Optional / Minimal.** A small `codec` / `container` or `edit_metadata jsonb` helps Safari/iOS detect unsupported codecs (e.g., `vp9` inside `.mp4` or `.webm`) before `<video>` erroring; raw FFmpeg flags are not needed in Phase 5.
- **Thumbnail Path (`thumbnail_bucket`, `thumbnail_path`):** **Required.** Enables instant poster frames in Reels feed, Profile grid, and Share cards without decoding video.
- **Processing Status (`upload_status`, `processing_status`) & Error State (`error_message`):** **Required if async/two-step upload or future Phase 6 processing is supported;** if Phase 5 only commits via `create_reel` after client upload (like `create_photo_post`), `upload_status = 'uploaded'` and `processing_status = 'ready'` keep schema parity with `post_media` and Phase 6.

### 5.2 Critical Backend Gaps Found in Existing Phase 4 Objects
1. **`sync-account-media-privacy/worker.ts` & `media_privacy_cleanup_items`:** Currently only handle `public.post_media` (`public-posts` / `private-posts`) and disallow `public-reels` / `private-reels` in `media_privacy_cleanup_items.source_bucket` `CHECK` constraint (`20261219065835`). Also `verifySafeToDeleteCleanupItem` and `checkUserSyncInvariants` only query `post_media`.
2. **`private.enqueue_profile_privacy_migration` (`20261219070229`):** Only counts mismatched `post_media` rows; must also count mismatched `public.reels` rows!
3. **`private.can_view_post_storage_object` (`20261219070236`):** Only checks `private-posts` / `private-thumbnails` against `public.post_media`; must be extended (or paired with a Reel helper) so `private-reels` and Reel thumbnails in `private-thumbnails` pass `SELECT` RLS for authorized viewers.
4. **`private.check_rate_limit` (`20261219065835`):** Increments `request_count` by `1` only; cannot enforce `daily_upload_mb_limit` (`500 MB/day`) without a weighted delta helper or daily sum query.
5. **`public.comments` (`20261219070229`), `soft_delete_content` & `record_content_share` (`20261219070243`):** Currently hardcoded to `'post'` only.

---

## 6. Video Compatibility Analysis

- **Containers & Codecs:**
  - `video/mp4` (H.264 / AAC): Universal playback across Chrome, Android WebView, and Safari/iOS.
  - `video/webm` (VP8 / VP9 / Opus): Native on Chrome & Android WebView (`MediaRecorder` default), **unsupported or restricted on Safari/iOS**.
- **Honest Format Inspection (`DEC-07`):**
  - Never treat `new File([webmBlob], 'video.mp4')` as transcoding.
  - Inspect file header magic bytes client-side (`0x1A 0x45 0xDF 0xA3` EBML for WebM; offset 4 `ftyp` box for MP4) before upload, and cross-check `storage.objects.metadata->>'mimetype'` server-side in `create_reel`.
- **Playback Strategy (`DEC-06`):**
  - Strictly **1** active `<video>` element playing (`IntersectionObserver >= 75%` visibility).
  - Preload at most `currentIndex + 1` (`preload="metadata"` on slow connections / `deviceMemory <= 2`).
  - Unload `src` (`video.removeAttribute('src'); video.load();`) at distance `>= 2` to free Android hardware video decoders.

---

## 7. Security Findings & Threat Review

| Severity | Threat / Risk | Assessment & Required Phase 5 Mitigation |
|---|---|---|
| **High** | **Privacy migration gap for Reels** | If `public.reels` is added without updating `sync-account-media-privacy`, `enqueue_profile_privacy_migration`, and `media_privacy_cleanup_items`, toggling `is_private` will leave private Reel videos in `public-reels`! Must be updated in the same Phase 5 migration/deploy set. |
| **High** | **Private Reel & thumbnail Storage bypass** | `private-reels` and `private-thumbnails` must use `SECURITY DEFINER` (`SET search_path = ''`) RLS checking `is_active_user`, `can_view_user_content`, and active `reels.status = 'active'` (with `is_admin` gated after `is_active_user`), plus `60m` Signed URLs refreshed before expiry. |
| **Medium** | **Spoofed MIME types / malformed containers** | Client magic-byte check (`ftyp` vs EBML) + Storage bucket `allowed_mime_types = ['video/mp4', 'video/webm']` + `file_size_limit = 52428800` + `create_reel` verifying `storage.objects.metadata->>'mimetype'` and `size` under `profiles FOR UPDATE` lock. |
| **Medium** | **Quota & rate-limit bypass (`20/day`, `500 MB/day`, `120 views/min`)** | Enforce `daily_reel_limit` and `daily_upload_mb_limit` inside `create_reel` (after `client_upload_id` idempotency check) using `private.rate_limits`; enforce `record_reel_view` self-view exclusion + daily `(reel_id, viewer_id, viewed_date)` dedup + `120/min` limit. |
| **Medium** | **Orphaned video / thumbnail objects on interrupted Tus upload or failed `create_reel`** | `client_upload_id` idempotency on `reels`; immediate client `storage.remove()` on cancel/fatal error; daily `cleanup-orphaned-media` cron (Phase 7) must check both `post_media` and `reels`. |
| **Low** | **Client-supplied `duration_seconds` / `width` / `height` spoofing** | Without server-side `ffprobe`, a malicious client could lie about `duration_seconds <= 60` while uploading a 50 MB video. Bounded by `50 MB` bucket cap and `CHECK (duration_seconds > 0 AND duration_seconds <= 60)`. |
| **Low** | **Suspended user mid-playback / block-unblock** | Signed URLs (`60m`) remain valid until TTL expiry (documented `DEC-05` caveat); DB RPCs (`get_reels_feed`, `record_reel_view`, `comments`) immediately block suspended/blocked users via `is_active_user` and `is_blocked_between`. |

---

## 8. Performance & Android Considerations

- **Hardware Decoder Limits:** Android WebView devices typically cap concurrent hardware H.264/VP9 decoders (often 2–4). Enforcing 1 active `<video>`, `currentIndex + 1` preload, and `>= 2` `src` unloading prevents `MEDIA_ERR_DECODE` crashes.
- **Low-Memory (`deviceMemory <= 2 GB`) Fallback:** Disable neighbor preloading, avoid loading `@ffmpeg/ffmpeg` WASM (Phase 6), and extract thumbnails via `<video>` seek + `<canvas>` downscaled to `<= 400px` WebP (`<= 1 MB`).
- **Tus Resumable Uploads (`tus-js-client`):** Required for video uploads `> 6 MB` (up to `50 MB`) over unstable mobile 4G networks, with cancel support and progress `%`. Note: Supabase Storage Tus endpoint requires `x-upsert: false` (since `UPDATE` on `public-reels`/`private-reels` is denied by RLS).
- **Safari / iOS WebM:** Surface `UnsupportedCodecNotice` cleanly when `video.error` (`MEDIA_ERR_SRC_NOT_SUPPORTED`) or pre-check detects `video/webm` on Safari/WebKit.

---

## 9. Proposed Staged Implementation Roadmap for Phase 5

1. **Stage 5A — Database Schema, Buckets & Privacy Sync Extension:**
   - *Scope:* Migration 14 (`public.reels`, `reel_likes`, `reel_views`, `saved_reels`, `reel_hashtags`, widen `comments`, `daily_upload_mb_limit` quota helper, `public-reels` & `private-reels` buckets + RLS, extend `enqueue_profile_privacy_migration` & `media_privacy_cleanup_items`). Update `sync-account-media-privacy/worker.ts`.
   - *Tests & QA:* Vitest mocked worker tests for Reels + Staging SQL verification (`BEGIN/ROLLBACK`).
   - *Rollback:* Forward-fix migration / Edge Function rollback; do not apply to Production until Stage 5D QA passes.
2. **Stage 5B — Reel RPCs (`create_reel`, `get_reels_feed`, `get_profile_reels`, `get_reel_detail`, `record_reel_view`, `soft_delete_content`, `record_content_share`):**
   - *Scope:* Migration 15 implementing all `SECURITY DEFINER` / `SECURITY INVOKER` Reel RPCs with `profiles FOR UPDATE` lock ordering and `DEC-12` self-view exclusion.
   - *Tests & QA:* Negative RLS/RPC tests on Staging (`anon`, suspended, blocked, private non-follower, self-view, `20/day` & `500 MB/day` quota).
3. **Stage 5C — Frontend Media Service, Capability Detector & Gallery Reel Uploader (`/create/reel`):**
   - *Scope:* Install `tus-js-client`, implement `mediaCapabilities.js`, magic-byte validator, Canvas WebP thumbnail extractor, `mediaService.js` (Tus upload + Signed URL cache), and gallery-upload `/create/reel` flow.
   - *Tests & QA:* Unit tests for magic bytes, quota errors, cancel cleanup, and `client_upload_id` retry.
4. **Stage 5D — Reels Vertical Player, `/reels/:id`, Interactions & Profile Reels Tab:**
   - *Scope:* Replace `ReelsPlaceholderPage`, wire `100dvh` snap player (1 active decoder, `currentIndex + 1` preload, `>= 2` unload), mute toggle, double-tap like, 1-level comments drawer, save, share, `record_reel_view` (`>= 2s` active playback), `UnsupportedCodecNotice`, and `ProfilePage` Reels grid.
   - *Tests & QA:* Vitest component/hook tests, `lint`/`build`, and live Staging QA + checkpoint commit.

---

## 10. Decisions Requiring User Approval

| # | Question | Recommended Default | Alternatives | Impact | Blocks Stage 5A? |
|---|---|---|---|---|---|
| **1** | Should `public.reels.audio_track_id` be created now (requiring a stub `public.audio_tracks` table in Phase 5) or added in Phase 7 when `audio_tracks` & `audio-assets` ship? | **Defer `audio_track_id` FK to Phase 7** (keep `audio_title text DEFAULT 'Original Audio'` in Phase 5). | Create `public.audio_tracks` table early in Phase 5 with 0 rows. | Avoids premature Phase 7 table/RLS surface in Phase 5 while keeping UI ready. | **Yes (Schema)** |
| **2** | How should `daily_upload_mb_limit` (`500 MB/day`) be enforced? | **Add a weighted `private.check_byte_quota(p_uid, p_bytes, p_limit_mb)` using `private.rate_limits`** (stores bytes/KB in `request_count` or a `bigint` column). | Sum `reels.byte_size` + `post_media.byte_size` for `created_at >= date_trunc('day', now())`. | `rate_limits` stays O(1) even if user deletes posts/reels to bypass daily quota. | **Yes (Schema/RPC)** |
| **3** | Should `public.media_privacy_cleanup_items` rename/generalize `post_media_id` -> `media_row_id` + `media_table` (`'post_media' \| 'reels'`) or add a nullable `reel_id` column? | **Add nullable `reel_id` (making `post_media_id` nullable with `CHECK ((post_media_id IS NOT NULL) <> (reel_id IS NOT NULL))`)** so Phase 4 rows stay backward-compatible. | Separate `reel_privacy_cleanup_items` table. | Single unified cleanup queue in `worker.ts` without duplicating retry logic. | **Yes (Schema/EF)** |
| **4** | Is installing `tus-js-client` approved for Phase 5C resumable video uploads (`> 6 MB`)? | **Yes — install `tus-js-client`** (MIT, matches `PROJECT_OVERVIEW.md` & `STORAGE_AND_MEDIA_PLAN.md`). | Standard `supabase.storage.upload()` only. | Standard `upload()` risks 4G drops on 20–50 MB videos. | **No (Blocks 5C only)** |
| **5** | Should Phase 5 also wire `HomeFeed` / `CreatePost` UI (from Phase 4) or stay strictly scoped to Reels & Video Infrastructure first? | **Keep Phase 5 strictly scoped to Reels & Video Infrastructure** (Stage 5A–5D). | Build Phase 4 Post UI alongside Phase 5. | Smaller, safer review and Staging QA surface. | **No** |
