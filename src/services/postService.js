import { supabase } from '../config/supabase.js';
import {
  createPostThumbnailWebp,
  getMimeExtension,
  readImageDimensions,
  validatePostImages,
} from '../utils/postMediaUtils.js';

export const POST_SIGNED_URL_TTL_SECONDS = 3600;
export const POST_SIGNED_URL_CACHE_TTL_MS = 58 * 60 * 1000;

const postSignedUrlCache = new Map();

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function getPostMediaCacheKey(bucket, objectPath) {
  return `${bucket}:${objectPath}`;
}

export function invalidatePostMediaUrl(bucket, objectPath) {
  if (!bucket || !objectPath) return;
  postSignedUrlCache.delete(getPostMediaCacheKey(bucket, objectPath));
}

export function clearPostMediaCache() {
  postSignedUrlCache.clear();
}

export function isPrivatePostBucket(bucket) {
  return (
    bucket === 'private-posts' ||
    bucket === 'private-thumbnails' ||
    bucket === 'private-reels'
  );
}

export async function getPostMediaUrlsBatch(items, nowMs = Date.now()) {
  const client = assertClient();
  const result = new Map();
  const missingByBucket = new Map();

  for (const item of items) {
    if (!item?.bucket || !item?.path) continue;
    const key = getPostMediaCacheKey(item.bucket, item.path);

    if (!isPrivatePostBucket(item.bucket)) {
      const { data } = client.storage.from(item.bucket).getPublicUrl(item.path);
      if (data?.publicUrl) {
        result.set(key, data.publicUrl);
      }
      continue;
    }

    const cached = postSignedUrlCache.get(key);
    if (cached && cached.expiresAtMs > nowMs) {
      result.set(key, cached.url);
    } else {
      if (cached) postSignedUrlCache.delete(key);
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
      .createSignedUrls(paths, POST_SIGNED_URL_TTL_SECONDS);
    if (error) throw error;
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl && !entry.error) {
        const key = getPostMediaCacheKey(bucket, entry.path);
        postSignedUrlCache.set(key, {
          url: entry.signedUrl,
          expiresAtMs: nowMs + POST_SIGNED_URL_CACHE_TTL_MS,
        });
        result.set(key, entry.signedUrl);
      }
    }
  }

  return result;
}

export function mapPostError(err) {
  const code = String(err?.code ?? '');
  const status = Number(err?.status ?? err?.context?.status ?? 0);
  const msg = String(err?.message ?? 'Something went wrong.');

  if (code === '42501' || status === 401 || status === 403) {
    return 'Your account is not active or lacks permission for this action.';
  }
  if (code === 'P0001') {
    return msg || 'Rate limit or quota reached.';
  }
  return msg;
}

export const postService = {
  async createPhotoPost({
    userId,
    isPrivate = false,
    files,
    caption = '',
    location = null,
    commentsDisabled = false,
    onProgress,
  }) {
    const client = assertClient();
    if (!userId) throw new Error('Authentication required.');

    const validFiles = validatePostImages(files);
    const postId = crypto.randomUUID();
    const clientUploadId = crypto.randomUUID();
    const storageBucket = isPrivate ? 'private-posts' : 'public-posts';
    const thumbBucket = isPrivate ? 'private-thumbnails' : 'public-thumbnails';

    const mediaPayload = [];
    for (let i = 0; i < validFiles.length; i += 1) {
      const file = validFiles[i];
      onProgress?.({ step: 'uploading', index: i + 1, total: validFiles.length });

      const [{ width, height }, thumbBlob] = await Promise.all([
        readImageDimensions(file),
        createPostThumbnailWebp(file),
      ]);

      const rand = crypto.randomUUID().slice(0, 8);
      const ext = getMimeExtension(file.type);
      const objectPath = `${userId}/${postId}/${i}_${rand}.${ext}`;
      const thumbPath = `${userId}/${postId}_thumb_${i}_${rand}.webp`;

      const { error: imgErr } = await client.storage
        .from(storageBucket)
        .upload(objectPath, file, {
          contentType: file.type,
          upsert: false,
        });
      if (imgErr) throw imgErr;

      const { error: thumbErr } = await client.storage
        .from(thumbBucket)
        .upload(thumbPath, thumbBlob, {
          contentType: 'image/webp',
          upsert: false,
        });
      if (thumbErr) throw thumbErr;

      mediaPayload.push({
        storage_bucket: storageBucket,
        object_path: objectPath,
        thumbnail_bucket: thumbBucket,
        thumbnail_path: thumbPath,
        mime_type: file.type,
        byte_size: file.size,
        width,
        height,
      });
    }

    onProgress?.({ step: 'publishing', index: validFiles.length, total: validFiles.length });
    const { data, error } = await client.rpc('create_photo_post', {
      p_post_id: postId,
      p_caption: caption,
      p_location: location || null,
      p_client_upload_id: clientUploadId,
      p_media: mediaPayload,
    });
    if (error) throw error;

    if (commentsDisabled && data?.id) {
      await client
        .from('posts')
        .update({ comments_disabled: true })
        .eq('id', data.id);
    }

    return data;
  },

  async getHomeFeed({ limit = 10, cursorCreatedAt = null, cursorId = null } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_home_feed', {
      p_limit: limit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) throw error;
    return data ?? [];
  },

  async getProfilePosts({
    targetUserId,
    limit = 12,
    cursorCreatedAt = null,
    cursorId = null,
  }) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_profile_posts', {
      p_target_user_id: targetUserId,
      p_limit: limit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) throw error;
    return data ?? [];
  },

  async getSavedPosts({ limit = 12, cursorCreatedAt = null, cursorId = null } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_saved_posts', {
      p_limit: limit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) throw error;
    return data ?? [];
  },

  async getSavedReels(userId, limit = 12) {
    const client = assertClient();
    const { data, error } = await client
      .from('saved_reels')
      .select(
        'id, created_at, reels(id, user_id, caption, thumbnail_bucket, thumbnail_path, views_count, likes_count, status)'
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data ?? [])
      .map((row) => row.reels)
      .filter((r) => r && r.status === 'active');
  },

  async getPostDetail(postId) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_post_detail', {
      p_post_id: postId,
    });
    if (error) throw error;
    return Array.isArray(data) ? data[0] ?? null : data ?? null;
  },

  async getPostComments({
    postId,
    parentId = null,
    limit = 20,
    cursorCreatedAt = null,
    cursorId = null,
  }) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_post_comments', {
      p_post_id: postId,
      p_parent_id: parentId,
      p_limit: limit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) throw error;
    return data ?? [];
  },

  async addPostComment(postId, body, parentId = null) {
    const client = assertClient();
    const trimmed = String(body ?? '').trim();
    if (!trimmed) {
      throw new Error('Comment cannot be empty.');
    }
    const { data, error } = await client
      .from('comments')
      .insert({
        post_id: postId,
        parent_id: parentId,
        target_type: 'post',
        body: trimmed,
      })
      .select('id, post_id, parent_id, user_id, body, created_at')
      .single();
    if (error) throw error;
    return data;
  },

  async toggleLike(postId, userId, currentlyLiked) {
    const client = assertClient();
    if (currentlyLiked) {
      const { error } = await client
        .from('post_likes')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', userId);
      if (error) throw error;
      return false;
    }
    const { error } = await client
      .from('post_likes')
      .insert({ post_id: postId, user_id: userId });
    if (error) throw error;
    return true;
  },

  async toggleSave(postId, userId, currentlySaved) {
    const client = assertClient();
    if (currentlySaved) {
      const { error } = await client
        .from('saved_posts')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', userId);
      if (error) throw error;
      return false;
    }
    const { error } = await client
      .from('saved_posts')
      .insert({ post_id: postId, user_id: userId });
    if (error) throw error;
    return true;
  },

  async recordShare(postId) {
    const client = assertClient();
    const { data, error } = await client.rpc('record_content_share', {
      p_target_type: 'post',
      p_target_id: postId,
    });
    if (error) throw error;
    return data;
  },

  async getSuggestedAccounts(limit = 5) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_suggested_accounts', {
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  async softDeletePost(post) {
    const client = assertClient();
    const { data, error } = await client.rpc('soft_delete_content', {
      p_target_type: 'post',
      p_target_id: post.id,
    });
    if (error) throw error;

    for (const m of post.media ?? []) {
      invalidatePostMediaUrl(m.storage_bucket, m.object_path);
      invalidatePostMediaUrl(m.thumbnail_bucket, m.thumbnail_path);
    }
    return data;
  },
};
