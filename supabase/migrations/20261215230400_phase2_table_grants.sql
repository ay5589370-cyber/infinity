-- Phase 2 Migration 5: Explicit Table & Column Privileges for Authenticated & Service Role
-- Target: infinity-staging ONLY

-- Ensure clean baseline privileges on Phase 2 tables
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_roles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;

-- public.profiles: authenticated can SELECT (via RLS), INSERT safe onboarding columns, UPDATE safe profile columns
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT INSERT (
  id,
  username,
  full_name,
  bio,
  avatar_path,
  website,
  is_private,
  show_activity_status
) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (
  username,
  full_name,
  bio,
  avatar_path,
  website,
  is_private,
  show_activity_status,
  last_seen_at
) ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

-- public.user_roles: authenticated can SELECT own row via RLS; writes restricted to service_role/postgres
GRANT SELECT ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;

-- public.platform_settings: authenticated can SELECT limits/config; writes restricted to service_role/postgres
GRANT SELECT ON TABLE public.platform_settings TO authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;
