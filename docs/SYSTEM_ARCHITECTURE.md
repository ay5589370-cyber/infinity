# System Architecture — Infinity

> **Status:** Synchronized Architecture Baseline (Documentation Only — No code implemented)
> **App Identity:** **Infinity** (`com.infinitylove.app`, Dark default theme)
> **Architecture Style:** Serverless Modular Monolith (React + Vite SPA in JavaScript, Tailwind CSS, React Router, TanStack Query) backed by Supabase (`infinity-love` Production + isolated Staging, PostgreSQL 17, Auth, Storage, Realtime, Edge Functions), hosted on Vercel, and wrapped for Android via Capacitor in Phase 12.
> **Explicit Constraint:** Zero separate Express/Node backend.

---

## 1. High-Level System Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Client Layer (Single React + Vite Codebase)"]
        Web["Mobile-First Web App (Vercel Preview & Production)"]
        Android["Android App (Capacitor · com.infinitylove.app · Phase 12)"]
    end

    subgraph AppCore["Frontend Application Layer (src/)"]
        Router["React Router + Vercel SPA Rewrites + /login?redirect= + Deep Links"]
        UI["Feature Modules (Auth, Feed, Reels, Creator, Stories, Chat, Explore, Admin UI)"]
        RQ["TanStack Query Cache + Optimistic UI"]
        RTM["Central RealtimeManager"]
        MediaCap["Platform-Independent Video Adapter + Capability Detector"]
        Platform["Platform Abstraction Layer (src/platform/)"]
    end

    subgraph Supabase["Supabase Platform (Staging -> Production: infinity-love · Postgres 17)"]
        Auth["Supabase Auth (JWT, Sessions, Password Reset)"]
        PostgREST["PostgREST Data API + RLS Enforcement"]
        PrivateSchema["Non-Exposed 'private' Schema (SECURITY DEFINER Helpers & rate_limits)"]
        PG["PostgreSQL 17 (Tables, Triggers, Constraints, RPCs)"]
        Realtime["Supabase Realtime (RLS Postgres Changes + Private Broadcast/Presence)"]
        PubStorage["Public CDN Buckets (avatars, public-posts, public-reels, public-thumbnails, audio-assets)"]
        PrivStorage["Private Signed-URL Buckets (private-posts, private-reels, private-thumbnails, stories, chat-attachments)"]
        Edge["Supabase Edge Functions (Deno · service_role isolated server-side)\nadmin-action | sync-account-media-privacy | delete-account | send-push | cleanup-*"]
    end

    External["Firebase Cloud Messaging (FCM v1 · Phase 12)"]

    Web --> Router
    Android --> Router
    Router --> UI
    UI --> RQ
    UI --> RTM
    UI --> MediaCap
    UI --> Platform

    Platform -->|HTTPS + Publishable Key + User JWT| Auth
    RQ -->|REST / RPC + User JWT| PostgREST
    PostgREST --> PG
    PG --> PrivateSchema
    RTM -->|WebSocket + JWT| Realtime
    Realtime --> PG
    UI -->|Direct CDN Read / Auth Write| PubStorage
    UI -->|Short-Lived Signed URLs| PrivStorage
    RQ -->|HTTPS + User JWT| Edge
    Edge -->|service_role Key| PG
    Edge -->|service_role Key| Auth
    Edge -->|Service Migration| PubStorage
    Edge -->|Service Migration| PrivStorage
    Edge -->|Push Dispatch| External
    External -->|Native Push| Android
```

---

## 2. Frontend Architecture (`src/` Proposed Structure)

Feature-sliced modular architecture in plain JavaScript with strict separation between UI, data hooks, Supabase services, and Web/Capacitor platform adapters:

```text
src/
├── main.jsx                    # Entry point, ErrorBoundary, QueryClientProvider
├── App.jsx                     # BrowserRouter, ThemeProvider (Dark default), AuthProvider, RealtimeProvider
├── config/
│   ├── env.js                  # Validates VITE_SUPABASE_URL & VITE_SUPABASE_PUBLISHABLE_KEY (legacy VITE_SUPABASE_ANON_KEY fallback)
│   ├── constants.js            # App constants, route paths, reserved usernames
│   └── supabase.js             # Singleton Supabase client (platform-aware session storage)
├── platform/                   # Capacitor <-> Web abstraction boundary
│   ├── platformDetect.js       # Capacitor.isNativePlatform() helpers
│   ├── cameraMedia.js          # Web MediaDevices/file picker vs @capacitor/camera (photos) & file picker (videos)
│   ├── mediaCapabilities.js    # Runtime codec/memory probing + optional FFmpeg WASM vs Tier 2 fallback adapter
│   ├── filesystem.js           # Blob/File normalization across Web & Capacitor URIs
│   ├── themeStorage.js         # localStorage (Web) / @capacitor/preferences (Android)
│   ├── pushNotifications.js    # FCM registration (no-op on web, native on Android)
│   ├── lifecycle.js            # 5-step Android back-button stack, App state, Network listener
│   └── statusBar.js            # Theme-synced Android status bar & single-owner safe-area init
├── core/
│   ├── auth/                   # AuthContext, ProtectedRoute, OnboardingGuard, AdminRoute (UI-only)
│   ├── theme/                  # ThemeContext (dark default, light, system)
│   ├── query/                  # TanStack Query client + centralized query key factory
│   └── utils/                  # Formatters, hashtag/mention parsers, debounce, Zod validators
├── components/
│   ├── ui/                     # Button, Avatar, Modal, BottomSheet, Skeleton, Toast, Tabs
│   ├── layout/                 # AppShell, BottomNav, DesktopRail, TopHeader, SafeAreaView
│   └── media/                  # LazyImage, VideoPlayer, AudioBadge, UnsupportedCodecNotice
├── features/
│   ├── auth/                   # Login (?redirect=), Signup, Forgot/Reset Password, Onboarding
│   ├── feed/                   # HomeFeed, PostCard, SuggestedAccounts, CommentsDrawer
│   ├── reels/                  # ReelsFeed, ReelSlide, ReelOverlay, ReelControls
│   ├── creator/                # 4-stage flow: Record/Pick -> Edit -> Preview -> Publish
│   ├── stories/                # StoriesTray, StoryViewer, StoryCreator, ViewersSheet
│   ├── profile/                # ProfilePage, EditProfile, PrivacyMigrationBanner, FollowLists, SavedTab
│   ├── settings/               # Theme, Privacy, Activity Status, Blocked Accounts, Deactivate/Delete Account
│   ├── social/                 # FollowButton, FollowRequests, BlockReportModal
│   ├── messaging/              # Inbox, ChatThread, MessageBubble, ShareToChatSheet (Reels & Posts)
│   ├── notifications/          # NotificationsList, NotificationBell, RealtimeToast
│   ├── explore/                # ExploreGrid, SearchBar (Users/Hashtags), TrendingReels
│   └── admin/                  # Lazy-loaded /admin/* UI (Overview, Users, Reports, Logs, Settings)
└── services/
    ├── realtimeManager.js      # Centralized WebSocket lifecycle, cleanup, and reconnection
    ├── mediaService.js         # Hybrid public/private bucket upload & signed URL orchestration
    └── ...                     # Domain Supabase query & RPC wrappers
```

### Key Frontend Architectural Rules
1. **No Direct `supabase` Calls in UI Components:** Components call React Query hooks (`useHomeFeed`, `useToggleReelLike`), which delegate to `services/*` or `features/*/api.js`.
2. **Platform Adapter Boundary:** Components never call `navigator.mediaDevices`, `@ffmpeg/ffmpeg`, or `@capacitor/*` directly—they call `src/platform/*`.
3. **Frontend Admin Guard Is UI-Only (Never a Security Boundary):** `AdminRoute` and conditional Admin navigation icons exist strictly for UX and bundle splitting. Every Admin read/write is independently enforced on the backend by PostgreSQL RLS (`private.is_admin()`), RPC verification, and Edge Function JWT + `public.user_roles` checks.

---

## 3. Supabase Backend Architecture & Authorization

| Layer | Responsibility | Security & Enforcement |
| :--- | :--- | :--- |
| **Supabase Auth** | Identity, JWT issuance, password reset, session refresh. | Only `VITE_SUPABASE_URL` & `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy anon fallback) in client; passwords isolated in `auth.users`. |
| **PostgreSQL 17 + RLS** | Source of truth, visibility, counters, rate limits. | RLS enabled on every `public` table; `TO authenticated` / `(select auth.uid())`; column-level `REVOKE`/`GRANT`; `WITH (security_invoker = true)` views. |
| **`private` Schema** | Internal `SECURITY DEFINER` helpers & `private.rate_limits`. | Excluded from PostgREST Data API schemas; inaccessible via `/rest/v1/rpc/*`. |
| **RPC Functions** | Atomic multi-table mutations, rate checks & keyset pagination. | Explicit `auth.uid()` checks, `SET search_path = ''`, fully qualified names, restricted `EXECUTE` grants. |
| **Hybrid Storage (`DEC-05`)** | Separated public CDN buckets & private signed-URL buckets. | Path-scoped `storage.objects` RLS; server-enforced MIME & size limits; Signed URLs for private media. |
| **Supabase Realtime** | Live messages, reactions, typing, presence, notifications. | DB RLS on Postgres Changes + `realtime.messages` RLS for private Broadcast/Presence. |
| **Edge Functions (Deno)** | Privileged workflows (`service_role` isolated server-side). | `admin-action`, `sync-account-media-privacy`, `delete-account`, `send-push`, `cleanup-expired-stories`, `cleanup-orphaned-media`. |

---

## 4. `SECURITY DEFINER` RPC Authorization & Hardening

Every `SECURITY DEFINER` function in `private` and `public` schemas must follow four mandatory rules:

1. **Non-Exposed `private` Schema for RLS Helpers:**
   - Internal helpers (`private.is_admin`, `private.is_active_user`, `private.is_blocked_between`, `private.can_view_user_content`, `private.is_conversation_member`, `private.check_rate_limit`) reside in `private`, which is excluded from Supabase Data API exposed schemas. `GRANT USAGE ON SCHEMA private TO authenticated` allows Postgres RLS evaluation without exposing HTTP `/rpc/*` endpoints.
2. **Empty `search_path` & Fully Qualified Identifiers:**
   - Every `SECURITY DEFINER` function specifies:
     ```sql
     SECURITY DEFINER
     SET search_path = ''
     ```
   - All objects inside the body are fully schema-qualified (`public.profiles`, `public.follows`, `auth.uid()`, `pg_catalog.now()`).
3. **Explicit Ownership & `EXECUTE` Grants:**
   - Owned by `postgres` (`ALTER FUNCTION ... OWNER TO postgres;`), `REVOKE ALL ON FUNCTION ... FROM PUBLIC;`, and `GRANT EXECUTE ... TO authenticated;` only where client-callable (with `private.*` admin mutations restricted to `service_role`).
4. **Caller & Invariant Verification Inside Function Body:**
   - Client-callable `SECURITY DEFINER` RPCs (`public.respond_follow_request`, `public.block_user`, `public.get_or_create_direct_conversation`, `public.mark_conversation_read`, `public.unsend_message`, `public.record_reel_view`, `public.record_content_share`, `public.soft_delete_content`, `public.upsert_push_token`) never trust a caller-supplied user ID—they derive `v_uid := (select auth.uid())`, assert `v_uid IS NOT NULL`, check `private.is_active_user(v_uid)`, and verify row ownership/membership/rate limits before mutating state.

---

## 5. Server-Side Reel View Deduplication & Abuse Prevention (`DEC-10`, `DEC-12`)

1. **No Client Counter Updates:** `reels.views_count` is locked via `REVOKE UPDATE` and triggers; clients cannot mutate it directly.
2. **Threshold Triggered RPC:** The Reels player calls `public.record_reel_view(p_reel_id uuid)` after `>= 2.0s` of continuous active playback.
3. **Server-Side Eligibility & Self-View Exclusion:**
   - `record_reel_view` verifies `v_uid := (select auth.uid())` is active (`private.is_active_user`), fetches the reel, **excludes creator self-views** (`IF v_reel.user_id = v_uid THEN RETURN false; END IF;`), and verifies `private.can_view_user_content(v_uid, v_reel.user_id)` on `'active'` reels.
4. **Daily Deduplication & Atomic Rate Limit:**
   - Enforces `private.check_rate_limit(v_uid, 'reel_view', 'minute', 120)` (configurable in `platform_settings`).
   - Inserts into `public.reel_views (reel_id, viewer_id, viewed_date)` with `ON CONFLICT (reel_id, viewer_id, viewed_date) DO NOTHING`.
   - Increments `public.reels.views_count = views_count + 1` **only when `FOUND`** (a new daily view row was inserted).

---

## 6. Hybrid Media Storage & Account Privacy Migration (`DEC-05`)

### 6.1 Separated Public vs. Private Buckets
- **Public CDN Buckets (`public = true`):** `avatars`, `public-posts`, `public-reels`, `public-thumbnails`, `audio-assets`. Reserved strictly for content intended to be public.
- **Private Signed-URL Buckets (`public = false`):** `private-posts`, `private-reels`, `private-thumbnails`, `stories`, `chat-attachments`. Gated by `storage.objects` RLS and served via short-lived Signed URLs (`15m` for `chat-attachments`, `60m` for `stories` and `private-*`).
- **Thumbnails Inherit Parent Privacy:** Public posts/reels store thumbnails in `public-thumbnails`; private-account posts/reels store thumbnails in `private-thumbnails`.
- **No Permanent Signed URLs in DB:** PostgreSQL stores `storage_bucket` and `object_path` (never hardcoded permanent URLs or signed tokens).
- **Explicit Public URL Caveat:** Changing `profiles.is_private = true` in PostgreSQL does **not** revoke previously shared public URLs or browser/CDN cached copies; those URLs only stop resolving once objects are moved out of public buckets and cache TTLs expire.

### 6.2 `sync-account-media-privacy` Edge Function Workflow
```mermaid
flowchart TB
    Toggle["User Toggles is_private in Settings\n(Updates profiles.is_private + privacy_sync_status = 'migrating_*')"]
    DBGate["Immediate Effect: DB RLS blocks non-followers\n& creates media_privacy_migrations job"]
    EF["Edge Function: sync-account-media-privacy\n(Verifies caller JWT = owner OR Admin; idempotent per job_id)"]
    Batch["Paginated Batch Loop\n1. Copy object -> target bucket (private-* or public-*)\n2. Update DB row (storage_bucket, object_path, thumbnail_bucket, thumbnail_path)\n3. Verify target object exists\n4. Delete source object"]
    Done["All items verified -> Mark migration 'completed'\n& profiles.privacy_sync_status = 'idle'"]
    Retry["Partial Failure -> Mark 'failed' with retry_count & last_error\nSource object retained; user/cron retries idempotently"]

    Toggle --> DBGate --> EF --> Batch
    Batch -->|All Verified| Done
    Batch -->|Error / Timeout| Retry --> Batch
```
- **Authorization:** Verifies caller JWT matches the account owner (or Admin via `service_role`).
- **Completion Rule:** A privacy transition is **never** marked complete until all `post_media` and `reels` (plus thumbnails) for that user have copied, updated in PostgreSQL, and verified in the destination bucket.
- **Rollback & Idempotency:** Copying to destination before updating DB and deleting source ensures partial failures never cause data loss; re-running skips already-migrated items (`storage_bucket = target_bucket`) and logs start/completion/failure in audit metadata.

---

## 7. Realtime Authorization, Cleanup & Reconnection

### 7.1 Authorization Model
| Feature | Mechanism | Authorization Boundary |
| :--- | :--- | :--- |
| **Chat Messages & Reactions** | Postgres Changes (`messages`, `message_reactions`) | Enforced by PostgreSQL `SELECT` RLS (`private.is_conversation_member()`). |
| **Unread Counts & Notifications** | Postgres Changes (`conversation_members`, `notifications`) | Filtered by `user_id`/`recipient_id` and gated by Postgres `SELECT` RLS. |
| **Typing Indicators** | Private Broadcast (`conversation:{id}`) | `{ config: { private: true } }` + `realtime.messages` RLS checking `private.is_conversation_member()`. |
| **Online / Last-Seen Presence** | Private Presence (`presence:global` / `conversation:{id}`) | Authorized via `realtime.messages` RLS; published only if `profiles.show_activity_status = true`, suppressed in UI for mutually blocked users. |

### 7.2 Centralized `RealtimeManager` Cleanup & Reconnection
- **Single Registry (`services/realtimeManager.js`):** Deduplicates active channels in a `Map`.
- **Strict Cleanup:** Calls `supabase.removeChannel()` on unmount, route exit, logout (`SIGNED_OUT`), and app backgrounding (`isActive === false` after 5s grace).
- **Reconnection & Gap Catch-Up:** On `CHANNEL_ERROR`/`TIMED_OUT`, network reconnect (`@capacitor/network` / `window.online`), or foreground resume, re-subscribes with capped exponential backoff (`1s → 2s → 4s → max 30s`) and invalidates TanStack Query caches (`notifications`, `conversations`, active `messages`) to fetch missed events from PostgreSQL.

---

## 8. Video Creator Adapter & Tier 2 Low-Memory Fallback (`DEC-06`, `DEC-07`)

- **Platform-Independent Adapter (`src/platform/mediaCapabilities.js` + export adapter):** Probing inspects `navigator.deviceMemory`, `hardwareConcurrency`, `WebAssembly`, `window.crossOriginIsolated`, and `MediaRecorder.isTypeSupported(...)`.
- **Optional FFmpeg WASM (Tier 1):** `@ffmpeg/ffmpeg` is lazy-loaded only on `/create/reel` when destructive edits are requested (never mandatory for app boot or basic video upload). Phase 6 benchmarks real Android devices and verifies H.264 encoder availability in the chosen build.
- **Tier 2 Fallback & Honest Codec Handling:** Low-RAM (`<= 2 GB`) or unsupported devices bypass WASM and use Canvas/MediaRecorder (WebM on Android) or valid MP4 gallery upload / direct passthrough. Never pretend `Blob → File` re-labeling transcodes codecs; inspect actual MIME/magic bytes. Safari/iOS viewers see a clear unsupported-codec notice when viewing WebM-only clips without an MP4 alternative.
- **Playback Stability:** Do not assume universal 60 FPS across all devices. Play strictly **1** active Reel at a time, preload at most `currentIndex + 1`, pause offscreen videos, and unload `src` at distance `>= 2` to protect Android hardware video decoders.

---

## 9. Routing: Vercel SPA, Shared Links & Android Back Button (`DEC-04`, `DEC-11`)

### 9.1 Vercel SPA Routing & Auth-Gated Shared Links
- `vercel.json` rewrites non-asset routes to `/index.html` while excluding `/assets/*`, `/favicon.ico`, and `/.well-known/*` (reserved for Phase 12 Android `assetlinks.json` App Links):
  ```json
  {
    "rewrites": [
      { "source": "/((?!assets/|\\.well-known/|favicon\\.ico).*)", "destination": "/index.html" }
    ]
  }
  ```
- **Auth-Gated Shared Links:** Unauthenticated visitors opening `/reels/:id`, `/post/:id`, or `/u/:username` are routed to `/login?redirect=<encoded_path>` with a friendly login/signup prompt and returned directly to the content after authenticating.

### 9.2 Android Hardware Back-Button Priority Stack (`src/platform/lifecycle.js`)
Intercepted via `@capacitor/app` (`backButton`) in strict priority order:
1. **Topmost Overlay / Modal / Sheet / Viewer** → close only that overlay.
2. **Video Creator Stage (`/create/reel`)** → step back (`Publish → Preview → Edit → Record/Pick`), prompting before discarding unsaved edits.
3. **Nested Detail Route** (`/post/:id`, `/u/:username`, `/messages/:id`, `/reels/:id` deep link, `/settings`, `/explore`, `/notifications`, `/admin/*`) → `navigate(-1)` preserving scroll state, or return to `/reels` / `/` on cold-start deep link.
4. **Secondary Bottom Tab** (`/reels`, `/messages`, `/profile`) → return to Home (`/`).
5. **Root Home (`/`)** → double-back within 2 seconds (*"Press back again to exit"*) before `App.exitApp()`.
