import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Flag,
  Heart,
  MessageCircle,
  Send,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import {
  getPostMediaCacheKey,
  mapPostError,
  postService,
} from '../../../services/postService.js';
import { ReportModal } from '../../reports/ReportModal.jsx';

export function PostCard({
  post,
  mediaUrls,
  currentUserId,
  onLikeToggle,
  onSaveToggle,
  onShareRecorded,
  onDeleted,
  onNotify,
  defaultCommentsOpen = false,
}) {
  const [slideIndex, setSlideIndex] = useState(0);
  const [commentsOpen, setCommentsOpen] = useState(defaultCommentsOpen);
  const [comments, setComments] = useState([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reportTarget, setReportTarget] = useState(null);

  const mediaList = Array.isArray(post.media) ? post.media : [];
  const activeMedia = mediaList[slideIndex] ?? mediaList[0] ?? null;
  const activeImgUrl = activeMedia
    ? mediaUrls.get(
        getPostMediaCacheKey(activeMedia.storage_bucket, activeMedia.object_path)
      )
    : null;
  const isOwner = Boolean(currentUserId && post.user_id === currentUserId);

  useEffect(() => {
    if (!commentsOpen || post.comments_disabled) return;
    let active = true;
    setLoadingComments(true);
    postService
      .getPostComments({ postId: post.id })
      .then((rows) => {
        if (active) setComments(rows);
      })
      .catch((err) => {
        if (active) onNotify?.({ type: 'error', message: mapPostError(err) });
      })
      .finally(() => {
        if (active) setLoadingComments(false);
      });
    return () => {
      active = false;
    };
  }, [commentsOpen, post.id, post.comments_disabled, onNotify]);

  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/post/${post.id}`;
    try {
      const nextShares = await postService.recordShare(post.id);
      onShareRecorded?.(post.id, nextShares);
    } catch {
      // Keep client-side share non-blocking if rate-limited
    }

    try {
      if (navigator.share) {
        await navigator.share({
          title: `Post by @${post.author_username}`,
          text: post.caption || 'View this post on Infinity',
          url: shareUrl,
        });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        onNotify?.({ type: 'success', message: 'Post link copied to clipboard.' });
      }
    } catch {
      // User canceled share sheet
    }
  };

  const handleAddComment = async (event) => {
    event.preventDefault();
    if (!currentUserId || post.comments_disabled) return;
    setSubmittingComment(true);
    try {
      const created = await postService.addPostComment(post.id, commentText);
      setComments((prev) => [
        ...prev,
        { ...created, author_username: 'you' },
      ]);
      setCommentText('');
    } catch (err) {
      onNotify?.({ type: 'error', message: mapPostError(err) });
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleDelete = async () => {
    try {
      await postService.softDeletePost(post);
      setConfirmDelete(false);
      onDeleted?.(post.id);
    } catch (err) {
      onNotify?.({ type: 'error', message: mapPostError(err) });
    }
  };

  return (
    <article className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
      <header className="flex items-center justify-between px-4 py-3">
        <div className="min-w-0">
          <Link
            to={`/u/${post.author_username}`}
            className="text-sm font-semibold text-[var(--text-primary)] hover:underline"
          >
            @{post.author_username}
          </Link>
          {post.location && (
            <p className="truncate text-xs text-[var(--text-secondary)]">
              {post.location}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={`/post/${post.id}`}
            className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            Details
          </Link>
          {isOwner && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete post"
              className="rounded-lg p-1.5 text-red-400 hover:bg-red-500/10"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {activeMedia && (
        <div className="relative aspect-square w-full bg-black">
          {activeImgUrl ? (
            <img
              src={activeImgUrl}
              alt={post.caption || `Post by @${post.author_username}`}
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
              Loading image...
            </div>
          )}
          {mediaList.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                disabled={slideIndex === 0}
                aria-label="Previous image"
                className="absolute top-1/2 left-2 -translate-y-1/2 rounded-full bg-black/60 p-1.5 text-white disabled:opacity-30"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setSlideIndex((i) => Math.min(mediaList.length - 1, i + 1))
                }
                disabled={slideIndex >= mediaList.length - 1}
                aria-label="Next image"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full bg-black/60 p-1.5 text-white disabled:opacity-30"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="absolute right-2 bottom-2 rounded-full bg-black/70 px-2 py-0.5 text-[11px] text-white">
                {slideIndex + 1}/{mediaList.length}
              </span>
            </>
          )}
        </div>
      )}

      <div className="space-y-2 px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => onLikeToggle?.(post)}
              aria-label={post.viewer_has_liked ? 'Unlike post' : 'Like post'}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              <Heart
                className={`h-5 w-5 ${
                  post.viewer_has_liked ? 'fill-rose-500 text-rose-500' : ''
                }`}
                aria-hidden="true"
              />
              <span>{post.likes_count ?? 0}</span>
            </button>

            <button
              type="button"
              onClick={() => setCommentsOpen(true)}
              aria-label="Open post comments"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              <MessageCircle className="h-5 w-5" aria-hidden="true" />
              <span>{post.comments_count ?? 0}</span>
            </button>

            <button
              type="button"
              onClick={handleShare}
              aria-label="Share post"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              <Share2 className="h-5 w-5" aria-hidden="true" />
              <span>{post.shares_count ?? 0}</span>
            </button>
          </div>

          <div className="flex items-center gap-3">
            {!isOwner && currentUserId && (
              <button
                type="button"
                onClick={() =>
                  setReportTarget({
                    targetType: 'post',
                    targetId: post.id,
                    targetLabel: post.author_username ? `@${post.author_username}'s post` : 'post',
                  })
                }
                aria-label="Report post"
                className="text-[var(--text-muted)] transition hover:text-amber-300"
              >
                <Flag className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onSaveToggle?.(post)}
              aria-label={post.viewer_has_saved ? 'Unsave post' : 'Save post'}
              className="text-[var(--text-primary)]"
            >
              <Bookmark
                className={`h-5 w-5 ${post.viewer_has_saved ? 'fill-current' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        {post.caption && (
          <p className="text-sm text-[var(--text-primary)]">
            <span className="mr-1.5 font-semibold">@{post.author_username}</span>
            {post.caption}
          </p>
        )}
      </div>

      {confirmDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete post"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 text-[var(--text-primary)]">
            <h2 className="text-base font-bold">Delete Post?</h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              This removes the post from feeds and profiles.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDelete}
                className="rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {commentsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Post comments"
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 pb-20 md:items-center md:pb-0"
        >
          <div className="flex max-h-[75dvh] w-full max-w-md flex-col rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4 text-[var(--text-primary)] md:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
              <h2 className="text-sm font-semibold">Comments</h2>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                aria-label="Close post comments"
                className="rounded-full p-1 hover:bg-white/10"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="my-3 flex-1 space-y-2.5 overflow-y-auto text-xs">
              {post.comments_disabled ? (
                <p className="py-6 text-center text-[var(--text-secondary)]">
                  Comments are turned off for this post.
                </p>
              ) : loadingComments ? (
                <p className="py-6 text-center text-[var(--text-secondary)]">
                  Loading comments...
                </p>
              ) : comments.length === 0 ? (
                <p className="py-6 text-center text-[var(--text-secondary)]">
                  No comments yet.
                </p>
              ) : (
                comments.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl bg-[var(--bg-primary)] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        @{c.author_username || 'user'}
                      </span>
                      {currentUserId && c.user_id !== currentUserId && (
                        <button
                          type="button"
                          onClick={() =>
                            setReportTarget({
                              targetType: 'comment',
                              targetId: c.id,
                              targetLabel: `@${c.author_username || 'user'}'s comment`,
                            })
                          }
                          aria-label={`Report comment by @${c.author_username || 'user'}`}
                          className="text-[var(--text-muted)] hover:text-amber-300"
                        >
                          <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <p className="mt-0.5 text-[var(--text-primary)]">{c.body}</p>
                  </div>
                ))
              )}
            </div>

            {!post.comments_disabled && (
              <form onSubmit={handleAddComment} className="flex items-center gap-2 pt-2">
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  maxLength={1000}
                  placeholder="Add a comment..."
                  className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={submittingComment || !commentText.trim()}
                  aria-label="Submit post comment"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-primary)] text-white disabled:opacity-50"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      <ReportModal
        open={Boolean(reportTarget)}
        targetType={reportTarget?.targetType}
        targetId={reportTarget?.targetId}
        targetLabel={reportTarget?.targetLabel}
        onClose={() => setReportTarget(null)}
        onSubmitted={() => onNotify?.('Report submitted.')}
      />
    </article>
  );
}
