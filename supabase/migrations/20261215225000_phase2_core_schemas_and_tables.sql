-- Phase 2 Migration 1: Extensions, Private Schema, Profiles, User Roles & Platform Settings
-- Target: infinity-staging ONLY

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.set_updated_at() OWNER TO postgres;

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NOT NULL,
  full_name text NOT NULL DEFAULT '',
  bio text NOT NULL DEFAULT '',
  avatar_bucket text NOT NULL DEFAULT 'avatars',
  avatar_path text,
  website text,
  is_private boolean NOT NULL DEFAULT false,
  privacy_sync_status text NOT NULL DEFAULT 'idle',
  account_status text NOT NULL DEFAULT 'active',
  auth_sync_status text NOT NULL DEFAULT 'synced',
  show_activity_status boolean NOT NULL DEFAULT true,
  followers_count integer NOT NULL DEFAULT 0,
  following_count integer NOT NULL DEFAULT 0,
  posts_count integer NOT NULL DEFAULT 0,
  reels_count integer NOT NULL DEFAULT 0,
  is_verified boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT profiles_username_format CHECK (
    username ~ '^[a-zA-Z0-9._]{3,30}$'
    AND lower(username) NOT IN (
      'admin', 'support', 'reels', 'explore', 'api', 'settings',
      'messages', 'profile', 'create', 'suspended', 'unauthorized',
      'login', 'signup', 'onboarding', 'notifications'
    )
  ),
  CONSTRAINT profiles_full_name_len CHECK (char_length(full_name) <= 60),
  CONSTRAINT profiles_bio_len CHECK (char_length(bio) <= 160),
  CONSTRAINT profiles_website_len CHECK (website IS NULL OR char_length(website) <= 200),
  CONSTRAINT profiles_avatar_bucket_chk CHECK (avatar_bucket = 'avatars'),
  CONSTRAINT profiles_privacy_sync_chk CHECK (
    privacy_sync_status IN ('idle', 'migrating_to_private', 'migrating_to_public', 'failed')
  ),
  CONSTRAINT profiles_account_status_chk CHECK (
    account_status IN ('active', 'suspended', 'deactivated')
  ),
  CONSTRAINT profiles_auth_sync_chk CHECK (
    auth_sync_status IN ('synced', 'pending_ban', 'pending_unban', 'failed')
  ),
  CONSTRAINT profiles_followers_non_neg CHECK (followers_count >= 0),
  CONSTRAINT profiles_following_non_neg CHECK (following_count >= 0),
  CONSTRAINT profiles_posts_non_neg CHECK (posts_count >= 0),
  CONSTRAINT profiles_reels_non_neg CHECK (reels_count >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_uidx
  ON public.profiles (lower(username));

CREATE INDEX IF NOT EXISTS idx_profiles_username_trgm
  ON public.profiles USING gin (lower(username) extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_fullname_trgm
  ON public.profiles USING gin (lower(full_name) extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_profiles_active_created
  ON public.profiles (created_at DESC)
  WHERE account_status = 'active';

CREATE OR REPLACE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'user',
  assigned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT user_roles_role_chk CHECK (role IN ('user', 'admin'))
);

CREATE INDEX IF NOT EXISTS idx_user_roles_admin
  ON public.user_roles (user_id)
  WHERE role = 'admin';

CREATE OR REPLACE TRIGGER trg_user_roles_updated_at
  BEFORE UPDATE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  description text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE OR REPLACE TRIGGER trg_platform_settings_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.platform_settings (key, value, description)
VALUES
  ('max_reel_seconds', '60'::jsonb, 'Maximum Reel duration in seconds (DEC-03)'),
  ('max_reel_mb', '50'::jsonb, 'Maximum Reel file size in MB (DEC-03)'),
  ('max_post_images', '5'::jsonb, 'Maximum images per carousel post (DEC-03)'),
  ('daily_reel_limit', '20'::jsonb, 'Maximum Reels published per user per day (DEC-10)'),
  ('daily_upload_mb_limit', '500'::jsonb, 'Maximum media upload MB per user per day (DEC-10)'),
  ('rate_limit_comments_per_min', '30'::jsonb, 'Maximum comments per user per minute (DEC-10)'),
  ('rate_limit_reports_per_day', '10'::jsonb, 'Maximum abuse reports per user per day (DEC-10)'),
  ('rate_limit_messages_per_min', '60'::jsonb, 'Maximum chat messages per user per minute (DEC-10)'),
  ('rate_limit_reel_views_per_min', '120'::jsonb, 'Maximum reel view recordings per user per minute (DEC-10)'),
  ('signups_enabled', 'true'::jsonb, 'Controls whether new user registrations are accepted')
ON CONFLICT (key) DO NOTHING;
