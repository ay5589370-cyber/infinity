import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Film, Loader2, Music, XCircle } from 'lucide-react';
import { CONTENT_LIMITS, ROUTES } from '../../config/constants.js';
import {
  DEFAULT_EDIT_STATE,
  exportEditedReel,
} from '../../platform/videoEditorAdapter.js';
import {
  attachVideoAudioSync,
  audioService,
  createWebAudioMixer,
} from '../../services/audioService.js';
import { mapReelError, reelService } from '../../services/reelService.js';
import {
  captureAndCompressThumbnail,
  probeVideoMetadata,
} from '../../utils/reelMediaUtils.js';
import { AudioPickerModal } from './components/AudioPickerModal.jsx';
import { ReelCaptureStage } from './components/ReelCaptureStage.jsx';
import { ReelEditorStage } from './components/ReelEditorStage.jsx';
import { ReelToast } from './components/ReelToast.jsx';

export function CreateReelPage() {
  const navigate = useNavigate();

  // 4-stage flow: 'capture' -> 'edit' -> 'preview' -> 'publish'
  const [flowStep, setFlowStep] = useState('capture');
  const [sourceFile, setSourceFile] = useState(null);
  const [sourceMeta, setSourceMeta] = useState(null);
  const [editState, setEditState] = useState(DEFAULT_EDIT_STATE);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStrategyInfo, setExportStrategyInfo] = useState(null);

  const [file, setFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [meta, setMeta] = useState(null);
  const [thumbBlob, setThumbBlob] = useState(null);
  const [caption, setCaption] = useState('');
  const [audioPickerOpen, setAudioPickerOpen] = useState(false);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(null);
  const [audioVolumes, setAudioVolumes] = useState({ videoVolume: 1, musicVolume: 0.7 });
  const effectiveAudioTitle = selectedAudioTrack
    ? `${selectedAudioTrack.title} · ${selectedAudioTrack.artist}`
    : 'Original Audio';
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const [stage, setStage] = useState('idle');
  const [progress, setProgress] = useState(0);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [idempotencyKey, setIdempotencyKey] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [canRetryVerify, setCanRetryVerify] = useState(false);
  const [toast, setToast] = useState(null);
  const previewVideoRef = useRef(null);
  const previewAudioRef = useRef(null);
  const previewMixerRef = useRef(null);
  const syncCleanupRef = useRef(null);

  useEffect(() => {
    const videoEl = previewVideoRef.current;
    if (!videoEl) return;
    const vol = Math.min(1, Math.max(0, Number(audioVolumes.videoVolume ?? 1)));
    videoEl.muted = vol === 0;
    if (!previewMixerRef.current?.supported) {
      videoEl.volume = vol;
    } else {
      previewMixerRef.current.setVideoGain(vol);
    }
    if (previewAudioRef.current) {
      const mVol = Math.min(1, Math.max(0, Number(audioVolumes.musicVolume ?? 0.7)));
      if (previewMixerRef.current?.supported) {
        previewMixerRef.current.setMusicGain(mVol);
      } else {
        previewAudioRef.current.volume = mVol;
      }
    }
  }, [audioVolumes]);

  useEffect(() => {
    const cleanup = () => {
      syncCleanupRef.current?.();
      syncCleanupRef.current = null;
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.removeAttribute?.('src');
        previewAudioRef.current.load?.();
        previewAudioRef.current = null;
      }
    };

    if (flowStep !== 'preview' || audioPickerOpen || !selectedAudioTrack) {
      cleanup();
      return undefined;
    }

    const videoEl = previewVideoRef.current;
    const url = audioService.getTrackPublicUrl(selectedAudioTrack);
    if (!videoEl || !url) {
      cleanup();
      return undefined;
    }

    if (!previewMixerRef.current) {
      previewMixerRef.current = createWebAudioMixer();
    }
    previewMixerRef.current.setVideoGain(audioVolumes.videoVolume);
    previewMixerRef.current.setMusicGain(audioVolumes.musicVolume);
    previewMixerRef.current.connectVideoElement(videoEl);

    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.src = url;
    const connectedMusic = previewMixerRef.current.connectMusicElement(audio);
    audio.volume = connectedMusic ? 1 : audioVolumes.musicVolume;
    previewAudioRef.current = audio;

    syncCleanupRef.current = attachVideoAudioSync(videoEl, audio, {
      maxDurationSeconds: meta?.durationSeconds,
    });

    if (!videoEl.paused) {
      previewMixerRef.current.resume().catch(() => null);
      audio.currentTime = Number(videoEl.currentTime || 0);
      audio.play().catch(() => null);
    }

    return cleanup;
  }, [
    flowStep,
    audioPickerOpen,
    selectedAudioTrack,
    meta?.durationSeconds,
    audioVolumes.videoVolume,
    audioVolumes.musicVolume,
  ]);

  useEffect(() => {
    return () => {
      syncCleanupRef.current?.();
      previewAudioRef.current?.pause();
      previewMixerRef.current?.close().catch(() => null);
      previewMixerRef.current = null;
    };
  }, []);

  const resetLocalState = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setFlowStep('capture');
    setSourceFile(null);
    setSourceMeta(null);
    setEditState(DEFAULT_EDIT_STATE);
    setExporting(false);
    setExportProgress(0);
    setExportStrategyInfo(null);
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

  const handleMediaSelected = async (selected, info = {}) => {
    setErrorMsg(null);
    setCanRetryVerify(false);
    try {
      let probed;
      try {
        probed = await probeVideoMetadata(selected);
      } catch (err) {
        if (info.recordedDuration) {
          probed = {
            durationSeconds: info.recordedDuration,
            width: 720,
            height: 1280,
          };
        } else {
          throw err;
        }
      }
      setSourceFile(selected);
      setSourceMeta(probed);
      setEditState({
        ...DEFAULT_EDIT_STATE,
        endSec: Math.min(CONTENT_LIMITS.MAX_REEL_SECONDS, probed.durationSeconds),
      });
      setFlowStep('edit');
    } catch (err) {
      resetLocalState();
      setErrorMsg(mapReelError(err));
    }
  };

  const handleExportToPreview = async () => {
    if (!sourceFile || !sourceMeta) return;
    setErrorMsg(null);
    setExporting(true);
    setExportProgress(0);
    try {
      const exported = await exportEditedReel({
        sourceFile,
        sourceDurationSeconds: sourceMeta.durationSeconds,
        editState,
        onProgress: setExportProgress,
      });
      if (exported.file.size > CONTENT_LIMITS.MAX_REEL_BYTES) {
        throw new Error(
          `Exported video exceeds ${CONTENT_LIMITS.MAX_REEL_MB} MiB limit.`
        );
      }
      const thumb = await captureAndCompressThumbnail(
        exported.file,
        exported.durationSeconds
      );
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setFile(exported.file);
      setPreviewUrl(URL.createObjectURL(exported.file));
      setMeta({
        durationSeconds: exported.durationSeconds,
        width: sourceMeta.width,
        height: sourceMeta.height,
      });
      setThumbBlob(thumb);
      setExportStrategyInfo(exported);
      setIdempotencyKey(crypto.randomUUID());
      setFlowStep('preview');
      if (exported.fallbackReason) {
        setToast({ type: 'info', message: exported.fallbackReason });
      }
    } catch (err) {
      setErrorMsg(mapReelError(err));
    } finally {
      setExporting(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!file || !meta || !thumbBlob) return;
    const isRetryFinalization = canRetryVerify && Boolean(activeSessionId);
    setFlowStep('publish');
    setErrorMsg(null);
    setCanRetryVerify(false);

    const resolvedAudioTitle = effectiveAudioTitle;

    try {
      if (isRetryFinalization) {
        await reelService.finalizeUploadedSession({
          sessionId: activeSessionId,
          caption: caption.trim(),
          audioTitle: resolvedAudioTitle,
          audioTrackId: selectedAudioTrack?.id ?? null,
          commentsDisabled,
          onStageChange: setStage,
        });
      } else {
        await reelService.uploadAndPublishReel({
          file,
          thumbnailBlob: thumbBlob,
          durationSeconds: meta.durationSeconds,
          caption: caption.trim(),
          audioTitle: resolvedAudioTitle,
          audioTrackId: selectedAudioTrack?.id ?? null,
          commentsDisabled,
          idempotencyKey,
          onStageChange: setStage,
          onProgress: setProgress,
          onSessionCreated: (s) => setActiveSessionId(s.id),
        });
      }
      setToast({ type: 'success', message: 'Reel published successfully!' });
      resetLocalState();
      navigate(ROUTES.REELS);
    } catch (err) {
      const status = Number(err?.status ?? 0);
      const friendly = mapReelError(err);
      setErrorMsg(friendly);
      setToast({ type: 'error', message: friendly });
      if (status === 422) {
        resetLocalState();
      } else if (status === 503) {
        setFlowStep('preview');
        setStage('error');
        setCanRetryVerify(true);
      } else {
        setFlowStep('preview');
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
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Film className="h-5 w-5 text-[var(--accent-primary)]" aria-hidden="true" />
            <h1 className="text-lg font-bold">New Reel</h1>
          </div>
          <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] uppercase tracking-wide text-zinc-300">
            {flowStep}
          </span>
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          MP4 or WebM · max {CONTENT_LIMITS.MAX_REEL_SECONDS}s · max {CONTENT_LIMITS.MAX_REEL_MB} MiB
        </p>

        {errorMsg && (
          <div
            role="alert"
            className="mt-3 rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-xs text-red-200"
          >
            {errorMsg}
          </div>
        )}

        <div className="mt-4">
          {flowStep === 'capture' && (
            <ReelCaptureStage
              onMediaSelected={handleMediaSelected}
              onError={setErrorMsg}
            />
          )}

          {flowStep === 'edit' && sourceFile && (
            <ReelEditorStage
              sourceFile={sourceFile}
              sourceMeta={sourceMeta}
              editState={editState}
              onEditChange={setEditState}
              onBack={resetLocalState}
              onContinue={handleExportToPreview}
              exporting={exporting}
              exportProgress={exportProgress}
            />
          )}

          {(flowStep === 'preview' || flowStep === 'publish') && (
            <form onSubmit={handleSubmit} className="space-y-4">
              {previewUrl && (
                <video
                  ref={previewVideoRef}
                  src={previewUrl}
                  controls
                  muted={audioVolumes.videoVolume === 0}
                  playsInline
                  className="max-h-72 w-full rounded-xl bg-black object-contain"
                />
              )}

              {file && meta && (
                <p className="text-xs text-zinc-400">
                  {meta.durationSeconds}s · {(file.size / (1024 * 1024)).toFixed(2)} MiB
                  {file.size > CONTENT_LIMITS.TUS_THRESHOLD_BYTES ? ' (Resumable TUS)' : ''}
                  {exportStrategyInfo?.strategy ? ` · ${exportStrategyInfo.strategy}` : ''}
                </p>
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
                <div className="flex items-center justify-between">
                  <label htmlFor="reel-audio" className="block text-xs font-medium text-zinc-300">
                    Audio Title
                  </label>
                  <div className="flex items-center gap-2">
                    {selectedAudioTrack && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedAudioTrack(null);
                        }}
                        disabled={isBusy}
                        className="text-xs text-zinc-400 hover:text-white"
                      >
                        Original Audio
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setAudioPickerOpen(true)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-primary)] hover:underline"
                    >
                      <Music className="h-3.5 w-3.5" aria-hidden="true" />
                      Browse Audio
                    </button>
                  </div>
                </div>
                <input
                  id="reel-audio"
                  type="text"
                  maxLength={120}
                  value={effectiveAudioTitle}
                  readOnly
                  disabled={isBusy}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-sm text-zinc-200 focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>

              <AudioPickerModal
                open={audioPickerOpen}
                selectedTrack={selectedAudioTrack}
                videoVolume={audioVolumes.videoVolume}
                musicVolume={audioVolumes.musicVolume}
                reelDurationSeconds={meta?.durationSeconds ?? null}
                onSelectTrack={(track) => {
                  setSelectedAudioTrack(track || null);
                }}
                onVolumeChange={setAudioVolumes}
                onClose={() => setAudioPickerOpen(false)}
              />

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
                      {stage === 'uploading_video' && 'Uploading video...'}
                      {stage === 'verifying' && 'Verifying video integrity...'}
                    </span>
                    <span>{progress}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full bg-[var(--accent-primary)] transition-all"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3">
                {!isBusy && (
                  <button
                    type="button"
                    onClick={() => setFlowStep('edit')}
                    className="rounded-xl border border-white/20 px-4 py-2.5 text-sm font-medium text-zinc-200"
                  >
                    Back to Edit
                  </button>
                )}

                <button
                  type="submit"
                  disabled={!file || !thumbBlob || isBusy}
                  className="flex-1 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {canRetryVerify ? 'Retry Finalization' : 'Publish Reel'}
                </button>

                {(isBusy || activeSessionId) && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 px-3 py-2.5 text-xs font-medium text-zinc-200 hover:bg-white/10"
                  >
                    <XCircle className="h-4 w-4" aria-hidden="true" />
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
