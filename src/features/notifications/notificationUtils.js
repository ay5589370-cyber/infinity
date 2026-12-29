import { ROUTES } from '../../config/constants.js';

export const notificationKeys = {
  all: ['notifications'],
  list: (userId) => ['notifications', 'list', userId || 'anon'],
  unreadCount: (userId) => ['notifications', 'unreadCount', userId || 'anon'],
  preferences: (userId) => ['notifications', 'preferences', userId || 'anon'],
};

const TYPE_TEXT = {
  follow: 'started following you',
  follow_request: 'requested to follow you',
  like_post: 'liked your post',
  like_reel: 'liked your reel',
  comment_post: 'commented on your post',
  comment_reel: 'commented on your reel',
  reply: 'replied to your comment',
  mention: 'mentioned you',
  message: 'sent you a message',
};

export function formatNotificationText(notification) {
  return TYPE_TEXT[notification?.type] || 'interacted with you';
}

export function resolveNotificationRoute(notification) {
  if (!notification) return ROUTES.NOTIFICATIONS;
  const { type, target_type: targetType, target_id: targetId, parent_id: parentId, actor_username: actorUsername } =
    notification;

  switch (type) {
    case 'follow':
      return actorUsername
        ? `/u/${encodeURIComponent(actorUsername)}`
        : ROUTES.NOTIFICATIONS;
    case 'follow_request':
      return ROUTES.FOLLOW_REQUESTS;
    case 'like_post':
    case 'comment_post': {
      const postId = targetType === 'post' ? targetId : parentId || targetId;
      return postId ? `/post/${encodeURIComponent(postId)}` : ROUTES.NOTIFICATIONS;
    }
    case 'like_reel':
    case 'comment_reel': {
      const reelId = targetType === 'reel' ? targetId : parentId || targetId;
      return reelId ? `/reels/${encodeURIComponent(reelId)}` : ROUTES.NOTIFICATIONS;
    }
    case 'reply':
    case 'mention': {
      if (targetType === 'reel' && targetId) {
        return `/reels/${encodeURIComponent(targetId)}`;
      }
      if (targetType === 'post' && targetId) {
        return `/post/${encodeURIComponent(targetId)}`;
      }
      if (targetType === 'comment') {
        const containerId = parentId || targetId;
        return containerId ? `/post/${encodeURIComponent(containerId)}` : ROUTES.NOTIFICATIONS;
      }
      return actorUsername
        ? `/u/${encodeURIComponent(actorUsername)}`
        : ROUTES.NOTIFICATIONS;
    }
    case 'message': {
      const convId = targetType === 'conversation' ? targetId : targetId || parentId;
      return convId ? `${ROUTES.MESSAGES}/${encodeURIComponent(convId)}` : ROUTES.MESSAGES;
    }
    default:
      return ROUTES.NOTIFICATIONS;
  }
}

export function formatUnreadBadgeCount(count) {
  const numeric = Math.max(0, Number(count || 0));
  if (numeric <= 0) return '';
  return numeric > 99 ? '99+' : String(numeric);
}

export function formatRelativeNotificationTime(isoString, nowMs = Date.now()) {
  if (!isoString) return '';
  const date = new Date(isoString);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
