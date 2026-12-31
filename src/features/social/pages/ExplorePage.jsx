import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Film, Grid3X3, Hash, Users } from 'lucide-react';
import { exploreService } from '../../../services/exploreService.js';
import {
  getPostMediaCacheKey,
  getPostMediaUrlsBatch,
} from '../../../services/postService.js';
import {
  getSignedUrlCacheKey,
  getSignedUrlsBatch,
} from '../../../services/reelService.js';
import { FollowButton } from '../components/FollowButton.jsx';
import {
  UserListSkeleton,
  UserRelationshipCard,
} from '../components/UserRelationshipCard.jsx';
import { useProfileSearch } from '../hooks/useProfileSearch.js';

const TABS = [
  { id: 'accounts', label: 'Accounts', icon: Users },
  { id: 'posts', label: 'Posts', icon: Grid3X3 },
  { id: 'reels', label: 'Reels', icon: Film },
  { id: 'hashtags', label: 'Hashtags', icon: Hash },
];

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

  const [activeTab, setActiveTab] = useState('accounts');
  const [selectedTag, setSelectedTag] = useState(null);
  const [hashtags, setHashtags] = useState([]);
  const [posts, setPosts] = useState([]);
  const [reels, setReels] = useState([]);
  const [urlMap, setUrlMap] = useState(() => new Map());
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverError, setDiscoverError] = useState('');

  const loadDiscovery = useCallback(async () => {
    if (activeTab === 'accounts') return;
    setDiscoverLoading(true);
    setDiscoverError('');
    try {
      if (activeTab === 'hashtags') {
        const rows = await exploreService.searchHashtags(trimmedQuery, 20);
        setHashtags(rows);
      } else if (activeTab === 'posts') {
        const rows = await exploreService.getExplorePosts({
          tag: selectedTag,
          limit: 18,
        });
        setPosts(rows);
        const targets = rows
          .map((p) => {
            const m = p.media?.[0];
            return m
              ? {
                  bucket: m.thumbnail_bucket || m.storage_bucket,
                  path: m.thumbnail_path || m.object_path,
                }
              : null;
          })
          .filter((t) => t?.bucket && t?.path);
        if (targets.length > 0) {
          setUrlMap(await getPostMediaUrlsBatch(targets));
        }
      } else if (activeTab === 'reels') {
        const rows = await exploreService.getExploreReels({
          tag: selectedTag,
          limit: 18,
        });
        setReels(rows);
        const targets = rows
          .filter((r) => r.thumbnail_bucket && r.thumbnail_path)
          .map((r) => ({ bucket: r.thumbnail_bucket, path: r.thumbnail_path }));
        if (targets.length > 0) {
          setUrlMap(await getSignedUrlsBatch(targets));
        }
      }
    } catch (err) {
      setDiscoverError(err?.message || 'Could not load discovery items.');
    } finally {
      setDiscoverLoading(false);
    }
  }, [activeTab, selectedTag, trimmedQuery]);

  useEffect(() => {
    loadDiscovery();
  }, [loadDiscovery]);

  return (
    <section className="space-y-4">
      <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Explore &amp; Search
        </h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Discover active accounts, hashtags, popular posts, and trending reels.
        </p>

        <div className="relative mt-4 flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by username, name, or #hashtag..."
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

        <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Explore sections">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                  active
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'bg-[var(--bg-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {selectedTag && (
          <div className="mt-3 flex items-center gap-2 text-xs">
            <span className="rounded-full bg-[var(--accent-primary)]/15 px-2.5 py-1 font-semibold text-[var(--accent-primary)]">
              #{selectedTag}
            </span>
            <button
              type="button"
              onClick={() => setSelectedTag(null)}
              className="text-[var(--text-secondary)] hover:underline"
            >
              Clear tag
            </button>
          </div>
        )}
      </header>

      {activeTab === 'accounts' && (
        <>
          {!trimmedQuery ? (
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
              <p className="text-base font-semibold text-[var(--text-primary)]">
                Search people on Infinity
              </p>
              <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                Type a username or display name above, or switch tabs to explore Posts, Reels, and Hashtags.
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
              {items.map((account) => (
                <UserRelationshipCard
                  key={account.id}
                  profile={account}
                  action={
                    <FollowButton
                      targetUserId={account.id}
                      isPrivate={Boolean(account.is_private)}
                    />
                  }
                />
              ))}
              {loadMoreError && (
                <p className="text-center text-xs text-[var(--status-danger)]">
                  {loadMoreError}
                </p>
              )}
              {hasMore && (
                <button
                  type="button"
                  onClick={loadMore}
                  disabled={isLoadingMore}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] py-2.5 text-xs font-semibold text-[var(--text-primary)]"
                >
                  {isLoadingMore ? 'Loading...' : 'Load more'}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {activeTab !== 'accounts' && (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
          {discoverLoading ? (
            <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
              Loading {activeTab}...
            </p>
          ) : discoverError ? (
            <p className="py-8 text-center text-xs text-red-400">{discoverError}</p>
          ) : activeTab === 'hashtags' ? (
            hashtags.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                No hashtags found.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {hashtags.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => {
                      setSelectedTag(h.tag);
                      setActiveTab('posts');
                    }}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)]"
                  >
                    #{h.tag} · {h.usage_count}
                  </button>
                ))}
              </div>
            )
          ) : activeTab === 'posts' ? (
            posts.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
                No public posts found.
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-1">
                {posts.map((p) => {
                  const m = p.media?.[0];
                  const bucket = m?.thumbnail_bucket || m?.storage_bucket;
                  const path = m?.thumbnail_path || m?.object_path;
                  const src = bucket && path ? urlMap.get(getPostMediaCacheKey(bucket, path)) : null;
                  return (
                    <Link
                      key={p.id}
                      to={`/post/${p.id}`}
                      aria-label={p.caption || `Post by @${p.author_username}`}
                      className="aspect-square overflow-hidden bg-black/40"
                    >
                      {src ? (
                        <img
                          src={src}
                          alt={p.caption || 'Explore post'}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-[var(--text-secondary)]">
                          <Grid3X3 className="h-5 w-5" aria-hidden="true" />
                        </div>
                      )}
                    </Link>
                  );
                })}
              </div>
            )
          ) : reels.length === 0 ? (
            <p className="py-8 text-center text-xs text-[var(--text-secondary)]">
              No public reels found.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-1">
              {reels.map((r) => {
                const src =
                  r.thumbnail_bucket && r.thumbnail_path
                    ? urlMap.get(getSignedUrlCacheKey(r.thumbnail_bucket, r.thumbnail_path))
                    : null;
                return (
                  <Link
                    key={r.id}
                    to={`/reels/${r.id}`}
                    aria-label={r.caption || `Reel by @${r.author_username}`}
                    className="relative aspect-[9/16] overflow-hidden bg-black/40"
                  >
                    {src ? (
                      <img
                        src={src}
                        alt={r.caption || 'Explore reel'}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-[var(--text-secondary)]">
                        <Film className="h-5 w-5" aria-hidden="true" />
                      </div>
                    )}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
