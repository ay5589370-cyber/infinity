import { useEffect, useState } from 'react';
import {
  Bookmark,
  Flag,
  Heart,
  MessageCircle,
  Send,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { mapReelError, reelService } from '../../../services/reelService.js';
import { ReportModal } from '../../reports/ReportModal.jsx';

export function ReelActionsDrawer({
  reel,
  currentUserId,
  onLikeToggle,
  onSaveToggle,
  onDeleted,
  onNotify,
}) {
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);

  const isOwner = Boolean(currentUserId && reel.user_id === currentUserId);

  useEffect(() => {
    if (!commentsOpen || reel.comments_disabled) return;
    let active = true;
    setLoadingComments(true);
    reelService
      .listComments(reel.id)
      .then((rows) => {
        if (active) setComments(rows);
      })
      .catch((err) => {
        if (active) onNotify?.({ type: 'error', message: mapReelError(err) });
      })
      .finally(() => {
        if (active) setLoadingComments(false);
      });
    return () => {
      active = false;
    };
  }, [commentsOpen, reel.id, reel.comments_disabled, onNotify]);

  const handleShare = async () => {
    const shareUrl = `${window.location.origin}/reels/${reel.id}`;
    try {
      if (navigator.share) {
        await navigator.share({
          title: `Reel by @${reel.username}`,
          text: reel.caption || 'Watch this Reel on Infinity',
          url: shareUrl,
        });
        return;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        onNotify?.({ type: 'success', message: 'Reel link copied to clipboard.' });
      }
    } catch {
      // User dismissed share sheet or clipboard unavailable
    }
  };

  const handleAddComment = async (event) => {
    event.preventDefault();
    if (!currentUserId || reel.comments_disabled) return;
    setSubmittingComment(true);
    try {
      const created = await reelService.addComment(reel.id, currentUserId, commentText);
      setComments((prev) => [created, ...prev]);
      setCommentText('');
    } catch (err) {
      onNotify?.({ type: 'error', message: mapReelError(err) });
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleDelete = async () => {
    try {
      await reelService.softDeleteReel(reel);
      setConfirmDelete(false);
      onDeleted?.(reel.id);
    } catch (err) {
      onNotify?.({ type: 'error', message: mapReelError(err) });
    }
  };

  return (
    <>
      <div className="flex flex-col items-center gap-4 text-white">
        <button
          type="button"
          onClick={() => onLikeToggle?.(reel)}
          aria-label={reel.viewer_has_liked ? 'Unlike Reel' : 'Like Reel'}
          className="flex flex-col items-center gap-1"
        >
          <Heart
            className={`h-7 w-7 ${
              reel.viewer_has_liked ? 'fill-rose-500 text-rose-500' : 'text-white'
            }`}
            aria-hidden="true"
          />
          <span className="text-xs font-medium">{reel.likes_count ?? 0}</span>
        </button>

        <button
          type="button"
          onClick={() => setCommentsOpen(true)}
          aria-label="Open comments"
          className="flex flex-col items-center gap-1"
        >
          <MessageCircle className="h-7 w-7" aria-hidden="true" />
          <span className="text-xs font-medium">{reel.comments_count ?? 0}</span>
        </button>

        <button
          type="button"
          onClick={() => onSaveToggle?.(reel)}
          aria-label={reel.viewer_has_saved ? 'Remove saved Reel' : 'Save Reel'}
          className="flex flex-col items-center gap-1"
        >
          <Bookmark
            className={`h-7 w-7 ${
              reel.viewer_has_saved ? 'fill-white text-white' : 'text-white'
            }`}
            aria-hidden="true"
          />
          <span className="text-xs font-medium">{reel.saves_count ?? 0}</span>
        </button>

        <button
          type="button"
          onClick={handleShare}
          aria-label="Share Reel"
          className="flex flex-col items-center gap-1"
        >
          <Share2 className="h-7 w-7" aria-hidden="true" />
          <span className="text-xs font-medium">Share</span>
        </button>

        {!isOwner && currentUserId && (
          <button
            type="button"
            onClick={() => setShowReportModal(true)}
            aria-label="Report Reel"
            className="flex flex-col items-center gap-1 text-white/80 hover:text-amber-300"
          >
            <Flag className="h-6 w-6" aria-hidden="true" />
            <span className="text-xs font-medium">Report</span>
          </button>
        )}

        {isOwner && (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            aria-label="Delete Reel"
            className="flex flex-col items-center gap-1 text-red-300 hover:text-red-200"
          >
            <Trash2 className="h-6 w-6" aria-hidden="true" />
          </button>
        )}
      </div>

      {confirmDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm delete Reel"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#18181b] p-5 text-white">
            <h2 className="text-base font-bold">Delete Reel?</h2>
            <p className="mt-1 text-xs text-zinc-300">
              This removes the Reel and schedules its video and thumbnail for deletion.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-xl border border-white/20 px-3.5 py-2 text-xs font-medium"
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
          aria-label="Reel comments"
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 pb-20 md:items-center md:pb-0"
        >
          <div className="flex max-h-[75dvh] w-full max-w-md flex-col rounded-t-2xl border border-white/15 bg-[#18181b] p-4 text-white md:rounded-2xl">
            <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
              <h2 className="text-sm font-semibold">Comments</h2>
              <button
                type="button"
                onClick={() => setCommentsOpen(false)}
                aria-label="Close comments"
                className="rounded-full p-1 hover:bg-white/10"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="my-3 flex-1 space-y-2.5 overflow-y-auto text-xs">
              {reel.comments_disabled ? (
                <p className="py-6 text-center text-zinc-400">
                  Comments are turned off for this Reel.
                </p>
              ) : loadingComments ? (
                <p className="py-6 text-center text-zinc-400">Loading comments...</p>
              ) : comments.length === 0 ? (
                <p className="py-6 text-center text-zinc-400">No comments yet.</p>
              ) : (
                comments.map((c) => (
                  <div key={c.id} className="rounded-xl bg-black/40 p-2.5">
                    <span className="font-semibold text-zinc-200">
                      @{c.profiles?.username || 'user'}
                    </span>
                    <p className="mt-0.5 text-zinc-100">{c.body}</p>
                  </div>
                ))
              )}
            </div>

            {!reel.comments_disabled && (
              <form onSubmit={handleAddComment} className="flex items-center gap-2 pt-2">
                <input
                  type="text"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  maxLength={1000}
                  placeholder="Add a comment..."
                  className="flex-1 rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={submittingComment || !commentText.trim()}
                  aria-label="Post comment"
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
        open={showReportModal}
        targetType="reel"
        targetId={reel.id}
        targetLabel={reel.author_username ? `@${reel.author_username}'s reel` : 'reel'}
        onClose={() => setShowReportModal(false)}
        onSubmitted={() => onNotify?.('Report submitted.')}
      />
    </>
  );
}
