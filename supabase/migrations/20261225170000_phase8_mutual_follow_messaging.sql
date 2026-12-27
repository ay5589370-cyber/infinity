-- Phase 8 Migration 24: Mutual Follow Messaging Enforcement
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Private mutual-follow helper
CREATE OR REPLACE FUNCTION private.are_mutual_followers(
  p_user_a uuid,
  p_user_b uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_user_a IS NULL OR p_user_b IS NULL OR p_user_a = p_user_b THEN false
    WHEN (select auth.uid()) IS NULL THEN false
    WHEN (select auth.uid()) IS DISTINCT FROM p_user_a
      AND (select auth.uid()) IS DISTINCT FROM p_user_b THEN false
    ELSE (
      EXISTS (
        SELECT 1
        FROM public.follows f1
        WHERE f1.follower_id = p_user_a
          AND f1.following_id = p_user_b
      )
      AND EXISTS (
        SELECT 1
        FROM public.follows f2
        WHERE f2.follower_id = p_user_b
          AND f2.following_id = p_user_a
      )
    )
  END;
$$;

ALTER FUNCTION private.are_mutual_followers(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.are_mutual_followers(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.are_mutual_followers(uuid, uuid) TO authenticated;

-- 2. Enforce mutual follow in get_or_create_conversation
CREATE OR REPLACE FUNCTION public.get_or_create_conversation(
  p_other_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_low uuid;
  v_high uuid;
  v_conv_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_other_user_id IS NULL OR p_other_user_id = v_uid THEN
    RAISE EXCEPTION 'Valid recipient required' USING ERRCODE = '22023';
  END IF;

  IF NOT private.is_active_user(p_other_user_id) THEN
    RAISE EXCEPTION 'Recipient is not active' USING ERRCODE = '42501';
  END IF;

  IF private.is_blocked_between(v_uid, p_other_user_id) THEN
    RAISE EXCEPTION 'Cannot message blocked user' USING ERRCODE = '42501';
  END IF;

  IF NOT private.are_mutual_followers(v_uid, p_other_user_id) THEN
    RAISE EXCEPTION 'Messaging requires mutual follow' USING ERRCODE = '42501';
  END IF;

  v_low := LEAST(v_uid, p_other_user_id);
  v_high := GREATEST(v_uid, p_other_user_id);

  INSERT INTO public.conversations (participant_low, participant_high)
  VALUES (v_low, v_high)
  ON CONFLICT (participant_low, participant_high) DO NOTHING;

  SELECT c.id
  INTO v_conv_id
  FROM public.conversations c
  WHERE c.participant_low = v_low
    AND c.participant_high = v_high;

  INSERT INTO public.conversation_participants (conversation_id, user_id)
  VALUES (v_conv_id, v_low), (v_conv_id, v_high)
  ON CONFLICT (conversation_id, user_id) DO NOTHING;

  RETURN v_conv_id;
END;
$$;

ALTER FUNCTION public.get_or_create_conversation(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_or_create_conversation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_or_create_conversation(uuid) TO authenticated;

-- 3. Enforce mutual follow in send_message on every invocation (including retries)
CREATE OR REPLACE FUNCTION public.send_message(
  p_conversation_id uuid,
  p_body text DEFAULT '',
  p_client_msg_id uuid DEFAULT NULL,
  p_attachment_bucket text DEFAULT NULL,
  p_attachment_path text DEFAULT NULL,
  p_attachment_mime_type text DEFAULT NULL
)
RETURNS public.messages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_conv public.conversations%ROWTYPE;
  v_other_id uuid;
  v_body text := COALESCE(p_body, '');
  v_trimmed text := pg_catalog.btrim(COALESCE(p_body, ''));
  v_msg public.messages%ROWTYPE;
  v_preview text;
  v_obj_mime text;
  v_ext text;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_conversation_id IS NULL THEN
    RAISE EXCEPTION 'Conversation ID is required' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_conv
  FROM public.conversations c
  WHERE c.id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND OR v_uid NOT IN (v_conv.participant_low, v_conv.participant_high) THEN
    RAISE EXCEPTION 'Conversation not found or unauthorized' USING ERRCODE = '42501';
  END IF;

  v_other_id := CASE WHEN v_conv.participant_low = v_uid THEN v_conv.participant_high ELSE v_conv.participant_low END;

  IF NOT private.is_active_user(v_other_id) THEN
    RAISE EXCEPTION 'Recipient account is not active' USING ERRCODE = '42501';
  END IF;

  IF private.is_blocked_between(v_uid, v_other_id) THEN
    RAISE EXCEPTION 'Cannot send message to blocked user' USING ERRCODE = '42501';
  END IF;

  IF NOT private.are_mutual_followers(v_uid, v_other_id) THEN
    RAISE EXCEPTION 'Messaging requires mutual follow' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.char_length(v_body) > 2000 THEN
    RAISE EXCEPTION 'Message body exceeds 2000 characters' USING ERRCODE = '22023';
  END IF;

  IF v_trimmed = '' AND p_attachment_path IS NULL THEN
    RAISE EXCEPTION 'Message must include text or an attachment' USING ERRCODE = '22023';
  END IF;

  IF p_attachment_path IS NOT NULL THEN
    IF p_attachment_bucket IS DISTINCT FROM 'message-attachments' THEN
      RAISE EXCEPTION 'Invalid attachment bucket' USING ERRCODE = '22023';
    END IF;
    IF p_attachment_mime_type IS NULL OR p_attachment_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
      RAISE EXCEPTION 'Unsupported attachment MIME type' USING ERRCODE = '22023';
    END IF;
    IF p_attachment_path !~ ('^' || p_conversation_id::text || '/' || v_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|jpeg|png|webp)$') THEN
      RAISE EXCEPTION 'Invalid attachment path for conversation or sender' USING ERRCODE = '42501';
    END IF;

    v_ext := pg_catalog.lower(pg_catalog.split_part(p_attachment_path, '.', 2));
    IF NOT (
      (p_attachment_mime_type = 'image/jpeg' AND v_ext IN ('jpg', 'jpeg'))
      OR (p_attachment_mime_type = 'image/png' AND v_ext = 'png')
      OR (p_attachment_mime_type = 'image/webp' AND v_ext = 'webp')
    ) THEN
      RAISE EXCEPTION 'Attachment extension does not match MIME type' USING ERRCODE = '22023';
    END IF;

    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(o.metadata->>'mimetype'), ''))
    INTO v_obj_mime
    FROM storage.objects o
    WHERE o.bucket_id = 'message-attachments'
      AND o.name = p_attachment_path
      AND o.owner_id = v_uid::text;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Attachment object not found or unauthorized' USING ERRCODE = '42501';
    END IF;

    IF v_obj_mime IS NULL OR v_obj_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
      RAISE EXCEPTION 'Stored attachment MIME type is unsupported' USING ERRCODE = '22023';
    END IF;

    IF v_obj_mime IS DISTINCT FROM p_attachment_mime_type THEN
      RAISE EXCEPTION 'Attachment MIME type mismatch' USING ERRCODE = '22023';
    END IF;
  ELSIF p_attachment_bucket IS NOT NULL OR p_attachment_mime_type IS NOT NULL THEN
    RAISE EXCEPTION 'Incomplete attachment metadata' USING ERRCODE = '22023';
  END IF;

  IF p_client_msg_id IS NOT NULL THEN
    SELECT *
    INTO v_msg
    FROM public.messages m
    WHERE m.conversation_id = p_conversation_id
      AND m.sender_id = v_uid
      AND m.client_msg_id = p_client_msg_id;
    IF FOUND THEN
      RETURN v_msg;
    END IF;
  END IF;

  INSERT INTO public.messages (
    conversation_id,
    sender_id,
    client_msg_id,
    body,
    attachment_bucket,
    attachment_path,
    attachment_mime_type
  )
  VALUES (
    p_conversation_id,
    v_uid,
    p_client_msg_id,
    v_body,
    p_attachment_bucket,
    p_attachment_path,
    p_attachment_mime_type
  )
  RETURNING * INTO v_msg;

  v_preview := CASE
    WHEN v_trimmed <> '' THEN pg_catalog.left(v_trimmed, 120)
    ELSE 'Sent an image'
  END;

  UPDATE public.conversations
  SET
    last_message_id = v_msg.id,
    last_message_preview = v_preview,
    last_message_at = v_msg.created_at,
    last_sender_id = v_uid,
    updated_at = v_msg.created_at
  WHERE id = p_conversation_id;

  INSERT INTO public.conversation_participants (conversation_id, user_id, unread_count)
  VALUES (p_conversation_id, v_other_id, 1)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET unread_count = public.conversation_participants.unread_count + 1;

  RETURN v_msg;
END;
$$;

ALTER FUNCTION public.send_message(uuid, text, uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.send_message(uuid, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_message(uuid, text, uuid, text, text, text) TO authenticated;

-- 4. Harden Storage INSERT policy to require mutual follow and non-blocked participants
-- Historical SELECT and orphan DELETE policies remain untouched.
DROP POLICY IF EXISTS message_attachments_insert_policy ON storage.objects;

CREATE POLICY message_attachments_insert_policy
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'message-attachments'
    AND private.is_active_user((select auth.uid()))
    AND name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || (select auth.uid())::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|jpeg|png|webp)$')
    AND EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = CASE
        WHEN pg_catalog.split_part(name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (pg_catalog.split_part(name, '/', 1))::uuid
        ELSE NULL
      END
        AND (select auth.uid()) IN (c.participant_low, c.participant_high)
        AND NOT private.is_blocked_between(
          (select auth.uid()),
          CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END
        )
        AND private.are_mutual_followers(
          (select auth.uid()),
          CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END
        )
    )
  );
