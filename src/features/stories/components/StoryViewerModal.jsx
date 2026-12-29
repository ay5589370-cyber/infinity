import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Flag, Pause, Play, Trash2, X } from 'lucide-react';
import { storyService } from '../../../services/storyService.js';
import { ReportModal } from '../../reports/ReportModal.jsx';

const REACTIONS = [
  { id: 'heart', label: '❤️' },
  { id: 'fire', label: '🔥' },
  { id: 'laugh', label: '😂' },
  { id: 'wow', label: '😮' },
  { id: 'clap', label: '👏' },
];

export function StoryViewerModal({
  stories,
  initialIndex = 0,
  signedUrls,
  currentUserId,
  onClose,
  onDeleted,
  onReactionChange,
}) {
  const [index, setIndex] = useState(initialIndex);
  const [paused, setPaused] = useState(false);
  const [showViewers, setShowViewers] = useState(false);
  const [viewers, setViewers] = useState([]);
  const [loadingViewers, setLoadingViewers] = useState(false);
  const [error, setError] = useState('');
  const [showReportModal, setShowReportModal] = useState(false);

  const active = stories[index] ?? null;
  const isOwner = Boolean(currentUserId && active?.user_id === currentUserId);
  const mediaUrl = active ? signedUrls.get(active.object_path) : null;

  useEffect(() => {
    if (!active) return;
    storyService.recordView(active.id).catch(() => null);
  }, [active]);

  useEffect(() => {
    if (!active || paused || showViewers) return;
    const ms =
      active.media_type === 'video'
        ? Math.min(30_000, Math.max(5_000, Number(active.duration_seconds || 8) * 1000))
        : 5_000;
    const timer = setTimeout(() => {
      if (index < stories.length - 1) {
        setIndex((i) => i + 1);
      } else {
        onClose?.();
      }
    }, ms);
    return () => clearTimeout(timer);
  }, [active, index, stories.length, paused, showViewers, onClose]);

  if (!active) return null;

  const openViewers = async () => {
    setShowViewers(true);
    setLoadingViewers(true);
    try {
      const list = await storyService.getViewers(active.id);
      setViewers(list);
    } catch (err) {
      setError(err?.message || 'Could not load viewers.');
    } finally {
      setLoadingViewers(false);
    }
  };

  const handleReact = async (reactionId) => {
    try {
      await storyService.setReaction(active.id, reactionId);
      onReactionChange?.(active.id, reactionId);
    } catch (err) {
      setError(err?.message || 'Failed to react.');
    }
  };

  const handleDelete = async () => {
    try {
      await storyService.softDeleteStory(active);
      onDeleted?.(active.id);
      if (stories.length <= 1) onClose?.();
    } catch (err) {
      setError(err?.message || 'Failed to delete story.');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Story viewer"
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/95 p-3 text-white"
    >
      <div
        onMouseDown={() => setPaused(true)}
        onMouseUp={() => setPaused(false)}
        onTouchStart={() => setPaused(true)}
        onTouchEnd={() => setPaused(false)}
        className="relative flex aspect-[9/16] max-h-[90dvh] w-full max-w-sm flex-col justify-between overflow-hidden rounded-2xl bg-[#121215] shadow-2xl"
      >
        <div className="z-20 space-y-2 bg-gradient-to-b from-black/80 to-transparent p-3">
          <div className="flex gap-1">
            {stories.map((s, i) => (
              <div
                key={s.id}
                className={`h-1 flex-1 rounded-full ${
                  i <= index ? 'bg-white' : 'bg-white/30'
                }`}
              />
            ))}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">@{active.username}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? 'Resume story' : 'Pause story'}
                className="rounded-full bg-black/50 p-1.5"
              >
                {paused ? (
                  <Play className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Pause className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              {!isOwner && currentUserId && (
                <button
                  type="button"
                  onClick={() => {
                    setPaused(true);
                    setShowReportModal(true);
                  }}
                  aria-label="Report story"
                  className="rounded-full bg-black/50 p-1.5 text-amber-300"
                >
                  <Flag className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              {isOwner && (
                <button
                  type="button"
                  onClick={handleDelete}
                  aria-label="Delete story"
                  className="rounded-full bg-black/50 p-1.5 text-red-300"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close story viewer"
                className="rounded-full bg-black/50 p-1.5"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <div className="absolute inset-0 flex items-center justify-center bg-black">
          {mediaUrl ? (
            active.media_type === 'video' ? (
              <video
                src={mediaUrl}
                autoPlay
                playsInline
                muted={false}
                className="h-full w-full object-contain"
              />
            ) : (
              <img
                src={mediaUrl}
                alt={active.caption || `Story by @${active.username}`}
                className="h-full w-full object-contain"
              />
            )
          ) : (
            <span className="text-xs text-zinc-400">Loading story...</span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setIndex((i) => Math.max(0, i - 1))}
          disabled={index === 0}
          aria-label="Previous story"
          className="absolute top-1/2 left-2 z-20 -translate-y-1/2 rounded-full bg-black/50 p-1.5 disabled:opacity-20"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() =>
            index < stories.length - 1 ? setIndex((i) => i + 1) : onClose?.()
          }
          aria-label="Next story"
          className="absolute top-1/2 right-2 z-20 -translate-y-1/2 rounded-full bg-black/50 p-1.5"
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="z-20 space-y-2 bg-gradient-to-t from-black/85 to-transparent p-3">
          {error && <p className="text-xs text-red-300">{error}</p>}
          {active.caption && <p className="text-xs text-zinc-100">{active.caption}</p>}

          <div className="flex items-center justify-between">
            {isOwner ? (
              <button
                type="button"
                onClick={openViewers}
                className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-medium"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                {active.views_count ?? 0} views
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                {REACTIONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handleReact(r.id)}
                    aria-label={`React ${r.id}`}
                    className={`rounded-full px-2 py-1 text-sm ${
                      active.viewer_reaction === r.id
                        ? 'bg-[var(--accent-primary)]'
                        : 'bg-white/15 hover:bg-white/25'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {showViewers && (
          <div className="absolute inset-x-0 bottom-0 z-30 max-h-[60%] overflow-y-auto rounded-t-2xl bg-[#18181b] p-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <span className="text-xs font-semibold">Story Viewers</span>
              <button
                type="button"
                onClick={() => setShowViewers(false)}
                aria-label="Close viewers"
                className="text-xs text-zinc-400"
              >
                Done
              </button>
            </div>
            <div className="mt-2 space-y-2 text-xs">
              {loadingViewers ? (
                <p className="text-zinc-400">Loading viewers...</p>
              ) : viewers.length === 0 ? (
                <p className="text-zinc-400">No views yet.</p>
              ) : (
                viewers.map((v) => (
                  <div key={v.viewer_id} className="flex justify-between">
                    <span>@{v.username}</span>
                    <span className="text-zinc-400">{v.reaction || ''}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <ReportModal
        open={showReportModal}
        targetType="story"
        targetId={active.id}
        targetLabel={active.username ? `@${active.username}'s story` : 'story'}
        onClose={() => {
          setShowReportModal(false);
          setPaused(false);
        }}
      />
    </div>
  );
}
