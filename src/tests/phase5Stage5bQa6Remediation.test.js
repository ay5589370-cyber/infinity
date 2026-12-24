import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const migration16Path = path.resolve(
  process.cwd(),
  'supabase/migrations/20261222090500_fix_get_reels_feed_profile_columns.sql'
);
const profilesSchemaPath = path.resolve(
  process.cwd(),
  'supabase/migrations/20261215225000_phase2_core_schemas_and_tables.sql'
);
const migration16Sql = fs.readFileSync(migration16Path, 'utf8');
const profilesSchemaSql = fs.readFileSync(profilesSchemaPath, 'utf8');

/**
 * Reference model of public.get_reels_feed() aligned with Migration 16 SQL,
 * verifying profile mapping, null/empty fallbacks, pagination, filters, and auth/visibility.
 */
function simulateGetReelsFeed({
  viewerId,
  activeUsers = new Set(),
  canViewUserContent = () => false,
  profiles = [],
  reels = [],
  mode = 'feed',
  limit = 15,
  cursorCreatedAt = null,
  cursorId = null,
  cursorViews = null,
  cursorLikes = null,
  authorId = null,
}) {
  if (!viewerId || !activeUsers.has(viewerId)) {
    const err = new Error('Authentication or active account required');
    err.code = '42501';
    throw err;
  }

  const normalizedMode = (mode ?? '').trim() || 'feed';
  if (normalizedMode !== 'feed' && normalizedMode !== 'trending') {
    const err = new Error('Unsupported reels feed mode');
    err.code = '22023';
    throw err;
  }

  const clampedLimit = Math.min(Math.max(limit ?? 15, 1), 30);
  const profileById = new Map(profiles.map((p) => [p.id, p]));

  const joined = reels
    .filter((r) => r.status === 'active')
    .filter((r) => !authorId || r.user_id === authorId)
    .filter((r) => canViewUserContent(viewerId, r.user_id))
    .map((r) => {
      const p = profileById.get(r.user_id);
      if (!p) return null;
      const trimmedFullName = typeof p.full_name === 'string' ? p.full_name.trim() : '';
      return {
        id: r.id,
        user_id: r.user_id,
        username: p.username,
        display_name: trimmedFullName || p.username,
        avatar_bucket: p.avatar_bucket ?? null,
        avatar_path: p.avatar_path ?? null,
        views_count: r.views_count,
        likes_count: r.likes_count,
        created_at: r.created_at,
      };
    })
    .filter(Boolean);

  if (normalizedMode === 'trending') {
    return joined
      .filter((r) => {
        if (cursorViews === null) return true;
        if (r.views_count !== cursorViews) return r.views_count < cursorViews;
        if (r.likes_count !== cursorLikes) return r.likes_count < cursorLikes;
        if (r.created_at !== cursorCreatedAt) return r.created_at < cursorCreatedAt;
        return r.id < cursorId;
      })
      .sort((a, b) => {
        if (b.views_count !== a.views_count) return b.views_count - a.views_count;
        if (b.likes_count !== a.likes_count) return b.likes_count - a.likes_count;
        if (b.created_at !== a.created_at) return b.created_at.localeCompare(a.created_at);
        return b.id.localeCompare(a.id);
      })
      .slice(0, clampedLimit);
  }

  return joined
    .filter((r) => {
      if (cursorCreatedAt === null) return true;
      if (r.created_at !== cursorCreatedAt) return r.created_at < cursorCreatedAt;
      return r.id < cursorId;
    })
    .sort((a, b) => {
      if (b.created_at !== a.created_at) return b.created_at.localeCompare(a.created_at);
      return b.id.localeCompare(a.id);
    })
    .slice(0, clampedLimit);
}

describe('Phase 5 Stage 5B QA-6 Remediation — Migration 16 get_reels_feed()', () => {
  it('replaces non-existent p.display_name and p.avatar_url with authoritative public.profiles columns', () => {
    expect(profilesSchemaSql).toContain('full_name text');
    expect(profilesSchemaSql).toContain('avatar_bucket text');
    expect(profilesSchemaSql).toContain('avatar_path text');
    expect(profilesSchemaSql).not.toContain('display_name');
    expect(profilesSchemaSql).not.toContain('avatar_url');

    const migration16Body = migration16Sql.replace(/--.*$/gm, '');
    expect(migration16Body).not.toContain('p.display_name');
    expect(migration16Body).not.toContain('p.avatar_url');
    expect(migration16Body).not.toContain('avatar_url text');

    expect(migration16Sql).toContain(
      "COALESCE(NULLIF(pg_catalog.btrim(p.full_name), ''), p.username) AS display_name"
    );
    expect(migration16Sql).toContain('avatar_bucket text,');
    expect(migration16Sql).toContain('avatar_path text,');
    expect(migration16Sql).toContain('p.avatar_bucket,');
    expect(migration16Sql).toContain('p.avatar_path,');
  });

  it('preserves idempotent drop/recreate, SECURITY DEFINER, empty search_path, postgres owner, and authenticated-only execute grant', () => {
    expect(migration16Sql).toContain(
      'DROP FUNCTION IF EXISTS public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid);'
    );
    expect(migration16Sql).toContain('SECURITY DEFINER');
    expect(migration16Sql).toContain("SET search_path = ''");
    expect(migration16Sql).toContain(
      'ALTER FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) OWNER TO postgres;'
    );
    expect(migration16Sql).toContain(
      'REVOKE ALL ON FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(migration16Sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_reels_feed(text, integer, timestamptz, uuid, bigint, integer, uuid) TO authenticated;'
    );
  });

  it('maps existing profile schema, handles missing/null full_name and avatar fields', () => {
    const profiles = [
      {
        id: 'u1',
        username: 'qa_public_a',
        full_name: '  QA Public A  ',
        avatar_bucket: 'avatars',
        avatar_path: 'u1/avatar.webp',
      },
      {
        id: 'u2',
        username: 'qa_public_b',
        full_name: null,
        avatar_bucket: 'avatars',
        avatar_path: null,
      },
      {
        id: 'u3',
        username: 'qa_public_c',
        full_name: '   ',
        avatar_bucket: null,
        avatar_path: null,
      },
    ];
    const reels = [
      { id: 'r1', user_id: 'u1', status: 'active', views_count: 10, likes_count: 2, created_at: '2026-12-22T10:00:00Z' },
      { id: 'r2', user_id: 'u2', status: 'active', views_count: 20, likes_count: 1, created_at: '2026-12-22T11:00:00Z' },
      { id: 'r3', user_id: 'u3', status: 'active', views_count: 5, likes_count: 0, created_at: '2026-12-22T12:00:00Z' },
    ];

    const rows = simulateGetReelsFeed({
      viewerId: 'u1',
      activeUsers: new Set(['u1']),
      canViewUserContent: () => true,
      profiles,
      reels,
    });

    expect(rows.map((r) => ({ id: r.id, display_name: r.display_name, avatar_bucket: r.avatar_bucket, avatar_path: r.avatar_path }))).toEqual([
      { id: 'r3', display_name: 'qa_public_c', avatar_bucket: null, avatar_path: null },
      { id: 'r2', display_name: 'qa_public_b', avatar_bucket: 'avatars', avatar_path: null },
      { id: 'r1', display_name: 'QA Public A', avatar_bucket: 'avatars', avatar_path: 'u1/avatar.webp' },
    ]);
  });

  it('enforces feed/trending pagination, author filter, active-user auth, and visibility rules', () => {
    const profiles = [
      { id: 'u1', username: 'qa_public_a', full_name: 'A', avatar_bucket: 'avatars', avatar_path: null },
      { id: 'u2', username: 'qa_private_c', full_name: 'C', avatar_bucket: 'avatars', avatar_path: null },
    ];
    const reels = [
      { id: 'r1', user_id: 'u1', status: 'active', views_count: 50, likes_count: 5, created_at: '2026-12-22T10:00:00Z' },
      { id: 'r2', user_id: 'u1', status: 'active', views_count: 100, likes_count: 1, created_at: '2026-12-22T09:00:00Z' },
      { id: 'r3', user_id: 'u1', status: 'soft_deleted', views_count: 999, likes_count: 99, created_at: '2026-12-22T12:00:00Z' },
      { id: 'r4', user_id: 'u2', status: 'active', views_count: 200, likes_count: 10, created_at: '2026-12-22T11:00:00Z' },
    ];

    expect(() =>
      simulateGetReelsFeed({ viewerId: 'suspended', activeUsers: new Set(['u1']), profiles, reels })
    ).toThrow(/Authentication or active account required/);

    const visibleFeed = simulateGetReelsFeed({
      viewerId: 'u1',
      activeUsers: new Set(['u1']),
      canViewUserContent: (_viewer, owner) => owner === 'u1',
      profiles,
      reels,
      mode: 'trending',
      limit: 1,
    });
    expect(visibleFeed.map((r) => r.id)).toEqual(['r2']);

    const page2 = simulateGetReelsFeed({
      viewerId: 'u1',
      activeUsers: new Set(['u1']),
      canViewUserContent: (_viewer, owner) => owner === 'u1',
      profiles,
      reels,
      mode: 'trending',
      limit: 1,
      cursorViews: visibleFeed[0].views_count,
      cursorLikes: visibleFeed[0].likes_count,
      cursorCreatedAt: visibleFeed[0].created_at,
      cursorId: visibleFeed[0].id,
    });
    expect(page2.map((r) => r.id)).toEqual(['r1']);

    const authorFiltered = simulateGetReelsFeed({
      viewerId: 'u1',
      activeUsers: new Set(['u1']),
      canViewUserContent: () => true,
      profiles,
      reels,
      authorId: 'u2',
    });
    expect(authorFiltered.map((r) => r.id)).toEqual(['r4']);
  });
});
