import { supabase } from '../config/supabase.js';

export const STORY_MAX_BYTES = 20_971_520; // 20 MiB
export const STORY_MAX_VIDEO_SECONDS = 30;
export const STORY_SIGNED_URL_TTL_SECONDS = 3600;
export const STORY_CACHE_TTL_MS = 58 * 60 * 1000;

export const ALLOWED_STORY_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
  'video/webm',
]);

const storyUrlCache = new Map();

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function clearStoryUrlCache() {
  storyUrlCache.clear();
}

export function invalidateStoryUrl(objectPath) {
  if (objectPath) storyUrlCache.delete(objectPath);
}

export async function getStorySignedUrls(paths, nowMs = Date.now()) {
  const client = assertClient();
  const result = new Map();
  const missing = [];

  for (const p of paths) {
    if (!p) continue;
    const cached = storyUrlCache.get(p);
    if (cached && cached.expiresAtMs > nowMs) {
      result.set(p, cached.url);
    } else {
      if (cached) storyUrlCache.delete(p);
      if (!missing.includes(p)) missing.push(p);
    }
  }

  if (missing.length > 0) {
    const { data, error } = await client.storage
      .from('stories')
      .createSignedUrls(missing, STORY_SIGNED_URL_TTL_SECONDS);
    if (error) throw error;
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl && !entry.error) {
        storyUrlCache.set(entry.path, {
          url: entry.signedUrl,
          expiresAtMs: nowMs + STORY_CACHE_TTL_MS,
        });
        result.set(entry.path, entry.signedUrl);
      }
    }
  }

  return result;
}

export function validateStoryFile(file) {
  if (!file) throw new Error('Please select an image or video for your story.');
  if (!ALLOWED_STORY_MIMES.has(file.type)) {
    throw new Error('Stories support JPEG, PNG, WebP images and MP4/WebM videos.');
  }
  if (file.size < 1 || file.size > STORY_MAX_BYTES) {
    throw new Error('Story media must be 20 MiB or smaller.');
  }
}

export const storyService = {
  async createStory({ userId, file, durationSeconds = null, caption = '' }) {
    const client = assertClient();
    if (!userId) throw new Error('Authentication required.');
    validateStoryFile(file);

    const storyId = crypto.randomUUID();
    const isVideo = file.type.startsWith('video/');
    const extMap = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'video/mp4': 'mp4',
      'video/webm': 'webm',
    };
    const ext = extMap[file.type] || 'bin';
    const rand = crypto.randomUUID().slice(0, 8);
    const objectPath = `${userId}/${storyId}/media_${rand}.${ext}`;

    const { error: upErr } = await client.storage
      .from('stories')
      .upload(objectPath, file, { contentType: file.type, upsert: false });
    if (upErr) throw upErr;

    const { data, error } = await client.rpc('create_story', {
      p_story_id: storyId,
      p_media_type: isVideo ? 'video' : 'image',
      p_object_path: objectPath,
      p_thumbnail_path: null,
      p_mime_type: file.type,
      p_byte_size: file.size,
      p_duration_seconds: isVideo ? durationSeconds : null,
      p_caption: caption.trim(),
    });
    if (error) throw error;
    return data;
  },

  async getStoryTray() {
    const client = assertClient();
    const { data, error } = await client.rpc('get_story_tray');
    if (error) throw error;
    return data ?? [];
  },

  async recordView(storyId) {
    const client = assertClient();
    const { data, error } = await client.rpc('record_story_view', {
      p_story_id: storyId,
    });
    if (error) throw error;
    return data;
  },

  async getViewers(storyId, limit = 50) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_story_viewers', {
      p_story_id: storyId,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  async setReaction(storyId, reaction) {
    const client = assertClient();
    const { error } = await client
      .from('story_reactions')
      .upsert({ story_id: storyId, reaction }, { onConflict: 'story_id,user_id' });
    if (error) throw error;
    return reaction;
  },

  async softDeleteStory(story) {
    const client = assertClient();
    const { data, error } = await client.rpc('soft_delete_story', {
      p_story_id: story.id,
    });
    if (error) throw error;
    invalidateStoryUrl(story.object_path);
    invalidateStoryUrl(story.thumbnail_path);
    return data;
  },
};
