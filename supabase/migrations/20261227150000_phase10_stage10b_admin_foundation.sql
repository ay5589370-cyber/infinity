-- Phase 10 Stage 10B: Admin Console Database Foundation
-- Target: infinity-staging ONLY (Local migration — NOT yet applied)

-- 1. Harden Active-Admin Authorization Helpers

CREATE OR REPLACE FUNCTION private.is_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_uid IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.profiles p ON p.id = ur.user_id
      WHERE ur.user_id = p_uid
        AND ur.role = 'admin'
        AND p.account_status = 'active'
    )
  END;
$$;

ALTER FUNCTION private.is_admin(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.is_admin(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private._internal_assert_active_admin()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT private.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Active admin authorization required' USING ERRCODE = '42501';
  END IF;
  RETURN v_uid;
END;
$$;

ALTER FUNCTION private._internal_assert_active_admin() OWNER TO postgres;
REVOKE ALL ON FUNCTION private._internal_assert_active_admin() FROM PUBLIC, anon, authenticated;

-- 2. Reports Table

CREATE TABLE IF NOT EXISTS public.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('user', 'post', 'reel', 'story', 'comment')),
  target_id uuid NOT NULL,
  target_owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN (
    'spam',
    'harassment',
    'hate_speech',
    'nudity',
    'violence',
    'misinformation',
    'impersonation',
    'other'
  )),
  details text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(details) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'under_review', 'resolved', 'dismissed')),
  moderator_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  moderator_notes text NULL CHECK (moderator_notes IS NULL OR pg_catalog.char_length(moderator_notes) <= 1000),
  resolution_action text NULL CHECK (
    resolution_action IS NULL
    OR resolution_action IN ('none', 'dismissed')
  ),
  resolved_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT reports_no_self CHECK (reporter_id <> target_owner_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_reports_open_duplicate
  ON public.reports (reporter_id, target_type, target_id)
  WHERE status IN ('pending', 'under_review');

CREATE INDEX IF NOT EXISTS idx_reports_status_created
  ON public.reports (status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_reports_reporter_created
  ON public.reports (reporter_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_reports_target
  ON public.reports (target_type, target_id);

CREATE OR REPLACE TRIGGER trg_reports_updated_at
  BEFORE UPDATE ON public.reports
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.reports TO authenticated;
GRANT ALL ON TABLE public.reports TO service_role;

CREATE POLICY reports_select_policy
  ON public.reports
  FOR SELECT
  TO authenticated
  USING (
    (
      reporter_id = (select auth.uid())
      AND private.is_active_user((select auth.uid()))
    )
    OR private.is_admin((select auth.uid()))
  );

-- 3. Append-Only Moderation Audit Logs Table

CREATE TABLE IF NOT EXISTS public.moderation_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN (
    'suspend_user',
    'reactivate_user',
    'grant_admin',
    'revoke_admin',
    'remove_content',
    'restore_content',
    'review_report',
    'resolve_report',
    'dismiss_report',
    'update_platform_setting'
  )),
  target_type text NOT NULL CHECK (target_type IN (
    'user',
    'post',
    'reel',
    'story',
    'comment',
    'report',
    'platform_setting'
  )),
  target_id text NOT NULL CHECK (pg_catalog.btrim(target_id) <> ''),
  reason text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(reason) <= 1000),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_moderation_logs_created
  ON public.moderation_logs (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_logs_admin
  ON public.moderation_logs (admin_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_moderation_logs_target
  ON public.moderation_logs (target_type, target_id, created_at DESC);

CREATE OR REPLACE FUNCTION private.prevent_moderation_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Moderation logs are append-only' USING ERRCODE = '42501';
END;
$$;

ALTER FUNCTION private.prevent_moderation_log_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.prevent_moderation_log_mutation() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_moderation_logs_immutable
  BEFORE UPDATE OR DELETE ON public.moderation_logs
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_moderation_log_mutation();

ALTER TABLE public.moderation_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.moderation_logs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.moderation_logs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.moderation_logs TO service_role;

CREATE POLICY moderation_logs_select_policy
  ON public.moderation_logs
  FOR SELECT
  TO authenticated
  USING (private.is_admin((select auth.uid())));

-- 4. User-Facing Report Submission RPC

CREATE OR REPLACE FUNCTION public.submit_report(
  p_target_type text,
  p_target_id uuid,
  p_reason text,
  p_details text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_target_owner_id uuid;
  v_details text := pg_catalog.btrim(COALESCE(p_details, ''));
  v_limit_jsonb jsonb;
  v_limit_bigint bigint;
  v_daily_limit integer := 10;
  v_rate jsonb;
  v_report_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_target_type IS NULL OR p_target_type NOT IN ('user', 'post', 'reel', 'story', 'comment') THEN
    RAISE EXCEPTION 'Invalid report target type' USING ERRCODE = '22023';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Report target ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_reason IS NULL OR p_reason NOT IN (
    'spam', 'harassment', 'hate_speech', 'nudity', 'violence', 'misinformation', 'impersonation', 'other'
  ) THEN
    RAISE EXCEPTION 'Invalid report reason' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_details) > 1000 THEN
    RAISE EXCEPTION 'Report details exceed 1000 characters' USING ERRCODE = '22023';
  END IF;

  -- Lock target row FOR SHARE so concurrent deletion cannot race and leave an orphan report
  IF p_target_type = 'user' THEN
    SELECT pr.id
    INTO v_target_owner_id
    FROM public.profiles pr
    WHERE pr.id = p_target_id
      AND pr.account_status = 'active'
    FOR SHARE;
  ELSIF p_target_type = 'post' THEN
    SELECT po.user_id
    INTO v_target_owner_id
    FROM public.posts po
    WHERE po.id = p_target_id
      AND po.status = 'active'
    FOR SHARE;
  ELSIF p_target_type = 'reel' THEN
    SELECT r.user_id
    INTO v_target_owner_id
    FROM public.reels r
    WHERE r.id = p_target_id
      AND r.status = 'active'
    FOR SHARE;
  ELSIF p_target_type = 'story' THEN
    SELECT s.user_id
    INTO v_target_owner_id
    FROM public.stories s
    WHERE s.id = p_target_id
      AND s.status = 'active'
      AND s.expires_at > pg_catalog.now()
    FOR SHARE;
  ELSIF p_target_type = 'comment' THEN
    SELECT c.user_id
    INTO v_target_owner_id
    FROM public.comments c
    WHERE c.id = p_target_id
      AND c.status = 'active'
    FOR SHARE;
  END IF;

  IF v_target_owner_id IS NULL THEN
    RAISE EXCEPTION 'Report target not found or unavailable' USING ERRCODE = 'P0002';
  END IF;

  IF v_target_owner_id = v_uid THEN
    RAISE EXCEPTION 'You cannot report your own account or content' USING ERRCODE = '22023';
  END IF;

  IF p_target_type = 'user' THEN
    IF private.is_blocked_between(v_uid, v_target_owner_id) THEN
      RAISE EXCEPTION 'Report target not found or unavailable' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT private._internal_can_user_view_content(v_uid, v_target_owner_id) THEN
      RAISE EXCEPTION 'Report target not found or unavailable' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reports rep
    WHERE rep.reporter_id = v_uid
      AND rep.target_type = p_target_type
      AND rep.target_id = p_target_id
      AND rep.status IN ('pending', 'under_review')
  ) THEN
    RAISE EXCEPTION 'You already have an open report for this target' USING ERRCODE = '23505';
  END IF;

  SELECT ps.value
  INTO v_limit_jsonb
  FROM public.platform_settings ps
  WHERE ps.key = 'rate_limit_reports_per_day';

  IF FOUND AND v_limit_jsonb IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(v_limit_jsonb) <> 'number'
       OR NOT ((v_limit_jsonb #>> '{}') ~ '^[0-9]+$') THEN
      RAISE EXCEPTION 'Invalid rate_limit_reports_per_day configuration' USING ERRCODE = '22023';
    END IF;

    v_limit_bigint := (v_limit_jsonb #>> '{}')::bigint;
    IF v_limit_bigint < 1 OR v_limit_bigint > 1000 THEN
      RAISE EXCEPTION 'rate_limit_reports_per_day out of valid range (1-1000)' USING ERRCODE = '22023';
    END IF;
    v_daily_limit := v_limit_bigint::integer;
  ELSE
    v_daily_limit := 10;
  END IF;

  v_rate := private.check_rate_limit(v_uid, 'report', 'day', v_daily_limit);
  IF NOT COALESCE((v_rate ->> 'allowed')::boolean, false) THEN
    RAISE EXCEPTION 'Daily report limit reached. Try again later.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.reports (
    reporter_id,
    target_type,
    target_id,
    target_owner_id,
    reason,
    details
  )
  VALUES (
    v_uid,
    p_target_type,
    p_target_id,
    v_target_owner_id,
    p_reason,
    v_details
  )
  RETURNING id INTO v_report_id;

  RETURN v_report_id;
END;
$$;

ALTER FUNCTION public.submit_report(text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.submit_report(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_report(text, uuid, text, text) TO authenticated;

-- 5. Admin Dashboard & User Management RPCs

CREATE OR REPLACE FUNCTION public.admin_get_dashboard_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
  v_total_users bigint;
  v_active_users bigint;
  v_suspended_users bigint;
  v_admin_count bigint;
  v_pending_reports bigint;
  v_under_review_reports bigint;
  v_moderation_24h bigint;
BEGIN
  SELECT
    pg_catalog.count(*),
    pg_catalog.count(*) FILTER (WHERE p.account_status = 'active'),
    pg_catalog.count(*) FILTER (WHERE p.account_status = 'suspended')
  INTO v_total_users, v_active_users, v_suspended_users
  FROM public.profiles p;

  SELECT pg_catalog.count(*)
  INTO v_admin_count
  FROM public.user_roles ur
  JOIN public.profiles p ON p.id = ur.user_id
  WHERE ur.role = 'admin'
    AND p.account_status = 'active';

  SELECT
    pg_catalog.count(*) FILTER (WHERE r.status = 'pending'),
    pg_catalog.count(*) FILTER (WHERE r.status = 'under_review')
  INTO v_pending_reports, v_under_review_reports
  FROM public.reports r;

  SELECT pg_catalog.count(*)
  INTO v_moderation_24h
  FROM public.moderation_logs ml
  WHERE ml.created_at >= (pg_catalog.now() - interval '24 hours');

  RETURN pg_catalog.jsonb_build_object(
    'requested_by', v_admin_id,
    'total_users', COALESCE(v_total_users, 0),
    'active_users', COALESCE(v_active_users, 0),
    'suspended_users', COALESCE(v_suspended_users, 0),
    'active_admins', COALESCE(v_admin_count, 0),
    'pending_reports', COALESCE(v_pending_reports, 0),
    'under_review_reports', COALESCE(v_under_review_reports, 0),
    'moderation_actions_24h', COALESCE(v_moderation_24h, 0)
  );
END;
$$;

ALTER FUNCTION public.admin_get_dashboard_stats() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_get_dashboard_stats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_stats() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_role text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  username text,
  full_name text,
  avatar_bucket text,
  avatar_path text,
  account_status text,
  is_verified boolean,
  is_private boolean,
  role text,
  posts_count integer,
  reels_count integer,
  followers_count integer,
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
  v_search text := NULLIF(pg_catalog.btrim(COALESCE(p_search, '')), '');
BEGIN
  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Both cursor timestamp and cursor ID must be provided together' USING ERRCODE = '22023';
  END IF;

  IF p_status IS NOT NULL AND p_status NOT IN ('active', 'suspended', 'deactivated') THEN
    RAISE EXCEPTION 'Invalid account status filter' USING ERRCODE = '22023';
  END IF;

  IF p_role IS NOT NULL AND p_role NOT IN ('user', 'admin') THEN
    RAISE EXCEPTION 'Invalid role filter' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.full_name,
    p.avatar_bucket,
    p.avatar_path,
    p.account_status,
    p.is_verified,
    p.is_private,
    COALESCE(ur.role, 'user') AS role,
    p.posts_count,
    p.reels_count,
    p.followers_count,
    p.created_at
  FROM public.profiles p
  LEFT JOIN public.user_roles ur ON ur.user_id = p.id
  WHERE (
    v_search IS NULL
    OR p.username ILIKE ('%' || v_search || '%')
    OR p.full_name ILIKE ('%' || v_search || '%')
  )
    AND (p_status IS NULL OR p.account_status = p_status)
    AND (p_role IS NULL OR COALESCE(ur.role, 'user') = p_role)
    AND (
      p_cursor_created_at IS NULL
      OR p.created_at < p_cursor_created_at
      OR (p_cursor_created_at IS NOT NULL AND p.created_at = p_cursor_created_at AND p.id < p_cursor_id)
    )
  ORDER BY p.created_at DESC, p.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.admin_list_users(text, text, text, integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_users(text, text, text, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, text, text, integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_user_details(p_user_id uuid)
RETURNS TABLE (
  id uuid,
  username text,
  full_name text,
  bio text,
  avatar_bucket text,
  avatar_path text,
  account_status text,
  is_verified boolean,
  is_private boolean,
  role text,
  posts_count integer,
  reels_count integer,
  followers_count integer,
  following_count integer,
  open_reports_against bigint,
  total_reports_against bigint,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User ID is required' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.full_name,
    p.bio,
    p.avatar_bucket,
    p.avatar_path,
    p.account_status,
    p.is_verified,
    p.is_private,
    COALESCE(ur.role, 'user') AS role,
    p.posts_count,
    p.reels_count,
    p.followers_count,
    p.following_count,
    (
      SELECT pg_catalog.count(*)
      FROM public.reports r
      WHERE r.target_owner_id = p.id
        AND r.status IN ('pending', 'under_review')
    ) AS open_reports_against,
    (
      SELECT pg_catalog.count(*)
      FROM public.reports r
      WHERE r.target_owner_id = p.id
    ) AS total_reports_against,
    p.created_at
  FROM public.profiles p
  LEFT JOIN public.user_roles ur ON ur.user_id = p.id
  WHERE p.id = p_user_id;
END;
$$;

ALTER FUNCTION public.admin_get_user_details(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_get_user_details(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_user_details(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_account_status(
  p_target_user_id uuid,
  p_new_status text,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid;
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_old_status text;
  v_target_role text;
  v_other_active_admins integer;
BEGIN
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_new_status IS NULL OR p_new_status NOT IN ('active', 'suspended') THEN
    RAISE EXCEPTION 'Invalid target account status' USING ERRCODE = '22023';
  END IF;

  IF v_reason = '' OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation reason is required (1-1000 chars)' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent role/admin-status changes BEFORE revalidating active-admin authority
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('infinity_admin_role_lock'));

  -- Revalidate caller active-admin status after acquiring the lock
  v_admin_id := private._internal_assert_active_admin();

  IF p_target_user_id = v_admin_id AND p_new_status = 'suspended' THEN
    RAISE EXCEPTION 'Admins cannot suspend themselves' USING ERRCODE = '42501';
  END IF;

  SELECT p.account_status, COALESCE(ur.role, 'user')
  INTO v_old_status, v_target_role
  FROM public.profiles p
  LEFT JOIN public.user_roles ur ON ur.user_id = p.id
  WHERE p.id = p_target_user_id
  FOR UPDATE OF p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_old_status = p_new_status THEN
    RETURN v_old_status;
  END IF;

  IF p_new_status = 'suspended' AND v_target_role = 'admin' THEN
    SELECT pg_catalog.count(*)::integer
    INTO v_other_active_admins
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.role = 'admin'
      AND p.account_status = 'active'
      AND ur.user_id <> p_target_user_id;

    IF COALESCE(v_other_active_admins, 0) < 1 THEN
      RAISE EXCEPTION 'Cannot suspend the last active admin' USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.profiles
  SET account_status = p_new_status
  WHERE id = p_target_user_id;

  INSERT INTO public.moderation_logs (
    admin_id,
    action,
    target_type,
    target_id,
    reason,
    metadata
  )
  VALUES (
    v_admin_id,
    CASE WHEN p_new_status = 'suspended' THEN 'suspend_user' ELSE 'reactivate_user' END,
    'user',
    p_target_user_id::text,
    v_reason,
    pg_catalog.jsonb_build_object(
      'previous_status', v_old_status,
      'new_status', p_new_status
    )
  );

  RETURN p_new_status;
END;
$$;

ALTER FUNCTION public.admin_set_account_status(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_set_account_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_user_role(
  p_target_user_id uuid,
  p_new_role text,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid;
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_account_status text;
  v_old_role text;
  v_other_active_admins integer;
BEGIN
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_new_role IS NULL OR p_new_role NOT IN ('user', 'admin') THEN
    RAISE EXCEPTION 'Invalid target role' USING ERRCODE = '22023';
  END IF;

  IF v_reason = '' OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Role change reason is required (1-1000 chars)' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent role/admin-status changes BEFORE revalidating active-admin authority
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('infinity_admin_role_lock'));

  -- Revalidate caller active-admin status after acquiring the lock
  v_admin_id := private._internal_assert_active_admin();

  IF p_target_user_id = v_admin_id AND p_new_role <> 'admin' THEN
    RAISE EXCEPTION 'Admins cannot demote themselves' USING ERRCODE = '42501';
  END IF;

  SELECT p.account_status, COALESCE(ur.role, 'user')
  INTO v_account_status, v_old_role
  FROM public.profiles p
  LEFT JOIN public.user_roles ur ON ur.user_id = p.id
  WHERE p.id = p_target_user_id
  FOR UPDATE OF p;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_new_role = 'admin' AND v_account_status <> 'active' THEN
    RAISE EXCEPTION 'Cannot grant admin role to an inactive or suspended account' USING ERRCODE = '22023';
  END IF;

  IF v_old_role = p_new_role THEN
    RETURN v_old_role;
  END IF;

  IF v_old_role = 'admin' AND p_new_role = 'user' THEN
    SELECT pg_catalog.count(*)::integer
    INTO v_other_active_admins
    FROM public.user_roles ur
    JOIN public.profiles p ON p.id = ur.user_id
    WHERE ur.role = 'admin'
      AND p.account_status = 'active'
      AND ur.user_id <> p_target_user_id;

    IF COALESCE(v_other_active_admins, 0) < 1 THEN
      RAISE EXCEPTION 'Cannot demote the last active admin' USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.user_roles (user_id, role, assigned_by)
  VALUES (p_target_user_id, p_new_role, v_admin_id)
  ON CONFLICT (user_id)
  DO UPDATE SET
    role = EXCLUDED.role,
    assigned_by = EXCLUDED.assigned_by;

  INSERT INTO public.moderation_logs (
    admin_id,
    action,
    target_type,
    target_id,
    reason,
    metadata
  )
  VALUES (
    v_admin_id,
    CASE WHEN p_new_role = 'admin' THEN 'grant_admin' ELSE 'revoke_admin' END,
    'user',
    p_target_user_id::text,
    v_reason,
    pg_catalog.jsonb_build_object(
      'previous_role', v_old_role,
      'new_role', p_new_role
    )
  );

  RETURN p_new_role;
END;
$$;

ALTER FUNCTION public.admin_set_user_role(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_set_user_role(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_user_role(uuid, text, text) TO authenticated;

-- 6. Reports Queue, Content Moderation, Audit Logs & Platform Settings RPCs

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
    rep.username AS reporter_username,
    r.target_type,
    r.target_id,
    r.target_owner_id,
    own.username AS target_owner_username,
    r.reason,
    r.details,
    r.status,
    r.moderator_id,
    r.moderator_notes,
    r.resolution_action,
    r.resolved_at,
    r.created_at
  FROM public.reports r
  JOIN public.profiles rep ON rep.id = r.reporter_id
  JOIN public.profiles own ON own.id = r.target_owner_id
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

CREATE OR REPLACE FUNCTION public.admin_resolve_report(
  p_report_id uuid,
  p_status text,
  p_resolution_action text DEFAULT 'none',
  p_moderator_notes text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
  v_notes text := NULLIF(pg_catalog.btrim(COALESCE(p_moderator_notes, '')), '');
  v_report public.reports%ROWTYPE;
  v_effective_action text;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'Report ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_status IS NULL OR p_status NOT IN ('under_review', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid report status transition' USING ERRCODE = '22023';
  END IF;

  -- admin_resolve_report only performs report-level transitions ('none' or 'dismissed');
  -- content removal / user suspension must be performed via admin_moderate_content / admin_set_account_status
  IF p_resolution_action IS NULL OR p_resolution_action NOT IN ('none', 'dismissed') THEN
    RAISE EXCEPTION 'Invalid resolution action for report transition' USING ERRCODE = '22023';
  END IF;

  IF v_notes IS NOT NULL AND pg_catalog.char_length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Moderator notes exceed 1000 characters' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_report
  FROM public.reports r
  WHERE r.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_report.status IN ('resolved', 'dismissed') THEN
    RAISE EXCEPTION 'Resolved or dismissed reports cannot be modified' USING ERRCODE = '22023';
  END IF;

  IF v_report.status = 'under_review' AND p_status = 'under_review' THEN
    RAISE EXCEPTION 'Report is already under review' USING ERRCODE = '22023';
  END IF;

  IF p_status = 'dismissed' THEN
    v_effective_action := 'dismissed';
  ELSE
    IF p_resolution_action <> 'none' THEN
      RAISE EXCEPTION 'dismissed action is only valid when dismissing a report' USING ERRCODE = '22023';
    END IF;
    v_effective_action := 'none';
  END IF;

  UPDATE public.reports
  SET
    status = p_status,
    moderator_id = v_admin_id,
    moderator_notes = COALESCE(v_notes, moderator_notes),
    resolution_action = v_effective_action,
    resolved_at = CASE
      WHEN p_status IN ('resolved', 'dismissed') THEN pg_catalog.now()
      ELSE NULL
    END
  WHERE id = p_report_id;

  INSERT INTO public.moderation_logs (
    admin_id,
    action,
    target_type,
    target_id,
    reason,
    metadata
  )
  VALUES (
    v_admin_id,
    CASE p_status
      WHEN 'under_review' THEN 'review_report'
      WHEN 'resolved' THEN 'resolve_report'
      ELSE 'dismiss_report'
    END,
    'report',
    p_report_id::text,
    COALESCE(v_notes, ''),
    pg_catalog.jsonb_build_object(
      'previous_status', v_report.status,
      'new_status', p_status,
      'resolution_action', v_effective_action,
      'report_target_type', v_report.target_type,
      'report_target_id', v_report.target_id
    )
  );

  RETURN true;
END;
$$;

ALTER FUNCTION public.admin_resolve_report(uuid, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_resolve_report(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_report(uuid, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_moderate_content(
  p_target_type text,
  p_target_id uuid,
  p_action text,
  p_reason text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_old_status text;
  v_new_status text;
  v_expires_at timestamptz;
  v_cleanup_claimed_at timestamptz;
BEGIN
  IF p_target_type IS NULL OR p_target_type NOT IN ('post', 'reel', 'story', 'comment') THEN
    RAISE EXCEPTION 'Invalid content target type' USING ERRCODE = '22023';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Content ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('remove', 'restore') THEN
    RAISE EXCEPTION 'Invalid moderation action' USING ERRCODE = '22023';
  END IF;

  IF v_reason = '' OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation reason is required (1-1000 chars)' USING ERRCODE = '22023';
  END IF;

  IF p_target_type = 'post' THEN
    SELECT status INTO v_old_status FROM public.posts WHERE id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002'; END IF;
    IF p_action = 'remove' THEN
      IF v_old_status <> 'active' THEN RAISE EXCEPTION 'Post is not active' USING ERRCODE = '22023'; END IF;
      v_new_status := 'removed_by_admin';
    ELSE
      IF v_old_status <> 'removed_by_admin' THEN RAISE EXCEPTION 'Only admin-removed posts can be restored' USING ERRCODE = '22023'; END IF;
      v_new_status := 'active';
    END IF;
    UPDATE public.posts SET status = v_new_status WHERE id = p_target_id;

  ELSIF p_target_type = 'reel' THEN
    SELECT status INTO v_old_status FROM public.reels WHERE id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Reel not found' USING ERRCODE = 'P0002'; END IF;
    IF p_action = 'remove' THEN
      IF v_old_status <> 'active' THEN RAISE EXCEPTION 'Reel is not active' USING ERRCODE = '22023'; END IF;
      v_new_status := 'removed_by_admin';
    ELSE
      IF v_old_status <> 'removed_by_admin' THEN RAISE EXCEPTION 'Only admin-removed reels can be restored' USING ERRCODE = '22023'; END IF;
      v_new_status := 'active';
    END IF;
    UPDATE public.reels SET status = v_new_status WHERE id = p_target_id;

  ELSIF p_target_type = 'comment' THEN
    SELECT status INTO v_old_status FROM public.comments WHERE id = p_target_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Comment not found' USING ERRCODE = 'P0002'; END IF;
    IF p_action = 'remove' THEN
      IF v_old_status <> 'active' THEN RAISE EXCEPTION 'Comment is not active' USING ERRCODE = '22023'; END IF;
      v_new_status := 'removed_by_admin';
    ELSE
      IF v_old_status <> 'removed_by_admin' THEN RAISE EXCEPTION 'Only admin-removed comments can be restored' USING ERRCODE = '22023'; END IF;
      v_new_status := 'active';
    END IF;
    UPDATE public.comments SET status = v_new_status WHERE id = p_target_id;

  ELSIF p_target_type = 'story' THEN
    SELECT status, expires_at, cleanup_claimed_at
    INTO v_old_status, v_expires_at, v_cleanup_claimed_at
    FROM public.stories
    WHERE id = p_target_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Story not found' USING ERRCODE = 'P0002'; END IF;
    IF p_action = 'remove' THEN
      IF v_old_status <> 'active' THEN RAISE EXCEPTION 'Story is not active' USING ERRCODE = '22023'; END IF;
      v_new_status := 'deleted_by_admin';
    ELSE
      IF v_old_status <> 'deleted_by_admin' THEN RAISE EXCEPTION 'Only admin-deleted stories can be restored' USING ERRCODE = '22023'; END IF;
      IF v_expires_at <= pg_catalog.now() THEN RAISE EXCEPTION 'Expired stories cannot be restored' USING ERRCODE = '22023'; END IF;
      IF v_cleanup_claimed_at IS NOT NULL THEN RAISE EXCEPTION 'Story media cleanup is in progress or completed; cannot restore' USING ERRCODE = '22023'; END IF;
      v_new_status := 'active';
    END IF;
    UPDATE public.stories SET status = v_new_status WHERE id = p_target_id;
  END IF;

  INSERT INTO public.moderation_logs (
    admin_id,
    action,
    target_type,
    target_id,
    reason,
    metadata
  )
  VALUES (
    v_admin_id,
    CASE WHEN p_action = 'remove' THEN 'remove_content' ELSE 'restore_content' END,
    p_target_type,
    p_target_id::text,
    v_reason,
    pg_catalog.jsonb_build_object(
      'previous_status', v_old_status,
      'new_status', v_new_status
    )
  );

  RETURN v_new_status;
END;
$$;

ALTER FUNCTION public.admin_moderate_content(text, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_moderate_content(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_moderate_content(text, uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_moderation_logs(
  p_action text DEFAULT NULL,
  p_target_type text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  admin_id uuid,
  admin_username text,
  action text,
  target_type text,
  target_id text,
  reason text,
  metadata jsonb,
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

  IF p_action IS NOT NULL AND p_action NOT IN (
    'suspend_user', 'reactivate_user', 'grant_admin', 'revoke_admin',
    'remove_content', 'restore_content', 'review_report', 'resolve_report', 'dismiss_report',
    'update_platform_setting'
  ) THEN
    RAISE EXCEPTION 'Invalid moderation action filter' USING ERRCODE = '22023';
  END IF;

  IF p_target_type IS NOT NULL AND p_target_type NOT IN (
    'user', 'post', 'reel', 'story', 'comment', 'report', 'platform_setting'
  ) THEN
    RAISE EXCEPTION 'Invalid moderation target type filter' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    ml.id,
    ml.admin_id,
    adm.username AS admin_username,
    ml.action,
    ml.target_type,
    ml.target_id,
    ml.reason,
    ml.metadata,
    ml.created_at
  FROM public.moderation_logs ml
  JOIN public.profiles adm ON adm.id = ml.admin_id
  WHERE (p_action IS NULL OR ml.action = p_action)
    AND (p_target_type IS NULL OR ml.target_type = p_target_type)
    AND (
      p_cursor_created_at IS NULL
      OR ml.created_at < p_cursor_created_at
      OR (p_cursor_created_at IS NOT NULL AND ml.created_at = p_cursor_created_at AND ml.id < p_cursor_id)
    )
  ORDER BY ml.created_at DESC, ml.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.admin_list_moderation_logs(text, text, integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_list_moderation_logs(text, text, integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_moderation_logs(text, text, integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_platform_setting(
  p_key text,
  p_value jsonb,
  p_reason text DEFAULT ''
)
RETURNS public.platform_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id uuid := private._internal_assert_active_admin();
  v_key text := pg_catalog.btrim(COALESCE(p_key, ''));
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_old_row public.platform_settings%ROWTYPE;
  v_updated public.platform_settings%ROWTYPE;
  v_bigint_val bigint;
  v_min_val bigint;
  v_max_val bigint;
BEGIN
  IF v_key = '' THEN
    RAISE EXCEPTION 'Setting key is required' USING ERRCODE = '22023';
  END IF;

  IF v_key IN (
    'signups_enabled',
    'max_reel_seconds',
    'max_reel_mb',
    'daily_reel_limit',
    'daily_upload_mb_limit',
    'daily_temp_upload_mb_limit',
    'rate_limit_messages_per_min',
    'rate_limit_reel_views_per_min'
  ) THEN
    RAISE EXCEPTION 'Setting % is not currently dynamically enforced and cannot be modified via admin console', v_key USING ERRCODE = '22023';
  END IF;

  IF v_key NOT IN (
    'max_post_images',
    'rate_limit_comments_per_min',
    'rate_limit_reports_per_day',
    'rate_limit_shares_per_min'
  ) THEN
    RAISE EXCEPTION 'Unsupported platform setting key: %', v_key USING ERRCODE = '22023';
  END IF;

  IF p_value IS NULL THEN
    RAISE EXCEPTION 'Setting value is required' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Reason exceeds 1000 characters' USING ERRCODE = '22023';
  END IF;

  SELECT *
  INTO v_old_row
  FROM public.platform_settings ps
  WHERE ps.key = v_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Platform setting not found: %', v_key USING ERRCODE = 'P0002';
  END IF;

  IF pg_catalog.jsonb_typeof(p_value) <> 'number'
     OR NOT ((p_value #>> '{}') ~ '^[0-9]+$') THEN
    RAISE EXCEPTION 'Numeric setting must be a non-fractional integer' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(p_value #>> '{}') > 10 THEN
    RAISE EXCEPTION 'Numeric setting exceeds allowed integer length' USING ERRCODE = '22023';
  END IF;

  v_bigint_val := (p_value #>> '{}')::bigint;

  CASE v_key
    WHEN 'max_post_images' THEN v_min_val := 1; v_max_val := 5;
    WHEN 'rate_limit_comments_per_min' THEN v_min_val := 1; v_max_val := 1000;
    WHEN 'rate_limit_reports_per_day' THEN v_min_val := 1; v_max_val := 1000;
    WHEN 'rate_limit_shares_per_min' THEN v_min_val := 1; v_max_val := 1000;
  END CASE;

  IF v_bigint_val < v_min_val OR v_bigint_val > v_max_val THEN
    RAISE EXCEPTION 'Setting % value out of range (% to %)', v_key, v_min_val, v_max_val USING ERRCODE = '22023';
  END IF;

  UPDATE public.platform_settings
  SET
    value = p_value,
    updated_by = v_admin_id
  WHERE key = v_key
  RETURNING * INTO v_updated;

  INSERT INTO public.moderation_logs (
    admin_id,
    action,
    target_type,
    target_id,
    reason,
    metadata
  )
  VALUES (
    v_admin_id,
    'update_platform_setting',
    'platform_setting',
    v_key,
    v_reason,
    pg_catalog.jsonb_build_object(
      'previous_value', v_old_row.value,
      'new_value', p_value
    )
  );

  RETURN v_updated;
END;
$$;

ALTER FUNCTION public.admin_update_platform_setting(text, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_update_platform_setting(text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_setting(text, jsonb, text) TO authenticated;

-- 7. Forward-Only Story Cleanup Lifecycle & Concurrency Lease Alignment
-- Exclude unexpired deleted_by_admin stories from hourly media cleanup so they remain restorable;
-- use cleanup_claimed_at lease with FOR UPDATE SKIP LOCKED so concurrent Edge Function workers cannot double-claim.

ALTER TABLE public.stories
  ADD COLUMN IF NOT EXISTS cleanup_claimed_at timestamptz NULL;

CREATE OR REPLACE FUNCTION public._internal_claim_expired_stories(
  p_limit integer DEFAULT 25
)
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
  v_now timestamptz := pg_catalog.now();
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT s.id
    FROM public.stories s
    WHERE (
      (s.status = 'active' AND s.is_archived = false AND s.expires_at <= v_now)
      OR s.status = 'deleted_by_user'
      OR (s.status = 'deleted_by_admin' AND s.expires_at <= v_now)
    )
      AND (s.cleanup_claimed_at IS NULL OR s.cleanup_claimed_at < (v_now - interval '10 minutes'))
    ORDER BY s.expires_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.stories s
    SET cleanup_claimed_at = v_now
    FROM candidate c
    WHERE s.id = c.id
    RETURNING s.id, s.storage_bucket, s.object_path, s.thumbnail_bucket, s.thumbnail_path
  )
  SELECT claimed.id, claimed.storage_bucket, claimed.object_path, claimed.thumbnail_bucket, claimed.thumbnail_path
  FROM claimed;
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
  SET
    status = 'expired_cleaned',
    cleanup_claimed_at = NULL
  WHERE id = p_story_id
    AND cleanup_claimed_at IS NOT NULL
    AND (
      (status = 'active' AND is_archived = false AND expires_at <= pg_catalog.now())
      OR status = 'deleted_by_user'
      OR (status = 'deleted_by_admin' AND expires_at <= pg_catalog.now())
    );
  RETURN FOUND;
END;
$$;

ALTER FUNCTION public._internal_mark_story_cleaned(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public._internal_mark_story_cleaned(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._internal_mark_story_cleaned(uuid) TO service_role;
