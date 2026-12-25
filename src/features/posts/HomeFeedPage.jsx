import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ImagePlus, UserPlus } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import {
  getPostMediaUrlsBatch,
  mapPostError,
  postService,
} from '../../services/postService.js';
import { PostCard } from './components/PostCard.jsx';
import { StoriesTray } from '../stories/components/StoriesTray.jsx';

function collectPostMediaTargets(posts) {
  const targets = [];
  for (const post of posts) {
    for (const m of post.media ?? []) {
      if (m.storage_bucket && m.object_path) {
        targets.push({ bucket: m.storage_bucket, path: m.object_path });
      }
      if (m.thumbnail_bucket && m.thumbnail_path) {
        targets.push({ bucket: m.thumbnail_bucket, path: m.thumbnail_path });
      }
    }
  }
  return targets;
}

export function HomeFeedPage() {
  const { user } = useAuth();
  const [posts, setPosts] = useState([]);
  const [suggested, setSuggested] = useState([]);
  const [mediaUrls, setMediaUrls] = useState(() => new Map());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [notice, setNotice] = useState(null);

  const hydrateUrls = useCallback(async (rows) => {
    const targets = collectPostMediaTargets(rows);
    if (targets.length === 0) return;
    const urlMap = await getPostMediaUrlsBatch(targets);
    setMediaUrls((prev) => {
      const next = new Map(prev);
      for (const [k, v] of urlMap.entries()) next.set(k, v);
      return next;
    });
  }, []);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    try {
      const [feedRows, suggestedRows] = await Promise.all([
        postService.getHomeFeed({ limit: 10 }),
        postService.getSuggestedAccounts(5).catch(() => []),
      ]);
      setPosts(feedRows);
      setSuggested(suggestedRows);
      setHasMore(feedRows.length === 10);
      await hydrateUrls(feedRows);
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    } finally {
      setLoading(false);
    }
  }, [hydrateUrls]);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  const handleLoadMore = async () => {
    if (loadingMore || posts.length === 0) return;
    const last = posts[posts.length - 1];
    setLoadingMore(true);
    try {
      const more = await postService.getHomeFeed({
        limit: 10,
        cursorCreatedAt: last.created_at,
        cursorId: last.id,
      });
      setPosts((prev) => [...prev, ...more]);
      setHasMore(more.length === 10);
      await hydrateUrls(more);
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    } finally {
      setLoadingMore(false);
    }
  };

  const handleLikeToggle = async (post) => {
    if (!user?.id) return;
    try {
      const liked = await postService.toggleLike(
        post.id,
        user.id,
        post.viewer_has_liked
      );
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id
            ? {
                ...p,
                viewer_has_liked: liked,
                likes_count: Math.max(0, (p.likes_count ?? 0) + (liked ? 1 : -1)),
              }
            : p
        )
      );
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    }
  };

  const handleSaveToggle = async (post) => {
    if (!user?.id) return;
    try {
      const saved = await postService.toggleSave(
        post.id,
        user.id,
        post.viewer_has_saved
      );
      setPosts((prev) =>
        prev.map((p) =>
          p.id === post.id ? { ...p, viewer_has_saved: saved } : p
        )
      );
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    }
  };

  const handleShareRecorded = (postId, nextCount) => {
    setPosts((prev) =>
      prev.map((p) => (p.id === postId ? { ...p, shares_count: nextCount } : p))
    );
  };

  const handleDeleted = (postId) => {
    setPosts((prev) => prev.filter((p) => p.id !== postId));
    setNotice({ type: 'success', message: 'Post deleted.' });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Infinity Home Feed
        </h1>
        <Link
          to={ROUTES.CREATE_POST}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-semibold text-white"
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          New Post
        </Link>
      </div>

      <StoriesTray />

      {notice && (
        <div
          role="status"
          className={`rounded-xl border px-3 py-2 text-xs ${
            notice.type === 'error'
              ? 'border-red-500/30 bg-red-500/10 text-red-400'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
          }`}
        >
          {notice.message}
        </div>
      )}

      {loading ? (
        <p className="py-10 text-center text-sm text-[var(--text-secondary)]">
          Loading feed...
        </p>
      ) : posts.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center">
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            Your home feed is empty
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Follow people or share your first photo post.
          </p>
          <Link
            to={ROUTES.CREATE_POST}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-semibold text-white"
          >
            Create Photo Post
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          {posts.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              mediaUrls={mediaUrls}
              currentUserId={user?.id ?? null}
              onLikeToggle={handleLikeToggle}
              onSaveToggle={handleSaveToggle}
              onShareRecorded={handleShareRecorded}
              onDeleted={handleDeleted}
              onNotify={setNotice}
            />
          ))}
          {hasMore && (
            <button
              type="button"
              onClick={handleLoadMore}
              disabled={loadingMore}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] py-2.5 text-xs font-semibold text-[var(--text-primary)]"
            >
              {loadingMore ? 'Loading...' : 'Load more posts'}
            </button>
          )}
        </div>
      )}

      {suggested.length > 0 && (
        <section
          aria-label="Suggested accounts"
          className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>Suggested Accounts</span>
          </div>
          <div className="mt-3 space-y-2.5">
            {suggested.map((acc) => (
              <div key={acc.id} className="flex items-center justify-between text-xs">
                <Link
                  to={`/u/${acc.username}`}
                  className="font-semibold text-[var(--text-primary)] hover:underline"
                >
                  @{acc.username}
                </Link>
                <span className="text-[var(--text-secondary)]">
                  {acc.followers_count ?? 0} followers
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
