-- Phase 3 Migration 7: Social Graph Tables (follows, follow_requests, blocks)
-- Target: infinity-staging ONLY

CREATE TABLE IF NOT EXISTS public.follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  follower_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  following_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT follows_unique_pair UNIQUE (follower_id, following_id),
  CONSTRAINT follows_no_self CHECK (follower_id <> following_id)
);

CREATE INDEX IF NOT EXISTS idx_follows_following_cursor
  ON public.follows (following_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_follows_follower_cursor
  ON public.follows (follower_id, created_at DESC, id DESC);

ALTER TABLE public.follows ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.follow_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT follow_requests_unique_pair UNIQUE (requester_id, target_id),
  CONSTRAINT follow_requests_no_self CHECK (requester_id <> target_id)
);

CREATE INDEX IF NOT EXISTS idx_follow_requests_target_cursor
  ON public.follow_requests (target_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_follow_requests_requester_cursor
  ON public.follow_requests (requester_id, created_at DESC, id DESC);

ALTER TABLE public.follow_requests ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT blocks_unique_pair UNIQUE (blocker_id, blocked_id),
  CONSTRAINT blocks_no_self CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_blocks_blocker_cursor
  ON public.blocks (blocker_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_blocks_blocked_blocker
  ON public.blocks (blocked_id, blocker_id);

ALTER TABLE public.blocks ENABLE ROW LEVEL SECURITY;
