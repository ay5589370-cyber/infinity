# Project Overview — Infinity

> **Status:** Planning Synchronized (Documentation Only — No implementation started)
> **App Identity:** **Infinity** · Android Package ID: **`com.infinitylove.app`** · Default Theme: **Dark**
> **Target Platforms:** Mobile-First Responsive Web App (React + Vite in JavaScript) → Android App (Capacitor in Phase 12)
> **Backend Platform:** Supabase (`infinity-love` Production / separate Staging) + Vercel Hosting (No Express backend)

---

## 1. Project Vision & Goals

**Infinity** is an Instagram-inspired social media platform with **short-form vertical video (Reels)** as its primary engagement engine, alongside photo/carousel posts, 24-hour stories, private real-time 1:1 messaging, notifications, and content discovery.

### Strategic Goals
1. **Mobile-First Experience:** Prioritize smartphone ergonomics, Dark-default polished surfaces (with full Light theme support), touch gestures, single-owner safe-area handling, and smooth media playback while scaling cleanly to tablet and desktop viewports.
2. **Seamless Web-to-Android Path:** Isolate camera, gallery picking, file handling, routing, keyboard, back navigation, theme persistence, and push notifications behind `src/platform/` adapters for Capacitor Android integration (`com.infinitylove.app`) in Phase 12, referencing HostelHub strictly for Capacitor/Android patterns without copying any HostelHub application code.
3. **Lean Serverless Architecture:** Leverage Supabase (PostgreSQL 17 + RLS, Auth, Storage, Realtime, Edge Functions) without introducing a separate Express backend.
4. **Defense-in-Depth Security & Privacy:** Enforce hybrid public/private media storage, mutual blocking, rate limits, private accounts, and Admin moderation strictly in PostgreSQL RLS, column-level privileges, RPCs, and Edge Functions—never in frontend UI guards.
5. **Future-Ready Foundation:** Keep schemas and service boundaries extensible for Story Highlights, live streaming, group chats, video calling, creator verification, advanced effects, AI discovery, and creator analytics.

---

## 2. Core Modules & Feature Scope

| Module | MVP Capabilities |
| :--- | :--- |
| **A. Authentication & Onboarding** | Email/password signup & login, logout, forgot/reset password, `/login?redirect=...` prompt on shared links, mandatory profile onboarding, debounced username uniqueness, `user` default / protected `admin` roles, Deactivate & Delete Account flows. |
| **B. Home Feed** | Cursor-paginated feed from followed accounts, 24h Stories tray, suggested accounts, like, comment, share (DM + external), save/bookmark, infinite scrolling. |
| **C. Reels (Short-Form Video)** | Full-screen `100dvh` vertical snap player (1 active decoder, `currentIndex + 1` preload, distant unloading), mute toggle, double-tap like, 1-level comments drawer, share (`/reels/:id`), save, follow creator, server-deduplicated view count (self-views excluded), captions/hashtags, curated `audio_tracks` attribution, Safari WebM unsupported-codec notice. |
| **D. Video Creator & Editor** | 4-stage flow (**Record/Pick → Edit → Preview → Publish**) behind a platform-independent adapter: optional lazy `@ffmpeg/ffmpeg` WASM (H.264 checked in Phase 6) + Tier 2 low-memory Android fallback (trim, crop, rotate, text overlays, filters, speed, curated background music + dual volume, thumbnail picker, Tus resumable upload). |
| **E. Social Networking** | Follow/unfollow, followers/following lists, user search, suggested users, public/private accounts (with async `sync-account-media-privacy` migration), atomic follow requests (`respond_follow_request`), remove follower, mutual block/unblock, abuse reporting. |
| **F. Posts & Stories** | Single/carousel photo & video posts (`post_media`, max 5 photos/carousel), captions, `#hashtags`, `@mentions`; 24h Stories (strictly private bucket, immediate RLS expiry, viewer list, reactions, owner archive). |
| **G. Private Messaging** | 1:1 conversations (`get_or_create_direct_conversation`), Realtime text, private `chat-attachments` images, shared Reel & Post cards (`shared_reel_id`, `shared_post_id`), reactions, read receipts, online/last-seen presence, unread counts, unsend, private Realtime typing/presence auth. |
| **H. Notifications** | In-app notification center + Realtime unread badge/toast for follows, follow requests, likes, comments, `@mentions`, and messages; FCM push notification dispatch (`send-push`) activated for Android in Phase 12. |
| **I. Explore & Discovery** | Debounced search across users (`/u/:username`) and `#hashtags`, trending Reels, popular posts grid, suggested creators (respecting private accounts and mutual blocks). |
| **J. Admin & Moderation** | Integrated lazy-loaded `/admin/*` console (Admins retain normal user capabilities): user management, suspension/ban Saga, Admin demotion before deletion, reported users/posts/reels/comments/stories, soft-delete/restore, KPIs, immutable `moderation_logs` (`actor_snapshot` + `ON DELETE SET NULL`), and `platform_settings` quotas. |

---

## 3. User Roles & Permissions Summary

- **Unauthenticated Visitor:** Access to `/login`, `/signup`, `/forgot-password`, `/reset-password`; shared links (`/reels/:id`, `/post/:id`, `/u/:username`) prompt `/login?redirect=...` (auth-gated MVP).
- **Standard User (`role = 'user'`):** Full access to consumer modules within privacy, block, and server-enforced rate-limit rules.
- **Suspended / Deactivated User (`account_status <> 'active'`):** Blocked at DB/Storage/Realtime layers; routed to `/suspended`.
- **Administrator (`role = 'admin'` in `user_roles`):** Normal user capabilities plus backend-verified `/admin/*` moderation, analytics, `platform_settings`, and audit logs. Active Admins must be demoted via an audited Admin action before permanent account deletion.

---

## 4. Confirmed & Recommended Stack (`DEC-02`, `DEC-06`, `DEC-10`)

Core stack: **React + Vite (JavaScript), Tailwind CSS, React Router, Supabase (PostgreSQL 17, Auth, Storage, Realtime, Edge Functions, RLS), Vercel, Capacitor (Phase 12)**. No separate Express backend.

| Library / Service | Role & Scope | Benefits | Trade-offs / Status | Cost |
| :--- | :--- | :--- | :--- | :--- |
| **Tailwind CSS** | **MVP** — Mobile-first styling & Dark/Light CSS tokens. | Fast UI iteration, tiny CSS bundle. | Requires clean component extraction. | Free (MIT) |
| **React Router** | **MVP** — SPA routing, `/reels/:id`, `/u/:username`, `/login?redirect=`, `/admin/*`. | Mature history API + Capacitor back integration. | Requires `vercel.json` SPA rewrites. | Free (MIT) |
| **TanStack Query** | **MVP** — Keyset infinite scroll, optimistic UI, cache invalidation. | Prevents race conditions; pairs with `RealtimeManager`. | Cache key discipline needed with Realtime. | Free (MIT) |
| **Lucide React** | **MVP** — Consistent UI iconography. | Tree-shakable, crisp mobile stroke weight. | Pair with native emoji for reactions. | Free (ISC) |
| **browser-image-compression** | **MVP** — Client-side WebP/JPEG image resizing before upload. | Cuts mobile bandwidth and Storage egress. | Cap max dimensions on low-RAM Android. | Free (MIT) |
| **tus-js-client** | **MVP** — Resumable uploads for video > 6 MB. | Survives unstable 4G drops on mobile. | Needs local draft fingerprint for resume. | Free (MIT) |
| **@ffmpeg/ffmpeg** *(Optional)* | **MVP (Optional Adapter, Phase 6)** — Lazy-loaded client video export. | No backend transcoding server needed for MVP. | Optional (`DEC-06`); H.264 encoder verified in Phase 6; Tier 2 fallback for low-RAM devices. | Free (MIT/LGPL) |
| **Firebase Cloud Messaging (FCM)** | **MVP Mobile (Phase 12)** — Native Android push via `@capacitor/push-notifications`. | Reliable background/killed-state Android push. | Requires Firebase project & `google-services.json` in Phase 12. | Free (Spark) |
| **Upstash Redis** *(Deferred)* | **Future (Post-MVP)** — Edge distributed rate limiting. | Sub-ms edge burst throttling at high scale. | **Deferred:** MVP uses atomic Postgres `private.rate_limits` (`DEC-10`). | Free tier / usage later |
