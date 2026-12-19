import { useState } from 'react';
import { ConfirmActionDialog } from '../components/ConfirmActionDialog.jsx';
import {
  UserListSkeleton,
  UserRelationshipCard,
} from '../components/UserRelationshipCard.jsx';
import { useBlockedUsers } from '../hooks/useBlockedUsers.js';

/**
 * Displays the user's blocked accounts list and lets them unblock users safely.
 */
export function BlockedUsersPage() {
  const {
    items,
    hasMore,
    isLoading,
    isLoadingMore,
    unblockingUserId,
    error,
    loadMoreError,
    actionError,
    reload,
    loadMore,
    unblock,
  } = useBlockedUsers();
  const [confirmTarget, setConfirmTarget] = useState(null);

  return (
    <section className="space-y-4">
      <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Blocked Users
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Blocked accounts cannot view your profile or follow you, and mutual follows are removed.
        </p>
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
            No blocked accounts
          </p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Accounts you block will appear here so you can manage or unblock them later.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((entry) => (
            <UserRelationshipCard
              key={entry.blockId || entry.profile.id}
              profile={entry.profile}
              action={
                <button
                  type="button"
                  disabled={unblockingUserId === entry.profile.id}
                  onClick={() => setConfirmTarget(entry.profile)}
                  className="min-h-[44px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent-primary)] disabled:opacity-60"
                >
                  {unblockingUserId === entry.profile.id
                    ? 'Unblocking...'
                    : 'Unblock'}
                </button>
              }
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

      <ConfirmActionDialog
        open={Boolean(confirmTarget)}
        title={
          confirmTarget
            ? `Unblock @${confirmTarget.username}?`
            : 'Unblock user?'
        }
        description="They will be able to find your profile and request to follow you again."
        confirmLabel="Unblock"
        confirmTone="primary"
        isBusy={
          Boolean(confirmTarget) && unblockingUserId === confirmTarget.id
        }
        onCancel={() => setConfirmTarget(null)}
        onConfirm={async () => {
          if (!confirmTarget) return;
          const ok = await unblock(confirmTarget.id);
          if (ok) {
            setConfirmTarget(null);
          }
        }}
      />
    </section>
  );
}
