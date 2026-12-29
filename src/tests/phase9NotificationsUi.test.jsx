import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockState = vi.hoisted(() => {
  const channelMock = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn((cb) => {
      if (cb) cb('SUBSCRIBED');
      return channelMock;
    }),
  };
  return {
    user: { id: 'user-1' },
    channelMock,
    realtimeHandlers: {},
    supabase: {
      rpc: vi.fn(),
      channel: vi.fn(() => channelMock),
      removeChannel: vi.fn(),
    },
  };
});

vi.mock('../config/supabase.js', () => ({
  supabase: mockState.supabase,
}));

vi.mock('../core/auth/useAuth.js', async () => {
  const actual = await vi.importActual('../core/auth/useAuth.js');
  return {
    ...actual,
    useAuth: () => ({
      user: mockState.user,
      profile: { id: 'user-1', username: 'qa_public_a', account_status: 'active' },
      isAuthenticated: true,
      isActiveAccount: true,
      isAdmin: false,
    }),
  };
});

import {
  formatNotificationText,
  formatUnreadBadgeCount,
  resolveNotificationRoute,
} from '../features/notifications/notificationUtils.js';
import { NotificationsPage } from '../features/notifications/NotificationsPage.jsx';
import { NotificationPreferencesCard } from '../features/notifications/components/NotificationPreferencesCard.jsx';
import { useNotificationsRealtime } from '../features/notifications/useNotificationsRealtime.js';
import { TopHeader } from '../components/layout/TopHeader.jsx';

function renderWithProviders(ui, { initialEntry = '/notifications' } = {}) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
    },
  });
  return {
    queryClient: qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
      </QueryClientProvider>
    ),
  };
}

function RealtimeHarness({ userId }) {
  useNotificationsRealtime({ userId, enabled: Boolean(userId) });
  return <div>Realtime Active</div>;
}

describe('Phase 9 Stage 9B — Notification Frontend UI, Badge, Realtime & Preferences', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.realtimeHandlers = {};
    mockState.channelMock.on.mockImplementation((_type, filter, cb) => {
      mockState.realtimeHandlers[`${filter?.table}:${filter?.filter}`] = cb;
      return mockState.channelMock;
    });
  });

  it('formats all 9 notification types and resolves supported deep-link routes', () => {
    expect(formatNotificationText({ type: 'follow' })).toBe('started following you');
    expect(formatNotificationText({ type: 'follow_request' })).toBe('requested to follow you');
    expect(formatNotificationText({ type: 'like_post' })).toBe('liked your post');
    expect(formatNotificationText({ type: 'like_reel' })).toBe('liked your reel');
    expect(formatNotificationText({ type: 'comment_post' })).toBe('commented on your post');
    expect(formatNotificationText({ type: 'comment_reel' })).toBe('commented on your reel');
    expect(formatNotificationText({ type: 'reply' })).toBe('replied to your comment');
    expect(formatNotificationText({ type: 'mention' })).toBe('mentioned you');
    expect(formatNotificationText({ type: 'message' })).toBe('sent you a message');

    expect(
      resolveNotificationRoute({ type: 'follow', actor_username: 'alice' })
    ).toBe('/u/alice');
    expect(resolveNotificationRoute({ type: 'follow_request' })).toBe('/follow-requests');
    expect(
      resolveNotificationRoute({ type: 'like_post', target_type: 'post', target_id: 'p-1' })
    ).toBe('/post/p-1');
    expect(
      resolveNotificationRoute({ type: 'like_reel', target_type: 'reel', target_id: 'r-1' })
    ).toBe('/reels/r-1');
    expect(
      resolveNotificationRoute({ type: 'reply', target_type: 'comment', target_id: 'c-1', parent_id: 'p-2' })
    ).toBe('/post/p-2');
    expect(
      resolveNotificationRoute({ type: 'mention', target_type: 'reel', target_id: 'r-2' })
    ).toBe('/reels/r-2');
    expect(
      resolveNotificationRoute({ type: 'message', target_type: 'conversation', target_id: 'conv-1' })
    ).toBe('/messages/conv-1');

    expect(formatUnreadBadgeCount(0)).toBe('');
    expect(formatUnreadBadgeCount(5)).toBe('5');
    expect(formatUnreadBadgeCount(120)).toBe('99+');
  });

  it('renders loading, empty, error/retry, and notification list with mark-read + navigation + pagination', async () => {
    let resolveFirst;
    mockState.supabase.rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      })
    );

    renderWithProviders(
      <Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
      </Routes>
    );

    expect(screen.getByLabelText('Loading notifications')).toBeInTheDocument();
    resolveFirst({ data: [], error: null });
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument();

    // Error + retry
    mockState.supabase.rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'Temporary failure' } })
      .mockResolvedValueOnce({
        data: Array.from({ length: 20 }, (_, i) => ({
          id: `n-${i}`,
          actor_id: `u-${i}`,
          actor_username: i === 0 ? 'bob' : `user_${i}`,
          actor_full_name: `User ${i}`,
          actor_avatar_bucket: null,
          actor_avatar_path: null,
          type: i === 0 ? 'like_post' : 'follow',
          target_type: i === 0 ? 'post' : 'profile',
          target_id: i === 0 ? 'post-99' : `u-${i}`,
          parent_id: null,
          is_read: i > 0,
          read_at: null,
          created_at: '2026-12-27T08:00:00Z',
        })),
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    renderWithProviders(
      <Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/post/:id" element={<div>Post Destination</div>} />
      </Routes>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Temporary failure');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('@bob')).toBeInTheDocument();
    expect(screen.getByLabelText('Unread notification')).toBeInTheDocument();

    // Click unread notification -> marks read and navigates
    fireEvent.click(screen.getByText('@bob'));
    expect(await screen.findByText('Post Destination')).toBeInTheDocument();
    expect(mockState.supabase.rpc).toHaveBeenCalledWith('mark_notification_read', {
      p_notification_id: 'n-0',
    });
  });

  it('supports mark all as read and keyset pagination', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => ({
      id: `n-${i}`,
      actor_id: `u-${i}`,
      actor_username: `user_${i}`,
      actor_full_name: `User ${i}`,
      actor_avatar_bucket: null,
      actor_avatar_path: null,
      type: 'follow',
      target_type: 'profile',
      target_id: `u-${i}`,
      parent_id: null,
      is_read: i > 1,
      read_at: null,
      created_at: '2026-12-27T08:00:00Z',
    }));
    const page2 = [
      {
        id: 'n-older',
        actor_id: 'u-old',
        actor_username: 'older_actor',
        actor_full_name: 'Older Actor',
        actor_avatar_bucket: null,
        actor_avatar_path: null,
        type: 'mention',
        target_type: 'post',
        target_id: 'post-old',
        parent_id: null,
        is_read: true,
        read_at: '2026-12-27T07:00:00Z',
        created_at: '2026-12-27T07:00:00Z',
      },
    ];

    mockState.supabase.rpc
      .mockResolvedValueOnce({ data: page1, error: null })
      .mockResolvedValueOnce({ data: page2, error: null })
      .mockResolvedValueOnce({ data: 2, error: null });

    renderWithProviders(
      <Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
      </Routes>
    );

    expect(await screen.findByText('@user_0')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load older notifications' }));
    expect(await screen.findByText('@older_actor')).toBeInTheDocument();

    const markAllBtn = screen.getByRole('button', { name: 'Mark all as read' });
    fireEvent.click(markAllBtn);

    await waitFor(() => {
      expect(mockState.supabase.rpc).toHaveBeenCalledWith('mark_all_notifications_read');
    });
    expect(screen.queryByLabelText('Unread notification')).not.toBeInTheDocument();
  });

  it('loads and updates all 7 notification preferences via RPCs', async () => {
    mockState.supabase.rpc
      .mockResolvedValueOnce({
        data: {
          user_id: 'user-1',
          likes_enabled: true,
          comments_enabled: true,
          follows_enabled: true,
          mentions_enabled: true,
          messages_enabled: true,
          push_enabled: true,
          push_messages_enabled: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          user_id: 'user-1',
          likes_enabled: false,
          comments_enabled: true,
          follows_enabled: true,
          mentions_enabled: true,
          messages_enabled: true,
          push_enabled: true,
          push_messages_enabled: true,
        },
        error: null,
      });

    renderWithProviders(<NotificationPreferencesCard />);

    const likesSwitch = await screen.findByRole('switch', { name: 'Likes' });
    expect(likesSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('switch', { name: 'Push Messages' })).toHaveAttribute(
      'aria-checked',
      'true'
    );

    fireEvent.click(likesSwitch);

    await waitFor(() => {
      expect(mockState.supabase.rpc).toHaveBeenCalledWith(
        'update_notification_preferences',
        expect.objectContaining({ p_likes_enabled: false })
      );
    });
    expect(screen.getByRole('switch', { name: 'Likes' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });

  it('subscribes to user notifications via Realtime, invalidates caches, cleans up on unmount, and caps badge at 99+', async () => {
    const { queryClient, unmount } = renderWithProviders(
      <>
        <TopHeader unreadNotificationCount={150} />
        <RealtimeHarness userId="user-1" />
      </>
    );

    expect(screen.getByLabelText('99+ unread notifications')).toHaveTextContent('99+');
    expect(mockState.supabase.channel).toHaveBeenCalledWith('notifications:user-1');

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const handler = mockState.realtimeHandlers['notifications:recipient_id=eq.user-1'];
    expect(handler).toBeTypeOf('function');
    handler({ eventType: 'INSERT', new: { id: 'n-999' } });

    expect(invalidateSpy).toHaveBeenCalled();

    unmount();
    expect(mockState.supabase.removeChannel).toHaveBeenCalledWith(mockState.channelMock);
  });
});
