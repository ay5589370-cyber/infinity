-- Phase 7: Fix public.get_explore_reels views_count return type mismatch (int4 -> int8)
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)
--
-- Root cause:
--   Migration 19 (20261225122000_phase7_stage7c_explore_and_hashtags.sql) declared
--   RETURNS TABLE (..., views_count integer, ...), which is int4, while public.reels.views_count
--   is bigint (int8). PostgreSQL raises 42804 ("structure of query does not match function result type")
--   when returning bigint into an integer RETURNS TABLE column.
--
-- Why DROP + CREATE is required:
--   PostgreSQL rejects CREATE OR REPLACE FUNCTION when changing RETURNS TABLE column types (42P13).
--   All parameters, defaults, SECURITY INVOKER, SET search_path = '', owner (postgres),
--   grants (authenticated + postgres only; PUBLIC/anon revoked), filters, and ordering are preserved.

DROP FUNCTION IF EXISTS public.get_explore_reels(text, integer);
CREATE OR REPLACE FUNCTION public.get_explore_reels(
  p_tag text DEFAULT NULL,
  p_limit integer DEFAULT 18
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  caption text,
  thumbnail_bucket text,
  thumbnail_path text,
  views_count bigint,
  likes_count integer,
  created_at timestamptz,
  author_username text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_tag text := NULLIF(pg_catalog.lower(pg_catalog.regexp_replace(COALESCE(p_tag, ''), '^#', '')), '');
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 18), 1), 40);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.user_id,
    r.caption,
    r.thumbnail_bucket,
    r.thumbnail_path,
    r.views_count,
    r.likes_count,
    r.created_at,
    pr.username AS author_username
  FROM public.reels r
  JOIN public.profiles pr ON pr.id = r.user_id
  WHERE r.status = 'active'
    AND pr.account_status = 'active'
    AND pr.is_private = false
    AND NOT private.is_blocked_between(v_uid, r.user_id)
    AND (
      v_tag IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.reel_hashtags rh
        JOIN public.hashtags h ON h.id = rh.hashtag_id
        WHERE rh.reel_id = r.id AND h.tag = v_tag
      )
    )
  ORDER BY (r.views_count + r.likes_count * 3) DESC, r.created_at DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_explore_reels(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_explore_reels(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_explore_reels(text, integer) TO authenticated;
