-- Phase 4 Migration 11: Posts, Post Media, Likes, Comments, Saved Posts, Hashtags & Triggers
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- 1. Photo Posts (image and carousel only in Phase 4)
CREATE TABLE IF NOT EXISTS public.posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  media_type text NOT NULL CHECK (media_type IN ('image', 'carousel')),
  caption text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(caption) <= 2200),
  location text CHECK (location IS NULL OR pg_catalog.char_length(location) <= 100),
  client_upload_id uuid,
  likes_count integer NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  comments_count integer NOT NULL DEFAULT 0 CHECK (comments_count >= 0),
  shares_count integer NOT NULL DEFAULT 0 CHECK (shares_count >= 0),
  comments_disabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed_by_admin', 'deleted_by_user')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_posts_user_client_upload
  ON public.posts (user_id, client_upload_id)
  WHERE client_upload_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_posts_feed_cursor
  ON public.posts (created_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_posts_user_cursor
  ON public.posts (user_id, created_at DESC, id DESC)
  WHERE status = 'active';

CREATE OR REPLACE TRIGGER trg_posts_updated_at
  BEFORE UPDATE ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.posts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.posts TO authenticated;
GRANT UPDATE (caption, location, comments_disabled) ON TABLE public.posts TO authenticated;
GRANT ALL ON TABLE public.posts TO service_role;

CREATE POLICY posts_select_policy
  ON public.posts
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      (
        status = 'active'
        AND private.can_view_user_content((select auth.uid()), user_id)
      )
      OR private.is_admin((select auth.uid()))
    )
  );

CREATE POLICY posts_update_policy
  ON public.posts
  FOR UPDATE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
  )
  WITH CHECK (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
  );

-- 2. Normalized Post Media (1-5 images per post; direct client writes denied)
CREATE TABLE IF NOT EXISTS public.post_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  sort_order smallint NOT NULL CHECK (sort_order >= 0 AND sort_order < 5),
  media_type text NOT NULL DEFAULT 'image' CHECK (media_type = 'image'),
  storage_bucket text NOT NULL CHECK (storage_bucket IN ('public-posts', 'private-posts')),
  object_path text NOT NULL,
  thumbnail_bucket text CHECK (thumbnail_bucket IS NULL OR thumbnail_bucket IN ('public-thumbnails', 'private-thumbnails')),
  thumbnail_path text,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 31457280),
  width integer NOT NULL CHECK (width > 0 AND width <= 12000),
  height integer NOT NULL CHECK (height > 0 AND height <= 12000),
  upload_status text NOT NULL DEFAULT 'uploaded' CHECK (upload_status IN ('pending', 'uploaded', 'failed')),
  processing_status text NOT NULL DEFAULT 'ready' CHECK (processing_status IN ('none', 'processing', 'ready', 'failed')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT post_media_unique_sort UNIQUE (post_id, sort_order),
  CONSTRAINT post_media_unique_object_path UNIQUE (post_id, object_path),
  CONSTRAINT post_media_object_path_chk CHECK (
    object_path ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || post_id::text || '/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$')
  ),
  CONSTRAINT post_media_thumb_pair_chk CHECK (
    (thumbnail_bucket IS NULL) = (thumbnail_path IS NULL)
  ),
  CONSTRAINT post_media_thumb_path_chk CHECK (
    thumbnail_path IS NULL
    OR thumbnail_path ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || post_id::text || '_thumb_[A-Za-z0-9_-]+[.]webp$')
  ),
  CONSTRAINT post_media_bucket_privacy_sync_chk CHECK (
    thumbnail_bucket IS NULL
    OR (storage_bucket = 'public-posts' AND thumbnail_bucket = 'public-thumbnails')
    OR (storage_bucket = 'private-posts' AND thumbnail_bucket = 'private-thumbnails')
  )
);

CREATE INDEX IF NOT EXISTS idx_post_media_post
  ON public.post_media (post_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_post_media_storage_lookup
  ON public.post_media (storage_bucket, object_path);

CREATE INDEX IF NOT EXISTS idx_post_media_thumbnail_lookup
  ON public.post_media (thumbnail_bucket, thumbnail_path)
  WHERE thumbnail_path IS NOT NULL;

ALTER TABLE public.post_media ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.post_media FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.post_media TO authenticated;
GRANT ALL ON TABLE public.post_media TO service_role;

CREATE POLICY post_media_select_policy
  ON public.post_media
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND (
          (
            po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
          )
          OR private.is_admin((select auth.uid()))
        )
    )
  );

-- 3. Post Likes
CREATE TABLE IF NOT EXISTS public.post_likes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT post_likes_unique_pair UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_post_likes_post
  ON public.post_likes (post_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_likes_user
  ON public.post_likes (user_id, created_at DESC);

ALTER TABLE public.post_likes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.post_likes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.post_likes TO authenticated;
GRANT ALL ON TABLE public.post_likes TO service_role;

CREATE POLICY post_likes_select_policy
  ON public.post_likes
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between((select auth.uid()), user_id)
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND (
          (
            po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
          )
          OR private.is_admin((select auth.uid()))
        )
    )
  );

CREATE POLICY post_likes_insert_policy
  ON public.post_likes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND po.status = 'active'
        AND private.can_view_user_content((select auth.uid()), po.user_id)
    )
  );

CREATE POLICY post_likes_delete_policy
  ON public.post_likes
  FOR DELETE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

-- 4. Comments (Photo posts only in Phase 4, max 1 reply level)
CREATE TABLE IF NOT EXISTS public.comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL DEFAULT 'post' CHECK (target_type = 'post'),
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.comments(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(body)) BETWEEN 1 AND 1000),
  likes_count integer NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed_by_admin', 'deleted_by_user')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT comments_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_comments_post_top_cursor
  ON public.comments (post_id, created_at ASC, id ASC)
  WHERE status = 'active' AND parent_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_comments_parent_cursor
  ON public.comments (parent_id, created_at ASC, id ASC)
  WHERE status = 'active' AND parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_comments_user_created
  ON public.comments (user_id, created_at DESC);

CREATE OR REPLACE TRIGGER trg_comments_updated_at
  BEFORE UPDATE ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.comments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.comments TO authenticated;
GRANT INSERT (post_id, parent_id, body) ON TABLE public.comments TO authenticated;
GRANT UPDATE (body) ON TABLE public.comments TO authenticated;
GRANT ALL ON TABLE public.comments TO service_role;

CREATE POLICY comments_select_policy
  ON public.comments
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      (
        status = 'active'
        AND NOT private.is_blocked_between((select auth.uid()), user_id)
        AND EXISTS (
          SELECT 1
          FROM public.posts po
          WHERE po.id = post_id
            AND po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
        )
      )
      OR private.is_admin((select auth.uid()))
    )
  );

CREATE POLICY comments_insert_policy
  ON public.comments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND target_type = 'post'
    AND status = 'active'
    AND likes_count = 0
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY comments_update_policy
  ON public.comments
  FOR UPDATE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND po.status = 'active'
        AND private.can_view_user_content((select auth.uid()), po.user_id)
    )
  )
  WITH CHECK (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND po.status = 'active'
        AND private.can_view_user_content((select auth.uid()), po.user_id)
    )
  );

-- 5. Saved Posts (Strictly owner-only, re-checking post visibility on every read)
CREATE TABLE IF NOT EXISTS public.saved_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT saved_posts_unique_pair UNIQUE (post_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_posts_user_cursor
  ON public.saved_posts (user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_saved_posts_post
  ON public.saved_posts (post_id);

ALTER TABLE public.saved_posts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.saved_posts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.saved_posts TO authenticated;
GRANT ALL ON TABLE public.saved_posts TO service_role;

CREATE POLICY saved_posts_select_policy
  ON public.saved_posts
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND po.status = 'active'
        AND private.can_view_user_content((select auth.uid()), po.user_id)
    )
  );

CREATE POLICY saved_posts_insert_policy
  ON public.saved_posts
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND po.status = 'active'
        AND private.can_view_user_content((select auth.uid()), po.user_id)
    )
  );

CREATE POLICY saved_posts_delete_policy
  ON public.saved_posts
  FOR DELETE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

-- 6. Hashtags & Post Hashtags (trigger-maintained; direct client writes denied)
CREATE TABLE IF NOT EXISTS public.hashtags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tag text NOT NULL CHECK (tag ~ '^[a-z0-9_]{1,50}$'),
  usage_count bigint NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT hashtags_tag_unique UNIQUE (tag)
);

CREATE INDEX IF NOT EXISTS idx_hashtags_tag_trgm
  ON public.hashtags USING gin (tag extensions.gin_trgm_ops);

CREATE TABLE IF NOT EXISTS public.post_hashtags (
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  hashtag_id uuid NOT NULL REFERENCES public.hashtags(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, hashtag_id)
);

CREATE INDEX IF NOT EXISTS idx_post_hashtags_hashtag
  ON public.post_hashtags (hashtag_id, post_id);

ALTER TABLE public.hashtags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_hashtags ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hashtags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.hashtags TO authenticated;
GRANT ALL ON TABLE public.hashtags TO service_role;

REVOKE ALL ON TABLE public.post_hashtags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.post_hashtags TO authenticated;
GRANT ALL ON TABLE public.post_hashtags TO service_role;

CREATE POLICY hashtags_select_policy
  ON public.hashtags
  FOR SELECT
  TO authenticated
  USING (private.is_active_user((select auth.uid())));

CREATE POLICY post_hashtags_select_policy
  ON public.post_hashtags
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.posts po
      WHERE po.id = post_id
        AND (
          (
            po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
          )
          OR private.is_admin((select auth.uid()))
        )
    )
  );

-- 7. Atomic Triggers: Post Counts, Likes Counts, Comment Validation & Counts, Hashtags, Privacy Transition Guards
CREATE OR REPLACE FUNCTION private.sync_profile_posts_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'active' THEN
      UPDATE public.profiles SET posts_count = posts_count + 1 WHERE id = NEW.user_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'active' AND NEW.status <> 'active' THEN
      UPDATE public.profiles SET posts_count = GREATEST(0, posts_count - 1) WHERE id = NEW.user_id;
    ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
      UPDATE public.profiles SET posts_count = posts_count + 1 WHERE id = NEW.user_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status = 'active' THEN
      UPDATE public.profiles SET posts_count = GREATEST(0, posts_count - 1) WHERE id = OLD.user_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_profile_posts_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_profile_posts_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_posts_sync_count
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_profile_posts_count();

CREATE OR REPLACE FUNCTION private.sync_post_likes_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.posts SET likes_count = likes_count + 1 WHERE id = NEW.post_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.posts SET likes_count = GREATEST(0, likes_count - 1) WHERE id = OLD.post_id;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_post_likes_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_post_likes_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_post_likes_sync_count
  AFTER INSERT OR DELETE ON public.post_likes
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_post_likes_count();

CREATE OR REPLACE FUNCTION private.validate_comment_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_post public.posts%ROWTYPE;
  v_parent public.comments%ROWTYPE;
  v_limit integer := 30;
  v_rate jsonb;
BEGIN
  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Authenticated caller mismatch on comment insert';
  END IF;

  IF NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active account required to comment';
  END IF;

  NEW.body := pg_catalog.btrim(NEW.body);

  SELECT * INTO v_post
  FROM public.posts p
  WHERE p.id = NEW.post_id;

  IF NOT FOUND OR v_post.status <> 'active' THEN
    RAISE EXCEPTION 'Post not found or unavailable';
  END IF;

  IF v_post.comments_disabled THEN
    RAISE EXCEPTION 'Comments are disabled for this post';
  END IF;

  IF NOT private.can_view_user_content(v_uid, v_post.user_id) THEN
    RAISE EXCEPTION 'You do not have permission to comment on this post';
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    SELECT * INTO v_parent
    FROM public.comments c
    WHERE c.id = NEW.parent_id;

    IF NOT FOUND OR v_parent.status <> 'active' THEN
      RAISE EXCEPTION 'Parent comment not found or removed';
    END IF;

    IF v_parent.post_id IS DISTINCT FROM NEW.post_id OR v_parent.target_type IS DISTINCT FROM NEW.target_type THEN
      RAISE EXCEPTION 'Reply must reference a parent comment on the same post';
    END IF;

    IF v_parent.parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'Replies are limited to one level deep';
    END IF;

    IF private.is_blocked_between(v_uid, v_parent.user_id) THEN
      RAISE EXCEPTION 'Cannot reply due to a block relationship';
    END IF;
  END IF;

  SELECT COALESCE((ps.value #>> '{}')::integer, 30)
  INTO v_limit
  FROM public.platform_settings ps
  WHERE ps.key = 'rate_limit_comments_per_min';

  v_rate := private.check_rate_limit(v_uid, 'comment', 'minute', GREATEST(COALESCE(v_limit, 30), 1));
  IF NOT COALESCE((v_rate->>'allowed')::boolean, false) THEN
    RAISE EXCEPTION 'Rate limit exceeded for comments. Retry after % seconds', COALESCE(v_rate->>'retry_after_seconds', '60');
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.validate_comment_insert() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.validate_comment_insert() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_comments_validate_insert
  BEFORE INSERT ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_comment_insert();

CREATE OR REPLACE FUNCTION private.sync_post_comments_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'active' THEN
      UPDATE public.posts SET comments_count = comments_count + 1 WHERE id = NEW.post_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'active' AND NEW.status <> 'active' THEN
      UPDATE public.posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = NEW.post_id;
    ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
      UPDATE public.posts SET comments_count = comments_count + 1 WHERE id = NEW.post_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status = 'active' THEN
      UPDATE public.posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = OLD.post_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_post_comments_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_post_comments_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_comments_sync_count
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_post_comments_count();

CREATE OR REPLACE FUNCTION private.sync_post_hashtags()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tags text[];
  v_tag text;
  v_hid uuid;
  v_removed_ids uuid[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT pg_catalog.array_agg(ph.hashtag_id)
    INTO v_removed_ids
    FROM public.post_hashtags ph
    WHERE ph.post_id = OLD.id;

    DELETE FROM public.post_hashtags WHERE post_id = OLD.id;
    IF v_removed_ids IS NOT NULL THEN
      UPDATE public.hashtags
      SET usage_count = GREATEST(0, usage_count - 1)
      WHERE id = ANY(v_removed_ids);
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.status <> 'active' THEN
    SELECT pg_catalog.array_agg(ph.hashtag_id)
    INTO v_removed_ids
    FROM public.post_hashtags ph
    WHERE ph.post_id = NEW.id;

    DELETE FROM public.post_hashtags WHERE post_id = NEW.id;
    IF v_removed_ids IS NOT NULL THEN
      UPDATE public.hashtags
      SET usage_count = GREATEST(0, usage_count - 1)
      WHERE id = ANY(v_removed_ids);
    END IF;
    RETURN NEW;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg_catalog.lower(m[1]) ORDER BY pg_catalog.lower(m[1])), ARRAY[]::text[])
  INTO v_tags
  FROM pg_catalog.regexp_matches(COALESCE(NEW.caption, ''), '#([a-zA-Z0-9_]{1,50})', 'g') AS m;

  SELECT pg_catalog.array_agg(ph.hashtag_id)
  INTO v_removed_ids
  FROM public.post_hashtags ph
  JOIN public.hashtags h ON h.id = ph.hashtag_id
  WHERE ph.post_id = NEW.id
    AND NOT (h.tag = ANY(v_tags));

  IF v_removed_ids IS NOT NULL THEN
    DELETE FROM public.post_hashtags
    WHERE post_id = NEW.id
      AND hashtag_id = ANY(v_removed_ids);

    UPDATE public.hashtags
    SET usage_count = GREATEST(0, usage_count - 1)
    WHERE id = ANY(v_removed_ids);
  END IF;

  FOREACH v_tag IN ARRAY v_tags LOOP
    INSERT INTO public.hashtags (tag, usage_count)
    VALUES (v_tag, 0)
    ON CONFLICT (tag) DO NOTHING;

    SELECT id INTO v_hid FROM public.hashtags WHERE tag = v_tag;

    INSERT INTO public.post_hashtags (post_id, hashtag_id)
    VALUES (NEW.id, v_hid)
    ON CONFLICT (post_id, hashtag_id) DO NOTHING;

    IF FOUND THEN
      UPDATE public.hashtags SET usage_count = usage_count + 1 WHERE id = v_hid;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.sync_post_hashtags() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_post_hashtags() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_posts_sync_hashtags
  AFTER INSERT OR UPDATE OF caption, status OR DELETE ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_post_hashtags();

-- 8. Account Privacy Transition Concurrency Guard & Migration Job Trigger
CREATE OR REPLACE FUNCTION private.guard_profile_privacy_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_private IS DISTINCT FROM OLD.is_private THEN
    IF EXISTS (
      SELECT 1
      FROM public.media_privacy_migrations m
      WHERE m.user_id = NEW.id
        AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')
    ) THEN
      RAISE EXCEPTION 'Account privacy cannot be changed while a media privacy migration is unresolved (pending, processing, cleanup_pending, or failed)';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.guard_profile_privacy_transition() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_profile_privacy_transition() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_profiles_guard_privacy_transition
  BEFORE UPDATE OF is_private ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_profile_privacy_transition();

CREATE OR REPLACE FUNCTION private.enqueue_profile_privacy_migration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_target_bucket text := CASE WHEN NEW.is_private THEN 'private-posts' ELSE 'public-posts' END;
  v_target_thumb_bucket text := CASE WHEN NEW.is_private THEN 'private-thumbnails' ELSE 'public-thumbnails' END;
  v_pending_count integer := 0;
BEGIN
  IF NEW.is_private IS NOT DISTINCT FROM OLD.is_private THEN
    RETURN NEW;
  END IF;

  SELECT pg_catalog.count(*)::integer
  INTO v_pending_count
  FROM public.post_media pm
  JOIN public.posts po ON po.id = pm.post_id
  WHERE po.user_id = NEW.id
    AND (
      pm.storage_bucket <> v_target_bucket
      OR (pm.thumbnail_path IS NOT NULL AND pm.thumbnail_bucket <> v_target_thumb_bucket)
    );

  IF v_pending_count > 0 THEN
    INSERT INTO public.media_privacy_migrations (user_id, direction, status, total_items, migrated_items)
    VALUES (
      NEW.id,
      CASE WHEN NEW.is_private THEN 'to_private' ELSE 'to_public' END,
      'pending',
      v_pending_count,
      0
    );

    UPDATE public.profiles
    SET privacy_sync_status = CASE WHEN NEW.is_private THEN 'migrating_to_private' ELSE 'migrating_to_public' END
    WHERE id = NEW.id;
  ELSE
    UPDATE public.profiles
    SET privacy_sync_status = 'idle'
    WHERE id = NEW.id
      AND privacy_sync_status <> 'idle';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.enqueue_profile_privacy_migration() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.enqueue_profile_privacy_migration() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_profiles_enqueue_privacy_migration
  AFTER UPDATE OF is_private ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.enqueue_profile_privacy_migration();
