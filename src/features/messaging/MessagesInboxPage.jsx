import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { MessageCircle, MessageSquarePlus, RefreshCw } from 'lucide-react';
import { useAuth } from '../../core/auth/useAuth.js';
import { ROUTES } from '../../config/constants.js';
import { profileService } from '../../services/profileService.js';
import { INBOX_PAGE_SIZE, messagingService } from '../../services/messagingService.js';
import { formatInboxTimestamp, messagingKeys } from './messagingQueries.js';
import { useInboxRealtime } from './useMessagingRealtime.js';
import { NewMessageModal } from './components/NewMessageModal.jsx';

export function MessagesInboxPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [newMessageOpen, setNewMessageOpen] = useState(false);

  useInboxRealtime({
    userId: user?.id,
    enabled: Boolean(user?.id),
  });

  const inboxQuery = useInfiniteQuery({
    queryKey: messagingKeys.inbox(),
    enabled: Boolean(user?.id),
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      messagingService.getConversationsInbox({
        limit: INBOX_PAGE_SIZE,
        cursorUpdatedAt: pageParam?.cursorUpdatedAt ?? null,
        cursorId: pageParam?.cursorId ?? null,
      }),
    getNextPageParam: (lastPage) =>
      lastPage?.hasMore ? lastPage.nextCursor : undefined,
  });

  const conversations = (inboxQuery.data?.pages ?? []).flatMap(
    (page) => page?.items ?? []
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)]">Messages</h1>
          <p className="text-xs text-[var(--text-muted)]">
            Direct 1:1 conversations
          </p>
        </div>
        <button
          type="button"
          onClick={() => setNewMessageOpen(true)}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[var(--accent-primary)] px-3.5 text-xs font-semibold text-white transition hover:bg-[var(--accent-hover)]"
        >
          <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
          <span>New Message</span>
        </button>
      </div>

      {inboxQuery.isLoading && (
        <div className="space-y-2.5" aria-label="Loading conversations">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-3.5"
            >
              <div className="h-12 w-12 shrink-0 animate-pulse rounded-full bg-[var(--bg-primary)]" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[var(--bg-primary)]" />
                <div className="h-3 w-52 animate-pulse rounded bg-[var(--bg-primary)]" />
              </div>
            </div>
          ))}
        </div>
      )}

      {inboxQuery.isError && (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/10 p-5 text-center"
        >
          <p className="text-sm font-medium text-[var(--status-danger)]">
            {inboxQuery.error?.message || 'Unable to load your messages.'}
          </p>
          <button
            type="button"
            onClick={() => inboxQuery.refetch()}
            className="mt-3 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {!inboxQuery.isLoading && !inboxQuery.isError && conversations.length === 0 && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-6 py-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]">
            <MessageCircle className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-3 text-base font-semibold text-[var(--text-primary)]">
            No messages yet
          </h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Start a 1:1 conversation with someone on Infinity.
          </p>
          <button
            type="button"
            onClick={() => setNewMessageOpen(true)}
            className="mt-4 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white hover:bg-[var(--accent-hover)]"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            <span>Send a message</span>
          </button>
        </div>
      )}

      {!inboxQuery.isLoading && !inboxQuery.isError && conversations.length > 0 && (
        <div className="space-y-2">
          {conversations.map((item) => {
            const avatarUrl = profileService.getAvatarUrl(
              item.other_avatar_path,
              item.other_avatar_bucket
            );
            const isDeletedUser = !item.other_user_id;
            const displayName = item.other_full_name || item.other_username || 'Deleted user';
            const initial = (item.other_username?.[0] || 'U').toUpperCase();
            const unread = Number(item.unread_count || 0);
            const timestamp = formatInboxTimestamp(
              item.last_message_at || item.updated_at
            );
            const previewPrefix =
              item.last_sender_id && item.last_sender_id === user?.id ? 'You: ' : '';
            const preview = item.last_message_preview
              ? `${previewPrefix}${item.last_message_preview}`
              : 'Tap to start chatting';

            return (
              <Link
                key={item.conversation_id}
                to={`${ROUTES.MESSAGES}/${encodeURIComponent(item.conversation_id)}`}
                className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3 transition hover:border-[var(--accent-primary)]/40 hover:bg-[var(--bg-secondary)]/80"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {avatarUrl ? (
                    <img
                      src={avatarUrl}
                      alt={isDeletedUser ? 'Deleted user' : item.other_username}
                      loading="lazy"
                      decoding="async"
                      className="h-12 w-12 shrink-0 rounded-full object-cover"
                    />
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)]/15 text-sm font-semibold text-[var(--accent-primary)]">
                      {initial}
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p
                        className={`truncate text-sm ${
                          unread > 0
                            ? 'font-bold text-[var(--text-primary)]'
                            : 'font-semibold text-[var(--text-primary)]'
                        }`}
                      >
                        {displayName}
                      </p>
                      <span className="truncate text-xs text-[var(--text-muted)]">
                        {isDeletedUser ? 'Account deleted' : `@${item.other_username}`}
                      </span>
                    </div>
                    <p
                      className={`mt-0.5 truncate text-xs ${
                        unread > 0
                          ? 'font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {preview}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  {timestamp && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {timestamp}
                    </span>
                  )}
                  {unread > 0 && (
                    <span
                      aria-label={`${unread} unread messages`}
                      className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[var(--accent-primary)] px-1.5 py-0.5 text-[11px] font-bold text-white"
                    >
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </div>
              </Link>
            );
          })}

          {inboxQuery.hasNextPage && (
            <div className="pt-2 text-center">
              <button
                type="button"
                disabled={inboxQuery.isFetchingNextPage}
                onClick={() => inboxQuery.fetchNextPage()}
                className="inline-flex min-h-[40px] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-primary)] disabled:opacity-60"
              >
                {inboxQuery.isFetchingNextPage
                  ? 'Loading older conversations...'
                  : 'Load older conversations'}
              </button>
            </div>
          )}
        </div>
      )}

      <NewMessageModal
        open={newMessageOpen}
        currentUserId={user?.id}
        onClose={() => setNewMessageOpen(false)}
        onConversationReady={(conversationId) => {
          setNewMessageOpen(false);
          navigate(`${ROUTES.MESSAGES}/${encodeURIComponent(conversationId)}`);
        }}
      />
    </div>
  );
}
