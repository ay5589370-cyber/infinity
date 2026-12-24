import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ImagePlus, Loader2, X } from 'lucide-react';
import { CONTENT_LIMITS, ROUTES } from '../../config/constants.js';
import { useAuth } from '../../core/auth/useAuth.js';
import { mapPostError, postService } from '../../services/postService.js';
import { validatePostImages } from '../../utils/postMediaUtils.js';

export function CreatePostPage() {
  const navigate = useNavigate();
  const { user, profile } = useAuth();

  const [files, setFiles] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [caption, setCaption] = useState('');
  const [location, setLocation] = useState('');
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const urls = files.map((f) => URL.createObjectURL(f));
    setPreviews(urls);
    return () => {
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [files]);

  const handleFileChange = (event) => {
    setError('');
    try {
      const valid = validatePostImages(event.target.files);
      setFiles(valid);
    } catch (err) {
      setFiles([]);
      setError(err.message || 'Invalid image selection.');
    }
  };

  const removeFileAt = (idx) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!user?.id || files.length === 0) return;
    setError('');
    try {
      const created = await postService.createPhotoPost({
        userId: user.id,
        isPrivate: Boolean(profile?.is_private),
        files,
        caption,
        location,
        commentsDisabled,
        onProgress: setProgress,
      });
      if (created?.id) {
        navigate(`/post/${created.id}`);
      } else {
        navigate(ROUTES.HOME);
      }
    } catch (err) {
      setError(mapPostError(err));
    } finally {
      setProgress(null);
    }
  };

  const isBusy = Boolean(progress);

  return (
    <div className="mx-auto max-w-lg px-4 py-6">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 shadow-sm">
        <div className="flex items-center gap-2.5">
          <ImagePlus className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
          <h1 className="text-lg font-bold text-[var(--text-primary)]">New Photo Post</h1>
        </div>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          Up to {CONTENT_LIMITS.MAX_CAROUSEL_PHOTOS} images (JPEG, PNG, WebP · max 30 MiB each)
        </p>

        {error && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-primary)] p-6 text-center hover:border-[var(--accent-primary)]">
            <ImagePlus className="h-7 w-7 text-[var(--accent-primary)]" aria-hidden="true" />
            <span className="mt-2 text-sm font-medium text-[var(--text-primary)]">
              {files.length > 0
                ? `${files.length} image${files.length > 1 ? 's' : ''} selected`
                : 'Choose photos'}
            </span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={handleFileChange}
              disabled={isBusy}
              className="sr-only"
              aria-label="Select post images"
            />
          </label>

          {previews.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {previews.map((src, idx) => (
                <div
                  key={src}
                  className="relative aspect-square overflow-hidden rounded-xl bg-black"
                >
                  <img
                    src={src}
                    alt={`Selected preview ${idx + 1}`}
                    className="h-full w-full object-cover"
                  />
                  {!isBusy && (
                    <button
                      type="button"
                      onClick={() => removeFileAt(idx)}
                      aria-label={`Remove image ${idx + 1}`}
                      className="absolute top-1 right-1 rounded-full bg-black/70 p-1 text-white"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <div>
            <label
              htmlFor="post-caption"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Caption
            </label>
            <textarea
              id="post-caption"
              rows={3}
              maxLength={2200}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              disabled={isBusy}
              placeholder="Write a caption..."
              className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="post-location"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Location (optional)
            </label>
            <input
              id="post-location"
              type="text"
              maxLength={120}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              disabled={isBusy}
              placeholder="Add location"
              className="mt-1 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={commentsDisabled}
              onChange={(e) => setCommentsDisabled(e.target.checked)}
              disabled={isBusy}
              className="h-4 w-4 rounded border-[var(--border-subtle)]"
            />
            Turn off comments
          </label>

          <button
            type="submit"
            disabled={isBusy || files.length === 0}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {progress?.step === 'uploading'
              ? `Uploading image ${progress.index}/${progress.total}...`
              : progress?.step === 'publishing'
                ? 'Publishing post...'
                : 'Publish Post'}
          </button>
        </form>
      </div>
    </div>
  );
}
