import { supabase } from '../config/supabase.js';

export const NOTIFICATIONS_PAGE_SIZE = 20;

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function normalizeNotificationError(
  error,
  fallback = 'Unable to process notification request.'
) {
  const raw = String(error?.message || error?.details || '').trim();
  const lower = raw.toLowerCase();
  if (lower.includes('active authentication required')) {
    return new Error('Please sign in with an active account to continue.');
  }
  if (lower.includes('notification not found') || lower.includes('unauthorized')) {
    return new Error('Notification not found or unavailable.');
  }
  return new Error(raw || fallback);
}

export const notificationService = {
  async getNotifications({
    limit = NOTIFICATIONS_PAGE_SIZE,
    cursorCreatedAt = null,
    cursorId = null,
  } = {}) {
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || NOTIFICATIONS_PAGE_SIZE, 1), 50);
    const { data, error } = await client.rpc('get_notifications', {
      p_limit: safeLimit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) {
      throw normalizeNotificationError(error, 'Unable to load notifications.');
    }
    const items = Array.isArray(data) ? data : [];
    const last = items[items.length - 1] ?? null;
    const hasMore = items.length >= safeLimit;
    return {
      items,
      hasMore,
      nextCursor: last
        ? {
            cursorCreatedAt: last.created_at,
            cursorId: last.id,
          }
        : null,
    };
  },

  async getUnreadNotificationCount() {
    const client = assertClient();
    const { data, error } = await client.rpc('get_unread_notification_count');
    if (error) {
      throw normalizeNotificationError(error, 'Unable to load unread count.');
    }
    return Math.max(0, Number(data || 0));
  },

  async markNotificationRead(notificationId) {
    if (!notificationId) {
      throw new Error('Notification ID is required.');
    }
    const client = assertClient();
    const { data, error } = await client.rpc('mark_notification_read', {
      p_notification_id: notificationId,
    });
    if (error) {
      throw normalizeNotificationError(error, 'Unable to mark notification as read.');
    }
    return Boolean(data);
  },

  async markAllNotificationsRead() {
    const client = assertClient();
    const { data, error } = await client.rpc('mark_all_notifications_read');
    if (error) {
      throw normalizeNotificationError(error, 'Unable to mark notifications as read.');
    }
    return Math.max(0, Number(data || 0));
  },

  async getNotificationPreferences() {
    const client = assertClient();
    const { data, error } = await client.rpc('get_notification_preferences');
    if (error) {
      throw normalizeNotificationError(error, 'Unable to load notification preferences.');
    }
    return data;
  },

  async updateNotificationPreferences({
    likes_enabled = null,
    comments_enabled = null,
    follows_enabled = null,
    mentions_enabled = null,
    messages_enabled = null,
    push_enabled = null,
    push_messages_enabled = null,
  } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('update_notification_preferences', {
      p_likes_enabled: likes_enabled,
      p_comments_enabled: comments_enabled,
      p_follows_enabled: follows_enabled,
      p_mentions_enabled: mentions_enabled,
      p_messages_enabled: messages_enabled,
      p_push_enabled: push_enabled,
      p_push_messages_enabled: push_messages_enabled,
    });
    if (error) {
      throw normalizeNotificationError(error, 'Unable to update notification preferences.');
    }
    return data;
  },
};
