import { FollowButton } from '../components/FollowButton.jsx';
import {
  UserListSkeleton,
  UserRelationshipCard,
} from '../components/UserRelationshipCard.jsx';
import { useProfileSearch } from '../hooks/useProfileSearch.js';

/**
 * Explore page providing Phase 3 debounced, paginated active user profile search.
 */
export function ExplorePage() {
  const {
    query,
    trimmedQuery,
    setQuery,
    items,
    hasMore,
    hasSearched,
    isLoading,
    isLoadingMore,
    error,
    loadMoreError,
    loadMore,
    retry,
    clear,
  } = useProfileSearch();

  return (
    <section className="space-y-4">
      <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Explore &amp; Search
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Find active Infinity accounts by username or display name.
        </p>

        <div className="relative mt-4 flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by username or name..."
            aria-label="Search accounts"
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-primary)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={clear}
              className="min-h-[44px] shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Clear
            </button>
          )}
        </div>
      </header>

      {!trimmedQuery ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            Search people on Infinity
          </p>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            Start typing a username or full name above. Hashtag search and trending posts grid arrive in Phase 7.
          </p>
        </div>
      ) : isLoading ? (
        <UserListSkeleton count={4} />
      ) : error ? (
        <div className="rounded-2xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 p-5 text-center">
          <p className="text-sm text-[var(--status-danger)]">{error}</p>
          <button
            type="button"
            onClick={retry}
            className="mt-3 min-h-[44px] rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : hasSearched && items.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-8 text-center">
          <p className="text-base font-semibold text-[var(--text-primary)]">
            No accounts found
          </p>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            No active profiles matched &ldquo;{trimmedQuery}&rdquo;.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((profile) => (
            <UserRelationshipCard
              key={profile.id}
              profile={profile}
              action={<FollowButton targetProfile={profile} size="sm" />}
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
