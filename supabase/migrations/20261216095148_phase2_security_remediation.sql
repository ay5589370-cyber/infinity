-- Phase 2 Migration 6: Security Remediation
-- - Tighten profiles_select_policy so cross-user reads require an active caller
-- - Restrict authenticated SELECT on auth_sync_status, privacy_sync_status, last_seen_at
-- - Enforce owner folder + safe filename/extension CHECK on profiles.avatar_path
-- Target: infinity-staging ONLY

-- 1. Restrict cross-user profile reads to active callers (preserves own-row reads & Admin visibility)
ALTER POLICY profiles_select_policy
  ON public.profiles
  USING (
    id = (select auth.uid())
    OR (
      account_status = 'active'
      AND private.is_active_user((select auth.uid()))
    )
    OR private.is_admin((select auth.uid()))
  );

-- 2. Replace broad SELECT with explicit safe column-level SELECT for authenticated
--    Excluded columns (3 of 20): auth_sync_status, privacy_sync_status, last_seen_at
--    Preserves existing INSERT (8 cols) and UPDATE (8 cols) grants and service_role ALL.
REVOKE SELECT ON TABLE public.profiles FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  username,
  full_name,
  bio,
  avatar_bucket,
  avatar_path,
  website,
  is_private,
  account_status,
  show_activity_status,
  followers_count,
  following_count,
  posts_count,
  reels_count,
  is_verified,
  created_at,
  updated_at
) ON TABLE public.profiles TO authenticated;

GRANT ALL ON TABLE public.profiles TO service_role;

-- 3. Enforce avatar_path owner folder and safe filename/extension
--    Matches uploadAvatar(): {user_id}/{uuid}.{jpg|jpeg|png|webp} (including Date.now() fallback)
--    Raises an exception if the constraint name already exists rather than silently skipping.
DO $$
DECLARE
  v_existing_def text;
BEGIN
  SELECT pg_catalog.pg_get_constraintdef(c.oid)
  INTO v_existing_def
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.profiles'::regclass
    AND c.conname = 'profiles_avatar_path_owner_chk';

  IF v_existing_def IS NOT NULL THEN
    RAISE EXCEPTION 'Constraint profiles_avatar_path_owner_chk already exists with definition: %', v_existing_def;
  END IF;

  ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_avatar_path_owner_chk
    CHECK (
      avatar_path IS NULL
      OR avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$')
    );
END
$$;
