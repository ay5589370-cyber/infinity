-- Phase 9 Stage 9C: Notification Triggers & Realtime Publication
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Internal Notification Dispatch & Outbox Enqueue Helper
CREATE OR REPLACE FUNCTION private._internal_dispatch_notification(
  p_recipient_id uuid,
  p_actor_id uuid,
  p_type text,
  p_target_type text,
  p_target_id uuid,
  p_parent_id uuid,
  p_dedupe_key text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_prefs public.notification_preferences%ROWTYPE;
  v_category_enabled boolean := true;
  v_push_allowed boolean := true;
  v_notif_id uuid;
BEGIN
  IF p_recipient_id IS NULL OR p_actor_id IS NULL OR p_recipient_id = p_actor_id THEN
    RETURN NULL;
  END IF;

  IF p_dedupe_key IS NULL OR pg_catalog.btrim(p_dedupe_key) = '' THEN
    RETURN NULL;
  END IF;

  IF NOT private.is_active_user(p_actor_id) OR NOT private.is_active_user(p_recipient_id) THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.blocks b
    WHERE (b.blocker_id = p_recipient_id AND b.blocked_id = p_actor_id)
       OR (b.blocker_id = p_actor_id AND b.blocked_id = p_recipient_id)
  ) THEN
    RETURN NULL;
  END IF;

  SELECT *
  INTO v_prefs
  FROM public.notification_preferences np
  WHERE np.user_id = p_recipient_id;

  IF FOUND THEN
    v_category_enabled := CASE p_type
      WHEN 'follow' THEN v_prefs.follows_enabled
      WHEN 'follow_request' THEN v_prefs.follows_enabled
      WHEN 'like_post' THEN v_prefs.likes_enabled
      WHEN 'like_reel' THEN v_prefs.likes_enabled
      WHEN 'comment_post' THEN v_prefs.comments_enabled
      WHEN 'comment_reel' THEN v_prefs.comments_enabled
      WHEN 'reply' THEN v_prefs.comments_enabled
      WHEN 'mention' THEN v_prefs.mentions_enabled
      WHEN 'message' THEN v_prefs.messages_enabled
      ELSE true
    END;

    v_push_allowed := v_prefs.push_enabled
      AND (p_type <> 'message' OR v_prefs.push_messages_enabled);
  END IF;

  IF NOT COALESCE(v_category_enabled, true) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.notifications (
    recipient_id,
    actor_id,
    type,
    target_type,
    target_id,
    parent_id,
    dedupe_key
  )
  VALUES (
    p_recipient_id,
    p_actor_id,
    p_type,
    p_target_type,
    p_target_id,
    p_parent_id,
    p_dedupe_key
  )
  ON CONFLICT (recipient_id, dedupe_key) DO NOTHING
  RETURNING id INTO v_notif_id;

  IF v_notif_id IS NOT NULL AND COALESCE(v_push_allowed, true) THEN
    IF EXISTS (
      SELECT 1
      FROM public.device_push_tokens t
      WHERE t.user_id = p_recipient_id
        AND t.is_active = true
    ) THEN
      INSERT INTO private.notification_push_outbox (
        notification_id,
        recipient_id,
        status
      )
      VALUES (
        v_notif_id,
        p_recipient_id,
        'pending'
      )
      ON CONFLICT (notification_id) DO NOTHING;
    END IF;
  END IF;

  RETURN v_notif_id;
END;
$$;

ALTER FUNCTION private._internal_dispatch_notification(uuid, uuid, text, text, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private._internal_dispatch_notification(uuid, uuid, text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private._internal_dispatch_notification(uuid, uuid, text, text, uuid, uuid, text) TO service_role;

-- 2. Internal Mention Extraction & Privacy-Safe Notification Helper
CREATE OR REPLACE FUNCTION private._internal_notify_mentions(
  p_text text,
  p_actor_id uuid,
  p_owner_id uuid,
  p_target_type text,
  p_target_id uuid,
  p_parent_id uuid,
  p_dedupe_prefix text,
  p_excluded_user_ids uuid[] DEFAULT '{}'::uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_recipient_id uuid;
BEGIN
  IF p_text IS NULL OR pg_catalog.btrim(p_text) = '' THEN
    RETURN;
  END IF;

  FOR v_recipient_id IN
    SELECT DISTINCT p.id
    FROM (
      SELECT pg_catalog.lower(m[1]) AS uname
      FROM pg_catalog.regexp_matches(
        p_text,
        '(?:^|[^a-zA-Z0-9_.])@([a-zA-Z0-9_.]{3,30})',
        'g'
      ) AS m
    ) tokens
    JOIN public.profiles p ON pg_catalog.lower(p.username) = tokens.uname
    WHERE p.account_status = 'active'
      AND p.id <> p_actor_id
      AND NOT (p.id = ANY(COALESCE(p_excluded_user_ids, '{}'::uuid[])))
      AND private._internal_can_user_view_content(p.id, p_owner_id)
  LOOP
    PERFORM private._internal_dispatch_notification(
      v_recipient_id,
      p_actor_id,
      'mention',
      p_target_type,
      p_target_id,
      p_parent_id,
      p_dedupe_prefix || ':' || v_recipient_id::text
    );
  END LOOP;
END;
$$;

ALTER FUNCTION private._internal_notify_mentions(text, uuid, uuid, text, uuid, uuid, text, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private._internal_notify_mentions(text, uuid, uuid, text, uuid, uuid, text, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private._internal_notify_mentions(text, uuid, uuid, text, uuid, uuid, text, uuid[]) TO service_role;

-- 3. Trigger Functions

CREATE OR REPLACE FUNCTION private.trg_notify_follow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private._internal_dispatch_notification(
    NEW.following_id,
    NEW.follower_id,
    'follow',
    'profile',
    NEW.follower_id,
    NULL,
    'follow:' || NEW.id::text
  );
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_follow() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_follow() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_follows_notify
  AFTER INSERT ON public.follows
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_follow();

CREATE OR REPLACE FUNCTION private.trg_notify_follow_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private._internal_dispatch_notification(
    NEW.target_id,
    NEW.requester_id,
    'follow_request',
    'profile',
    NEW.requester_id,
    NULL,
    'follow_req:' || NEW.id::text
  );
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_follow_request() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_follow_request() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_follow_requests_notify
  AFTER INSERT ON public.follow_requests
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_follow_request();

CREATE OR REPLACE FUNCTION private.trg_notify_post_like()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner_id uuid;
BEGIN
  SELECT p.user_id
  INTO v_owner_id
  FROM public.posts p
  WHERE p.id = NEW.post_id
    AND p.status = 'active';

  IF FOUND THEN
    PERFORM private._internal_dispatch_notification(
      v_owner_id,
      NEW.user_id,
      'like_post',
      'post',
      NEW.post_id,
      NULL,
      'like_post:' || NEW.id::text
    );
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_post_like() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_post_like() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_post_likes_notify
  AFTER INSERT ON public.post_likes
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_post_like();

CREATE OR REPLACE FUNCTION private.trg_notify_reel_like()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner_id uuid;
BEGIN
  SELECT r.user_id
  INTO v_owner_id
  FROM public.reels r
  WHERE r.id = NEW.reel_id
    AND r.status = 'active';

  IF FOUND THEN
    PERFORM private._internal_dispatch_notification(
      v_owner_id,
      NEW.user_id,
      'like_reel',
      'reel',
      NEW.reel_id,
      NULL,
      'like_reel:' || NEW.id::text
    );
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_reel_like() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_reel_like() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_reel_likes_notify
  AFTER INSERT ON public.reel_likes
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_reel_like();

CREATE OR REPLACE FUNCTION private.trg_notify_comment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner_id uuid;
  v_parent_user_id uuid;
  v_container_id uuid;
  v_comment_type text;
  v_mention_target_type text;
  v_mention_target_id uuid;
  v_excluded uuid[] := ARRAY[NEW.user_id];
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' THEN
    RETURN NEW;
  END IF;

  IF NEW.reel_id IS NOT NULL OR NEW.target_type = 'reel' THEN
    v_container_id := NEW.reel_id;
    v_comment_type := 'comment_reel';
    v_mention_target_type := 'reel';
    v_mention_target_id := NEW.reel_id;

    SELECT r.user_id
    INTO v_owner_id
    FROM public.reels r
    WHERE r.id = NEW.reel_id
      AND r.status = 'active';
  ELSE
    v_container_id := NEW.post_id;
    v_comment_type := 'comment_post';
    v_mention_target_type := 'comment';
    v_mention_target_id := NEW.id;

    SELECT p.user_id
    INTO v_owner_id
    FROM public.posts p
    WHERE p.id = NEW.post_id
      AND p.status = 'active';
  END IF;

  IF v_owner_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    SELECT c.user_id
    INTO v_parent_user_id
    FROM public.comments c
    WHERE c.id = NEW.parent_id
      AND c.status = 'active';

    IF v_parent_user_id IS NOT NULL AND v_parent_user_id <> NEW.user_id THEN
      PERFORM private._internal_dispatch_notification(
        v_parent_user_id,
        NEW.user_id,
        'reply',
        v_mention_target_type,
        v_mention_target_id,
        v_container_id,
        'reply:' || NEW.id::text
      );
      v_excluded := pg_catalog.array_append(v_excluded, v_parent_user_id);
    END IF;

    IF v_owner_id <> NEW.user_id AND v_owner_id IS DISTINCT FROM v_parent_user_id THEN
      PERFORM private._internal_dispatch_notification(
        v_owner_id,
        NEW.user_id,
        v_comment_type,
        v_mention_target_type,
        v_mention_target_id,
        v_container_id,
        'comment:' || NEW.id::text
      );
      v_excluded := pg_catalog.array_append(v_excluded, v_owner_id);
    END IF;
  ELSE
    IF v_owner_id <> NEW.user_id THEN
      PERFORM private._internal_dispatch_notification(
        v_owner_id,
        NEW.user_id,
        v_comment_type,
        v_mention_target_type,
        v_mention_target_id,
        v_container_id,
        'comment:' || NEW.id::text
      );
      v_excluded := pg_catalog.array_append(v_excluded, v_owner_id);
    END IF;
  END IF;

  PERFORM private._internal_notify_mentions(
    NEW.body,
    NEW.user_id,
    v_owner_id,
    v_mention_target_type,
    v_mention_target_id,
    v_container_id,
    'mention_comment:' || NEW.id::text,
    v_excluded
  );

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_comment() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_comment() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_comments_notify
  AFTER INSERT ON public.comments
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_comment();

CREATE OR REPLACE FUNCTION private.trg_notify_post_mentions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'active' AND NEW.caption IS NOT NULL THEN
    PERFORM private._internal_notify_mentions(
      NEW.caption,
      NEW.user_id,
      NEW.user_id,
      'post',
      NEW.id,
      NULL,
      'mention_post:' || NEW.id::text
    );
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_post_mentions() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_post_mentions() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_posts_notify_mentions
  AFTER INSERT ON public.posts
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_post_mentions();

CREATE OR REPLACE FUNCTION private.trg_notify_reel_mentions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'active' AND NEW.caption IS NOT NULL THEN
    PERFORM private._internal_notify_mentions(
      NEW.caption,
      NEW.user_id,
      NEW.user_id,
      'reel',
      NEW.id,
      NULL,
      'mention_reel:' || NEW.id::text
    );
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_reel_mentions() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_reel_mentions() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_reels_notify_mentions
  AFTER INSERT ON public.reels
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_reel_mentions();

CREATE OR REPLACE FUNCTION private.trg_notify_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conv public.conversations%ROWTYPE;
  v_recipient_id uuid;
BEGIN
  SELECT *
  INTO v_conv
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF NOT FOUND OR NEW.sender_id NOT IN (v_conv.participant_low, v_conv.participant_high) THEN
    RETURN NEW;
  END IF;

  v_recipient_id := CASE
    WHEN v_conv.participant_low = NEW.sender_id THEN v_conv.participant_high
    ELSE v_conv.participant_low
  END;

  -- Preserve Phase 8 mutual-follow messaging policy
  IF NOT (
    EXISTS (
      SELECT 1 FROM public.follows f1
      WHERE f1.follower_id = NEW.sender_id AND f1.following_id = v_recipient_id
    )
    AND EXISTS (
      SELECT 1 FROM public.follows f2
      WHERE f2.follower_id = v_recipient_id AND f2.following_id = NEW.sender_id
    )
  ) THEN
    RETURN NEW;
  END IF;

  -- Never include NEW.body in notification payloads
  PERFORM private._internal_dispatch_notification(
    v_recipient_id,
    NEW.sender_id,
    'message',
    'conversation',
    NEW.conversation_id,
    NEW.id,
    'message:' || NEW.id::text
  );

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.trg_notify_message() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.trg_notify_message() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_messages_notify
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_notify_message();

-- 4. Realtime Publication (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'notifications'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
  END IF;
END
$$;
