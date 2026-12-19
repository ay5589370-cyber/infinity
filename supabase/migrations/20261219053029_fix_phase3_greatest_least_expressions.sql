-- Phase 3 Hotfix Migration 9: Fix invalid schema qualification on LEAST / GREATEST SQL expressions
-- Target: infinity-staging ONLY (ddqmuztidkjnbfafmifh)

CREATE OR REPLACE FUNCTION public.get_my_blocked_users(
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  block_id uuid,
  blocked_at timestamptz,
  id uuid,
  username text,
  full_name text,
  avatar_bucket text,
  avatar_path text,
  is_verified boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 20), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  RETURN QUERY
  SELECT
    b.id AS block_id,
    b.created_at AS blocked_at,
    p.id,
    p.username,
    p.full_name,
    p.avatar_bucket,
    p.avatar_path,
    p.is_verified
  FROM public.blocks b
  JOIN public.profiles p ON p.id = b.blocked_id
  WHERE b.blocker_id = v_uid
    AND (
      p_cursor_created_at IS NULL
      OR (b.created_at, b.id) < (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY b.created_at DESC, b.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_profiles(
  p_query text,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  username text,
  full_name text,
  bio text,
  avatar_bucket text,
  avatar_path text,
  is_private boolean,
  followers_count integer,
  following_count integer,
  is_verified boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_clean text := pg_catalog.btrim(coalesce(p_query, ''));
  v_escaped text;
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 20), 1), 30);
  v_offset integer := GREATEST(coalesce(p_offset, 0), 0);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF pg_catalog.char_length(v_clean) < 1 THEN
    RETURN;
  END IF;

  v_escaped := pg_catalog.replace(v_clean, '!', '!!');
  v_escaped := pg_catalog.replace(v_escaped, '%', '!%');
  v_escaped := pg_catalog.replace(v_escaped, '_', '!_');

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.full_name,
    p.bio,
    p.avatar_bucket,
    p.avatar_path,
    p.is_private,
    p.followers_count,
    p.following_count,
    p.is_verified
  FROM public.profiles p
  WHERE p.id <> v_uid
    AND p.account_status = 'active'
    AND (
      pg_catalog.lower(p.username) LIKE ('%' || pg_catalog.lower(v_escaped) || '%') ESCAPE '!'
      OR pg_catalog.lower(p.full_name) LIKE ('%' || pg_catalog.lower(v_escaped) || '%') ESCAPE '!'
    )
  ORDER BY
    CASE WHEN pg_catalog.lower(p.username) = pg_catalog.lower(v_clean) THEN 0 ELSE 1 END,
    CASE WHEN pg_catalog.lower(p.username) LIKE (pg_catalog.lower(v_escaped) || '%') ESCAPE '!' THEN 0 ELSE 1 END,
    p.followers_count DESC,
    p.username ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.search_profiles(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_profiles(text, integer, integer) TO authenticated;
