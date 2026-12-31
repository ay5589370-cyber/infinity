import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCheck, RefreshCw } from 'lucide-react';
import { useAuth } from '../../core/auth/useAuth.js';
import { profileService } from '../../services/profileService.js';
import {
  NOTIFICATIONS_PAGE_SIZE,
  notificationService,
} from '../../services/notificationService.js';
import {
  formatNotificationText,
  formatRelativeNotificationTime,
  notificationKeys,
  resolveNotificationRoute,
} from './notificationUtils.js';

export function NotificationsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState('');

  const listQuery = useInfiniteQuery({
    queryKey: notificationKeys.list(user?.id),
    enabled: Boolean(user?.id),
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      notificationService.getNotifications({
        limit: NOTIFICATIONS_PAGE_SIZE,
        cursorCreatedAt: pageParam?.cursorCreatedAt ?? null,
        cursorId: pageParam?.cursorId ?? null,
      }),
    getNextPageParam: (lastPage) =>
      lastPage?.hasMore ? lastPage.nextCursor : undefined,
  });

  const notifications = (listQuery.data?.pages ?? []).flatMap(
    (page) => page?.items ?? []
  );
  const hasUnread = notifications.some((item) => !item.is_read);

  const markReadMutation = useMutation({
    mutationFn: (notificationId) =>
      notificationService.markNotificationRead(notificationId),
    onSuccess: (_ok, notificationId) => {
      setActionError('');
      queryClient.setQueryData(notificationKeys.list(user?.id), (old) => {
        if (!old?.pages) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: (page.items ?? []).map((item) =>
              item.id === notificationId
                ? { ...item, is_read: true, read_at: item.read_at || new Date().toISOString() }
                : item
            ),
          })),
        };
      });
      queryClient.invalidateQueries({
        queryKey: notificationKeys.unreadCount(user?.id),
      });
    },
    onError: (err) => {
      setActionError(err?.message || 'Unable to mark notification as read.');
    },
  });

  const markAllMutation = useMutation({
    mutationFn: () => notificationService.markAllNotificationsRead(),
    onSuccess: () => {
      setActionError('');
      const nowIso = new Date().toISOString();
      queryClient.setQueryData(notificationKeys.list(user?.id), (old) => {
        if (!old?.pages) return old;
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            items: (page.items ?? []).map((item) =>
              item.is_read ? item : { ...item, is_read: true, read_at: nowIso }
            ),
          })),
        };
      });
      queryClient.setQueryData(notificationKeys.unreadCount(user?.id), 0);
    },
    onError: (err) => {
      setActionError(err?.message || 'Unable to mark all notifications as read.');
    },
  });

  const handleOpenNotification = async (item) => {
    const destination = resolveNotificationRoute(item);
    if (!item.is_read && !markReadMutation.isPending) {
      try {
        await markReadMutation.mutateAsync(item.id);
      } catch {
        // Still allow navigation even if read-marking fails transiently
      }
    }
    navigate(destination);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)]">
            Notifications
          </h1>
          <p className="text-xs text-[var(--text-muted)]">
            Activity across your profile, posts, reels, and messages
          </p>
        </div>

        <button
          type="button"
          disabled={!hasUnread || markAllMutation.isPending}
          onClick={() => markAllMutation.mutate()}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)]/40 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <CheckCheck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          <span>{markAllMutation.isPending ? 'Marking...' : 'Mark all as read'}</span>
        </button>
      </div>

      {actionError && (
        <p
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 px-3 py-2 text-xs text-[var(--status-danger)]"
        >
          {actionError}
        </p>
      )}

      {listQuery.isLoading && (
        <div className="space-y-2.5" aria-label="Loading notifications">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3.5"
            >
              <div className="h-11 w-11 shrink-0 animate-pulse rounded-full bg-[var(--bg-primary)]" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-48 animate-pulse rounded bg-[var(--bg-primary)]" />
                <div className="h-3 w-24 animate-pulse rounded bg-[var(--bg-primary)]" />
              </div>
            </div>
          ))}
        </div>
      )}

      {listQuery.isError && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-5 text-center"
        >
          <p className="text-sm font-medium text-[var(--status-danger)]">
            {listQuery.error?.message || 'Unable to load notifications.'}
          </p>
          <button
            type="button"
            onClick={() => listQuery.refetch()}
            className="mt-3 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {!listQuery.isLoading && !listQuery.isError && notifications.length === 0 && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-6 py-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]">
            <Bell className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-3 text-base font-semibold text-[var(--text-primary)]">
            No notifications yet
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Likes, comments, new followers, @mentions, and messages will appear here.
          </p>
        </div>
      )}

      {!listQuery.isLoading && !listQuery.isError && notifications.length > 0 && (
        <div className="space-y-2">
          {notifications.map((item) => {
            const avatarUrl = profileService.getAvatarUrl(
              item.actor_avatar_path,
              item.actor_avatar_bucket
            );
            const initial = (item.actor_username?.[0] || 'U').toUpperCase();
            const actionText = formatNotificationText(item);
            const relTime = formatRelativeNotificationTime(item.created_at);

            return (
              <div
                key={item.id}
                className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 transition ${
                  item.is_read
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-secondary)]'
                    : 'border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/5'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleOpenNotification(item)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  {avatarUrl ? (
                    <img
                      src={avatarUrl}
                      alt={item.actor_username}
                      loading="lazy"
                      decoding="async"
                      className="h-11 w-11 shrink-0 rounded-full object-cover"
                    />
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-xs font-semibold text-[var(--accent-primary)]">
                      {initial}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-[var(--text-primary)]">
                      <span className="font-semibold">
                        @{item.actor_username}
                      </span>{' '}
                      <span className="text-[var(--text-secondary)]">
                        {actionText}
                      </span>
                    </p>
                    {relTime && (
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {relTime}
                      </p>
                    )}
                  </div>
                </button>

                <div className="flex shrink-0 items-center gap-2">
                  {!item.is_read && (
                    <>
                      <span
                        aria-label="Unread notification"
                        className="h-2.5 w-2.5 rounded-full bg-[var(--accent-primary)]"
                      />
                      <button
                        type="button"
                        disabled={markReadMutation.isPending}
                        onClick={() => markReadMutation.mutate(item.id)}
                        aria-label={`Mark notification from @${item.actor_username} as read`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {listQuery.hasNextPage && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={listQuery.isFetchingNextPage}
                onClick={() => listQuery.fetchNextPage()}
                className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-primary)] disabled:opacity-60"
              >
                {listQuery.isFetchingNextPage
                  ? 'Loading older notifications...'
                  : 'Load older notifications'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
