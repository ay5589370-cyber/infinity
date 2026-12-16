import { supabase } from '../config/supabase.js';

const ALLOWED_AVATAR_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export const USERNAME_REGEX = /^[a-zA-Z0-9._]{3,30}$/;
export const RESERVED_USERNAMES = new Set([
  'admin',
  'support',
  'reels',
  'explore',
  'api',
  'settings',
  'messages',
  'profile',
  'create',
  'suspended',
  'unauthorized',
  'login',
  'signup',
  'onboarding',
  'notifications',
]);

export function validateUsernameFormat(username) {
  const clean = (username || '').trim();
  if (!USERNAME_REGEX.test(clean)) {
    return 'Username must be 3–30 characters using letters, numbers, dots, or underscores.';
  }
  if (RESERVED_USERNAMES.has(clean.toLowerCase())) {
    return 'This username is reserved.';
  }
  return null;
}

export const SELF_PROFILE_COLUMNS =
  'id, username, full_name, bio, avatar_bucket, avatar_path, website, is_private, account_status, show_activity_status, followers_count, following_count, posts_count, reels_count, is_verified, created_at, updated_at';

export const PUBLIC_PROFILE_COLUMNS =
  'id, username, full_name, bio, avatar_bucket, avatar_path, website, is_private, account_status, followers_count, following_count, posts_count, reels_count, is_verified, created_at';

export const profileService = {
  async getMyProfile(userId) {
    const client = assertClient();
    const { data, error } = await client
      .from('profiles')
      .select(SELF_PROFILE_COLUMNS)
      .eq('id', userId)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async getProfileByUsername(username) {
    const client = assertClient();
    const clean = (username || '').trim().toLowerCase();
    if (!clean) return null;
    const { data, error } = await client
      .from('profiles')
      .select(PUBLIC_PROFILE_COLUMNS)
      .ilike('username', clean)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async getMyRole(userId) {
    const client = assertClient();
    const { data, error } = await client
      .from('user_roles')
      .select('role')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data?.role || 'user';
  },

  async isUsernameAvailable(username) {
    const client = assertClient();
    const { data, error } = await client.rpc('is_username_available', {
      p_username: username.trim(),
    });
    if (error) throw error;
    return Boolean(data);
  },

  async createProfile({ id, username, fullName, bio = '', avatarPath = null }) {
    const client = assertClient();
    const { data, error } = await client
      .from('profiles')
      .insert({
        id,
        username: username.trim(),
        full_name: fullName.trim(),
        bio: bio.trim(),
        avatar_path: avatarPath,
      })
      .select(SELF_PROFILE_COLUMNS)
      .single();
    if (error) throw error;
    return data;
  },

  async updateProfile(userId, updates) {
    const client = assertClient();
    const allowedPayload = {};
    const ALLOWED_FIELDS = [
      'username',
      'full_name',
      'bio',
      'avatar_path',
      'website',
      'is_private',
      'show_activity_status',
    ];
    for (const key of ALLOWED_FIELDS) {
      if (key in updates && updates[key] !== undefined) {
        allowedPayload[key] =
          typeof updates[key] === 'string' ? updates[key].trim() : updates[key];
      }
    }

    const { data, error } = await client
      .from('profiles')
      .update(allowedPayload)
      .eq('id', userId)
      .select(SELF_PROFILE_COLUMNS)
      .single();
    if (error) throw error;
    return data;
  },

  async uploadAvatar(userId, file) {
    const client = assertClient();
    if (!file) {
      throw new Error('No avatar file selected.');
    }
    if (!ALLOWED_AVATAR_TYPES.has(file.type)) {
      throw new Error('Avatar must be a JPEG, PNG, or WebP image.');
    }
    if (file.size > MAX_AVATAR_BYTES) {
      throw new Error('Avatar must be 2 MB or smaller.');
    }

    const ext =
      file.type === 'image/png'
        ? 'png'
        : file.type === 'image/webp'
          ? 'webp'
          : 'jpg';
    const uuid =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const objectPath = `${userId}/${uuid}.${ext}`;

    const { error } = await client.storage
      .from('avatars')
      .upload(objectPath, file, {
        contentType: file.type,
        upsert: true,
      });
    if (error) throw error;
    return objectPath;
  },

  getAvatarUrl(avatarPath) {
    if (!avatarPath || !supabase) return null;
    const { data } = supabase.storage.from('avatars').getPublicUrl(avatarPath);
    return data?.publicUrl || null;
  },

  async deactivateOwnAccount() {
    const client = assertClient();
    const { error } = await client.rpc('deactivate_own_account');
    if (error) throw error;
  },

  async reactivateOwnAccount() {
    const client = assertClient();
    const { error } = await client.rpc('reactivate_own_account');
    if (error) throw error;
  },

  async requestPermanentDeletion() {
    const client = assertClient();
    const { data, error } = await client.functions.invoke('delete-account');
    if (error) throw error;
    return data;
  },
};
