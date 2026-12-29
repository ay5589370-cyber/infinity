import { supabase } from '../config/supabase.js';

export const ADMIN_PAGE_SIZE = 20;

export const EDITABLE_PLATFORM_SETTING_KEYS = [
  'max_post_images',
  'rate_limit_comments_per_min',
  'rate_limit_reports_per_day',
  'rate_limit_shares_per_min',
];

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function normalizeAdminError(error, fallback = 'Unable to complete request.') {
  const raw = String(error?.message || error?.details || '').trim();
  const lower = raw.toLowerCase();
  if (lower.includes('active admin authorization required')) {
    return new Error('Active administrator access is required.');
  }
  if (lower.includes('active authentication required')) {
    return new Error('Please sign in with an active account to continue.');
  }
  if (lower.includes('already have an open report') || error?.code === '23505') {
    return new Error('You already have an open report for this target.');
  }
  if (lower.includes('daily report limit reached')) {
    return new Error('Daily report limit reached. Please try again tomorrow.');
  }
  if (lower.includes('cannot report your own')) {
    return new Error('You cannot report your own account or content.');
  }
  if (lower.includes('report target not found') || error?.code === 'P0002') {
    return new Error('Target not found or unavailable.');
  }
  return new Error(raw || fallback);
}

export const adminService = {
  async submitReport({ targetType, targetId, reason, details = '' }) {
    const client = assertClient();
    const { data, error } = await client.rpc('submit_report', {
      p_target_type: targetType,
      p_target_id: targetId,
      p_reason: reason,
      p_details: String(details || '').trim(),
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to submit report.');
    }
    return data;
  },

  async getDashboardStats() {
    const client = assertClient();
    const { data, error } = await client.rpc('admin_get_dashboard_stats');
    if (error) {
      throw normalizeAdminError(error, 'Unable to load admin dashboard stats.');
    }
    return data || null;
  },

  async listUsers({
    search = '',
    status = null,
    role = null,
    limit = ADMIN_PAGE_SIZE,
    cursorCreatedAt = null,
    cursorId = null,
  } = {}) {
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || ADMIN_PAGE_SIZE, 1), 50);
    const { data, error } = await client.rpc('admin_list_users', {
      p_search: search?.trim() || null,
      p_status: status || null,
      p_role: role || null,
      p_limit: safeLimit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to load users.');
    }
    const items = Array.isArray(data) ? data : [];
    const last = items[items.length - 1] ?? null;
    return {
      items,
      hasMore: items.length >= safeLimit,
      nextCursor: last ? { cursorCreatedAt: last.created_at, cursorId: last.id } : null,
    };
  },

  async getUserDetails(userId) {
    if (!userId) throw new Error('User ID is required.');
    const client = assertClient();
    const { data, error } = await client.rpc('admin_get_user_details', {
      p_user_id: userId,
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to load user details.');
    }
    return Array.isArray(data) ? data[0] ?? null : data ?? null;
  },

  async setAccountStatus({ targetUserId, newStatus, reason }) {
    const client = assertClient();
    const { data, error } = await client.rpc('admin_set_account_status', {
      p_target_user_id: targetUserId,
      p_new_status: newStatus,
      p_reason: String(reason || '').trim(),
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to update account status.');
    }
    return data;
  },

  async setUserRole({ targetUserId, newRole, reason }) {
    const client = assertClient();
    const { data, error } = await client.rpc('admin_set_user_role', {
      p_target_user_id: targetUserId,
      p_new_role: newRole,
      p_reason: String(reason || '').trim(),
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to update user role.');
    }
    return data;
  },

  async listReports({
    status = null,
    targetType = null,
    limit = ADMIN_PAGE_SIZE,
    cursorCreatedAt = null,
    cursorId = null,
  } = {}) {
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || ADMIN_PAGE_SIZE, 1), 50);
    const { data, error } = await client.rpc('admin_list_reports', {
      p_status: status || null,
      p_target_type: targetType || null,
      p_limit: safeLimit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to load reports.');
    }
    const items = Array.isArray(data) ? data : [];
    const last = items[items.length - 1] ?? null;
    return {
      items,
      hasMore: items.length >= safeLimit,
      nextCursor: last ? { cursorCreatedAt: last.created_at, cursorId: last.id } : null,
    };
  },

  async resolveReport({ reportId, status, resolutionAction = 'none', moderatorNotes = '' }) {
    const client = assertClient();
    const effectiveAction =
      status === 'dismissed' ? 'dismissed' : resolutionAction || 'none';
    const { data, error } = await client.rpc('admin_resolve_report', {
      p_report_id: reportId,
      p_status: status,
      p_resolution_action: effectiveAction,
      p_moderator_notes: moderatorNotes?.trim() || null,
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to update report.');
    }
    return Boolean(data);
  },

  async moderateContent({ targetType, targetId, action, reason }) {
    const client = assertClient();
    const { data, error } = await client.rpc('admin_moderate_content', {
      p_target_type: targetType,
      p_target_id: targetId,
      p_action: action,
      p_reason: String(reason || '').trim(),
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to moderate content.');
    }
    return data;
  },

  async listModerationLogs({
    action = null,
    targetType = null,
    limit = ADMIN_PAGE_SIZE,
    cursorCreatedAt = null,
    cursorId = null,
  } = {}) {
    const client = assertClient();
    const safeLimit = Math.min(Math.max(Number(limit) || ADMIN_PAGE_SIZE, 1), 50);
    const { data, error } = await client.rpc('admin_list_moderation_logs', {
      p_action: action || null,
      p_target_type: targetType || null,
      p_limit: safeLimit,
      p_cursor_created_at: cursorCreatedAt,
      p_cursor_id: cursorId,
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to load moderation logs.');
    }
    const items = Array.isArray(data) ? data : [];
    const last = items[items.length - 1] ?? null;
    return {
      items,
      hasMore: items.length >= safeLimit,
      nextCursor: last ? { cursorCreatedAt: last.created_at, cursorId: last.id } : null,
    };
  },

  async getEditablePlatformSettings() {
    const client = assertClient();
    const { data, error } = await client
      .from('platform_settings')
      .select('key, value, description, updated_at')
      .in('key', EDITABLE_PLATFORM_SETTING_KEYS)
      .order('key', { ascending: true });
    if (error) {
      throw normalizeAdminError(error, 'Unable to load platform settings.');
    }
    return Array.isArray(data) ? data : [];
  },

  async updatePlatformSetting({ key, value, reason = '' }) {
    const client = assertClient();
    const { data, error } = await client.rpc('admin_update_platform_setting', {
      p_key: key,
      p_value: value,
      p_reason: String(reason || '').trim(),
    });
    if (error) {
      throw normalizeAdminError(error, 'Unable to update platform setting.');
    }
    return data;
  },
};
