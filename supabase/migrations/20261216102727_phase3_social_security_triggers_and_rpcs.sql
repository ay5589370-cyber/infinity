-- Phase 3 Migration 8: Security Helpers, RLS, Atomic Triggers & RPCs
-- Target: infinity-staging ONLY

-- 1. Mutual block & private visibility helpers in non-exposed private schema
CREATE OR REPLACE FUNCTION private.is_blocked_between(p_user_a uuid, p_user_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_user_a IS NULL OR p_user_b IS NULL THEN false
    WHEN (select auth.uid()) IS NULL THEN false
    WHEN (select auth.uid()) IS DISTINCT FROM p_user_a
      AND (select auth.uid()) IS DISTINCT FROM p_user_b THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE (b.blocker_id = p_user_a AND b.blocked_id = p_user_b)
         OR (b.blocker_id = p_user_b AND b.blocked_id = p_user_a)
    )
  END;
$$;

ALTER FUNCTION private.is_blocked_between(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_blocked_between(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_blocked_between(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION private.can_view_user_content(p_viewer_id uuid, p_owner_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_viewer_id IS NULL OR p_owner_id IS NULL THEN false
    WHEN (select auth.uid()) IS NULL THEN false
    WHEN p_viewer_id IS DISTINCT FROM (select auth.uid()) THEN false
    WHEN NOT private.is_active_user(p_viewer_id) THEN false
    WHEN p_viewer_id = p_owner_id THEN true
    WHEN private.is_admin(p_viewer_id) THEN true
    WHEN private.is_blocked_between(p_viewer_id, p_owner_id) THEN false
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

ALTER FUNCTION private.can_view_user_content(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.can_view_user_content(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.can_view_user_content(uuid, uuid) TO authenticated;

-- 2. Upgrade profiles_select_policy: mutual blocks & active-admin enforcement (preserves own-row reads for /suspended)
ALTER POLICY profiles_select_policy
  ON public.profiles
  USING (
    id = (select auth.uid())
    OR (
      private.is_active_user((select auth.uid()))
      AND (
        (
          account_status = 'active'
          AND NOT private.is_blocked_between((select auth.uid()), id)
        )
        OR private.is_admin((select auth.uid()))
      )
    )
  );

-- 3. Explicit least-privilege table grants (no UPDATE on follows, follow_requests, blocks)
REVOKE ALL ON TABLE public.follows FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.follows TO authenticated;
GRANT ALL ON TABLE public.follows TO service_role;

REVOKE ALL ON TABLE public.follow_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.follow_requests TO authenticated;
GRANT ALL ON TABLE public.follow_requests TO service_role;

REVOKE ALL ON TABLE public.blocks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.blocks TO authenticated;
GRANT ALL ON TABLE public.blocks TO service_role;

-- 4. RLS Policies for follows, follow_requests, blocks
CREATE POLICY follows_select_policy
  ON public.follows
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between(follower_id, (select auth.uid()))
    AND NOT private.is_blocked_between(following_id, (select auth.uid()))
    AND (
      follower_id = (select auth.uid())
      OR following_id = (select auth.uid())
      OR private.is_admin((select auth.uid()))
      OR (
        private.can_view_user_content((select auth.uid()), following_id)
        AND private.can_view_user_content((select auth.uid()), follower_id)
      )
    )
  );

CREATE POLICY follows_insert_policy
  ON public.follows
  FOR INSERT
  TO authenticated
  WITH CHECK (
    follower_id = (select auth.uid())
    AND follower_id <> following_id
    AND private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between(follower_id, following_id)
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = following_id
        AND p.account_status = 'active'
        AND p.is_private = false
    )
  );

CREATE POLICY follows_delete_policy
  ON public.follows
  FOR DELETE
  TO authenticated
  USING (
    (follower_id = (select auth.uid()) OR following_id = (select auth.uid()))
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY follow_requests_select_policy
  ON public.follow_requests
  FOR SELECT
  TO authenticated
  USING (
    (requester_id = (select auth.uid()) OR target_id = (select auth.uid()))
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY follow_requests_insert_policy
  ON public.follow_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    requester_id = (select auth.uid())
    AND requester_id <> target_id
    AND private.is_active_user((select auth.uid()))
    AND NOT private.is_blocked_between(requester_id, target_id)
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = target_id
        AND p.account_status = 'active'
        AND p.is_private = true
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.follows f
      WHERE f.follower_id = requester_id
        AND f.following_id = target_id
    )
  );

CREATE POLICY follow_requests_delete_policy
  ON public.follow_requests
  FOR DELETE
  TO authenticated
  USING (
    (requester_id = (select auth.uid()) OR target_id = (select auth.uid()))
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY blocks_select_policy
  ON public.blocks
  FOR SELECT
  TO authenticated
  USING (
    blocker_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

CREATE POLICY blocks_insert_policy
  ON public.blocks
  FOR INSERT
  TO authenticated
  WITH CHECK (
    blocker_id = (select auth.uid())
    AND blocker_id <> blocked_id
    AND private.is_active_user((select auth.uid()))
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = blocked_id
    )
  );

CREATE POLICY blocks_delete_policy
  ON public.blocks
  FOR DELETE
  TO authenticated
  USING (
    blocker_id = (select auth.uid())
    AND private.is_active_user((select auth.uid()))
  );

-- 5. Atomic Counter Maintenance & Relationship Side-Effect Triggers
CREATE OR REPLACE FUNCTION private.sync_follow_counters()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.follower_id < NEW.following_id THEN
      UPDATE public.profiles SET following_count = following_count + 1 WHERE id = NEW.follower_id;
      UPDATE public.profiles SET followers_count = followers_count + 1 WHERE id = NEW.following_id;
    ELSE
      UPDATE public.profiles SET followers_count = followers_count + 1 WHERE id = NEW.following_id;
      UPDATE public.profiles SET following_count = following_count + 1 WHERE id = NEW.follower_id;
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.follower_id < OLD.following_id THEN
      UPDATE public.profiles SET following_count = GREATEST(0, following_count - 1) WHERE id = OLD.follower_id;
      UPDATE public.profiles SET followers_count = GREATEST(0, followers_count - 1) WHERE id = OLD.following_id;
    ELSE
      UPDATE public.profiles SET followers_count = GREATEST(0, followers_count - 1) WHERE id = OLD.following_id;
      UPDATE public.profiles SET following_count = GREATEST(0, following_count - 1) WHERE id = OLD.follower_id;
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.sync_follow_counters() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.sync_follow_counters() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_follows_sync_counters
  AFTER INSERT OR DELETE ON public.follows
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_follow_counters();

CREATE OR REPLACE FUNCTION private.on_follow_cleanup_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.follow_requests
  WHERE requester_id = NEW.follower_id
    AND target_id = NEW.following_id;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.on_follow_cleanup_request() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.on_follow_cleanup_request() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_follows_cleanup_request
  AFTER INSERT ON public.follows
  FOR EACH ROW
  EXECUTE FUNCTION private.on_follow_cleanup_request();

CREATE OR REPLACE FUNCTION private.cleanup_relationships_on_block()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.follows
  WHERE (follower_id = NEW.blocker_id AND following_id = NEW.blocked_id)
     OR (follower_id = NEW.blocked_id AND following_id = NEW.blocker_id);

  DELETE FROM public.follow_requests
  WHERE (requester_id = NEW.blocker_id AND target_id = NEW.blocked_id)
     OR (requester_id = NEW.blocked_id AND target_id = NEW.blocker_id);

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.cleanup_relationships_on_block() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.cleanup_relationships_on_block() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_blocks_cleanup_relationships
  AFTER INSERT ON public.blocks
  FOR EACH ROW
  EXECUTE FUNCTION private.cleanup_relationships_on_block();

-- 6. RPCs: Accept/Reject Request (SECURITY DEFINER), Block User (INVOKER), Blocked Users List (DEFINER), Safe Trigram Search (INVOKER)
CREATE OR REPLACE FUNCTION public.respond_follow_request(p_request_id uuid, p_action text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_requester_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_action IS NULL OR p_action NOT IN ('accept', 'reject') THEN
    RAISE EXCEPTION 'Invalid action: must be accept or reject';
  END IF;

  DELETE FROM public.follow_requests
  WHERE id = p_request_id
    AND target_id = v_uid
  RETURNING requester_id INTO v_requester_id;

  IF v_requester_id IS NULL THEN
    RAISE EXCEPTION 'Follow request not found or unauthorized';
  END IF;

  IF p_action = 'reject' THEN
    RETURN 'rejected';
  END IF;

  IF NOT private.is_active_user(v_requester_id) THEN
    RAISE EXCEPTION 'Requester account is not active';
  END IF;

  IF private.is_blocked_between(v_requester_id, v_uid) THEN
    RAISE EXCEPTION 'Cannot accept follow request across a block relationship';
  END IF;

  INSERT INTO public.follows (follower_id, following_id)
  VALUES (v_requester_id, v_uid)
  ON CONFLICT (follower_id, following_id) DO NOTHING;

  RETURN 'accepted';
END;
$$;

ALTER FUNCTION public.respond_follow_request(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.respond_follow_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_follow_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.block_user(p_target_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF p_target_id IS NULL OR p_target_id = v_uid THEN
    RAISE EXCEPTION 'Cannot block self or invalid user';
  END IF;

  INSERT INTO public.blocks (blocker_id, blocked_id)
  VALUES (v_uid, p_target_id)
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.block_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.block_user(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_blocked_users(
  p_limit integer DEFAULT 20,
  p_cursor_created_at timestamptz DEFAULT NULL,
  p_cursor_id uuid DEFAULT NULL
)
RETURNS TABLE (
  block_id uuid,
  blocked_at timestamptz,
  id uuid,
  username text,
  full_name text,
  avatar_bucket text,
  avatar_path text,
  is_verified boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := (select auth.uid());
  v_limit integer := pg_catalog.least(pg_catalog.greatest(coalesce(p_limit, 20), 1), 30);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF (p_cursor_created_at IS NULL) <> (p_cursor_id IS NULL) THEN
    RAISE EXCEPTION 'Malformed cursor: both cursor timestamp and cursor id must be provided together';
  END IF;

  RETURN QUERY
  SELECT
    b.id AS block_id,
    b.created_at AS blocked_at,
    p.id,
    p.username,
    p.full_name,
    p.avatar_bucket,
    p.avatar_path,
    p.is_verified
  FROM public.blocks b
  JOIN public.profiles p ON p.id = b.blocked_id
  WHERE b.blocker_id = v_uid
    AND (
      p_cursor_created_at IS NULL
      OR (b.created_at, b.id) < (p_cursor_created_at, p_cursor_id)
    )
  ORDER BY b.created_at DESC, b.id DESC
  LIMIT v_limit;
END;
$$;

ALTER FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_blocked_users(integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_profiles(
  p_query text,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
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
  v_clean text := pg_catalog.btrim(coalesce(p_query, ''));
  v_escaped text;
  v_limit integer := pg_catalog.least(pg_catalog.greatest(coalesce(p_limit, 20), 1), 30);
  v_offset integer := pg_catalog.greatest(coalesce(p_offset, 0), 0);
BEGIN
  IF v_uid IS NULL OR NOT private.is_active_user(v_uid) THEN
    RAISE EXCEPTION 'Active authentication required';
  END IF;

  IF pg_catalog.char_length(v_clean) < 1 THEN
    RETURN;
  END IF;

  v_escaped := pg_catalog.replace(v_clean, '!', '!!');
  v_escaped := pg_catalog.replace(v_escaped, '%', '!%');
  v_escaped := pg_catalog.replace(v_escaped, '_', '!_');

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
    AND (
      pg_catalog.lower(p.username) LIKE ('%' || pg_catalog.lower(v_escaped) || '%') ESCAPE '!'
      OR pg_catalog.lower(p.full_name) LIKE ('%' || pg_catalog.lower(v_escaped) || '%') ESCAPE '!'
    )
  ORDER BY
    CASE WHEN pg_catalog.lower(p.username) = pg_catalog.lower(v_clean) THEN 0 ELSE 1 END,
    CASE WHEN pg_catalog.lower(p.username) LIKE (pg_catalog.lower(v_escaped) || '%') ESCAPE '!' THEN 0 ELSE 1 END,
    p.followers_count DESC,
    p.username ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.search_profiles(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_profiles(text, integer, integer) TO authenticated;
