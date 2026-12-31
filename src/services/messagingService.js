import imageCompression from 'browser-image-compression';
import { supabase } from '../config/supabase.js';

export const MESSAGE_MAX_CHARS = 2000;
export const MESSAGE_ATTACHMENT_BUCKET = 'message-attachments';
export const MESSAGE_ATTACHMENT_MAX_BYTES = 10_485_760; // 10 MiB
export const MESSAGE_SIGNED_URL_TTL_SECONDS = 3600;
export const MESSAGE_SIGNED_URL_CACHE_TTL_MS = 58 * 60 * 1000;
export const INBOX_PAGE_SIZE = 20;
export const MESSAGE_PAGE_SIZE = 30;

export const MESSAGE_ATTACHMENT_ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const attachmentUrlCache = new Map();

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function normalizeMessagingError(error, fallback = 'Messaging request failed.') {
  const raw = String(error?.message || error?.details || '').trim();
  const lower = raw.toLowerCase();
  if (lower.includes('mutual follow')) {
    return new Error('Messaging is only available when both users follow each other.');
  }
  if (lower.includes('blocked')) {
    return new Error('You cannot message this user because one of you has blocked the other.');
  }
  if (lower.includes('not active') || lower.includes('suspended')) {
    return new Error('This account is currently unavailable for messaging.');
  }
  if (lower.includes('conversation not found') || lower.includes('unauthorized')) {
    return new Error('Conversation not found or you do not have access.');
  }
  if (lower.includes('active authentication required')) {
    return new Error('Please sign in with an active account to continue.');
  }
  if (lower.includes('2000 characters')) {
    return new Error('Message cannot exceed 2,000 characters.');
  }
  if (lower.includes('must include text or an attachment')) {
    return new Error('Enter a message or attach an image before sending.');
  }
  if (lower.includes('mime') || lower.includes('extension')) {
    return new Error('Only JPEG, PNG, and WebP image attachments are supported.');
  }
  return new Error(raw || fallback);
}

export function clearMessageAttachmentUrlCache() {
  attachmentUrlCache.clear();
}

export function invalidateMessageAttachmentUrl(objectPath) {
  if (objectPath) attachmentUrlCache.delete(objectPath);
}

export async function getMessageAttachmentSignedUrls(paths, nowMs = Date.now()) {
  const client = assertClient();
  const result = new Map();
  const missing = [];

  for (const p of paths || []) {
    if (!p) continue;
    const cached = attachmentUrlCache.get(p);
    if (cached && cached.expiresAtMs > nowMs) {
      result.set(p, cached.url);
    } else {
      if (cached) attachmentUrlCache.delete(p);
      if (!missing.includes(p)) missing.push(p);
    }
  }

  if (missing.length > 0) {
    const { data, error } = await client.storage
      .from(MESSAGE_ATTACHMENT_BUCKET)
      .createSignedUrls(missing, MESSAGE_SIGNED_URL_TTL_SECONDS);
    if (error) throw normalizeMessagingError(error, 'Unable to load attachment previews.');
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl && !entry.error) {
        attachmentUrlCache.set(entry.path, {
          url: entry.signedUrl,
          expiresAtMs: nowMs + MESSAGE_SIGNED_URL_CACHE_TTL_MS,
        });
        result.set(entry.path, entry.signedUrl);
      }
    }
  }

  return result;
}

export function validateMessageAttachmentFile(file) {
  if (!file) {
    throw new Error('Please choose an image file to attach.');
  }
  const mime = String(file.type || '').toLowerCase();
  if (!MESSAGE_ATTACHMENT_ALLOWED_MIMES.has(mime)) {
    throw new Error('Only JPEG, PNG, and WebP images can be attached.');
  }
  if (typeof file.size !== 'number' || file.size < 1 || file.size > MESSAGE_ATTACHMENT_MAX_BYTES) {
    throw new Error('Image attachment must be 10 MiB or smaller.');
  }
  return mime;
}

function getAttachmentExt(mimeType) {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

export async function compressMessageAttachment(file) {
  const mimeType = validateMessageAttachmentFile(file);
  // Skip re-compression for small already-valid images (< 1.5 MiB)
  if (file.size <= 1_572_864) {
    return { blob: file, mimeType };
  }

  const compressed = await imageCompression(file, {
    maxSizeMB: 1.5,
    maxWidthOrHeight: 1600,
    fileType: mimeType,
    useWebWorker: true,
  });

  if (!compressed || compressed.size < 1 || compressed.size > MESSAGE_ATTACHMENT_MAX_BYTES) {
    throw new Error('Compressed image exceeds the 10 MiB limit.');
  }

  const finalMime = MESSAGE_ATTACHMENT_ALLOWED_MIMES.has(
    String(compressed.type || '').toLowerCase()
  )
    ? String(compressed.type).toLowerCase()
    : mimeType;

  return { blob: compressed, mimeType: finalMime };
}

export const messagingService = {
  async getOrCreateConversation(otherUserId) {
    if (!otherUserId) {
      throw new Error('Valid recipient is required.');
    }
    const client = assertClient();
    const { data, error } = await client.rpc('get_or_create_conversation', {
      p_other_user_id: otherUserId,
    });
    if (error) {
      throw normalizeMessagingError(error, 'Unable to start conversation.');
    }
    return data;
  },

  async getConversationsInbox({
    limit = INBOX_PAGE_SIZE,
    cursorUpdatedAt = null,
    cursorId = null,
  } = {}) {
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || INBOX_PAGE_SIZE, 1), 50);
    const { data, error } = await client.rpc('get_conversations_inbox', {
      p_limit: safeLimit,
      p_cursor_updated_at: cursorUpdatedAt,
      p_cursor_id: cursorId,
    });
    if (error) {
      throw normalizeMessagingError(error, 'Unable to load conversations.');
    }
    const items = Array.isArray(data) ? data : [];
    const last = items[items.length - 1] ?? null;
    const hasMore = items.length >= safeLimit;
    return {
      items,
      hasMore,
      nextCursor: last
        ? {
            cursorUpdatedAt: last.last_message_at || last.updated_at,
            cursorId: last.conversation_id,
          }
        : null,
    };
  },

  async getConversationDetails(conversationId, currentUserId) {
    if (!conversationId || !currentUserId) {
      throw new Error('Conversation not found.');
    }
    const client = assertClient();
    const { data: conv, error: convErr } = await client
      .from('conversations')
      .select('id, participant_low, participant_high, last_message_at, updated_at')
      .eq('id', conversationId)
      .maybeSingle();

    if (convErr) {
      throw normalizeMessagingError(convErr, 'Unable to load conversation.');
    }
    if (!conv) {
      throw new Error('Conversation not found or you do not have access.');
    }

    const otherUserId =
      conv.participant_low === currentUserId ? conv.participant_high : conv.participant_low;

    if (!otherUserId) {
      return {
        ...conv,
        isDeletedParticipant: true,
        otherUser: {
          id: null,
          username: 'Deleted user',
          full_name: 'Deleted user',
          avatar_bucket: null,
          avatar_path: null,
          account_status: 'deleted',
        },
      };
    }

    const { data: otherProfile, error: profErr } = await client
      .from('profiles')
      .select('id, username, full_name, avatar_bucket, avatar_path, account_status')
      .eq('id', otherUserId)
      .maybeSingle();

    if (profErr) {
      throw normalizeMessagingError(profErr, 'Unable to load participant profile.');
    }
    if (!otherProfile || otherProfile.account_status !== 'active') {
      throw new Error('This account is currently unavailable for messaging.');
    }

    return {
      ...conv,
      otherUser: otherProfile,
    };
  },

  async getMessagesPage({
    conversationId,
    limit = MESSAGE_PAGE_SIZE,
    beforeCreatedAt = null,
    beforeId = null,
  }) {
    if (!conversationId) {
      throw new Error('Conversation ID is required.');
    }
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || MESSAGE_PAGE_SIZE, 1), 100);

    let query = client
      .from('messages')
      .select(
        'id, conversation_id, sender_id, client_msg_id, body, attachment_bucket, attachment_path, attachment_mime_type, created_at'
      )
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(safeLimit + 1);

    if (beforeCreatedAt && beforeId) {
      query = query.or(
        `created_at.lt.${beforeCreatedAt},and(created_at.eq.${beforeCreatedAt},id.lt.${beforeId})`
      );
    } else if (beforeCreatedAt) {
      query = query.lt('created_at', beforeCreatedAt);
    }

    const { data, error } = await query;
    if (error) {
      throw normalizeMessagingError(error, 'Unable to load messages.');
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const pageDesc = hasMore ? rows.slice(0, safeLimit) : rows;
    const oldest = pageDesc[pageDesc.length - 1] ?? null;

    return {
      items: [...pageDesc].reverse(),
      hasMore,
      nextCursor: oldest
        ? {
            beforeCreatedAt: oldest.created_at,
            beforeId: oldest.id,
          }
        : null,
    };
  },

  async uploadMessageAttachment({ conversationId, userId, file }) {
    if (!conversationId || !userId) {
      throw new Error('Active conversation and user are required to upload attachments.');
    }
    const client = assertClient();
    const { blob, mimeType } = await compressMessageAttachment(file);
    const ext = getAttachmentExt(mimeType);
    const path = `${conversationId}/${userId}/${crypto.randomUUID()}.${ext}`;

    const { error } = await client.storage
      .from(MESSAGE_ATTACHMENT_BUCKET)
      .upload(path, blob, {
        contentType: mimeType,
        upsert: false,
      });

    if (error) {
      throw normalizeMessagingError(error, 'Failed to upload image attachment.');
    }

    return {
      bucket: MESSAGE_ATTACHMENT_BUCKET,
      path,
      mimeType,
    };
  },

  async sendMessage({
    conversationId,
    body = '',
    clientMsgId = null,
    attachmentBucket = null,
    attachmentPath = null,
    attachmentMimeType = null,
  }) {
    if (!conversationId) {
      throw new Error('Conversation ID is required.');
    }
    const rawBody = typeof body === 'string' ? body : '';
    const trimmed = rawBody.trim();
    if (!trimmed && !attachmentPath) {
      throw new Error('Enter a message or attach an image before sending.');
    }
    if (rawBody.length > MESSAGE_MAX_CHARS) {
      throw new Error('Message cannot exceed 2,000 characters.');
    }

    const client = assertClient();
    const idempotencyId = clientMsgId || crypto.randomUUID();
    const { data, error } = await client.rpc('send_message', {
      p_conversation_id: conversationId,
      p_body: rawBody,
      p_client_msg_id: idempotencyId,
      p_attachment_bucket: attachmentBucket,
      p_attachment_path: attachmentPath,
      p_attachment_mime_type: attachmentMimeType,
    });

    if (error) {
      throw normalizeMessagingError(error, 'Failed to send message.');
    }

    return data;
  },

  async markConversationRead({ conversationId, lastReadMessageId = null }) {
    if (!conversationId) return;
    const client = assertClient();
    const { error } = await client.rpc('mark_conversation_read', {
      p_conversation_id: conversationId,
      p_last_read_message_id: lastReadMessageId,
    });
    if (error) {
      throw normalizeMessagingError(error, 'Unable to update read receipt.');
    }
  },
};
