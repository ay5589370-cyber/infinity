import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH =
  'supabase/migrations/20261227083827_phase9_stage9a_notification_foundation.sql';
const TRIGGERS_MIGRATION_PATH =
  'supabase/migrations/20261227084530_phase9_stage9c_notification_triggers.sql';
const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
const triggersSql = fs.readFileSync(TRIGGERS_MIGRATION_PATH, 'utf8');

describe('Phase 9 Stage 9A — Notification Database Foundation', () => {
  it('defines public.notifications with self-notification guard, dedupe unique index, keyset index, and partial unread index', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.notifications\b/);
    expect(sql).toMatch(/CONSTRAINT notifications_no_self CHECK \(recipient_id <> actor_id\)/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uidx_notifications_recipient_dedupe\s+ON public\.notifications \(recipient_id, dedupe_key\)/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_notifications_recipient_keyset\s+ON public\.notifications \(recipient_id, created_at DESC, id DESC\)/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_notifications_recipient_unread\s+ON public\.notifications \(recipient_id\)\s+WHERE is_read = false/
    );
  });

  it('defines public.notification_preferences with all categories defaulting to true', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.notification_preferences\b/);
    for (const col of [
      'likes_enabled',
      'comments_enabled',
      'follows_enabled',
      'mentions_enabled',
      'messages_enabled',
      'push_enabled',
      'push_messages_enabled',
    ]) {
      expect(sql).toMatch(new RegExp(`${col} boolean NOT NULL DEFAULT true`));
    }
    expect(sql).toMatch(/CREATE OR REPLACE TRIGGER trg_notification_preferences_updated_at/);
  });

  it('defines public.device_push_tokens with unique token constraint and zero client table exposure', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.device_push_tokens\b/);
    expect(sql).toMatch(/platform text NOT NULL CHECK \(platform IN \('android', 'web'\)\)/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uidx_device_push_tokens_token\s+ON public\.device_push_tokens \(token\)/
    );
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE public\.device_push_tokens FROM PUBLIC, anon, authenticated;/
    );
    expect(sql).not.toMatch(/GRANT SELECT ON TABLE public\.device_push_tokens TO authenticated/);
    expect(sql).not.toMatch(/ON public\.device_push_tokens\s+FOR SELECT/);
  });

  it('defines private.notification_push_outbox with worker states, partial indexes, and restricted access', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS private\.notification_push_outbox\b/);
    expect(sql).toMatch(/status IN \('pending', 'processing', 'delivered', 'failed'\)/);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uidx_push_outbox_notification\s+ON private\.notification_push_outbox \(notification_id\)/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_push_outbox_claim\s+ON private\.notification_push_outbox \(status, next_retry_at\)\s+WHERE status IN \('pending', 'failed'\)/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_push_outbox_lease\s+ON private\.notification_push_outbox \(lease_expires_at\)\s+WHERE status = 'processing'/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_push_outbox_delivered_retention\s+ON private\.notification_push_outbox \(delivered_at\)\s+WHERE status = 'delivered'/
    );
    expect(sql).toMatch(
      /REVOKE ALL ON TABLE private\.notification_push_outbox FROM PUBLIC, anon, authenticated;/
    );
  });

  it('enforces strict RLS on notifications and notification_preferences and revokes client mutations', () => {
    for (const tbl of ['notifications', 'notification_preferences']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY;`));
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON TABLE public\\.${tbl} FROM PUBLIC, anon, authenticated;`)
      );
      expect(sql).toMatch(new RegExp(`GRANT SELECT ON TABLE public\\.${tbl} TO authenticated;`));
    }

    expect(sql).toMatch(
      /CREATE POLICY notifications_select_policy[\s\S]*?recipient_id = \(select auth\.uid\(\)\)[\s\S]*?private\.is_active_user\(\(select auth\.uid\(\)\)\)[\s\S]*?NOT private\.is_blocked_between\(\(select auth\.uid\(\)\), actor_id\)/
    );
    expect(sql).toMatch(
      /CREATE POLICY notification_preferences_select_policy[\s\S]*?user_id = \(select auth\.uid\(\)\)[\s\S]*?private\.is_active_user\(\(select auth\.uid\(\)\)\)/
    );
  });

  it('defines internal visibility helper restricted to service_role and all 8 authenticated RPCs', () => {
    expect(sql).toMatch(
      /ALTER FUNCTION private\._internal_can_user_view_content\(uuid, uuid\) OWNER TO postgres;\s*REVOKE ALL ON FUNCTION private\._internal_can_user_view_content\(uuid, uuid\) FROM PUBLIC, anon, authenticated;\s*GRANT EXECUTE ON FUNCTION private\._internal_can_user_view_content\(uuid, uuid\) TO service_role;/
    );

    const rpcs = [
      'get_notifications(integer, timestamptz, uuid)',
      'get_unread_notification_count()',
      'mark_notification_read(uuid)',
      'mark_all_notifications_read()',
      'get_notification_preferences()',
      'update_notification_preferences(boolean, boolean, boolean, boolean, boolean, boolean, boolean)',
      'register_push_token(text, text, text)',
      'deactivate_push_token(text)',
    ];
    for (const sig of rpcs) {
      const escaped = sig.replace(/[()]/g, '\\$&');
      expect(sql).toMatch(new RegExp(`ALTER FUNCTION public\\.${escaped} OWNER TO postgres;`));
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${escaped} FROM PUBLIC, anon;`)
      );
      expect(sql).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${escaped} TO authenticated;`)
      );
    }

    const secDefMatches = sql.match(/SECURITY DEFINER\s+SET search_path = ''/g) ?? [];
    expect(secDefMatches).toHaveLength(9);
  });

  it('enforces user isolation, account-switch token reassignment, and stays Phase 9A-scoped without Production refs', () => {
    expect(sql).toMatch(
      /UPDATE public\.notifications[\s\S]*?WHERE id = p_notification_id\s+AND recipient_id = v_uid/
    );
    expect(sql).toMatch(
      /ON CONFLICT \(token\)\s+DO UPDATE SET\s+user_id = v_uid/
    );
    expect(sql).toMatch(
      /UPDATE public\.device_push_tokens\s+SET is_active = false\s+WHERE token = v_token\s+AND user_id = v_uid/
    );
    expect(sql).not.toContain('izywmfqcqzxrbuklorgb');
    expect(sql).not.toMatch(/supabase_realtime/);
    expect(sql).not.toMatch(/cron\.schedule/);
  });

  it('defines Migration 26 triggers for all 9 notification events with source-row UUID deduplication', () => {
    const triggers = [
      'trg_follows_notify',
      'trg_follow_requests_notify',
      'trg_post_likes_notify',
      'trg_reel_likes_notify',
      'trg_comments_notify',
      'trg_posts_notify_mentions',
      'trg_reels_notify_mentions',
      'trg_messages_notify',
    ];
    for (const trg of triggers) {
      expect(triggersSql).toMatch(new RegExp(`CREATE OR REPLACE TRIGGER ${trg}\\b`));
    }

    expect(triggersSql).toMatch(/'follow:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'follow_req:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'like_post:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'like_reel:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'comment:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'reply:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'mention_post:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'mention_reel:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'mention_comment:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/'message:' \|\| NEW\.id::text/);
    expect(triggersSql).toMatch(/ON CONFLICT \(recipient_id, dedupe_key\) DO NOTHING/);
  });

  it('enforces self-notification, active-user, block, privacy, mention dedupe, preferences, and outbox rules in Migration 26', () => {
    expect(triggersSql).toMatch(/p_recipient_id = p_actor_id THEN\s+RETURN NULL/);
    expect(triggersSql).toMatch(
      /NOT private\.is_active_user\(p_actor_id\) OR NOT private\.is_active_user\(p_recipient_id\)/
    );
    expect(triggersSql).toMatch(/FROM public\.blocks b/);
    expect(triggersSql).toMatch(/private\._internal_can_user_view_content\(p\.id, p_owner_id\)/);
    expect(triggersSql).toMatch(/v_excluded := pg_catalog\.array_append\(v_excluded/);
    expect(triggersSql).toMatch(/NOT \(p\.id = ANY\(COALESCE\(p_excluded_user_ids/);
    expect(triggersSql).toMatch(/FROM public\.notification_preferences np/);
    expect(triggersSql).toMatch(
      /FROM public\.device_push_tokens t[\s\S]*?t\.is_active = true[\s\S]*?INSERT INTO private\.notification_push_outbox/
    );
  });

  it('preserves Phase 8 mutual-follow policy without message text leakage and adds notifications to supabase_realtime', () => {
    const msgFn = triggersSql.match(
      /CREATE OR REPLACE FUNCTION private\.trg_notify_message\(\)[\s\S]*?END;\s*\$\$;/
    )?.[0];
    expect(msgFn).toBeTruthy();
    expect(msgFn).toMatch(
      /FROM public\.follows f1[\s\S]*?FROM public\.follows f2[\s\S]*?'message'/
    );
    expect(msgFn).not.toMatch(/PERFORM[\s\S]*NEW\.body/);
    expect(triggersSql).toMatch(
      /ALTER PUBLICATION supabase_realtime ADD TABLE public\.notifications;/
    );
    expect(triggersSql).not.toContain('izywmfqcqzxrbuklorgb');
    expect(triggersSql).not.toMatch(/cron\.schedule/);
    expect(triggersSql).not.toMatch(/fcm|firebase/i);
  });
});
