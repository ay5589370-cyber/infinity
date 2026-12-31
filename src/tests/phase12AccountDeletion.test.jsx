import fs from 'node:fs';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  handleDeleteAccount,
  drainJobStorageBatch,
} from '../../supabase/functions/delete-account/worker.ts';
import {
  handleCleanupDeletedAccounts,
  runCleanupDeletedAccounts,
} from '../../supabase/functions/cleanup-deleted-accounts/worker.ts';

const {
  mockAuthState,
  mockSupabaseFrom,
  mockMessagingService,
  mockSocialService,
  mockAdminService,
} = vi.hoisted(() => ({
  mockAuthState: {
    user: { id: 'user-1' },
    profile: { id: 'user-1', username: 'alice', account_status: 'active' },
    isAdmin: false,
  },
  mockSupabaseFrom: vi.fn(),
  mockMessagingService: {
    getConversationsInbox: vi.fn(),
    getConversationDetails: vi.fn(),
    getMessagesPage: vi.fn(),
    markConversationRead: vi.fn(),
    sendMessage: vi.fn(),
    getAttachmentSignedUrl: vi.fn(),
  },
  mockSocialService: {
    getRelationshipStatus: vi.fn(),
  },
  mockAdminService: {
    listReports: vi.fn(),
    resolveReport: vi.fn(),
    moderateContent: vi.fn(),
  },
}));

vi.mock('../core/auth/useAuth.js', () => ({
  useAuth: () => mockAuthState,
}));

vi.mock('../config/supabase.js', () => ({
  supabase: {
    from: (...args) => mockSupabaseFrom(...args),
    channel: () => ({
      on: () => ({ on: () => ({ subscribe: () => ({}) }) }),
      subscribe: () => ({}),
    }),
    removeChannel: vi.fn(),
  },
}));

vi.mock('../services/profileService.js', () => ({
  profileService: {
    getAvatarUrl: () => null,
  },
}));

vi.mock('../services/messagingService.js', async () => {
  const actual = await vi.importActual('../services/messagingService.js');
  return {
    ...actual,
    realMessagingService: actual.messagingService,
    messagingService: mockMessagingService,
  };
});

vi.mock('../services/socialService.js', () => ({
  socialService: mockSocialService,
}));

vi.mock('../services/adminService.js', async () => {
  const actual = await vi.importActual('../services/adminService.js');
  return {
    ...actual,
    adminService: mockAdminService,
  };
});

import { realMessagingService } from '../services/messagingService.js';
import { MessagesInboxPage } from '../features/messaging/MessagesInboxPage.jsx';
import { ConversationPage } from '../features/messaging/ConversationPage.jsx';
import { AdminReportsPage } from '../features/admin/AdminReportsPage.jsx';

function renderWithQuery(ui, initialEntries = ['/']) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Phase 12 — Permanent Account Deletion SQL, Workers & UI Null-Handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Migration 29 enforces moderation_logs FK drop, nullable FKs, LEFT JOINs, and Stage 2L-C3 Storage predicate', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261231090000_phase12_account_deletion_foundation.sql'
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('DROP CONSTRAINT IF EXISTS moderation_logs_admin_id_fkey');
    expect(sql).toContain('ON DELETE SET NULL');
    expect(sql).toContain('conversations_pair_unique_idx');
    expect(sql).toContain("COALESCE(other_p.username, 'Deleted user')");
    expect(sql).toContain("RAISE EXCEPTION 'Conversation is read-only'");
    expect(sql).toContain('LEFT JOIN public.profiles rep ON rep.id = r.reporter_id');
    expect(sql).toContain('LEFT JOIN public.profiles own ON own.id = r.target_owner_id');
    expect(sql).toContain("bucket_id <> 'audio-assets'");
    expect(sql).toContain('o.owner IS NULL');
    expect(sql).toContain('o.owner_id IS NULL');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public._internal_prepare_account_deletion(uuid) TO service_role');
    expect(sql).toContain('private._internal_assert_active_admin()');
    expect(sql).not.toContain('public._internal_assert_active_admin()');
    expect(sql).not.toContain('izywmfqcqzxrbuklorgb');
    expect(sql).not.toContain('ddqmuztidkjnbfafmifh');

    const configToml = fs.readFileSync(path.resolve(process.cwd(), 'supabase/config.toml'), 'utf8');
    expect(configToml).toMatch(/\[functions\.delete-account\][\s\S]*verify_jwt\s*=\s*true/);
    expect(configToml).toMatch(/\[functions\.cleanup-deleted-accounts\][\s\S]*verify_jwt\s*=\s*true/);
  });

  it('delete-account worker rejects unauthenticated callers (401) and admins (403)', async () => {
    const unauthRes = await handleDeleteAccount(
      new Request('https://example.com', { method: 'POST', headers: { Origin: 'https://infinity-theta-smoky.vercel.app' } }),
      {
        userClient: { auth: { getUser: async () => ({ data: { user: null }, error: null }) } },
        supabaseAdmin: {
          rpc: vi.fn(),
          auth: { admin: { deleteUser: vi.fn() } },
          storage: { from: vi.fn() },
        },
      }
    );
    expect(unauthRes.status).toBe(401);

    const adminRes = await handleDeleteAccount(
      new Request('https://example.com', { method: 'POST' }),
      {
        userClient: { auth: { getUser: async () => ({ data: { user: { id: 'admin-1' } }, error: null }) } },
        supabaseAdmin: {
          rpc: vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'Admin accounts cannot self-delete' } }),
          auth: { admin: { deleteUser: vi.fn() } },
          storage: { from: vi.fn() },
        },
      }
    );
    expect(adminRes.status).toBe(403);
  });

  it('delete-account worker prepares job, deletes auth user, drains storage safely, and protects audio-assets', async () => {
    const removeMock = vi.fn().mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { statusCode: 404, message: 'Not found' } });
    const rpcMock = vi.fn(async (fn) => {
      if (fn === '_internal_prepare_account_deletion') return { data: 'job-1', error: null };
      if (fn === '_internal_claim_deletion_storage_batch') {
        return {
          data: [
            { id: 'item-1', bucket_id: 'avatars', object_path: 'user-1/a.jpg' },
            { id: 'item-2', bucket_id: 'stories', object_path: 'user-1/s.mp4' },
            { id: 'item-3', bucket_id: 'audio-assets', object_path: 'catalog/african-moon.mp3' },
          ],
          error: null,
        };
      }
      return { data: null, error: null };
    });
    const deleteUserMock = vi.fn().mockResolvedValue({ error: null });

    const res = await handleDeleteAccount(
      new Request('https://example.com', { method: 'POST', headers: { Origin: 'https://infinity-theta-smoky.vercel.app' } }),
      {
        userClient: { auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) } },
        supabaseAdmin: {
          rpc: rpcMock,
          auth: { admin: { deleteUser: deleteUserMock } },
          storage: { from: () => ({ remove: removeMock }) },
        },
      }
    );

    expect(res.status).toBe(200);
    expect(deleteUserMock).toHaveBeenCalledWith('user-1');
    expect(removeMock).toHaveBeenCalledTimes(2);
    expect(rpcMock).toHaveBeenCalledWith('_internal_mark_deletion_storage_item', {
      p_item_id: 'item-3',
      p_status: 'dead_letter',
      p_error: 'Shared audio-assets bucket is protected',
    });
  });

  it('cleanup-deleted-accounts reconciles crash-recovered prepared jobs via getUserById and rejects non-service-role', async () => {
    const forbiddenRes = await handleCleanupDeletedAccounts(
      new Request('https://example.com', {
        method: 'POST',
        headers: { Authorization: 'Bearer invalid.token.value' },
      }),
      {
        supabaseAdmin: {
          rpc: vi.fn(),
          auth: { admin: { deleteUser: vi.fn(), getUserById: vi.fn() } },
          storage: { from: vi.fn() },
        },
      }
    );
    expect(forbiddenRes.status).toBe(403);

    const rpcMock = vi.fn(async (fn) => {
      if (fn === '_internal_claim_prepared_deletion_jobs') {
        return {
          data: [
            { job_id: 'job-deleted', user_id: 'uid-deleted', attempts: 0 },
            { job_id: 'job-alive', user_id: 'uid-alive', attempts: 0 },
          ],
          error: null,
        };
      }
      if (fn === '_internal_claim_deletion_storage_batch') {
        return { data: [], error: null };
      }
      return { data: null, error: null };
    });

    const getUserByIdMock = vi.fn(async (id) => {
      if (id === 'uid-deleted') {
        return { data: { user: null }, error: { status: 404, message: 'User not found' } };
      }
      return { data: { user: { id } }, error: null };
    });

    const result = await runCleanupDeletedAccounts({
      supabaseAdmin: {
        rpc: rpcMock,
        auth: { admin: { deleteUser: vi.fn(), getUserById: getUserByIdMock } },
        storage: { from: vi.fn() },
      },
    });

    expect(result.reconciled).toBe(1);
    expect(rpcMock).toHaveBeenCalledWith('_internal_set_account_deletion_status', {
      p_job_id: 'job-deleted',
      p_status: 'cleanup_pending',
      p_error: null,
    });
    expect(rpcMock).toHaveBeenCalledWith('_internal_set_account_deletion_status', {
      p_job_id: 'job-alive',
      p_status: 'failed',
      p_error: 'Auth user still active during reconciliation',
    });
  });

  it('drainJobStorageBatch marks transient storage failures for retry', async () => {
    const rpcMock = vi.fn(async (fn) => {
      if (fn === '_internal_claim_deletion_storage_batch') {
        return { data: [{ id: 'i1', bucket_id: 'posts', object_path: 'u/1.jpg' }], error: null };
      }
      return { data: null, error: null };
    });

    const out = await drainJobStorageBatch(
      {
        rpc: rpcMock,
        auth: { admin: { deleteUser: vi.fn() } },
        storage: { from: () => ({ remove: async () => ({ error: { message: 'Temporary 503' } }) }) },
      },
      'job-1',
      10
    );

    expect(out.failed).toBe(1);
    expect(rpcMock).toHaveBeenCalledWith('_internal_mark_deletion_storage_item', {
      p_item_id: 'i1',
      p_status: 'failed',
      p_error: 'Temporary 503',
    });
  });

  it('messagingService.getConversationDetails handles deleted participant gracefully', async () => {
    mockSupabaseFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: 'conv-1',
              participant_low: 'user-1',
              participant_high: null,
              last_message_at: '2026-12-31T00:00:00Z',
              updated_at: '2026-12-31T00:00:00Z',
            },
            error: null,
          }),
        }),
      }),
    });

    const details = await realMessagingService.getConversationDetails('conv-1', 'user-1');
    expect(details.isDeletedParticipant).toBe(true);
    expect(details.otherUser.username).toBe('Deleted user');
    expect(details.otherUser.id).toBeNull();
  });

  it('MessagesInboxPage, ConversationPage, and AdminReportsPage render Deleted user fallbacks cleanly', async () => {
    mockMessagingService.getConversationsInbox.mockResolvedValue({
      items: [
        {
          conversation_id: 'conv-1',
          other_user_id: null,
          other_username: 'Deleted user',
          other_full_name: 'Deleted user',
          other_avatar_bucket: null,
          other_avatar_path: null,
          last_message_preview: 'Old message',
          last_message_at: '2026-12-31T00:00:00Z',
          last_sender_id: null,
          unread_count: 0,
        },
      ],
      hasMore: false,
      nextCursor: null,
    });
    mockMessagingService.getAttachmentSignedUrl.mockResolvedValue(null);

    renderWithQuery(<MessagesInboxPage />);
    expect(await screen.findByText('Deleted user')).toBeInTheDocument();
    expect(screen.getByText('Account deleted')).toBeInTheDocument();

    mockMessagingService.getConversationDetails.mockResolvedValue({
      id: 'conv-1',
      isDeletedParticipant: true,
      otherUser: {
        id: null,
        username: 'Deleted user',
        full_name: 'Deleted user',
        avatar_bucket: null,
        avatar_path: null,
        account_status: 'deleted',
      },
    });
    mockMessagingService.getMessagesPage.mockResolvedValue({
      items: [
        {
          id: 'm1',
          conversation_id: 'conv-1',
          sender_id: null,
          body: 'Preserved history message',
          created_at: '2026-12-31T00:00:00Z',
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    renderWithQuery(
      <Routes>
        <Route path="/messages/:conversationId" element={<ConversationPage />} />
      </Routes>,
      ['/messages/conv-1']
    );

    expect(await screen.findByText('Preserved history message')).toBeInTheDocument();
    expect(screen.getByLabelText('Message text')).toBeDisabled();

    mockAdminService.listReports.mockResolvedValue({
      items: [
        {
          id: 'rep-1',
          reporter_id: null,
          reporter_username: 'Deleted user',
          target_type: 'post',
          target_id: 'post-1',
          target_owner_id: null,
          target_owner_username: 'Deleted user',
          reason: 'spam',
          details: 'Spam link',
          status: 'pending',
          created_at: '2026-12-31T00:00:00Z',
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    renderWithQuery(<AdminReportsPage />);
    await waitFor(() => {
      expect(screen.getByText('Spam link')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Deleted user').length).toBeGreaterThanOrEqual(3);
  });
});
