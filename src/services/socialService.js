import { supabase } from '../config/supabase.js';
import { PUBLIC_PROFILE_COLUMNS as PROFILE_PUBLIC_COLUMNS } from './profileService.js';

export const SOCIAL_PUBLIC_PROFILE_COLUMNS =
  PROFILE_PUBLIC_COLUMNS ||
  'id, username, full_name, bio, avatar_bucket, avatar_path, website, is_private, account_status, followers_count, following_count, posts_count, reels_count, is_verified, created_at';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 29;

function clampPageSize(limit) {
  const parsed = Number(limit);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(Math.floor(parsed), MAX_PAGE_SIZE);
}

function createSocialError(message, code = 'SOCIAL_ERROR', cause = null) {
  const err = new Error(message);
  err.code = code;
  if (cause) {
    err.cause = cause;
  }
  return err;
}

function assertClient() {
  if (!supabase) {
    throw createSocialError(
      'Supabase client is not configured.',
      'CLIENT_NOT_CONFIGURED'
    );
  }
  return supabase;
}

async function requireCurrentUserId(client) {
  const { data, error } = await client.auth.getUser();
  if (error) {
    throw createSocialError(
      error.message || 'Authentication required.',
      'AUTH_ERROR',
      error
    );
  }
  const userId = data?.user?.id;
  if (!userId) {
    throw createSocialError(
      'You must be signed in to perform this action.',
      'UNAUTHENTICATED'
    );
  }
  return userId;
}

function assertTargetUserId(targetUserId, label = 'target user') {
  if (!targetUserId || typeof targetUserId !== 'string') {
    throw createSocialError(
      `Valid ${label} ID is required.`,
      'INVALID_ARGUMENT'
    );
  }
}

function normalizeCursor(cursor) {
  if (!cursor) return null;
  if (!cursor.createdAt || !cursor.id) {
    throw createSocialError(
      'Invalid pagination cursor.',
      'INVALID_CURSOR'
    );
  }
  return {
    createdAt: cursor.createdAt,
    id: cursor.id,
  };
}

function normalizeServiceError(error, fallbackMessage) {
  if (!error) {
    return createSocialError(fallbackMessage);
  }
  if (error.code === 'SOCIAL_ERROR' || error.code === 'AUTH_ERROR' || error.code === 'UNAUTHENTICATED' || error.code === 'INVALID_ARGUMENT' || error.code === 'SELF_ACTION') {
    return error;
  }

  const pgCode = error.code || '';
  const msg = String(error.message || '').toLowerCase();

  if (pgCode === '42501' || msg.includes('row-level security')) {
    return createSocialError(
      fallbackMessage,
      'POLICY_DENIED',
      error
    );
  }

  if (pgCode === '23505' || msg.includes('duplicate key')) {
    return createSocialError(
      'This relationship already exists.',
      'DUPLICATE',
      error
    );
  }

  if (msg.includes('failed to fetch') || msg.includes('network')) {
    return createSocialError(
      'Network error. Please check your connection and try again.',
      'NETWORK_ERROR',
      error
    );
  }

  return createSocialError(
    error.message || fallbackMessage,
    pgCode || 'UNKNOWN_ERROR',
    error
  );
}

function sanitizePostgrestFilterValue(value) {
  return String(value).replace(/[,()]/g, '');
}

function applyCompositeCursor(query, cursor) {
  const safe = normalizeCursor(cursor);
  if (!safe) return query;
  const ts = sanitizePostgrestFilterValue(safe.createdAt);
  const id = sanitizePostgrestFilterValue(safe.id);
  return query.or(
    `created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${id})`
  );
}

export const socialService = {
  async followUser(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    if (targetUserId === userId) {
      throw createSocialError('You cannot follow yourself.', 'SELF_ACTION');
    }

    const { data, error } = await client
      .from('follows')
      .insert({
        follower_id: userId,
        following_id: targetUserId,
      })
      .select('id, follower_id, following_id, created_at')
      .single();

    if (!error) {
      return {
        status: 'following',
        alreadyExisted: false,
        follow: data,
      };
    }

    if (error.code === '23505') {
      const { data: existing, error: fetchError } = await client
        .from('follows')
        .select('id, follower_id, following_id, created_at')
        .eq('follower_id', userId)
        .eq('following_id', targetUserId)
        .maybeSingle();
      if (fetchError) {
        throw normalizeServiceError(fetchError, 'Unable to verify follow status.');
      }
      return {
        status: 'following',
        alreadyExisted: true,
        follow: existing,
      };
    }

    throw normalizeServiceError(
      error,
      'Unable to follow this user. The account may be private, inactive, or unavailable.'
    );
  },

  async unfollowUser(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    const { data, error } = await client
      .from('follows')
      .delete()
      .eq('follower_id', userId)
      .eq('following_id', targetUserId)
      .select('id');

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to unfollow this user right now.'
      );
    }

    return {
      status: 'not_following',
      removed: Array.isArray(data) && data.length > 0,
    };
  },

  async requestFollow(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    if (targetUserId === userId) {
      throw createSocialError(
        'You cannot send a follow request to yourself.',
        'SELF_ACTION'
      );
    }

    const { data, error } = await client
      .from('follow_requests')
      .insert({
        requester_id: userId,
        target_id: targetUserId,
      })
      .select('id, requester_id, target_id, created_at')
      .single();

    if (!error) {
      return {
        status: 'requested',
        alreadyExisted: false,
        request: data,
      };
    }

    if (error.code === '23505') {
      const { data: existing, error: fetchError } = await client
        .from('follow_requests')
        .select('id, requester_id, target_id, created_at')
        .eq('requester_id', userId)
        .eq('target_id', targetUserId)
        .maybeSingle();
      if (fetchError) {
        throw normalizeServiceError(
          fetchError,
          'Unable to verify follow request status.'
        );
      }
      return {
        status: 'requested',
        alreadyExisted: true,
        request: existing,
      };
    }

    throw normalizeServiceError(
      error,
      'Unable to send follow request. This user may be unavailable, already followed, or blocked.'
    );
  },

  async respondToFollowRequest(requestId, action) {
    assertTargetUserId(requestId, 'follow request');
    if (action !== 'accept' && action !== 'reject') {
      throw createSocialError(
        'Action must be either accept or reject.',
        'INVALID_ARGUMENT'
      );
    }

    const client = assertClient();
    await requireCurrentUserId(client);

    const { data, error } = await client.rpc('respond_follow_request', {
      p_request_id: requestId,
      p_action: action,
    });

    if (error) {
      const msg = String(error.message || '').toLowerCase();
      if (msg.includes('not found')) {
        throw createSocialError(
          'This follow request is no longer pending.',
          'STALE_REQUEST',
          error
        );
      }
      if (msg.includes('blocked') || msg.includes('cannot be accepted')) {
        throw createSocialError(
          'This follow request cannot be accepted because one of the accounts is inactive or blocked.',
          'REQUEST_UNAVAILABLE',
          error
        );
      }
      throw normalizeServiceError(
        error,
        'Unable to process follow request.'
      );
    }

    return {
      requestId,
      action,
      result: data,
    };
  },

  async cancelFollowRequest(targetOrOptions) {
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    const requestId =
      typeof targetOrOptions === 'object' && targetOrOptions !== null
        ? targetOrOptions.requestId
        : null;
    const targetUserId =
      typeof targetOrOptions === 'object' && targetOrOptions !== null
        ? targetOrOptions.targetUserId
        : targetOrOptions;

    if (!requestId && !targetUserId) {
      throw createSocialError(
        'A follow request ID or target user ID is required.',
        'INVALID_ARGUMENT'
      );
    }

    let query = client
      .from('follow_requests')
      .delete()
      .eq('requester_id', userId);

    if (requestId) {
      query = query.eq('id', requestId);
    } else {
      query = query.eq('target_id', targetUserId);
    }

    const { data, error } = await query.select('id');

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to cancel follow request.'
      );
    }

    return {
      status: 'not_following',
      cancelled: Array.isArray(data) && data.length > 0,
    };
  },

  async getFollowers(userId, { limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    assertTargetUserId(userId, 'user');
    const client = assertClient();
    await requireCurrentUserId(client);

    const safeLimit = clampPageSize(limit);

    let query = client
      .from('follows')
      .select(
        `id, follower_id, following_id, created_at, profile:profiles!follows_follower_id_fkey(${SOCIAL_PUBLIC_PROFILE_COLUMNS})`
      )
      .eq('following_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(safeLimit + 1);

    query = applyCompositeCursor(query, cursor);

    const { data, error } = await query;
    if (error) {
      throw normalizeServiceError(error, 'Unable to load followers.');
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
    const lastRow = pageRows[pageRows.length - 1] || null;

    return {
      items: pageRows
        .filter((row) => Boolean(row.profile))
        .map((row) => ({
          followId: row.id,
          followedAt: row.created_at,
          profile: row.profile,
        })),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? { createdAt: lastRow.created_at, id: lastRow.id }
          : null,
    };
  },

  async getFollowing(userId, { limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    assertTargetUserId(userId, 'user');
    const client = assertClient();
    await requireCurrentUserId(client);

    const safeLimit = clampPageSize(limit);

    let query = client
      .from('follows')
      .select(
        `id, follower_id, following_id, created_at, profile:profiles!follows_following_id_fkey(${SOCIAL_PUBLIC_PROFILE_COLUMNS})`
      )
      .eq('follower_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(safeLimit + 1);

    query = applyCompositeCursor(query, cursor);

    const { data, error } = await query;
    if (error) {
      throw normalizeServiceError(error, 'Unable to load following list.');
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
    const lastRow = pageRows[pageRows.length - 1] || null;

    return {
      items: pageRows
        .filter((row) => Boolean(row.profile))
        .map((row) => ({
          followId: row.id,
          followedAt: row.created_at,
          profile: row.profile,
        })),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? { createdAt: lastRow.created_at, id: lastRow.id }
          : null,
    };
  },

  async removeFollower(followerUserId) {
    assertTargetUserId(followerUserId, 'follower');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    if (followerUserId === userId) {
      throw createSocialError(
        'You cannot remove yourself as a follower.',
        'SELF_ACTION'
      );
    }

    const { data, error } = await client
      .from('follows')
      .delete()
      .eq('follower_id', followerUserId)
      .eq('following_id', userId)
      .select('id');

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to remove follower right now.'
      );
    }

    return {
      removed: Array.isArray(data) && data.length > 0,
    };
  },

  async blockUser(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    if (targetUserId === userId) {
      throw createSocialError('You cannot block yourself.', 'SELF_ACTION');
    }

    const { error } = await client.rpc('block_user', {
      p_target_id: targetUserId,
    });

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to block this user right now.'
      );
    }

    return { blocked: true, targetUserId };
  },

  async unblockUser(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    const { data, error } = await client
      .from('blocks')
      .delete()
      .eq('blocker_id', userId)
      .eq('blocked_id', targetUserId)
      .select('id');

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to unblock this user right now.'
      );
    }

    return {
      unblocked: Array.isArray(data) && data.length > 0,
    };
  },

  async getBlockedUsers({ limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    const client = assertClient();
    await requireCurrentUserId(client);

    const safeLimit = clampPageSize(limit);
    const safeCursor = normalizeCursor(cursor);

    const { data, error } = await client.rpc('get_my_blocked_users', {
      p_limit: safeLimit + 1,
      p_cursor_created_at: safeCursor ? safeCursor.createdAt : null,
      p_cursor_id: safeCursor ? safeCursor.id : null,
    });

    if (error) {
      throw normalizeServiceError(
        error,
        'Unable to load blocked accounts.'
      );
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const items = hasMore ? rows.slice(0, safeLimit) : rows;
    const lastRow = items[items.length - 1] || null;

    return {
      items: items.map((row) => ({
        blockId: row.block_id,
        blockedAt: row.blocked_at,
        profile: {
          id: row.id,
          username: row.username,
          full_name: row.full_name,
          avatar_bucket: row.avatar_bucket,
          avatar_path: row.avatar_path,
          is_verified: Boolean(row.is_verified),
        },
      })),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? { createdAt: lastRow.blocked_at, id: lastRow.block_id }
          : null,
    };
  },

  async searchProfiles(
    query,
    { limit = DEFAULT_PAGE_SIZE, offset = 0 } = {}
  ) {
    const clean = (query || '').trim();
    if (!clean) {
      return {
        items: [],
        hasMore: false,
        nextOffset: 0,
      };
    }

    const client = assertClient();
    await requireCurrentUserId(client);

    const safeLimit = clampPageSize(limit);
    const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));

    const { data, error } = await client.rpc('search_profiles', {
      p_query: clean,
      p_limit: safeLimit + 1,
      p_offset: safeOffset,
    });

    if (error) {
      throw normalizeServiceError(error, 'Unable to search profiles right now.');
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const items = hasMore ? rows.slice(0, safeLimit) : rows;

    return {
      items,
      hasMore,
      nextOffset: safeOffset + items.length,
    };
  },

  async getRelationshipStatus(targetUserId) {
    assertTargetUserId(targetUserId, 'user');
    const client = assertClient();
    const userId = await requireCurrentUserId(client);

    if (targetUserId === userId) {
      return {
        isSelf: true,
        isFollowing: false,
        isFollowedBy: false,
        hasOutgoingRequest: false,
        outgoingRequestId: null,
        hasIncomingRequest: false,
        incomingRequestId: null,
        isBlockedByMe: false,
      };
    }

    const [
      outgoingFollowRes,
      incomingFollowRes,
      outgoingReqRes,
      incomingReqRes,
      blockRes,
    ] = await Promise.all([
      client
        .from('follows')
        .select('id')
        .eq('follower_id', userId)
        .eq('following_id', targetUserId)
        .maybeSingle(),
      client
        .from('follows')
        .select('id')
        .eq('follower_id', targetUserId)
        .eq('following_id', userId)
        .maybeSingle(),
      client
        .from('follow_requests')
        .select('id')
        .eq('requester_id', userId)
        .eq('target_id', targetUserId)
        .maybeSingle(),
      client
        .from('follow_requests')
        .select('id')
        .eq('requester_id', targetUserId)
        .eq('target_id', userId)
        .maybeSingle(),
      client
        .from('blocks')
        .select('id')
        .eq('blocker_id', userId)
        .eq('blocked_id', targetUserId)
        .maybeSingle(),
    ]);

    const firstError =
      outgoingFollowRes.error ||
      incomingFollowRes.error ||
      outgoingReqRes.error ||
      incomingReqRes.error ||
      blockRes.error;

    if (firstError) {
      throw normalizeServiceError(
        firstError,
        'Unable to determine relationship status.'
      );
    }

    return {
      isSelf: false,
      isFollowing: Boolean(outgoingFollowRes.data),
      isFollowedBy: Boolean(incomingFollowRes.data),
      hasOutgoingRequest: Boolean(outgoingReqRes.data),
      outgoingRequestId: outgoingReqRes.data?.id || null,
      hasIncomingRequest: Boolean(incomingReqRes.data),
      incomingRequestId: incomingReqRes.data?.id || null,
      isBlockedByMe: Boolean(blockRes.data),
    };
  },

  async getFollowRequests({
    direction = 'incoming',
    limit = DEFAULT_PAGE_SIZE,
    cursor = null,
  } = {}) {
    if (direction !== 'incoming' && direction !== 'outgoing') {
      throw createSocialError(
        'Follow request direction must be incoming or outgoing.',
        'INVALID_ARGUMENT'
      );
    }

    const client = assertClient();
    const userId = await requireCurrentUserId(client);
    const safeLimit = clampPageSize(limit);

    const isIncoming = direction === 'incoming';
    const profileJoin = isIncoming
      ? `profile:profiles!follow_requests_requester_id_fkey(${SOCIAL_PUBLIC_PROFILE_COLUMNS})`
      : `profile:profiles!follow_requests_target_id_fkey(${SOCIAL_PUBLIC_PROFILE_COLUMNS})`;

    let query = client
      .from('follow_requests')
      .select(`id, requester_id, target_id, created_at, ${profileJoin}`)
      .eq(isIncoming ? 'target_id' : 'requester_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(safeLimit + 1);

    query = applyCompositeCursor(query, cursor);

    const { data, error } = await query;
    if (error) {
      throw normalizeServiceError(error, 'Unable to load follow requests.');
    }

    const rows = Array.isArray(data) ? data : [];
    const hasMore = rows.length > safeLimit;
    const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
    const lastRow = pageRows[pageRows.length - 1] || null;

    return {
      items: pageRows
        .filter((row) => Boolean(row.profile))
        .map((row) => ({
          id: row.id,
          requesterId: row.requester_id,
          targetId: row.target_id,
          createdAt: row.created_at,
          direction,
          profile: row.profile,
        })),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? { createdAt: lastRow.created_at, id: lastRow.id }
          : null,
    };
  },
};
