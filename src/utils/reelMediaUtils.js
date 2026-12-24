import imageCompression from 'browser-image-compression';
import { CONTENT_LIMITS } from '../config/constants.js';

export const ALLOWED_REEL_MIME_TYPES = new Set(['video/mp4', 'video/webm']);

export function validateReelFileBasics(file) {
  if (!file) {
    throw new Error('Please select a video file.');
  }
  if (!ALLOWED_REEL_MIME_TYPES.has(file.type)) {
    throw new Error('Only MP4 and WebM videos are supported.');
  }
  if (file.size < 1 || file.size > CONTENT_LIMITS.MAX_REEL_BYTES) {
    throw new Error(
      `Video must be ${CONTENT_LIMITS.MAX_REEL_MB} MiB (${CONTENT_LIMITS.MAX_REEL_BYTES.toLocaleString()} bytes) or smaller.`
    );
  }
}

export function probeVideoMetadata(file) {
  validateReelFileBasics(file);
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    };

    video.onloadedmetadata = () => {
      const duration = Number(video.duration);
      const width = Number(video.videoWidth);
      const height = Number(video.videoHeight);
      cleanup();

      if (!Number.isFinite(duration) || duration <= 0) {
        reject(new Error('Could not read video duration.'));
        return;
      }
      if (duration > CONTENT_LIMITS.MAX_REEL_SECONDS) {
        reject(
          new Error(
            `Reel duration (${duration.toFixed(1)}s) exceeds the ${CONTENT_LIMITS.MAX_REEL_SECONDS}-second limit.`
          )
        );
        return;
      }
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
        reject(new Error('Could not read video dimensions.'));
        return;
      }
      resolve({
        durationSeconds: Number(duration.toFixed(2)),
        width,
        height,
      });
    };

    video.onerror = () => {
      cleanup();
      reject(new Error('Unsupported or corrupted video file.'));
    };

    video.src = objectUrl;
  });
}

export async function captureAndCompressThumbnail(file, durationSeconds = 1) {
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;
  video.playsInline = true;

  try {
    const rawBlob = await new Promise((resolve, reject) => {
      video.onloadeddata = () => {
        const targetTime = Math.min(0.5, Math.max(0, durationSeconds / 2));
        video.currentTime = targetTime;
      };

      video.onseeked = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth || 720;
          canvas.height = video.videoHeight || 1280;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas 2D context unavailable for thumbnail capture.'));
            return;
          }
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                reject(new Error('Failed to encode WebP thumbnail.'));
                return;
              }
              resolve(blob);
            },
            'image/webp',
            0.85
          );
        } catch (err) {
          reject(err);
        }
      };

      video.onerror = () => {
        reject(new Error('Failed to capture video thumbnail frame.'));
      };

      video.src = objectUrl;
    });

    const thumbFile = new File([rawBlob], 'reel_thumb.webp', { type: 'image/webp' });
    const compressed = await imageCompression(thumbFile, {
      maxSizeMB: 0.9,
      maxWidthOrHeight: 1280,
      useWebWorker: false,
      fileType: 'image/webp',
    });

    if (compressed.size < 1 || compressed.size > CONTENT_LIMITS.MAX_REEL_THUMB_BYTES) {
      throw new Error('Compressed thumbnail exceeds the 1 MiB limit.');
    }

    return compressed;
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
