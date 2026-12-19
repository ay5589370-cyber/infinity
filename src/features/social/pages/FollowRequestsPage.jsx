import { useState } from 'react';
import { FollowRequestCard } from '../components/FollowRequestCard.jsx';
import { UserListSkeleton } from '../components/UserRelationshipCard.jsx';
import { useFollowRequests } from '../hooks/useFollowRequests.js';

/**
 * Manages incoming and outgoing follow requests for the signed-in user.
 */
export function FollowRequestsPage() {
  const [direction, setDirection] = useState('incoming');
  const {
    items,
    hasMore,
    isLoading,
    isLoadingMore,
    processingId,
    error,
    loadMoreError,
    actionError,
    reload,
    loadMore,
    acceptRequest,
    rejectRequest,
    cancelRequest,
  } = useFollowRequests({ direction });

  const isIncoming = direction === 'incoming';

  return (
    <section className="space-y-4">
      <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Follow Requests
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Review requests from people who want to follow you, or cancel pending requests you sent.
        </p>

        <div className="mt-4 flex gap-2" role="tablist" aria-label="Request direction">
          <button
            type="button"
            role="tab"
            aria-selected={isIncoming}
            onClick={() => setDirection('incoming')}
            className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-semibold transition ${
              isIncoming
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Incoming
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isIncoming}
            onClick={() => setDirection('outgoing')}
            className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-semibold transition ${
              !isIncoming
                ? 'bg-[var(--accent-primary)] text-white'
                : 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Sent
          </button>
        </div>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-4 py-3 text-sm text-[var(--status-danger)]"
        >
          {actionError}
        </div>
      )}

      {isLoading ? (
        <UserListSkeleton count={4} />
      ) : error ? (
        <div className="rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-5 text-center">
          <p className="text-sm text-[var(--status-danger)]">{error}</p>
          <button
            type="button"
            onClick={reload}
            className="mt-3 min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-8 text-center">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            {isIncoming ? 'No pending follow requests' : 'No sent follow requests'}
          </p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {isIncoming
              ? 'When people request to follow your private account, they will appear here.'
              : 'Pending requests you send to private accounts will appear here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((request) => (
            <FollowRequestCard
              key={request.id}
              request={request}
              isProcessing={processingId === request.id}
              onAccept={acceptRequest}
              onReject={rejectRequest}
              onCancel={cancelRequest}
            />
          ))}

          {(hasMore || loadMoreError) && (
            <div className="space-y-2 pt-2 text-center">
              {loadMoreError && (
                <p role="alert" className="text-xs text-[var(--status-danger)]">
                  {loadMoreError}
                </p>
              )}
              {hasMore && (
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={loadMore}
                  className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-5 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition hover:border-[var(--text-secondary)] disabled:opacity-60"
                >
                  {isLoadingMore ? 'Loading more...' : 'Load more'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
