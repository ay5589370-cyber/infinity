-- Phase 8 Stage 8A: Messaging Database Foundation, RLS, Storage & Realtime
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Tables
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_low uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  participant_high uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_message_id uuid NULL,
  last_message_preview text NOT NULL DEFAULT '',
  last_message_at timestamptz NULL,
  last_sender_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT conversations_canonical_pair_check CHECK (participant_low < participant_high),
  CONSTRAINT conversations_pair_unique UNIQUE (participant_low, participant_high)
);

CREATE INDEX IF NOT EXISTS idx_conversations_low_last_msg
  ON public.conversations (participant_low, last_message_at DESC NULLS LAST, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_high_last_msg
  ON public.conversations (participant_high, last_message_at DESC NULLS LAST, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.conversation_participants (
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT '1970-01-01T00:00:00Z'::timestamptz,
  last_read_message_id uuid NULL,
  unread_count integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_user
  ON public.conversation_participants (user_id, conversation_id);

CREATE TABLE IF NOT EXISTS public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  client_msg_id uuid NULL,
  body text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(body) <= 2000),
  attachment_bucket text NULL CHECK (attachment_bucket IS NULL OR attachment_bucket = 'message-attachments'),
  attachment_path text NULL,
  attachment_mime_type text NULL CHECK (
    attachment_mime_type IS NULL
    OR attachment_mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT messages_non_empty_content_check CHECK (
    pg_catalog.btrim(body) <> '' OR attachment_path IS NOT NULL
  ),
  CONSTRAINT messages_attachment_consistency_check CHECK (
    (attachment_bucket IS NULL AND attachment_path IS NULL AND attachment_mime_type IS NULL)
    OR (
      attachment_bucket = 'message-attachments'
      AND attachment_path IS NOT NULL
      AND attachment_mime_type IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency
  ON public.messages (conversation_id, sender_id, client_msg_id)
  WHERE client_msg_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conversation_keyset
  ON public.messages (conversation_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_sender_id
  ON public.messages (sender_id);

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_last_message_fk
  FOREIGN KEY (last_message_id) REFERENCES public.messages(id) ON DELETE SET NULL;

ALTER TABLE public.conversation_participants
  ADD CONSTRAINT conversation_participants_last_read_msg_fk
  FOREIGN KEY (last_read_message_id) REFERENCES public.messages(id) ON DELETE SET NULL;

-- 2. RLS & Table Privileges (RPC-only mutations)
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.conversations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.conversation_participants FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.conversations TO authenticated;
GRANT SELECT ON TABLE public.conversation_participants TO authenticated;
GRANT SELECT ON TABLE public.messages TO authenticated;

GRANT ALL ON TABLE public.conversations TO service_role;
GRANT ALL ON TABLE public.conversation_participants TO service_role;
GRANT ALL ON TABLE public.messages TO service_role;

CREATE POLICY conversations_select_policy
  ON public.conversations
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (select auth.uid()) IN (participant_low, participant_high)
    AND NOT private.is_blocked_between(
      (select auth.uid()),
      CASE WHEN participant_low = (select auth.uid()) THEN participant_high ELSE participant_low END
    )
  );

CREATE POLICY conversation_participants_select_policy
  ON public.conversation_participants
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY messages_select_policy
  ON public.messages
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.conversations c
      WHERE c.id = conversation_id
        AND (select auth.uid()) IN (c.participant_low, c.participant_high)
        AND NOT private.is_blocked_between(
          (select auth.uid()),
          CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END
        )
    )
  );

-- 3. RPCs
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

CREATE OR REPLACE FUNCTION public.get_conversations_inbox(
  p_limit integer DEFAULT 20,
  p_cursor_updated_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  conversation_id uuid,
  other_user_id uuid,
  other_username text,
  other_full_name text,
  other_avatar_bucket text,
  other_avatar_path text,
  last_message_id uuid,
  last_message_preview text,
  last_message_at timestamptz,
  last_sender_id uuid,
  unread_count integer,
  other_last_read_at timestamptz,
  updated_at timestamptz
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
    c.id AS conversation_id,
    other_p.id AS other_user_id,
    other_p.username AS other_username,
    other_p.full_name AS other_full_name,
    other_p.avatar_bucket AS other_avatar_bucket,
    other_p.avatar_path AS other_avatar_path,
    c.last_message_id,
    c.last_message_preview,
    c.last_message_at,
    c.last_sender_id,
    COALESCE(me_cp.unread_count, 0) AS unread_count,
    other_cp.last_read_at AS other_last_read_at,
    c.updated_at
  FROM public.conversations c
  JOIN public.profiles other_p
    ON other_p.id = CASE WHEN c.participant_low = v_uid THEN c.participant_high ELSE c.participant_low END
  LEFT JOIN public.conversation_participants me_cp
    ON me_cp.conversation_id = c.id AND me_cp.user_id = v_uid
  LEFT JOIN public.conversation_participants other_cp
    ON other_cp.conversation_id = c.id AND other_cp.user_id = other_p.id
  WHERE v_uid IN (c.participant_low, c.participant_high)
    AND other_p.account_status = 'active'
    AND NOT private.is_blocked_between(v_uid, other_p.id)
    AND (
      p_cursor_updated_at IS NULL
      OR COALESCE(c.last_message_at, c.created_at) < p_cursor_updated_at
      OR (
        p_cursor_id IS NOT NULL
        AND COALESCE(c.last_message_at, c.created_at) = p_cursor_updated_at
        AND c.id < p_cursor_id
      )
    )
  ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_conversations_inbox(integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_conversations_inbox(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_conversations_inbox(integer, timestamptz, uuid) TO authenticated;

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

CREATE OR REPLACE FUNCTION public.mark_conversation_read(
  p_conversation_id uuid,
  p_last_read_message_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_conv public.conversations%ROWTYPE;
  v_target_created_at timestamptz;
  v_existing_read_id uuid;
  v_existing_read_created_at timestamptz;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_conversation_id IS NULL THEN
    RAISE EXCEPTION 'Conversation ID is required' USING ERRCODE = '22023';
  END IF;

  -- Acquire the same row lock as send_message to prevent lost unread increments and deadlocks
  SELECT *
  INTO v_conv
  FROM public.conversations c
  WHERE c.id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND OR v_uid NOT IN (v_conv.participant_low, v_conv.participant_high) THEN
    RAISE EXCEPTION 'Conversation not found or unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_last_read_message_id IS NOT NULL THEN
    SELECT m.created_at
    INTO v_target_created_at
    FROM public.messages m
    WHERE m.id = p_last_read_message_id
      AND m.conversation_id = p_conversation_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Message does not belong to conversation' USING ERRCODE = '22023';
    END IF;

    SELECT cp.last_read_message_id, m.created_at
    INTO v_existing_read_id, v_existing_read_created_at
    FROM public.conversation_participants cp
    LEFT JOIN public.messages m ON m.id = cp.last_read_message_id
    WHERE cp.conversation_id = p_conversation_id
      AND cp.user_id = v_uid;

    IF v_existing_read_id IS NOT NULL AND v_existing_read_created_at IS NOT NULL THEN
      IF (v_target_created_at, p_last_read_message_id) <= (v_existing_read_created_at, v_existing_read_id) THEN
        RETURN;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.conversation_participants (
    conversation_id,
    user_id,
    last_read_at,
    last_read_message_id,
    unread_count
  )
  VALUES (
    p_conversation_id,
    v_uid,
    v_now,
    p_last_read_message_id,
    0
  )
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET
    unread_count = 0,
    last_read_at = GREATEST(public.conversation_participants.last_read_at, EXCLUDED.last_read_at),
    last_read_message_id = COALESCE(EXCLUDED.last_read_message_id, public.conversation_participants.last_read_message_id);
END;
$$;

ALTER FUNCTION public.mark_conversation_read(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mark_conversation_read(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_conversation_read(uuid, uuid) TO authenticated;

-- 4. Private 'message-attachments' Storage Bucket (10 MiB, images only) & RLS
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'message-attachments',
  'message-attachments',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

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
    )
  );

CREATE POLICY message_attachments_select_policy
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND private.is_active_user((select auth.uid()))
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
    )
  );

CREATE OR REPLACE FUNCTION private.is_message_attachment_referenced(
  p_object_path text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_object_path IS NULL OR pg_catalog.btrim(p_object_path) = '' THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.messages m
      WHERE m.attachment_bucket = 'message-attachments'
        AND m.attachment_path = p_object_path
    )
  END;
$$;

ALTER FUNCTION private.is_message_attachment_referenced(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_message_attachment_referenced(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_message_attachment_referenced(text) TO authenticated;

CREATE POLICY message_attachments_delete_policy
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'message-attachments'
    AND private.is_active_user((select auth.uid()))
    AND owner_id = (select auth.uid())::text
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
    )
    AND NOT private.is_message_attachment_referenced(storage.objects.name)
  );

-- 5. Realtime Publication (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.messages;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'conversation_participants'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_participants;
  END IF;
END
$$;
