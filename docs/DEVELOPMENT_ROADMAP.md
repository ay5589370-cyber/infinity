# Development Roadmap — Infinity (12 Phases)

> **Status:** Synchronized Roadmap (Documentation Only — Do NOT write code, create migrations, install packages, create Staging project, or modify Supabase).
> **Product Identity:** **Infinity** (`com.infinitylove.app`, Dark default theme) · Production Supabase: **`infinity-love`** (`izywmfqcqzxrbuklorgb`, PostgreSQL 17.12).
> **Continuous Security Model:** Every phase includes mandatory RLS, Storage, authorization, and abuse-prevention gates before advancing; Phase 11 runs the comprehensive penetration, query-plan, and release-readiness audit.

---

## 1. Phase Dependency Diagram

```mermaid
flowchart LR
    P1["Phase 1\nFoundation & Branding"] --> P2["Phase 2\nAuth, Lifecycle & Roles"]
    P2 --> P3["Phase 3\nFollows, Privacy & Blocks"]
    P3 --> P4["Phase 4\nPosts & Hybrid Storage"]
    P4 --> P5["Phase 5\nReels, Views & Compat"]
    P5 --> P6["Phase 6\nVideo Editor & Fallbacks"]
    P4 --> P7["Phase 7\nStories, Explore & Audio"]
    P5 --> P7
    P3 --> P8["Phase 8\nMessaging & Shared Media"]
    P4 --> P8
    P5 --> P8
    P3 --> P9["Phase 9\nNotifications & Mentions"]
    P4 --> P9
    P5 --> P9
    P8 --> P9
    P6 --> P10["Phase 10\nAdmin & Audit Logs"]
    P7 --> P10
    P9 --> P10
    P10 --> P11["Phase 11\nSecurity, Staging->Prod & Recovery"]
    P11 --> P12["Phase 12\nCapacitor Android"]
```

---

## 2. Infrastructure, Staging Promotion & Rollback Workflow (`DEC-09`)

| Pillar | Standard |
| :--- | :--- |
| **Git & Branching** | `main` (Production, protected) ← `dev` (Staging/Preview) ← `phase-<n>/<feature>` PR branches. |
| **CI Quality Gates** | Automated ESLint, Prettier, Vitest unit/integration tests, and `vite build` on every PR. |
| **Environment Isolation** | Local (`.env.local`) → **Staging Supabase + Vercel Preview** → **Production `infinity-love` + Vercel Production**. Separate secrets, Auth URLs, and Storage buckets; never copy production PII casually to staging. |
| **Migration Promotion** | Sequential timestamped SQL files under `supabase/migrations/` tested first in **Staging**, verified with `get_advisors` and negative RLS tests, then promoted to Production `infinity-love` during release windows. |
| **Backups & Recovery** | Pre-migration database snapshots + automated backups/PITR configured on `infinity-love` prior to launch (subject to Supabase plan availability). |
| **Production Rollback** | Frontend: Vercel instant rollback to prior immutable deployment. Database: forward-fix corrective migrations (plus tested reversible SQL scripts in staging before prod promotion). |

---

## 3. Detailed 12-Phase Plan

### Phase 1: Foundation, Branding, Env Validation & Routing `[MVP]`
- **Scope:** Initialize fresh React + Vite (JavaScript) repo, Tailwind CSS, React Router, TanStack Query, Lucide icons, ESLint, Vitest. Configure **Infinity** branding (`index.html`, Dark-default flicker-free `ThemeService`), `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` (with legacy `VITE_SUPABASE_ANON_KEY` fallback), `AppShell` (5 mobile tabs + `Create` action sheet + desktop rail `>= 768px` with Explore & Notifications), `/reels/:id` hidden bottom nav restoring on exit (`DEC-11`), `/login?redirect=` route handling (`DEC-04`), safe-area CSS, `src/platform/` stubs, and `vercel.json` SPA rewrites.
- **Dependencies:** Owner sign-off on Phase 1 start.
- **Security Checks:** `.env*` gitignored; zero `service_role` keys in `VITE_*` or build artifacts; `vercel.json` excludes `/.well-known/*`.
- **Functional Tests:** Unit tests for env validation, Dark-default `ThemeService`, `/reels/:id` bottom-nav toggle, desktop rail Explore/Notifications links, and responsive layouts (`375px` & `1280px`).
- **Completion Criteria:** `lint`, `test`, and `build` pass; Vercel Preview serves all SPA routes without 404s.
- **Deliverables:** Repo scaffold, CI workflow, `.env.example`, `AppShell`, `ThemeService`, routing skeleton, dev/deploy runbook.

### Phase 2: Auth, Profiles, Account Lifecycle & Role Protection `[MVP]`
- **Scope:** Provision isolated Staging Supabase project (`DEC-09`) before applying migrations. Create `private` schema, `profiles` (`auth_sync_status`, `privacy_sync_status`), `user_roles`, `platform_settings` (`DEC-10` defaults), `auth.users` signup trigger (`'user'` only), column locks, `avatars` bucket upsert policies. Execute one-time out-of-band Admin bootstrap in Staging. Build Auth screens (`/login?redirect=`, `/signup`, `/forgot-password`, `/reset-password`), Onboarding, `/suspended`, and Settings > **Deactivate Account** & **Delete Account** (re-auth + Admin demotion restriction UI).
- **Dependencies:** Phase 1 + Staging Supabase project setup.
- **Security Checks:** Direct REST tests verifying signup cannot set `admin`, clients cannot `PATCH` `user_roles` or protected `profiles` columns, `authenticated` `SELECT` enforces the 17-column allowlist (blocking `auth_sync_status`, `privacy_sync_status`, `last_seen_at`), `profiles_select_policy` restricts cross-user reads to active callers, `profiles_avatar_path_owner_chk` enforces folder ownership, `private.*` helpers remain unreachable via `/rest/v1/rpc/*`, and `avatars` rejects `image/svg+xml` / foreign paths.
- **Functional Tests:** Session persistence, password reset, logout cache/channel wipe, `/login?redirect=` return flow, username uniqueness, `/suspended` redirect, Deactivate Account & Admin demotion guard UX.
- **Completion Criteria:** All auth flows and negative REST checks pass; `get_advisors` shows zero critical/high errors on Phase 2 tables (`auth_leaked_password_protection` documented as Accepted Risk — Deferred on Free Plan Staging until Production launch gate).
- **Deliverables:** Phase 2 migrations, Auth/Onboarding/Account Lifecycle UI, Admin bootstrap runbook.

### Phase 3: Follow System, Private Account Controls & Blocking `[MVP — Completed on Staging]`
- **Scope:** Migrations (`20261216100612_phase3_social_graph_tables.sql`, `20261216102727_phase3_social_security_triggers_and_rpcs.sql`, `20261219053029_fix_phase3_greatest_least_expressions.sql`) for `follows`, `follow_requests`, `blocks`, `private.is_blocked_between`, `private.can_view_user_content`, `respond_follow_request`, `block_user`, `get_my_blocked_users`, `search_profiles`, updated `profiles_select_policy`, and atomic counter/cleanup triggers. Frontend implementation covers `socialService`, reusable social hooks, Profile follow/request/block/mutual controls, `/u/:username/followers`, `/u/:username/following`, `/follow-requests`, `/settings/blocked-users`, and `/explore` active user profile search. *(Moderation `reports` and `private.rate_limits` belong to Phase 10 / abuse-rate-limit phases; `media_privacy_migrations` and `sync-account-media-privacy` belong to Phase 4.)*
- **Dependencies:** Phase 2.
- **Security Checks:** Direct `UPDATE` on `follow_requests` and `follows` denied (`SELECT, INSERT, DELETE` grants only); `respond_follow_request` validates `target_id = auth.uid()` and `'accept' | 'reject'`; `private.is_blocked_between` and `private.can_view_user_content` bind `(select auth.uid())`; mutual `blocks` hides both users and removes mutual follows/requests atomically; suspended-user RLS/RPC isolation verified live on Staging; `get_advisors` (`security`) shows `0` errors on Staging (`5` expected `0029` `WARN` notices + deferred `auth_leaked_password_protection`).
- **Functional Tests:** Mocked service & UI integration tests (`81/81` passing: follow/unfollow, private request/cancel/accept/reject, follower removal, block/unblock dialogs, cursor/offset pagination, debounced search, navigation race & load-more error isolation) plus Staging QA verification and `9/9` migration parity.
- **Completion Criteria:** Zero errors in Staging advisors; 81/81 frontend tests, ESLint, and Vite production build pass cleanly.
- **Deliverables:** Phase 3 migrations 7, 8 & 9, `socialService`, social hooks/UI components, and synchronized documentation.

### Phase 4: Photo Posts & Hybrid Media Storage Foundation `[MVP — Stage 2B Local Migrations & Edge Function Remediated, Not Yet Applied]`
- **Scope:** Local migrations (`20261219065835`–`20261219070243`, **not yet applied to Staging**) for `private.rate_limits` (`check_rate_limit`, `cleanup_expired_rate_limits` with `>= 48h` retention floor), `media_privacy_migrations` + durable `media_privacy_cleanup_items` (`cleanup_pending` recovery state), `posts` (photo-only `image`/`carousel`), `post_media`, `post_likes`, `comments` (`post` target + 1-level reply & `30/min` trigger), `saved_posts`, `hashtags`, `post_hashtags`, `create_photo_post` (with `profiles FOR UPDATE` lock ordering), `get_home_feed`, `get_profile_posts`, `get_saved_posts`, `get_post_detail`, `get_post_comments`, `get_suggested_accounts`, `soft_delete_content`, `record_content_share`, `private.can_upload_post_media`, and validated `public-posts` / `private-posts` / `public-thumbnails` / `private-thumbnails` buckets (`DEC-05`). Hardened Edge Function source `supabase/functions/sync-account-media-privacy` (`index.ts` + `worker.ts`) and Staging SQL verification script `supabase/tests/phase4_stage2b_staging_verification.sql` prepared locally (**not yet deployed/executed**); `browser-image-compression@2.0.2` pinned in `package.json`. Frontend creator, feed, comments, and Profile `Posts`/`Saved` UI arrive in Stage 3 after migration review approval and Staging verification.
- **Dependencies:** Phase 3.
- **Security Checks:** Non-followers/blocked users cannot query private `posts`, `post_media`, or mint `private-posts`/`private-thumbnails` Signed URLs; private accounts cannot insert into `public-*` Storage buckets and public accounts cannot insert into `private-*` buckets; `create_photo_post` + privacy toggle `FOR UPDATE` serialization verified; `sync-account-media-privacy` rejects non-owner callers, verifies destination metadata (`info()`), persists cleanup tracking before DB mutation, and halts in `cleanup_pending` on source delete failures; 1-level comment depth & `30/min` comment rate limit verified.
- **Functional Tests:** 5-photo carousel `sort_order`, upload failure cleanup, Public↔Private migration verification & simulated partial-failure retry recovery, optimistic feed actions.
- **Completion Criteria:** Hybrid public/private storage & privacy migration pass verification with zero missing files or unauthorized access.
- **Deliverables:** Phase 4 migrations, `sync-account-media-privacy` Edge Function, Post Creator, Home Feed.

### Phase 5: Reels Upload, Playback, View Tracking & Compatibility `[MVP]`
- **Scope:** Migrations for `reels`, `reel_likes`, `reel_views`, `saved_reels`, `reel_hashtags`, `record_reel_view` (excluding creator self-views + daily dedup + `120/min` rate limit `DEC-12`), `get_reels_feed`, `public-reels` & `private-reels` buckets. Build gallery MP4/WebM upload (MIME + magic-byte inspection, `60s`/`50MB` caps, `20 Reels/day` & `500MB/day` quotas), vertical Reels player (1 active `<video>`, `currentIndex + 1` preload, `>= 2` unloading, low-memory fallback, `/reels/:id` hidden mobile nav, Safari/iOS unsupported-codec notice `DEC-07`).
- **Dependencies:** Phase 4.
- **Security Checks:** Private Reels & `private-reels`/`private-thumbnails` Signed URLs blocked for non-followers/blocked users; `record_reel_view` ignores self-views, deduplicates daily, and enforces `120/min` rate limit with `retry_after_seconds`; magic-byte mismatch rejected.
- **Functional Tests:** Representative device playback across `>= 15` Reels (measuring frame stability & decoder memory without universal 60 FPS claims), WebM Safari notice test, quota rejection test.
- **Completion Criteria:** Measurable playback & memory targets met on test devices; self-view exclusion & private media checks pass.
- **Deliverables:** Phase 5 migrations & RPCs, Reels Player, Gallery Uploader, playback/compatibility report.

### Phase 6: Video Editor Adapter, Optional FFmpeg WASM & Fallbacks `[MVP]`
- **Scope:** Build platform-independent video adapter + `detectMediaCapabilities()` and 5 testable sub-stages under `/create/reel`: **6a** Live camera (`getUserMedia`/`MediaRecorder` actual codec detection) & gallery pick; **6b** Trim, aspect-preserving crop/pad, rotation & Canvas thumbnail; **6c** Text overlays, filters, speed; **6d** Curated `audio_tracks` & Web Audio dual-gain mixer; **6e** Optional lazy `@ffmpeg/ffmpeg` WASM (verify H.264 encoder availability; benchmark real Android phones) + Tier 2 low-memory fallback (Canvas/MediaRecorder WebM or valid MP4 passthrough) + Preview + Tus resumable Publish saga.
- **Dependencies:** Phase 5.
- **Security Checks:** Server bucket MIME/size limits, quota enforcement, cancel/orphan cleanup verification.
- **Functional Tests:** Benchmark real Android devices; verify Tier 1 & Tier 2 exports play cleanly in Phase 5 Reels player across Chrome, Android WebView, and Safari/iOS (confirming unsupported-codec notice for WebM on Safari).
- **Completion Criteria:** Low-memory Android fallback never blocks uploads; all 5 sub-stages pass compatibility & cancel/resume tests.
- **Deliverables:** 4-stage Video Creator, `mediaCapabilities.js`, optional FFmpeg adapter, Android benchmark report.

### Phase 7: Stories, Explore, Privacy-Aware Discovery & Audio Catalogue `[MVP]`
- **Scope:** Migrations for `stories`, `story_views`, `story_reactions`, `audio_tracks` (licensing & attribution metadata), `get_story_tray`, `stories` & `audio-assets` buckets, `cleanup-expired-stories` & `cleanup-orphaned-media` Edge Functions (`pg_cron`). Seed initial royalty-free `audio_tracks`. Build Stories tray, Story Viewer (hold-to-pause, swipe-dismiss, viewer list, reactions), Story Creator, and Explore (`/explore`: 300ms debounced trigram search, trending Reels, popular posts) with audio attribution UI.
- **Dependencies:** Phases 4 & 5.
- **Security Checks:** Expired stories fail RLS immediately; private/blocked stories & `audio-assets` admin-only writes verified; cleanup jobs never delete `is_archived = true` or DB-referenced objects.
- **Functional Tests:** 24h expiry boundary, archive retention, cleanup retry on simulated error, disabled `audio_tracks` fallback (`"Audio Unavailable"`), Explore search excluding private/blocked content.
- **Completion Criteria:** Zero expired/private story leaks; cleanup & audio moderation tests pass.
- **Deliverables:** Phase 7 migrations, cleanup Edge Functions, seeded `audio_tracks`, Stories & Explore UI.

### Phase 8: Messaging, Private Attachments & Shared-Post Messages `[MVP]`
- **Scope:** Migrations for `conversations`, `conversation_members`, `messages` (`client_msg_id`, `shared_post_id`, `shared_reel_id`, attachment metadata), `message_reactions`, `get_or_create_direct_conversation`, `mark_conversation_read`, `unsend_message`, `chat-attachments` dual-segment RLS, `realtime.messages` RLS. Build Inbox, Realtime Chat Thread (`RealtimeManager` reconnect catch-up, `client_msg_id` dedup, retry/unsend, read receipts, typing/presence, `visualViewport` keyboard, Share-to-DM for Reels & Posts).
- **Dependencies:** Phases 3, 4 & 5.
- **Security Checks:** Non-members blocked from messages, `realtime.messages` typing/presence, and `chat-attachments` Signed URLs; dual-segment `{conversation_id}/{user_id}` ownership verified; `unread_count` locked; shared private post/reel visibility checked.
- **Functional Tests:** Simultaneous 1:1 thread creation race, offline send/retry deduplication, reconnect delta sync, measurable staging latency check on Wi-Fi/4G.
- **Completion Criteria:** All chat RLS, dual-segment attachment, and reconnection tests pass.
- **Deliverables:** Phase 8 migrations & RPCs, `RealtimeManager`, Messaging + Share-to-DM UI.

### Phase 9: Notifications, `@mentions` & Push Notifications `[MVP]`
- **Scope:** Migrations for `notifications` (`dedupe_key`), `user_push_tokens`, triggers for `@mention` extraction (on `posts`, `reels`, `comments` respecting blocks & visibility) and all social/message events, `upsert_push_token` RPC. Build Notifications screen, Realtime badge/toast, and `send-push` Edge Function (FCM v1 with retry + invalid-token deactivation, decoupled from DB notification persistence).
- **Dependencies:** Phases 3, 4, 5 & 8.
- **Security Checks:** Notifications & `user_push_tokens` strictly owner-scoped; private/blocked `@mentions` do not leak restricted previews; logout deactivates device token.
- **Functional Tests:** `@mention` extraction tests, `dedupe_key` rapid-like deduplication, `send-push` mock tests for transient retry and `UNREGISTERED` token cleanup.
- **Completion Criteria:** Accurate idempotent notifications & `@mentions`; `send-push` failure never blocks DB transactions.
- **Deliverables:** Phase 9 migrations, Notifications UI, `send-push` Edge Function.

### Phase 10: Admin Moderation, Audit Logs & Account Management `[MVP]`
- **Scope:** Migrations for `moderation_logs` (`admin_id ON DELETE SET NULL` + immutable `actor_snapshot`), `private.admin_moderate_action`, `private.admin_demote_admin`, `get_admin_dashboard_metrics`. Build `admin-action` Edge Function (Suspension + Auth Ban Saga with `auth_sync_status` retry) and `delete-account` Edge Function (re-auth + active Admin demotion block + Storage cleanup + `auth.users` deletion). Build lazy-loaded `/admin/*` console (Overview, Users + Demote Admin, Reports, Audit Logs, Settings).
- **Dependencies:** Phases 2–9.
- **Security Checks:** Non-admin callers get `403` on all Admin RPCs/Edge Functions; `moderation_logs` rejects all `UPDATE`/`DELETE`; `delete-account` blocks active Admins until demoted; demotion + suspension + settings edits all write `moderation_logs` with `actor_snapshot`.
- **Functional Tests:** Suspension Saga partial-failure retry, content remove/restore, Admin demotion → permanent account deletion preserving readable `moderation_logs` via `actor_snapshot`.
- **Completion Criteria:** Zero privilege bypasses; full Admin & account-deletion auditability verified.
- **Deliverables:** Phase 10 migrations, `admin-action` & `delete-account` Edge Functions, `/admin/*` UI.

### Phase 11: Security, Performance, Migrations, Abuse Testing & Recovery `[MVP]`
- **Scope:** Complete penetration & RLS/Storage audit across all tables, `private` schema, `realtime.messages`, Edge Functions, and all 10 buckets (`get_advisors`). Burst-test `private.rate_limits` + `retry_after_seconds`. Verify query plans via `EXPLAIN ANALYZE` (`lower(username)` trigram, keyset cursors). Run Playwright E2E + WCAG AA accessibility audit. Execute **Staging → Production (`infinity-love`) migration promotion**, configure Production backup/PITR plan, and test Vercel + SQL rollback procedures.
- **Dependencies:** Phase 10.
- **Security Checks:** Zero critical/high `get_advisors` or pen-test findings; zero PII leaked between Staging and Production; Production Launch Security Checklist verified (including enabling `auth_leaked_password_protection` HaveIBeenPwned protection once on a supporting Supabase plan).
- **Functional Tests:** Full E2E suite, concurrent rate-limit burst suite, accessibility pass, backup restore & rollback drills.
- **Completion Criteria:** Staging promoted cleanly to `infinity-love`; rollback & backup/recovery drills verified and signed off.
- **Deliverables:** Security audit report, `EXPLAIN ANALYZE` log, E2E/a11y report, Production promotion & recovery runbook.

### Phase 12: Capacitor Android Integration & Native Regression Tests `[MVP Mobile Target]`
- **Scope:** Initialize Capacitor (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`) for **Infinity** (`com.infinitylove.app`), referencing HostelHub patterns only (no code copied). Wire native adapters: `@capacitor/camera` (photos), `getUserMedia`/camcorder fallback (video), `@capawesome/capacitor-file-picker` (video gallery), `@capacitor/push-notifications` (FCM + `google-services.json`), 5-step hardware back button (`@capacitor/app`), `Keyboard`, single-owner safe areas, `@capacitor/status-bar` (Dark default), `@capacitor/splash-screen`, `@capacitor/network`, `@capacitor/preferences`, and App Links (`/.well-known/assetlinks.json`).
- **Dependencies:** Phase 11.
- **Security Checks:** Verify WebView origin/allowlist, Android `network_security_config`, deep-link sanitization, secure token persistence, FCM cleanup on logout, and native RLS/Storage regression tests.
- **Functional Tests:** Physical-device QA across low-RAM (`<= 2–3 GB`) and modern Android phones covering camera/gallery, Reels memory/playback, Video Editor fallback, chat keyboard, back stack, offline recovery, background→foreground resume, and killed-state FCM pushes.
- **Completion Criteria:** Signed AAB/APK passes all physical-device regression and security checks.
- **Deliverables:** `capacitor.config.*`, `android/` project, native adapters, physical-device QA sign-off.

---

## 4. MVP vs. Future Enhancements
- **MVP (Phases 1–12):** Complete social platform (**Infinity** Web + `com.infinitylove.app` Android), hybrid 10-bucket media storage, optional FFmpeg WASM + Tier 2 video fallback, 24h Stories, 1:1 Realtime chat, `@mentions` + FCM push, Admin console + immutable audit history, Staging→Production pipeline.
- **Future Enhancements (Post-Phase 12):** Story Highlights UI (`story_highlights`), Group Chats & Video Calling, Live Streaming, Creator Verification workflow, Cloudflare Stream / Mux adaptive HLS, Upstash Redis edge rate limiting, ML Reels ranking, and automated NSFW/CSAM webhook moderation.
