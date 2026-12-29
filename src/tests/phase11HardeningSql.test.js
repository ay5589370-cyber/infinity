import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261229171430_phase11_stage11b_rls_and_fk_indexes.sql',
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Phase 11 Stage 11B — Private RLS & FK Index Hardening SQL', () => {
  it('enables RLS and revokes client privileges on all three private.* tables', () => {
    for (const tbl of [
      'private.rate_limits',
      'private.storage_object_states',
      'private.notification_push_outbox',
    ]) {
      expect(sql).toContain(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`REVOKE ALL ON TABLE ${tbl} FROM PUBLIC, anon, authenticated;`);
    }
  });

  it('creates covering indexes for all 10 unindexed foreign keys', () => {
    const expectedIndexes = [
      'ON private.notification_push_outbox (recipient_id)',
      'ON public.conversation_participants (last_read_message_id)',
      'ON public.conversations (last_message_id)',
      'ON public.conversations (last_sender_id)',
      'ON public.media_privacy_cleanup_items (user_id)',
      'ON public.reels (audio_track_id)',
      'ON public.reports (moderator_id)',
      'ON public.reports (target_owner_id)',
      'ON public.story_reactions (user_id)',
      'ON public.story_views (viewer_id)',
    ];
    for (const clause of expectedIndexes) {
      expect(sql).toContain(clause);
    }
  });

  it('does not contain any Production project reference or hardcoded secrets', () => {
    expect(sql).not.toContain('izywmfqcqzxrbuklorgb');
    expect(sql).not.toMatch(/sb_secret|service_role_key/i);
  });
});
