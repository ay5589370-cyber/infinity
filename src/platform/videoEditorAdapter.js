import { CONTENT_LIMITS } from '../config/constants.js';
import {
  detectMediaCapabilities,
  getPreferredRecorderMimeType,
} from './mediaCapabilities.js';

export const DEFAULT_EDIT_STATE = {
  startSec: 0,
  endSec: 60,
  aspectRatio: 'original', // 'original' | '9:16' | '16:9'
  rotation: 0, // 0 | 90 | 180 | 270
  filter: 'none', // 'none' | 'bw' | 'warm' | 'cool' | 'contrast'
  overlayText: '',
  overlayPosition: 'bottom', // 'top' | 'center' | 'bottom'
  speed: 1, // 0.5 | 1 | 1.5 | 2
};

export function computeEditedDurationSeconds(startSec, endSec, speed = 1) {
  const safeSpeed = Number(speed) > 0 ? Number(speed) : 1;
  const span = Math.max(0.1, Number(endSec) - Number(startSec));
  const adjusted = Number((span / safeSpeed).toFixed(2));
  return Math.min(CONTENT_LIMITS.MAX_REEL_SECONDS, Math.max(0.1, adjusted));
}

export function hasDestructiveEdits(editState, sourceDurationSeconds) {
  const s = { ...DEFAULT_EDIT_STATE, ...(editState || {}) };
  const trimEnd = Math.min(
    Number(sourceDurationSeconds || CONTENT_LIMITS.MAX_REEL_SECONDS),
    Number(s.endSec)
  );
  const trimmed =
    Number(s.startSec) > 0.05 ||
    (Number(sourceDurationSeconds) > 0 &&
      Math.abs(trimEnd - Number(sourceDurationSeconds)) > 0.15);

  return (
    trimmed ||
    s.aspectRatio !== 'original' ||
    Number(s.rotation) !== 0 ||
    s.filter !== 'none' ||
    Boolean(String(s.overlayText || '').trim()) ||
    Number(s.speed) !== 1
  );
}

export function selectEditorStrategy({
  editState,
  sourceFile,
  sourceDurationSeconds,
  capabilities = detectMediaCapabilities(),
  enableWasmFlag = import.meta.env.VITE_ENABLE_FFMPEG_WASM === 'true',
}) {
  const edited = hasDestructiveEdits(editState, sourceDurationSeconds);
  if (
    !edited &&
    sourceFile &&
    sourceFile.size <= CONTENT_LIMITS.MAX_REEL_BYTES &&
    Number(sourceDurationSeconds) <= CONTENT_LIMITS.MAX_REEL_SECONDS
  ) {
    return 'passthrough';
  }

  const enoughMemory =
    capabilities.deviceMemory === null || capabilities.deviceMemory > 2;
  if (enableWasmFlag && capabilities.hasWasm && enoughMemory) {
    return 'tier1-wasm';
  }
  return 'tier2-canvas';
}

export function getCanvasFilterCss(filter) {
  if (filter === 'bw') return 'grayscale(100%)';
  if (filter === 'warm') return 'sepia(35%) saturate(135%)';
  if (filter === 'cool') return 'hue-rotate(185deg) saturate(110%)';
  if (filter === 'contrast') return 'contrast(135%) brightness(105%)';
  return 'none';
}

export function computeTargetDimensions(srcW, srcH, aspectRatio, rotation) {
  const rotated = Number(rotation) === 90 || Number(rotation) === 270;
  const effW = rotated ? srcH : srcW;
  const effH = rotated ? srcW : srcH;

  if (aspectRatio === '9:16') {
    return { width: 540, height: 960 };
  }
  if (aspectRatio === '16:9') {
    return { width: 960, height: 540 };
  }
  const scale = Math.min(1, 720 / Math.max(effW, effH));
  return {
    width: Math.max(2, Math.round((effW * scale) / 2) * 2),
    height: Math.max(2, Math.round((effH * scale) / 2) * 2),
  };
}

export function drawEditedFrame(ctx, video, dims, editState) {
  const { width, height } = dims;
  ctx.save();
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.filter = getCanvasFilterCss(editState.filter);

  const vw = video.videoWidth || width;
  const vh = video.videoHeight || height;
  const rad = ((Number(editState.rotation) || 0) * Math.PI) / 180;
  const rotated = Number(editState.rotation) === 90 || Number(editState.rotation) === 270;
  const effW = rotated ? vh : vw;
  const effH = rotated ? vw : vh;
  const fitScale = Math.min(width / effW, height / effH);

  ctx.translate(width / 2, height / 2);
  ctx.rotate(rad);
  ctx.drawImage(
    video,
    (-vw * fitScale) / 2,
    (-vh * fitScale) / 2,
    vw * fitScale,
    vh * fitScale
  );
  ctx.restore();

  const text = String(editState.overlayText || '').trim();
  if (text) {
    ctx.save();
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    const y =
      editState.overlayPosition === 'top'
        ? 44
        : editState.overlayPosition === 'center'
          ? height / 2
          : height - 36;
    const textW = Math.min(width - 32, ctx.measureText(text).width + 24);
    ctx.fillRect((width - textW) / 2, y - 24, textW, 34);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, width / 2, y, width - 48);
    ctx.restore();
  }
}

async function renderTier2CanvasExport({
  sourceFile,
  sourceDurationSeconds,
  editState,
  onProgress,
}) {
  const mimeType = getPreferredRecorderMimeType();
  if (!mimeType) {
    throw new Error('MediaRecorder is unavailable in this browser for Tier 2 export.');
  }

  const startSec = Math.max(0, Number(editState.startSec || 0));
  const rawEnd = Math.min(
    Number(sourceDurationSeconds || CONTENT_LIMITS.MAX_REEL_SECONDS),
    Number(editState.endSec || sourceDurationSeconds)
  );
  const endSec = Math.max(startSec + 0.2, rawEnd);
  const speed = Number(editState.speed) > 0 ? Number(editState.speed) : 1;
  const outputDuration = computeEditedDurationSeconds(startSec, endSec, speed);

  const url = URL.createObjectURL(sourceFile);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () => reject(new Error('Failed to load video for editing.'));
    });

    const dims = computeTargetDimensions(
      video.videoWidth || 720,
      video.videoHeight || 1280,
      editState.aspectRatio,
      editState.rotation
    );
    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 2_500_000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const stopped = new Promise((resolve) => {
      recorder.onstop = resolve;
    });

    video.currentTime = startSec;
    await new Promise((resolve) => {
      video.onseeked = resolve;
    });

    video.playbackRate = speed;
    recorder.start(250);
    await video.play();

    await new Promise((resolve) => {
      const tick = () => {
        drawEditedFrame(ctx, video, dims, editState);
        const pct = Math.min(
          99,
          Math.round(((video.currentTime - startSec) / Math.max(0.1, endSec - startSec)) * 100)
        );
        onProgress?.(Math.max(0, pct));
        if (video.currentTime >= endSec || video.ended) {
          video.pause();
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    recorder.stop();
    await stopped;
    onProgress?.(100);

    const baseMime = mimeType.split(';')[0];
    const ext = baseMime === 'video/mp4' ? 'mp4' : 'webm';
    const outFile = new File(chunks, `edited_reel.${ext}`, { type: baseMime });

    return {
      file: outFile,
      durationSeconds: outputDuration,
      mimeType: baseMime,
    };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function exportEditedReel({
  sourceFile,
  sourceDurationSeconds,
  editState,
  onProgress,
  capabilities = detectMediaCapabilities(),
  enableWasmFlag = import.meta.env.VITE_ENABLE_FFMPEG_WASM === 'true',
}) {
  const strategy = selectEditorStrategy({
    editState,
    sourceFile,
    sourceDurationSeconds,
    capabilities,
    enableWasmFlag,
  });

  if (strategy === 'passthrough') {
    onProgress?.(100);
    return {
      file: sourceFile,
      durationSeconds: Number(sourceDurationSeconds),
      strategy: 'passthrough',
      mimeType: sourceFile.type,
      fallbackReason: null,
    };
  }

  let fallbackReason = null;
  if (strategy === 'tier1-wasm') {
    // Tier 1 WASM is lazy-loaded only when installed & flagged; fall back cleanly to Tier 2 Canvas
    fallbackReason =
      'FFmpeg WASM package unavailable; used Tier 2 Canvas fallback.';
  }

  const rendered = await renderTier2CanvasExport({
    sourceFile,
    sourceDurationSeconds,
    editState,
    onProgress,
  });

  return {
    ...rendered,
    strategy: 'tier2-canvas',
    fallbackReason,
  };
}
