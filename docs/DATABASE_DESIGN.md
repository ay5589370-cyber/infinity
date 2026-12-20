# Database Design — Infinity (Supabase PostgreSQL 17)

> **Status:** Synchronized Proposed Schema (Documentation Only — Do NOT execute SQL, create migrations, or modify Supabase remotely).
> **Target Environments:** Staging Supabase Project (`DEC-09`, pending creation) → Production **`infinity-love`** (`izywmfqcqzxrbuklorgb`, PostgreSQL `17.12.0.002`).
> **Security Baseline:** Zero-trust client. UI route guards are UX-only. All authorization, privacy, counters, and rate limits are enforced via PostgreSQL RLS, column-level privileges, triggers, `private` schema helpers, and hardened RPCs/Edge Functions.

---

## 1. Required PostgreSQL Extensions

| Extension | Schema | Purpose | Scope |
| :--- | :--- | :--- | :--- |
| **`pg_trgm`** | `extensions` | GIN trigram indexes (`gin_trgm_ops`) on `lower(username)`, `lower(full_name)`, and `hashtags.tag` for fast `ILIKE` search. | **MVP (Phase 3/7)** |
| **`pg_cron`** | `pg_catalog` / `cron` | Scheduled jobs: hourly expired-story cleanup, daily orphan Storage sweep, and `private.rate_limits` pruning. | **MVP (Phase 7+)** |
| *(Built-in)* | `pg_catalog` | Native `gen_random_uuid()` in PostgreSQL 17; `text` + `UNIQUE (lower(username))` avoids `citext`. | **MVP** |

---

## 2. `SECURITY DEFINER`, `private` Schema & RLS Standards

1. **Non-Exposed `private` Schema:** `private` is excluded from Supabase Data API exposed schemas (`db_schemas`). Grant `USAGE ON SCHEMA private TO authenticated` strictly so RLS policies can evaluate helper functions without exposing `/rest/v1/rpc/private.*`.
2. **Hardened `SECURITY DEFINER` Template:** Every `SECURITY DEFINER` function uses `SET search_path = ''`, fully qualified references (`public.*`, `private.*`, `auth.uid()`, `pg_catalog.now()`), `ALTER FUNCTION ... OWNER TO postgres;`, `REVOKE ALL ... FROM PUBLIC;`, and explicit `GRANT EXECUTE`.
3. **Internal Helpers (`private` Schema):**
   - `private.is_admin(p_uid uuid) -> boolean`
   - `private.is_active_user(p_uid uuid) -> boolean`
   - `private.is_blocked_between(p_user_a uuid, p_user_b uuid) -> boolean`
   - `private.can_view_user_content(p_viewer_id uuid, p_owner_id uuid) -> boolean`
   - `private.is_conversation_member(p_conversation_id uuid, p_uid uuid) -> boolean`
   - `private.check_rate_limit(p_uid uuid, p_action text, p_window text, p_limit integer) -> jsonb` (returns `{ allowed, retry_after_seconds }`)
4. **Universal RLS Standards:** Scope every policy explicitly with `TO authenticated` (never deprecated `auth.role()`); wrap `(select auth.uid())`; pair every `UPDATE` policy with a `SELECT` policy + `USING` and `WITH CHECK`; use `WITH (security_invoker = true)` on any SQL views.

---

## 3. Entity Relationship Overview

```mermaid
erDiagram
    AUTH_USERS ||--|| PROFILES : "1:1"
    AUTH_USERS ||--|| USER_ROLES : "1:1"
    PROFILES ||--o{ FOLLOWS : "follower/following"
    PROFILES ||--o{ FOLLOW_REQUESTS : "requester/target"
    PROFILES ||--o{ BLOCKS : "blocker/blocked"
    PROFILES ||--o{ MEDIA_PRIVACY_MIGRATIONS : "migrates"
    PROFILES ||--o{ POSTS : "authors"
    POSTS ||--o{ POST_MEDIA : "contains"
    POSTS ||--o{ POST_LIKES : "has"
    POSTS ||--o{ POST_HASHTAGS : "tagged"
    PROFILES ||--o{ REELS : "authors"
    AUDIO_TRACKS ||--o{ REELS : "used_in"
    REELS ||--o{ REEL_LIKES : "has"
    REELS ||--o{ REEL_VIEWS : "tracks"
    REELS ||--o{ REEL_HASHTAGS : "tagged"
    HASHTAGS ||--o{ POST_HASHTAGS : "linked"
    HASHTAGS ||--o{ REEL_HASHTAGS : "linked"
    PROFILES ||--o{ COMMENTS : "writes"
    COMMENTS ||--o{ COMMENT_LIKES : "has"
    PROFILES ||--o{ SAVED_POSTS : "saves"
    PROFILES ||--o{ SAVED_REELS : "saves"
    PROFILES ||--o{ STORIES : "authors"
    STORIES ||--o{ STORY_VIEWS : "viewed_by"
    STORIES ||--o{ STORY_REACTIONS : "reacted_by"
    CONVERSATIONS ||--o{ CONVERSATION_MEMBERS : "has"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    MESSAGES ||--o{ MESSAGE_REACTIONS : "has"
    PROFILES ||--o{ NOTIFICATIONS : "receives"
    PROFILES ||--o{ USER_PUSH_TOKENS : "registers"
    PROFILES ||--o{ REPORTS : "submits"
    PROFILES ||--o{ MODERATION_LOGS : "audited"
```

---

## 4. Detailed Table Definitions (`[MVP]` vs. `[Future]`)

### 4.1 Identity, Roles & Server Rate Limits

#### `public.profiles` `[MVP]`
- **Columns:**
  - `id` (`uuid`, PK, FK → `auth.users(id) ON DELETE CASCADE`)
  - `username` (`text`, NOT NULL, `CHECK (username ~ '^[a-zA-Z0-9._]{3,30}$' AND lower(username) NOT IN ('admin','support','reels','explore','api','settings','messages','profile','create','suspended','unauthorized'))`)
  - `full_name` (`text`, NOT NULL, default `''`, `CHECK (char_length(full_name) <= 60)`)
  - `bio` (`text`, NOT NULL, default `''`, `CHECK (char_length(bio) <= 160)`)
  - `avatar_bucket` (`text`, NOT NULL, default `'avatars'`, `CHECK (avatar_bucket = 'avatars')`)
  - `avatar_path` (`text`, nullable) — object path inside `avatars`
  - `website` (`text`, nullable, `CHECK (website IS NULL OR char_length(website) <= 200)`)
  - `is_private` (`boolean`, NOT NULL, default `false`)
  - `privacy_sync_status` (`text`, NOT NULL, default `'idle'`, `CHECK (privacy_sync_status IN ('idle','migrating_to_private','migrating_to_public','failed'))`)
  - `account_status` (`text`, NOT NULL, default `'active'`, `CHECK (account_status IN ('active','suspended','deactivated'))`)
  - `auth_sync_status` (`text`, NOT NULL, default `'synced'`, `CHECK (auth_sync_status IN ('synced','pending_ban','pending_unban','failed'))`)
  - `show_activity_status` (`boolean`, NOT NULL, default `true`)
  - `followers_count`, `following_count`, `posts_count`, `reels_count` (`integer`, NOT NULL, default `0`, `CHECK (>= 0)`)
  - `is_verified` (`boolean`, NOT NULL, default `false`) *(`[Future]` creator verification)*
  - `last_seen_at` (`timestamptz`, nullable)
  - `created_at`, `updated_at` (`timestamptz`, NOT NULL, default `now()`)
- **Constraints & Indexes:** `UNIQUE (lower(username))`; `profiles_avatar_path_owner_chk`: `CHECK (avatar_path IS NULL OR avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$'))`; `idx_profiles_username_trgm` (`USING gin (lower(username) extensions.gin_trgm_ops)`); `idx_profiles_fullname_trgm` (`USING gin (lower(full_name) extensions.gin_trgm_ops)`); `idx_profiles_active_created (created_at DESC) WHERE account_status = 'active'`.
- **Column Locks & RLS (`TO authenticated`):**
  - `REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;`
  - `GRANT SELECT (id, username, full_name, bio, avatar_bucket, avatar_path, website, is_private, account_status, show_activity_status, followers_count, following_count, posts_count, reels_count, is_verified, created_at, updated_at) ON public.profiles TO authenticated;` *(17-column allowlist; excludes restricted internal/activity columns `auth_sync_status`, `privacy_sync_status`, and `last_seen_at`, which remain accessible to `service_role` and authorized Admin/Phase 4/8 workflows).*
  - `GRANT INSERT (id, username, full_name, bio, avatar_path, website, is_private, show_activity_status) ON public.profiles TO authenticated;`
  - `GRANT UPDATE (username, full_name, bio, avatar_path, website, is_private, show_activity_status, last_seen_at) ON public.profiles TO authenticated;`
  - Protected columns (`account_status`, `auth_sync_status`, `privacy_sync_status`, `is_verified`, `*_count`, `avatar_bucket`) modifiable only by triggers / `service_role` / audited RPCs.
  - `SELECT`: `id = (select auth.uid()) OR (account_status = 'active' AND private.is_active_user((select auth.uid()))) OR private.is_admin((select auth.uid()))` *(Phase 3 adds `AND NOT private.is_blocked_between((select auth.uid()), id)` on the cross-user active branch).*
  - `INSERT`: `id = (select auth.uid())` plus active/zero-counter defaults enforced in `WITH CHECK`
  - `UPDATE`: `USING (id = (select auth.uid()) AND account_status = 'active') WITH CHECK (id = (select auth.uid()) AND account_status = 'active')`
  - `DELETE`: Denied directly (`delete-account` Edge Function deletes `auth.users` after Admin demotion guard).

#### `public.user_roles` `[MVP]`
- **Columns:** `user_id` (`uuid` PK, FK → `auth.users(id) ON DELETE CASCADE`), `role` (`text` NOT NULL default `'user'`, `CHECK (role IN ('user','admin'))`), `assigned_by` (`uuid` FK → `auth.users(id) ON DELETE SET NULL`), `created_at`, `updated_at`.
- **Indexes:** `idx_user_roles_admin (user_id) WHERE role = 'admin'`.
- **Security:** `AFTER INSERT ON auth.users` inserts `'user'`. First Admin bootstrapped once out-of-band via SQL Editor/`service_role`. Active Admins must be demoted via `private.admin_demote_admin` (logged in `moderation_logs`) before permanent account deletion.
- **RLS (`TO authenticated`):** `SELECT` `user_id = (select auth.uid()) OR private.is_admin((select auth.uid()))`. `INSERT/UPDATE/DELETE`: **Denied** (zero client write access).

#### `private.rate_limits` `[MVP — Non-Exposed, Local Migration 10]`
- **Purpose:** Concurrency-safe atomic rate-limiting counters (`DEC-10`).
- **Columns:** `user_id` (`uuid` NOT NULL), `action_key` (`text` NOT NULL), `window_start` (`timestamptz` NOT NULL), `request_count` (`integer` NOT NULL default `1`, `CHECK (request_count >= 1)`).
- **Primary Key:** `(user_id, action_key, window_start)`.
- **Cleanup:** Bounded batch pruning via `private.cleanup_expired_rate_limits(p_retention, p_batch_size)` enforcing a minimum **`48 hours`** retention floor so active minute and daily UTC windows are never deleted (scheduled in Phase 7 via `pg_cron` / maintenance worker).
- **Access:** Resides in `private` schema; invoked only by `private.check_rate_limit(...)` (`SET search_path = ''`), returning `retry_after_seconds` when exceeded.

#### `public.media_privacy_migrations` `[MVP — Local Migration 10]`
- **Purpose:** Tracks idempotent, retryable `sync-account-media-privacy` runs (`DEC-05`).
- **Columns:**
  - `id` (`uuid` PK), `user_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `direction` (`text` NOT NULL `CHECK (direction IN ('to_private','to_public'))`), `status` (`text` NOT NULL default `'pending'` `CHECK (status IN ('pending','processing','cleanup_pending','completed','failed'))`), `total_items` (`integer` default `0`), `migrated_items` (`integer` default `0`), `retry_count` (`integer` default `0`), `last_error` (`text` nullable), `started_at` (`timestamptz`), `completed_at` (`timestamptz`), `created_at`, `updated_at`.
- **Indexes:** `uidx_media_privacy_migrations_active_user` (`WHERE status IN ('pending','processing','cleanup_pending','failed')`), `idx_media_privacy_migrations_user_created (user_id, created_at DESC)`.
- **RLS (`TO authenticated`):** `SELECT`: active owner or active Admin. `INSERT/UPDATE/DELETE`: `service_role` / `sync-account-media-privacy` Edge Function & trigger only.

#### `public.media_privacy_cleanup_items` `[MVP — Local Migration 10]`
- **Purpose:** Durable source-object deletion queue (`{migration_id, source_bucket, object_path}`) written *before* `post_media` pointers flip so failed source removals are retried cleanly and tracked until deleted.
- **Columns:** `id` (`uuid` PK), `migration_id` (`uuid` NOT NULL FK → `public.media_privacy_migrations(id) ON DELETE CASCADE`), `user_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `post_media_id` (`uuid` NOT NULL), `source_bucket` (`text` NOT NULL), `object_path` (`text` NOT NULL), `status` (`text` NOT NULL default `'pending'` `CHECK (status IN ('pending','deleted','failed'))`), `retry_count` (`integer` NOT NULL default `0`), `last_error` (`text` nullable), `created_at`, `updated_at`.
- **RLS (`TO authenticated`):** `SELECT` (`GRANT SELECT` only): active owner or active Admin. `INSERT/UPDATE/DELETE`: `service_role` only.

---

### 4.2 Social Networking & Privacy

#### `public.follows` `[MVP — Implemented Phase 3]`
- **Columns:** `id` (`uuid` PK), `follower_id`, `following_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `created_at` (`timestamptz`).
- **Constraints & Indexes:** `UNIQUE (follower_id, following_id)`, `CHECK (follower_id <> following_id)`, `idx_follows_following_cursor (following_id, created_at DESC, id DESC)`, `idx_follows_follower_cursor (follower_id, created_at DESC, id DESC)`.
- **Triggers:** Atomic `following_count` & `followers_count` maintenance (`trg_follows_sync_counters`, `GREATEST(0, count - 1)`), cleanup of matching pending request on insert (`trg_follows_cleanup_request`). *(Idempotent `follow` notifications arrive in Phase 9.)*
- **RLS (`TO authenticated`):** `SELECT` active caller, unblocked with both sides, and `(self OR active_admin OR (can_view_user_content(viewer, following_id) AND can_view_user_content(viewer, follower_id)))`; `INSERT` active non-blocked user targeting active public profile (`is_private = false`); `DELETE` `is_active_user` AND `(follower_id = uid OR following_id = uid)`.

#### `public.follow_requests` `[MVP — Implemented Phase 3]`
- **Columns:** `id` (`uuid` PK), `requester_id`, `target_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `created_at` (`timestamptz`). *(Represents active pending requests only; `respond_follow_request` deletes the row on `'reject'` or deletes + inserts into `follows` atomically on `'accept'`.)*
- **Constraints & Indexes:** `UNIQUE (requester_id, target_id)`, `CHECK (requester_id <> target_id)`, `idx_follow_requests_target_cursor (target_id, created_at DESC, id DESC)`, `idx_follow_requests_requester_cursor (requester_id, created_at DESC, id DESC)`.
- **RLS (`TO authenticated`):** `SELECT` / `DELETE` active caller where `(requester_id = uid OR target_id = uid)`; `INSERT` active non-blocked requester targeting active private profile (with no existing `follows` edge); **`UPDATE` Denied** (`authenticated` has `SELECT, INSERT, DELETE` only; accept/reject runs through `public.respond_follow_request(p_request_id, p_action)`).

#### `public.blocks` `[MVP — Implemented Phase 3]`
- **Columns:** `id` (`uuid` PK), `blocker_id`, `blocked_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `created_at`.
- **Constraints & Indexes:** `UNIQUE (blocker_id, blocked_id)`, `CHECK (blocker_id <> blocked_id)`, `idx_blocks_blocker_cursor (blocker_id, created_at DESC, id DESC)`, `idx_blocks_blocked_blocker (blocked_id, blocker_id)`.
- **Side Effects:** `AFTER INSERT` trigger (`trg_blocks_cleanup_relationships`) + `public.block_user` RPC atomically delete mutual `follows` and `follow_requests` in both directions, syncing follower/following counters.
- **RLS (`TO authenticated`):** `SELECT`/`INSERT`/`DELETE` by active caller where `blocker_id = (select auth.uid())` only.

---

### 4.3 Posts, Normalized Media, Reels & Interactions

#### `public.posts` `[MVP — Phase 4 Local Migration Prepared, Not Yet Applied]`
- **Columns:**
  - `id` (`uuid` PK), `user_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `media_type` (`text` NOT NULL `CHECK (media_type IN ('image','carousel'))` in Phase 4 — widened for `'video'` in Phase 5+ if video posts are added), `caption` (`text` NOT NULL default `''` `CHECK (char_length(caption) <= 2200)`), `location` (`text` nullable `CHECK (location IS NULL OR char_length(location) <= 100)`), `client_upload_id` (`uuid` nullable), `likes_count`, `comments_count`, `shares_count` (`integer` NOT NULL default `0` `CHECK (>= 0)`), `comments_disabled` (`boolean` NOT NULL default `false`), `status` (`text` NOT NULL default `'active'` `CHECK (status IN ('active','removed_by_admin','deleted_by_user'))`), `created_at`, `updated_at`.
- **Constraints & Indexes:** `UNIQUE (user_id, client_upload_id) WHERE client_upload_id IS NOT NULL`; `idx_posts_feed_cursor (created_at DESC, id DESC) WHERE status = 'active'`; `idx_posts_user_cursor (user_id, created_at DESC, id DESC) WHERE status = 'active'`.
- **Triggers:** Maintains `profiles.posts_count` (`trg_posts_sync_count`) and `#hashtags` extraction + `usage_count` (`trg_posts_sync_hashtags`). *(`@mention` notifications arrive in Phase 9.)*
- **Column Locks & RLS (`TO authenticated`):** `GRANT UPDATE (caption, location, comments_disabled)`; `SELECT` active caller + viewable active post or active Admin; `INSERT` via `create_photo_post` RPC only (direct client `INSERT` denied); `UPDATE` owner+active; `DELETE` denied (use `soft_delete_content`).

#### `public.post_media` `[MVP — Phase 4 Local Migration Prepared, Not Yet Applied]`
- **Columns:**
  - `id` (`uuid` PK), `post_id` (`uuid` NOT NULL FK → `public.posts(id) ON DELETE CASCADE`), `sort_order` (`smallint` NOT NULL `CHECK (sort_order >= 0 AND sort_order < 5)` — matching **5 photos/carousel `DEC-03`**), `media_type` (`text` NOT NULL default `'image'` `CHECK (media_type = 'image')` in Phase 4 — widened to `'video'` in Phase 5), `storage_bucket` (`text` NOT NULL `CHECK (storage_bucket IN ('public-posts','private-posts'))`), `object_path` (`text` NOT NULL, owner+post UUID regex checked), `thumbnail_bucket` (`text` nullable `CHECK (thumbnail_bucket IS NULL OR thumbnail_bucket IN ('public-thumbnails','private-thumbnails'))`, privacy-synced with `storage_bucket`), `thumbnail_path` (`text` nullable, owner+post `_thumb_` WebP regex checked), `mime_type` (`text` NOT NULL `CHECK (mime_type IN ('image/jpeg','image/png','image/webp'))`), `byte_size` (`bigint` NOT NULL `CHECK (byte_size > 0 AND byte_size <= 31457280)`), `width` (`integer` NOT NULL `CHECK (width > 0 AND width <= 12000)`), `height` (`integer` NOT NULL `CHECK (height > 0 AND height <= 12000)`), `upload_status` (`text` NOT NULL default `'uploaded'` `CHECK (upload_status IN ('pending','uploaded','failed'))`), `processing_status` (`text` NOT NULL default `'ready'` `CHECK (processing_status IN ('none','processing','ready','failed'))`), `created_at`.
- **Constraints & Indexes:** `UNIQUE (post_id, sort_order)`, `idx_post_media_post (post_id, sort_order ASC)`.
- **RLS (`TO authenticated`):** `SELECT` if active caller & parent `posts` visible (or active Admin); **direct client `INSERT`/`UPDATE`/`DELETE` denied** (created solely via `create_photo_post` after server-side Storage metadata verification; migrated via `sync-account-media-privacy` `service_role`).

#### `public.audio_tracks` `[MVP]`
- **Columns:**
  - `id` (`uuid` PK), `title` (`text` NOT NULL `CHECK (char_length(title) BETWEEN 1 AND 120)`), `artist` (`text` NOT NULL `CHECK (char_length(artist) BETWEEN 1 AND 120)`), `storage_bucket` (`text` NOT NULL default `'audio-assets'` `CHECK (storage_bucket = 'audio-assets')`), `object_path` (`text` NOT NULL), `cover_path` (`text` nullable), `mime_type` (`text` NOT NULL), `byte_size` (`bigint` NOT NULL `CHECK (byte_size > 0)`), `duration_seconds` (`numeric(5,2)` NOT NULL `CHECK (duration_seconds > 0)`), `license_type` (`text` NOT NULL default `'royalty_free'`), `attribution_text` (`text` nullable `CHECK (attribution_text IS NULL OR char_length(attribution_text) <= 300)`), `usage_count` (`bigint` NOT NULL default `0` `CHECK (usage_count >= 0)`), `is_active` (`boolean` NOT NULL default `true`), `moderation_reason` (`text` nullable), `created_at`, `updated_at`.
- **Indexes:** `idx_audio_tracks_active (usage_count DESC) WHERE is_active = true`.
- **RLS (`TO authenticated`):** `SELECT` active or Admin; `INSERT/UPDATE/DELETE` Admin/`service_role` only.

#### `public.reels` `[MVP]`
- **Columns:**
  - `id` (`uuid` PK), `user_id` (`uuid` NOT NULL FK → `public.profiles(id) ON DELETE CASCADE`), `storage_bucket` (`text` NOT NULL `CHECK (storage_bucket IN ('public-reels','private-reels'))`), `object_path` (`text` NOT NULL), `thumbnail_bucket` (`text` NOT NULL `CHECK (thumbnail_bucket IN ('public-thumbnails','private-thumbnails'))`), `thumbnail_path` (`text` NOT NULL), `mime_type` (`text` NOT NULL), `byte_size` (`bigint` NOT NULL `CHECK (byte_size > 0 AND byte_size <= 52428800)`), `width` (`integer` nullable), `height` (`integer` nullable), `duration_seconds` (`numeric(5,2)` NOT NULL `CHECK (duration_seconds > 0 AND duration_seconds <= 180)`), `aspect_ratio` (`text` NOT NULL default `'9:16'`), `caption` (`text` NOT NULL default `''` `CHECK (char_length(caption) <= 2200)`), `audio_track_id` (`uuid` nullable FK → `public.audio_tracks(id) ON DELETE SET NULL`), `audio_title` (`text` NOT NULL default `'Original Audio'`), `edit_metadata` (`jsonb` NOT NULL default `'{}'::jsonb`), `upload_status` (`text` NOT NULL default `'uploaded'` `CHECK (upload_status IN ('pending','uploaded','failed'))`), `processing_status` (`text` NOT NULL default `'ready'` `CHECK (processing_status IN ('none','processing','ready','failed'))`), `error_message` (`text` nullable), `client_upload_id` (`uuid` nullable), `views_count` (`bigint` default `0` `CHECK (>= 0)`), `likes_count`, `comments_count`, `shares_count`, `saves_count` (`integer` default `0` `CHECK (>= 0)`), `comments_disabled` (`boolean` default `false`), `status` (`text` default `'active'` `CHECK (status IN ('active','removed_by_admin','deleted_by_user'))`), `created_at`, `updated_at`.
- **Constraints & Indexes:** `UNIQUE (user_id, client_upload_id) WHERE client_upload_id IS NOT NULL`; `idx_reels_user_cursor (user_id, created_at DESC, id DESC) WHERE status = 'active'`; `idx_reels_feed_cursor (created_at DESC, id DESC) WHERE status = 'active'`; `idx_reels_trending (views_count DESC, likes_count DESC, created_at DESC, id DESC) WHERE status = 'active'`.
- **Column Locks, Triggers & RLS (`TO authenticated`):** `GRANT UPDATE (caption, comments_disabled)`; maintains `profiles.reels_count`, `audio_tracks.usage_count`, `#hashtags`, and `@mentions`; enforces daily upload quotas (`20 Reels/day`, `500 MB/day`) via publish RPC/trigger.

#### `public.post_likes` `[MVP]`, `public.reel_likes` `[MVP]`, `public.comment_likes` `[MVP]`, `public.saved_posts` `[MVP]`, `public.saved_reels` `[MVP]`
- Standard unique-pair junction tables (`UNIQUE (item_id, user_id)`), trigger-maintained counters (`likes_count`, `saves_count`), owner-only bookmark RLS, and visibility-gated interaction RLS (`TO authenticated`).

#### `public.reel_views` `[MVP]`
- **Columns:** `id` (`uuid` PK), `reel_id` (`uuid` FK → `public.reels(id) ON DELETE CASCADE`), `viewer_id` (`uuid` FK → `public.profiles(id) ON DELETE CASCADE`), `viewed_date` (`date` default `(now() AT TIME ZONE 'UTC')::date`), `created_at`.
- **Constraints & Indexes:** `UNIQUE (reel_id, viewer_id, viewed_date)`, `idx_reel_views_rate (viewer_id, created_at DESC)`.
- **Security (`DEC-12`):** Direct `INSERT/UPDATE/DELETE` denied; written solely by `public.record_reel_view(p_reel_id)` RPC, which **excludes creator self-views**, checks `can_view_user_content`, enforces `120/min` atomic rate limit, and increments `reels.views_count` only `IF FOUND`.

#### `public.comments` `[MVP]`
- **Columns:** `id` PK, `user_id` FK→`profiles`, `target_type` (`'post'|'reel'`), `post_id` FK→`posts`, `reel_id` FK→`reels`, `parent_id` FK→`comments`, `body` (`1..1000` chars), `likes_count >= 0`, `status` (`'active'|'removed_by_admin'|'deleted_by_user'`), `created_at`, `updated_at`.
- **Integrity (`BEFORE INSERT` Trigger):** Enforces active visible parent post/reel (`comments_disabled = false`), max 1-level replies (`parent.parent_id IS NULL`), `parent.status = 'active'`, matching `(target_type, post_id, reel_id)`, and `30/min` rate limit; `AFTER INSERT` extracts `@mentions`.

---

### 4.4 Hashtags, `@mentions`, Stories, Messaging, Notifications & Admin

#### `public.hashtags` `[MVP]`, `public.post_hashtags` `[MVP]`, `public.reel_hashtags` `[MVP]`
- Lowercase normalized `tag` (`^[a-z0-9_]{1,50}$`), `idx_hashtags_tag_trgm`, trigger-synced from `posts`/`reels` captions, atomic `usage_count` triggers.

#### `public.stories` `[MVP]`, `public.story_views` `[MVP]`, `public.story_reactions` `[MVP]`, `public.story_highlights` `[Future]`
- `stories` stores `storage_bucket` (`'stories'`), `object_path`, `thumbnail_path`, `mime_type`, `byte_size`, `duration_seconds`, `upload_status`, `expires_at` (`now() + interval '24 hours'`), `is_archived`, `status`.
- Normal feeds/RLS filter `status = 'active' AND expires_at > now()`; owner archive visible where `is_archived = true`; hourly `pg_cron` cleans expired unarchived Storage files & rows.

#### `public.conversations` `[MVP]`, `public.conversation_members` `[MVP]`, `public.messages` `[MVP]`, `public.message_reactions` `[MVP]`
- `conversations`: `is_group`, `direct_key` (`UNIQUE` partial), `last_message_id`, `last_message_at`. Created exclusively by advisory-locked `public.get_or_create_direct_conversation(p_other_user_id)` ensuring 2 distinct active non-blocked members.
- `conversation_members`: `GRANT UPDATE (is_muted)` only; `unread_count` & `last_read_at` controlled by `messages` trigger and `public.mark_conversation_read(p_conversation_id)`.
- `messages`: adds **`client_msg_id`** (`UNIQUE (conversation_id, sender_id, client_msg_id) WHERE client_msg_id IS NOT NULL`), **`shared_post_id`** (`uuid` nullable FK → `public.posts(id) ON DELETE SET NULL`), **`shared_reel_id`** (`uuid` nullable FK → `public.reels(id) ON DELETE SET NULL`), `message_type` (`'text'|'image'|'reel_share'|'post_share'|'story_reply'`), attachment metadata (`storage_bucket` `'chat-attachments'`, `object_path`, `mime_type`, `byte_size`, `media_width`, `media_height`), `reply_to_message_id`, `is_deleted`. `BEFORE INSERT` validates `object_path` prefix `conversation_id || '/' || sender_id || '/'`, no mutual block, and `60/min` rate limit. Unsend via `public.unsend_message`.
- `realtime.messages` RLS locks `conversation:{id}` typing/presence topics to `private.is_conversation_member()`.

#### `public.notifications` `[MVP]` & `public.user_push_tokens` `[MVP Schema / Phase 12 Active]`
- `notifications`: `dedupe_key` (`UNIQUE (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL`), `GRANT UPDATE (is_read)`. Populated by triggers on follows, requests, likes, comments, `@mentions` (extracting valid active non-blocked usernames from captions/comments), and messages.
- `user_push_tokens`: `id`, `user_id` FK→`profiles`, `token` (`UNIQUE`), `platform` (`'android'|'ios'|'web'`), `device_id`, `is_active`, `created_at`, `updated_at`; owner-only RLS + `public.upsert_push_token`.

#### `public.reports` `[MVP]`, `public.moderation_logs` `[MVP]`, `public.platform_settings` `[MVP]`
- `reports`: `UNIQUE (reporter_id, target_type, target_id) WHERE status IN ('pending','under_review')`, `10/day` rate limit, polymorphic target-existence `BEFORE INSERT` trigger.
- `moderation_logs`:
  - `admin_id` (`uuid`, **nullable**, FK → `public.profiles(id) ON DELETE SET NULL`) — **`DEC-12`**
  - `actor_snapshot` (`jsonb`, NOT NULL) — immutable `{ "admin_id": "...", "username": "...", "role": "admin" }` captured at insert time so historical audit records remain readable even if an ex-Admin deletes their account!
  - `action` includes `'demote_admin'`, `'delete_account'`, `'sync_privacy_migration'`, plus user/content/report/setting moderation actions.
  - Append-only (`REVOKE INSERT, UPDATE, DELETE` + `BEFORE UPDATE OR DELETE` exception trigger).
- `platform_settings`: seeded with DEC-10 defaults (`max_reel_seconds: 60`, `max_reel_mb: 50`, `max_post_images: 5`, `daily_reel_limit: 20`, `daily_upload_mb_limit: 500`, `rate_limit_comments_per_min: 30`, `rate_limit_reports_per_day: 10`, `rate_limit_messages_per_min: 60`, `rate_limit_reel_views_per_min: 120`).

---

## 5. Table-by-Table RLS Summary Matrix

*(App is auth-gated: `anon` has zero access to `public` tables/RPCs.)*

| Table | Scope | Client `SELECT` | Client `INSERT` | Client `UPDATE` | Client `DELETE` |
| :--- | :---: | :--- | :--- | :--- | :--- |
| `profiles` | MVP | Active + not blocked, Self, Admin | Self | Self (profile cols only) | No (`delete-account` EF) |
| `user_roles` | MVP | Self or Admin | No | No | No |
| `private.rate_limits` | MVP *(Local Migration 10)* | No | No | No | No |
| `media_privacy_migrations` | MVP *(Local Migration 10)* | Active Owner or Admin | No (EF/Trigger) | No (EF) | No |
| `media_privacy_cleanup_items` | MVP *(Local Migration 10)* | Active Owner or Admin | No (EF) | No (EF) | No |
| `follows` | MVP | Self or viewable target | Active → public profile | No | Follower or Following |
| `follow_requests` | MVP | Requester or Target | Active → private profile | **No (RPC only)** | Requester or Target |
| `blocks` | MVP | Blocker only | Blocker only | No | Blocker only |
| `posts` / `reels` | MVP | Active + viewable, or Admin | Owner + active | Owner (`caption`/`comments_disabled`) | **No (Soft-delete RPC)** |
| `post_media` | MVP | Parent post visible | Owner of parent post | No | No |
| `audio_tracks` | MVP | Active or Admin | Admin/`service_role` | Admin/`service_role` | Admin/`service_role` |
| `post_likes`/`reel_likes`/`comment_likes` | MVP | Parent visible | Self on visible active item | No | Owner |
| `reel_views` | MVP | Viewer or Admin | **No (RPC only)** | No | No |
| `comments` | MVP | Active + visible + not blocked, Admin | Self + depth/target trigger | Owner (`body`) | **No (Soft-delete RPC)** |
| `saved_posts` / `saved_reels` | MVP | Owner only | Self on visible active item | No | Owner only |
| `hashtags` / `*_hashtags` | MVP | Authenticated / Parent visible | **No (Trigger only)** | No | No |
| `stories` | MVP | Non-expired viewable, Owner archive, Admin | Owner + active | Owner (`is_archived`) | **No (RPC / Cron)** |
| `story_views` / `story_reactions` | MVP | Story owner or Self | Self on non-expired viewable | No | Reactor |
| `conversations` / `conversation_members` | MVP | Member only | **No (RPC only)** | `is_muted` only | No |
| `messages` | MVP | Member only | Active non-blocked member | **No (`unsend_message` RPC)** | No |
| `message_reactions` | MVP | Member of conversation | Active member | No | Owner |
| `notifications` | MVP | Recipient only | **No (Trigger/RPC)** | Recipient (`is_read`) | No |
| `user_push_tokens` | MVP* | Owner only | Owner / RPC | Owner / RPC | Owner only |
| `reports` | MVP | Reporter or Admin | Active reporter + valid target | **No (Admin RPC)** | No |
| `moderation_logs` | MVP | Admin only | **No (Admin RPC)** | **No (Immutable)** | **No (Immutable)** |
| `platform_settings` | MVP | Authenticated | No | **No (Admin RPC)** | No |
| `story_highlights` / `items` | **Future** | Deferred | Deferred | Deferred | Deferred |

---

## 6. Storage Bucket & Policy Matrix (Matches `STORAGE_AND_MEDIA_PLAN.md` 1:1)

| Bucket | Public? | Max Size | Allowed MIME Types | Object Path Convention | Signed URL? |
| :--- | :---: | :---: | :--- | :--- | :---: |
| **`avatars`** | Yes | 2 MB | `image/jpeg`, `image/png`, `image/webp` | `{user_id}/{uuid}.webp` *(upsert allowed)* | No |
| **`public-posts`** | Yes | 30 MB | `image/jpeg`, `image/png`, `image/webp`, `video/mp4` | `{user_id}/{post_id}/{uuid}.{ext}` | No |
| **`public-reels`** | Yes | 50 MB | `video/mp4`, `video/webm` | `{user_id}/{reel_id}/{uuid}.{ext}` | No |
| **`public-thumbnails`** | Yes | 1 MB | `image/jpeg`, `image/webp` | `{user_id}/{parent_id}_thumb_{uuid}.webp` | No |
| **`audio-assets`** | Yes | 10 MB | `audio/mpeg`, `audio/mp4`, `audio/aac` | `tracks/{track_id}/{uuid}.{ext}` | No |
| **`private-posts`** | No | 30 MB | `image/jpeg`, `image/png`, `image/webp`, `video/mp4` | `{user_id}/{post_id}/{uuid}.{ext}` | **Yes (60m)** |
| **`private-reels`** | No | 50 MB | `video/mp4`, `video/webm` | `{user_id}/{reel_id}/{uuid}.{ext}` | **Yes (60m)** |
| **`private-thumbnails`** | No | 1 MB | `image/jpeg`, `image/webp` | `{user_id}/{parent_id}_thumb_{uuid}.webp` | **Yes (60m)** |
| **`stories`** | No | 20 MB | `image/jpeg`, `image/png`, `image/webp`, `video/mp4` | `{user_id}/{story_id}/{uuid}.{ext}` | **Yes (60m)** |
| **`chat-attachments`** | No | 5 MB | `image/jpeg`, `image/png`, `image/webp` | `{conversation_id}/{user_id}/{uuid}.{ext}` | **Yes (15m)** |

---

## 7. Complete Catalog of Database RPCs

| RPC Function | Security (`SET search_path = ''`) | Caller | Purpose |
| :--- | :--- | :--- | :--- |
| `public.is_username_available` | `SECURITY DEFINER` | `authenticated` | Validates username regex/reserved list and checks case-insensitive uniqueness excluding caller (`id <> auth.uid()`). |
| `public.deactivate_own_account` | `SECURITY DEFINER` | `authenticated` | Sets caller's `profiles.account_status` from `'active'` to `'deactivated'`. |
| `public.reactivate_own_account` | `SECURITY DEFINER` | `authenticated` | Sets caller's `profiles.account_status` from `'deactivated'` back to `'active'` (suspended accounts denied). |
| `private.can_upload_avatar` | `SECURITY DEFINER` | `authenticated` *(Storage RLS)* | Allows avatar upload during onboarding (before `profiles` row exists) or for `'active'` users; blocks suspended/deactivated users. |
| `private.is_blocked_between` | `SECURITY DEFINER` | `authenticated` *(RLS only)* | Symmetric block check with unconditional `(select auth.uid())` caller binding and fail-closed `NULL` checks. |
| `private.can_view_user_content` | `SECURITY DEFINER` | `authenticated` *(RLS only)* | Checks active caller, self/accepted-follow/public-owner visibility, zero mutual blocks, and active-admin branch with `(select auth.uid())` caller binding. |
| `public.respond_follow_request` | `SECURITY DEFINER` | `authenticated` | Atomically accepts or rejects a pending follow request (`'accept'` / `'reject'`), inserting into `follows` on accept and rolling back cleanly on failure. |
| `public.block_user` | `SECURITY INVOKER` | `authenticated` | Inserts into `blocks` (`ON CONFLICT DO NOTHING`) for `auth.uid()`; `trg_blocks_cleanup_relationships` removes mutual `follows` & `follow_requests`. |
| `public.get_my_blocked_users` | `SECURITY DEFINER` | `authenticated` | Keyset-paginated (`p_limit` capped at `30`, paired `(created_at, id)` cursor) blocked-user lookup reading `blocks` + safe profile fields for `auth.uid()`. |
| `public.search_profiles` | `SECURITY INVOKER` | `authenticated` | Active-user prefix/contains search with escaped `!`/`%`/`_` `LIKE ... ESCAPE '!'` patterns, inheriting `profiles_select_policy` block & status filtering. |
| `public.get_or_create_direct_conversation` | `SECURITY DEFINER` | `authenticated` | Advisory-locked `direct_key` upsert; creates 2 distinct active non-blocked members. |
| `public.mark_conversation_read` | `SECURITY DEFINER` | `authenticated` | Verifies membership; sets `last_read_at = now()` and `unread_count = 0`. |
| `public.unsend_message` | `SECURITY DEFINER` | `authenticated` | Verifies sender; tombstones message (`is_deleted = true`), returns `object_path` for cleanup. |
| `public.record_reel_view` | `SECURITY DEFINER` | `authenticated` | Excludes creator self-views (`DEC-12`), enforces `120/min` rate limit, daily `reel_views` dedup, increments `views_count` if new. |
| `public.record_content_share` | `SECURITY DEFINER` | `authenticated` | Verifies visibility & rate limit; increments `shares_count` on `posts` or `reels`. |
| `public.soft_delete_content` | `SECURITY DEFINER` *(Local Migration 13)* | `authenticated` | Verifies active caller & ownership; transitions `'post'`/`'comment'` (plus active child replies) to `'deleted_by_user'` and returns post media paths for cleanup. |
| `public.create_photo_post` | `SECURITY DEFINER` *(Local Migration 13)* | `authenticated` | Locks `public.profiles(id) FOR UPDATE` first (matching privacy transition lock order), validates active user, authoritative `is_private` bucket match, active migration absence (`pending`/`processing`/`cleanup_pending`), `1–5` items, and `storage.objects` existence/MIME/size metadata before inserting `posts` + `post_media` idempotently. |
| `public.get_home_feed` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Keyset-paginated (`(created_at, id)` DESC) active posts (own + followed) with aggregated `post_media` & viewer flags. |
| `public.get_profile_posts` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Keyset-paginated active posts for a profile respecting `can_view_user_content`. |
| `public.get_saved_posts` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Owner-only keyset-paginated saved posts re-enforcing active post & creator visibility on every read. |
| `public.get_post_detail` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Single active post detail with aggregated `post_media` & viewer flags respecting visibility rules. |
| `public.get_post_comments` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Keyset-paginated (`(created_at, id)` ASC) top-level comments (`replies_count`) or 1-level replies respecting blocks. |
| `public.get_suggested_accounts` | `SECURITY INVOKER` *(Local Migration 13)* | `authenticated` | Active discoverable accounts excluding self, blocked in either direction, followed accounts, and outgoing requests. |
| `private.can_view_post_storage_object` | `SECURITY DEFINER` *(Local Migration 12)* | `authenticated` *(Storage RLS)* | Caller-bound active check + active parent post check for `private-posts` & `private-thumbnails` Signed URL `SELECT` RLS. |
| `private.can_upload_post_media` | `SECURITY DEFINER` *(Local Migration 12)* | `authenticated` *(Storage RLS)* | Enforces active caller ownership, path regex, and strict `profiles.is_private` bucket matching (`public-*` only when `is_private = false`, `private-*` only when `is_private = true`). |
| `private.check_rate_limit` | `SECURITY DEFINER` *(Local Migration 10)* | Internal triggers/RPCs only | Atomic UTC minute/day counter in `private.rate_limits` returning `allowed`, `count`, and `retry_after_seconds`. |
| `private.cleanup_expired_rate_limits` | `SECURITY DEFINER` *(Local Migration 10)* | `service_role` only *(Phase 7 `pg_cron`)* | Bounded batch pruning of `private.rate_limits` enforcing `>= 48 hours` minimum retention. |
| `public.get_reels_feed` | `SECURITY INVOKER` | `authenticated` | Keyset-paginated active Reels (`following` or `trending`) respecting privacy & blocks. |
| `public.get_story_tray` | `SECURITY INVOKER` | `authenticated` | Active non-expired stories ordered unviewed-first. |
| `public.get_admin_dashboard_metrics` | `SECURITY DEFINER` | `authenticated` *(asserts `is_admin`)* | Returns platform KPIs strictly after verifying `private.is_admin((select auth.uid()))`. |
| `private.admin_moderate_action` | `SECURITY DEFINER` | `service_role` only | Atomically applies moderation (`suspend_user`, `remove_*`, `restore_*`, `update_setting`), resolves `reports`, and writes immutable `moderation_logs` with `actor_snapshot`. |
| `private.admin_demote_admin` | `SECURITY DEFINER` | `service_role` only | Demotes an active Admin to `'user'` before permanent deletion is allowed, writing `moderation_logs` (`'demote_admin'`). |
