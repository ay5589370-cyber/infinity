-- Phase 12: Permanent Account Deletion Foundation
-- Target: infinity-staging first, then Production (Local migration â€” NOT yet applied)

-- 1. Moderation Logs: drop FK to profiles(id) while keeping NOT NULL admin_id and trg_moderation_logs_immutable
ALTER TABLE public.moderation_logs
  DROP CONSTRAINT IF EXISTS moderation_logs_admin_id_fkey;

-- 2. Conversations & Messages: preserve other participant's conversation history on user deletion
ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_participant_low_fkey,
  DROP CONSTRAINT IF EXISTS conversations_participant_high_fkey,
  DROP CONSTRAINT IF EXISTS conversations_canonical_pair_check,
  DROP CONSTRAINT IF EXISTS conversations_pair_unique;

ALTER TABLE public.conversations
  ALTER COLUMN participant_low DROP NOT NULL,
  ALTER COLUMN participant_high DROP NOT NULL;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_participant_low_fkey
    FOREIGN KEY (participant_low) REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT conversations_participant_high_fkey
    FOREIGN KEY (participant_high) REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT conversations_canonical_pair_check
    CHECK (participant_low IS NULL OR participant_high IS NULL OR participant_low < participant_high);

CREATE UNIQUE INDEX IF NOT EXISTS conversations_pair_unique_idx
  ON public.conversations (participant_low, participant_high)
  WHERE participant_low IS NOT NULL AND participant_high IS NOT NULL;

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_sender_id_fkey;

ALTER TABLE public.messages
  ALTER COLUMN sender_id DROP NOT NULL;

ALTER TABLE public.messages
  ADD CONSTRAINT messages_sender_id_fkey
    FOREIGN KEY (sender_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Update messaging & attachment RLS policies to be NULL-safe and validate independent membership
DROP POLICY IF EXISTS conversations_select_policy ON public.conversations;
CREATE POLICY conversations_select_policy
  ON public.conversations
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (participant_low = (select auth.uid()) OR participant_high = (select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.conversation_participants cp
      WHERE cp.conversation_id = id
        AND cp.user_id = (select auth.uid())
    )
    AND (
      (CASE WHEN participant_low = (select auth.uid()) THEN participant_high ELSE participant_low END) IS NULL
      OR NOT private.is_blocked_between(
        (select auth.uid()),
        CASE WHEN participant_low = (select auth.uid()) THEN participant_high ELSE participant_low END
      )
    )
  );

DROP POLICY IF EXISTS messages_select_policy ON public.messages;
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
        AND (c.participant_low = (select auth.uid()) OR c.participant_high = (select auth.uid()))
        AND EXISTS (
          SELECT 1
          FROM public.conversation_participants cp
          WHERE cp.conversation_id = c.id
            AND cp.user_id = (select auth.uid())
        )
        AND (
          (CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END) IS NULL
          OR NOT private.is_blocked_between(
            (select auth.uid()),
            CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END
          )
        )
    )
  );

DROP POLICY IF EXISTS message_attachments_select_policy ON storage.objects;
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
        AND (c.participant_low = (select auth.uid()) OR c.participant_high = (select auth.uid()))
        AND EXISTS (
          SELECT 1
          FROM public.conversation_participants cp
          WHERE cp.conversation_id = c.id
            AND cp.user_id = (select auth.uid())
        )
        AND (
          (CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END) IS NULL
          OR NOT private.is_blocked_between(
            (select auth.uid()),
            CASE WHEN c.participant_low = (select auth.uid()) THEN c.participant_high ELSE c.participant_low END
          )
        )
    )
  );

-- Update get_conversations_inbox to LEFT JOIN other_p so conversations with deleted users survive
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
    COALESCE(other_p.username, 'Deleted user') AS other_username,
    COALESCE(other_p.full_name, 'Deleted user') AS other_full_name,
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
  JOIN public.conversation_participants me_cp
    ON me_cp.conversation_id = c.id AND me_cp.user_id = v_uid
  LEFT JOIN public.profiles other_p
    ON other_p.id = CASE WHEN c.participant_low = v_uid THEN c.participant_high ELSE c.participant_low END
  LEFT JOIN public.conversation_participants other_cp
    ON other_cp.conversation_id = c.id AND other_cp.user_id = other_p.id
  WHERE (c.participant_low = v_uid OR c.participant_high = v_uid)
    AND (
      other_p.id IS NULL
      OR (other_p.account_status = 'active' AND NOT private.is_blocked_between(v_uid, other_p.id))
    )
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

-- Update send_message to reject sending into a conversation whose other participant was deleted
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

  IF NOT FOUND OR (v_conv.participant_low IS DISTINCT FROM v_uid AND v_conv.participant_high IS DISTINCT FROM v_uid) THEN
    RAISE EXCEPTION 'Conversation not found or unauthorized' USING ERRCODE = '42501';
  END IF;

  v_other_id := CASE WHEN v_conv.participant_low = v_uid THEN v_conv.participant_high ELSE v_conv.participant_low END;

  IF v_other_id IS NULL THEN
    RAISE EXCEPTION 'Conversation is read-only' USING ERRCODE = '42501';
  END IF;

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
    updated_at = pg_catalog.now()
  WHERE id = p_conversation_id;

  INSERT INTO public.conversation_participants (conversation_id, user_id, unread_count)
  VALUES (p_conversation_id, v_other_id, 1)
  ON CONFLICT (conversation_id, user_id)
  DO UPDATE SET
    unread_count = public.conversation_participants.unread_count + 1,
    updated_at = pg_catalog.now();

  RETURN v_msg;
END;
$$;

ALTER FUNCTION public.send_message(uuid, text, uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.send_message(uuid, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_message(uuid, text, uuid, text, text, text) TO authenticated;

-- 3. Reports: preserve moderation evidence on reporter/target deletion via ON DELETE SET NULL + LEFT JOIN
ALTER TABLE public.reports
  DROP CONSTRAINT IF EXISTS reports_reporter_id_fkey,
  DROP CONSTRAINT IF EXISTS reports_target_owner_id_fkey;

ALTER TABLE public.reports
  ALTER COLUMN reporter_id DROP NOT NULL,
  ALTER COLUMN target_owner_id DROP NOT NULL;

ALTER TABLE public.reports
  ADD CONSTRAINT reports_reporter_id_fkey
    FOREIGN KEY (reporter_id) REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT reports_target_owner_id_fkey
    FOREIGN KEY (target_owner_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.admin_list_reports(
  p_status text DEFAULT NULL,
  p_target_type text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  reporter_id uuid,
  reporter_username text,
  target_type text,
  target_id uuid,
  target_owner_id uuid,
  target_owner_username text,
  reason text,
  details text,
  status text,
  moderator_id uuid,
  moderator_notes text,
  resolution_action text,
  resolved_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 50);
BEGIN
  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Both cursor timestamp and cursor ID must be provided together' USING ERRCODE = '22023';
  END IF;

  IF p_status IS NOT NULL AND p_status NOT IN ('pending', 'under_review', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid report status filter' USING ERRCODE = '22023';
  END IF;

  IF p_target_type IS NOT NULL AND p_target_type NOT IN ('user', 'post', 'reel', 'story', 'comment') THEN
    RAISE EXCEPTION 'Invalid report target type filter' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.reporter_id,
    COALESCE(rep.username, 'Deleted user') AS reporter_username,
    r.target_type,
    r.target_id,
    r.target_owner_id,
    COALESCE(own.username, 'Deleted user') AS target_owner_username,
    r.reason,
    r.details,
    r.status,
    r.moderator_id,
    r.moderator_notes,
    r.resolution_action,
    r.resolved_at,
    r.created_at
  FROM public.reports r
  LEFT JOIN public.profiles rep ON rep.id = r.reporter_id
  LEFT JOIN public.profiles own ON own.id = r.target_owner_id
  WHERE (p_status IS NULL OR r.status = p_status)
    AND (p_target_type IS NULL OR r.target_type = p_target_type)
    AND (
      p_cursor_created_at IS NULL
      OR r.created_at < p_cursor_created_at
      OR (p_cursor_created_at IS NOT NULL AND r.created_at = p_cursor_created_at AND r.id < p_cursor_id)
    )
  ORDER BY r.created_at DESC, r.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.admin_list_reports(text, text, integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_reports(text, text, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_reports(text, text, integer, timestamptz, uuid) TO authenticated;

-- 4. Durable Account Deletion Job & Storage Queue Tables (private schema, service_role only)
CREATE TABLE IF NOT EXISTS private.account_deletion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'requested' CHECK (
    status IN ('requested', 'prepared', 'auth_deleted', 'cleanup_pending', 'completed', 'failed', 'dead_letter')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_retry_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  locked_at timestamptz,
  confirmed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_jobs_status_retry
  ON private.account_deletion_jobs (status, next_retry_at ASC)
  WHERE status IN ('prepared', 'auth_deleted', 'cleanup_pending', 'failed');

ALTER TABLE private.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.account_deletion_jobs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.account_deletion_jobs TO service_role;

CREATE TABLE IF NOT EXISTS private.account_deletion_storage_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES private.account_deletion_jobs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  bucket_id text NOT NULL CHECK (
    bucket_id IN (
      'avatars', 'public-posts', 'private-posts',
      'private-reels', 'private-thumbnails', 'public-thumbnails',
      'stories', 'message-attachments'
    )
    AND bucket_id <> 'audio-assets'
  ),
  object_path text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'deleted', 'failed', 'dead_letter')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_retry_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT account_deletion_storage_queue_unique UNIQUE (bucket_id, object_path)
);

CREATE INDEX IF NOT EXISTS idx_account_deletion_storage_queue_claim
  ON private.account_deletion_storage_queue (status, next_retry_at ASC, job_id)
  WHERE status IN ('pending', 'processing', 'failed');

ALTER TABLE private.account_deletion_storage_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.account_deletion_storage_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.account_deletion_storage_queue TO service_role;

-- 5. Service-Role Internal RPCs for Account Deletion & Storage Cleanup
CREATE OR REPLACE FUNCTION public._internal_prepare_account_deletion(
  p_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job_id uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID is required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('delete_account:' || p_user_id::text));

  IF private.is_admin(p_user_id) THEN
    RAISE EXCEPTION 'Admin accounts cannot self-delete' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.account_deletion_jobs (user_id, status, confirmed_at, updated_at)
  VALUES (p_user_id, 'prepared', pg_catalog.now(), pg_catalog.now())
  ON CONFLICT (user_id)
  DO UPDATE SET
    status = CASE
      WHEN private.account_deletion_jobs.status IN ('auth_deleted', 'cleanup_pending', 'completed')
        THEN private.account_deletion_jobs.status
      ELSE 'prepared'
    END,
    confirmed_at = pg_catalog.now(),
    updated_at = pg_catalog.now()
  RETURNING id INTO v_job_id;

  -- Snapshot user-owned Storage objects across the 8 user buckets only (never audio-assets).
  -- Path-prefix fallback applies ONLY when both owner and owner_id are NULL.
  INSERT INTO private.account_deletion_storage_queue (job_id, user_id, bucket_id, object_path)
  SELECT v_job_id, p_user_id, o.bucket_id, o.name
  FROM storage.objects o
  WHERE o.bucket_id IN (
    'avatars', 'public-posts', 'private-posts',
    'private-reels', 'private-thumbnails', 'public-thumbnails', 'stories'
  )
    AND (
      (o.owner = p_user_id AND (o.owner_id IS NULL OR o.owner_id = p_user_id::text))
      OR (o.owner_id = p_user_id::text AND (o.owner IS NULL OR o.owner = p_user_id))
      OR (
        o.owner IS NULL
        AND o.owner_id IS NULL
        AND o.name LIKE (p_user_id::text || '/%')
      )
    )
  UNION
  SELECT v_job_id, p_user_id, o.bucket_id, o.name
  FROM storage.objects o
  WHERE o.bucket_id = 'message-attachments'
    AND (
      (o.owner = p_user_id AND (o.owner_id IS NULL OR o.owner_id = p_user_id::text))
      OR (o.owner_id = p_user_id::text AND (o.owner IS NULL OR o.owner = p_user_id))
    )
  ON CONFLICT (bucket_id, object_path) DO NOTHING;

  RETURN v_job_id;
END;
$$;

ALTER FUNCTION public._internal_prepare_account_deletion(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_prepare_account_deletion(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_set_account_deletion_status(
  p_job_id uuid,
  p_status text,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE private.account_deletion_jobs
  SET
    status = p_status,
    attempts = CASE WHEN p_status IN ('failed', 'dead_letter') THEN attempts + 1 ELSE attempts END,
    next_retry_at = CASE
      WHEN p_status = 'failed' THEN pg_catalog.now() + (interval '2 minutes' * pg_catalog.power(2, LEAST(attempts, 8)))
      ELSE next_retry_at
    END,
    locked_at = NULL,
    last_error = p_error,
    updated_at = pg_catalog.now()
  WHERE id = p_job_id;
END;
$$;

ALTER FUNCTION public._internal_set_account_deletion_status(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_set_account_deletion_status(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_set_account_deletion_status(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_claim_prepared_deletion_jobs(
  p_limit integer DEFAULT 10
)
RETURNS TABLE (
  job_id uuid,
  user_id uuid,
  attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50);
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT j.id
    FROM private.account_deletion_jobs j
    WHERE j.status = 'prepared'
      AND j.updated_at < pg_catalog.now() - interval '5 minutes'
      AND (j.locked_at IS NULL OR j.locked_at < pg_catalog.now() - interval '10 minutes')
    ORDER BY j.updated_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE private.account_deletion_jobs j
  SET locked_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  FROM claimed c
  WHERE j.id = c.id
  RETURNING j.id AS job_id, j.user_id, j.attempts;
END;
$$;

ALTER FUNCTION public._internal_claim_prepared_deletion_jobs(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_prepared_deletion_jobs(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_prepared_deletion_jobs(integer) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_claim_deletion_storage_batch(
  p_limit integer DEFAULT 100,
  p_job_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  job_id uuid,
  bucket_id text,
  object_path text,
  attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
BEGIN
  RETURN QUERY
  WITH claimed AS (
    SELECT q.id
    FROM private.account_deletion_storage_queue q
    JOIN private.account_deletion_jobs j ON j.id = q.job_id
    WHERE j.status IN ('auth_deleted', 'cleanup_pending')
      AND (p_job_id IS NULL OR q.job_id = p_job_id)
      AND (
        (q.status IN ('pending', 'failed') AND q.next_retry_at <= pg_catalog.now())
        OR (q.status = 'processing' AND q.locked_at < pg_catalog.now() - interval '10 minutes')
      )
    ORDER BY q.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE private.account_deletion_storage_queue q
  SET status = 'processing',
      locked_at = pg_catalog.now(),
      attempts = q.attempts + 1,
      updated_at = pg_catalog.now()
  FROM claimed c
  WHERE q.id = c.id
  RETURNING q.id, q.job_id, q.bucket_id, q.object_path, q.attempts;
END;
$$;

ALTER FUNCTION public._internal_claim_deletion_storage_batch(integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_claim_deletion_storage_batch(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_claim_deletion_storage_batch(integer, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_mark_deletion_storage_item(
  p_item_id uuid,
  p_status text,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE private.account_deletion_storage_queue
  SET
    status = CASE
      WHEN p_status = 'failed' AND attempts >= 10 THEN 'dead_letter'
      ELSE p_status
    END,
    next_retry_at = CASE
      WHEN p_status = 'failed' THEN pg_catalog.now() + (interval '2 minutes' * pg_catalog.power(2, LEAST(attempts, 8)))
      ELSE next_retry_at
    END,
    locked_at = NULL,
    last_error = p_error,
    updated_at = pg_catalog.now()
  WHERE id = p_item_id;
END;
$$;

ALTER FUNCTION public._internal_mark_deletion_storage_item(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_mark_deletion_storage_item(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_mark_deletion_storage_item(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public._internal_finalize_completed_deletion_jobs()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  UPDATE private.account_deletion_jobs j
  SET status = 'completed',
      locked_at = NULL,
      updated_at = pg_catalog.now()
  WHERE j.status IN ('auth_deleted', 'cleanup_pending')
    AND NOT EXISTS (
      SELECT 1
      FROM private.account_deletion_storage_queue q
      WHERE q.job_id = j.id
        AND q.status IN ('pending', 'processing', 'failed')
    );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

ALTER FUNCTION public._internal_finalize_completed_deletion_jobs() OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_finalize_completed_deletion_jobs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_finalize_completed_deletion_jobs() TO service_role;
