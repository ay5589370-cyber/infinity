import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSupabase } = vi.hoisted(() => {
  const client = {
    auth: {
      getUser: vi.fn(),
    },
    from: vi.fn(),
    rpc: vi.fn(),
  };
  return { mockSupabase: client };
});

vi.mock('../config/supabase.js', () => ({
  supabase: mockSupabase,
}));

import {
  SOCIAL_PUBLIC_PROFILE_COLUMNS,
  socialService,
} from './socialService.js';

function createChain(result = { data: null, error: null }) {
  const chain = {
    select: vi.fn(() => chain),
    insert: vi.fn(() => chain),
    delete: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    or: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    single: vi.fn(async () => result),
    maybeSingle: vi.fn(async () => result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

describe('socialService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'viewer-1' } },
      error: null,
    });
  });

  it('excludes restricted columns and wildcards from profile projections', () => {
    expect(SOCIAL_PUBLIC_PROFILE_COLUMNS).not.toContain('*');
    expect(SOCIAL_PUBLIC_PROFILE_COLUMNS).not.toContain('auth_sync_status');
    expect(SOCIAL_PUBLIC_PROFILE_COLUMNS).not.toContain('privacy_sync_status');
    expect(SOCIAL_PUBLIC_PROFILE_COLUMNS).not.toContain('last_seen_at');
  });

  it('prevents self follow, self request, self follower removal, and self block', async () => {
    await expect(socialService.followUser('viewer-1')).rejects.toThrow(
      'You cannot follow yourself.'
    );
    await expect(socialService.requestFollow('viewer-1')).rejects.toThrow(
      'You cannot send a follow request to yourself.'
    );
    await expect(socialService.removeFollower('viewer-1')).rejects.toThrow(
      'You cannot remove yourself as a follower.'
    );
    await expect(socialService.blockUser('viewer-1')).rejects.toThrow(
      'You cannot block yourself.'
    );
  });

  it('follows public user and handles duplicate 23505 idempotently', async () => {
    const insertChain = createChain({
      data: { id: 'f1', follower_id: 'viewer-1', following_id: 'u2' },
      error: null,
    });
    mockSupabase.from.mockReturnValueOnce(insertChain);

    const created = await socialService.followUser('u2');
    expect(created.status).toBe('following');
    expect(created.alreadyExisted).toBe(false);

    const dupInsert = createChain({
      data: null,
      error: { code: '23505', message: 'duplicate key value' },
    });
    const existingLookup = createChain({
      data: { id: 'f1', follower_id: 'viewer-1', following_id: 'u2' },
      error: null,
    });
    mockSupabase.from
      .mockReturnValueOnce(dupInsert)
      .mockReturnValueOnce(existingLookup);

    const dup = await socialService.followUser('u2');
    expect(dup.status).toBe('following');
    expect(dup.alreadyExisted).toBe(true);
  });

  it('normalizes RLS policy violation (42501) on follow/request', async () => {
    mockSupabase.from.mockReturnValueOnce(
      createChain({
        data: null,
        error: { code: '42501', message: 'new row violates row-level security' },
      })
    );
    await expect(socialService.followUser('u2')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });

    mockSupabase.from.mockReturnValueOnce(
      createChain({
        data: null,
        error: { code: '42501', message: 'new row violates row-level security' },
      })
    );
    await expect(socialService.requestFollow('u2')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
  });

  it('unfollows user and cancels follow requests safely', async () => {
    mockSupabase.from.mockReturnValueOnce(
      createChain({ data: [{ id: 'f1' }], error: null })
    );
    await expect(socialService.unfollowUser('u2')).resolves.toEqual({
      status: 'not_following',
      removed: true,
    });

    mockSupabase.from.mockReturnValueOnce(
      createChain({ data: [{ id: 'r1' }], error: null })
    );
    await expect(socialService.cancelFollowRequest('u2')).resolves.toEqual({
      status: 'not_following',
      cancelled: true,
    });
  });

  it('responds to follow requests via RPC and flags stale requests', async () => {
    mockSupabase.rpc.mockResolvedValueOnce({ data: 'accepted', error: null });
    await expect(
      socialService.respondToFollowRequest('req-1', 'accept')
    ).resolves.toEqual({
      requestId: 'req-1',
      action: 'accept',
      result: 'accepted',
    });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('respond_follow_request', {
      p_request_id: 'req-1',
      p_action: 'accept',
    });

    await expect(
      socialService.respondToFollowRequest('req-1', 'invalid')
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });

    mockSupabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'Follow request not found' },
    });
    await expect(
      socialService.respondToFollowRequest('req-1', 'reject')
    ).rejects.toMatchObject({ code: 'STALE_REQUEST' });
  });

  it('paginates followers and following using composite keyset cursors', async () => {
    const followersChain = createChain({
      data: [
        {
          id: 'f-1',
          follower_id: 'u2',
          following_id: 'u1',
          created_at: '2026-12-19T00:00:02Z',
          profile: { id: 'u2', username: 'alice' },
        },
        {
          id: 'f-2',
          follower_id: 'u3',
          following_id: 'u1',
          created_at: '2026-12-19T00:00:01Z',
          profile: { id: 'u3', username: 'bob' },
        },
      ],
      error: null,
    });
    mockSupabase.from.mockReturnValueOnce(followersChain);

    const page = await socialService.getFollowers('u1', { limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0].profile.username).toBe('alice');
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual({
      createdAt: '2026-12-19T00:00:02Z',
      id: 'f-1',
    });

    expect(followersChain.select.mock.calls[0][0]).not.toContain('*');

    const followingChain = createChain({ data: [], error: null });
    mockSupabase.from.mockReturnValueOnce(followingChain);
    const emptyFollowing = await socialService.getFollowing('u1', {
      cursor: { createdAt: '2026-12-19T00:00:02Z', id: 'f-1' },
    });
    expect(followingChain.or).toHaveBeenCalled();
    expect(emptyFollowing.hasMore).toBe(false);
  });

  it('removes follower, blocks via RPC, unblocks, and paginates blocked users', async () => {
    mockSupabase.from.mockReturnValueOnce(
      createChain({ data: [{ id: 'f1' }], error: null })
    );
    await expect(socialService.removeFollower('u2')).resolves.toEqual({
      removed: true,
    });

    mockSupabase.rpc.mockResolvedValueOnce({ data: null, error: null });
    await expect(socialService.blockUser('u2')).resolves.toEqual({
      blocked: true,
      targetUserId: 'u2',
    });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('block_user', {
      p_target_id: 'u2',
    });

    mockSupabase.from.mockReturnValueOnce(
      createChain({ data: [{ id: 'b1' }], error: null })
    );
    await expect(socialService.unblockUser('u2')).resolves.toEqual({
      unblocked: true,
    });

    mockSupabase.rpc.mockResolvedValueOnce({
      data: [
        {
          block_id: 'b-1',
          blocked_at: '2026-12-19T00:00:02Z',
          id: 'u2',
          username: 'blocked_user',
          full_name: 'Blocked User',
          avatar_bucket: null,
          avatar_path: null,
          is_verified: false,
        },
        {
          block_id: 'b-2',
          blocked_at: '2026-12-19T00:00:01Z',
          id: 'u3',
          username: 'other_blocked',
          full_name: 'Other',
          avatar_bucket: null,
          avatar_path: null,
          is_verified: true,
        },
      ],
      error: null,
    });

    const blockedPage = await socialService.getBlockedUsers({ limit: 1 });
    expect(blockedPage.items).toHaveLength(1);
    expect(blockedPage.items[0].profile.username).toBe('blocked_user');
    expect(blockedPage.hasMore).toBe(true);
    expect(blockedPage.nextCursor).toEqual({
      createdAt: '2026-12-19T00:00:02Z',
      id: 'b-1',
    });

    await expect(
      socialService.getBlockedUsers({ cursor: { id: 'only-id' } })
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });

  it('skips blank queries on searchProfiles and paginates non-empty queries', async () => {
    const empty = await socialService.searchProfiles('   ');
    expect(empty).toEqual({ items: [], hasMore: false, nextOffset: 0 });
    expect(mockSupabase.rpc).not.toHaveBeenCalled();

    mockSupabase.rpc.mockResolvedValueOnce({
      data: [
        { id: 'u2', username: 'alice' },
        { id: 'u3', username: 'alicia' },
      ],
      error: null,
    });

    const results = await socialService.searchProfiles('ali', {
      limit: 1,
      offset: 0,
    });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('search_profiles', {
      p_query: 'ali',
      p_limit: 2,
      p_offset: 0,
    });
    expect(results).toEqual({
      items: [{ id: 'u2', username: 'alice' }],
      hasMore: true,
      nextOffset: 1,
    });
  });

  it('returns combined relationship status flags cleanly', async () => {
    mockSupabase.from
      .mockReturnValueOnce(createChain({ data: null, error: null }))
      .mockReturnValueOnce(createChain({ data: { id: 'f-in' }, error: null }))
      .mockReturnValueOnce(createChain({ data: { id: 'r-out' }, error: null }))
      .mockReturnValueOnce(createChain({ data: null, error: null }))
      .mockReturnValueOnce(createChain({ data: null, error: null }));

    const status = await socialService.getRelationshipStatus('u2');
    expect(status).toEqual({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: true,
      hasOutgoingRequest: true,
      outgoingRequestId: 'r-out',
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });
  });

  it('loads incoming and outgoing follow requests without wildcards', async () => {
    const reqChain = createChain({
      data: [
        {
          id: 'req-1',
          requester_id: 'u2',
          target_id: 'viewer-1',
          created_at: '2026-12-19T00:00:01Z',
          profile: { id: 'u2', username: 'requester' },
        },
      ],
      error: null,
    });
    mockSupabase.from.mockReturnValueOnce(reqChain);

    const res = await socialService.getFollowRequests({
      direction: 'incoming',
    });
    expect(res.items).toHaveLength(1);
    expect(res.items[0].profile.username).toBe('requester');
    expect(reqChain.select.mock.calls[0][0]).not.toContain('*');
  });
});
