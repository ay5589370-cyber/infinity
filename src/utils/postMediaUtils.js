import imageCompression from 'browser-image-compression';
import { CONTENT_LIMITS } from '../config/constants.js';

export const ALLOWED_POST_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_POST_IMAGE_BYTES = 31_457_280; // 30 MiB
export const MAX_POST_THUMB_BYTES = 1_048_576; // 1 MiB

export function validatePostImages(files) {
  const list = Array.from(files || []);
  if (list.length < 1 || list.length > CONTENT_LIMITS.MAX_CAROUSEL_PHOTOS) {
    throw new Error(
      `Select between 1 and ${CONTENT_LIMITS.MAX_CAROUSEL_PHOTOS} images.`
    );
  }
  for (const file of list) {
    if (!ALLOWED_POST_MIME_TYPES.has(file.type)) {
      throw new Error('Only JPEG, PNG, and WebP images are supported.');
    }
    if (file.size < 1 || file.size > MAX_POST_IMAGE_BYTES) {
      throw new Error('Each image must be 30 MiB or smaller.');
    }
  }
  return list;
}

export function getMimeExtension(mimeType) {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

export function readImageDimensions(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || 1;
      const height = img.naturalHeight || 1;
      URL.revokeObjectURL(url);
      resolve({ width, height });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image "${file.name}".`));
    };
    img.src = url;
  });
}

export async function createPostThumbnailWebp(file) {
  const compressed = await imageCompression(file, {
    maxSizeMB: 0.9,
    maxWidthOrHeight: 720,
    fileType: 'image/webp',
    useWebWorker: true,
  });
  if (compressed.size < 1 || compressed.size > MAX_POST_THUMB_BYTES) {
    throw new Error('Generated thumbnail exceeds the 1 MiB limit.');
  }
  return compressed;
}
