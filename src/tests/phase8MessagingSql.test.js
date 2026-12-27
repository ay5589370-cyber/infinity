import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH =
  'supabase/migrations/20261225160000_phase8_stage8a_messaging_foundation.sql';
const MUTUAL_FOLLOW_MIGRATION_PATH =
  'supabase/migrations/20261225170000_phase8_mutual_follow_messaging.sql';
const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
const mutualSql = fs.readFileSync(MUTUAL_FOLLOW_MIGRATION_PATH, 'utf8');

describe('Phase 8 Stage 8A — Messaging Database & Security Foundation', () => {
  it('defines conversations, conversation_participants, and messages tables with canonical & non-empty constraints', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.conversations\b/);
    expect(sql).toMatch(/CHECK \(participant_low < participant_high\)/);
    expect(sql).toMatch(/UNIQUE \(participant_low, participant_high\)/);

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.conversation_participants\b/);
    expect(sql).toMatch(/PRIMARY KEY \(conversation_id, user_id\)/);
    expect(sql).toMatch(/CHECK \(unread_count >= 0\)/);

    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.messages\b/);
    expect(sql).toMatch(/char_length\(body\) <= 2000/);
    expect(sql).toMatch(/btrim\(body\) <> '' OR attachment_path IS NOT NULL/);
  });

  it('creates idempotency and keyset pagination indexes', () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency[\s\S]*ON public\.messages \(conversation_id, sender_id, client_msg_id\)[\s\S]*WHERE client_msg_id IS NOT NULL/
    );
    expect(sql).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_messages_conversation_keyset[\s\S]*ON public\.messages \(conversation_id, created_at DESC, id DESC\)/
    );
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_conversations_low_last_msg/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_conversations_high_last_msg/);
  });

  it('defines all four SECURITY DEFINER RPCs owned by postgres with empty search_path and restricted grants', () => {
    const rpcs = [
      'get_or_create_conversation(uuid)',
      'get_conversations_inbox(integer, timestamptz, uuid)',
      'send_message(uuid, text, uuid, text, text, text)',
      'mark_conversation_read(uuid, uuid)',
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
    expect(secDefMatches).toHaveLength(5);
    expect(sql).toMatch(/private\.is_active_user/);
    expect(sql).toMatch(/private\.is_blocked_between/);
  });

  it('enforces strict block-aware SELECT RLS and revokes direct client mutations on all messaging tables', () => {
    for (const tbl of ['conversations', 'conversation_participants', 'messages']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY;`));
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON TABLE public\\.${tbl} FROM PUBLIC, anon, authenticated;`)
      );
      expect(sql).toMatch(new RegExp(`GRANT SELECT ON TABLE public\\.${tbl} TO authenticated;`));
    }

    expect(sql).toMatch(
      /CREATE POLICY conversations_select_policy[\s\S]*?private\.is_blocked_between\(\s*\(select auth\.uid\(\)\),\s*CASE WHEN participant_low = \(select auth\.uid\(\)\) THEN participant_high ELSE participant_low END\s*\)/
    );
    expect(sql).toMatch(/CREATE POLICY conversation_participants_select_policy/);
    expect(sql).toMatch(
      /CREATE POLICY messages_select_policy[\s\S]*?private\.is_blocked_between\(\s*\(select auth\.uid\(\)\),\s*CASE WHEN c\.participant_low = \(select auth\.uid\(\)\) THEN c\.participant_high ELSE c\.participant_low END\s*\)/
    );
  });

  it('configures private message-attachments bucket, safe UUID CASE parsing, block-aware SELECT, and scoped DELETE RLS', () => {
    expect(sql).toMatch(/'message-attachments',\s*'message-attachments',\s*false,\s*10485760/);
    expect(sql).toMatch(/ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]/);
    expect(sql).toMatch(/CREATE POLICY message_attachments_insert_policy/);
    expect(sql).toMatch(/CREATE POLICY message_attachments_select_policy/);
    expect(sql).toMatch(/CREATE POLICY message_attachments_delete_policy/);

    const safeCaseMatches =
      sql.match(
        /c\.id = CASE\s+WHEN pg_catalog\.split_part\(name, '\/', 1\) ~ '\^\[0-9a-f\]\{8\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{4\}-\[0-9a-f\]\{12\}\$'\s+THEN \(pg_catalog\.split_part\(name, '\/', 1\)\)::uuid\s+ELSE NULL\s+END/g
      ) ?? [];
    expect(safeCaseMatches).toHaveLength(3);

    expect(sql).toMatch(
      /CREATE POLICY message_attachments_select_policy[\s\S]*?private\.is_blocked_between\(/
    );
    expect(sql).toMatch(
      /CREATE POLICY message_attachments_delete_policy[\s\S]*?owner_id = \(select auth\.uid\(\)\)::text/
    );
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION private\.is_message_attachment_referenced\(\s*p_object_path text\s*\)[\s\S]*?SECURITY DEFINER\s+SET search_path = ''[\s\S]*?WHEN p_object_path IS NULL[\s\S]*?m\.attachment_bucket = 'message-attachments'\s+AND m\.attachment_path = p_object_path/
    );
    expect(sql).toMatch(
      /ALTER FUNCTION private\.is_message_attachment_referenced\(text\) OWNER TO postgres;\s*REVOKE ALL ON FUNCTION private\.is_message_attachment_referenced\(text\) FROM PUBLIC, anon;\s*GRANT EXECUTE ON FUNCTION private\.is_message_attachment_referenced\(text\) TO authenticated;/
    );
    expect(sql).toMatch(
      /CREATE POLICY message_attachments_delete_policy[\s\S]*?AND NOT private\.is_message_attachment_referenced\(storage\.objects\.name\)/
    );
  });

  it('implements composite inbox cursor pagination, attachment MIME verification, and monotonic locked read receipts', () => {
    expect(sql).toMatch(
      /p_cursor_updated_at IS NULL\s+OR COALESCE\(c\.last_message_at, c\.created_at\) < p_cursor_updated_at\s+OR \(\s+p_cursor_id IS NOT NULL\s+AND COALESCE\(c\.last_message_at, c\.created_at\) = p_cursor_updated_at\s+AND c\.id < p_cursor_id\s+\)/
    );
    expect(sql).toMatch(
      /ORDER BY COALESCE\(c\.last_message_at, c\.created_at\) DESC, c\.id DESC/
    );

    expect(sql).toMatch(/o\.metadata->>'mimetype'/);
    expect(sql).toMatch(/v_obj_mime IS DISTINCT FROM p_attachment_mime_type/);
    expect(sql).toMatch(/Attachment extension does not match MIME type/);

    const forUpdateMatches =
      sql.match(/FROM public\.conversations c\s+WHERE c\.id = p_conversation_id\s+FOR UPDATE;/g) ??
      [];
    expect(forUpdateMatches).toHaveLength(2);
    expect(sql).toMatch(
      /\(v_target_created_at, p_last_read_message_id\) <= \(v_existing_read_created_at, v_existing_read_id\)/
    );
    expect(sql).toMatch(/GREATEST\(public\.conversation_participants\.last_read_at, EXCLUDED\.last_read_at\)/);
  });

  it('adds messages and conversation_participants to supabase_realtime safely without Production refs', () => {
    expect(sql).toMatch(/ALTER PUBLICATION supabase_realtime ADD TABLE public\.messages;/);
    expect(sql).toMatch(
      /ALTER PUBLICATION supabase_realtime ADD TABLE public\.conversation_participants;/
    );
    expect(sql).not.toContain('izywmfqcqzxrbuklorgb');
  });

  it('enforces mutual follow in Migration 24 for helper, RPCs (including retries), and Storage INSERT while preserving history', () => {
    expect(mutualSql).toMatch(
      /CREATE OR REPLACE FUNCTION private\.are_mutual_followers\(\s*p_user_a uuid,\s*p_user_b uuid\s*\)[\s\S]*?SECURITY DEFINER\s+SET search_path = ''[\s\S]*?WHEN \(select auth\.uid\(\)\) IS NULL THEN false\s+WHEN \(select auth\.uid\(\)\) IS DISTINCT FROM p_user_a\s+AND \(select auth\.uid\(\)\) IS DISTINCT FROM p_user_b THEN false[\s\S]*?FROM public\.follows f1[\s\S]*?f1\.follower_id = p_user_a[\s\S]*?f1\.following_id = p_user_b[\s\S]*?FROM public\.follows f2[\s\S]*?f2\.follower_id = p_user_b[\s\S]*?f2\.following_id = p_user_a/
    );
    expect(mutualSql).toMatch(
      /ALTER FUNCTION private\.are_mutual_followers\(uuid, uuid\) OWNER TO postgres;\s*REVOKE ALL ON FUNCTION private\.are_mutual_followers\(uuid, uuid\) FROM PUBLIC, anon;\s*GRANT EXECUTE ON FUNCTION private\.are_mutual_followers\(uuid, uuid\) TO authenticated;/
    );

    expect(mutualSql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.get_or_create_conversation[\s\S]*?private\.is_blocked_between\(v_uid, p_other_user_id\)[\s\S]*?IF NOT private\.are_mutual_followers\(v_uid, p_other_user_id\) THEN\s+RAISE EXCEPTION 'Messaging requires mutual follow'/
    );

    // Must check mutual follow BEFORE p_client_msg_id idempotency return
    const sendFnMatch = mutualSql.match(
      /CREATE OR REPLACE FUNCTION public\.send_message[\s\S]*?END;\s*\$\$;/
    );
    expect(sendFnMatch).toBeTruthy();
    const sendFnSql = sendFnMatch[0];
    const mutualIdx = sendFnSql.indexOf('IF NOT private.are_mutual_followers(v_uid, v_other_id)');
    const idemIdx = sendFnSql.indexOf('IF p_client_msg_id IS NOT NULL THEN');
    expect(mutualIdx).toBeGreaterThan(-1);
    expect(idemIdx).toBeGreaterThan(mutualIdx);

    expect(mutualSql).toMatch(
      /DROP POLICY IF EXISTS message_attachments_insert_policy ON storage\.objects;[\s\S]*?CREATE POLICY message_attachments_insert_policy[\s\S]*?private\.is_blocked_between\([\s\S]*?private\.are_mutual_followers\(/
    );
    expect(mutualSql).not.toMatch(/DROP POLICY IF EXISTS message_attachments_select_policy/);
    expect(mutualSql).not.toMatch(/DROP POLICY IF EXISTS message_attachments_delete_policy/);
    expect(mutualSql).not.toContain('izywmfqcqzxrbuklorgb');
  });
});
