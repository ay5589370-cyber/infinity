import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { ROUTES } from '../../../config/constants.js';
import { useAuth } from '../../../core/auth/useAuth.js';
import {
  getStorySignedUrls,
  storyService,
} from '../../../services/storyService.js';
import { StoryViewerModal } from './StoryViewerModal.jsx';

export function StoriesTray() {
  const { user } = useAuth();
  const [stories, setStories] = useState([]);
  const [signedUrls, setSignedUrls] = useState(() => new Map());
  const [viewerIndex, setViewerIndex] = useState(null);

  const loadTray = useCallback(async () => {
    try {
      const rows = await storyService.getStoryTray();
      setStories(rows);
      const paths = rows.flatMap((s) => [s.object_path, s.thumbnail_path]).filter(Boolean);
      if (paths.length > 0) {
        const urls = await getStorySignedUrls(paths);
        setSignedUrls(urls);
      }
    } catch {
      // Non-blocking on Home Feed
    }
  }, []);

  useEffect(() => {
    loadTray();
  }, [loadTray]);

  return (
    <section
      aria-label="Stories tray"
      className="flex items-center gap-3 overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-4 py-3"
    >
      <Link
        to={ROUTES.CREATE_STORY}
        className="flex shrink-0 flex-col items-center gap-1.5 text-center"
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-[var(--accent-primary)] bg-[var(--bg-primary)] text-[var(--accent-primary)]">
          <Plus className="h-5 w-5" aria-hidden="true" />
        </div>
        <span className="max-w-[64px] truncate text-[11px] font-medium text-[var(--text-secondary)]">
          Your Story
        </span>
      </Link>

      {stories.map((story, idx) => (
        <button
          key={story.id}
          type="button"
          onClick={() => setViewerIndex(idx)}
          className="flex shrink-0 flex-col items-center gap-1.5 text-center"
        >
          <div
            className={`flex h-14 w-14 items-center justify-center rounded-full p-0.5 ${
              story.viewer_has_seen
                ? 'bg-[var(--border-subtle)]'
                : 'bg-gradient-to-tr from-[var(--accent-primary)] to-pink-500'
            }`}
          >
            <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-[var(--bg-primary)] text-xs font-bold text-[var(--text-primary)]">
              {(story.username || 'U').charAt(0).toUpperCase()}
            </div>
          </div>
          <span className="max-w-[64px] truncate text-[11px] text-[var(--text-primary)]">
            @{story.username}
          </span>
        </button>
      ))}

      {viewerIndex !== null && (
        <StoryViewerModal
          stories={stories}
          initialIndex={viewerIndex}
          signedUrls={signedUrls}
          currentUserId={user?.id ?? null}
          onClose={() => setViewerIndex(null)}
          onDeleted={(deletedId) =>
            setStories((prev) => prev.filter((s) => s.id !== deletedId))
          }
          onReactionChange={(storyId, reaction) =>
            setStories((prev) =>
              prev.map((s) =>
                s.id === storyId ? { ...s, viewer_reaction: reaction } : s
              )
            )
          }
        />
      )}
    </section>
  );
}
