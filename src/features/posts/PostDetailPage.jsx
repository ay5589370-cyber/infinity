import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import {
  getPostMediaUrlsBatch,
  mapPostError,
  postService,
} from '../../services/postService.js';
import { PostCard } from './components/PostCard.jsx';

export function PostDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [post, setPost] = useState(null);
  const [mediaUrls, setMediaUrls] = useState(() => new Map());
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(null);

  const loadPost = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const row = await postService.getPostDetail(id);
      setPost(row);
      if (row?.media?.length) {
        const targets = row.media.flatMap((m) => [
          m.storage_bucket && m.object_path
            ? { bucket: m.storage_bucket, path: m.object_path }
            : null,
          m.thumbnail_bucket && m.thumbnail_path
            ? { bucket: m.thumbnail_bucket, path: m.thumbnail_path }
            : null,
        ]).filter(Boolean);
        if (targets.length > 0) {
          const urls = await getPostMediaUrlsBatch(targets);
          setMediaUrls(urls);
        }
      }
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadPost();
  }, [loadPost]);

  const handleLikeToggle = async (target) => {
    if (!user?.id) return;
    try {
      const liked = await postService.toggleLike(
        target.id,
        user.id,
        target.viewer_has_liked
      );
      setPost((prev) =>
        prev
          ? {
              ...prev,
              viewer_has_liked: liked,
              likes_count: Math.max(0, (prev.likes_count ?? 0) + (liked ? 1 : -1)),
            }
          : prev
      );
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    }
  };

  const handleSaveToggle = async (target) => {
    if (!user?.id) return;
    try {
      const saved = await postService.toggleSave(
        target.id,
        user.id,
        target.viewer_has_saved
      );
      setPost((prev) =>
        prev ? { ...prev, viewer_has_saved: saved } : prev
      );
    } catch (err) {
      setNotice({ type: 'error', message: mapPostError(err) });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Link
          to={ROUTES.HOME}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Home
        </Link>
        <h1 className="text-base font-bold text-[var(--text-primary)]">
          Post Detail
        </h1>
      </div>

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
          Loading post...
        </p>
      ) : !post ? (
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 text-center text-sm text-[var(--text-secondary)]">
          Post not found or unavailable.
        </div>
      ) : (
        <PostCard
          post={post}
          mediaUrls={mediaUrls}
          currentUserId={user?.id ?? null}
          onLikeToggle={handleLikeToggle}
          onSaveToggle={handleSaveToggle}
          onShareRecorded={(_, nextCount) =>
            setPost((prev) => (prev ? { ...prev, shares_count: nextCount } : prev))
          }
          onDeleted={() => navigate(ROUTES.HOME)}
          onNotify={setNotice}
        />
      )}
    </div>
  );
}
