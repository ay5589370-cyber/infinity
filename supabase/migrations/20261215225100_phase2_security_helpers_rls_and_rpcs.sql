-- Phase 2 Migration 2: Private Security Helpers, RLS, Column Locks, Signup Trigger & Lifecycle RPCs
-- Target: infinity-staging ONLY

CREATE OR REPLACE FUNCTION private.is_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_uid IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.user_roles ur
      WHERE ur.user_id = p_uid
        AND ur.role = 'admin'
    )
  END;
$$;

ALTER FUNCTION private.is_admin(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_admin(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.is_active_user(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_uid IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = p_uid
        AND p.account_status = 'active'
    )
  END;
$$;

ALTER FUNCTION private.is_active_user(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_active_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_active_user(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_upload_avatar(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_uid IS NULL THEN false
    ELSE NOT EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = p_uid
        AND p.account_status <> 'active'
    )
  END;
$$;

ALTER FUNCTION private.can_upload_avatar(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_upload_avatar(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.can_upload_avatar(uuid) TO authenticated;

-- Signup trigger: strictly enforces 'user' role for every new auth.users signup
CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user')
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.handle_new_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.handle_new_user() FROM PUBLIC;

CREATE OR REPLACE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.handle_new_user();

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM authenticated, anon;
REVOKE INSERT, UPDATE, DELETE ON public.platform_settings FROM authenticated, anon;
REVOKE ALL ON public.profiles FROM anon;

REVOKE UPDATE ON public.profiles FROM authenticated;
GRANT UPDATE (
  username,
  full_name,
  bio,
  avatar_path,
  website,
  is_private,
  show_activity_status,
  last_seen_at
) ON public.profiles TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_select_policy'
  ) THEN
    CREATE POLICY profiles_select_policy
      ON public.profiles
      FOR SELECT
      TO authenticated
      USING (
        id = (select auth.uid())
        OR account_status = 'active'
        OR private.is_admin((select auth.uid()))
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_insert_policy'
  ) THEN
    CREATE POLICY profiles_insert_policy
      ON public.profiles
      FOR INSERT
      TO authenticated
      WITH CHECK (
        id = (select auth.uid())
        AND account_status = 'active'
        AND is_verified = false
        AND followers_count = 0
        AND following_count = 0
        AND posts_count = 0
        AND reels_count = 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'profiles_update_policy'
  ) THEN
    CREATE POLICY profiles_update_policy
      ON public.profiles
      FOR UPDATE
      TO authenticated
      USING (
        id = (select auth.uid())
        AND account_status = 'active'
      )
      WITH CHECK (
        id = (select auth.uid())
        AND account_status = 'active'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'user_roles' AND policyname = 'user_roles_select_policy'
  ) THEN
    CREATE POLICY user_roles_select_policy
      ON public.user_roles
      FOR SELECT
      TO authenticated
      USING (
        user_id = (select auth.uid())
        OR private.is_admin((select auth.uid()))
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'platform_settings' AND policyname = 'platform_settings_select_policy'
  ) THEN
    CREATE POLICY platform_settings_select_policy
      ON public.platform_settings
      FOR SELECT
      TO authenticated
      USING (true);
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.is_username_available(p_username text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean text := pg_catalog.btrim(coalesce(p_username, ''));
BEGIN
  IF (select auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF v_clean !~ '^[a-zA-Z0-9._]{3,30}$' THEN
    RETURN false;
  END IF;

  IF pg_catalog.lower(v_clean) IN (
    'admin', 'support', 'reels', 'explore', 'api', 'settings',
    'messages', 'profile', 'create', 'suspended', 'unauthorized',
    'login', 'signup', 'onboarding', 'notifications'
  ) THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE pg_catalog.lower(p.username) = pg_catalog.lower(v_clean)
      AND p.id <> (select auth.uid())
  );
END;
$$;

ALTER FUNCTION public.is_username_available(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_username_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_username_available(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.deactivate_own_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.profiles
  SET account_status = 'deactivated',
      updated_at = pg_catalog.now()
  WHERE id = v_uid
    AND account_status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account cannot be deactivated in its current state';
  END IF;
END;
$$;

ALTER FUNCTION public.deactivate_own_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deactivate_own_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.deactivate_own_account() TO authenticated;

CREATE OR REPLACE FUNCTION public.reactivate_own_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.profiles
  SET account_status = 'active',
      updated_at = pg_catalog.now()
  WHERE id = v_uid
    AND account_status = 'deactivated';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account cannot be reactivated';
  END IF;
END;
$$;

ALTER FUNCTION public.reactivate_own_account() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reactivate_own_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reactivate_own_account() TO authenticated;
