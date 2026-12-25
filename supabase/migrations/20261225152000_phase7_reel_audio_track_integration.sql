-- Phase 7: Complete Reel Audio Track Persistence & Feed Playback Metadata
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)
-- Reuses existing public.reels.audio_track_id FK and public.audio_tracks table.

DROP FUNCTION IF EXISTS public._internal_commit_reel_publication(uuid, uuid, text, text, boolean);
CREATE OR REPLACE FUNCTION public._internal_commit_reel_publication(
  p_session_id uuid,
  p_user_id uuid,
  p_caption text DEFAULT '',
  p_audio_title text DEFAULT 'Original Audio',
  p_comments_disabled boolean DEFAULT false,
  p_audio_track_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
  v_track public.audio_tracks%ROWTYPE;
  v_resolved_audio_track_id uuid := NULL;
  v_resolved_audio_title text := 'Original Audio';
  v_inserted integer := 0;
  v_refund bigint;
BEGIN
  SELECT *
  INTO v_session
  FROM public.reel_upload_sessions
  WHERE id = p_session_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_session.status = 'active' THEN
    RETURN jsonb_build_object('ok', true, 'reel_id', v_session.id, 'idempotent', true);
  END IF;

  IF v_session.status NOT IN ('verified', 'publishing') OR v_session.expires_at <= pg_catalog.now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_status_or_expired', 'status', v_session.status);
  END IF;

  IF p_audio_track_id IS NOT NULL THEN
    SELECT *
    INTO v_track
    FROM public.audio_tracks
    WHERE id = p_audio_track_id
    FOR UPDATE;

    IF NOT FOUND OR v_track.is_active IS NOT TRUE THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_or_inactive_audio_track');
    END IF;

    v_resolved_audio_track_id := v_track.id;
    v_resolved_audio_title := pg_catalog.left(v_track.title || ' · ' || v_track.artist, 120);
  END IF;

  -- Atomic transition verified -> publishing -> active inside one transaction
  UPDATE public.reel_upload_sessions
  SET status = 'publishing'
  WHERE id = v_session.id;

  -- Lock storage objects in sorted (bucket, path) order: private-reels < private-thumbnails
  PERFORM private.ensure_and_lock_storage_object(v_session.storage_bucket, v_session.object_path);
  PERFORM private.ensure_and_lock_storage_object(v_session.thumbnail_bucket, v_session.thumbnail_path);

  INSERT INTO public.reels (
    id,
    user_id,
    storage_bucket,
    object_path,
    thumbnail_bucket,
    thumbnail_path,
    mime_type,
    byte_size,
    width,
    height,
    duration_seconds,
    codec_info,
    caption,
    audio_title,
    audio_track_id,
    idempotency_key,
    comments_disabled,
    status
  )
  VALUES (
    v_session.id,
    v_session.user_id,
    v_session.storage_bucket,
    v_session.object_path,
    v_session.thumbnail_bucket,
    v_session.thumbnail_path,
    v_session.expected_mime_type,
    v_session.verified_video_bytes,
    v_session.verified_width,
    v_session.verified_height,
    v_session.verified_duration_seconds,
    v_session.verified_codec_info,
    COALESCE(p_caption, ''),
    v_resolved_audio_title,
    v_resolved_audio_track_id,
    v_session.idempotency_key,
    COALESCE(p_comments_disabled, false),
    'active'
  )
  ON CONFLICT (id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 1 AND v_resolved_audio_track_id IS NOT NULL THEN
    UPDATE public.audio_tracks
    SET usage_count = usage_count + 1
    WHERE id = v_resolved_audio_track_id;
  END IF;

  v_refund := GREATEST(0, v_session.reserved_bytes - COALESCE(v_session.verified_video_bytes, v_session.reserved_bytes));
  IF v_refund > 0 THEN
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_upload_bytes', v_session.window_start, -v_refund, NULL);
  END IF;

  UPDATE public.reel_upload_sessions
  SET status = 'active'
  WHERE id = v_session.id;

  RETURN jsonb_build_object('ok', true, 'reel_id', v_session.id, 'idempotent', false);
END;
$$;

ALTER FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean, uuid) TO service_role;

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
  audio_track_id uuid,
  audio_storage_bucket text,
  audio_object_path text,
  audio_duration_seconds integer,
  audio_track_title text,
  audio_track_artist text,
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
      CASE
        WHEN r.audio_track_id IS NOT NULL AND at.id IS NOT NULL
          THEN pg_catalog.left(at.title || ' · ' || at.artist, 120)
        ELSE 'Original Audio'
      END AS audio_title,
      CASE WHEN at.id IS NOT NULL THEN at.id ELSE NULL END AS audio_track_id,
      at.storage_bucket AS audio_storage_bucket,
      at.object_path AS audio_object_path,
      at.duration_seconds AS audio_duration_seconds,
      at.title AS audio_track_title,
      at.artist AS audio_track_artist,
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
    LEFT JOIN public.audio_tracks at ON at.id = r.audio_track_id AND at.is_active = true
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
      CASE
        WHEN r.audio_track_id IS NOT NULL AND at.id IS NOT NULL
          THEN pg_catalog.left(at.title || ' · ' || at.artist, 120)
        ELSE 'Original Audio'
      END AS audio_title,
      CASE WHEN at.id IS NOT NULL THEN at.id ELSE NULL END AS audio_track_id,
      at.storage_bucket AS audio_storage_bucket,
      at.object_path AS audio_object_path,
      at.duration_seconds AS audio_duration_seconds,
      at.title AS audio_track_title,
      at.artist AS audio_track_artist,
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
    LEFT JOIN public.audio_tracks at ON at.id = r.audio_track_id AND at.is_active = true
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
