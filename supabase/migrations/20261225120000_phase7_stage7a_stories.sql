-- Phase 7 Stage 7A: Stories, Story Views, Story Reactions, Storage Bucket & Cleanup RPCs
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Stories Table
CREATE TABLE IF NOT EXISTS public.stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  media_type text NOT NULL CHECK (media_type IN ('image', 'video')),
  storage_bucket text NOT NULL DEFAULT 'stories' CHECK (storage_bucket = 'stories'),
  object_path text NOT NULL,
  thumbnail_bucket text CHECK (thumbnail_bucket IS NULL OR thumbnail_bucket = 'stories'),
  thumbnail_path text,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 20971520),
  duration_seconds numeric(5,2) CHECK (duration_seconds IS NULL OR (duration_seconds > 0 AND duration_seconds <= 30)),
  caption text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(caption) <= 500),
  is_archived boolean NOT NULL DEFAULT false,
  views_count integer NOT NULL DEFAULT 0 CHECK (views_count >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted_by_user', 'deleted_by_admin', 'expired_cleaned')),
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '24 hours'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT stories_object_path_chk CHECK (
    object_path ~ ('^' || user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp|mp4|webm)$')
  ),
  CONSTRAINT stories_thumb_path_chk CHECK (
    thumbnail_path IS NULL
    OR thumbnail_path ~ ('^' || user_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_story_thumb_[A-Za-z0-9_-]+[.]webp$')
  )
);

CREATE INDEX IF NOT EXISTS idx_stories_user_active_expires
  ON public.stories (user_id, expires_at DESC, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_stories_cleanup_expired
  ON public.stories (expires_at ASC)
  WHERE status = 'active' AND is_archived = false;

ALTER TABLE public.stories ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stories FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.stories TO authenticated;
GRANT ALL ON TABLE public.stories TO service_role;

CREATE POLICY stories_select_policy
  ON public.stories
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND status = 'active'
    AND (
      (
        expires_at > pg_catalog.now()
        AND private.can_view_user_content((select auth.uid()), user_id)
      )
      OR (
        user_id = (select auth.uid())
        AND is_archived = true
      )
    )
  );

-- 2. Story Views Table
CREATE TABLE IF NOT EXISTS public.story_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id uuid NOT NULL REFERENCES public.stories(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT story_views_unique UNIQUE (story_id, viewer_id)
);

CREATE INDEX IF NOT EXISTS idx_story_views_story_viewed_at
  ON public.story_views (story_id, viewed_at DESC);

ALTER TABLE public.story_views ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.story_views FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.story_views TO authenticated;
GRANT ALL ON TABLE public.story_views TO service_role;

CREATE POLICY story_views_select_policy
  ON public.story_views
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      viewer_id = (select auth.uid())
      OR EXISTS (
        SELECT 1 FROM public.stories s
        WHERE s.id = story_id
          AND s.user_id = (select auth.uid())
      )
    )
  );

-- 3. Story Reactions Table
CREATE TABLE IF NOT EXISTS public.story_reactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  story_id uuid NOT NULL REFERENCES public.stories(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  reaction text NOT NULL CHECK (reaction IN ('heart', 'fire', 'laugh', 'wow', 'clap')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT story_reactions_unique UNIQUE (story_id, user_id)
);

ALTER TABLE public.story_reactions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.story_reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.story_reactions TO authenticated;
GRANT INSERT (story_id, reaction) ON TABLE public.story_reactions TO authenticated;
GRANT UPDATE (reaction) ON TABLE public.story_reactions TO authenticated;
GRANT ALL ON TABLE public.story_reactions TO service_role;

CREATE POLICY story_reactions_select_policy
  ON public.story_reactions
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      user_id = (select auth.uid())
      OR EXISTS (
        SELECT 1 FROM public.stories s
        WHERE s.id = story_id
          AND s.user_id = (select auth.uid())
      )
    )
  );

CREATE POLICY story_reactions_insert_policy
  ON public.story_reactions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.stories s
      WHERE s.id = story_id
        AND s.status = 'active'
        AND s.expires_at > pg_catalog.now()
        AND private.can_view_user_content((select auth.uid()), s.user_id)
    )
  );

CREATE POLICY story_reactions_update_policy
  ON public.story_reactions
  FOR UPDATE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.stories s
      WHERE s.id = story_id
        AND s.status = 'active'
        AND s.expires_at > pg_catalog.now()
        AND private.can_view_user_content((select auth.uid()), s.user_id)
    )
  )
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.stories s
      WHERE s.id = story_id
        AND s.status = 'active'
        AND s.expires_at > pg_catalog.now()
        AND private.can_view_user_content((select auth.uid()), s.user_id)
    )
  );

CREATE POLICY story_reactions_delete_policy
  ON public.story_reactions
  FOR DELETE
  TO authenticated
  USING (user_id = (select auth.uid()) AND private.is_active_user((select auth.uid())));

-- 4. Private 'stories' Storage Bucket (20 MiB cap) & RLS
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'stories',
  'stories',
  false,
  20971520,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY stories_storage_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'stories'
    AND private.is_active_user((select auth.uid()))
    AND (
      name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp|mp4|webm)$')
      OR name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_story_thumb_[A-Za-z0-9_-]+[.]webp$')
    )
  );

CREATE POLICY stories_storage_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'stories'
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1 FROM public.stories s
      WHERE s.storage_bucket = 'stories'
        AND (s.object_path = name OR s.thumbnail_path = name)
        AND s.status = 'active'
        AND (
          (s.expires_at > pg_catalog.now() AND private.can_view_user_content((select auth.uid()), s.user_id))
          OR (s.user_id = (select auth.uid()) AND s.is_archived = true)
        )
    )
  );

CREATE POLICY stories_storage_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'stories'
    AND private.is_active_user((select auth.uid()))
    AND pg_catalog.split_part(name, '/', 1) = (select auth.uid())::text
  );

-- 5. Story RPCs
CREATE OR REPLACE FUNCTION public.create_story(
  p_story_id uuid,
  p_media_type text,
  p_object_path text,
  p_thumbnail_path text DEFAULT NULL,
  p_mime_type text DEFAULT 'image/jpeg',
  p_byte_size bigint DEFAULT 0,
  p_duration_seconds numeric DEFAULT NULL,
  p_caption text DEFAULT ''
)
RETURNS public.stories
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_rate jsonb;
  v_obj_meta jsonb;
  v_created public.stories%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_story_id IS NULL OR p_media_type NOT IN ('image', 'video') THEN
    RAISE EXCEPTION 'Invalid story parameters' USING ERRCODE = '22023';
  END IF;

  IF p_object_path IS NULL OR p_object_path NOT LIKE (v_uid::text || '/' || p_story_id::text || '/%') THEN
    RAISE EXCEPTION 'Invalid story object path ownership' USING ERRCODE = '42501';
  END IF;

  v_rate := private.check_rate_limit(v_uid, 'story_create', 'day', 20);
  IF NOT COALESCE((v_rate->>'allowed')::boolean, false) THEN
    RAISE EXCEPTION 'Daily story limit reached. Retry after % seconds', COALESCE(v_rate->>'retry_after_seconds', '3600')
      USING ERRCODE = 'P0001';
  END IF;

  SELECT obj.metadata INTO v_obj_meta
  FROM storage.objects obj
  WHERE obj.bucket_id = 'stories'
    AND obj.name = p_object_path;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Story media object does not exist in storage' USING ERRCODE = '22023';
  END IF;

  IF COALESCE((v_obj_meta->>'size')::bigint, 0) <> p_byte_size OR p_byte_size < 1 OR p_byte_size > 20971520 THEN
    RAISE EXCEPTION 'Story media size mismatch' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.stories (
    id, user_id, media_type, storage_bucket, object_path,
    thumbnail_bucket, thumbnail_path, mime_type, byte_size,
    duration_seconds, caption
  )
  VALUES (
    p_story_id, v_uid, p_media_type, 'stories', p_object_path,
    CASE WHEN p_thumbnail_path IS NOT NULL THEN 'stories' ELSE NULL END,
    p_thumbnail_path, p_mime_type, p_byte_size,
    p_duration_seconds, COALESCE(p_caption, '')
  )
  RETURNING * INTO v_created;

  RETURN v_created;
END;
$$;

ALTER FUNCTION public.create_story(uuid, text, text, text, text, bigint, numeric, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_story(uuid, text, text, text, text, bigint, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_story(uuid, text, text, text, text, bigint, numeric, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_story_tray()
RETURNS TABLE (
  id uuid,
  user_id uuid,
  username text,
  full_name text,
  avatar_bucket text,
  avatar_path text,
  media_type text,
  storage_bucket text,
  object_path text,
  thumbnail_bucket text,
  thumbnail_path text,
  mime_type text,
  duration_seconds numeric,
  caption text,
  views_count integer,
  expires_at timestamptz,
  created_at timestamptz,
  viewer_has_seen boolean,
  viewer_reaction text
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
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.user_id,
    pr.username,
    pr.full_name,
    pr.avatar_bucket,
    pr.avatar_path,
    s.media_type,
    s.storage_bucket,
    s.object_path,
    s.thumbnail_bucket,
    s.thumbnail_path,
    s.mime_type,
    s.duration_seconds,
    s.caption,
    s.views_count,
    s.expires_at,
    s.created_at,
    (
      s.user_id = v_uid
      OR EXISTS (
        SELECT 1 FROM public.story_views sv
        WHERE sv.story_id = s.id AND sv.viewer_id = v_uid
      )
    ) AS viewer_has_seen,
    (
      SELECT sr.reaction FROM public.story_reactions sr
      WHERE sr.story_id = s.id AND sr.user_id = v_uid
      LIMIT 1
    ) AS viewer_reaction
  FROM public.stories s
  JOIN public.profiles pr ON pr.id = s.user_id
  WHERE s.status = 'active'
    AND s.expires_at > pg_catalog.now()
    AND pr.account_status = 'active'
    AND NOT private.is_blocked_between(v_uid, s.user_id)
    AND (
      s.user_id = v_uid
      OR EXISTS (
        SELECT 1 FROM public.follows f
        WHERE f.follower_id = v_uid AND f.following_id = s.user_id
      )
    )
  ORDER BY
    (s.user_id = v_uid) DESC,
    EXISTS (
      SELECT 1 FROM public.story_views sv
      WHERE sv.story_id = s.id AND sv.viewer_id = v_uid
    ) ASC,
    s.created_at ASC;
END;
$$;

ALTER FUNCTION public.get_story_tray() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_story_tray() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_story_tray() TO authenticated;

CREATE OR REPLACE FUNCTION public.record_story_view(p_story_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_story public.stories%ROWTYPE;
  v_inserted integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_story
  FROM public.stories s
  WHERE s.id = p_story_id
    AND s.status = 'active'
    AND s.expires_at > pg_catalog.now();

  IF NOT FOUND OR NOT private.can_view_user_content(v_uid, v_story.user_id) THEN
    RAISE EXCEPTION 'Story not found or unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_story.user_id = v_uid THEN
    RETURN pg_catalog.jsonb_build_object('counted', false, 'self_view', true);
  END IF;

  INSERT INTO public.story_views (story_id, viewer_id)
  VALUES (p_story_id, v_uid)
  ON CONFLICT (story_id, viewer_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted > 0 THEN
    UPDATE public.stories
    SET views_count = views_count + 1
    WHERE id = p_story_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object('counted', v_inserted > 0, 'self_view', false);
END;
$$;

ALTER FUNCTION public.record_story_view(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_story_view(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_story_view(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_story_viewers(p_story_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE (
  viewer_id uuid,
  username text,
  full_name text,
  viewed_at timestamptz,
  reaction text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.stories s
    WHERE s.id = p_story_id AND s.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'Not authorized to view story viewers' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    sv.viewer_id,
    pr.username,
    pr.full_name,
    sv.viewed_at,
    sr.reaction
  FROM public.story_views sv
  JOIN public.profiles pr ON pr.id = sv.viewer_id
  LEFT JOIN public.story_reactions sr
    ON sr.story_id = sv.story_id AND sr.user_id = sv.viewer_id
  WHERE sv.story_id = p_story_id
    AND pr.account_status = 'active'
  ORDER BY sv.viewed_at DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_story_viewers(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_story_viewers(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_story_viewers(uuid, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.soft_delete_story(p_story_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.stories
  SET status = 'deleted_by_user'
  WHERE id = p_story_id
    AND user_id = v_uid
    AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Story not found or unauthorized' USING ERRCODE = 'P0002';
  END IF;

  RETURN pg_catalog.jsonb_build_object('deleted', true, 'story_id', p_story_id);
END;
$$;

ALTER FUNCTION public.soft_delete_story(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.soft_delete_story(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_story(uuid) TO authenticated;

-- 6. Internal Cleanup RPCs (service_role only; never deletes is_archived = true)
CREATE OR REPLACE FUNCTION public._internal_claim_expired_stories(p_limit integer DEFAULT 25)
RETURNS TABLE (
  id uuid,
  storage_bucket text,
  object_path text,
  thumbnail_bucket text,
  thumbnail_path text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
BEGIN
  RETURN QUERY
  SELECT s.id, s.storage_bucket, s.object_path, s.thumbnail_bucket, s.thumbnail_path
  FROM public.stories s
  WHERE (
    (s.status = 'active' AND s.is_archived = false AND s.expires_at <= pg_catalog.now())
    OR s.status IN ('deleted_by_user', 'deleted_by_admin')
  )
  ORDER BY s.expires_at ASC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public._internal_claim_expired_stories(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_expired_stories(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_expired_stories(integer) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_mark_story_cleaned(p_story_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.stories
  SET status = 'expired_cleaned'
  WHERE id = p_story_id
    AND (
      (status = 'active' AND is_archived = false AND expires_at <= pg_catalog.now())
      OR status IN ('deleted_by_user', 'deleted_by_admin')
    );
  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_mark_story_cleaned(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_mark_story_cleaned(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_mark_story_cleaned(uuid) TO service_role;
