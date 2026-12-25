-- Phase 7 Stage 7C: Explore Discovery RPCs & Hashtag Sync Triggers
-- Reuses existing public.hashtags, public.post_hashtags, and public.reel_hashtags
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

CREATE OR REPLACE FUNCTION public.search_hashtags(
  p_query text DEFAULT '',
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  id uuid,
  tag text,
  usage_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_q text := pg_catalog.lower(pg_catalog.regexp_replace(COALESCE(p_query, ''), '^#', ''));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT h.id, h.tag, h.usage_count
  FROM public.hashtags h
  WHERE h.usage_count > 0
    AND (v_q = '' OR h.tag ILIKE '%' || v_q || '%')
  ORDER BY h.usage_count DESC, h.tag ASC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.search_hashtags(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_hashtags(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_hashtags(text, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_explore_posts(
  p_tag text DEFAULT NULL,
  p_limit integer DEFAULT 18
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  caption text,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  created_at timestamptz,
  author_username text,
  media jsonb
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
    po.id,
    po.user_id,
    po.caption,
    po.likes_count,
    po.comments_count,
    po.shares_count,
    po.created_at,
    pr.username AS author_username,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pm.id,
            'storage_bucket', pm.storage_bucket,
            'object_path', pm.object_path,
            'thumbnail_bucket', pm.thumbnail_bucket,
            'thumbnail_path', pm.thumbnail_path
          )
          ORDER BY pm.sort_order ASC
        )
        FROM public.post_media pm
        WHERE pm.post_id = po.id
      ),
      '[]'::jsonb
    ) AS media
  FROM public.posts po
  JOIN public.profiles pr ON pr.id = po.user_id
  WHERE po.status = 'active'
    AND pr.account_status = 'active'
    AND pr.is_private = false
    AND NOT private.is_blocked_between(v_uid, po.user_id)
    AND (
      v_tag IS NULL
      OR EXISTS (
        SELECT 1
        FROM public.post_hashtags ph
        JOIN public.hashtags h ON h.id = ph.hashtag_id
        WHERE ph.post_id = po.id AND h.tag = v_tag
      )
    )
  ORDER BY (po.likes_count * 2 + po.comments_count * 3 + po.shares_count) DESC, po.created_at DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_explore_posts(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_explore_posts(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_explore_posts(text, integer) TO authenticated;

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
  views_count integer,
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
