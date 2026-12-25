import * as tus from 'tus-js-client';
import { CONTENT_LIMITS } from '../config/constants.js';
import { envConfig } from '../config/env.js';
import { supabase } from '../config/supabase.js';

export const SIGNED_URL_TTL_SECONDS = 3600;
export const SIGNED_URL_CACHE_TTL_MS = 58 * 60 * 1000;

const signedUrlCache = new Map();

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function getSignedUrlCacheKey(bucket, objectPath) {
  return `${bucket}:${objectPath}`;
}

export function invalidateSignedUrl(bucket, objectPath) {
  if (!bucket || !objectPath) return;
  signedUrlCache.delete(getSignedUrlCacheKey(bucket, objectPath));
}

export function clearSignedUrlCache() {
  signedUrlCache.clear();
}

export async function getSignedUrlsBatch(items, nowMs = Date.now()) {
  const client = assertClient();
  const result = new Map();
  const missingByBucket = new Map();

  for (const item of items) {
    if (!item?.bucket || !item?.path) continue;
    const key = getSignedUrlCacheKey(item.bucket, item.path);
    const cached = signedUrlCache.get(key);
    if (cached && cached.expiresAtMs > nowMs) {
      result.set(key, cached.url);
    } else {
      if (cached) signedUrlCache.delete(key);
      if (!missingByBucket.has(item.bucket)) {
        missingByBucket.set(item.bucket, new Set());
      }
      missingByBucket.get(item.bucket).add(item.path);
    }
  }

  for (const [bucket, pathSet] of missingByBucket.entries()) {
    const paths = Array.from(pathSet);
    if (paths.length === 0) continue;
    const { data, error } = await client.storage
      .from(bucket)
      .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
    if (error) throw error;
    for (const entry of data ?? []) {
      const entryPath = entry.path;
      const signedUrl = entry.signedUrl;
      if (entryPath && signedUrl && !entry.error) {
        const key = getSignedUrlCacheKey(bucket, entryPath);
        signedUrlCache.set(key, {
          url: signedUrl,
          expiresAtMs: nowMs + SIGNED_URL_CACHE_TTL_MS,
        });
        result.set(key, signedUrl);
      }
    }
  }

  return result;
}

export function mapReelError(err) {
  const code = String(err?.code ?? '');
  const status = Number(err?.status ?? err?.context?.status ?? 0);
  const msg = String(err?.message ?? 'Something went wrong.');

  if (code === '42501' || status === 401 || status === 403) {
    return 'Your account is not active or lacks permission for this action.';
  }
  if (code === '22023') {
    return msg || 'Invalid Reel upload parameters.';
  }
  if (code === 'P0001') {
    return msg || 'Upload quota or rate limit exceeded.';
  }
  if (status === 409) {
    return 'Upload session is busy or expired. Please wait a moment or start a new upload.';
  }
  if (status === 422) {
    return msg || 'Video failed server validation and was cleaned up.';
  }
  if (status === 503) {
    return 'Temporary verification timeout. You can retry finalization safely.';
  }
  return msg;
}

async function runTusPatchUpload({ file, uploadUrl, accessToken, onProgress }) {
  return new Promise((resolve, reject) => {
    const upload = new tus.Upload(file, {
      uploadUrl,
      chunkSize: 6 * 1024 * 1024,
      retryDelays: [0, 1000, 3000],
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: envConfig.supabaseAnonKey || '',
      },
      onError(error) {
        reject(error);
      },
      onProgress(bytesUploaded, bytesTotal) {
        if (onProgress && bytesTotal > 0) {
          onProgress(Math.round((bytesUploaded / bytesTotal) * 100));
        }
      },
      onSuccess() {
        resolve();
      },
    });
    upload.start();
  });
}

async function invokeFunctionWithStatus(client, fnName, body) {
  const { data, error } = await client.functions.invoke(fnName, { body });
  if (!error) return data;

  let status = Number(error?.context?.status ?? error?.status ?? 0);
  let message = error.message || `${fnName} failed`;
  try {
    if (error?.context && typeof error.context.json === 'function') {
      const payload = await error.context.json();
      if (payload?.error) message = payload.error;
    }
  } catch {
    // Ignore JSON parse fallback
  }
  const wrapped = new Error(message);
  wrapped.status = status;
  throw wrapped;
}

function isAlreadyExistsStorageError(err) {
  const code = String(err?.statusCode ?? err?.status ?? '');
  const msg = String(err?.message ?? '');
  return code === '409' || /already exists/i.test(msg);
}

async function verifyExistingStorageObject(client, bucket, objectPath, expectedSize, expectedMime) {
  if (!bucket || !objectPath || typeof client.storage.from(bucket).list !== 'function') {
    return false;
  }
  const idx = objectPath.lastIndexOf('/');
  const folder = idx >= 0 ? objectPath.slice(0, idx) : '';
  const filename = idx >= 0 ? objectPath.slice(idx + 1) : objectPath;
  const { data, error } = await client.storage.from(bucket).list(folder, {
    limit: 20,
    search: filename,
  });
  if (error || !Array.isArray(data)) return false;
  const match = data.find((item) => item?.name === filename);
  if (!match) return false;
  const size = Number(match?.metadata?.size ?? -1);
  const mime = String(match?.metadata?.mimetype ?? '');
  if (size !== Number(expectedSize)) return false;
  if (mime && expectedMime && mime !== expectedMime) return false;
  return true;
}

export const reelService = {
  async reserveUpload({ idempotencyKey, mimeType, durationSeconds, byteSize }) {
    const client = assertClient();
    const { data, error } = await client.rpc('reserve_reel_upload', {
      p_idempotency_key: idempotencyKey,
      p_expected_mime_type: mimeType,
      p_expected_duration_seconds: durationSeconds,
      p_expected_bytes: byteSize ?? null,
    });
    if (error) throw error;
    return data;
  },

  async releaseAndCleanupSession(sessionId) {
    const client = assertClient();
    const { error: relErr } = await client.rpc('release_reel_upload', {
      p_session_id: sessionId,
    });
    if (relErr) throw relErr;
    await invokeFunctionWithStatus(client, 'cleanup-reel-upload', { sessionId }).catch(
      () => null
    );
  },

  async uploadAndPublishReel({
    file,
    thumbnailBlob,
    durationSeconds,
    caption = '',
    audioTitle = 'Original Audio',
    audioTrackId = null,
    commentsDisabled = false,
    idempotencyKey,
    onStageChange,
    onProgress,
    onSessionCreated,
    tusUploader = runTusPatchUpload,
  }) {
    const client = assertClient();
    const key = idempotencyKey || crypto.randomUUID();

    onStageChange?.('reserving');
    const session = await this.reserveUpload({
      idempotencyKey: key,
      mimeType: file.type,
      durationSeconds,
      byteSize: file.size,
    });
    onSessionCreated?.(session);

    onStageChange?.('uploading_thumbnail');
    const { error: thumbErr } = await client.storage
      .from(session.thumbnail_bucket)
      .upload(session.thumbnail_path, thumbnailBlob, {
        contentType: 'image/webp',
        upsert: false,
      });
    if (thumbErr) {
      const thumbOk =
        isAlreadyExistsStorageError(thumbErr) &&
        (await verifyExistingStorageObject(
          client,
          session.thumbnail_bucket,
          session.thumbnail_path,
          thumbnailBlob.size,
          'image/webp'
        ));
      if (!thumbOk) throw thumbErr;
    }

    onStageChange?.('uploading_video');
    if (file.size <= CONTENT_LIMITS.TUS_THRESHOLD_BYTES) {
      const { error: vidErr } = await client.storage
        .from(session.storage_bucket)
        .upload(session.object_path, file, {
          contentType: file.type,
          upsert: false,
        });
      if (vidErr) {
        const vidOk =
          isAlreadyExistsStorageError(vidErr) &&
          (await verifyExistingStorageObject(
            client,
            session.storage_bucket,
            session.object_path,
            file.size,
            file.type
          ));
        if (!vidOk) throw vidErr;
      }
      onProgress?.(100);
    } else {
      const initRes = await invokeFunctionWithStatus(client, 'init-reel-tus-upload', {
        sessionId: session.id,
        uploadLength: file.size,
      });
      const { data: sessData } = await client.auth.getSession();
      const accessToken = sessData?.session?.access_token;
      if (!accessToken) {
        throw new Error('Authentication session expired. Please sign in again.');
      }
      await tusUploader({
        file,
        uploadUrl: initRes.uploadUrl,
        accessToken,
        onProgress,
      });
    }

    const published = await this.finalizeUploadedSession({
      sessionId: session.id,
      caption,
      audioTitle,
      audioTrackId,
      commentsDisabled,
      onStageChange,
    });
    return { session, published };
  },

  async finalizeUploadedSession({
    sessionId,
    caption = '',
    audioTitle = 'Original Audio',
    audioTrackId = null,
    commentsDisabled = false,
    onStageChange,
  }) {
    const client = assertClient();
    onStageChange?.('verifying');
    try {
      return await invokeFunctionWithStatus(client, 'verify-and-finalize-reel', {
        sessionId,
        caption,
        audioTitle,
        audioTrackId: audioTrackId ?? null,
        commentsDisabled,
      });
    } catch (err) {
      if (Number(err?.status) === 422) {
        await this.releaseAndCleanupSession(sessionId).catch(() => null);
      }
      throw err;
    }
  },

  async getReelsFeed({
    mode = 'feed',
    limit = 15,
    cursorCreatedAt = null,
    cursorId = null,
    cursorViews = null,
    cursorLikes = null,
    authorId = null,
  } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_reels_feed', {
      p_mode: mode,
      p_limit: limit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
      p_cursor_views: cursorViews,
      p_cursor_likes: cursorLikes,
      p_author_id: authorId,
    });
    if (error) throw error;
    return data ?? [];
  },

  async recordView(reelId) {
    const client = assertClient();
    const { data, error } = await client.rpc('record_reel_view', {
      p_reel_id: reelId,
    });
    if (error) throw error;
    return data;
  },

  async toggleLike(reelId, userId, currentlyLiked) {
    const client = assertClient();
    if (currentlyLiked) {
      const { error } = await client
        .from('reel_likes')
        .delete()
        .eq('reel_id', reelId)
        .eq('user_id', userId);
      if (error) throw error;
      return false;
    }
    const { error } = await client
      .from('reel_likes')
      .insert({ reel_id: reelId, user_id: userId });
    if (error) throw error;
    return true;
  },

  async toggleSave(reelId, userId, currentlySaved) {
    const client = assertClient();
    if (currentlySaved) {
      const { error } = await client
        .from('saved_reels')
        .delete()
        .eq('reel_id', reelId)
        .eq('user_id', userId);
      if (error) throw error;
      return false;
    }
    const { error } = await client
      .from('saved_reels')
      .insert({ reel_id: reelId, user_id: userId });
    if (error) throw error;
    return true;
  },

  async listComments(reelId, limit = 30) {
    const client = assertClient();
    const { data, error } = await client
      .from('comments')
      .select('id, reel_id, user_id, body, created_at, profiles(username, full_name)')
      .eq('reel_id', reelId)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return data ?? [];
  },

  async addComment(reelId, userId, body) {
    const client = assertClient();
    const trimmed = String(body ?? '').trim();
    if (!trimmed) {
      throw new Error('Comment cannot be empty.');
    }
    const { data, error } = await client
      .from('comments')
      .insert({
        reel_id: reelId,
        target_type: 'reel',
        body: trimmed,
      })
      .select('id, reel_id, user_id, body, created_at')
      .single();
    if (error) throw error;
    return data;
  },

  async softDeleteReel(reel) {
    const client = assertClient();
    const { data, error } = await client.rpc('soft_delete_reel', {
      p_reel_id: reel.id,
    });
    if (error) throw error;
    invalidateSignedUrl(reel.storage_bucket, reel.object_path);
    invalidateSignedUrl(reel.thumbnail_bucket, reel.thumbnail_path);
    return data;
  },
};
