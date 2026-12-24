import { useEffect, useRef } from 'react';
import { Loader2, RotateCw, SlidersHorizontal } from 'lucide-react';
import {
  computeEditedDurationSeconds,
  computeTargetDimensions,
  DEFAULT_EDIT_STATE,
  drawEditedFrame,
  hasDestructiveEdits,
} from '../../../platform/videoEditorAdapter.js';

const FILTERS = [
  { id: 'none', label: 'Original' },
  { id: 'bw', label: 'B&W' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'contrast', label: 'Pop' },
];

const ASPECTS = [
  { id: 'original', label: 'Original' },
  { id: '9:16', label: '9:16' },
  { id: '16:9', label: '16:9' },
];

const SPEEDS = [0.5, 1, 1.5, 2];

export function ReelEditorStage({
  sourceFile,
  sourceMeta,
  editState,
  onEditChange,
  onBack,
  onContinue,
  exporting,
  exportProgress,
}) {
  const canvasRef = useRef(null);
  const videoRef = useRef(null);

  const maxDur = Number(sourceMeta?.durationSeconds || 60);
  const effectiveDuration = computeEditedDurationSeconds(
    editState.startSec,
    Math.min(maxDur, editState.endSec),
    editState.speed
  );
  const edited = hasDestructiveEdits(editState, maxDur);

  useEffect(() => {
    if (!sourceFile) return;
    const url = URL.createObjectURL(sourceFile);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = 'auto';
    video.src = url;
    videoRef.current = video;

    let rafId = 0;
    const renderLoop = () => {
      const canvas = canvasRef.current;
      if (canvas && video.readyState >= 2) {
        const dims = computeTargetDimensions(
          video.videoWidth || sourceMeta?.width || 540,
          video.videoHeight || sourceMeta?.height || 960,
          editState.aspectRatio,
          editState.rotation
        );
        if (canvas.width !== dims.width || canvas.height !== dims.height) {
          canvas.width = dims.width;
          canvas.height = dims.height;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          drawEditedFrame(ctx, video, dims, editState);
        }
      }
      rafId = requestAnimationFrame(renderLoop);
    };

    video.onloadeddata = () => {
      video.currentTime = Math.min(maxDur, Math.max(0, editState.startSec));
      video.playbackRate = editState.speed;
      video.play().catch(() => null);
      rafId = requestAnimationFrame(renderLoop);
    };

    return () => {
      cancelAnimationFrame(rafId);
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [sourceFile, sourceMeta, editState, maxDur]);

  const update = (patch) => onEditChange({ ...editState, ...patch });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between text-xs text-zinc-300">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          Edit Clip ({effectiveDuration}s{edited ? ' · Tier 2 Export' : ' · Passthrough'})
        </span>
        <button
          type="button"
          onClick={() => onEditChange({ ...DEFAULT_EDIT_STATE, endSec: maxDur })}
          disabled={exporting}
          className="text-zinc-400 hover:text-white"
        >
          Reset edits
        </button>
      </div>

      <div className="flex justify-center rounded-xl bg-black p-2">
        <canvas
          ref={canvasRef}
          aria-label="Reel editor preview canvas"
          className="max-h-72 max-w-full rounded-lg object-contain"
        />
      </div>

      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <label htmlFor="trim-start" className="block text-zinc-400">
            Start ({editState.startSec}s)
          </label>
          <input
            id="trim-start"
            type="range"
            min={0}
            max={Math.max(0, Number((Math.min(maxDur, editState.endSec) - 0.5).toFixed(1)))}
            step={0.5}
            value={editState.startSec}
            disabled={exporting}
            onChange={(e) => update({ startSec: Number(e.target.value) })}
            className="mt-1 w-full"
          />
        </div>
        <div>
          <label htmlFor="trim-end" className="block text-zinc-400">
            End ({Math.min(maxDur, editState.endSec)}s)
          </label>
          <input
            id="trim-end"
            type="range"
            min={Math.min(maxDur, editState.startSec + 0.5)}
            max={maxDur}
            step={0.5}
            value={Math.min(maxDur, editState.endSec)}
            disabled={exporting}
            onChange={(e) => update({ endSec: Number(e.target.value) })}
            className="mt-1 w-full"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {ASPECTS.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={exporting}
            onClick={() => update({ aspectRatio: a.id })}
            className={`rounded-lg px-2.5 py-1.5 font-medium ${
              editState.aspectRatio === a.id
                ? 'bg-[var(--accent-primary)] text-white'
                : 'bg-white/10 text-zinc-300'
            }`}
          >
            {a.label}
          </button>
        ))}

        <button
          type="button"
          disabled={exporting}
          onClick={() => update({ rotation: (Number(editState.rotation) + 90) % 360 })}
          className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-zinc-300"
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
          {editState.rotation}°
        </button>

        {SPEEDS.map((sp) => (
          <button
            key={sp}
            type="button"
            disabled={exporting}
            onClick={() => update({ speed: sp })}
            className={`rounded-lg px-2 py-1.5 font-medium ${
              editState.speed === sp
                ? 'bg-[var(--accent-primary)] text-white'
                : 'bg-white/10 text-zinc-300'
            }`}
          >
            {sp}x
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            disabled={exporting}
            onClick={() => update({ filter: f.id })}
            className={`rounded-lg px-2.5 py-1 ${
              editState.filter === f.id
                ? 'bg-white text-black font-semibold'
                : 'bg-white/10 text-zinc-300'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-2 text-xs">
        <input
          type="text"
          maxLength={60}
          value={editState.overlayText}
          disabled={exporting}
          onChange={(e) => update({ overlayText: e.target.value })}
          placeholder="Text overlay (optional)"
          aria-label="Text overlay"
          className="col-span-2 rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-white placeholder:text-zinc-500"
        />
        <select
          value={editState.overlayPosition}
          disabled={exporting}
          onChange={(e) => update({ overlayPosition: e.target.value })}
          aria-label="Text overlay position"
          className="rounded-xl border border-white/15 bg-black/50 px-2 py-2 text-white"
        >
          <option value="top">Top</option>
          <option value="center">Center</option>
          <option value="bottom">Bottom</option>
        </select>
      </div>

      {exporting && (
        <div className="rounded-xl bg-black/50 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Preparing video...
            </span>
            <span>{exportProgress}%</span>
          </div>
          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-[var(--accent-primary)] transition-all"
              style={{ width: `${exportProgress}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={exporting}
          className="rounded-xl border border-white/20 px-4 py-2.5 text-sm font-medium text-zinc-200"
        >
          Change Video
        </button>
        <button
          type="button"
          onClick={onContinue}
          disabled={exporting}
          className="flex-1 rounded-xl bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          Continue to Preview
        </button>
      </div>
    </div>
  );
}
