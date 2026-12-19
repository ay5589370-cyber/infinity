/**
 * App-wide constants for Infinity Phase 1 foundation.
 */
export const APP_NAME = 'Infinity';
export const ANDROID_PACKAGE_ID = 'com.infinitylove.app';
export const DEFAULT_THEME = 'dark';
export const THEME_STORAGE_KEY = 'infinity_theme';

export const ROUTES = {
  HOME: '/',
  EXPLORE: '/explore',
  NOTIFICATIONS: '/notifications',
  REELS: '/reels',
  REEL_DETAIL: '/reels/:id',
  POST_DETAIL: '/post/:id',
  USER_PROFILE: '/u/:username',
  USER_FOLLOWERS: '/u/:username/followers',
  USER_FOLLOWING: '/u/:username/following',
  PROFILE: '/profile',
  PROFILE_EDIT: '/profile/edit',
  FOLLOW_REQUESTS: '/follow-requests',
  SETTINGS: '/settings',
  BLOCKED_USERS: '/settings/blocked-users',
  CREATE_POST: '/create/post',
  CREATE_STORY: '/create/story',
  CREATE_REEL: '/create/reel',
  MESSAGES: '/messages',
  MESSAGE_THREAD: '/messages/:conversationId',
  ADMIN: '/admin',
  ADMIN_USERS: '/admin/users',
  ADMIN_REPORTS: '/admin/reports',
  ADMIN_LOGS: '/admin/logs',
  ADMIN_SETTINGS: '/admin/settings',
  LOGIN: '/login',
  SIGNUP: '/signup',
  FORGOT_PASSWORD: '/forgot-password',
  RESET_PASSWORD: '/reset-password',
  ONBOARDING: '/onboarding',
  SUSPENDED: '/suspended',
  UNAUTHORIZED: '/unauthorized',
};

export const CONTENT_LIMITS = {
  MAX_REEL_SECONDS: 60,
  MAX_REEL_MB: 50,
  MAX_CAROUSEL_PHOTOS: 5,
};
