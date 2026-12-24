-- Phase 5 Migration 15: Stage 5B Reels RPCs, Internal Service-Role Wrappers & TUS Tracking
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- ============================================================================
-- 1. Additive Schema Extensions on public.reel_upload_sessions
-- ============================================================================

ALTER TABLE public.reel_upload_sessions
  ADD COLUMN IF NOT EXISTS tus_upload_id text,
  ADD COLUMN IF NOT EXISTS tus_init_claim_token uuid,
  ADD COLUMN IF NOT EXISTS tus_init_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleanup_claim_token uuid,
  ADD COLUMN IF NOT EXISTS cleanup_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS cleanup_retry_count integer NOT NULL DEFAULT 0 CHECK (cleanup_retry_count >= 0),
  ADD COLUMN IF NOT EXISTS cleanup_next_retry_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.reel_upload_sessions'::regclass
      AND conname = 'reel_upload_sessions_tus_id_chk'
  ) THEN
    ALTER TABLE public.reel_upload_sessions
      ADD CONSTRAINT reel_upload_sessions_tus_id_chk CHECK (
        tus_upload_id IS NULL
        OR (
          pg_catalog.length(pg_catalog.btrim(tus_upload_id)) BETWEEN 1 AND 512
          AND tus_upload_id ~ '^https://[a-z0-9.-]+/storage/v1/upload/resumable/[A-Za-z0-9_./=%-]+$'
        )
      );
  END IF;
END;
$$;

DROP INDEX IF EXISTS public.idx_reel_upload_sessions_cleanup_due;
CREATE INDEX IF NOT EXISTS idx_reel_upload_sessions_cleanup_due
  ON public.reel_upload_sessions (status, expires_at, cleanup_lease_expires_at, cleanup_next_retry_at)
  WHERE status IN ('reserved', 'verified', 'publishing', 'cleanup_pending');

-- ============================================================================
-- 2. Private Quota & Rate-Limit Helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION private.adjust_reel_quota_counter(
  p_user_id uuid,
  p_action_key text,
  p_window_start timestamptz,
  p_delta bigint,
  p_limit bigint DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_new_value bigint;
BEGIN
  INSERT INTO private.rate_limits (user_id, action_key, window_start, request_count)
  VALUES (p_user_id, p_action_key, p_window_start, GREATEST(0, p_delta))
  ON CONFLICT (user_id, action_key, window_start) DO UPDATE
    SET request_count = GREATEST(0, private.rate_limits.request_count + p_delta)
  RETURNING request_count INTO v_new_value;

  IF p_limit IS NOT NULL AND p_delta > 0 AND v_new_value > p_limit THEN
    UPDATE private.rate_limits
    SET request_count = GREATEST(0, request_count - p_delta)
    WHERE user_id = p_user_id
      AND action_key = p_action_key
      AND window_start = p_window_start;
    RETURN -1;
  END IF;

  RETURN v_new_value;
END;
$$;

ALTER FUNCTION private.adjust_reel_quota_counter(uuid, text, timestamptz, bigint, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.adjust_reel_quota_counter(uuid, text, timestamptz, bigint, bigint) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 3. Public Authenticated RPCs (5)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reserve_reel_upload(
  p_idempotency_key uuid,
  p_expected_mime_type text,
  p_expected_duration_seconds numeric,
  p_expected_bytes bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_utc_day timestamptz := pg_catalog.date_trunc('day', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_existing public.reel_upload_sessions%ROWTYPE;
  v_active_count integer;
  v_ext text;
  v_session_id uuid;
  v_obj_path text;
  v_thumb_path text;
  v_attempts bigint;
  v_temp_bytes bigint;
  v_fin_bytes bigint;
  v_fin_count bigint;
  v_created public.reel_upload_sessions%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Authentication or active account required' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key is required' USING ERRCODE = '22023';
  END IF;

  IF p_expected_mime_type NOT IN ('video/mp4', 'video/webm') THEN
    RAISE EXCEPTION 'Unsupported video MIME type' USING ERRCODE = '22023';
  END IF;

  IF p_expected_duration_seconds IS NULL OR p_expected_duration_seconds <= 0 OR p_expected_duration_seconds > 60 THEN
    RAISE EXCEPTION 'Expected duration must be between 0 and 60 seconds' USING ERRCODE = '22023';
  END IF;

  IF p_expected_bytes IS NOT NULL AND (p_expected_bytes < 1 OR p_expected_bytes > 36700160) THEN
    RAISE EXCEPTION 'Expected bytes must be between 1 and 36700160' USING ERRCODE = '22023';
  END IF;

  -- Serialize per-user session reservations
  PERFORM 1 FROM public.profiles WHERE id = v_uid FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_migrations m
    WHERE m.user_id = v_uid
      AND m.status <> 'completed'
  ) THEN
    RAISE EXCEPTION 'Cannot reserve Reel upload while an account media privacy migration is unresolved' USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.reel_upload_sessions
  WHERE user_id = v_uid
    AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'status', v_existing.status,
      'storage_bucket', v_existing.storage_bucket,
      'object_path', v_existing.object_path,
      'thumbnail_bucket', v_existing.thumbnail_bucket,
      'thumbnail_path', v_existing.thumbnail_path,
      'tus_upload_id', v_existing.tus_upload_id,
      'expires_at', v_existing.expires_at,
      'idempotent_replay', true
    );
  END IF;

  SELECT pg_catalog.count(*)
  INTO v_active_count
  FROM public.reel_upload_sessions
  WHERE user_id = v_uid
    AND status IN ('reserved', 'verified', 'publishing')
    AND expires_at > pg_catalog.now();

  IF v_active_count >= 2 THEN
    RAISE EXCEPTION 'Maximum of 2 concurrent active Reel upload sessions reached' USING ERRCODE = 'P0001';
  END IF;

  -- Enforce daily limits atomically using Revision 4 canonical counter keys
  v_fin_count := private.adjust_reel_quota_counter(v_uid, 'reel_finalized_count', v_utc_day, 1, 20);
  IF v_fin_count < 0 THEN
    RAISE EXCEPTION 'Daily Reel count limit (20) exceeded' USING ERRCODE = 'P0001';
  END IF;

  v_temp_bytes := private.adjust_reel_quota_counter(v_uid, 'reel_temp_upload_bytes', v_utc_day, 37748736, 262144000);
  IF v_temp_bytes < 0 THEN
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_finalized_count', v_utc_day, -1, NULL);
    RAISE EXCEPTION 'Daily temporary upload transfer budget (250 MB) exceeded' USING ERRCODE = 'P0001';
  END IF;

  v_attempts := private.adjust_reel_quota_counter(v_uid, 'reel_upload_attempts', v_utc_day, 1, 40);
  IF v_attempts < 0 THEN
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_temp_upload_bytes', v_utc_day, -37748736, NULL);
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_finalized_count', v_utc_day, -1, NULL);
    RAISE EXCEPTION 'Daily upload reservation attempt limit (40) exceeded' USING ERRCODE = 'P0001';
  END IF;

  v_fin_bytes := private.adjust_reel_quota_counter(v_uid, 'reel_upload_bytes', v_utc_day, 36700160, 157286400);
  IF v_fin_bytes < 0 THEN
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_upload_attempts', v_utc_day, -1, NULL);
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_temp_upload_bytes', v_utc_day, -37748736, NULL);
    PERFORM private.adjust_reel_quota_counter(v_uid, 'reel_finalized_count', v_utc_day, -1, NULL);
    RAISE EXCEPTION 'Daily finalized Reel video quota (150 MB) exceeded' USING ERRCODE = 'P0001';
  END IF;

  v_session_id := gen_random_uuid();
  v_ext := CASE WHEN p_expected_mime_type = 'video/mp4' THEN 'mp4' ELSE 'webm' END;
  v_obj_path := v_uid::text || '/' || v_session_id::text || '/video.' || v_ext;
  v_thumb_path := v_uid::text || '/' || v_session_id::text || '_reel_thumb_01.webp';

  INSERT INTO public.reel_upload_sessions (
    id,
    user_id,
    idempotency_key,
    expected_bytes,
    expected_mime_type,
    expected_duration_seconds,
    storage_bucket,
    object_path,
    thumbnail_bucket,
    thumbnail_path,
    reserved_bytes,
    temp_reserved_bytes,
    window_start,
    status
  )
  VALUES (
    v_session_id,
    v_uid,
    p_idempotency_key,
    p_expected_bytes,
    p_expected_mime_type,
    p_expected_duration_seconds,
    'private-reels',
    v_obj_path,
    'private-thumbnails',
    v_thumb_path,
    36700160,
    37748736,
    v_utc_day,
    'reserved'
  )
  RETURNING * INTO v_created;

  RETURN jsonb_build_object(
    'id', v_created.id,
    'status', v_created.status,
    'storage_bucket', v_created.storage_bucket,
    'object_path', v_created.object_path,
    'thumbnail_bucket', v_created.thumbnail_bucket,
    'thumbnail_path', v_created.thumbnail_path,
    'tus_upload_id', v_created.tus_upload_id,
    'expires_at', v_created.expires_at,
    'idempotent_replay', false
  );
END;
$$;

ALTER FUNCTION public.reserve_reel_upload(uuid, text, numeric, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reserve_reel_upload(uuid, text, numeric, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_reel_upload(uuid, text, numeric, bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.release_reel_upload(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.reel_upload_sessions%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Authentication or active account required' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_session
  FROM public.reel_upload_sessions
  WHERE id = p_session_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload session not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_session.status IN ('cleanup_pending', 'released') THEN
    RETURN jsonb_build_object('id', v_session.id, 'status', v_session.status);
  END IF;

  IF v_session.status = 'active' THEN
    RAISE EXCEPTION 'Cannot release an active Reel session; use soft_delete_reel' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.reel_upload_sessions
  SET status = 'cleanup_pending'
  WHERE id = v_session.id;

  RETURN jsonb_build_object('id', v_session.id, 'status', 'cleanup_pending');
END;
$$;

ALTER FUNCTION public.release_reel_upload(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.release_reel_upload(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_reel_upload(uuid) TO authenticated;

DROP FUNCTION IF EXISTS public.get_reels_feed(integer, timestamptz, uuid, uuid);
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
  avatar_url text,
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
      p.display_name,
      p.avatar_url,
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
      p.display_name,
      p.avatar_url,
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

CREATE OR REPLACE FUNCTION public.record_reel_view(p_reel_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_minute timestamptz := pg_catalog.date_trunc('minute', pg_catalog.now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_utc_date date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_owner_id uuid;
  v_rate bigint;
  v_inserted boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Authentication or active account required' USING ERRCODE = '42501';
  END IF;

  SELECT user_id
  INTO v_owner_id
  FROM public.reels
  WHERE id = p_reel_id
    AND status = 'active';

  IF NOT FOUND OR NOT private.can_view_user_content(v_uid, v_owner_id) THEN
    RAISE EXCEPTION 'Reel not found or not accessible' USING ERRCODE = 'P0002';
  END IF;

  IF v_owner_id = v_uid THEN
    RETURN jsonb_build_object('reel_id', p_reel_id, 'counted', false, 'self_view', true);
  END IF;

  v_rate := private.adjust_reel_quota_counter(v_uid, 'reel_views_per_min', v_minute, 1, 120);
  IF v_rate < 0 THEN
    RAISE EXCEPTION 'Reel view rate limit exceeded' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.reel_views (reel_id, viewer_id, viewed_date)
  VALUES (p_reel_id, v_uid, v_utc_date)
  ON CONFLICT (reel_id, viewer_id, viewed_date) DO NOTHING;

  v_inserted := FOUND;

  IF v_inserted THEN
    UPDATE public.reels
    SET views_count = views_count + 1
    WHERE id = p_reel_id;
  END IF;

  RETURN jsonb_build_object('reel_id', p_reel_id, 'counted', v_inserted);
END;
$$;

ALTER FUNCTION public.record_reel_view(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_reel_view(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_reel_view(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.soft_delete_reel(p_reel_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_reel public.reels%ROWTYPE;
  v_new_ver bigint;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Authentication or active account required' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_reel
  FROM public.reels
  WHERE id = p_reel_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reel not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_reel.status <> 'active' THEN
    RETURN jsonb_build_object('id', v_reel.id, 'status', v_reel.status);
  END IF;

  v_new_ver := v_reel.pointer_version + 1;

  UPDATE public.reels
  SET
    status = 'deleted_by_user',
    pointer_version = v_new_ver
  WHERE id = v_reel.id;

  UPDATE public.comments
  SET status = 'deleted_by_user'
  WHERE reel_id = v_reel.id
    AND status = 'active';

  INSERT INTO public.published_reel_cleanup_items (
    reel_id,
    user_id,
    owner_snapshot,
    media_role,
    storage_bucket,
    object_path,
    expected_pointer_version,
    status
  )
  VALUES
    (
      v_reel.id,
      v_reel.user_id,
      jsonb_build_object('deleted_by', v_uid),
      'video',
      v_reel.storage_bucket,
      v_reel.object_path,
      v_new_ver,
      'pending'
    ),
    (
      v_reel.id,
      v_reel.user_id,
      jsonb_build_object('deleted_by', v_uid),
      'thumbnail',
      v_reel.thumbnail_bucket,
      v_reel.thumbnail_path,
      v_new_ver,
      'pending'
    )
  ON CONFLICT (reel_id, media_role) DO NOTHING;

  RETURN jsonb_build_object('id', v_reel.id, 'status', 'deleted_by_user');
END;
$$;

ALTER FUNCTION public.soft_delete_reel(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.soft_delete_reel(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.soft_delete_reel(uuid) TO authenticated;

-- ============================================================================
-- 4. Service-Role-Only Internal RPC Wrappers (public._internal_*)
-- ============================================================================

CREATE OR REPLACE FUNCTION public._internal_get_reel_upload_session(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_session FROM public.reel_upload_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN to_jsonb(v_session);
END;
$$;

ALTER FUNCTION public._internal_get_reel_upload_session(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_get_reel_upload_session(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_get_reel_upload_session(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_claim_reel_tus_init(
  p_session_id uuid,
  p_user_id uuid,
  p_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
BEGIN
  IF p_claim_token IS NULL THEN
    RAISE EXCEPTION 'p_claim_token is required' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_session
  FROM public.reel_upload_sessions
  WHERE id = p_session_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', false, 'reason', 'not_found');
  END IF;

  IF v_session.status <> 'reserved' OR v_session.expires_at <= pg_catalog.now() THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'invalid_status_or_expired',
      'status', v_session.status
    );
  END IF;

  IF v_session.tus_upload_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'already_registered',
      'tus_upload_id', v_session.tus_upload_id
    );
  END IF;

  IF v_session.tus_init_claim_token IS NOT NULL
     AND v_session.tus_init_lease_expires_at IS NOT NULL
     AND v_session.tus_init_lease_expires_at > pg_catalog.now()
     AND v_session.tus_init_claim_token <> p_claim_token THEN
    RETURN jsonb_build_object(
      'claimed', false,
      'reason', 'in_flight'
    );
  END IF;

  UPDATE public.reel_upload_sessions
  SET
    tus_init_claim_token = p_claim_token,
    tus_init_lease_expires_at = pg_catalog.now() + interval '30 seconds'
  WHERE id = v_session.id;

  RETURN jsonb_build_object(
    'claimed', true,
    'storage_bucket', v_session.storage_bucket,
    'object_path', v_session.object_path,
    'expected_mime_type', v_session.expected_mime_type
  );
END;
$$;

ALTER FUNCTION public._internal_claim_reel_tus_init(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_reel_tus_init(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_reel_tus_init(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_release_reel_tus_init_claim(
  p_session_id uuid,
  p_user_id uuid,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.reel_upload_sessions
  SET
    tus_init_claim_token = NULL,
    tus_init_lease_expires_at = NULL
  WHERE id = p_session_id
    AND user_id = p_user_id
    AND tus_init_claim_token = p_claim_token;

  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_release_reel_tus_init_claim(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_release_reel_tus_init_claim(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_release_reel_tus_init_claim(uuid, uuid, uuid) TO service_role;

DROP FUNCTION IF EXISTS public._internal_register_reel_tus_upload(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public._internal_register_reel_tus_upload(
  p_session_id uuid,
  p_user_id uuid,
  p_tus_upload_id text,
  p_claim_token uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
BEGIN
  IF p_tus_upload_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_tus_upload_id)) = 0 THEN
    RAISE EXCEPTION 'tus_upload_id is required' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_session
  FROM public.reel_upload_sessions
  WHERE id = p_session_id
    AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('registered', false, 'reason', 'not_found');
  END IF;

  IF v_session.status <> 'reserved' OR v_session.expires_at <= pg_catalog.now() THEN
    RETURN jsonb_build_object(
      'registered', false,
      'reason', 'invalid_status_or_expired',
      'status', v_session.status,
      'tus_upload_id', v_session.tus_upload_id
    );
  END IF;

  IF v_session.tus_upload_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'registered', v_session.tus_upload_id = p_tus_upload_id,
      'reason', CASE WHEN v_session.tus_upload_id = p_tus_upload_id THEN 'idempotent' ELSE 'already_registered' END,
      'status', v_session.status,
      'tus_upload_id', v_session.tus_upload_id
    );
  END IF;

  IF p_claim_token IS NOT NULL
     AND v_session.tus_init_claim_token IS NOT NULL
     AND v_session.tus_init_claim_token <> p_claim_token THEN
    RETURN jsonb_build_object('registered', false, 'reason', 'claim_mismatch');
  END IF;

  UPDATE public.reel_upload_sessions
  SET
    tus_upload_id = p_tus_upload_id,
    tus_init_claim_token = NULL,
    tus_init_lease_expires_at = NULL
  WHERE id = v_session.id;

  RETURN jsonb_build_object(
    'registered', true,
    'reason', 'registered',
    'status', v_session.status,
    'tus_upload_id', p_tus_upload_id
  );
END;
$$;

ALTER FUNCTION public._internal_register_reel_tus_upload(uuid, uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_register_reel_tus_upload(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_register_reel_tus_upload(uuid, uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_mark_reel_verified(
  p_session_id uuid,
  p_user_id uuid,
  p_actual_video_bytes bigint,
  p_actual_thumb_bytes bigint,
  p_width integer,
  p_height integer,
  p_duration_seconds numeric,
  p_codec_info text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
  v_actual_temp bigint;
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

  IF v_session.status IN ('verified', 'publishing', 'active') THEN
    RETURN jsonb_build_object('ok', true, 'status', v_session.status, 'idempotent', true);
  END IF;

  IF v_session.status <> 'reserved' OR v_session.expires_at <= pg_catalog.now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_status_or_expired', 'status', v_session.status);
  END IF;

  v_actual_temp := LEAST(37748736, GREATEST(0, COALESCE(p_actual_video_bytes, 0) + COALESCE(p_actual_thumb_bytes, 0)));

  IF v_session.temp_settled_at IS NULL THEN
    v_refund := GREATEST(0, v_session.temp_reserved_bytes - v_actual_temp);
    IF v_refund > 0 THEN
      PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_temp_upload_bytes', v_session.window_start, -v_refund, NULL);
    END IF;
  END IF;

  UPDATE public.reel_upload_sessions
  SET
    verified_video_bytes = p_actual_video_bytes,
    verified_thumb_bytes = p_actual_thumb_bytes,
    verified_width = p_width,
    verified_height = p_height,
    verified_duration_seconds = p_duration_seconds,
    verified_codec_info = p_codec_info,
    temp_settled_at = COALESCE(temp_settled_at, pg_catalog.now()),
    temp_settled_bytes = COALESCE(temp_settled_bytes, v_actual_temp),
    status = 'verified'
  WHERE id = v_session.id;

  RETURN jsonb_build_object('ok', true, 'status', 'verified', 'idempotent', false);
END;
$$;

ALTER FUNCTION public._internal_mark_reel_verified(uuid, uuid, bigint, bigint, integer, integer, numeric, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_mark_reel_verified(uuid, uuid, bigint, bigint, integer, integer, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_mark_reel_verified(uuid, uuid, bigint, bigint, integer, integer, numeric, text) TO service_role;

DROP FUNCTION IF EXISTS public._internal_mark_reel_session_verified(uuid, bigint, bigint, integer, integer, numeric, text);
DROP FUNCTION IF EXISTS public._internal_claim_reel_publishing(uuid);
DROP FUNCTION IF EXISTS public._internal_finalize_reel_publish(uuid, text, text, boolean);

CREATE OR REPLACE FUNCTION public._internal_commit_reel_publication(
  p_session_id uuid,
  p_user_id uuid,
  p_caption text DEFAULT '',
  p_audio_title text DEFAULT 'Original Audio',
  p_comments_disabled boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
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
    COALESCE(NULLIF(pg_catalog.btrim(p_audio_title), ''), 'Original Audio'),
    v_session.idempotency_key,
    COALESCE(p_comments_disabled, false),
    'active'
  )
  ON CONFLICT (id) DO NOTHING;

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

ALTER FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_commit_reel_publication(uuid, uuid, text, text, boolean) TO service_role;

DROP FUNCTION IF EXISTS public._internal_fail_reel_session(uuid, text);
CREATE OR REPLACE FUNCTION public._internal_mark_session_cleanup_pending(
  p_session_id uuid,
  p_user_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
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

  IF v_session.status IN ('active', 'released') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'terminal_status', 'status', v_session.status);
  END IF;

  UPDATE public.reel_upload_sessions
  SET
    status = 'cleanup_pending',
    last_error = pg_catalog.left(COALESCE(p_reason, ''), 300)
  WHERE id = v_session.id;

  RETURN jsonb_build_object('ok', true, 'status', 'cleanup_pending');
END;
$$;

ALTER FUNCTION public._internal_mark_session_cleanup_pending(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_mark_session_cleanup_pending(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_mark_session_cleanup_pending(uuid, uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public._internal_list_cleanup_due_reel_sessions(integer);
CREATE OR REPLACE FUNCTION public._internal_claim_expired_reel_sessions(
  p_batch_size integer DEFAULT 20,
  p_claim_token uuid DEFAULT gen_random_uuid()
)
RETURNS SETOF public.reel_upload_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_size, 20), 1), 100);
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT s.id
    FROM public.reel_upload_sessions s
    WHERE s.cleanup_retry_count < 10
      AND (
        (s.status IN ('reserved', 'verified', 'publishing') AND s.expires_at <= pg_catalog.now())
        OR (
          s.status = 'cleanup_pending'
          AND (s.cleanup_next_retry_at IS NULL OR s.cleanup_next_retry_at <= pg_catalog.now())
          AND (s.cleanup_lease_expires_at IS NULL OR s.cleanup_lease_expires_at < pg_catalog.now())
        )
      )
    ORDER BY s.expires_at ASC, s.updated_at ASC
    LIMIT v_limit
    FOR UPDATE OF s SKIP LOCKED
  )
  UPDATE public.reel_upload_sessions target
  SET
    status = 'cleanup_pending',
    cleanup_claim_token = p_claim_token,
    cleanup_lease_expires_at = pg_catalog.now() + interval '5 minutes'
  FROM candidates
  WHERE target.id = candidates.id
  RETURNING target.*;
END;
$$;

ALTER FUNCTION public._internal_claim_expired_reel_sessions(integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_expired_reel_sessions(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_expired_reel_sessions(integer, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_fail_reel_cleanup_session(
  p_session_id uuid,
  p_claim_token uuid,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.reel_upload_sessions
  SET
    cleanup_lease_expires_at = NULL,
    cleanup_retry_count = cleanup_retry_count + 1,
    cleanup_next_retry_at = pg_catalog.now() + (interval '1 minute' * pg_catalog.power(2, LEAST(cleanup_retry_count, 6))),
    last_error = pg_catalog.left(COALESCE(p_error, ''), 300)
  WHERE id = p_session_id
    AND cleanup_claim_token = p_claim_token
    AND status = 'cleanup_pending';

  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_fail_reel_cleanup_session(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_fail_reel_cleanup_session(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_fail_reel_cleanup_session(uuid, uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public._internal_mark_reel_session_media_deleted(uuid, text);
CREATE OR REPLACE FUNCTION public._internal_finalize_reel_upload_release(
  p_session_id uuid,
  p_media_role text,
  p_claim_token uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.reel_upload_sessions%ROWTYPE;
  v_video_del timestamptz;
  v_thumb_del timestamptz;
  v_released boolean := false;
BEGIN
  IF p_media_role NOT IN ('video', 'thumbnail') THEN
    RAISE EXCEPTION 'Invalid media role' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_session
  FROM public.reel_upload_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF v_session.status = 'released' THEN
    RETURN jsonb_build_object('ok', true, 'status', 'released', 'idempotent', true);
  END IF;

  IF v_session.status <> 'cleanup_pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_status', 'status', v_session.status);
  END IF;

  IF p_claim_token IS NOT NULL AND v_session.cleanup_claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'claim_mismatch');
  END IF;

  v_video_del := CASE WHEN p_media_role = 'video' THEN COALESCE(v_session.video_deleted_at, pg_catalog.now()) ELSE v_session.video_deleted_at END;
  v_thumb_del := CASE WHEN p_media_role = 'thumbnail' THEN COALESCE(v_session.thumbnail_deleted_at, pg_catalog.now()) ELSE v_session.thumbnail_deleted_at END;

  IF v_video_del IS NOT NULL AND v_thumb_del IS NOT NULL THEN
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_upload_bytes', v_session.window_start, -v_session.reserved_bytes, NULL);
    PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_finalized_count', v_session.window_start, -1, NULL);

    -- Refund temp budget only if no TUS upload resource was ever created
    IF v_session.tus_upload_id IS NULL AND v_session.temp_settled_at IS NULL THEN
      PERFORM private.adjust_reel_quota_counter(v_session.user_id, 'reel_temp_upload_bytes', v_session.window_start, -v_session.temp_reserved_bytes, NULL);
    END IF;

    UPDATE public.reel_upload_sessions
    SET
      video_deleted_at = v_video_del,
      thumbnail_deleted_at = v_thumb_del,
      cleanup_lease_expires_at = NULL,
      status = 'released'
    WHERE id = v_session.id;

    v_released := true;
  ELSE
    UPDATE public.reel_upload_sessions
    SET
      video_deleted_at = v_video_del,
      thumbnail_deleted_at = v_thumb_del
    WHERE id = v_session.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'released', v_released, 'status', CASE WHEN v_released THEN 'released' ELSE 'cleanup_pending' END);
END;
$$;

ALTER FUNCTION public._internal_finalize_reel_upload_release(uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_finalize_reel_upload_release(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_finalize_reel_upload_release(uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_reserve_object_for_deletion(
  p_bucket text,
  p_path text,
  p_claim_token uuid,
  p_exclude_reel_id uuid DEFAULT NULL,
  p_exclude_migration_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.reserve_object_for_deletion(
    p_bucket,
    p_path,
    p_claim_token,
    p_exclude_reel_id,
    p_exclude_migration_id
  );
END;
$$;

ALTER FUNCTION public._internal_reserve_object_for_deletion(text, text, uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_reserve_object_for_deletion(text, text, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_reserve_object_for_deletion(text, text, uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_confirm_object_deleted(
  p_bucket text,
  p_path text,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN private.confirm_object_deleted(p_bucket, p_path, p_claim_token);
END;
$$;

ALTER FUNCTION public._internal_confirm_object_deleted(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_confirm_object_deleted(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_confirm_object_deleted(text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_claim_published_reel_cleanup_items(
  p_limit integer DEFAULT 25,
  p_claim_token uuid DEFAULT gen_random_uuid()
)
RETURNS SETOF public.published_reel_cleanup_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT c.id
    FROM public.published_reel_cleanup_items c
    WHERE c.retry_count < 10
      AND (
        c.status = 'pending'
        OR (c.status = 'failed' AND (c.next_retry_at IS NULL OR c.next_retry_at <= pg_catalog.now()))
        OR (c.status = 'processing' AND c.lease_expires_at < pg_catalog.now())
      )
    ORDER BY c.created_at ASC
    LIMIT v_limit
    FOR UPDATE OF c SKIP LOCKED
  )
  UPDATE public.published_reel_cleanup_items target
  SET
    status = 'processing',
    claim_token = p_claim_token,
    lease_expires_at = pg_catalog.now() + interval '5 minutes'
  FROM candidates
  WHERE target.id = candidates.id
  RETURNING target.*;
END;
$$;

ALTER FUNCTION public._internal_claim_published_reel_cleanup_items(integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_published_reel_cleanup_items(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_published_reel_cleanup_items(integer, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_complete_published_reel_cleanup_item(
  p_item_id uuid,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.published_reel_cleanup_items
  SET
    status = 'deleted',
    lease_expires_at = NULL
  WHERE id = p_item_id
    AND claim_token = p_claim_token
    AND status = 'processing'
    AND lease_expires_at > pg_catalog.now();

  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_complete_published_reel_cleanup_item(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_complete_published_reel_cleanup_item(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_complete_published_reel_cleanup_item(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_fail_published_reel_cleanup_item(
  p_item_id uuid,
  p_claim_token uuid,
  p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.published_reel_cleanup_items
  SET
    status = 'failed',
    lease_expires_at = NULL,
    retry_count = retry_count + 1,
    next_retry_at = pg_catalog.now() + (interval '1 minute' * pg_catalog.power(2, LEAST(retry_count, 6))),
    last_error = pg_catalog.left(COALESCE(p_error, ''), 300)
  WHERE id = p_item_id
    AND claim_token = p_claim_token
    AND status = 'processing';

  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_fail_published_reel_cleanup_item(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_fail_published_reel_cleanup_item(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_fail_published_reel_cleanup_item(uuid, uuid, text) TO service_role;
