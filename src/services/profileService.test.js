import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockFrom,
  mockSelect,
  mockInsert,
  mockUpdate,
  mockEq,
  mockIlike,
  mockMaybeSingle,
  mockSingle,
} = vi.hoisted(() => {
  const maybeSingle = vi.fn(async () => ({ data: { id: 'u1' }, error: null }));
  const single = vi.fn(async () => ({ data: { id: 'u1' }, error: null }));
  const eq = vi.fn();
  const ilike = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq, ilike, single, maybeSingle }));
  eq.mockImplementation(() => ({ maybeSingle, select }));
  const insert = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select, insert, update }));
  return {
    mockFrom: from,
    mockSelect: select,
    mockInsert: insert,
    mockUpdate: update,
    mockEq: eq,
    mockIlike: ilike,
    mockMaybeSingle: maybeSingle,
    mockSingle: single,
  };
});

vi.mock('../config/supabase.js', () => ({
  supabase: {
    from: mockFrom,
  },
}));

import {
  PUBLIC_PROFILE_COLUMNS,
  SELF_PROFILE_COLUMNS,
  profileService,
} from './profileService.js';

const RESTRICTED_COLUMNS = [
  'auth_sync_status',
  'privacy_sync_status',
  'last_seen_at',
];

function parseColumns(colList) {
  return colList
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
}

describe('profileService safe column projections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defines exact 17-column SELF_PROFILE_COLUMNS without restricted columns or wildcards', () => {
    const cols = parseColumns(SELF_PROFILE_COLUMNS);
    expect(cols).toEqual([
      'id',
      'username',
      'full_name',
      'bio',
      'avatar_bucket',
      'avatar_path',
      'website',
      'is_private',
      'account_status',
      'show_activity_status',
      'followers_count',
      'following_count',
      'posts_count',
      'reels_count',
      'is_verified',
      'created_at',
      'updated_at',
    ]);
    expect(cols).toHaveLength(17);
    for (const restricted of RESTRICTED_COLUMNS) {
      expect(cols).not.toContain(restricted);
    }
    expect(SELF_PROFILE_COLUMNS).not.toContain('*');
  });

  it('defines PUBLIC_PROFILE_COLUMNS without internal sync or activity status columns', () => {
    const cols = parseColumns(PUBLIC_PROFILE_COLUMNS);
    expect(cols).toEqual([
      'id',
      'username',
      'full_name',
      'bio',
      'avatar_bucket',
      'avatar_path',
      'website',
      'is_private',
      'account_status',
      'followers_count',
      'following_count',
      'posts_count',
      'reels_count',
      'is_verified',
      'created_at',
    ]);
    for (const restricted of [
      ...RESTRICTED_COLUMNS,
      'show_activity_status',
      'updated_at',
    ]) {
      expect(cols).not.toContain(restricted);
    }
    expect(PUBLIC_PROFILE_COLUMNS).not.toContain('*');
  });

  it('uses explicit safe column lists in every profiles query and never calls wildcard select()', async () => {
    await profileService.getMyProfile('user-1');
    await profileService.getProfileByUsername('tester');
    await profileService.createProfile({
      id: 'user-1',
      username: 'tester',
      fullName: 'Test User',
    });
    await profileService.updateProfile('user-1', {
      bio: 'Updated bio',
      account_status: 'suspended',
      auth_sync_status: 'pending_ban',
      privacy_sync_status: 'migrating_to_private',
      is_verified: true,
      followers_count: 999,
    });

    expect(mockFrom).toHaveBeenCalledTimes(4);
    expect(mockFrom).toHaveBeenCalledWith('profiles');
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({ bio: 'Updated bio' });
    expect(mockMaybeSingle).toHaveBeenCalledTimes(2);
    expect(mockSingle).toHaveBeenCalledTimes(2);
    expect(mockIlike).toHaveBeenCalledTimes(1);
    expect(mockEq).toHaveBeenCalledTimes(2);

    expect(mockSelect).toHaveBeenCalledTimes(4);
    for (const call of mockSelect.mock.calls) {
      const arg = call[0];
      expect(typeof arg).toBe('string');
      expect(arg.trim().length).toBeGreaterThan(0);
      expect(arg).not.toContain('*');
      for (const restricted of RESTRICTED_COLUMNS) {
        expect(arg).not.toContain(restricted);
      }
    }

    expect(mockSelect.mock.calls[0][0]).toBe(SELF_PROFILE_COLUMNS);
    expect(mockSelect.mock.calls[1][0]).toBe(PUBLIC_PROFILE_COLUMNS);
    expect(mockSelect.mock.calls[2][0]).toBe(SELF_PROFILE_COLUMNS);
    expect(mockSelect.mock.calls[3][0]).toBe(SELF_PROFILE_COLUMNS);
  });
});
