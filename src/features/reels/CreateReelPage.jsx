import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Film, Loader2, Upload, XCircle } from 'lucide-react';
import { CONTENT_LIMITS, ROUTES } from '../../config/constants.js';
import { mapReelError, reelService } from '../../services/reelService.js';
import {
  captureAndCompressThumbnail,
  probeVideoMetadata,
} from '../../utils/reelMediaUtils.js';
import { ReelToast } from './components/ReelToast.jsx';

export function CreateReelPage() {
  const navigate = useNavigate();
  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [meta, setMeta] = useState(null);
  const [thumbBlob, setThumbBlob] = useState(null);
  const [caption, setCaption] = useState('');
  const [audioTitle, setAudioTitle] = useState('Original Audio');
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const [stage, setStage] = useState('idle');
  const [progress, setProgress] = useState(0);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [canRetryVerify, setCanRetryVerify] = useState(false);
  const [toast, setToast] = useState(null);

  const resetLocalState = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFile(null);
    setPreviewUrl(null);
    setMeta(null);
    setThumbBlob(null);
    setStage('idle');
    setProgress(0);
    setActiveSessionId(null);
    setIdempotencyKey(null);
    setCanRetryVerify(false);
  };

  const handleFileChange = async (event) => {
    const selected = event.target.files?.[0];
    setErrorMsg(null);
    setCanRetryVerify(false);
    if (!selected) return;

    try {
      const probed = await probeVideoMetadata(selected);
      const thumb = await captureAndCompressThumbnail(selected, probed.durationSeconds);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setFile(selected);
      setPreviewUrl(URL.createObjectURL(selected));
      setMeta(probed);
      setThumbBlob(thumb);
      setIdempotencyKey(crypto.randomUUID());
    } catch (err) {
      resetLocalState();
      setErrorMsg(mapReelError(err));
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!file || !meta || !thumbBlob) return;
    setErrorMsg(null);
    setCanRetryVerify(false);

    try {
      await reelService.uploadAndPublishReel({
        file,
        thumbnailBlob: thumbBlob,
        durationSeconds: meta.durationSeconds,
        caption: caption.trim(),
        audioTitle: audioTitle.trim() || 'Original Audio',
        commentsDisabled,
        idempotencyKey,
        onStageChange: setStage,
        onProgress: setProgress,
        onSessionCreated: (s) => setActiveSessionId(s.id),
      });
      setToast({ type: 'success', message: 'Reel published successfully!' });
      resetLocalState();
      navigate(ROUTES.REELS);
    } catch (err) {
      const status = Number(err?.status ?? 0);
      const friendly = mapReelError(err);
      setErrorMsg(friendly);
      setToast({ type: 'error', message: friendly });
      if (status === 422) {
        // Session was released/cleaned up automatically; reset local state so user isn't blocked
        resetLocalState();
      } else if (status === 503) {
        setStage('error');
        setCanRetryVerify(true);
      } else {
        setStage('error');
      }
    }
  };

  const handleCancel = async () => {
    if (activeSessionId) {
      await reelService.releaseAndCleanupSession(activeSessionId).catch(() => null);
    }
    resetLocalState();
    setToast({ type: 'success', message: 'Upload canceled and cleaned up.' });
  };

  const isBusy =
    stage === 'reserving' ||
    stage === 'uploading_thumbnail' ||
    stage === 'uploading_video' ||
    stage === 'verifying';

  return (
    <div className="mx-auto max-w-lg px-4 py-6 text-white">
      <ReelToast toast={toast} onDismiss={() => setToast(null)} />

      <div className="rounded-2xl border border-white/15 bg-[#121215] p-5 shadow-xl">
        <div className="flex items-center gap-2.5">
          <Film className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
          <h1 className="text-lg font-bold">New Reel</h1>
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          MP4 or WebM · max {CONTENT_LIMITS.MAX_REEL_SECONDS}s · max {CONTENT_LIMITS.MAX_REEL_MB} MiB
        </p>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-white/25 bg-black/40 p-6 text-center hover:border-[var(--accent-primary)]">
            <Upload className="h-7 w-7 text-[var(--accent-primary)]" aria-hidden="true" />
            <span className="mt-2 text-sm font-medium">
              {file ? file.name : 'Choose MP4 or WebM video'}
            </span>
            {meta && (
              <span className="mt-1 text-xs text-zinc-400">
                {meta.durationSeconds}s · {meta.width}x{meta.height} ·{' '}
                {(file.size / (1024 * 1024)).toFixed(2)} MiB
                {file.size > CONTENT_LIMITS.TUS_THRESHOLD_BYTES ? ' (Resumable TUS)' : ''}
              </span>
            )}
            <input
              type="file"
              accept="video/mp4,video/webm"
              onChange={handleFileChange}
              disabled={isBusy}
              className="sr-only"
              aria-label="Select Reel video file"
            />
          </label>

          {previewUrl && (
            <video
              src={previewUrl}
              controls
              muted
              playsInline
              className="max-h-72 w-full rounded-xl bg-black object-contain"
            />
          )}

          <div>
            <label htmlFor="reel-caption" className="block text-xs font-medium text-zinc-300">
              Caption
            </label>
            <textarea
              id="reel-caption"
              rows={3}
              maxLength={2200}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              disabled={isBusy}
              placeholder="Write a caption..."
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="reel-audio" className="block text-xs font-medium text-zinc-300">
              Audio Title
            </label>
            <input
              id="reel-audio"
              type="text"
              maxLength={120}
              value={audioTitle}
              onChange={(e) => setAudioTitle(e.target.value)}
              disabled={isBusy}
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-sm text-white focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <input
              type="checkbox"
              checked={commentsDisabled}
              onChange={(e) => setCommentsDisabled(e.target.checked)}
              disabled={isBusy}
              className="h-4 w-4 rounded border-white/25 bg-black"
            />
            Turn off comments
          </label>

          {isBusy && (
            <div className="space-y-1.5 rounded-xl bg-black/50 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-medium">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {stage === 'reserving' && 'Reserving quota...'}
                  {stage === 'uploading_thumbnail' && 'Uploading thumbnail...'}
                  {stage === 'uploading_video' && `Uploading video (${progress}%)...`}
                  {stage === 'verifying' && 'Verifying & publishing...'}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-[var(--accent-primary)] transition-all"
                  style={{ width: `${stage === 'uploading_video' ? progress : 100}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/60 p-3 text-xs text-red-200"
            >
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={!file || !meta || !thumbBlob || isBusy}
              className="flex-1 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {canRetryVerify ? 'Retry Publish' : 'Publish Reel'}
            </button>

            {(file || activeSessionId) && (
              <button
                type="button"
                onClick={handleCancel}
                disabled={stage === 'verifying'}
                className="rounded-xl border border-white/20 px-4 py-2.5 text-sm font-medium text-zinc-200 hover:bg-white/10 disabled:opacity-50"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
