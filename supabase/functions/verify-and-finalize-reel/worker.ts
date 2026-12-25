import {
  MEDIA_VALIDATOR_LIMITS,
  MediaValidationError,
  createHttpRangeReader,
  validateVideoMedia,
  type RangeReader,
} from "../_shared/mediaValidator.ts";

export interface VerifyFinalizeDeps {
  getSession: (sessionId: string) => Promise<Record<string, unknown> | null>;
  createSignedUrl: (bucket: string, path: string, expiresInSeconds: number) => Promise<string>;
  headObjectSize: (signedUrl: string) => Promise<number>;
  createVideoRangeReader?: (signedUrl: string, size: number) => RangeReader;
  fetchRange: (signedUrl: string, start: number, endExclusive: number) => Promise<Uint8Array>;
  markVerified: (params: {
    sessionId: string;
    userId: string;
    videoBytes: number;
    thumbBytes: number;
    width: number;
    height: number;
    durationSeconds: number;
    codecInfo: string;
  }) => Promise<{ ok: boolean; reason?: string }>;
  commitPublication: (params: {
    sessionId: string;
    userId: string;
    caption: string;
    audioTitle: string;
    audioTrackId: string | null;
    commentsDisabled: boolean;
  }) => Promise<{ ok: boolean; reel_id?: string; idempotent?: boolean; reason?: string }>;
  validateAudioTrack?: (audioTrackId: string) => Promise<boolean>;
  markCleanupPending: (sessionId: string, userId: string, reason: string) => Promise<void>;
}

export interface VerifyFinalizeInput {
  userId: string;
  sessionId: string;
  caption?: string;
  audioTitle?: string;
  audioTrackId?: string | null;
  commentsDisabled?: boolean;
}

export interface VerifyFinalizeResult {
  status: number;
  body: Record<string, unknown>;
}

function isWebpHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export async function handleVerifyAndFinalizeReel(
  input: VerifyFinalizeInput,
  deps: VerifyFinalizeDeps,
): Promise<VerifyFinalizeResult> {
  if (!input.sessionId) {
    return { status: 400, body: { error: "sessionId is required" } };
  }

  const normalizedAudioTrackId =
    typeof input.audioTrackId === "string" && input.audioTrackId.trim()
      ? input.audioTrackId.trim()
      : null;

  if (
    normalizedAudioTrackId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      normalizedAudioTrackId,
    )
  ) {
    return { status: 400, body: { error: "Invalid audioTrackId" } };
  }

  if (normalizedAudioTrackId && deps.validateAudioTrack) {
    const validTrack = await deps.validateAudioTrack(normalizedAudioTrackId);
    if (!validTrack) {
      return {
        status: 422,
        body: {
          error: "Selected audio track is unavailable or inactive",
          code: "AUDIO_TRACK_UNAVAILABLE",
        },
      };
    }
  }

  const session = await deps.getSession(input.sessionId);
  if (!session || session.user_id !== input.userId) {
    return { status: 404, body: { error: "Upload session not found" } };
  }

  if (session.status === "active") {
    return { status: 200, body: { ok: true, reelId: session.id, idempotent: true } };
  }

  if (session.status === "cleanup_pending" || session.status === "released") {
    return { status: 409, body: { error: `Session is in terminal/cleanup status (${String(session.status)})` } };
  }

  if (new Date(String(session.expires_at)).getTime() <= Date.now()) {
    await deps.markCleanupPending(input.sessionId, input.userId, "Upload session expired before finalization");
    return { status: 409, body: { error: "Upload session expired" } };
  }

  const expectedMime = String(session.expected_mime_type) as "video/mp4" | "video/webm";

  if (session.status === "reserved") {
    try {
      const videoUrl = await deps.createSignedUrl(String(session.storage_bucket), String(session.object_path), 120);
      const thumbUrl = await deps.createSignedUrl(String(session.thumbnail_bucket), String(session.thumbnail_path), 120);

      const videoSize = await deps.headObjectSize(videoUrl);
      if (videoSize < 1 || videoSize > MEDIA_VALIDATOR_LIMITS.MAX_VIDEO_BYTES) {
        throw new MediaValidationError("VIDEO_SIZE_INVALID", `Video size ${videoSize} outside 1..36700160`);
      }

      const thumbSize = await deps.headObjectSize(thumbUrl);
      if (thumbSize < 1 || thumbSize > 1_048_576) {
        throw new MediaValidationError("THUMB_SIZE_INVALID", `Thumbnail size ${thumbSize} outside 1..1048576`);
      }

      const thumbHeader = await deps.fetchRange(thumbUrl, 0, Math.min(12, thumbSize));
      if (!isWebpHeader(thumbHeader)) {
        throw new MediaValidationError("THUMB_INVALID_WEBP", "Thumbnail is not a valid WebP file");
      }

      const reader = deps.createVideoRangeReader
        ? deps.createVideoRangeReader(videoUrl, videoSize)
        : createHttpRangeReader(videoUrl, videoSize);

      const validated = await validateVideoMedia(reader, expectedMime);

      const verifiedRes = await deps.markVerified({
        sessionId: input.sessionId,
        userId: input.userId,
        videoBytes: validated.byteSize,
        thumbBytes: thumbSize,
        width: validated.width,
        height: validated.height,
        durationSeconds: validated.durationSeconds,
        codecInfo: validated.codecInfo,
      });

      if (!verifiedRes.ok) {
        return { status: 409, body: { error: `Could not mark verified (${verifiedRes.reason ?? "unknown"})` } };
      }
    } catch (err) {
      if (err instanceof MediaValidationError) {
        if (err.permanent) {
          await deps.markCleanupPending(input.sessionId, input.userId, `${err.code}: ${err.message}`);
          return { status: 422, body: { error: err.message, code: err.code } };
        }
        return { status: 503, body: { error: err.message, code: err.code, retryable: true } };
      }
      return {
        status: 503,
        body: {
          error: err instanceof Error ? err.message : "Transient verification failure",
          retryable: true,
        },
      };
    }
  }

  const published = await deps.commitPublication({
    sessionId: input.sessionId,
    userId: input.userId,
    caption: input.caption ?? "",
    audioTitle: normalizedAudioTrackId ? (input.audioTitle ?? "Original Audio") : "Original Audio",
    audioTrackId: normalizedAudioTrackId,
    commentsDisabled: Boolean(input.commentsDisabled),
  });

  if (!published.ok) {
    if (published.reason === "invalid_or_inactive_audio_track") {
      return {
        status: 422,
        body: {
          error: "Selected audio track is unavailable or inactive",
          code: "AUDIO_TRACK_UNAVAILABLE",
        },
      };
    }
    return { status: 409, body: { error: `Could not commit publication (${published.reason ?? "conflict"})` } };
  }

  return {
    status: 200,
    body: {
      ok: true,
      reelId: published.reel_id ?? input.sessionId,
      idempotent: Boolean(published.idempotent),
    },
  };
}
