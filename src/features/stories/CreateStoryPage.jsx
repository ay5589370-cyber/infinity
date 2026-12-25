import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, Sparkles, Upload } from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import {
  STORY_MAX_VIDEO_SECONDS,
  storyService,
  validateStoryFile,
} from '../../services/storyService.js';

export function CreateStoryPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [durationSeconds, setDurationSeconds] = useState(null);
  const [caption, setCaption] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const handleFileChange = (event) => {
    const picked = event.target.files?.[0];
    setError('');
    if (!picked) return;
    try {
      validateStoryFile(picked);
      setFile(picked);
      setDurationSeconds(picked.type.startsWith('video/') ? 10 : null);
    } catch (err) {
      setFile(null);
      setError(err.message || 'Invalid story file.');
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!user?.id || !file) return;
    setSubmitting(true);
    setError('');
    try {
      await storyService.createStory({
        userId: user.id,
        file,
        durationSeconds,
        caption,
      });
      navigate(ROUTES.HOME);
    } catch (err) {
      setError(err?.message || 'Could not publish story.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg px-4 py-6 text-white">
      <div className="rounded-2xl border border-white/15 bg-[#121215] p-5 shadow-xl">
        <div className="flex items-center gap-2.5">
          <Sparkles className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
          <h1 className="text-lg font-bold">New Story</h1>
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          Photo or video (max {STORY_MAX_VIDEO_SECONDS}s, max 20 MiB) · visible for 24h
        </p>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-200"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-white/25 bg-black/40 p-6 text-center hover:border-[var(--accent-primary)]">
            <Upload className="h-7 w-7 text-[var(--accent-primary)]" aria-hidden="true" />
            <span className="mt-2 text-sm font-medium">
              {file ? file.name : 'Choose Story photo or video'}
            </span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
              onChange={handleFileChange}
              disabled={submitting}
              className="sr-only"
              aria-label="Select Story media file"
            />
          </label>

          {previewUrl &&
            (file?.type.startsWith('video/') ? (
              <video
                src={previewUrl}
                controls
                muted
                playsInline
                onLoadedMetadata={(e) => {
                  const d = Number(e.currentTarget.duration);
                  if (Number.isFinite(d) && d > 0) {
                    setDurationSeconds(Math.min(STORY_MAX_VIDEO_SECONDS, Number(d.toFixed(2))));
                  }
                }}
                className="max-h-72 w-full rounded-xl bg-black object-contain"
              />
            ) : (
              <img
                src={previewUrl}
                alt="Story preview"
                className="max-h-72 w-full rounded-xl bg-black object-contain"
              />
            ))}

          <div>
            <label htmlFor="story-caption" className="block text-xs font-medium text-zinc-300">
              Caption (optional)
            </label>
            <input
              id="story-caption"
              type="text"
              maxLength={500}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              disabled={submitting}
              placeholder="Add a caption..."
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-sm text-white focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={!file || submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {submitting ? 'Publishing Story...' : 'Share Story'}
          </button>
        </form>
      </div>
    </div>
  );
}
