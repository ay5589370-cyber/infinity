# Security & Performance Plan — Infinity

> **Document Scope:** Synchronized Security, Authorization, Abuse Prevention & Performance Architecture for **Infinity** (`com.infinitylove.app`).
> **Strict Scope:** Documentation only — no code, SQL migrations, buckets, or Supabase changes are made here.
> **Target Environments (`DEC-09`):** Isolated **Staging** Supabase Project (pending setup) → **Production** `infinity-love` (`izywmfqcqzxrbuklorgb`, PostgreSQL 17).
> **Security Baseline:** Zero-trust client. UI guards (`AdminRoute`, hidden buttons) are strictly UX; real enforcement lives in PostgreSQL RLS, column locks, `private` schema helpers, RPCs, Storage RLS, and Deno Edge Functions.

---

## 1. Zero-Trust Authorization Diagram

```mermaid
flowchart TB
    Client["Infinity Client (Web SPA / Capacitor Android · com.infinitylove.app)\nPublishable Key + User JWT (UI Guards = UX Only)"]
    PostgREST["PostgREST / Storage / Realtime\nEvaluates JWT + RLS"]
    Edge["Supabase Edge Functions (Deno · service_role isolated server-side)\nadmin-action | sync-account-media-privacy | delete-account | send-push | cleanup-*"]
    Private["Non-Exposed 'private' Schema\n(is_admin, is_active_user, is_blocked_between,\ncan_view_user_content, rate_limits)"]
    PG["PostgreSQL 17\nColumn Locks + Triggers + RLS + moderation_logs"]
    AuthAdmin["Supabase Auth Admin API\n(User Ban / Session / Delete)"]

    Client -->|Standard Queries & RPCs| PostgREST
    PostgREST --> PG
    PG --> Private
    Client -->|Privileged / Saga / Migration Calls| Edge
    Edge -->|Verify JWT & user_roles| PG
    Edge -->|Transactional RPC| PG
    Edge -->|Ban / Delete Sync| AuthAdmin
```

---

## 2. Role, Admin Bootstrap & Audit History Security (`DEC-12`)

- **Signup Role Lock:** `AFTER INSERT ON auth.users` (`SECURITY DEFINER`, `SET search_path = ''`) inserts `(NEW.id, 'user')` into `public.user_roles`. `user_metadata` is never trusted for authorization.
- **One-Time Admin Bootstrap:** The first Admin signs up as `'user'` and is promoted once out-of-band via Supabase SQL Editor / `service_role`. `public.user_roles` has zero client `INSERT/UPDATE/DELETE` policies.
- **Frontend vs. Backend Authz:** `AdminRoute` and the Admin shield icon are cosmetic UX only; every Admin read checks `private.is_admin((select auth.uid()))` in RLS/RPCs, and every Admin mutation runs through `admin-action` Edge Function verifying the caller's JWT and `public.user_roles`.
- **Admin Audit History Retention & Demotion Guard (`DEC-12`):**
  - `public.moderation_logs` is strictly append-only (`REVOKE INSERT, UPDATE, DELETE` + `BEFORE UPDATE OR DELETE` exception trigger).
  - `moderation_logs.admin_id` uses **`ON DELETE SET NULL`** paired with an immutable `actor_snapshot` (`jsonb`) recorded at insert time so historical moderation logs remain attributable even if an ex-Admin later deletes their account.
  - **Active Admin Demotion Requirement:** `delete-account` Edge Function checks `public.user_roles`; if `role = 'admin'`, permanent deletion is **blocked** (`403`) until the Admin is demoted via an audited Admin action (`private.admin_demote_admin`, logged in `moderation_logs` as `'demote_admin'`).

---

## 3. Protected Columns, Counters & Trigger Verification

- **Column-Level Privileges (`REVOKE`/`GRANT SELECT`, `INSERT`, `UPDATE`):**
  - `profiles`:
    - Client readable (`authenticated` 17-column `SELECT` allowlist): `id, username, full_name, bio, avatar_bucket, avatar_path, website, is_private, account_status, show_activity_status, followers_count, following_count, posts_count, reels_count, is_verified, created_at, updated_at`. Restricted (`auth_sync_status`, `privacy_sync_status`, `last_seen_at`) excluded from direct `authenticated` `SELECT` (accessible to `service_role`; Phase 4 reads owner migration state from `public.media_privacy_migrations`).
    - `profiles_select_policy`: Requires caller to be active (`private.is_active_user((select auth.uid()))`) for cross-user reads while preserving own-row reads (`id = auth.uid()`) and Admin reads (`private.is_admin`).
    - `avatar_path` Constraint: `profiles_avatar_path_owner_chk` enforces `avatar_path IS NULL OR avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$')`.
    - Client writable: `INSERT` `(id, username, full_name, bio, avatar_path, website, is_private, show_activity_status)`; `UPDATE` `(username, full_name, bio, avatar_path, website, is_private, show_activity_status, last_seen_at)`; Protected writes: `account_status, auth_sync_status, privacy_sync_status, is_verified, avatar_bucket, *_count`.
  - **Phase 8 `last_seen_at` Strategy:** Exclude `last_seen_at` from direct `profiles` table `SELECT`; update heartbeats via a throttled self-only RPC (`touch_last_seen`) or ephemeral private Realtime Presence, and serve contact timestamps solely through a `SECURITY DEFINER` (`SET search_path = ''`) RPC enforcing active account status, conversation membership, zero mutual blocks, and mutual `show_activity_status = true`.
  - `posts` / `reels` / `comments`: Client writable: `caption, location, comments_disabled` / `body`; Protected: `status`, storage paths/buckets, `client_upload_id`, all counters.
  - `conversation_members`: Client writable: `is_muted`; Protected: `unread_count, last_read_at`.
  - `messages` / `follow_requests`: `REVOKE UPDATE` completely; mutations run solely through `unsend_message` and `respond_follow_request` RPCs.
  - `notifications`: Client writable: `is_read` only.
- **Trigger Authority:** Triggers never read client-controlled flags or headers; they verify PostgreSQL server context (`current_user IN ('postgres', 'supabase_admin')` / `service_role`) alongside column-level `REVOKE` protection.

---

## 4. Hybrid Storage Security & Privacy Migration Authorization (`DEC-05`)

- **Bucket Split (Matches `DATABASE_DESIGN.md` & `STORAGE_AND_MEDIA_PLAN.md` 1:1):**
  - **Public (`public = true`):** `avatars`, `public-posts`, `public-reels`, `public-thumbnails`, `audio-assets`.
  - **Private (`public = false`):** `private-posts`, `private-reels`, `private-thumbnails`, `stories`, `chat-attachments`.
  - **Parent Inheritance:** Thumbnails inherit parent media privacy (`public-thumbnails` vs. `private-thumbnails`).
- **Ownership & Chat Attachment Rules:**
  - User-owned buckets enforce `(storage.foldername(name))[1] = (select auth.uid())::text` + `private.is_active_user()`.
  - `chat-attachments` (`{conversation_id}/{user_id}/{uuid}.{ext}`) enforces **both** `folder[1]` (`private.is_conversation_member`) **and** `folder[2]` (`(select auth.uid())::text` on `INSERT`/`DELETE`), plus `private.is_active_user()` and zero mutual `blocks`.
  - `avatars` permits upsert (`INSERT+SELECT+UPDATE`); immutable UUID media buckets disallow `UPDATE`; `audio-assets` permits Admin/`service_role` writes only; `image/svg+xml`, `text/html`, and scripts are banned across all buckets.
- **Signed URLs & Cache Limitation:** Short TTLs (`15m` `chat-attachments`, `60m` `stories`/`private-*`). Previously issued Signed URLs remain usable until TTL expiry; previously exposed public URLs and CDN caches cannot be revoked solely by toggling a DB flag.
- **Upload Privacy & Bucket Enforcement (`DEC-05` / Stage 2B):** `private.can_upload_post_media()` binds Storage `INSERT` directly to `profiles.is_private` so public accounts cannot upload into `private-*` buckets and private accounts cannot upload into `public-*` buckets. Phase 4 Storage migration verifies exact bucket `public`, `file_size_limit`, and `allowed_mime_types` without overwriting pre-existing configurations.
- **Privacy Migration Synchronization (`create_photo_post` & `sync-account-media-privacy`):** `public.create_photo_post()` acquires `SELECT ... FOR UPDATE` on `public.profiles(id)` first (consistent lock ordering with profile privacy updates) before checking `account_status`, unresolved migrations (`pending`/`processing`/`cleanup_pending`/`failed`), and target bucket match; `guard_profile_privacy_transition()` likewise blocks `is_private` reversal while any migration remains in `pending`/`processing`/`cleanup_pending`/`failed`. `sync-account-media-privacy` derives caller identity strictly from `auth.getUser(token)`, rejects stale `jobId` or mismatched-direction retries (`409`), verifies destination copies via Storage `info()`, persists source paths in `public.media_privacy_cleanup_items` before mutating `post_media`, verifies zero active `post_media` references prior to `.remove()`, handles `@supabase/storage-js` `.exists()` `404`/`NoSuchKey` vs thrown non-404 errors safely, checks sync invariants before resetting `idle`, and enters `'cleanup_pending'` (never `'completed'`) if any source object cleanup fails.

---

## 5. Private Accounts, Mutual Blocking, Messaging & View Integrity

- **PostgREST Parity:** All queries on `profiles`, `posts`, `post_media`, `reels`, `stories`, `comments`, `follows`, `follow_requests`, `messages`, and `notifications` run under the caller's JWT and hit `private.can_view_user_content()`, `private.is_blocked_between()`, `private.is_conversation_member()`, and `private.is_active_user()`.
- **Phase 3 Helper Caller-Binding & Fail-Closed Guards:** `private.is_blocked_between()` and `private.can_view_user_content()` (`SECURITY DEFINER`, `SET search_path = ''`, owned by `postgres`) enforce unconditional `(select auth.uid())` caller binding (never trusting `current_user`), fail closed on `NULL` arguments, enforce `private.is_active_user()` before any `private.is_admin()` branch, and revoke direct `EXECUTE` from `PUBLIC` and `anon`. `public.get_my_blocked_users()` validates paired pagination cursors (`block_id, blocked_at`) and strictly filters by `auth.uid()`. `public.search_profiles()` runs as `SECURITY INVOKER`, validates non-blank input, escapes `!`, `%`, and `_` in `LIKE ... ESCAPE '!'` predicates, and inherits `profiles_select_policy` visibility/block rules. `public.respond_follow_request()` rejects `NULL`/invalid actions and atomically rolls back if follow creation fails.
- **Messaging Security:**
  - Threads created only via advisory-locked `public.get_or_create_direct_conversation`.
  - `BEFORE INSERT` on `messages` checks active sender, conversation membership, attachment path prefix `conversation_id/sender_id/`, shared post/reel visibility (when `shared_post_id` or `shared_reel_id` is set), and zero mutual `blocks`.
  - Typing/presence channels use `{ config: { private: true } }` + `realtime.messages` RLS checking `private.is_conversation_member()`.
- **Reel View Eligibility & Self-View Exclusion (`DEC-12`):** `public.record_reel_view(p_reel_id)` requires an authenticated active viewer (`anon` denied), enforces `can_view_user_content`, **excludes creator self-views server-side**, applies `120/min` rate limiting, deduplicates daily via `reel_views` (`ON CONFLICT DO NOTHING`), and increments `views_count` only `IF FOUND`.

---

## 6. Concurrency-Safe Server Rate Limits (`DEC-10`)

- **Configurable Defaults in `public.platform_settings`:**
  - Reels published: **`20 / user / day`**
  - Media upload volume: **`500 MB / user / day`**
  - Comments: **`30 / user / minute`** *(implemented locally in Migration 10/11 — not yet applied to Staging)*
  - Reports: **`10 / user / day`** *(plus `UNIQUE` active report per target)*
  - Messages: **`60 / user / minute`**
  - Reel view recordings: **`120 / user / minute`**
  - Content share recordings: **`60 / user / minute`** *(seeded in `platform_settings` via local Migration 10 `rate_limit_shares_per_min` — awaiting owner approval/apply)*
- **Atomic Enforcement (`private.rate_limits`):**
  - Uses a single atomic `INSERT ... ON CONFLICT (user_id, action_key, window_start) DO UPDATE SET request_count = private.rate_limits.request_count + 1 RETURNING request_count` inside `private.check_rate_limit()` (`SET search_path = ''`), guaranteeing tuple-level concurrency safety across fixed UTC minute/day windows (`date_trunc('minute'|'day', now())`).
  - Rejected requests return a structured error containing **`retry_after_seconds`** (seconds until next window reset) so clients can display accurate wait timers without leaking internal DB state.
  - Client-side counters are UX-only and never trusted. Admin edits to `platform_settings` require `admin-action` authorization and write to `moderation_logs`. *(Upstash Redis remains optional/future post-MVP.)*

---

## 7. Admin Suspension Saga & Secure Account Deletion (`DEC-12`)

```mermaid
sequenceDiagram
    actor Admin
    participant EF as Edge Function (admin-action)
    participant PG as PostgreSQL (service_role RPC)
    participant Auth as Supabase Auth Admin API

    Admin->>EF: POST /admin-action (suspend_user, target_id, reason)
    EF->>PG: Verify JWT + public.user_roles = 'admin'
    EF->>PG: CALL private.admin_moderate_action(...)
    Note over PG: 1. profiles.account_status = 'suspended'<br/>2. profiles.auth_sync_status = 'pending_ban'<br/>3. Resolve linked report<br/>4. Insert immutable moderation_logs (with actor_snapshot)
    PG-->>EF: Committed (DB writes blocked immediately via is_active_user)
    EF->>Auth: auth.admin.updateUserById(target_id, ban_duration)
    alt Auth API OK
        Auth-->>EF: 200 OK
        EF->>PG: auth_sync_status = 'synced'
        EF-->>Admin: 200 OK
    else Auth API Error
        Auth-->>EF: Timeout / Error
        EF-->>Admin: 207 Partial (DB locked; Retry Auth Ban Sync available)
    end
```

- **Secure Permanent Account Deletion (`delete-account` Edge Function):**
  1. Verifies caller JWT + **recent password re-authentication**.
  2. Rejects (`403`) if `public.user_roles.role = 'admin'` until demoted via `private.admin_demote_admin` (`DEC-12`).
  3. Deletes user Storage objects across public and private buckets (`avatars`, `public-*`, `private-*`, `stories`, `chat-attachments`), deactivates `user_push_tokens`, records anonymized deletion audit log, and deletes `auth.users` (cascading `profiles` and setting `moderation_logs.admin_id = NULL` while preserving `actor_snapshot`).

---

## 8. Staging/Production Separation, Performance Indexing & Monitoring (`DEC-09`)

- **Environment Isolation (`DEC-09`):** `infinity-love` (`izywmfqcqzxrbuklorgb`) is **Production**; a separate **Staging** Supabase project will be created before Phase 2 migrations. Staging and Production maintain strictly isolated env vars, secrets, Auth redirect URLs, Storage buckets, and Vercel Preview vs. Production deployments. Production user PII is never copied casually into Staging. Production launch requires a verified backup/PITR plan subject to the Supabase billing plan.
- **Edge Function Security & Realtime Hygiene:** All Edge Functions validate bearer JWTs (`auth.getUser()`), parse payloads with Zod, enforce explicit CORS allowlists (`https://<infinity>.vercel.app`, `capacitor://localhost`, `http://localhost`), and return sanitized errors. `RealtimeManager` tears down channels on unmount, background (`>5s`), and logout.
- **Indexing & Cursor Pagination:** Keyset cursors use deterministic tie-breakers (`(created_at DESC, id DESC)` / `(views_count DESC, likes_count DESC, created_at DESC, id DESC)`); trigram indexes match exact query expressions (`lower(username)`, `lower(full_name)`, `hashtags.tag`); query plans are verified with `EXPLAIN ANALYZE` in Phase 11 without asserting unconditional $O(\log N)$ guarantees.
- **MVP vs. Future Security:**
  - **MVP:** Hybrid 10-bucket Storage, `private` schema helpers, column locks, `private.rate_limits` with `retry_after_seconds`, self-view-excluding `record_reel_view`, suspension Saga, Admin demotion guard + `moderation_logs` retention, Staging/Prod separation.
  - **Future:** Upstash Redis edge rate limiting, signup CAPTCHA/Turnstile, automated NSFW/CSAM webhook scanning, Admin MFA enforcement.

## 9. Production Launch Security Checklist (Pending Promotion Gate)

- **Leaked Password Protection (`auth_leaked_password_protection` — `Accepted Risk — Deferred`):** Currently disabled on Staging because Supabase Free Plan does not include HaveIBeenPwned compromised-password checks. This risk remains **unresolved / accepted for Staging** and **must be enabled in Supabase Auth on a supporting plan prior to Production (`infinity-love`) public launch** (no client/server simulated workarounds).
