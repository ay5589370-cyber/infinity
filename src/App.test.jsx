import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './core/query/queryClient.js';
import { ThemeProvider } from './core/theme/ThemeContext.jsx';
import { AuthContext } from './core/auth/useAuth.js';
import { App, AppRoutes } from './App.jsx';

vi.mock('./services/profileService.js', () => ({
  PUBLIC_PROFILE_COLUMNS: 'id, username',
  validateUsernameFormat: vi.fn(() => null),
  profileService: {
    getAvatarUrl: vi.fn(() => null),
    getProfileByUsername: vi.fn(async (username) => ({
      id: 'other-1',
      username,
      full_name: 'Infinity Official',
      bio: '',
      avatar_path: null,
      website: null,
      is_private: false,
      followers_count: 10,
      following_count: 5,
      posts_count: 2,
      reels_count: 1,
      is_verified: true,
    })),
    isUsernameAvailable: vi.fn(async () => true),
  },
}));

vi.mock('./services/socialService.js', () => ({
  socialService: {
    getRelationshipStatus: vi.fn(async () => ({
      isSelf: false,
      isFollowing: false,
      isFollowedBy: false,
      hasOutgoingRequest: false,
      outgoingRequestId: null,
      hasIncomingRequest: false,
      incomingRequestId: null,
      isBlockedByMe: false,
    })),
    getFollowers: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    getFollowing: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    getFollowRequests: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    getBlockedUsers: vi.fn(async () => ({ items: [], hasMore: false, nextCursor: null })),
    searchProfiles: vi.fn(async () => ({ items: [], hasMore: false, nextOffset: 0 })),
  },
}));

function buildAuthState(overrides = {}) {
  return {
    session: { user: { id: 'user-1', email: 'tester@example.com' } },
    user: { id: 'user-1', email: 'tester@example.com' },
    profile: {
      id: 'user-1',
      username: 'tester',
      full_name: 'Tester',
      bio: 'Building Infinity',
      avatar_path: null,
      website: null,
      is_private: false,
      account_status: 'active',
      show_activity_status: true,
      followers_count: 0,
      following_count: 0,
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

function renderAtRoute(path, authOverrides = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthContext.Provider value={buildAuthState(authOverrides)}>
          <MemoryRouter initialEntries={[path]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe('Infinity Phase 1–2 Shell, Theme, Auth & Routing', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows environment configuration error screen when Supabase env is invalid', () => {
    render(
      <App
        envStatus={{
          isValid: false,
          errors: ['VITE_SUPABASE_URL is missing.'],
          url: '',
          publishableKey: '',
          keySource: null,
        }}
      />
    );

    expect(
      screen.getByRole('heading', { name: /Supabase Environment Not Configured/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/VITE_SUPABASE_URL is missing\./)).toBeInTheDocument();
  });

  it('defaults to Dark theme without flash and initializes route', () => {
    renderAtRoute('/');

    expect(
      screen.getByRole('heading', { name: 'Infinity Home Feed' })
    ).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('renders 5 mobile bottom nav tabs, desktop rail, and Admin shield only for admins', () => {
    const { unmount } = renderAtRoute('/', { isAdmin: false, role: 'user' });

    const mobileNav = screen.getByRole('navigation', {
      name: 'Primary mobile navigation',
    });
    expect(within(mobileNav).getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Reels' })).toBeInTheDocument();
    expect(
      within(mobileNav).getByRole('button', { name: 'Create content' })
    ).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Messages' })).toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Profile' })).toBeInTheDocument();

    const desktopRail = screen.getByRole('navigation', {
      name: 'Desktop navigation links',
    });
    expect(within(desktopRail).getByRole('link', { name: 'Explore' })).toBeInTheDocument();
    expect(
      within(desktopRail).getByRole('link', { name: 'Notifications' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Admin Console' })
    ).not.toBeInTheDocument();
    unmount();

    renderAtRoute('/', { isAdmin: true, role: 'admin' });
    expect(
      screen.getAllByRole('link', { name: 'Admin Console' }).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('opens and closes Create action sheet with Escape key', async () => {
    const user = userEvent.setup();
    renderAtRoute('/');

    const mobileNav = screen.getByRole('navigation', {
      name: 'Primary mobile navigation',
    });
    await user.click(
      within(mobileNav).getByRole('button', { name: 'Create content' })
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Reel Video')).toBeInTheDocument();
    expect(screen.getByText('Photo Post')).toBeInTheDocument();
    expect(screen.getByText('Story')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('hides mobile bottom nav on deep-linked /reels/:id and /messages/:id', async () => {
    const { unmount } = renderAtRoute('/reels/demo-1');
    expect(
      screen.queryByRole('navigation', { name: 'Primary mobile navigation' })
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Back from Reel' })
    ).toBeInTheDocument();
    unmount();

    renderAtRoute('/messages/thread-1');
    expect(
      screen.queryByRole('navigation', { name: 'Primary mobile navigation' })
    ).not.toBeInTheDocument();
    expect(
      await screen.findByLabelText('Loading conversation')
    ).toBeInTheDocument();
  });

  it('redirects unauthenticated protected navigation to /login?redirect=...', async () => {
    renderAtRoute('/profile', {
      session: null,
      user: null,
      profile: null,
      isAuthenticated: false,
      hasProfile: false,
      isActiveAccount: false,
    });
    expect(
      await screen.findByRole('heading', { name: 'Sign in to Infinity' })
    ).toBeInTheDocument();
  });

  it.each([
    ['/', 'Infinity Home Feed'],
    ['/explore', 'Explore & Search'],
    ['/notifications', 'Notifications'],
    ['/reels', 'Infinity Reels'],
    ['/post/abc', 'Post Detail'],
    ['/u/infinity', '@infinity'],
    ['/u/infinity/followers', 'Followers'],
    ['/u/infinity/following', 'Following'],
    ['/follow-requests', 'Follow Requests'],
    ['/profile', '@tester'],
    ['/profile/edit', 'Edit Profile'],
    ['/settings', 'Settings'],
    ['/settings/blocked-users', 'Blocked Users'],
    ['/create/post', 'New Photo Post'],
    ['/create/story', 'New Story'],
    ['/create/reel', 'New Reel'],
    ['/messages', 'Messages'],
    ['/admin', 'Overview'],
    ['/admin/users', 'Users'],
    ['/admin/reports', 'Reports & Moderation'],
    ['/admin/logs', 'Moderation Logs'],
    ['/admin/settings', 'Platform Settings'],
    ['/reset-password', 'Reset Password'],
    ['/unauthorized', 'Access Denied (403)'],
    ['/missing-route-404', 'Page Not Found'],
  ])('renders authenticated admin route %s cleanly', async (path, expectedHeading) => {
    const { unmount } = renderAtRoute(path, { isAdmin: true, role: 'admin' });
    expect(
      await screen.findByRole('heading', { name: expectedHeading })
    ).toBeInTheDocument();
    unmount();
  });
});
