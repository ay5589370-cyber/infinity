-- Phase 4 Migration 10: Atomic Rate Limits (private.rate_limits) & Privacy Migration State
-- Target: infinity-staging ONLY (Local preparation — NOT yet applied)

-- 1. Non-exposed rate limit store & atomic sliding/fixed window helper (DEC-10)
CREATE TABLE IF NOT EXISTS private.rate_limits (
  user_id uuid NOT NULL,
  action_key text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 1 CHECK (request_count >= 1),
  PRIMARY KEY (user_id, action_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window_start
  ON private.rate_limits (window_start);

REVOKE ALL ON TABLE private.rate_limits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.check_rate_limit(
  p_uid uuid,
  p_action_key text,
  p_window_unit text,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_window_start timestamptz;
  v_reset_at timestamptz;
  v_count integer;
  v_retry_after integer;
BEGIN
  IF p_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required for rate limiting';
  END IF;

  IF p_action_key IS NULL OR pg_catalog.btrim(p_action_key) = '' THEN
    RAISE EXCEPTION 'Invalid rate-limit action key';
  END IF;

  IF p_window_unit NOT IN ('minute', 'day') THEN
    RAISE EXCEPTION 'Invalid rate-limit window unit: %', p_window_unit;
  END IF;

  IF p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'Invalid rate-limit cap: %', p_limit;
  END IF;

  v_window_start := pg_catalog.date_trunc(p_window_unit, v_now);
  v_reset_at := v_window_start + CASE
    WHEN p_window_unit = 'minute' THEN interval '1 minute'
    ELSE interval '1 day'
  END;

  INSERT INTO private.rate_limits (user_id, action_key, window_start, request_count)
  VALUES (p_uid, pg_catalog.btrim(p_action_key), v_window_start, 1)
  ON CONFLICT (user_id, action_key, window_start) DO UPDATE
    SET request_count = private.rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  v_retry_after := GREATEST(
    pg_catalog.ceil(EXTRACT(EPOCH FROM (v_reset_at - v_now)))::integer,
    1
  );

  RETURN pg_catalog.jsonb_build_object(
    'allowed', v_count <= p_limit,
    'count', v_count,
    'limit', p_limit,
    'retry_after_seconds', CASE WHEN v_count <= p_limit THEN 0 ELSE v_retry_after END
  );
END;
$$;

ALTER FUNCTION private.check_rate_limit(uuid, text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_rate_limit(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;

-- Bounded cleanup for expired fixed-window rate-limit rows (scheduled in Phase 7 via pg_cron / maintenance worker).
-- Enforces minimum 48-hour retention so active minute and active daily UTC windows are never deleted.
CREATE OR REPLACE FUNCTION private.cleanup_expired_rate_limits(
  p_retention interval DEFAULT interval '48 hours',
  p_batch_size integer DEFAULT 5000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_effective_retention interval := GREATEST(COALESCE(p_retention, interval '48 hours'), interval '48 hours');
  v_effective_batch integer := LEAST(GREATEST(COALESCE(p_batch_size, 5000), 1), 50000);
  v_cutoff timestamptz := pg_catalog.now() - v_effective_retention;
  v_deleted integer := 0;
BEGIN
  DELETE FROM private.rate_limits
  WHERE ctid IN (
    SELECT rl.ctid
    FROM private.rate_limits rl
    WHERE rl.window_start < v_cutoff
    ORDER BY rl.window_start ASC
    LIMIT v_effective_batch
  );

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

ALTER FUNCTION private.cleanup_expired_rate_limits(interval, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.cleanup_expired_rate_limits(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.cleanup_expired_rate_limits(interval, integer) TO service_role;

-- 2. Seed configurable share rate limit in platform_settings (documented for owner approval)
INSERT INTO public.platform_settings (key, value, description)
VALUES (
  'rate_limit_shares_per_min',
  '60'::jsonb,
  'Maximum post/reel share recordings per user per minute'
)
ON CONFLICT (key) DO NOTHING;

-- 3. Async account media privacy migration tracking (DEC-05)
CREATE TABLE IF NOT EXISTS public.media_privacy_migrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('to_private', 'to_public')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'cleanup_pending', 'completed', 'failed')),
  total_items integer NOT NULL DEFAULT 0 CHECK (total_items >= 0),
  migrated_items integer NOT NULL DEFAULT 0 CHECK (migrated_items >= 0),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uidx_media_privacy_migrations_active_user
  ON public.media_privacy_migrations (user_id)
  WHERE status IN ('pending', 'processing', 'cleanup_pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_media_privacy_migrations_user_created
  ON public.media_privacy_migrations (user_id, created_at DESC);

CREATE OR REPLACE TRIGGER trg_media_privacy_migrations_updated_at
  BEFORE UPDATE ON public.media_privacy_migrations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.media_privacy_migrations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.media_privacy_migrations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.media_privacy_migrations TO authenticated;
GRANT ALL ON TABLE public.media_privacy_migrations TO service_role;

CREATE POLICY media_privacy_migrations_select_policy
  ON public.media_privacy_migrations
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      user_id = (select auth.uid())
      OR private.is_admin((select auth.uid()))
    )
  );

-- 4. Durable source-object cleanup tracking for privacy transitions (ensures orphaned source files are reliably retried and removed)
CREATE TABLE IF NOT EXISTS public.media_privacy_cleanup_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  migration_id uuid NOT NULL REFERENCES public.media_privacy_migrations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  post_media_id uuid NOT NULL,
  source_bucket text NOT NULL CHECK (source_bucket IN ('public-posts', 'private-posts', 'public-thumbnails', 'private-thumbnails')),
  object_path text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'deleted', 'failed')),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uidx_media_privacy_cleanup_item UNIQUE (migration_id, source_bucket, object_path)
);

CREATE INDEX IF NOT EXISTS idx_media_privacy_cleanup_pending
  ON public.media_privacy_cleanup_items (migration_id, status)
  WHERE status IN ('pending', 'failed');

CREATE OR REPLACE TRIGGER trg_media_privacy_cleanup_items_updated_at
  BEFORE UPDATE ON public.media_privacy_cleanup_items
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.media_privacy_cleanup_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.media_privacy_cleanup_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.media_privacy_cleanup_items TO authenticated;
GRANT ALL ON TABLE public.media_privacy_cleanup_items TO service_role;

CREATE POLICY media_privacy_cleanup_items_select_policy
  ON public.media_privacy_cleanup_items
  FOR SELECT
  TO authenticated
  USING (
    private.is_active_user((select auth.uid()))
    AND (
      user_id = (select auth.uid())
      OR private.is_admin((select auth.uid()))
    )
  );
