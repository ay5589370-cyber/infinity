-- Phase 9 Stage 9A: Notification Database Foundation
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Tables

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN (
    'follow',
    'follow_request',
    'like_post',
    'like_reel',
    'comment_post',
    'comment_reel',
    'reply',
    'mention',
    'message'
  )),
  target_type text NULL CHECK (
    target_type IS NULL
    OR target_type IN ('profile', 'post', 'reel', 'comment', 'conversation')
  ),
  target_id uuid NULL,
  parent_id uuid NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz NULL,
  dedupe_key text NOT NULL CHECK (pg_catalog.btrim(dedupe_key) <> ''),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT notifications_no_self CHECK (recipient_id <> actor_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_notifications_recipient_dedupe
  ON public.notifications (recipient_id, dedupe_key);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_keyset
  ON public.notifications (recipient_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread
  ON public.notifications (recipient_id)
  WHERE is_read = false;

CREATE INDEX IF NOT EXISTS idx_notifications_actor_id
  ON public.notifications (actor_id);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  likes_enabled boolean NOT NULL DEFAULT true,
  comments_enabled boolean NOT NULL DEFAULT true,
  follows_enabled boolean NOT NULL DEFAULT true,
  mentions_enabled boolean NOT NULL DEFAULT true,
  messages_enabled boolean NOT NULL DEFAULT true,
  push_enabled boolean NOT NULL DEFAULT true,
  push_messages_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE OR REPLACE TRIGGER trg_notification_preferences_updated_at
  BEFORE UPDATE ON public.notification_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.device_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('android', 'web')),
  token text NOT NULL CHECK (
    pg_catalog.btrim(token) <> ''
    AND pg_catalog.char_length(token) <= 4096
  ),
  device_id text NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_device_push_tokens_token
  ON public.device_push_tokens (token);

CREATE INDEX IF NOT EXISTS idx_device_push_tokens_user_active
  ON public.device_push_tokens (user_id)
  WHERE is_active = true;

CREATE OR REPLACE TRIGGER trg_device_push_tokens_updated_at
  BEFORE UPDATE ON public.device_push_tokens
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS private.notification_push_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'delivered', 'failed')
  ),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  lease_expires_at timestamptz NULL,
  claim_token uuid NULL,
  last_error text NULL,
  delivered_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_push_outbox_notification
  ON private.notification_push_outbox (notification_id);

CREATE INDEX IF NOT EXISTS idx_push_outbox_claim
  ON private.notification_push_outbox (status, next_retry_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_push_outbox_lease
  ON private.notification_push_outbox (lease_expires_at)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_push_outbox_delivered_retention
  ON private.notification_push_outbox (delivered_at)
  WHERE status = 'delivered';

CREATE OR REPLACE TRIGGER trg_notification_push_outbox_updated_at
  BEFORE UPDATE ON private.notification_push_outbox
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 2. RLS & Table Privileges

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.notification_preferences FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.device_push_tokens FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.notification_push_outbox FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT SELECT ON TABLE public.notification_preferences TO authenticated;

GRANT ALL ON TABLE public.notifications TO service_role;
GRANT ALL ON TABLE public.notification_preferences TO service_role;
GRANT ALL ON TABLE public.device_push_tokens TO service_role;
GRANT ALL ON TABLE private.notification_push_outbox TO service_role;

CREATE POLICY notifications_select_policy
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (
    recipient_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between((select auth.uid()), actor_id)
  );

CREATE POLICY notification_preferences_select_policy
  ON public.notification_preferences
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

-- 3. Internal Trigger-Only Visibility Helper (not exposed to anon/authenticated)

CREATE OR REPLACE FUNCTION private._internal_can_user_view_content(
  p_viewer_id uuid,
  p_owner_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_viewer_id IS NULL OR p_owner_id IS NULL THEN false
    WHEN NOT private.is_active_user(p_viewer_id) THEN false
    WHEN EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE (b.blocker_id = p_viewer_id AND b.blocked_id = p_owner_id)
         OR (b.blocker_id = p_owner_id AND b.blocked_id = p_viewer_id)
    ) THEN false
    WHEN p_viewer_id = p_owner_id THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = p_owner_id
        AND p.account_status = 'active'
        AND (
          p.is_private = false
          OR EXISTS (
            SELECT 1
            FROM public.follows f
            WHERE f.follower_id = p_viewer_id
              AND f.following_id = p_owner_id
          )
        )
    )
  END;
$$;

ALTER FUNCTION private._internal_can_user_view_content(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private._internal_can_user_view_content(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private._internal_can_user_view_content(uuid, uuid) TO service_role;

-- 4. Public Notification RPCs

CREATE OR REPLACE FUNCTION public.get_notifications(
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  actor_id uuid,
  actor_username text,
  actor_full_name text,
  actor_avatar_bucket text,
  actor_avatar_path text,
  type text,
  target_type text,
  target_id uuid,
  parent_id uuid,
  is_read boolean,
  read_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    n.id,
    n.actor_id,
    actor.username AS actor_username,
    actor.full_name AS actor_full_name,
    actor.avatar_bucket AS actor_avatar_bucket,
    actor.avatar_path AS actor_avatar_path,
    n.type,
    n.target_type,
    n.target_id,
    n.parent_id,
    n.is_read,
    n.read_at,
    n.created_at
  FROM public.notifications n
  JOIN public.profiles actor ON actor.id = n.actor_id
  WHERE n.recipient_id = v_uid
    AND actor.account_status = 'active'
    AND NOT private.is_blocked_between(v_uid, n.actor_id)
    AND (
      p_cursor_created_at IS NULL
      OR n.created_at < p_cursor_created_at
      OR (
        p_cursor_id IS NOT NULL
        AND n.created_at = p_cursor_created_at
        AND n.id < p_cursor_id
      )
    )
  ORDER BY n.created_at DESC, n.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_notifications(integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_notifications(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_notifications(integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_unread_notification_count()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_count integer;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.count(*)::integer
  INTO v_count
  FROM public.notifications n
  JOIN public.profiles actor ON actor.id = n.actor_id
  WHERE n.recipient_id = v_uid
    AND n.is_read = false
    AND actor.account_status = 'active'
    AND NOT private.is_blocked_between(v_uid, n.actor_id);

  RETURN COALESCE(v_count, 0);
END;
$$;

ALTER FUNCTION public.get_unread_notification_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_unread_notification_count() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_unread_notification_count() TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_notification_read(
  p_notification_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_updated integer;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_notification_id IS NULL THEN
    RAISE EXCEPTION 'Notification ID is required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.notifications
  SET
    is_read = true,
    read_at = COALESCE(read_at, pg_catalog.now())
  WHERE id = p_notification_id
    AND recipient_id = v_uid;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'Notification not found or unauthorized' USING ERRCODE = '42501';
  END IF;

  RETURN true;
END;
$$;

ALTER FUNCTION public.mark_notification_read(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_notification_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_updated integer;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.notifications
  SET
    is_read = true,
    read_at = COALESCE(read_at, pg_catalog.now())
  WHERE recipient_id = v_uid
    AND is_read = false;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN COALESCE(v_updated, 0);
END;
$$;

ALTER FUNCTION public.mark_all_notifications_read() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_all_notifications_read() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_notification_preferences()
RETURNS public.notification_preferences
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_prefs public.notification_preferences%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.notification_preferences (user_id)
  VALUES (v_uid)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT *
  INTO v_prefs
  FROM public.notification_preferences
  WHERE user_id = v_uid;

  RETURN v_prefs;
END;
$$;

ALTER FUNCTION public.get_notification_preferences() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_notification_preferences() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_notification_preferences() TO authenticated;

CREATE OR REPLACE FUNCTION public.update_notification_preferences(
  p_likes_enabled boolean DEFAULT NULL,
  p_comments_enabled boolean DEFAULT NULL,
  p_follows_enabled boolean DEFAULT NULL,
  p_mentions_enabled boolean DEFAULT NULL,
  p_messages_enabled boolean DEFAULT NULL,
  p_push_enabled boolean DEFAULT NULL,
  p_push_messages_enabled boolean DEFAULT NULL
)
RETURNS public.notification_preferences
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_prefs public.notification_preferences%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.notification_preferences (user_id)
  VALUES (v_uid)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.notification_preferences
  SET
    likes_enabled = COALESCE(p_likes_enabled, likes_enabled),
    comments_enabled = COALESCE(p_comments_enabled, comments_enabled),
    follows_enabled = COALESCE(p_follows_enabled, follows_enabled),
    mentions_enabled = COALESCE(p_mentions_enabled, mentions_enabled),
    messages_enabled = COALESCE(p_messages_enabled, messages_enabled),
    push_enabled = COALESCE(p_push_enabled, push_enabled),
    push_messages_enabled = COALESCE(p_push_messages_enabled, push_messages_enabled)
  WHERE user_id = v_uid
  RETURNING * INTO v_prefs;

  RETURN v_prefs;
END;
$$;

ALTER FUNCTION public.update_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.register_push_token(
  p_token text,
  p_platform text,
  p_device_id text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_token text := pg_catalog.btrim(COALESCE(p_token, ''));
  v_device_id text := NULLIF(pg_catalog.btrim(COALESCE(p_device_id, '')), '');
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_platform IS NULL OR p_platform NOT IN ('android', 'web') THEN
    RAISE EXCEPTION 'Unsupported push platform' USING ERRCODE = '22023';
  END IF;

  IF v_token = '' OR pg_catalog.char_length(v_token) > 4096 THEN
    RAISE EXCEPTION 'Valid push token is required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.device_push_tokens (
    user_id,
    platform,
    token,
    device_id,
    is_active,
    last_seen_at
  )
  VALUES (
    v_uid,
    p_platform,
    v_token,
    v_device_id,
    true,
    pg_catalog.now()
  )
  ON CONFLICT (token)
  DO UPDATE SET
    user_id = v_uid,
    platform = EXCLUDED.platform,
    device_id = COALESCE(EXCLUDED.device_id, public.device_push_tokens.device_id),
    is_active = true,
    last_seen_at = pg_catalog.now();
END;
$$;

ALTER FUNCTION public.register_push_token(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.register_push_token(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_token(text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.deactivate_push_token(
  p_token text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_token text := pg_catalog.btrim(COALESCE(p_token, ''));
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF v_token = '' THEN
    RETURN;
  END IF;

  UPDATE public.device_push_tokens
  SET is_active = false
  WHERE token = v_token
    AND user_id = v_uid
    AND is_active = true;
END;
$$;

ALTER FUNCTION public.deactivate_push_token(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.deactivate_push_token(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deactivate_push_token(text) TO authenticated;
