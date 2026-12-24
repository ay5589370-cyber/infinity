import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, Square, Upload, Video } from 'lucide-react';
import { CONTENT_LIMITS } from '../../../config/constants.js';
import {
  detectContainerFromMagicBytes,
  getPreferredRecorderMimeType,
} from '../../../platform/mediaCapabilities.js';

export function ReelCaptureStage({ onMediaSelected, onError }) {
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const timerRef = useRef(null);
  const chunksRef = useRef([]);
  const elapsedRef = useRef(0);

  const stopStream = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setRecording(false);
  };

  useEffect(() => () => stopStream(), []);

  const handleGalleryPick = async (event) => {
    const picked = event.target.files?.[0];
    if (!picked) return;
    onError?.(null);
    const magic = await detectContainerFromMagicBytes(picked);
    if (!magic) {
      onError?.('Unrecognized video container. Only valid MP4 and WebM files are supported.');
      return;
    }
    onMediaSelected?.(picked, { detectedMime: magic, recordedDuration: null });
  };

  const startCamera = async () => {
    setCameraError('');
    onError?.(null);
    if (!navigator?.mediaDevices?.getUserMedia) {
      setCameraError('Camera capture is unavailable in this browser. Choose a video file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: true,
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
    } catch {
      setCameraError(
        'Camera or microphone permission denied. You can still upload a video from your gallery.'
      );
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const startRecording = () => {
    if (!streamRef.current) return;
    const mime = getPreferredRecorderMimeType();
    if (!mime) {
      setCameraError('Video recording is not supported in this browser.');
      return;
    }

    chunksRef.current = [];
    elapsedRef.current = 0;
    setElapsedSec(0);

    const recorder = new MediaRecorder(streamRef.current, { mimeType: mime });
    recorderRef.current = recorder;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };

    recorder.onstop = async () => {
      const baseMime = mime.split(';')[0];
      const ext = baseMime === 'video/mp4' ? 'mp4' : 'webm';
      const recordedFile = new File(chunksRef.current, `camera_reel.${ext}`, {
        type: baseMime,
      });
      const dur = Math.max(0.5, Math.min(CONTENT_LIMITS.MAX_REEL_SECONDS, elapsedRef.current));
      stopStream();
      onMediaSelected?.(recordedFile, {
        detectedMime: baseMime,
        recordedDuration: dur,
      });
    };

    recorder.start(250);
    setRecording(true);
    timerRef.current = setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSec(elapsedRef.current);
      if (elapsedRef.current >= CONTENT_LIMITS.MAX_REEL_SECONDS) {
        stopRecording();
      }
    }, 1000);
  };

  return (
    <div className="space-y-4">
      <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-white/25 bg-black/40 p-6 text-center hover:border-[var(--accent-primary)]">
        <Upload className="h-7 w-7 text-[var(--accent-primary)]" aria-hidden="true" />
        <span className="mt-2 text-sm font-medium">Choose MP4 or WebM video</span>
        <span className="mt-1 text-xs text-zinc-400">
          Max {CONTENT_LIMITS.MAX_REEL_SECONDS}s · Max {CONTENT_LIMITS.MAX_REEL_MB} MiB
        </span>
        <input
          type="file"
          accept="video/mp4,video/webm"
          onChange={handleGalleryPick}
          className="sr-only"
          aria-label="Select Reel video file"
        />
      </label>

      {cameraError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          {cameraError}
        </div>
      )}

      {!cameraActive ? (
        <button
          type="button"
          onClick={startCamera}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/20 bg-white/5 px-4 py-2.5 text-sm font-medium text-white hover:bg-white/10"
        >
          <Camera className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          Record with Camera
        </button>
      ) : (
        <div className="space-y-3 rounded-xl border border-white/15 bg-black/50 p-3">
          <video
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className="max-h-72 w-full rounded-lg bg-black object-cover"
          />
          <div className="flex items-center justify-between text-xs text-zinc-300">
            <span>
              {recording
                ? `Recording: ${elapsedSec}s / ${CONTENT_LIMITS.MAX_REEL_SECONDS}s`
                : 'Camera ready'}
            </span>
            <div className="flex items-center gap-2">
              {!recording ? (
                <button
                  type="button"
                  onClick={startRecording}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 font-semibold text-white"
                >
                  <Video className="h-4 w-4" aria-hidden="true" />
                  Start Recording
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopRecording}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 font-semibold text-black"
                >
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  Stop
                </button>
              )}
              <button
                type="button"
                onClick={stopStream}
                aria-label="Close camera"
                className="inline-flex items-center gap-1 rounded-xl border border-white/20 px-3 py-2 text-zinc-300"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
