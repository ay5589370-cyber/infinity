-- Phase 11 Stage 11B: Private Table RLS Hardening & Covering FK Indexes
-- Target: Staging (ddqmuztidkjnbfafmifh) first; never alter previous migrations.

-- 1. Enable RLS on internal private.* tables (deny-all for anon/authenticated;
--    accessed exclusively via postgres-owned SECURITY DEFINER helpers and service_role).

ALTER TABLE private.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.storage_object_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.notification_push_outbox ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.storage_object_states FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.notification_push_outbox FROM PUBLIC, anon, authenticated;

-- 2. Add covering btree indexes for all 10 unindexed foreign keys flagged by Staging performance advisors.

CREATE INDEX IF NOT EXISTS idx_notification_push_outbox_recipient
  ON private.notification_push_outbox (recipient_id);

CREATE INDEX IF NOT EXISTS idx_conversation_participants_last_read_msg
  ON public.conversation_participants (last_read_message_id);

CREATE INDEX IF NOT EXISTS idx_conversations_last_message
  ON public.conversations (last_message_id);

CREATE INDEX IF NOT EXISTS idx_conversations_last_sender
  ON public.conversations (last_sender_id);

CREATE INDEX IF NOT EXISTS idx_media_privacy_cleanup_items_user
  ON public.media_privacy_cleanup_items (user_id);

CREATE INDEX IF NOT EXISTS idx_reels_audio_track
  ON public.reels (audio_track_id);

CREATE INDEX IF NOT EXISTS idx_reports_moderator
  ON public.reports (moderator_id);

CREATE INDEX IF NOT EXISTS idx_reports_target_owner
  ON public.reports (target_owner_id);

CREATE INDEX IF NOT EXISTS idx_story_reactions_user
  ON public.story_reactions (user_id);

CREATE INDEX IF NOT EXISTS idx_story_views_viewer
  ON public.story_views (viewer_id);
