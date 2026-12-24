-- Phase 5 Migration 16: Fix public.get_reels_feed() profile column references (QA-6 remediation)
-- Target: infinity-staging ONLY
-- Fixes: ERROR 42703: column p.display_name does not exist (and p.avatar_url)
-- Maps display_name from public.profiles.full_name (with username fallback) and returns
-- avatar_bucket / avatar_path matching the authoritative public.profiles schema.

DROP FUNCTION IF EXISTS public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid);
CREATE OR REPLACE FUNCTION public.get_reels_feed(
  p_mode text DEFAULT 'feed',
  p_limit integer DEFAULT 15,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL,
  p_cursor_views bigint DEFAULT NULL,
  p_cursor_likes integer DEFAULT NULL,
  p_author_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  username text,
  display_name text,
  avatar_bucket text,
  avatar_path text,
  storage_bucket text,
  object_path text,
  thumbnail_bucket text,
  thumbnail_path text,
  mime_type text,
  byte_size bigint,
  width integer,
  height integer,
  duration_seconds numeric,
  codec_info text,
  caption text,
  audio_title text,
  views_count bigint,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  saves_count integer,
  comments_disabled boolean,
  created_at timestamptz,
  viewer_has_liked boolean,
  viewer_has_saved boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_mode text := COALESCE(NULLIF(pg_catalog.btrim(p_mode), ''), 'feed');
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 15), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Authentication or active account required' USING ERRCODE = '42501';
  END IF;

  IF v_mode NOT IN ('feed', 'trending') THEN
    RAISE EXCEPTION 'Unsupported reels feed mode' USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'trending' THEN
    RETURN QUERY
    SELECT
      r.id,
      r.user_id,
      p.username,
      COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username) AS display_name,
      p.avatar_bucket,
      p.avatar_path,
      r.storage_bucket,
      r.object_path,
      r.thumbnail_bucket,
      r.thumbnail_path,
      r.mime_type,
      r.byte_size,
      r.width,
      r.height,
      r.duration_seconds,
      r.codec_info,
      r.caption,
      r.audio_title,
      r.views_count,
      r.likes_count,
      r.comments_count,
      r.shares_count,
      r.saves_count,
      r.comments_disabled,
      r.created_at,
      EXISTS (
        SELECT 1 FROM public.reel_likes rl
        WHERE rl.reel_id = r.id AND rl.user_id = v_uid
      ) AS viewer_has_liked,
      EXISTS (
        SELECT 1 FROM public.saved_reels sr
        WHERE sr.reel_id = r.id AND sr.user_id = v_uid
      ) AS viewer_has_saved
    FROM public.reels r
    JOIN public.profiles p ON p.id = r.user_id
    WHERE r.status = 'active'
      AND (p_author_id IS NULL OR r.user_id = p_author_id)
      AND private.can_view_user_content(v_uid, r.user_id)
      AND (
        p_cursor_views IS NULL
        OR (r.views_count, r.likes_count, r.created_at, r.id) < (p_cursor_views, p_cursor_likes, p_cursor_created_at, p_cursor_id)
      )
    ORDER BY r.views_count DESC, r.likes_count DESC, r.created_at DESC, r.id DESC
    LIMIT v_limit;
  ELSE
    RETURN QUERY
    SELECT
      r.id,
      r.user_id,
      p.username,
      COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username) AS display_name,
      p.avatar_bucket,
      p.avatar_path,
      r.storage_bucket,
      r.object_path,
      r.thumbnail_bucket,
      r.thumbnail_path,
      r.mime_type,
      r.byte_size,
      r.width,
      r.height,
      r.duration_seconds,
      r.codec_info,
      r.caption,
      r.audio_title,
      r.views_count,
      r.likes_count,
      r.comments_count,
      r.shares_count,
      r.saves_count,
      r.comments_disabled,
      r.created_at,
      EXISTS (
        SELECT 1 FROM public.reel_likes rl
        WHERE rl.reel_id = r.id AND rl.user_id = v_uid
      ) AS viewer_has_liked,
      EXISTS (
        SELECT 1 FROM public.saved_reels sr
        WHERE sr.reel_id = r.id AND sr.user_id = v_uid
      ) AS viewer_has_saved
    FROM public.reels r
    JOIN public.profiles p ON p.id = r.user_id
    WHERE r.status = 'active'
      AND (p_author_id IS NULL OR r.user_id = p_author_id)
      AND private.can_view_user_content(v_uid, r.user_id)
      AND (
        p_cursor_created_at IS NULL
        OR (r.created_at, r.id) < (p_cursor_created_at, p_cursor_id)
      )
    ORDER BY r.created_at DESC, r.id DESC
    LIMIT v_limit;
  END IF;
END;
$$;

ALTER FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) TO authenticated;
