# UI/UX Plan — Infinity (Mobile-First & Capacitor-Ready)

> **Status:** Synchronized Specification (Documentation Only — Do NOT implement components, routes, or themes yet).
> **Product Identity (`DEC-08`):** **Infinity** · Android Package ID: **`com.infinitylove.app`** · Default Theme: **Dark** (with full Light & System mode support).
> **Priority:** Smartphone ergonomics (`360px–430px`) first, scaling cleanly to tablet and desktop.

---

## 1. Navigation & Routing Architecture (`DEC-11`)

### 1.1 Five-Tab Mobile Bottom Navigation (`< 768px`)
Fixed bottom bar (`height: calc(56px + env(safe-area-inset-bottom))`) with **exactly 5 tabs**:

| Position | Tab | Route | Badge / Behavior |
| :---: | :--- | :--- | :--- |
| **1** | **Home** | `/` | Top header holds **Infinity** Logo, **Explore/Search** (`/explore`), **Notifications** (`/notifications` unread dot), and **Admin Shield** (`/admin`, rendered **only** when `role === 'admin'`). |
| **2** | **Reels** | `/reels` | Immersive `100dvh` vertical video feed (`media-dark` surface). |
| **3** | **Create (+)** | `/create` *(sheet)* | Opens a modal BottomSheet for **Reel**, **Photo**, and **Story** → routes into full-screen flow (hides bottom nav). |
| **4** | **Messages** | `/messages` | Unread badge; tapping a thread opens `/messages/:conversationId` (hides mobile bottom nav for full keyboard space). |
| **5** | **Profile** | `/profile` | Own profile (`Posts`, `Reels`, `Saved`), Follow Requests dot, Edit Profile, and Settings (`/settings`). |

### 1.2 Desktop & Tablet Navigation (`>= 768px`) (`DEC-11`)
- At widths `>= 768px`, the bottom bar transitions into a **left navigation rail** (`72px` icon rail on tablet `768–1023px`; `220–240px` labeled rail on desktop `>= 1024px`) that **explicitly includes `Explore` (`/explore`) and `Notifications` (`/notifications`)** alongside `Home`, `Reels`, `Create`, `Messages`, and `Profile` (plus `Admin` for Admins).
- Wide desktop (`>= 1280px`) adds a right-side `Suggested Accounts` panel on Home.

### 1.3 Complete Route & Navigation Matrix
| Route | Screen | Auth & Guard | Layout Shell | Mobile Bottom Nav | Desktop Rail |
| :--- | :--- | :--- | :--- | :---: | :---: |
| `/login` | Login (`?redirect=` supported) | Guest-only | AuthMinimal | Hidden | Hidden |
| `/signup` | Signup | Guest-only | AuthMinimal | Hidden | Hidden |
| `/forgot-password` / `/reset-password` | Password Recovery | Guest / Recovery | AuthMinimal | Hidden | Hidden |
| `/onboarding` | Profile Onboarding | Auth, `!hasProfile` | AuthMinimal | Hidden | Hidden |
| `/` | Home Feed + Stories | Auth + Profile | MainShell | **Visible** | **Visible** |
| `/explore` | Explore & Search *(Phase 3 active user search; Phase 7 trending grid)* | Auth + Profile | MainShell | **Visible** | **Visible** |
| `/notifications` | Notifications Center | Auth + Profile | MainShell | **Visible** | **Visible** |
| `/reels` | Reels Feed | Auth + Profile | MediaShell (Dark) | **Visible** | **Visible** |
| `/reels/:id` | Deep-Linked Reel (`DEC-11`) | Auth + Profile | MediaShell (Dark) | **Hidden** *(restored on exit)* | **Visible** |
| `/post/:id` | Post Detail | Auth + Profile | MainShell (Back) | **Visible** | **Visible** |
| `/u/:username` | User Profile | Auth + Profile | MainShell (Back) | **Visible** | **Visible** |
| `/u/:username/followers` | Followers List *(own remove + privacy gate)* | Auth + Profile | MainShell (Back) | **Visible** | **Visible** |
| `/u/:username/following` | Following List *(privacy gate)* | Auth + Profile | MainShell (Back) | **Visible** | **Visible** |
| `/follow-requests` | Follow Requests *(Incoming & Sent)* | Auth + Profile | MainShell (Back) | **Visible** | **Visible** |
| `/profile` | Own Profile | Auth + Profile | MainShell | **Visible** | **Visible** |
| `/profile/edit` | Edit Profile | Auth + Profile | DetailShell (Back) | **Hidden** | **Visible** |
| `/settings` | Settings, Privacy & Account Lifecycle | Auth + Profile | DetailShell (Back) | **Hidden** | **Visible** |
| `/settings/blocked-users` | Blocked Accounts Management | Auth + Profile | DetailShell (Back) | **Hidden** | **Visible** |
| `/create/post` | Photo Post Creator *(1–5 images, WebP compression, crop/reorder, `#hashtags`)* | Auth + Profile | DetailShell (Back) | **Hidden** | **Hidden** |
| `/create/story` / `/create/reel` | Story & 4-Stage Video Editor | Auth + Profile | FullscreenEditor | **Hidden** | **Hidden** |
| `/messages` | Messages Inbox | Auth + Profile | MainShell | **Visible** | **Visible** |
| `/messages/:conversationId` | Realtime Chat Thread | Auth + Member | ChatShell | **Hidden** | **Visible** |
| `/admin` *(index)*, `/admin/users`, `/admin/reports`, `/admin/logs`, `/admin/settings` | Admin Console | Auth + `role === 'admin'` *(UI)* | AdminShell | **Hidden** | **Admin Rail** |
| `/suspended` / `/unauthorized` | Status & `403` Screens | Auth | StatusShell | **Hidden** | **Hidden** |

### 1.4 Shared-Link Auth-Gate Behavior (`DEC-04`)
- When an unauthenticated visitor opens a shared link (`/reels/:id`, `/post/:id`, or `/u/:username`), the router redirects cleanly to **`/login?redirect=<encoded_target>`**, displaying an Infinity login/signup prompt explaining *"Sign in to Infinity to view this content"* and returning directly to the requested route upon authentication.

---

## 2. Android Hardware Back Button, Browser Back & Safe Areas (`DEC-11`)

### 2.1 Five-Step Back-Button Priority Stack (`src/platform/lifecycle.js`)
1. **Topmost Overlay / Modal / Sheet / Story Viewer:** Close only the topmost overlay.
2. **Multi-Stage Video Creator (`/create/reel`):** Step backward (`Publish → Preview → Edit → Record/Pick`), prompting before discarding unsaved edits.
3. **Nested Route History:** On `/reels/:id` (restores mobile bottom nav on back), `/post/:id`, `/u/:username`, `/messages/:id`, `/settings`, `/explore`, `/notifications`, `/admin/*`, run `navigate(-1)` preserving scroll state—or navigate to `/reels` / `/` on cold-start deep links.
4. **Secondary Root Tabs:** From `/reels`, `/messages`, or `/profile`, navigate to Home (`/`).
5. **Root Home (`/`) Double-Back Exit:** First press shows a 2-second *"Press back again to exit"* toast; second press exits via `App.exitApp()`.

### 2.2 Single-Owner Safe Areas & Keyboard-Aware Layout
- `index.html` sets `viewport-fit=cover`. Top inset (`env(safe-area-inset-top)`) is owned strictly once by the active header; bottom inset (`env(safe-area-inset-bottom)`) is owned strictly once by Bottom Nav (`calc(56px + env(safe-area-inset-bottom))`) or the chat/editor bottom bar when nav is hidden—**zero double padding**.
- Chat & forms track `window.visualViewport` (Web) and `@capacitor/keyboard` (`KeyboardResize.Body`, `keyboardWillShow`/`keyboardWillHide` on Android) using `100dvh` so the composer stays pinned above the keyboard and snaps back cleanly on close.

---

## 3. Theme System (`Dark` Default, Flicker-Free) (`DEC-08`)

- **Default Theme:** **`Dark`** for all new visits (switchable to `Light` or `System` in `/settings`).
- **Persistence (`src/platform/themeStorage.js`):** `localStorage` on Web; `@capacitor/preferences` synced with `localStorage` on Android.
- **Flicker-Free Boot:** Synchronous inline `<head>` script in `index.html` applies `data-theme="dark"` (or saved preference) before first paint.
- **Forced `media-dark` Surface:** `/reels`, `/reels/:id`, Story Viewer, and `/create/reel` / `/create/story` always use `data-surface="media-dark"` and sync `@capacitor/status-bar`.

---

## 4. Critical UX Flows & Screen States

### 4.1 Account Privacy Migration UI (`DEC-05`)
- Toggling `Private Account` in `/settings` shows a confirmation explaining follower approval and async media migration.
- While `profiles.privacy_sync_status` is `'migrating_to_private'` or `'migrating_to_public'`, `/settings` and `/profile` display a non-blocking **Privacy Migration Progress Banner** (`X / Y items secured`).
- If `privacy_sync_status === 'failed'`, display an explicit warning banner with a **"Retry Privacy Sync"** action invoking `sync-account-media-privacy`—never falsely showing "Private migration complete".

### 4.2 Settings > Deactivate & Delete Account + Admin Demotion Guard (`DEC-12`)
- **`/settings` → Account Management:**
  - **Deactivate Account:** Explains temporary hiding (`account_status = 'deactivated'`), requires confirmation modal, signs out and routes to `/login`.
  - **Delete Account (Permanent):** Multi-step confirmation modal warning that media, posts, reels, and messages will be permanently deleted, followed by **password re-authentication** before calling `delete-account` Edge Function.
  - **Admin Demotion Restriction (`DEC-12`):** If the current user has `role === 'admin'`, the Delete Account panel blocks direct deletion with a clear notice: *"Active Administrator accounts must be demoted to standard user before permanent account deletion"* (routing to `/admin/users` or Admin demotion workflow).

### 4.3 Video Upload, Compatibility & Audio Attribution UI (`DEC-06`, `DEC-07`)
- **Creator (`/create/reel`):** Shows capability tier notice if low-memory fallback applies, live Tus upload progress (`%`), **Cancel Upload** button, failed-upload **Retry / Resume Draft** recovery banner, and curated `audio_tracks` picker showing **track title, artist, and license attribution**.
- **Reels Playback (`/reels`, `/reels/:id`):** Displays `audio_title` + attribution badge (falling back to `"Audio Unavailable"` if moderated/removed). On **Safari/iOS** when a Tier 2 WebM-only video cannot decode, displays an explicit **Unsupported Codec Notice** card (with an MP4 alternative action if available) rather than a broken black player.

### 4.4 Nine-State Coverage & Rate-Limit Feedback
- All 10 major screen areas (`Home`, `Explore`, `Reels`, `Stories`, `Create`, `Profile`, `Messages`, `Notifications`, `Settings`, `Admin`) implement **Loading/Skeleton, Empty, Error+Retry, Offline/Reconnecting, Permission-Denied, Deleted/Unavailable, Suspended (`/suspended`), Session Expired (`/login?redirect=`), and Unauthorized (`/unauthorized`)** states.
- Server rate-limit rejections (`DEC-10`) surface friendly countdown feedback using returned `retry_after_seconds` (e.g., *"Too many comments. Try again in 24s"*).

---

## 5. Accessibility (WCAG AA) & Reusable Design System

- **Accessibility:** `aria-label` on all icon-only buttons, **`44×44px`** minimum touch targets, WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` UI), full web keyboard navigation (`Tab`, `Escape`, `ArrowUp/Down` on Reels), `@media (prefers-reduced-motion: reduce)`, focus trapping inside Modals/BottomSheets, and `aria-live` announcements.
- **Design System Primitives:** `'Inter', system-ui` scale (`12px–24px`, `16px` minimum input font size), `4px` spacing grid, `8/12/16/20px` radii, responsive BottomSheet (`< 768px`) → Modal (`>= 768px`), geometry-matched Skeletons, and safe-area-aware Toast queue.
- **Admin UX Isolation:** `/admin/*` renders a distinct *"Admin Moderation Console"* header; sensitive moderation actions require confirmation dialogs + reason selection; Admin data never leaks into consumer UI.

---

## 6. MVP vs. Future UX Scope

- **MVP (Phases 1–12):** 5-tab mobile nav, desktop rail with Explore & Notifications, hidden bottom nav on `/reels/:id`, Dark-default theme, `/login?redirect=` shared-link flow, privacy migration progress UI, Deactivate/Delete Account + Admin demotion guard, 4-stage Video Creator, audio attribution, Safari WebM notice, and Admin Console.
- **Future (Post-Phase 12):** Story Highlights UI, Live Streaming HUD, Group Chat drawer, Video Calling screen, and Creator Analytics views.
