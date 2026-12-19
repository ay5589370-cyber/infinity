import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { ThemeProvider } from '../../core/theme/ThemeContext.jsx';
import { AuthContext } from '../../core/auth/useAuth.js';
import { profileService } from '../../services/profileService.js';
import { socialService } from '../../services/socialService.js';
import { ProfilePage } from '../profile/ProfilePage.jsx';
import { FollowersPage, FollowingPage } from './pages/FollowListPage.jsx';
import { FollowRequestsPage } from './pages/FollowRequestsPage.jsx';
import { BlockedUsersPage } from './pages/BlockedUsersPage.jsx';
import { ExplorePage } from './pages/ExplorePage.jsx';

vi.mock('../../services/profileService.js', () => ({
  PUBLIC_PROFILE_COLUMNS: 'id, username',
  profileService: {
    getAvatarUrl: vi.fn(() => null),
    getProfileByUsername: vi.fn(),
  },
}));

vi.mock('../../services/socialService.js', () => ({
  socialService: {
    getRelationshipStatus: vi.fn(),
    followUser: vi.fn(),
    unfollowUser: vi.fn(),
    requestFollow: vi.fn(),
    cancelFollowRequest: vi.fn(),
    respondToFollowRequest: vi.fn(),
    getFollowers: vi.fn(),
    getFollowing: vi.fn(),
    removeFollower: vi.fn(),
    blockUser: vi.fn(),
    unblockUser: vi.fn(),
    getBlockedUsers: vi.fn(),
    searchProfiles: vi.fn(),
    getFollowRequests: vi.fn(),
  },
}));

function buildAuth(overrides = {}) {
  return {
    session: { user: { id: 'viewer-1' } },
    user: { id: 'viewer-1' },
    profile: {
      id: 'viewer-1',
      username: 'viewer',
      full_name: 'Viewer One',
      bio: '',
      avatar_path: null,
      website: null,
      is_private: false,
      account_status: 'active',
      followers_count: 2,
      following_count: 1,
      posts_count: 0,
      reels_count: 0,
      is_verified: false,
    },
    role: 'user',
    isLoading: false,
    authError: null,
    isAuthenticated: true,
    hasProfile: true,
    isAdmin: false,
    isSuspended: false,
    isDeactivated: false,
    isActiveAccount: true,
    refreshProfile: vi.fn(async () => null),
    signOut: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderWithAuth(ui, { route = '/', path = '/', authOverrides = {} } = {}) {
  const authValue = buildAuth(authOverrides);
  return {
    authValue,
    ...render(
      <ThemeProvider>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route path={path} element={ui} />
              <Route path="/u/:username" element={ui} />
              <Route path="/u/:username/followers" element={<FollowersPage />} />
              <Route path="/u/:username/following" element={<FollowingPage />} />
              <Route path="/follow-requests" element={<FollowRequestsPage />} />
              <Route path="/settings/blocked-users" element={<BlockedUsersPage />} />
              <Route path="/explore" element={<ExplorePage />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    ),
  };
}

describe('Phase 3 Social Graph UI Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('supports follow back, incoming follow request response, and block confirmation on ProfilePage', async () => {
    const user = userEvent.setup();
    profileService.getProfileByUsername.mockResolvedValue({
      id: 'target-1',
      username: 'alice',
      full_name: 'Alice',
      bio: 'Hello world',
      avatar_path: null,
      website: null,
      is_private: false,
      followers_count: 4,
      following_count: 2,
      posts_count: 0,
      reels_count: 0,
      is_verified: true,
    });

    socialService.getRelationshipStatus
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: true,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: true,
        incomingRequestId: 'req-in-1',
        isBlockedByMe: false,
      })
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: true,
        isFollowedBy: true,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: true,
        incomingRequestId: 'req-in-1',
        isBlockedByMe: false,
      })
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: true,
        isFollowedBy: true,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: true,
      });

    socialService.followUser.mockResolvedValueOnce({ status: 'following' });
    socialService.blockUser.mockResolvedValueOnce({ blocked: true });

    const { authValue } = renderWithAuth(<ProfilePage />, {
      route: '/u/alice',
      path: '/u/:username',
    });

    expect(await screen.findByText('Follows you')).toBeInTheDocument();
    expect(screen.getByText('@alice wants to follow you')).toBeInTheDocument();

    const followBackBtn = screen.getByRole('button', { name: 'Follow back' });
    await user.click(followBackBtn);

    await waitFor(() => {
      expect(socialService.followUser).toHaveBeenCalledWith('target-1');
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });
    expect(await screen.findByRole('button', { name: 'Following' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Block' }));
    expect(
      screen.getByRole('dialog', { name: 'Block @alice?' })
    ).toBeInTheDocument();

    profileService.getProfileByUsername.mockResolvedValueOnce(null);
    const dialogButtons = screen.getAllByRole('button', { name: 'Block' });
    await user.click(dialogButtons[dialogButtons.length - 1]);

    await waitFor(() => {
      expect(socialService.blockUser).toHaveBeenCalledWith('target-1');
    });
    expect(
      await screen.findByRole('heading', { name: 'You blocked @alice' })
    ).toBeInTheDocument();
  });

  it('handles private account follow request and cancellation cleanly', async () => {
    const user = userEvent.setup();
    profileService.getProfileByUsername.mockResolvedValue({
      id: 'priv-1',
      username: 'secret_user',
      full_name: 'Secret',
      bio: '',
      avatar_path: null,
      website: null,
      is_private: true,
      followers_count: 10,
      following_count: 5,
      posts_count: 0,
      reels_count: 0,
      is_verified: false,
    });

    socialService.getRelationshipStatus
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: false,
      })
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: true,
        outgoingRequestId: 'req-out-1',
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: false,
      })
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: false,
      });

    socialService.requestFollow.mockResolvedValueOnce({ status: 'requested' });
    socialService.cancelFollowRequest.mockResolvedValueOnce({ cancelled: true });

    renderWithAuth(<ProfilePage />, {
      route: '/u/secret_user',
      path: '/u/:username',
    });

    expect(await screen.findByText('This Account Is Private')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /Followers/i })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Follow' }));
    await waitFor(() => {
      expect(socialService.requestFollow).toHaveBeenCalledWith('priv-1');
    });

    const requestedBtn = await screen.findByRole('button', {
      name: 'Requested',
    });
    await user.click(requestedBtn);
    await waitFor(() => {
      expect(socialService.cancelFollowRequest).toHaveBeenCalledWith({
        requestId: 'req-out-1',
        targetUserId: 'priv-1',
      });
    });
  });

  it('removes follower on own FollowersPage after confirmation', async () => {
    const user = userEvent.setup();
    socialService.getFollowers.mockResolvedValueOnce({
      items: [
        {
          followId: 'f-1',
          followedAt: '2026-12-19T00:00:00Z',
          profile: {
            id: 'u2',
            username: 'bob',
            full_name: 'Bob',
            avatar_path: null,
            is_verified: false,
            is_private: false,
          },
        },
      ],
      hasMore: false,
      nextCursor: null,
    });
    socialService.removeFollower.mockResolvedValueOnce({ removed: true });

    const { authValue } = renderWithAuth(<FollowersPage />, {
      route: '/u/viewer/followers',
      path: '/u/:username/followers',
    });

    expect(await screen.findByText('@bob')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(
      screen.getByRole('dialog', { name: 'Remove @bob?' })
    ).toBeInTheDocument();

    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    await user.click(removeButtons[removeButtons.length - 1]);

    await waitFor(() => {
      expect(socialService.removeFollower).toHaveBeenCalledWith('u2');
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });
    expect(screen.queryByText('@bob')).not.toBeInTheDocument();
  });

  it('blocks viewing private user followers list when viewer does not follow them', async () => {
    profileService.getProfileByUsername.mockResolvedValueOnce({
      id: 'priv-2',
      username: 'locked_user',
      is_private: true,
    });
    socialService.getRelationshipStatus.mockResolvedValueOnce({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: false,
      outgoingRequestId: null,
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    renderWithAuth(<FollowersPage />, {
      route: '/u/locked_user/followers',
      path: '/u/:username/followers',
    });

    expect(await screen.findByText('This Account Is Private')).toBeInTheDocument();
    expect(socialService.getFollowers).not.toHaveBeenCalled();
  });

  it('manages incoming accept/reject and outgoing cancel on FollowRequestsPage', async () => {
    const user = userEvent.setup();
    socialService.getFollowRequests
      .mockResolvedValueOnce({
        items: [
          {
            id: 'req-1',
            requesterId: 'u2',
            targetId: 'viewer-1',
            direction: 'incoming',
            profile: { id: 'u2', username: 'charlie', full_name: 'Charlie' },
          },
        ],
        hasMore: false,
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: 'req-2',
            requesterId: 'viewer-1',
            targetId: 'u3',
            direction: 'outgoing',
            profile: { id: 'u3', username: 'dana', full_name: 'Dana' },
          },
        ],
        hasMore: false,
        nextCursor: null,
      });
    socialService.respondToFollowRequest.mockResolvedValueOnce({
      action: 'accept',
      result: 'accepted',
    });
    socialService.cancelFollowRequest.mockResolvedValueOnce({ cancelled: true });

    const { authValue } = renderWithAuth(<FollowRequestsPage />, {
      route: '/follow-requests',
      path: '/follow-requests',
    });

    expect(await screen.findByText('@charlie')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(socialService.respondToFollowRequest).toHaveBeenCalledWith(
        'req-1',
        'accept'
      );
      expect(authValue.refreshProfile).toHaveBeenCalled();
    });

    await user.click(screen.getByRole('tab', { name: 'Sent' }));
    expect(await screen.findByText('@dana')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(socialService.cancelFollowRequest).toHaveBeenCalledWith({
        requestId: 'req-2',
        targetUserId: 'u3',
      });
    });
  });

  it('lists and unblocks users on BlockedUsersPage', async () => {
    const user = userEvent.setup();
    socialService.getBlockedUsers.mockResolvedValueOnce({
      items: [
        {
          blockId: 'b1',
          blockedAt: '2026-12-19T00:00:00Z',
          profile: {
            id: 'u9',
            username: 'spammer',
            full_name: 'Spam Account',
            is_verified: false,
          },
        },
      ],
      hasMore: false,
      nextCursor: null,
    });
    socialService.unblockUser.mockResolvedValueOnce({ unblocked: true });

    renderWithAuth(<BlockedUsersPage />, {
      route: '/settings/blocked-users',
      path: '/settings/blocked-users',
    });

    expect(await screen.findByText('@spammer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unblock' }));
    expect(
      screen.getByRole('dialog', { name: 'Unblock @spammer?' })
    ).toBeInTheDocument();

    const unblockButtons = screen.getAllByRole('button', { name: 'Unblock' });
    await user.click(unblockButtons[unblockButtons.length - 1]);

    await waitFor(() => {
      expect(socialService.unblockUser).toHaveBeenCalledWith('u9');
    });
    expect(await screen.findByText('No blocked accounts')).toBeInTheDocument();
  });

  it('debounces active user search and loads more pages on ExplorePage', async () => {
    vi.useFakeTimers();
    socialService.searchProfiles
      .mockResolvedValueOnce({
        items: [{ id: 'u2', username: 'alice', full_name: 'Alice', is_private: false }],
        hasMore: true,
        nextOffset: 1,
      })
      .mockResolvedValueOnce({
        items: [{ id: 'u3', username: 'alicia', full_name: 'Alicia', is_private: false }],
        hasMore: false,
        nextOffset: 2,
      });
    socialService.getRelationshipStatus.mockResolvedValue({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: false,
      outgoingRequestId: null,
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    renderWithAuth(<ExplorePage />, {
      route: '/explore',
      path: '/explore',
    });

    const input = screen.getByRole('searchbox', { name: 'Search accounts' });
    fireEvent.change(input, { target: { value: 'ali' } });
    expect(socialService.searchProfiles).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });

    expect(socialService.searchProfiles).toHaveBeenCalledWith('ali', {
      limit: 20,
      offset: 0,
    });
    expect(screen.getByText('@alice')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(socialService.searchProfiles).toHaveBeenCalledWith('ali', {
      limit: 20,
      offset: 1,
    });
    expect(screen.getByText('@alicia')).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('ignores stale ProfilePage and FollowListPage responses during rapid username navigation (Fix 1)', async () => {
    const user = userEvent.setup();
    let resolveAliceProfile;
    const alicePromise = new Promise((resolve) => {
      resolveAliceProfile = resolve;
    });

    profileService.getProfileByUsername
      .mockReturnValueOnce(alicePromise)
      .mockResolvedValueOnce({
        id: 'bob-1',
        username: 'bob',
        full_name: 'Bob',
        bio: '',
        avatar_path: null,
        website: null,
        is_private: false,
        followers_count: 1,
        following_count: 0,
        posts_count: 0,
        reels_count: 0,
        is_verified: false,
      });

    socialService.getRelationshipStatus.mockResolvedValue({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: false,
      outgoingRequestId: null,
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    function ProfileNavHarness() {
      const navigate = useNavigate();
      return (
        <div>
          <button type="button" onClick={() => navigate('/u/bob')}>
            Go to Bob
          </button>
          <ProfilePage />
        </div>
      );
    }

    const { unmount } = render(
      <ThemeProvider>
        <AuthContext.Provider value={buildAuth()}>
          <MemoryRouter initialEntries={['/u/alice']}>
            <Routes>
              <Route path="/u/:username" element={<ProfileNavHarness />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: 'Go to Bob' }));
    expect(
      await screen.findByRole('heading', { name: '@bob' })
    ).toBeInTheDocument();

    await act(async () => {
      resolveAliceProfile({
        id: 'alice-1',
        username: 'alice',
        full_name: 'Alice',
        bio: '',
        avatar_path: null,
        website: null,
        is_private: false,
        followers_count: 9,
        following_count: 9,
        posts_count: 0,
        reels_count: 0,
        is_verified: false,
      });
      await Promise.resolve();
    });

    expect(screen.getByRole('heading', { name: '@bob' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '@alice' })).not.toBeInTheDocument();
    unmount();

    // Equivalent navigation race protection on FollowListPage
    let resolveSlowFollowListProfile;
    const slowFollowListProfile = new Promise((resolve) => {
      resolveSlowFollowListProfile = resolve;
    });

    profileService.getProfileByUsername
      .mockReturnValueOnce(slowFollowListProfile)
      .mockResolvedValueOnce({
        id: 'bob-1',
        username: 'bob',
        is_private: false,
      });

    socialService.getFollowers.mockResolvedValue({
      items: [
        {
          followId: 'f-bob',
          followedAt: '2026-12-19T00:00:00Z',
          profile: { id: 'fan-1', username: 'bob_fan', full_name: 'Bob Fan' },
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    function FollowListNavHarness() {
      const navigate = useNavigate();
      return (
        <div>
          <button type="button" onClick={() => navigate('/u/bob/followers')}>
            Switch Followers
          </button>
          <FollowersPage />
        </div>
      );
    }

    render(
      <ThemeProvider>
        <AuthContext.Provider value={buildAuth()}>
          <MemoryRouter initialEntries={['/u/alice/followers']}>
            <Routes>
              <Route path="/u/:username/followers" element={<FollowListNavHarness />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    );

    await user.click(screen.getByRole('button', { name: 'Switch Followers' }));
    expect(await screen.findByText('@bob_fan')).toBeInTheDocument();

    await act(async () => {
      resolveSlowFollowListProfile({
        id: 'alice-1',
        username: 'alice',
        is_private: false,
      });
      await Promise.resolve();
    });

    expect(screen.getByText('@bob')).toBeInTheDocument();
    expect(screen.queryByText('@alice')).not.toBeInTheDocument();
  });

  it('isolates loadMore errors across paginated lists without hiding existing items (Fix 2)', async () => {
    const user = userEvent.setup();

    // 1. BlockedUsersPage pagination error keeps page 1 visible and allows retry
    socialService.getBlockedUsers
      .mockResolvedValueOnce({
        items: [
          {
            blockId: 'b1',
            blockedAt: '2026-12-19T00:00:00Z',
            profile: { id: 'u9', username: 'spam1', full_name: 'Spam One' },
          },
        ],
        hasMore: true,
        nextCursor: { createdAt: '2026-12-19T00:00:00Z', id: 'b1' },
      })
      .mockRejectedValueOnce(new Error('Pagination blocked fetch failed'))
      .mockResolvedValueOnce({
        items: [
          {
            blockId: 'b2',
            blockedAt: '2026-12-18T00:00:00Z',
            profile: { id: 'u10', username: 'spam2', full_name: 'Spam Two' },
          },
        ],
        hasMore: false,
        nextCursor: null,
      });

    const blockedRender = renderWithAuth(<BlockedUsersPage />, {
      route: '/settings/blocked-users',
      path: '/settings/blocked-users',
    });

    expect(await screen.findByText('@spam1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));

    expect(
      await screen.findByText('Pagination blocked fetch failed')
    ).toBeInTheDocument();
    expect(screen.getByText('@spam1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('@spam2')).toBeInTheDocument();
    blockedRender.unmount();

    // 2. FollowRequestsPage pagination error keeps page 1 visible
    socialService.getFollowRequests
      .mockResolvedValueOnce({
        items: [
          {
            id: 'req-1',
            requesterId: 'u2',
            targetId: 'viewer-1',
            direction: 'incoming',
            profile: { id: 'u2', username: 'req_one', full_name: 'Req One' },
          },
        ],
        hasMore: true,
        nextCursor: { createdAt: '2026-12-19T00:00:00Z', id: 'req-1' },
      })
      .mockRejectedValueOnce(new Error('Failed loading more requests'));

    const reqRender = renderWithAuth(<FollowRequestsPage />, {
      route: '/follow-requests',
      path: '/follow-requests',
    });

    expect(await screen.findByText('@req_one')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(
      await screen.findByText('Failed loading more requests')
    ).toBeInTheDocument();
    expect(screen.getByText('@req_one')).toBeInTheDocument();
    reqRender.unmount();

    // 3. FollowersPage pagination error keeps page 1 visible
    socialService.getFollowers
      .mockResolvedValueOnce({
        items: [
          {
            followId: 'f1',
            followedAt: '2026-12-19T00:00:00Z',
            profile: { id: 'u5', username: 'fol_one', full_name: 'Follower One' },
          },
        ],
        hasMore: true,
        nextCursor: { createdAt: '2026-12-19T00:00:00Z', id: 'f1' },
      })
      .mockRejectedValueOnce(new Error('Failed loading more followers'));

    const folRender = renderWithAuth(<FollowersPage />, {
      route: '/u/viewer/followers',
      path: '/u/:username/followers',
    });

    expect(await screen.findByText('@fol_one')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(
      await screen.findByText('Failed loading more followers')
    ).toBeInTheDocument();
    expect(screen.getByText('@fol_one')).toBeInTheDocument();
    folRender.unmount();

    // 4. ExplorePage search pagination error keeps page 1 visible
    vi.useFakeTimers();
    socialService.getRelationshipStatus.mockResolvedValue({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: false,
      outgoingRequestId: null,
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });
    socialService.searchProfiles
      .mockResolvedValueOnce({
        items: [{ id: 'u6', username: 'search_one', full_name: 'Search One' }],
        hasMore: true,
        nextOffset: 1,
      })
      .mockRejectedValueOnce(new Error('Search page 2 failed'));

    renderWithAuth(<ExplorePage />, {
      route: '/explore',
      path: '/explore',
    });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search accounts' }), {
      target: { value: 'search' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(320);
    });
    expect(screen.getByText('@search_one')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Search page 2 failed')).toBeInTheDocument();
    expect(screen.getByText('@search_one')).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('refreshes relationship state once on concurrent mutation failure while preserving error feedback (Fix 3)', async () => {
    const user = userEvent.setup();
    profileService.getProfileByUsername.mockResolvedValue({
      id: 'target-stale',
      username: 'alice',
      full_name: 'Alice',
      bio: '',
      avatar_path: null,
      website: null,
      is_private: false,
      followers_count: 1,
      following_count: 1,
      posts_count: 0,
      reels_count: 0,
      is_verified: false,
    });

    socialService.getRelationshipStatus
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: true,
        incomingRequestId: 'req-stale-1',
        isBlockedByMe: false,
      })
      .mockResolvedValueOnce({
        isSelf: false,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: false,
      });

    const staleErr = new Error('This follow request is no longer pending.');
    staleErr.code = 'STALE_REQUEST';
    socialService.respondToFollowRequest.mockRejectedValueOnce(staleErr);

    renderWithAuth(<ProfilePage />, {
      route: '/u/alice',
      path: '/u/:username',
    });

    expect(
      await screen.findByText('@alice wants to follow you')
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(socialService.respondToFollowRequest).toHaveBeenCalledTimes(1);
      expect(socialService.getRelationshipStatus).toHaveBeenCalledTimes(2);
    });

    expect(
      screen.getByText('This follow request is no longer pending.')
    ).toBeInTheDocument();
    expect(
      screen.queryByText('@alice wants to follow you')
    ).not.toBeInTheDocument();

    // Policy rejection / duplicate concurrent change during Follow refreshes state without looping
    const policyErr = new Error(
      'Unable to follow this user. The account may be private, inactive, or unavailable.'
    );
    policyErr.code = 'POLICY_DENIED';
    socialService.followUser.mockRejectedValueOnce(policyErr);
    socialService.getRelationshipStatus.mockResolvedValueOnce({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: true,
      outgoingRequestId: 'req-out-now',
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    });

    await user.click(screen.getByRole('button', { name: 'Follow' }));

    await waitFor(() => {
      expect(socialService.followUser).toHaveBeenCalledTimes(1);
      expect(socialService.getRelationshipStatus).toHaveBeenCalledTimes(3);
    });

    expect(
      screen.getByText(
        'Unable to follow this user. The account may be private, inactive, or unavailable.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Requested' })
    ).toBeInTheDocument();
  });
});
