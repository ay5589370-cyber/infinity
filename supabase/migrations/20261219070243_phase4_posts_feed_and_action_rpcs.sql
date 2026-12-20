-- Phase 4 Migration 13: Atomic Post Creation, Feed, Comments, Bookmarks, Suggested & Share RPCs
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- 1. Atomic Photo Post Creation (locks profiles row first to serialize with privacy transitions, verifies bucket & Storage metadata)
CREATE OR REPLACE FUNCTION public.create_photo_post(
  p_post_id uuid,
  p_caption text DEFAULT '',
  p_location text DEFAULT NULL,
  p_client_upload_id uuid DEFAULT NULL,
  p_media jsonb DEFAULT '[]'::jsonb
)
RETURNS public.posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_account_status text;
  v_is_private boolean;
  v_expected_bucket text;
  v_expected_thumb_bucket text;
  v_max_images integer := 5;
  v_media_count integer;
  v_existing public.posts%ROWTYPE;
  v_created public.posts%ROWTYPE;
  v_item jsonb;
  v_idx integer := 0;
  v_bucket text;
  v_object_path text;
  v_thumb_bucket text;
  v_thumb_path text;
  v_mime text;
  v_byte_size bigint;
  v_width integer;
  v_height integer;
  v_obj_meta jsonb;
  v_thumb_meta jsonb;
  v_seen_paths text[] := ARRAY[]::text[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_post_id IS NULL THEN
    RAISE EXCEPTION 'Post ID is required';
  END IF;

  -- Consistent lock order: always acquire row lock on public.profiles(id) first to serialize with
  -- profile privacy updates (which lock public.profiles before running guard/enqueue triggers),
  -- preventing TOCTOU bucket mismatches and ABBA deadlocks.
  SELECT pr.account_status, pr.is_private
  INTO v_account_status, v_is_private
  FROM public.profiles pr
  WHERE pr.id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_client_upload_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.posts p
    WHERE p.user_id = v_uid
      AND p.client_upload_id = p_client_upload_id;
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_migrations m
    WHERE m.user_id = v_uid
      AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')
  ) THEN
    RAISE EXCEPTION 'Cannot publish a post while an account privacy migration is unresolved';
  END IF;

  v_expected_bucket := CASE WHEN v_is_private THEN 'private-posts' ELSE 'public-posts' END;
  v_expected_thumb_bucket := CASE WHEN v_is_private THEN 'private-thumbnails' ELSE 'public-thumbnails' END;

  SELECT COALESCE((ps.value #>> '{}')::integer, 5)
  INTO v_max_images
  FROM public.platform_settings ps
  WHERE ps.key = 'max_post_images';
  v_max_images := LEAST(GREATEST(COALESCE(v_max_images, 5), 1), 5);

  IF p_media IS NULL OR pg_catalog.jsonb_typeof(p_media) <> 'array' THEN
    RAISE EXCEPTION 'Media list must be a JSON array';
  END IF;

  v_media_count := pg_catalog.jsonb_array_length(p_media);
  IF v_media_count < 1 OR v_media_count > v_max_images THEN
    RAISE EXCEPTION 'A photo post must contain between 1 and % images', v_max_images;
  END IF;

  INSERT INTO public.posts (
    id,
    user_id,
    media_type,
    caption,
    location,
    client_upload_id
  )
  VALUES (
    p_post_id,
    v_uid,
    CASE WHEN v_media_count = 1 THEN 'image' ELSE 'carousel' END,
    COALESCE(p_caption, ''),
    CASE WHEN p_location IS NULL OR pg_catalog.btrim(p_location) = '' THEN NULL ELSE pg_catalog.btrim(p_location) END,
    p_client_upload_id
  )
  RETURNING * INTO v_created;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_media) LOOP
    v_bucket := v_item->>'storage_bucket';
    v_object_path := v_item->>'object_path';
    v_thumb_bucket := NULLIF(v_item->>'thumbnail_bucket', '');
    v_thumb_path := NULLIF(v_item->>'thumbnail_path', '');
    v_mime := v_item->>'mime_type';
    v_byte_size := COALESCE((v_item->>'byte_size')::bigint, 0);
    v_width := COALESCE((v_item->>'width')::integer, 0);
    v_height := COALESCE((v_item->>'height')::integer, 0);

    IF v_bucket IS DISTINCT FROM v_expected_bucket THEN
      RAISE EXCEPTION 'Invalid storage bucket for current account privacy setting';
    END IF;

    IF v_object_path IS NULL OR v_object_path NOT LIKE (v_uid::text || '/' || p_post_id::text || '/%') THEN
      RAISE EXCEPTION 'Invalid media object path ownership prefix';
    END IF;

    IF v_object_path = ANY(v_seen_paths) THEN
      RAISE EXCEPTION 'Duplicate media object path in post: %', v_object_path;
    END IF;
    v_seen_paths := pg_catalog.array_append(v_seen_paths, v_object_path);

    IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
      RAISE EXCEPTION 'Unsupported image MIME type: %', v_mime;
    END IF;

    SELECT obj.metadata INTO v_obj_meta
    FROM storage.objects obj
    WHERE obj.bucket_id = v_bucket
      AND obj.name = v_object_path;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Uploaded media object does not exist in storage: %', v_object_path;
    END IF;

    IF COALESCE(v_obj_meta->>'mimetype', '') IS DISTINCT FROM v_mime THEN
      RAISE EXCEPTION 'Uploaded storage MIME type mismatch for %', v_object_path;
    END IF;

    IF COALESCE((v_obj_meta->>'size')::bigint, 0) <> v_byte_size OR v_byte_size < 1 OR v_byte_size > 31457280 THEN
      RAISE EXCEPTION 'Uploaded storage file size mismatch for %', v_object_path;
    END IF;

    IF v_thumb_bucket IS NOT NULL OR v_thumb_path IS NOT NULL THEN
      IF v_thumb_bucket IS DISTINCT FROM v_expected_thumb_bucket THEN
        RAISE EXCEPTION 'Invalid thumbnail bucket for current account privacy setting';
      END IF;

      IF v_thumb_path IS NULL OR v_thumb_path NOT LIKE (v_uid::text || '/' || p_post_id::text || '!_thumb!_%') ESCAPE '!' THEN
        RAISE EXCEPTION 'Invalid thumbnail path ownership prefix';
      END IF;

      SELECT tobj.metadata INTO v_thumb_meta
      FROM storage.objects tobj
      WHERE tobj.bucket_id = v_thumb_bucket
        AND tobj.name = v_thumb_path;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Uploaded thumbnail object does not exist in storage: %', v_thumb_path;
      END IF;

      IF COALESCE(v_thumb_meta->>'mimetype', '') <> 'image/webp'
        OR COALESCE((v_thumb_meta->>'size')::bigint, 0) < 1
        OR COALESCE((v_thumb_meta->>'size')::bigint, 0) > 1048576 THEN
        RAISE EXCEPTION 'Uploaded thumbnail metadata invalid for %', v_thumb_path;
      END IF;
    END IF;

    INSERT INTO public.post_media (
      post_id,
      sort_order,
      media_type,
      storage_bucket,
      object_path,
      thumbnail_bucket,
      thumbnail_path,
      mime_type,
      byte_size,
      width,
      height,
      upload_status,
      processing_status
    )
    VALUES (
      p_post_id,
      v_idx::smallint,
      'image',
      v_bucket,
      v_object_path,
      v_thumb_bucket,
      v_thumb_path,
      v_mime,
      v_byte_size,
      v_width,
      v_height,
      'uploaded',
      'ready'
    );

    v_idx := v_idx + 1;
  END LOOP;

  RETURN v_created;
END;
$$;

ALTER FUNCTION public.create_photo_post(uuid, text, text, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_photo_post(uuid, text, text, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_photo_post(uuid, text, text, uuid, jsonb) TO authenticated;

-- 2. Chronological Home Feed (own posts + followed active accounts, paired (created_at, id) cursor, zero N+1)
CREATE OR REPLACE FUNCTION public.get_home_feed(
  p_limit integer DEFAULT 10,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  media_type text,
  caption text,
  location text,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  comments_disabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  author_username text,
  author_full_name text,
  author_avatar_bucket text,
  author_avatar_path text,
  author_is_private boolean,
  author_is_verified boolean,
  media jsonb,
  viewer_has_liked boolean,
  viewer_has_saved boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 10), 1), 20);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  RETURN QUERY
  SELECT
    po.id,
    po.user_id,
    po.media_type,
    po.caption,
    po.location,
    po.likes_count,
    po.comments_count,
    po.shares_count,
    po.comments_disabled,
    po.created_at,
    po.updated_at,
    pr.username AS author_username,
    pr.full_name AS author_full_name,
    pr.avatar_bucket AS author_avatar_bucket,
    pr.avatar_path AS author_avatar_path,
    pr.is_private AS author_is_private,
    pr.is_verified AS author_is_verified,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pm.id,
            'sort_order', pm.sort_order,
            'media_type', pm.media_type,
            'storage_bucket', pm.storage_bucket,
            'object_path', pm.object_path,
            'thumbnail_bucket', pm.thumbnail_bucket,
            'thumbnail_path', pm.thumbnail_path,
            'mime_type', pm.mime_type,
            'width', pm.width,
            'height', pm.height
          )
          ORDER BY pm.sort_order ASC
        )
        FROM public.post_media pm
        WHERE pm.post_id = po.id
      ),
      '[]'::jsonb
    ) AS media,
    EXISTS (
      SELECT 1 FROM public.post_likes pl
      WHERE pl.post_id = po.id AND pl.user_id = v_uid
    ) AS viewer_has_liked,
    EXISTS (
      SELECT 1 FROM public.saved_posts sp
      WHERE sp.post_id = po.id AND sp.user_id = v_uid
    ) AS viewer_has_saved
  FROM public.posts po
  JOIN public.profiles pr ON pr.id = po.user_id
  WHERE po.status = 'active'
    AND pr.account_status = 'active'
    AND NOT private.is_blocked_between(v_uid, po.user_id)
    AND (
      po.user_id = v_uid
      OR EXISTS (
        SELECT 1
        FROM public.follows f
        WHERE f.follower_id = v_uid
          AND f.following_id = po.user_id
      )
    )
    AND (
      p_cursor_created_at IS NULL
      OR (po.created_at, po.id) < (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY po.created_at DESC, po.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_home_feed(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_home_feed(integer, timestamptz, uuid) TO authenticated;

-- 3. Profile Posts Grid (enforces can_view_user_content before returning rows)
CREATE OR REPLACE FUNCTION public.get_profile_posts(
  p_target_user_id uuid,
  p_limit integer DEFAULT 12,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  media_type text,
  caption text,
  location text,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  comments_disabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  author_username text,
  author_full_name text,
  author_avatar_bucket text,
  author_avatar_path text,
  author_is_private boolean,
  author_is_verified boolean,
  media jsonb,
  viewer_has_liked boolean,
  viewer_has_saved boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 12), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  IF NOT private.can_view_user_content(v_uid, p_target_user_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    po.id,
    po.user_id,
    po.media_type,
    po.caption,
    po.location,
    po.likes_count,
    po.comments_count,
    po.shares_count,
    po.comments_disabled,
    po.created_at,
    po.updated_at,
    pr.username AS author_username,
    pr.full_name AS author_full_name,
    pr.avatar_bucket AS author_avatar_bucket,
    pr.avatar_path AS author_avatar_path,
    pr.is_private AS author_is_private,
    pr.is_verified AS author_is_verified,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pm.id,
            'sort_order', pm.sort_order,
            'media_type', pm.media_type,
            'storage_bucket', pm.storage_bucket,
            'object_path', pm.object_path,
            'thumbnail_bucket', pm.thumbnail_bucket,
            'thumbnail_path', pm.thumbnail_path,
            'mime_type', pm.mime_type,
            'width', pm.width,
            'height', pm.height
          )
          ORDER BY pm.sort_order ASC
        )
        FROM public.post_media pm
        WHERE pm.post_id = po.id
      ),
      '[]'::jsonb
    ) AS media,
    EXISTS (
      SELECT 1 FROM public.post_likes pl
      WHERE pl.post_id = po.id AND pl.user_id = v_uid
    ) AS viewer_has_liked,
    EXISTS (
      SELECT 1 FROM public.saved_posts sp
      WHERE sp.post_id = po.id AND sp.user_id = v_uid
    ) AS viewer_has_saved
  FROM public.posts po
  JOIN public.profiles pr ON pr.id = po.user_id
  WHERE po.user_id = p_target_user_id
    AND po.status = 'active'
    AND pr.account_status = 'active'
    AND (
      p_cursor_created_at IS NULL
      OR (po.created_at, po.id) < (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY po.created_at DESC, po.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_profile_posts(uuid, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_profile_posts(uuid, integer, timestamptz, uuid) TO authenticated;

-- 4. Saved Posts (Strictly owner-only, hides posts that became deleted/blocked/private-unfollowed)
CREATE OR REPLACE FUNCTION public.get_saved_posts(
  p_limit integer DEFAULT 12,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  saved_id uuid,
  saved_at timestamptz,
  id uuid,
  user_id uuid,
  media_type text,
  caption text,
  location text,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  comments_disabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  author_username text,
  author_full_name text,
  author_avatar_bucket text,
  author_avatar_path text,
  author_is_private boolean,
  author_is_verified boolean,
  media jsonb,
  viewer_has_liked boolean,
  viewer_has_saved boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 12), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  RETURN QUERY
  SELECT
    sp.id AS saved_id,
    sp.created_at AS saved_at,
    po.id,
    po.user_id,
    po.media_type,
    po.caption,
    po.location,
    po.likes_count,
    po.comments_count,
    po.shares_count,
    po.comments_disabled,
    po.created_at,
    po.updated_at,
    pr.username AS author_username,
    pr.full_name AS author_full_name,
    pr.avatar_bucket AS author_avatar_bucket,
    pr.avatar_path AS author_avatar_path,
    pr.is_private AS author_is_private,
    pr.is_verified AS author_is_verified,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pm.id,
            'sort_order', pm.sort_order,
            'media_type', pm.media_type,
            'storage_bucket', pm.storage_bucket,
            'object_path', pm.object_path,
            'thumbnail_bucket', pm.thumbnail_bucket,
            'thumbnail_path', pm.thumbnail_path,
            'mime_type', pm.mime_type,
            'width', pm.width,
            'height', pm.height
          )
          ORDER BY pm.sort_order ASC
        )
        FROM public.post_media pm
        WHERE pm.post_id = po.id
      ),
      '[]'::jsonb
    ) AS media,
    EXISTS (
      SELECT 1 FROM public.post_likes pl
      WHERE pl.post_id = po.id AND pl.user_id = v_uid
    ) AS viewer_has_liked,
    true AS viewer_has_saved
  FROM public.saved_posts sp
  JOIN public.posts po ON po.id = sp.post_id
  JOIN public.profiles pr ON pr.id = po.user_id
  WHERE sp.user_id = v_uid
    AND po.status = 'active'
    AND pr.account_status = 'active'
    AND private.can_view_user_content(v_uid, po.user_id)
    AND (
      p_cursor_created_at IS NULL
      OR (sp.created_at, sp.id) < (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY sp.created_at DESC, sp.id DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_saved_posts(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_saved_posts(integer, timestamptz, uuid) TO authenticated;

-- 5. Single Post Detail
CREATE OR REPLACE FUNCTION public.get_post_detail(p_post_id uuid)
RETURNS TABLE (
  id uuid,
  user_id uuid,
  media_type text,
  caption text,
  location text,
  likes_count integer,
  comments_count integer,
  shares_count integer,
  comments_disabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  author_username text,
  author_full_name text,
  author_avatar_bucket text,
  author_avatar_path text,
  author_is_private boolean,
  author_is_verified boolean,
  media jsonb,
  viewer_has_liked boolean,
  viewer_has_saved boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_post_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    po.id,
    po.user_id,
    po.media_type,
    po.caption,
    po.location,
    po.likes_count,
    po.comments_count,
    po.shares_count,
    po.comments_disabled,
    po.created_at,
    po.updated_at,
    pr.username AS author_username,
    pr.full_name AS author_full_name,
    pr.avatar_bucket AS author_avatar_bucket,
    pr.avatar_path AS author_avatar_path,
    pr.is_private AS author_is_private,
    pr.is_verified AS author_is_verified,
    COALESCE(
      (
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'id', pm.id,
            'sort_order', pm.sort_order,
            'media_type', pm.media_type,
            'storage_bucket', pm.storage_bucket,
            'object_path', pm.object_path,
            'thumbnail_bucket', pm.thumbnail_bucket,
            'thumbnail_path', pm.thumbnail_path,
            'mime_type', pm.mime_type,
            'width', pm.width,
            'height', pm.height
          )
          ORDER BY pm.sort_order ASC
        )
        FROM public.post_media pm
        WHERE pm.post_id = po.id
      ),
      '[]'::jsonb
    ) AS media,
    EXISTS (
      SELECT 1 FROM public.post_likes pl
      WHERE pl.post_id = po.id AND pl.user_id = v_uid
    ) AS viewer_has_liked,
    EXISTS (
      SELECT 1 FROM public.saved_posts sp
      WHERE sp.post_id = po.id AND sp.user_id = v_uid
    ) AS viewer_has_saved
  FROM public.posts po
  JOIN public.profiles pr ON pr.id = po.user_id
  WHERE po.id = p_post_id
    AND po.status = 'active'
    AND pr.account_status = 'active'
    AND private.can_view_user_content(v_uid, po.user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_post_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_post_detail(uuid) TO authenticated;

-- 6. Post Comments Pagination (1-level depth, respects blocks & active post visibility)
CREATE OR REPLACE FUNCTION public.get_post_comments(
  p_post_id uuid,
  p_parent_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  post_id uuid,
  parent_id uuid,
  user_id uuid,
  body text,
  likes_count integer,
  created_at timestamptz,
  updated_at timestamptz,
  author_username text,
  author_full_name text,
  author_avatar_bucket text,
  author_avatar_path text,
  author_is_verified boolean,
  replies_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 20), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_post_id IS NULL THEN
    RAISE EXCEPTION 'Post ID is required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.post_id,
    c.parent_id,
    c.user_id,
    c.body,
    c.likes_count,
    c.created_at,
    c.updated_at,
    pr.username AS author_username,
    pr.full_name AS author_full_name,
    pr.avatar_bucket AS author_avatar_bucket,
    pr.avatar_path AS author_avatar_path,
    pr.is_verified AS author_is_verified,
    CASE
      WHEN c.parent_id IS NULL THEN (
        SELECT pg_catalog.count(*)::integer
        FROM public.comments r
        JOIN public.profiles rp ON rp.id = r.user_id
        WHERE r.parent_id = c.id
          AND r.status = 'active'
          AND rp.account_status = 'active'
          AND NOT private.is_blocked_between(v_uid, r.user_id)
      )
      ELSE 0
    END AS replies_count
  FROM public.comments c
  JOIN public.posts po ON po.id = c.post_id
  JOIN public.profiles pr ON pr.id = c.user_id
  WHERE c.post_id = p_post_id
    AND c.status = 'active'
    AND po.status = 'active'
    AND pr.account_status = 'active'
    AND private.can_view_user_content(v_uid, po.user_id)
    AND NOT private.is_blocked_between(v_uid, c.user_id)
    AND (
      (p_parent_id IS NULL AND c.parent_id IS NULL)
      OR (p_parent_id IS NOT NULL AND c.parent_id = p_parent_id)
    )
    AND (
      p_cursor_created_at IS NULL
      OR (c.created_at, c.id) > (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY c.created_at ASC, c.id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_post_comments(uuid, uuid, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_post_comments(uuid, uuid, integer, timestamptz, uuid) TO authenticated;

-- 7. Suggested Accounts (reuses Phase 3 social graph; excludes self, blocked, inactive, already followed/requested)
CREATE OR REPLACE FUNCTION public.get_suggested_accounts(
  p_limit integer DEFAULT 5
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
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 5), 1), 20);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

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
    AND NOT private.is_blocked_between(v_uid, p.id)
    AND NOT EXISTS (
      SELECT 1 FROM public.follows f
      WHERE f.follower_id = v_uid AND f.following_id = p.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.follow_requests fr
      WHERE fr.requester_id = v_uid AND fr.target_id = p.id
    )
  ORDER BY p.followers_count DESC, p.created_at DESC, p.id ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_suggested_accounts(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_suggested_accounts(integer) TO authenticated;

-- 8. Soft Delete Own Content (posts & comments in Phase 4; returns post media paths for cleanup)
CREATE OR REPLACE FUNCTION public.soft_delete_content(
  p_target_type text,
  p_target_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_media jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_target_type IS NULL OR p_target_type NOT IN ('post', 'comment') THEN
    RAISE EXCEPTION 'Unsupported content target type: %', COALESCE(p_target_type, '<null>');
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Target ID is required';
  END IF;

  IF p_target_type = 'post' THEN
    SELECT COALESCE(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'storage_bucket', pm.storage_bucket,
          'object_path', pm.object_path,
          'thumbnail_bucket', pm.thumbnail_bucket,
          'thumbnail_path', pm.thumbnail_path
        )
      ),
      '[]'::jsonb
    )
    INTO v_media
    FROM public.post_media pm
    JOIN public.posts po ON po.id = pm.post_id
    WHERE po.id = p_target_id
      AND po.user_id = v_uid
      AND po.status = 'active';

    UPDATE public.posts
    SET status = 'deleted_by_user'
    WHERE id = p_target_id
      AND user_id = v_uid
      AND status = 'active';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Post not found or unauthorized';
    END IF;

    -- Also mark active comments on the deleted post as user-unavailable cleanly
    UPDATE public.comments
    SET status = 'deleted_by_user'
    WHERE post_id = p_target_id
      AND status = 'active';

    RETURN pg_catalog.jsonb_build_object(
      'deleted', true,
      'target_type', 'post',
      'target_id', p_target_id,
      'media', v_media
    );
  END IF;

  UPDATE public.comments
  SET status = 'deleted_by_user'
  WHERE id = p_target_id
    AND user_id = v_uid
    AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found or unauthorized';
  END IF;

  -- Soft-delete active direct replies when parent top-level comment is deleted
  UPDATE public.comments
  SET status = 'deleted_by_user'
  WHERE parent_id = p_target_id
    AND status = 'active';

  RETURN pg_catalog.jsonb_build_object(
    'deleted', true,
    'target_type', 'comment',
    'target_id', p_target_id
  );
END;
$$;

ALTER FUNCTION public.soft_delete_content(text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.soft_delete_content(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_content(text, uuid) TO authenticated;

-- 9. Rate-Limited Share Counter Recording (post only in Phase 4)
CREATE OR REPLACE FUNCTION public.record_content_share(
  p_target_type text,
  p_target_id uuid
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_owner_id uuid;
  v_limit integer := 60;
  v_rate jsonb;
  v_new_count integer;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_target_type IS DISTINCT FROM 'post' THEN
    RAISE EXCEPTION 'Unsupported share target type in Phase 4';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Post ID is required';
  END IF;

  SELECT po.user_id INTO v_owner_id
  FROM public.posts po
  WHERE po.id = p_target_id
    AND po.status = 'active';

  IF NOT FOUND OR NOT private.can_view_user_content(v_uid, v_owner_id) THEN
    RAISE EXCEPTION 'Post not found or unavailable';
  END IF;

  SELECT COALESCE((ps.value #>> '{}')::integer, 60)
  INTO v_limit
  FROM public.platform_settings ps
  WHERE ps.key = 'rate_limit_shares_per_min';

  v_rate := private.check_rate_limit(v_uid, 'share', 'minute', GREATEST(COALESCE(v_limit, 60), 1));
  IF NOT COALESCE((v_rate->>'allowed')::boolean, false) THEN
    RAISE EXCEPTION 'Rate limit exceeded for shares. Retry after % seconds', COALESCE(v_rate->>'retry_after_seconds', '60');
  END IF;

  UPDATE public.posts
  SET shares_count = shares_count + 1
  WHERE id = p_target_id
    AND status = 'active'
  RETURNING shares_count INTO v_new_count;

  RETURN COALESCE(v_new_count, 0);
END;
$$;

ALTER FUNCTION public.record_content_share(text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_content_share(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_content_share(text, uuid) TO authenticated;
