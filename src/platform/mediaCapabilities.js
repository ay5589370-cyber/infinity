const RECORDER_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
];

export function getPreferredRecorderMimeType() {
  if (
    typeof MediaRecorder === 'undefined' ||
    typeof MediaRecorder.isTypeSupported !== 'function'
  ) {
    return null;
  }
  for (const mime of RECORDER_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore probe error
    }
  }
  return null;
}

export function detectMediaCapabilities() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const win = typeof window !== 'undefined' ? window : {};

  const supportedRecorderMimes = [];
  if (
    typeof MediaRecorder !== 'undefined' &&
    typeof MediaRecorder.isTypeSupported === 'function'
  ) {
    for (const mime of RECORDER_CANDIDATES) {
      try {
        if (MediaRecorder.isTypeSupported(mime)) {
          supportedRecorderMimes.push(mime);
        }
      } catch {
        // Ignore probe error
      }
    }
  }

  return {
    deviceMemory:
      typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    hardwareConcurrency:
      typeof nav.hardwareConcurrency === 'number'
        ? nav.hardwareConcurrency
        : null,
    hasWasm: typeof WebAssembly !== 'undefined',
    crossOriginIsolated: Boolean(win.crossOriginIsolated),
    hasMediaRecorder: typeof MediaRecorder !== 'undefined',
    supportedRecorderMimes,
    preferredRecorderMime: supportedRecorderMimes[0] ?? null,
  };
}

export async function detectContainerFromMagicBytes(blob) {
  if (!blob || typeof blob.slice !== 'function' || blob.size < 12) {
    return null;
  }
  const slice = blob.slice(0, 12);
  let buf;
  if (typeof slice.arrayBuffer === 'function') {
    buf = await slice.arrayBuffer();
  } else {
    buf = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
      reader.readAsArrayBuffer(slice);
    });
  }
  const bytes = new Uint8Array(buf);

  // EBML header for WebM: 1A 45 DF A3
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'video/webm';
  }

  // ISO BMFF 'ftyp' box at offset 4..7
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return 'video/mp4';
  }

  return null;
}

export function isLikelyWebmUnsupportedViewer(userAgentArg) {
  const ua =
    userAgentArg ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  if (!ua) return false;
  const isIOS = /iP(hone|ad|od)/i.test(ua);
  const isSafari =
    /Safari/i.test(ua) &&
    !/Chrome|CriOS|Chromium|Edg|OPR|Android/i.test(ua);
  return isIOS || isSafari;
}
