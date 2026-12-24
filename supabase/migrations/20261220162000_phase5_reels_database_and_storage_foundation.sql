-- Phase 5 Migration 14: Reels & Video Database, Storage-Object Serialization & Private Storage Foundation
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- ============================================================================
-- 1. Platform Settings & Rate Limits Bigint Upgrade
-- ============================================================================

INSERT INTO public.platform_settings (key, value, description)
VALUES
  ('max_reel_seconds', '60'::jsonb, 'Maximum Reel duration in seconds (DEC-03)'),
  ('max_reel_mb', '35'::jsonb, 'Maximum individual Reel video size in MB (Phase 5)'),
  ('daily_upload_mb_limit', '150'::jsonb, 'Maximum finalized Reel video upload MB per user per UTC day (Phase 5)'),
  ('daily_temp_upload_mb_limit', '250'::jsonb, 'Maximum cumulative temporary Reel upload MB per user per UTC day (Phase 5)'),
  ('daily_reel_limit', '20'::jsonb, 'Maximum finalized Reels published per user per UTC day (DEC-10)'),
  ('rate_limit_reel_views_per_min', '120'::jsonb, 'Maximum reel view recordings per user per minute (DEC-10)'),
  ('rate_limit_comments_per_min', '30'::jsonb, 'Maximum comments per user per minute (DEC-10)'),
  ('rate_limit_shares_per_min', '60'::jsonb, 'Maximum post/reel share recordings per user per minute (DEC-10)')
ON CONFLICT (key) DO UPDATE
SET
  value = EXCLUDED.value,
  description = EXCLUDED.description;

DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname
  INTO v_con
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'private.rate_limits'::regclass
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%request_count >= 1%';

  IF v_con IS NOT NULL THEN
    EXECUTE pg_catalog.format('ALTER TABLE private.rate_limits DROP CONSTRAINT %I', v_con);
  END IF;
END;
$$;

ALTER TABLE private.rate_limits
  ALTER COLUMN request_count TYPE bigint,
  ALTER COLUMN request_count SET DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'private.rate_limits'::regclass
      AND conname = 'rate_limits_request_count_non_neg'
  ) THEN
    ALTER TABLE private.rate_limits
      ADD CONSTRAINT rate_limits_request_count_non_neg CHECK (request_count >= 0);
  END IF;
END;
$$;

-- ============================================================================
-- 2. Phase 4 post_media.pointer_version & private.storage_object_states
-- ============================================================================

ALTER TABLE public.post_media
  ADD COLUMN IF NOT EXISTS pointer_version bigint NOT NULL DEFAULT 1 CHECK (pointer_version >= 1);

CREATE TABLE IF NOT EXISTS private.storage_object_states (
  storage_bucket text NOT NULL,
  object_path text NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'deleting', 'deleted')),
  claim_token uuid,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (storage_bucket, object_path)
);

CREATE OR REPLACE TRIGGER trg_storage_object_states_updated_at
  BEFORE UPDATE ON private.storage_object_states
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

REVOKE ALL ON TABLE private.storage_object_states FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.storage_object_states TO service_role;

INSERT INTO private.storage_object_states (storage_bucket, object_path, state)
SELECT pm.storage_bucket, pm.object_path, 'active'
FROM public.post_media pm
ON CONFLICT (storage_bucket, object_path) DO NOTHING;

INSERT INTO private.storage_object_states (storage_bucket, object_path, state)
SELECT pm.thumbnail_bucket, pm.thumbnail_path, 'active'
FROM public.post_media pm
WHERE pm.thumbnail_bucket IS NOT NULL
  AND pm.thumbnail_path IS NOT NULL
ON CONFLICT (storage_bucket, object_path) DO NOTHING;

-- ============================================================================
-- 3. Reels, Upload Sessions, Likes, Saved Reels, Views & Hashtags
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.reels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  storage_bucket text NOT NULL CHECK (storage_bucket = 'private-reels'),
  object_path text NOT NULL,
  thumbnail_bucket text NOT NULL CHECK (thumbnail_bucket = 'private-thumbnails'),
  thumbnail_path text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('video/mp4', 'video/webm')),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 36700160),
  width integer NOT NULL CHECK (width > 0 AND width <= 4096),
  height integer NOT NULL CHECK (height > 0 AND height <= 4096),
  duration_seconds numeric(5,2) NOT NULL CHECK (duration_seconds > 0 AND duration_seconds <= 60),
  codec_info text CHECK (codec_info IS NULL OR pg_catalog.char_length(codec_info) <= 120),
  caption text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(caption) <= 2200),
  audio_title text NOT NULL DEFAULT 'Original Audio' CHECK (pg_catalog.char_length(audio_title) BETWEEN 1 AND 120),
  pointer_version bigint NOT NULL DEFAULT 1 CHECK (pointer_version >= 1),
  upload_status text NOT NULL DEFAULT 'uploaded' CHECK (upload_status IN ('uploaded', 'failed')),
  processing_status text NOT NULL DEFAULT 'ready' CHECK (processing_status IN ('none', 'processing', 'ready', 'failed')),
  processing_error text CHECK (processing_error IS NULL OR pg_catalog.char_length(processing_error) <= 300),
  idempotency_key uuid,
  views_count bigint NOT NULL DEFAULT 0 CHECK (views_count >= 0),
  likes_count integer NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  comments_count integer NOT NULL DEFAULT 0 CHECK (comments_count >= 0),
  shares_count integer NOT NULL DEFAULT 0 CHECK (shares_count >= 0),
  saves_count integer NOT NULL DEFAULT 0 CHECK (saves_count >= 0),
  comments_disabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed_by_admin', 'deleted_by_user')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT reels_object_path_chk CHECK (
    object_path ~ ('^' || user_id::text || '/' || id::text || '/[A-Za-z0-9_-]+[.](mp4|webm)$')
  ),
  CONSTRAINT reels_thumb_path_chk CHECK (
    thumbnail_path ~ ('^' || user_id::text || '/' || id::text || '_reel_thumb_[A-Za-z0-9_-]+[.]webp$')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_reels_user_idempotency
  ON public.reels (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reels_feed_cursor
  ON public.reels (created_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_reels_user_cursor
  ON public.reels (user_id, created_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_reels_trending
  ON public.reels (views_count DESC, likes_count DESC, created_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_reels_storage_lookup
  ON public.reels (storage_bucket, object_path);

CREATE INDEX IF NOT EXISTS idx_reels_thumbnail_lookup
  ON public.reels (thumbnail_bucket, thumbnail_path);

CREATE OR REPLACE TRIGGER trg_reels_updated_at
  BEFORE UPDATE ON public.reels
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.reels ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reels FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reels TO authenticated;
GRANT UPDATE (caption, comments_disabled) ON TABLE public.reels TO authenticated;
GRANT ALL ON TABLE public.reels TO service_role;

CREATE POLICY reels_select_policy
  ON public.reels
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

CREATE POLICY reels_update_policy
  ON public.reels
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

CREATE TABLE IF NOT EXISTS public.reel_upload_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  idempotency_key uuid NOT NULL,
  expected_bytes bigint CHECK (expected_bytes IS NULL OR (expected_bytes >= 1 AND expected_bytes <= 36700160)),
  expected_mime_type text NOT NULL CHECK (expected_mime_type IN ('video/mp4', 'video/webm')),
  expected_duration_seconds numeric(5,2) NOT NULL CHECK (expected_duration_seconds > 0 AND expected_duration_seconds <= 60),
  storage_bucket text NOT NULL DEFAULT 'private-reels' CHECK (storage_bucket = 'private-reels'),
  object_path text NOT NULL,
  thumbnail_bucket text NOT NULL DEFAULT 'private-thumbnails' CHECK (thumbnail_bucket = 'private-thumbnails'),
  thumbnail_path text NOT NULL,
  reserved_bytes bigint NOT NULL DEFAULT 36700160 CHECK (reserved_bytes = 36700160),
  temp_reserved_bytes bigint NOT NULL DEFAULT 37748736 CHECK (temp_reserved_bytes = 37748736),
  verified_video_bytes bigint CHECK (verified_video_bytes IS NULL OR (verified_video_bytes >= 1 AND verified_video_bytes <= 36700160)),
  verified_thumb_bytes bigint CHECK (verified_thumb_bytes IS NULL OR (verified_thumb_bytes >= 1 AND verified_thumb_bytes <= 1048576)),
  verified_width integer CHECK (verified_width IS NULL OR (verified_width >= 1 AND verified_width <= 4096)),
  verified_height integer CHECK (verified_height IS NULL OR (verified_height >= 1 AND verified_height <= 4096)),
  verified_duration_seconds numeric(5,2) CHECK (verified_duration_seconds IS NULL OR (verified_duration_seconds > 0 AND verified_duration_seconds <= 60)),
  verified_codec_info text,
  temp_settled_at timestamptz,
  temp_settled_bytes bigint CHECK (temp_settled_bytes IS NULL OR (temp_settled_bytes >= 0 AND temp_settled_bytes <= 37748736)),
  video_deleted_at timestamptz,
  thumbnail_deleted_at timestamptz,
  window_start timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'verified', 'publishing', 'active', 'cleanup_pending', 'released')),
  last_error text,
  expires_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '2 hours'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT reel_upload_sessions_unique_idempotency UNIQUE (user_id, idempotency_key),
  CONSTRAINT reel_upload_sessions_object_path_chk CHECK (
    object_path ~ ('^' || user_id::text || '/' || id::text || '/[A-Za-z0-9_-]+[.](mp4|webm)$')
  ),
  CONSTRAINT reel_upload_sessions_thumb_path_chk CHECK (
    thumbnail_path ~ ('^' || user_id::text || '/' || id::text || '_reel_thumb_[A-Za-z0-9_-]+[.]webp$')
  )
);

CREATE INDEX IF NOT EXISTS idx_reel_upload_sessions_user_status
  ON public.reel_upload_sessions (user_id, status, expires_at);

CREATE OR REPLACE TRIGGER trg_reel_upload_sessions_updated_at
  BEFORE UPDATE ON public.reel_upload_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.reel_upload_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reel_upload_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reel_upload_sessions TO authenticated;
GRANT ALL ON TABLE public.reel_upload_sessions TO service_role;

CREATE POLICY reel_upload_sessions_select_policy
  ON public.reel_upload_sessions
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

CREATE TABLE IF NOT EXISTS public.reel_likes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reel_id uuid NOT NULL REFERENCES public.reels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT reel_likes_unique_pair UNIQUE (reel_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_likes_reel
  ON public.reel_likes (reel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reel_likes_user
  ON public.reel_likes (user_id, created_at DESC);

ALTER TABLE public.reel_likes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reel_likes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.reel_likes TO authenticated;
GRANT ALL ON TABLE public.reel_likes TO service_role;

CREATE POLICY reel_likes_select_policy
  ON public.reel_likes
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between((select auth.uid()), user_id)
    AND EXISTS (
      SELECT 1
      FROM public.reels r
      WHERE r.id = reel_id
        AND (
          (
            r.status = 'active'
            AND private.can_view_user_content((select auth.uid()), r.user_id)
          )
          OR private.is_admin((select auth.uid()))
        )
    )
  );

CREATE POLICY reel_likes_insert_policy
  ON public.reel_likes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.reels r
      WHERE r.id = reel_id
        AND r.status = 'active'
        AND private.can_view_user_content((select auth.uid()), r.user_id)
    )
  );

CREATE POLICY reel_likes_delete_policy
  ON public.reel_likes
  FOR DELETE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

CREATE TABLE IF NOT EXISTS public.saved_reels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reel_id uuid NOT NULL REFERENCES public.reels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT saved_reels_unique_pair UNIQUE (reel_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_reels_user_cursor
  ON public.saved_reels (user_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_saved_reels_reel
  ON public.saved_reels (reel_id);

ALTER TABLE public.saved_reels ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.saved_reels FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.saved_reels TO authenticated;
GRANT ALL ON TABLE public.saved_reels TO service_role;

CREATE POLICY saved_reels_select_policy
  ON public.saved_reels
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.reels r
      WHERE r.id = reel_id
        AND r.status = 'active'
        AND private.can_view_user_content((select auth.uid()), r.user_id)
    )
  );

CREATE POLICY saved_reels_insert_policy
  ON public.saved_reels
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.reels r
      WHERE r.id = reel_id
        AND r.status = 'active'
        AND private.can_view_user_content((select auth.uid()), r.user_id)
    )
  );

CREATE POLICY saved_reels_delete_policy
  ON public.saved_reels
  FOR DELETE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

CREATE TABLE IF NOT EXISTS public.reel_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reel_id uuid NOT NULL REFERENCES public.reels(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  viewed_date date NOT NULL DEFAULT (pg_catalog.now() AT TIME ZONE 'UTC')::date,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT reel_views_unique_daily UNIQUE (reel_id, viewer_id, viewed_date)
);

CREATE INDEX IF NOT EXISTS idx_reel_views_rate
  ON public.reel_views (viewer_id, created_at DESC);

ALTER TABLE public.reel_views ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reel_views FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reel_views TO authenticated;
GRANT ALL ON TABLE public.reel_views TO service_role;

CREATE POLICY reel_views_select_policy
  ON public.reel_views
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      viewer_id = (select auth.uid())
      OR private.is_admin((select auth.uid()))
    )
  );

CREATE TABLE IF NOT EXISTS public.reel_hashtags (
  reel_id uuid NOT NULL REFERENCES public.reels(id) ON DELETE CASCADE,
  hashtag_id uuid NOT NULL REFERENCES public.hashtags(id) ON DELETE CASCADE,
  PRIMARY KEY (reel_id, hashtag_id)
);

CREATE INDEX IF NOT EXISTS idx_reel_hashtags_hashtag
  ON public.reel_hashtags (hashtag_id, reel_id);

ALTER TABLE public.reel_hashtags ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reel_hashtags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reel_hashtags TO authenticated;
GRANT ALL ON TABLE public.reel_hashtags TO service_role;

CREATE POLICY reel_hashtags_select_policy
  ON public.reel_hashtags
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.reels r
      WHERE r.id = reel_id
        AND (
          (
            r.status = 'active'
            AND private.can_view_user_content((select auth.uid()), r.user_id)
          )
          OR private.is_admin((select auth.uid()))
        )
    )
  );

-- ============================================================================
-- 4. Durable Cleanup Queues (published_reel_cleanup_items & media_privacy_cleanup_items)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.published_reel_cleanup_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reel_id uuid NOT NULL,
  user_id uuid NOT NULL,
  owner_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  media_role text NOT NULL CHECK (media_role IN ('video', 'thumbnail')),
  storage_bucket text NOT NULL CHECK (storage_bucket IN ('private-reels', 'private-thumbnails')),
  object_path text NOT NULL,
  expected_pointer_version bigint NOT NULL CHECK (expected_pointer_version >= 1),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'deleted', 'failed')),
  claim_token uuid,
  lease_expires_at timestamptz,
  next_retry_at timestamptz,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uidx_published_reel_cleanup_role UNIQUE (reel_id, media_role),
  CONSTRAINT uidx_published_reel_cleanup_obj UNIQUE (reel_id, storage_bucket, object_path),
  CONSTRAINT published_reel_cleanup_bucket_role_chk CHECK (
    (media_role = 'video' AND storage_bucket = 'private-reels')
    OR (media_role = 'thumbnail' AND storage_bucket = 'private-thumbnails')
  )
);

CREATE INDEX IF NOT EXISTS idx_published_reel_cleanup_pending
  ON public.published_reel_cleanup_items (status, lease_expires_at, next_retry_at)
  WHERE status IN ('pending', 'processing', 'failed');

CREATE OR REPLACE TRIGGER trg_published_reel_cleanup_items_updated_at
  BEFORE UPDATE ON public.published_reel_cleanup_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.published_reel_cleanup_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.published_reel_cleanup_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.published_reel_cleanup_items TO service_role;

-- Extend media_privacy_cleanup_items safely with backfill
ALTER TABLE public.media_privacy_cleanup_items
  ALTER COLUMN post_media_id DROP NOT NULL;

ALTER TABLE public.media_privacy_cleanup_items
  ADD COLUMN IF NOT EXISTS reel_id uuid,
  ADD COLUMN IF NOT EXISTS destination_bucket text,
  ADD COLUMN IF NOT EXISTS media_role text,
  ADD COLUMN IF NOT EXISTS expected_pointer_version bigint NOT NULL DEFAULT 1 CHECK (expected_pointer_version >= 1),
  ADD COLUMN IF NOT EXISTS claim_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz;

UPDATE public.media_privacy_cleanup_items ci
SET
  destination_bucket = CASE
    WHEN ci.source_bucket = 'public-posts' AND m.direction = 'to_private' THEN 'private-posts'
    WHEN ci.source_bucket = 'private-posts' AND m.direction = 'to_public' THEN 'public-posts'
    WHEN ci.source_bucket = 'public-thumbnails' AND m.direction = 'to_private' THEN 'private-thumbnails'
    WHEN ci.source_bucket = 'private-thumbnails' AND m.direction = 'to_public' THEN 'public-thumbnails'
    ELSE ci.destination_bucket
  END,
  media_role = CASE
    WHEN ci.source_bucket IN ('public-posts', 'private-posts') THEN 'media'
    WHEN ci.source_bucket IN ('public-thumbnails', 'private-thumbnails') THEN 'thumbnail'
    ELSE ci.media_role
  END
FROM public.media_privacy_migrations m
WHERE m.id = ci.migration_id
  AND (ci.destination_bucket IS NULL OR ci.media_role IS NULL);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.media_privacy_cleanup_items
    WHERE destination_bucket IS NULL OR media_role IS NULL
  ) THEN
    RAISE EXCEPTION 'Unable to backfill destination_bucket or media_role for existing media_privacy_cleanup_items';
  END IF;
END;
$$;

ALTER TABLE public.media_privacy_cleanup_items
  ALTER COLUMN destination_bucket SET NOT NULL,
  ALTER COLUMN media_role SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.media_privacy_cleanup_items'::regclass
      AND conname = 'media_privacy_cleanup_parent_xor_chk'
  ) THEN
    ALTER TABLE public.media_privacy_cleanup_items
      ADD CONSTRAINT media_privacy_cleanup_parent_xor_chk
      CHECK ((post_media_id IS NOT NULL) <> (reel_id IS NOT NULL));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.media_privacy_cleanup_items'::regclass
      AND conname = 'media_privacy_cleanup_dest_bucket_chk'
  ) THEN
    ALTER TABLE public.media_privacy_cleanup_items
      ADD CONSTRAINT media_privacy_cleanup_dest_bucket_chk
      CHECK (
        destination_bucket IN ('public-posts', 'private-posts', 'public-thumbnails', 'private-thumbnails')
        AND source_bucket <> destination_bucket
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.media_privacy_cleanup_items'::regclass
      AND conname = 'media_privacy_cleanup_role_chk'
  ) THEN
    ALTER TABLE public.media_privacy_cleanup_items
      ADD CONSTRAINT media_privacy_cleanup_role_chk
      CHECK (
        (media_role = 'media' AND source_bucket IN ('public-posts', 'private-posts') AND destination_bucket IN ('public-posts', 'private-posts'))
        OR (media_role = 'thumbnail' AND source_bucket IN ('public-thumbnails', 'private-thumbnails') AND destination_bucket IN ('public-thumbnails', 'private-thumbnails'))
      );
  END IF;
END;
$$;

-- P-2: Widen status constraint on media_privacy_cleanup_items to include 'processing'
DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname INTO v_con
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.media_privacy_cleanup_items'::regclass
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%pending%deleted%failed%'
    AND pg_catalog.pg_get_constraintdef(c.oid) NOT LIKE '%processing%';

  IF v_con IS NOT NULL THEN
    EXECUTE pg_catalog.format('ALTER TABLE public.media_privacy_cleanup_items DROP CONSTRAINT %I', v_con);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.media_privacy_cleanup_items'::regclass
      AND conname = 'media_privacy_cleanup_status_chk'
  ) THEN
    ALTER TABLE public.media_privacy_cleanup_items
      ADD CONSTRAINT media_privacy_cleanup_status_chk
      CHECK (status IN ('pending', 'processing', 'deleted', 'failed'));
  END IF;
END;
$$;

-- P-1: Backward-compatibility BEFORE INSERT trigger for deployed Phase 4 worker.ts
CREATE OR REPLACE FUNCTION private.fill_media_privacy_cleanup_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_direction text;
BEGIN
  IF NEW.media_role IS NULL THEN
    IF NEW.source_bucket IN ('public-posts', 'private-posts') THEN
      NEW.media_role := 'media';
    ELSIF NEW.source_bucket IN ('public-thumbnails', 'private-thumbnails') THEN
      NEW.media_role := 'thumbnail';
    ELSE
      RAISE EXCEPTION 'Unsupported source_bucket for media_privacy_cleanup_items: %', COALESCE(NEW.source_bucket, '<null>');
    END IF;
  END IF;

  IF NEW.destination_bucket IS NULL THEN
    SELECT m.direction
    INTO v_direction
    FROM public.media_privacy_migrations m
    WHERE m.id = NEW.migration_id;

    IF NOT FOUND OR v_direction NOT IN ('to_private', 'to_public') THEN
      RAISE EXCEPTION 'Unable to resolve migration direction for migration_id %', NEW.migration_id;
    END IF;

    IF NEW.source_bucket = 'public-posts' AND v_direction = 'to_private' THEN
      NEW.destination_bucket := 'private-posts';
    ELSIF NEW.source_bucket = 'private-posts' AND v_direction = 'to_public' THEN
      NEW.destination_bucket := 'public-posts';
    ELSIF NEW.source_bucket = 'public-thumbnails' AND v_direction = 'to_private' THEN
      NEW.destination_bucket := 'private-thumbnails';
    ELSIF NEW.source_bucket = 'private-thumbnails' AND v_direction = 'to_public' THEN
      NEW.destination_bucket := 'public-thumbnails';
    ELSE
      RAISE EXCEPTION 'Invalid source_bucket (%) for migration direction (%)', NEW.source_bucket, v_direction;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.fill_media_privacy_cleanup_defaults() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.fill_media_privacy_cleanup_defaults() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_media_privacy_cleanup_items_fill_defaults
  BEFORE INSERT ON public.media_privacy_cleanup_items
  FOR EACH ROW
  EXECUTE FUNCTION private.fill_media_privacy_cleanup_defaults();

-- ============================================================================
-- 5. Widen Comments for Posts & Reels (100% Phase 4 Post Compatibility)
-- ============================================================================

DO $$
DECLARE
  v_con text;
BEGIN
  SELECT c.conname INTO v_con
  FROM pg_catalog.pg_constraint c
  WHERE c.conrelid = 'public.comments'::regclass
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%target_type = ''post''%';
  IF v_con IS NOT NULL THEN
    EXECUTE pg_catalog.format('ALTER TABLE public.comments DROP CONSTRAINT %I', v_con);
  END IF;
END;
$$;

ALTER TABLE public.comments
  ALTER COLUMN post_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS reel_id uuid REFERENCES public.reels(id) ON DELETE CASCADE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.comments'::regclass
      AND conname = 'comments_target_type_chk'
  ) THEN
    ALTER TABLE public.comments
      ADD CONSTRAINT comments_target_type_chk CHECK (target_type IN ('post', 'reel'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.comments'::regclass
      AND conname = 'comments_target_xor_chk'
  ) THEN
    ALTER TABLE public.comments
      ADD CONSTRAINT comments_target_xor_chk CHECK (
        (target_type = 'post' AND post_id IS NOT NULL AND reel_id IS NULL)
        OR (target_type = 'reel' AND reel_id IS NOT NULL AND post_id IS NULL)
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_comments_reel_top_cursor
  ON public.comments (reel_id, created_at ASC, id ASC)
  WHERE status = 'active' AND parent_id IS NULL AND target_type = 'reel';

GRANT INSERT (post_id, reel_id, parent_id, body, target_type) ON TABLE public.comments TO authenticated;

ALTER POLICY comments_insert_policy
  ON public.comments
  WITH CHECK (
    user_id = (select auth.uid())
    AND target_type IN ('post', 'reel')
    AND status = 'active'
    AND likes_count = 0
    AND private.is_active_user((select auth.uid()))
  );

ALTER POLICY comments_select_policy
  ON public.comments
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      (
        status = 'active'
        AND NOT private.is_blocked_between((select auth.uid()), user_id)
        AND (
          (
            target_type = 'post'
            AND EXISTS (
              SELECT 1 FROM public.posts po
              WHERE po.id = post_id
                AND po.status = 'active'
                AND private.can_view_user_content((select auth.uid()), po.user_id)
            )
          )
          OR (
            target_type = 'reel'
            AND EXISTS (
              SELECT 1 FROM public.reels r
              WHERE r.id = reel_id
                AND r.status = 'active'
                AND private.can_view_user_content((select auth.uid()), r.user_id)
            )
          )
        )
      )
      OR private.is_admin((select auth.uid()))
    )
  );

ALTER POLICY comments_update_policy
  ON public.comments
  USING (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
    AND (
      (
        target_type = 'post'
        AND EXISTS (
          SELECT 1 FROM public.posts po
          WHERE po.id = post_id
            AND po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
        )
      )
      OR (
        target_type = 'reel'
        AND EXISTS (
          SELECT 1 FROM public.reels r
          WHERE r.id = reel_id
            AND r.status = 'active'
            AND private.can_view_user_content((select auth.uid()), r.user_id)
        )
      )
    )
  )
  WITH CHECK (
    user_id = (select auth.uid())
    AND status = 'active'
    AND private.is_active_user((select auth.uid()))
    AND (
      (
        target_type = 'post'
        AND EXISTS (
          SELECT 1 FROM public.posts po
          WHERE po.id = post_id
            AND po.status = 'active'
            AND private.can_view_user_content((select auth.uid()), po.user_id)
        )
      )
      OR (
        target_type = 'reel'
        AND EXISTS (
          SELECT 1 FROM public.reels r
          WHERE r.id = reel_id
            AND r.status = 'active'
            AND private.can_view_user_content((select auth.uid()), r.user_id)
        )
      )
    )
  );

-- ============================================================================
-- 6. Triggers for Reels, Likes, Saves, Comments & Hashtags
-- ============================================================================

CREATE OR REPLACE FUNCTION private.sync_profile_reels_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'active' THEN
      UPDATE public.profiles SET reels_count = reels_count + 1 WHERE id = NEW.user_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'active' AND NEW.status <> 'active' THEN
      UPDATE public.profiles SET reels_count = GREATEST(0, reels_count - 1) WHERE id = NEW.user_id;
    ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
      UPDATE public.profiles SET reels_count = reels_count + 1 WHERE id = NEW.user_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status = 'active' THEN
      UPDATE public.profiles SET reels_count = GREATEST(0, reels_count - 1) WHERE id = OLD.user_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_profile_reels_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_profile_reels_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_reels_sync_count
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.reels
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_profile_reels_count();

CREATE OR REPLACE FUNCTION private.sync_reel_likes_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.reels SET likes_count = likes_count + 1 WHERE id = NEW.reel_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.reels SET likes_count = GREATEST(0, likes_count - 1) WHERE id = OLD.reel_id;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_reel_likes_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_reel_likes_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_reel_likes_sync_count
  AFTER INSERT OR DELETE ON public.reel_likes
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_reel_likes_count();

CREATE OR REPLACE FUNCTION private.sync_reel_saves_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.reels SET saves_count = saves_count + 1 WHERE id = NEW.reel_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.reels SET saves_count = GREATEST(0, saves_count - 1) WHERE id = OLD.reel_id;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_reel_saves_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_reel_saves_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_saved_reels_sync_count
  AFTER INSERT OR DELETE ON public.saved_reels
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_reel_saves_count();

CREATE OR REPLACE FUNCTION private.sync_reel_hashtags()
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
    SELECT pg_catalog.array_agg(rh.hashtag_id)
    INTO v_removed_ids
    FROM public.reel_hashtags rh
    WHERE rh.reel_id = OLD.id;

    DELETE FROM public.reel_hashtags WHERE reel_id = OLD.id;
    IF v_removed_ids IS NOT NULL THEN
      UPDATE public.hashtags
      SET usage_count = GREATEST(0, usage_count - 1)
      WHERE id = ANY(v_removed_ids);
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.status <> 'active' THEN
    SELECT pg_catalog.array_agg(rh.hashtag_id)
    INTO v_removed_ids
    FROM public.reel_hashtags rh
    WHERE rh.reel_id = NEW.id;

    DELETE FROM public.reel_hashtags WHERE reel_id = NEW.id;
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

  SELECT pg_catalog.array_agg(rh.hashtag_id)
  INTO v_removed_ids
  FROM public.reel_hashtags rh
  JOIN public.hashtags h ON h.id = rh.hashtag_id
  WHERE rh.reel_id = NEW.id
    AND NOT (h.tag = ANY(v_tags));

  IF v_removed_ids IS NOT NULL THEN
    DELETE FROM public.reel_hashtags
    WHERE reel_id = NEW.id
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

    INSERT INTO public.reel_hashtags (reel_id, hashtag_id)
    VALUES (NEW.id, v_hid)
    ON CONFLICT (reel_id, hashtag_id) DO NOTHING;

    IF FOUND THEN
      UPDATE public.hashtags SET usage_count = usage_count + 1 WHERE id = v_hid;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.sync_reel_hashtags() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_reel_hashtags() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_reels_sync_hashtags
  AFTER INSERT OR UPDATE OF caption, status OR DELETE ON public.reels
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_reel_hashtags();

CREATE OR REPLACE FUNCTION private.validate_comment_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_post public.posts%ROWTYPE;
  v_reel public.reels%ROWTYPE;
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

  IF NEW.target_type = 'post' THEN
    SELECT * INTO v_post FROM public.posts p WHERE p.id = NEW.post_id;
    IF NOT FOUND OR v_post.status <> 'active' THEN
      RAISE EXCEPTION 'Post not found or unavailable';
    END IF;
    IF v_post.comments_disabled THEN
      RAISE EXCEPTION 'Comments are disabled for this post';
    END IF;
    IF NOT private.can_view_user_content(v_uid, v_post.user_id) THEN
      RAISE EXCEPTION 'You do not have permission to comment on this post';
    END IF;
  ELSIF NEW.target_type = 'reel' THEN
    SELECT * INTO v_reel FROM public.reels r WHERE r.id = NEW.reel_id;
    IF NOT FOUND OR v_reel.status <> 'active' THEN
      RAISE EXCEPTION 'Reel not found or unavailable';
    END IF;
    IF v_reel.comments_disabled THEN
      RAISE EXCEPTION 'Comments are disabled for this reel';
    END IF;
    IF NOT private.can_view_user_content(v_uid, v_reel.user_id) THEN
      RAISE EXCEPTION 'You do not have permission to comment on this reel';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported comment target type: %', NEW.target_type;
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    SELECT * INTO v_parent FROM public.comments c WHERE c.id = NEW.parent_id;
    IF NOT FOUND OR v_parent.status <> 'active' THEN
      RAISE EXCEPTION 'Parent comment not found or removed';
    END IF;

    IF v_parent.target_type IS DISTINCT FROM NEW.target_type
      OR (NEW.target_type = 'post' AND v_parent.post_id IS DISTINCT FROM NEW.post_id)
      OR (NEW.target_type = 'reel' AND v_parent.reel_id IS DISTINCT FROM NEW.reel_id) THEN
      RAISE EXCEPTION 'Reply must reference a parent comment on the same target';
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

CREATE OR REPLACE FUNCTION private.sync_post_comments_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.target_type = 'post' AND NEW.status = 'active' THEN
      UPDATE public.posts SET comments_count = comments_count + 1 WHERE id = NEW.post_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.target_type = 'post' THEN
      IF OLD.status = 'active' AND NEW.status <> 'active' THEN
        UPDATE public.posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = NEW.post_id;
      ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
        UPDATE public.posts SET comments_count = comments_count + 1 WHERE id = NEW.post_id;
      END IF;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.target_type = 'post' AND OLD.status = 'active' THEN
      UPDATE public.posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = OLD.post_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.sync_reel_comments_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.target_type = 'reel' AND NEW.status = 'active' THEN
      UPDATE public.reels SET comments_count = comments_count + 1 WHERE id = NEW.reel_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.target_type = 'reel' THEN
      IF OLD.status = 'active' AND NEW.status <> 'active' THEN
        UPDATE public.reels SET comments_count = GREATEST(0, comments_count - 1) WHERE id = NEW.reel_id;
      ELSIF OLD.status <> 'active' AND NEW.status = 'active' THEN
        UPDATE public.reels SET comments_count = comments_count + 1 WHERE id = NEW.reel_id;
      END IF;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.target_type = 'reel' AND OLD.status = 'active' THEN
      UPDATE public.reels SET comments_count = GREATEST(0, comments_count - 1) WHERE id = OLD.reel_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_reel_comments_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_reel_comments_count() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_comments_sync_reel_count
  AFTER INSERT OR UPDATE OF status OR DELETE ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_reel_comments_count();

-- ============================================================================
-- 7. Storage-Object Serialization Helpers
-- ============================================================================

CREATE OR REPLACE FUNCTION private.ensure_and_lock_storage_object(
  p_bucket text,
  p_path text
)
RETURNS private.storage_object_states
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row private.storage_object_states%ROWTYPE;
BEGIN
  IF p_bucket IS NULL OR p_path IS NULL THEN
    RAISE EXCEPTION 'Storage bucket and object path are required';
  END IF;

  INSERT INTO private.storage_object_states (storage_bucket, object_path, state)
  VALUES (p_bucket, p_path, 'active')
  ON CONFLICT (storage_bucket, object_path) DO NOTHING;

  SELECT *
  INTO v_row
  FROM private.storage_object_states s
  WHERE s.storage_bucket = p_bucket
    AND s.object_path = p_path
  FOR UPDATE;

  RETURN v_row;
END;
$$;

ALTER FUNCTION private.ensure_and_lock_storage_object(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.ensure_and_lock_storage_object(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.ensure_and_lock_storage_object(text, text) TO service_role;

CREATE OR REPLACE FUNCTION private.reserve_object_for_deletion(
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
DECLARE
  v_row private.storage_object_states%ROWTYPE;
BEGIN
  IF p_bucket IS NULL OR p_path IS NULL OR p_claim_token IS NULL THEN
    RETURN false;
  END IF;

  v_row := private.ensure_and_lock_storage_object(p_bucket, p_path);

  IF v_row.state = 'deleted' THEN
    RETURN false;
  END IF;

  IF v_row.state = 'deleting' AND v_row.lease_expires_at >= pg_catalog.now() THEN
    RETURN false;
  END IF;

  -- Check every media-pointer table across active and inactive records, excluding only explicit IDs
  IF EXISTS (
    SELECT 1
    FROM public.reels r
    WHERE r.id IS DISTINCT FROM p_exclude_reel_id
      AND (
        (r.storage_bucket = p_bucket AND r.object_path = p_path)
        OR (r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_path)
      )
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.post_media pm
    WHERE (pm.storage_bucket = p_bucket AND pm.object_path = p_path)
       OR (pm.thumbnail_bucket = p_bucket AND pm.thumbnail_path = p_path)
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reel_upload_sessions s
    WHERE s.id IS DISTINCT FROM p_exclude_reel_id
      AND s.status IN ('reserved', 'verified', 'publishing', 'cleanup_pending')
      AND (
        (s.storage_bucket = p_bucket AND s.object_path = p_path)
        OR (s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_path)
      )
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_cleanup_items ci
    WHERE ci.migration_id IS DISTINCT FROM p_exclude_migration_id
      AND ci.status IN ('pending', 'processing', 'failed')
      AND (
        (ci.source_bucket = p_bucket AND ci.object_path = p_path)
        OR (ci.destination_bucket = p_bucket AND ci.object_path = p_path)
      )
  ) THEN
    RETURN false;
  END IF;

  UPDATE private.storage_object_states
  SET
    state = 'deleting',
    claim_token = p_claim_token,
    claimed_at = pg_catalog.now(),
    lease_expires_at = pg_catalog.now() + interval '5 minutes'
  WHERE storage_bucket = p_bucket
    AND object_path = p_path;

  RETURN true;
END;
$$;

ALTER FUNCTION private.reserve_object_for_deletion(text, text, uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.reserve_object_for_deletion(text, text, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.reserve_object_for_deletion(text, text, uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION private.confirm_object_deleted(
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
  IF p_bucket IS NULL OR p_path IS NULL OR p_claim_token IS NULL THEN
    RETURN false;
  END IF;

  UPDATE private.storage_object_states
  SET
    state = 'deleted',
    lease_expires_at = NULL
  WHERE storage_bucket = p_bucket
    AND object_path = p_path
    AND state = 'deleting'
    AND claim_token = p_claim_token
    AND lease_expires_at > pg_catalog.now();

  RETURN FOUND;
END;
$$;

ALTER FUNCTION private.confirm_object_deleted(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.confirm_object_deleted(text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.confirm_object_deleted(text, text, uuid) TO service_role;

-- ============================================================================
-- 8. Private Reel Storage Bucket & RLS Policies
-- ============================================================================

DO $$
DECLARE
  v_existing record;
  v_expected_video_mimes text[] := ARRAY['video/mp4', 'video/webm'];
  v_expected_thumb_mimes text[] := ARRAY['image/jpeg', 'image/png', 'image/webp'];
  v_actual_mimes text[];
BEGIN
  SELECT
    b.id,
    b.public,
    b.file_size_limit,
    (
      SELECT pg_catalog.array_agg(m ORDER BY m)
      FROM pg_catalog.unnest(COALESCE(b.allowed_mime_types, ARRAY[]::text[])) AS m
    ) AS sorted_mimes
  INTO v_existing
  FROM storage.buckets b
  WHERE b.id = 'private-reels';

  IF NOT FOUND THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('private-reels', 'private-reels', false, 36700160, v_expected_video_mimes);
  ELSE
    v_actual_mimes := COALESCE(v_existing.sorted_mimes, ARRAY[]::text[]);
    IF v_existing.public IS DISTINCT FROM false
      OR v_existing.file_size_limit IS DISTINCT FROM 36700160::bigint
      OR v_actual_mimes IS DISTINCT FROM v_expected_video_mimes THEN
      RAISE EXCEPTION 'Storage bucket private-reels configuration mismatch';
    END IF;
  END IF;

  SELECT
    b.id,
    b.public,
    b.file_size_limit,
    (
      SELECT pg_catalog.array_agg(m ORDER BY m)
      FROM pg_catalog.unnest(COALESCE(b.allowed_mime_types, ARRAY[]::text[])) AS m
    ) AS sorted_mimes
  INTO v_existing
  FROM storage.buckets b
  WHERE b.id = 'private-thumbnails';

  IF NOT FOUND THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('private-thumbnails', 'private-thumbnails', false, 1048576, v_expected_thumb_mimes);
  ELSE
    v_actual_mimes := COALESCE(v_existing.sorted_mimes, ARRAY[]::text[]);
    IF v_existing.public IS DISTINCT FROM false
      OR v_existing.file_size_limit IS DISTINCT FROM 1048576::bigint
      OR v_actual_mimes IS DISTINCT FROM v_expected_thumb_mimes THEN
      RAISE EXCEPTION 'Storage bucket private-thumbnails configuration mismatch';
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.can_view_reel_storage_object(
  p_bucket text,
  p_name text,
  p_viewer uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
  v_owner_id uuid;
  v_reel_id uuid;
  v_match text[];
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_viewer IS NULL THEN
    RETURN false;
  END IF;

  IF p_bucket NOT IN ('private-reels', 'private-thumbnails') THEN
    RETURN false;
  END IF;

  IF p_viewer IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_viewer) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  v_owner_id := v_parts[1]::uuid;

  IF p_bucket = 'private-reels' THEN
    v_match := pg_catalog.regexp_match(
      p_name,
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[A-Za-z0-9_-]+[.](mp4|webm)$'
    );
  ELSE
    v_match := pg_catalog.regexp_match(
      p_name,
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_reel_thumb_[A-Za-z0-9_-]+[.]webp$'
    );
  END IF;

  IF v_match IS NULL THEN
    RETURN false;
  END IF;

  v_reel_id := v_match[1]::uuid;

  -- Exact quarantine session authorization (owner only, active non-expired unfinalized session)
  IF p_viewer = v_owner_id AND EXISTS (
    SELECT 1
    FROM public.reel_upload_sessions s
    WHERE s.id = v_reel_id
      AND s.user_id = v_owner_id
      AND s.status IN ('reserved', 'verified', 'publishing')
      AND s.expires_at > pg_catalog.now()
      AND (
        (s.storage_bucket = p_bucket AND s.object_path = p_name)
        OR (s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name)
      )
  ) THEN
    RETURN true;
  END IF;

  -- Published Reel authorization (active status mandatory for ALL callers including Admins)
  IF NOT private.can_view_user_content(p_viewer, v_owner_id) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.reels r
    WHERE r.id = v_reel_id
      AND r.user_id = v_owner_id
      AND r.status = 'active'
      AND (
        (r.storage_bucket = p_bucket AND r.object_path = p_name)
        OR (r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_name)
      )
  );
END;
$$;

ALTER FUNCTION private.can_view_reel_storage_object(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_view_reel_storage_object(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_view_reel_storage_object(text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_upload_reel_media(
  p_bucket text,
  p_name text,
  p_uid uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match text[];
  v_session_id uuid;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_uid IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_uid) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_migrations m
    WHERE m.user_id = p_uid
      AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')
  ) THEN
    RETURN false;
  END IF;

  IF p_bucket = 'private-reels' THEN
    v_match := pg_catalog.regexp_match(
      p_name,
      ('^' || p_uid::text || '/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[A-Za-z0-9_-]+[.](mp4|webm)$')
    );
  ELSIF p_bucket = 'private-thumbnails' THEN
    v_match := pg_catalog.regexp_match(
      p_name,
      ('^' || p_uid::text || '/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_reel_thumb_[A-Za-z0-9_-]+[.]webp$')
    );
  ELSE
    RETURN false;
  END IF;

  IF v_match IS NULL THEN
    RETURN false;
  END IF;

  v_session_id := v_match[1]::uuid;

  RETURN EXISTS (
    SELECT 1
    FROM public.reel_upload_sessions s
    WHERE s.id = v_session_id
      AND s.user_id = p_uid
      AND s.status = 'reserved'
      AND s.expires_at > pg_catalog.now()
      AND (
        (s.storage_bucket = p_bucket AND s.object_path = p_name)
        OR (s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name)
      )
  );
END;
$$;

ALTER FUNCTION private.can_upload_reel_media(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_upload_reel_media(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_upload_reel_media(text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_delete_unfinalized_reel_object(
  p_bucket text,
  p_name text,
  p_uid uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match text[];
  v_session_id uuid;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_uid IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_uid) THEN
    RETURN false;
  END IF;

  IF p_bucket = 'private-reels' THEN
    v_match := pg_catalog.regexp_match(
      p_name,
      ('^' || p_uid::text || '/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[A-Za-z0-9_-]+[.](mp4|webm)$')
    );
  ELSIF p_bucket = 'private-thumbnails' THEN
    v_match := pg_catalog.regexp_match(
      p_name,
      ('^' || p_uid::text || '/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_reel_thumb_[A-Za-z0-9_-]+[.]webp$')
    );
  ELSE
    RETURN false;
  END IF;

  IF v_match IS NULL THEN
    RETURN false;
  END IF;

  v_session_id := v_match[1]::uuid;

  IF EXISTS (
    SELECT 1
    FROM public.reels r
    WHERE (r.storage_bucket = p_bucket AND r.object_path = p_name)
       OR (r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_name)
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.reel_upload_sessions s
    WHERE s.id = v_session_id
      AND s.user_id = p_uid
      AND s.status IN ('reserved', 'cleanup_pending')
      AND (
        (s.storage_bucket = p_bucket AND s.object_path = p_name)
        OR (s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name)
      )
  );
END;
$$;

ALTER FUNCTION private.can_delete_unfinalized_reel_object(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_delete_unfinalized_reel_object(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_delete_unfinalized_reel_object(text, text, uuid) TO authenticated;

-- Harden Phase 4 Storage Helpers & DELETE Policy on private-thumbnails (Approach A: S-1, S-2, S-3)
CREATE OR REPLACE FUNCTION private.can_view_post_storage_object(
  p_bucket text,
  p_name text,
  p_viewer uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
  v_owner_id uuid;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_viewer IS NULL THEN
    RETURN false;
  END IF;

  IF p_bucket NOT IN ('private-posts', 'private-thumbnails') THEN
    RETURN false;
  END IF;

  IF p_viewer IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_viewer) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;

  v_owner_id := v_parts[1]::uuid;

  -- Owner can verify/read own uploaded post objects in valid path format,
  -- excluding any object owned by Reels or Reel upload sessions.
  IF p_viewer = v_owner_id THEN
    IF p_bucket = 'private-posts' THEN
      RETURN p_name ~ ('^' || v_owner_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$');
    ELSIF p_bucket = 'private-thumbnails' THEN
      RETURN p_name ~ ('^' || v_owner_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$')
        AND NOT EXISTS (
          SELECT 1 FROM public.reels r
          WHERE r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_name
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.reel_upload_sessions s
          WHERE s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name
        );
    END IF;
    RETURN false;
  END IF;

  IF NOT private.can_view_user_content(p_viewer, v_owner_id) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.post_media pm
    JOIN public.posts po ON po.id = pm.post_id
    WHERE po.user_id = v_owner_id
      AND (
        po.status = 'active'
        OR private.is_admin(p_viewer)
      )
      AND (
        (pm.storage_bucket = p_bucket AND pm.object_path = p_name)
        OR (pm.thumbnail_bucket = p_bucket AND pm.thumbnail_path = p_name)
      )
  );
END;
$$;

ALTER FUNCTION private.can_view_post_storage_object(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_view_post_storage_object(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_view_post_storage_object(text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_upload_post_media(
  p_bucket text,
  p_name text,
  p_uid uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
  v_account_status text;
  v_is_private boolean;
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_uid IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] IS DISTINCT FROM p_uid::text THEN
    RETURN false;
  END IF;

  SELECT pr.account_status, pr.is_private
  INTO v_account_status, v_is_private
  FROM public.profiles pr
  WHERE pr.id = p_uid;

  IF NOT FOUND OR v_account_status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.media_privacy_migrations m
    WHERE m.user_id = p_uid
      AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')
  ) THEN
    RETURN false;
  END IF;

  IF p_bucket = 'public-posts' THEN
    RETURN (NOT v_is_private)
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$');
  ELSIF p_bucket = 'public-thumbnails' THEN
    RETURN (NOT v_is_private)
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$');
  ELSIF p_bucket = 'private-posts' THEN
    RETURN v_is_private
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$');
  ELSIF p_bucket = 'private-thumbnails' THEN
    RETURN v_is_private
      AND p_name ~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$')
      AND NOT EXISTS (
        SELECT 1 FROM public.reels r
        WHERE r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_name
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.reel_upload_sessions s
        WHERE s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name
      );
  END IF;

  RETURN false;
END;
$$;

ALTER FUNCTION private.can_upload_post_media(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_upload_post_media(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_upload_post_media(text, text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_delete_post_storage_object(
  p_bucket text,
  p_name text,
  p_uid uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_parts text[];
BEGIN
  IF p_bucket IS NULL OR p_name IS NULL OR p_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_bucket NOT IN ('private-posts', 'private-thumbnails') THEN
    RETURN false;
  END IF;

  IF p_uid IS DISTINCT FROM (select auth.uid()) THEN
    RETURN false;
  END IF;

  IF NOT private.is_active_user(p_uid) THEN
    RETURN false;
  END IF;

  v_parts := storage.foldername(p_name);
  IF pg_catalog.array_length(v_parts, 1) IS NULL OR pg_catalog.array_length(v_parts, 1) < 1 THEN
    RETURN false;
  END IF;

  IF v_parts[1] IS DISTINCT FROM p_uid::text THEN
    RETURN false;
  END IF;

  IF p_bucket = 'private-posts' THEN
    IF p_name !~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$') THEN
      RETURN false;
    END IF;
  ELSIF p_bucket = 'private-thumbnails' THEN
    IF p_name !~ ('^' || p_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_thumb_[A-Za-z0-9_-]+[.]webp$') THEN
      RETURN false;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reels r
    WHERE (r.storage_bucket = p_bucket AND r.object_path = p_name)
       OR (r.thumbnail_bucket = p_bucket AND r.thumbnail_path = p_name)
  ) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reel_upload_sessions s
    WHERE (s.storage_bucket = p_bucket AND s.object_path = p_name)
       OR (s.thumbnail_bucket = p_bucket AND s.thumbnail_path = p_name)
  ) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

ALTER FUNCTION private.can_delete_post_storage_object(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_delete_post_storage_object(text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_delete_post_storage_object(text, text, uuid) TO authenticated;

ALTER POLICY private_posts_owner_delete_policy
  ON storage.objects
  USING (
    bucket_id IN ('private-posts', 'private-thumbnails')
    AND private.can_delete_post_storage_object(bucket_id, name, (select auth.uid()))
  );

-- Storage RLS Policies for private-reels & Reel objects in private-thumbnails
CREATE POLICY private_reels_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'private-reels'
    AND private.can_view_reel_storage_object(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_reels_owner_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'private-reels'
    AND private.can_upload_reel_media(bucket_id, name, (select auth.uid()))
  );

-- Narrow UPDATE policy strictly for TUS chunked upload while session is reserved
CREATE POLICY private_reels_tus_reserved_update_policy
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'private-reels'
    AND private.can_upload_reel_media(bucket_id, name, (select auth.uid()))
  )
  WITH CHECK (
    bucket_id = 'private-reels'
    AND private.can_upload_reel_media(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_reels_unfinalized_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'private-reels'
    AND private.can_delete_unfinalized_reel_object(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_reel_thumbs_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'private-thumbnails'
    AND private.can_view_reel_storage_object(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_reel_thumbs_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'private-thumbnails'
    AND private.can_upload_reel_media(bucket_id, name, (select auth.uid()))
  );

CREATE POLICY private_reel_thumbs_unfinalized_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'private-thumbnails'
    AND private.can_delete_unfinalized_reel_object(bucket_id, name, (select auth.uid()))
  );
