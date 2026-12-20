# Known Issues, Technical Uncertainties & Decision Register

> **Document Scope:** Risk Register, Decision Register (`DEC-01`–`DEC-12`), and Cross-Document Synchronization Status for **Infinity** (`com.infinitylove.app`).
> **Strict Scope:** Documentation only — no application code, SQL migrations, dependency installs, or Supabase modifications are performed here.

---

## 1. Technical Uncertainties & Engineering Risks

### 1.1 Video Export, H.264 Licensing & Low-End Android Performance (`DEC-06`, `DEC-07`)
- **Optional WASM Strategy:** `@ffmpeg/ffmpeg` WASM is **not** a mandatory architectural dependency. All capture, preview, and export sits behind a platform-independent video processing adapter (`src/platform/mediaCapabilities.js` + export adapter).
- **H.264 Encoder Availability Risk:** Open-source LGPL builds of FFmpeg WASM may omit `libx264` (GPL) or use alternative encoders with varying speed and binary size. During **Phase 6**, actual H.264 encoder availability in the chosen FFmpeg build must be verified before relying on it for MP4 export.
- **Device & Browser Codec Variance:** `MediaRecorder` outputs `video/mp4` on Safari/iOS WebKit and `video/webm` (VP8/VP9/H.264) on Chrome/Android WebView. Never treat `new File([webmBlob], 'video.mp4', { type: 'video/mp4' })` as transcoding—always inspect actual `blob.type` and magic bytes (`ftyp` vs. EBML).
- **COOP/COEP & Memory Constraints:** Multi-threaded WASM requires `COOP: same-origin` and `COEP: require-corp` headers (which can conflict with third-party embeds/OAuth popups), while single-threaded WASM is slower and risks OOM on `<= 2–3 GB` RAM Android phones.
- **Phase 6 Benchmarking & Tier 2 Fallback:** Real physical Android devices will be benchmarked in Phase 6. On unsupported browsers or low-memory devices (`deviceMemory <= 2 GB`), the editor falls back to Tier 2 (`Canvas`/`MediaRecorder` WebM or valid MP4 gallery upload / passthrough) so normal video uploads are never blocked. Safari/iOS viewers see an explicit unsupported-codec notice when encountering WebM-only clips without an MP4 alternative.

### 1.2 Native Android Video Recording & Gallery Selection Compatibility
- `@capacitor/camera` handles **photo capture and photo picking only**—it does not provide cross-platform video recording or video gallery selection.
- Video recording (`getUserMedia` + `MediaRecorder` inside WebView with runtime `CAMERA`/`RECORD_AUDIO` permissions vs. system camcorder intent) and video picking (`@capawesome/capacitor-file-picker` or WebView `onShowFileChooser` streaming `content://` URIs) carry device-specific OEM Android quirks (EXIF orientation, background WebView reclaim while external pickers are open) requiring Phase 12 physical-device regression testing.

### 1.3 Hybrid Media Privacy, Public URL Persistence & Privacy Migration (`DEC-05`)
- **Public URLs Are Not Private:** Unguessable UUIDs in public buckets do **not** protect private media. Only explicitly public content uses `public-posts`, `public-reels`, and `public-thumbnails`. Private-account content, `stories`, and `chat-attachments` always use private buckets and short-lived Signed URLs.
- **Public ↔ Private Transitions:** When an account toggles Public → Private, DB RLS blocks non-followers immediately while the `sync-account-media-privacy` Edge Function asynchronously migrates objects to `private-posts` / `private-reels` / `private-thumbnails` and updates `storage_bucket` in PostgreSQL. The transition is **not marked complete** until every required media row has migrated and verified; partial failures retry idempotently.
- **Non-Revocability of Already-Exposed Public URLs:** Changing `profiles.is_private = true` in PostgreSQL does **not** revoke previously shared public URLs or browser/CDN cached copies (those only stop resolving once migrated/deleted from public buckets and cache TTL expires). Similarly, already-minted Signed URLs remain valid until their short TTL (`15m` chat, `60m` stories/private media) expires.

### 1.4 Video Storage/Egress Monitoring & Future CDN Triggers
- Short-form video feeds generate heavy egress (e.g., an 8 MB Reel viewed 2,000 times consumes ~16 GB egress).
- Enforce 720p/60s caps, bounded `currentIndex + 1` preloading, and daily quotas (`platform_settings`). Define egress/buffering alert thresholds (e.g., `>= 70%` monthly plan egress) as the trigger to migrate video delivery/transcoding to **Cloudflare R2**, **Cloudflare Stream**, or **Mux** behind `services/mediaService.js`.

### 1.5 Permanent Account Deletion & Admin Audit History (`DEC-12`)
- Permanent account deletion (`delete-account` Edge Function) deletes user media across public and private buckets, deactivates push tokens, deletes `auth.users` (cascading social records), and preserves historical `moderation_logs` via `admin_id ON DELETE SET NULL` paired with an immutable `actor_snapshot` JSONB column. Active Admins must be demoted via an audited Admin action before permanent deletion is permitted.

### 1.6 Staging/Production Separation, Backups & PITR (`DEC-09`)
- `infinity-love` (`izywmfqcqzxrbuklorgb`) is designated **Production**. A separate **Staging** Supabase project will be created when environment setup is authorized (never casually copying production user PII to staging). Production launch requires an appropriate backup/PITR configuration subject to the active Supabase billing plan.

### 1.7 HostelHub Reference Alignment
- HostelHub serves strictly as a reference for Capacitor configuration and Android patterns (zero code copied). Exact plugin versions and Gradle targets will be verified against HostelHub during Phase 12 setup.

---

## 2. Decision Register (`DEC-01` – `DEC-12`)

| ID | Decision Topic | Approved Choice / Options Evaluated | Status | Technical Consequences | Related Docs |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **DEC-01** | **Workspace & HostelHub Policy** | Fresh React + Vite (JS) build in `D:\infinite`; HostelHub used strictly as Capacitor/Android reference (no code copied). | **APPROVED** | Clean modular JS codebase with zero legacy debt. | `EXISTING_PROJECT_AUDIT.md`, `PROJECT_OVERVIEW.md` |
| **DEC-02** | **Core Stack & Serverless Backend** | **Infinity** (`com.infinitylove.app`), React + Vite (JS), Tailwind CSS, React Router, Supabase (`infinity-love` PG 17: Auth, Postgres, Storage, Realtime, Edge Functions), Vercel, Capacitor (Phase 12). No Express backend. | **APPROVED** | All authorization & business invariants live in RLS, Postgres RPCs, and Edge Functions. | `PROJECT_OVERVIEW.md`, `SYSTEM_ARCHITECTURE.md`, `DEVELOPMENT_ROADMAP.md` |
| **DEC-03** | **Initial Video & Post Limits** | **60s max Reel**, **50 MB max Reel**, **5 photos/carousel** stored in `public.platform_settings` (tunable after performance/storage testing). | **APPROVED** | Server-configurable limits adjustable without frontend redeploys. | `STORAGE_AND_MEDIA_PLAN.md`, `DATABASE_DESIGN.md` |
| **DEC-04** | **Auth-Gated Browsing (MVP)** | Auth-gated MVP (`anon` has zero table/RPC read access); unauthenticated shared links show `/login?redirect=...` prompt. | **APPROVED** | Strong privacy boundary, prevents unauthenticated scraping, clean deep-link return flow. | `UI_UX_PLAN.md`, `SECURITY_PLAN.md`, `DATABASE_DESIGN.md` |
| **DEC-05** | **Hybrid Media Storage Strategy** | Public buckets (`avatars`, `public-posts`, `public-reels`, `public-thumbnails`, `audio-assets`); Private Signed-URL buckets (`private-posts`, `private-reels`, `private-thumbnails`, `stories`, `chat-attachments`). Thumbnails inherit parent privacy; async retryable `sync-account-media-privacy` migration. | **APPROVED** | Eliminates UUID-obscurity risk for private accounts while retaining fast CDN delivery for public feeds. | `SYSTEM_ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `STORAGE_AND_MEDIA_PLAN.md`, `SECURITY_PLAN.md` |
| **DEC-06** | **Video Editing Architecture** | Platform-independent adapter; optional lazy-loaded `@ffmpeg/ffmpeg` WASM (verify H.264 encoder in Phase 6); Tier 2 low-memory fallback; no universal 60 FPS or guaranteed MP4 export claims. | **APPROVED** | Low-RAM Android devices stay crash-free and can always upload video. | `SYSTEM_ARCHITECTURE.md`, `STORAGE_AND_MEDIA_PLAN.md`, `DEVELOPMENT_ROADMAP.md` |
| **DEC-07** | **Video Upload Compatibility** | Accept Tier 2 Android `video/webm` + MP4 gallery upload; inspect actual MIME/magic bytes (never pretend Blob→File transcodes); show unsupported-codec notice on Safari/iOS with MP4 alternative where available. | **APPROVED** | Honest cross-browser playback handling without silent corruption. | `STORAGE_AND_MEDIA_PLAN.md`, `UI_UX_PLAN.md`, `DEVELOPMENT_ROADMAP.md` |
| **DEC-08** | **Confirmed Product Identity & Theme** | App name: **Infinity**; Android Package ID: **`com.infinitylove.app`**; Default theme: **Dark**. | **APPROVED** | Ready for Phase 1 `index.html`, `ThemeService`, manifests, and Phase 12 Capacitor config. | `PROJECT_OVERVIEW.md`, `UI_UX_PLAN.md`, `DEVELOPMENT_ROADMAP.md` |
| **DEC-09** | **Environment Separation & Backups** | Existing `infinity-love` (`izywmfqcqzxrbuklorgb`) is **Production**; separate **Staging** Supabase project created when env setup is authorized; separate Vercel Preview/Prod configs; isolated secrets/migrations; backup/PITR plan before launch. | **APPROVED** | Protects Production data during development and migration testing. | `DEVELOPMENT_ROADMAP.md`, `SECURITY_PLAN.md`, `EXISTING_PROJECT_AUDIT.md` |
| **DEC-10** | **Initial Quotas & Rate Limits** | `platform_settings` defaults: **20 Reels/day**, **500 MB/day**, **30 comments/min**, **10 reports/day**, **60 messages/min**, **120 reel views/min** enforced atomically in `private.rate_limits` with `retry_after_seconds` on rejection. | **APPROVED** | Concurrency-safe abuse protection; Admin-configurable & audited. | `DATABASE_DESIGN.md`, `SECURITY_PLAN.md`, `STORAGE_AND_MEDIA_PLAN.md` |
| **DEC-11** | **Navigation Behavior** | Mobile keeps 5 tabs (`Home`, `Reels`, `Create (+)`, `Messages`, `Profile`) + `Create` action sheet; hide mobile bottom nav on deep-linked `/reels/:id` and restore on exit; desktop rail (`>= 768px`) includes `Explore` & `Notifications`; preserve safe areas, keyboard, and back stack. | **APPROVED** | Clean full-screen deep-link Reels UX on mobile and ergonomic navigation on desktop. | `UI_UX_PLAN.md`, `SYSTEM_ARCHITECTURE.md` |
| **DEC-12** | **Reel Self-Views & Admin Audit History** | Exclude creator self-views server-side in `record_reel_view`; keep daily dedup + rate limit; preserve `moderation_logs` via `admin_id ON DELETE SET NULL` + immutable `actor_snapshot`; require Admin demotion before permanent account deletion. | **APPROVED** | Accurate Reel metrics and unbreakable compliance audit trail across account deletions. | `DATABASE_DESIGN.md`, `SECURITY_PLAN.md`, `UI_UX_PLAN.md` |

---

## 3. Remaining Open Operational Items (`OPEN`)

No architectural (`DEC-01`–`DEC-12`) decisions remain open. Only operational execution items scheduled for later phases are marked `OPEN`:

| ID | Open Item | Status | Target Phase / Timing |
| :--- | :--- | :---: | :--- |
| **OPEN-01** | **Staging Supabase Project Provisioning:** Separate Staging project `infinity-staging` (`ddqmuztidkjnbfafmifh`) provisioned, `.env.local` isolated from Production `infinity-love` (`izywmfqcqzxrbuklorgb`), and Phase 2–3 migrations (`9/9`) verified on Staging. *(Vercel Preview env linking remains pending Vercel deployment setup.)* | **RESOLVED (Staging Provisioned)** | Phase 2–3 (Vercel Preview pending deploy) |
| **OPEN-02** | **Production Supabase Billing Tier, PITR & Auth Leaked Password Protection:** Confirm Supabase Pro / PITR retention window and enable `auth_leaked_password_protection` (currently **Accepted Risk — Deferred** on Free Plan Staging) prior to Production public launch (`DEC-09`). | **OPEN** | Before Phase 11 launch readiness |
| **OPEN-03** | **FFmpeg WASM H.264 Build Verification & Android Benchmarks:** Verify exact H.264 encoder availability in chosen `@ffmpeg/ffmpeg` build and benchmark low-RAM Android devices (`DEC-06`). | **OPEN** | Phase 6 |
| **OPEN-04** | **HostelHub Capacitor Config Inspection:** Review HostelHub's `capacitor.config.*` and Gradle SDK targets as reference when configuring `com.infinitylove.app`. | **OPEN** | Phase 12 |

---

## 4. Retained Staging QA Data (`infinity-staging` — `ddqmuztidkjnbfafmifh`)

At the Phase 3 checkpoint, the following non-production QA accounts and residual test rows are intentionally retained on **`infinity-staging` (`ddqmuztidkjnbfafmifh`)** for upcoming phase testing. These rows exist strictly on Staging and **must never be treated as production data**:

- **Staging Profiles (`5` total — all `account_status = 'active'`, `is_private = false`, `role = 'user'`):**
  - Existing Staging user (untouched): `Amit_prerna` (`63d15d3f-eb55-435e-ac4c-25d3c4673993`)
  - Retained QA Public A: `qa_public_a` (`637ccd85-80ef-4deb-9971-173295be7784`)
  - Retained QA Public B: `qa_public_b` (`cc250c3d-4377-4f7b-afd5-d4fee508a0b7`)
  - Retained QA Private C *(reset to `is_private = false`)*: `qa_private_c` (`cd2fea46-e66c-4d0d-90ce-898a2f06e360`)
  - Retained QA Suspended D *(restored to `account_status = 'active'`)*: `qa_suspended_d` (`40b02a29-4c12-4f99-a6d6-ecb32f0d9ae2`)
- **Intentional Remaining QA Relationship Rows:**
  - `public.follows`: **`1` row** — `id = a5ec1a70-8632-4492-96b6-bfe240b730b1` (`follower_id = cd2fea46-e66c-4d0d-90ce-898a2f06e360` / `qa_private_c` → `following_id = 637ccd85-80ef-4deb-9971-173295be7784` / `qa_public_a`)
  - `public.follow_requests`: **`1` row** — `id = 1b9dbfb9-e7c9-453d-b648-dd2c2124dfd0` (`requester_id = 637ccd85-80ef-4deb-9971-173295be7784` / `qa_public_a` → `target_id = cd2fea46-e66c-4d0d-90ce-898a2f06e360` / `qa_private_c`)
  - `public.blocks`: **`0` rows**

---

## 5. Phase 4 Stage 2B/2C Prepared Artifacts Status (Local Only — Not Applied / Not Deployed)

- **Prepared Local Migrations (`4` files, remediated in Stage 2C following independent audit, NOT applied to Staging or Production):**
  - `20261219065835_phase4_rate_limits_and_privacy_migrations.sql` *(adds `cleanup_pending`, `media_privacy_cleanup_items`, `uidx_media_privacy_migrations_active_user` covering `pending|processing|cleanup_pending|failed`, `private.cleanup_expired_rate_limits` with `48h` retention floor, and `rate_limit_shares_per_min: 60` pending approval)*
  - `20261219070229_phase4_posts_media_interactions_and_hashtags.sql` *(blocks privacy transitions while any migration is unresolved in `pending`, `processing`, `cleanup_pending`, or `failed`)*
  - `20261219070236_phase4_posts_storage_foundation.sql` *(strict bucket validation instead of `DO UPDATE`, preserves `avatars`, enforces `private.can_upload_post_media` privacy-bucket match on `INSERT`)*
  - `20261219070243_phase4_posts_feed_and_action_rpcs.sql` *(locks `public.profiles FOR UPDATE` first in `create_photo_post`, blocks unresolved `failed` migrations, escapes `_` in `NOT LIKE` thumbnail check)*
- **Prepared Local Edge Function (NOT deployed):** `supabase/functions/sync-account-media-privacy/index.ts` & `worker.ts` (metadata verification via `.info()`, SDK-faithful `.exists()` 404 vs error handling, stale `jobId`/direction & active `post_media` delete guards, invariant-checked `idle` reset, durable cleanup retry via `cleanup_pending`).
- **Prepared Verification Artifacts:** Independent Stage 2B audit preserved in `docs/PHASE4_STAGE2B_INDEPENDENT_AUDIT_REPORT.md`; Stage 2C remediation report in `docs/PHASE4_STAGE2C_REMEDIATION_REPORT.md`; mocked/static tests in `src/tests/phase4Stage2bSecurity.test.js` (run locally) and live Staging SQL verification script in `supabase/tests/phase4_stage2b_staging_verification.sql` (NOT yet executed on Staging).
- **Installed Pinned Dependency:** `browser-image-compression@2.0.2` (`MIT`) added to `package.json` & `package-lock.json` (compression UI deferred to Stage 3).
