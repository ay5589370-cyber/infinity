# Storage, Video Processing & Media Optimization Plan — Infinity

> **Document Scope:** Synchronized Media & Storage Architecture for **Infinity** (`com.infinitylove.app`).
> **Strict Boundaries:** Documentation only — no application code, SQL migrations, bucket creations, package installs, or Edge Function deployments are executed here.
> **Backend Platform:** Supabase Storage (`infinity-love` Production / Staging) + PostgreSQL 17 + Client-Side Pre-Processing behind platform adapters (zero Express media server).

---

## 1. Hybrid Media Storage Privacy Architecture (`DEC-05`)

### 1.1 Why PostgreSQL RLS Does Not Protect Public Storage URLs
- Supabase Storage buckets configured with `public = true` serve objects directly over CDN endpoints **without** evaluating `storage.objects` `SELECT` RLS.
- Once a public URL is shared, cached by a browser/CDN, or intercepted, anyone holding that URL can still fetch it even if PostgreSQL RLS hides the database row.
- Therefore, **public buckets hold only explicitly public content**, while **private-account posts/reels/thumbnails, 24h stories, and chat attachments always use private buckets (`public = false`) with Storage RLS and short-lived Signed URLs**.

### 1.2 Approved 10-Bucket Inventory (`DEC-05` — Matches `DATABASE_DESIGN.md` 1:1)
| Visibility | Bucket Name | Purpose | Parent Privacy Rule |
| :--- | :--- | :--- | :--- |
| **Public** (`public = true`) | **`avatars`** | User profile avatars | Always public for search/mentions/notifications. |
| **Public** (`public = true`) | **`public-posts`** | Public-account post images/videos | Only for `is_private = false` accounts. |
| **Public** (`public = true`) | **`public-reels`** | Public-account Reel videos | Only for `is_private = false` accounts. |
| **Public** (`public = true`) | **`public-thumbnails`** | Thumbnails for public posts/reels | Inherits parent `public-posts` / `public-reels` privacy. |
| **Public** (`public = true`) | **`audio-assets`** | Curated background music tracks | Public read, Admin-only write. |
| **Private** (`public = false`) | **`private-posts`** | Private-account post images/videos | Signed URLs (`60m`); Storage RLS enforced. |
| **Private** (`public = false`) | **`private-reels`** | Private-account Reel videos | Signed URLs (`60m`); Storage RLS enforced. |
| **Private** (`public = false`) | **`private-thumbnails`** | Thumbnails for private posts/reels | Inherits parent `private-posts` / `private-reels` privacy (`60m`). |
| **Private** (`public = false`) | **`stories`** | 24h photo/video stories | Always private (`60m` Signed URLs). |
| **Private** (`public = false`) | **`chat-attachments`** | 1:1 DM image attachments | Strictly private (`15m` Signed URLs). |

### 1.3 Account Privacy Migration (`sync-account-media-privacy`) & Non-Revocability Caveat
```mermaid
flowchart LR
    Pub["Public Buckets\n(public-posts, public-reels, public-thumbnails)"]
    Priv["Private Buckets\n(private-posts, private-reels, private-thumbnails)"]
    Pub -->|"Public -> Private\n1. DB RLS blocks non-followers immediately\n2. Create media_privacy_migrations job\n3. Edge Function copies -> updates DB -> verifies -> deletes source"| Priv
    Priv -->|"Private -> Public\n1. DB RLS opens immediately\n2. Async Edge Function migrates private-* -> public-* (or keeps signed URLs until done)"| Pub
```

- **Authorization:** `sync-account-media-privacy` Edge Function validates the caller JWT via `auth.getUser(token)`, verifies the caller is `'active'` in `public.profiles`, and allows execution only for the account owner (or an active Admin via `user_roles`).
- **Migration State, Verification & Durable Source Cleanup:**
  - Toggling `profiles.is_private` is guarded while `media_privacy_migrations.status IN ('pending','processing','cleanup_pending','failed')` (any unresolved migration must retry to `'completed'` before privacy reversal is permitted), creates a `pending` migration record, and sets `profiles.privacy_sync_status = 'migrating_to_private' | 'migrating_to_public'`.
  - The Edge Function validates `job.direction` matches current `profiles.is_private` (rejecting stale superseded `jobId`s with `409`), atomically locks `'pending' | 'failed' | 'cleanup_pending'` jobs to `'processing'`, and processes mismatched `post_media` items in batches: **copy to target bucket → verify destination metadata via Storage `info()` (non-empty normalized path/bucket, byte size parity including retry thumbnail source-size lookup, and MIME/Content-Type; does not perform pixel-level image decoding) → persist durable source paths in `public.media_privacy_cleanup_items` → update `post_media` bucket pointers**.
  - After all `post_media` pointers match target privacy, the Edge Function checks that each queued cleanup row is **not referenced** by `public.post_media` and uses an opposite-privacy bucket before calling `.remove()`, then handles `.exists()` using `@supabase/storage-js` semantics (`{ data: false, error: 404/NoSuchKey }` = verified absent; thrown/non-404 errors = retryable `'failed'`), recording `'deleted'` vs `'failed'` per item.
  - **Completion Gate:** If any `media_privacy_cleanup_items` row fails deletion or remains uncleaned, the job transitions to **`'cleanup_pending'`** and `profiles.privacy_sync_status` stays **`'failed'`** so subsequent retries delete only remaining source objects before transitioning to `'completed'` and `'idle'`.
  - **Privacy-Matched Upload Enforcement & Bucket Validation:** `private.can_upload_post_media()` enforces on Storage `INSERT` that `public-posts`/`public-thumbnails` accept uploads *only* when `profiles.is_private = false` and `private-posts`/`private-thumbnails` accept uploads *only* when `profiles.is_private = true`. Phase 4 Storage migration validates existing bucket flags/limits/MIME arrays rather than silently overwriting pre-existing configurations (and leaves `avatars` untouched).
- **Important URL & Cache Limitation:** Toggling `profiles.is_private = true` in PostgreSQL **does not revoke** previously exposed public URLs or external CDN/browser cached copies; old public URLs stop resolving only after migration removes the public objects and cache TTLs expire. Similarly, minted Signed URLs remain valid until their short TTL expires.

### 1.4 Signed URL Issuance, Expiry & Refresh
- **TTLs:** `chat-attachments`: **15 minutes** (`900s`); `private-posts`, `private-reels`, `private-thumbnails`, `stories`: **60 minutes** (`3600s`).
- Clients store only `(storage_bucket, object_path)` in PostgreSQL—**never** permanent signed URLs. React Query `useSignedMediaUrl(bucket, path)` caches signed tokens for `ttl - 120s` and refreshes automatically on expiration or `403` media load errors.

---

## 2. Storage Object Path Conventions & RLS Policies

All write policies verify `private.is_active_user((select auth.uid()))`. Upsert (`INSERT + SELECT + UPDATE`) is allowed **only** on `avatars`.

| Bucket | Public? | Max Size | Allowed MIME Types | Object Path Convention | `SELECT` RLS | `INSERT / UPDATE / DELETE` RLS | Upsert? | Signed URL? |
| :--- | :---: | :---: | :--- | :--- | :--- | :--- | :---: | :---: |
| **`avatars`** | Yes | 2 MB | `image/jpeg`, `image/png`, `image/webp` | `{user_id}/{uuid}.webp` | Public CDN (`SELECT` for upsert) | `INSERT/SELECT/UPDATE/DELETE` where `folder[1] = uid` + active | **Yes** | No |
| **`public-posts`** | Yes | 30 MB | `image/jpeg`, `image/png`, `image/webp` *(Phase 4 photo-only; `video/mp4` added Phase 5+)* | `{user_id}/{post_id}/{uuid}.{ext}` | Public CDN | `INSERT` (`can_upload_post_media`: active owner + `is_private = false` + path regex); `DELETE` (active owner folder) | No | No |
| **`private-posts`** | No | 30 MB | `image/jpeg`, `image/png`, `image/webp` *(Phase 4 photo-only)* | `{user_id}/{post_id}/{uuid}.{ext}` | Active + `can_view_post_storage_object` (`owner` or `can_view_user_content` + active post) | `INSERT` (`can_upload_post_media`: active owner + `is_private = true` + path regex); `DELETE` (active owner folder) | No | **Yes (60m)** |
| **`public-reels`** | Yes | 50 MB | `video/mp4`, `video/webm` | `{user_id}/{reel_id}/{uuid}.{ext}` | Public CDN | `INSERT/DELETE` where `folder[1] = uid` + active | No | No |
| **`private-reels`** | No | 50 MB | `video/mp4`, `video/webm` | `{user_id}/{reel_id}/{uuid}.{ext}` | Active + `can_view_user_content(uid, folder[1])` + reel active | `INSERT/DELETE` where `folder[1] = uid` + active | No | **Yes (60m)** |
| **`public-thumbnails`** | Yes | 1 MB | `image/jpeg`, `image/png`, `image/webp` *(Phase 4 photo posts emit `<= 400px` WebP thumbnails)* | `{user_id}/{parent_id}_thumb_{uuid}.webp` | Public CDN | `INSERT` (`can_upload_post_media`: active owner + `is_private = false` + path regex); `DELETE` (active owner folder) | No | No |
| **`private-thumbnails`** | No | 1 MB | `image/jpeg`, `image/png`, `image/webp` | `{user_id}/{parent_id}_thumb_{uuid}.webp` | Inherits parent post/reel visibility via `can_view_post_storage_object` | `INSERT` (`can_upload_post_media`: active owner + `is_private = true` + path regex); `DELETE` (active owner folder) | No | **Yes (60m)** |
| **`stories`** | No | 20 MB | `image/jpeg`, `image/png`, `image/webp`, `video/mp4` | `{user_id}/{story_id}/{uuid}.{ext}` | Active non-expired viewable, owner archive, or Admin | `INSERT/DELETE` where `folder[1] = uid` + active | No | **Yes (60m)** |
| **`chat-attachments`** | No | 5 MB | `image/jpeg`, `image/png`, `image/webp` | `{conversation_id}/{user_id}/{uuid}.{ext}` | Both segments + active + member + not blocked | `INSERT/DELETE` if member + `folder[2] = uid` + active + not blocked | No | **Yes (15m)** |
| **`audio-assets`** | Yes | 10 MB | `audio/mpeg`, `audio/mp4`, `audio/aac` | `tracks/{track_id}/{uuid}.{ext}` | Public CDN | **Admin / `service_role` only** | No | No |

### Chat Attachments Dual-Segment Validation (`{conversation_id}/{user_id}/{uuid}.{ext}`)
1. Regex guard confirms `folder[1]` and `folder[2]` are valid UUID strings.
2. `folder[1]` must satisfy `private.is_conversation_member(folder[1]::uuid, (select auth.uid()))`.
3. For `INSERT`/`DELETE`, `folder[2]` must equal `(select auth.uid())::text`.
4. `SELECT` and `INSERT` both enforce `private.is_active_user((select auth.uid()))` and zero mutual `blocks` between participants.

---

## 3. Capacitor Native Media Support (`src/platform/cameraMedia.js`)

`@capacitor/camera` handles **photo capture and photo picking only**—never video recording or video gallery selection:
- **Photo Capture / Pick:** Web file input / `getUserMedia` snapshot vs. `@capacitor/camera` (`CameraResultType.Uri`, never large `Base64`).
- **Video Recording:** Web & Capacitor Android WebView `getUserMedia({ video, audio })` + `MediaRecorder` (requesting `CAMERA` & `RECORD_AUDIO` runtime permissions) with fallback to `<input type="file" accept="video/*" capture="camcorder">`.
- **Video Gallery Pick:** Web `<input type="file" accept="video/mp4,video/webm,video/quicktime">` vs. `@capawesome/capacitor-file-picker` (`FilePicker.pickVideos({ readData: false })`) or WebView `onShowFileChooser`, streaming via `Capacitor.convertFileSrc(uri)` to avoid WebView OOM.
- **Permissions, Cancellation & Lifecycle:** Cancellation returns `{ cancelled: true }` silently; permanently denied permissions show "Open App Settings"; Android WebView background reclaim recovers draft state from IndexedDB/`Preferences` (`appRestoredResult`).

---

## 4. Video Compatibility, Optional FFmpeg WASM & Tier 2 Fallback (`DEC-06`, `DEC-07`)

- **Codec Detection & Honest Format Handling:** `MediaRecorder` outputs `video/mp4` (Safari/iOS) or `video/webm` (Chrome/Android WebView). **Never** assume `new File([webmBlob], 'video.mp4')` converts codecs. Inspect actual `blob.type` + magic bytes (`ftyp` vs. EBML) before upload.
- **Optional FFmpeg WASM (`DEC-06`):** `@ffmpeg/ffmpeg` is lazy-loaded strictly inside `/create/reel` when destructive edits are needed (not mandatory for app startup or basic uploads). Phase 6 verifies H.264 encoder availability in the chosen FFmpeg build and benchmarks real Android phones. Single-thread WASM is the safe default (multi-thread only if `window.crossOriginIsolated === true`).
- **Aspect Ratio Preservation:** Explicit `scale` + centered `crop` or `pad` math prevents stretching non-9:16 videos.
- **Tier 2 Low-Memory Fallback & Safari Notice (`DEC-07`):**
  - Low-RAM (`<= 2 GB`) or unsupported devices bypass WASM and export via Canvas/`MediaRecorder` (WebM on Android) or accept valid MP4 gallery uploads / passthrough clips (`<= 50 MB`, `<= 60s`).
  - Safari/iOS viewers encountering a WebM-only clip without an MP4 alternative display an explicit **Unsupported Codec Notice** (and offer an MP4 alternative when available).

---

## 5. Recoverable Upload Saga & Metadata Alignment

```mermaid
flowchart TB
    Start["Stage 1-3: Capture/Pick -> Validate MIME/Magic/Duration -> Process/Fallback + Extract Thumb"]
    Draft["Persist Local Draft & client_upload_id\n(IndexedDB / Capacitor Preferences)"]
    UpThumb["Upload Thumbnail\n(public-thumbnails or private-thumbnails)"]
    UpMedia["Upload Media\n(Tus Resumable > 6MB, Progress + Retry + Cancel)"]
    DBCommit["Idempotent DB Commit RPC\n(UNIQUE client_upload_id; upload_status = 'uploaded')"]
    Done["Success: Clear Draft & Invalidate Feeds"]
    Clean["Cancel / DB Error: Immediate storage.remove(paths)\n(Fallback: 24h+ Reference-Checked Orphan Cron)"]
    Resume["App Killed / Offline: Resume via Tus Fingerprint"]

    Start --> Draft --> UpThumb --> UpMedia
    UpMedia -->|Network Drop| Resume --> UpMedia
    UpMedia -->|Cancel / Fatal| Clean
    UpMedia -->|Success| DBCommit
    DBCommit -->|Success| Done
    DBCommit -->|Error| Clean
```

- **Metadata Alignment (`DATABASE_DESIGN.md`):** Every media record stores `storage_bucket`, `object_path` (or `thumbnail_bucket`/`thumbnail_path`), `mime_type`, `byte_size`, `width`, `height`, `duration_seconds`, `upload_status`, `processing_status`, and `client_upload_id`.
- **Orphan Cleanup:** Daily `pg_cron` → `cleanup-orphaned-media` Edge Function sweeps paginated Storage batches (`limit = 100`) **older than 24 hours**, verifying against all media tables (including soft-deleted retained records) that no DB row references the object before deleting.

---

## 6. Playback Optimization, Stories Cleanup & Audio Licensing

- **Playback (`DEC-06`):** Strictly **1** active playing `<video>` (`IntersectionObserver >= 75%`); preload only `currentIndex + 1` (`preload="metadata"` on slow connections/Data Saver); pause & unload `src` at distance `>= 2`; pause on app background; low-memory mode (`deviceMemory <= 2 GB`) disables neighbor preloading; lazy images + skeleton shimmers prevent CLS. No universal 60 FPS claims.
- **Stories Cleanup:** DB RLS hides expired stories immediately at 24h; hourly `pg_cron` → `cleanup-expired-stories` deletes unarchived expired objects (`is_archived = false`) in paginated batches with retry logging, never deleting retained archive/Highlight files.
- **Server Validation & Quotas (`DEC-10`):** Client checks are UX-only. Server enforces bucket MIME/size limits (banning `image/svg+xml`, `text/html`), optional `verify-media` magic-byte checks, and atomic quotas (**20 Reels/day**, **500 MB/day** in `platform_settings`).
- **Audio Licensing:** Admin-curated `audio_tracks` (`license_type`, `attribution_text`, `is_active`, `moderation_reason`). Disabled tracks vanish from the editor picker; existing Reels preserve integrity (`ON DELETE SET NULL`) and show `"Audio Unavailable"` (or mute/remove if legally required).

---

## 7. Scope Summary (`MVP` vs. `Future`)

- **MVP (Phases 1–12):** Hybrid 10-bucket Storage (`DEC-05`), `sync-account-media-privacy` Edge Function, optional FFmpeg WASM + Tier 2 fallback (`DEC-06`, `DEC-07`), Tus resumable uploads, normalized `post_media`, 1-active-Reel playback, 24h Story cleanup cron, curated `audio_tracks`.
- **Future (Post-Phase 12):** Native Android CameraX / hardware transcoder plugin, **Cloudflare Stream / Mux / R2** adaptive HLS streaming, automated NSFW/CSAM scanning webhook, and Story Highlights collections.
