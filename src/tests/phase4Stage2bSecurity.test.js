import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  copyStorageObjectSafely,
  deleteSourceObjectVerified,
  handlePrivacySyncRequest,
  verifyDestinationObject,
} from '../../supabase/functions/sync-account-media-privacy/worker.ts';

function makeStorageApiError(message, status, statusCode, code) {
  const err = new Error(message);
  err.name = 'StorageApiError';
  err.status = status;
  err.statusCode = String(statusCode);
  err.code = code;
  return err;
}

/**
 * In-memory mock implementing realistic @supabase/storage-js semantics:
 * - `.exists()` returns `{ data: true, error: null }` when present
 * - `.exists()` returns `{ data: false, error: StorageApiError(NoSuchKey, 404) }` when absent
 * - `.exists()` THROWS on non-404 API/permission/network errors (matching StorageFileApi.ts:1027-1040)
 */
function createMockSupabase({
  authUsers = {},
  profiles = {},
  userRoles = {},
  jobs = [],
  postMedia = [],
  cleanupItems = [],
  initialObjects = {},
  behaviors = {},
}) {
  const db = {
    profiles: structuredClone(profiles),
    userRoles: structuredClone(userRoles),
    jobs: structuredClone(jobs),
    postMedia: structuredClone(postMedia),
    cleanupItems: structuredClone(cleanupItems),
    objects: structuredClone(initialObjects),
    removeCalls: [],
  };

  let idSeq = 1;
  const nextId = () => `cleanup-id-${idSeq++}`;

  const storage = {
    from(bucket) {
      if (!db.objects[bucket]) db.objects[bucket] = {};
      return {
        async info(objectPath) {
          if (behaviors.infoError?.[bucket]?.[objectPath]) {
            return {
              data: null,
              error: makeStorageApiError(behaviors.infoError[bucket][objectPath], 500, '500', 'InternalError'),
            };
          }
          const obj = db.objects[bucket][objectPath];
          if (!obj) {
            return {
              data: null,
              error: makeStorageApiError('Object not found', 404, '404', 'NoSuchKey'),
            };
          }
          return { data: { ...obj }, error: null };
        },
        async exists(objectPath) {
          const custom = behaviors.existsOverride?.[bucket]?.[objectPath]?.();
          if (custom) return custom;

          const thrownErr = behaviors.existsThrow?.[bucket]?.shift?.();
          if (thrownErr) {
            throw thrownErr;
          }

          if (behaviors.existsNon404Return?.[bucket]?.[objectPath]) {
            return {
              data: false,
              error: behaviors.existsNon404Return[bucket][objectPath],
            };
          }

          if (behaviors.existsMalformed?.[bucket]?.[objectPath]) {
            return behaviors.existsMalformed[bucket][objectPath];
          }

          const obj = db.objects[bucket][objectPath];
          if (!obj) {
            return {
              data: false,
              error: makeStorageApiError('Object not found', 404, '404', 'NoSuchKey'),
            };
          }
          return { data: true, error: null };
        },
        async download(objectPath) {
          const obj = db.objects[bucket][objectPath];
          if (!obj) {
            return { data: null, error: makeStorageApiError('Download source missing', 404, '404', 'NoSuchKey') };
          }
          return {
            data: { size: obj.size, type: obj.contentType },
            error: null,
          };
        },
        async upload(objectPath, blob, opts) {
          if (behaviors.uploadError?.[bucket]?.[objectPath]) {
            return { data: null, error: makeStorageApiError(behaviors.uploadError[bucket][objectPath], 500, '500') };
          }
          if (db.objects[bucket][objectPath] && !opts?.upsert) {
            return { data: null, error: makeStorageApiError('The resource already exists', 409, '409', 'ResourceAlreadyExists') };
          }
          const storedSize = behaviors.overrideUploadedSize?.[bucket]?.[objectPath] ?? blob.size;
          const storedType = behaviors.overrideUploadedType?.[bucket]?.[objectPath] ?? opts?.contentType;
          db.objects[bucket][objectPath] = {
            name: objectPath,
            bucketId: bucket,
            size: storedSize,
            contentType: storedType,
            metadata: { size: storedSize, mimetype: storedType, contentLength: storedSize },
          };
          return { data: { path: objectPath }, error: null };
        },
        async remove(paths) {
          db.removeCalls.push({ bucket, paths: [...paths] });
          const removed = [];
          for (const objectPath of paths) {
            const failErr = behaviors.removeFailures?.[bucket]?.shift?.();
            if (failErr) {
              return {
                data: null,
                error: typeof failErr === 'string' ? makeStorageApiError(failErr, 503, '503') : failErr,
              };
            }
            if (behaviors.silentRemoveMiss?.[bucket]?.[objectPath]) {
              return { data: [], error: null };
            }
            if (db.objects[bucket][objectPath]) {
              removed.push({ name: objectPath });
              delete db.objects[bucket][objectPath];
            }
          }
          return { data: removed, error: null };
        },
      };
    },
  };

  function makeQuery(table) {
    const state = {
      filters: [],
      inFilters: [],
      neqFilters: [],
      orExpr: null,
      orderField: null,
      orderAsc: true,
      limitCount: null,
      head: false,
      countMode: null,
      op: 'select',
      payload: null,
      ignoreDuplicates: false,
    };

    const matchRow = (row) => {
      for (const [k, v] of state.filters) {
        if (k === 'posts.user_id') {
          if (row.owner_id !== v) return false;
        } else if (row[k] !== v) {
          return false;
        }
      }
      for (const [k, vals] of state.inFilters) {
        if (!vals.includes(row[k])) return false;
      }
      for (const [k, v] of state.neqFilters) {
        if (row[k] === v) return false;
      }
      if (state.orExpr && table === 'post_media') {
        const matchStorage = state.orExpr.match(/storage_bucket\.neq\.([^,]+)/);
        const matchThumb = state.orExpr.match(/thumbnail_bucket\.neq\.([^)]+)/);
        const targetBucket = matchStorage?.[1];
        const targetThumb = matchThumb?.[1];
        const mainMismatch = row.storage_bucket !== targetBucket;
        const thumbMismatch = row.thumbnail_path != null && row.thumbnail_bucket !== targetThumb;
        if (!mainMismatch && !thumbMismatch) return false;
      }
      return true;
    };

    const getRows = () => {
      if (table === 'profiles') return Object.values(db.profiles);
      if (table === 'user_roles') return Object.values(db.userRoles);
      if (table === 'media_privacy_migrations') return db.jobs;
      if (table === 'post_media') return db.postMedia;
      if (table === 'media_privacy_cleanup_items') return db.cleanupItems;
      return [];
    };

    const execute = async () => {
      if (state.op === 'select') {
        let rows = getRows().filter(matchRow);
        if (state.orderField) {
          rows = [...rows].sort((a, b) =>
            state.orderAsc
              ? String(a[state.orderField]).localeCompare(String(b[state.orderField]))
              : String(b[state.orderField]).localeCompare(String(a[state.orderField]))
          );
        }
        const total = rows.length;
        if (state.limitCount != null) {
          rows = rows.slice(0, state.limitCount);
        }
        if (state.head && state.countMode === 'exact') {
          return { data: null, count: total, error: null };
        }
        return {
          data: rows.map((r) => (table === 'post_media' ? { ...r, posts: { user_id: r.owner_id } } : { ...r })),
          count: total,
          error: null,
        };
      }

      if (state.op === 'upsert' && table === 'media_privacy_cleanup_items') {
        if (behaviors.cleanupUpsertError) {
          return { data: null, error: { message: behaviors.cleanupUpsertError } };
        }
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        for (const item of items) {
          const exists = db.cleanupItems.some(
            (c) =>
              c.migration_id === item.migration_id &&
              c.source_bucket === item.source_bucket &&
              c.object_path === item.object_path
          );
          if (!exists) {
            db.cleanupItems.push({ id: nextId(), retry_count: 0, last_error: null, ...item });
          }
        }
        return { data: [], error: null };
      }

      if (state.op === 'update') {
        if (table === 'profiles' && state.payload?.privacy_sync_status === 'idle' && behaviors.profileIdleError) {
          return { data: null, error: { message: behaviors.profileIdleError } };
        }
        const rows = getRows().filter(matchRow);
        for (const r of rows) {
          Object.assign(r, state.payload);
        }
        return { data: rows.map((r) => ({ ...r })), error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select(_cols, opts = {}) {
        state.head = Boolean(opts.head);
        state.countMode = opts.count ?? null;
        return builder;
      },
      update(payload) {
        state.op = 'update';
        state.payload = payload;
        return builder;
      },
      upsert(payload, opts = {}) {
        state.op = 'upsert';
        state.payload = payload;
        state.ignoreDuplicates = Boolean(opts.ignoreDuplicates);
        return builder;
      },
      eq(col, val) {
        state.filters.push([col, val]);
        return builder;
      },
      in(col, vals) {
        state.inFilters.push([col, vals]);
        return builder;
      },
      neq(col, val) {
        state.neqFilters.push([col, val]);
        return builder;
      },
      or(expr) {
        state.orExpr = expr;
        return builder;
      },
      order(col, opts = {}) {
        state.orderField = col;
        state.orderAsc = opts.ascending ?? true;
        return builder;
      },
      limit(n) {
        state.limitCount = n;
        return builder;
      },
      async maybeSingle() {
        const res = await execute();
        if (res.error) return res;
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };

    return builder;
  }

  return {
    db,
    client: {
      auth: {
        async getUser(token) {
          const user = authUsers[token];
          return user
            ? { data: { user }, error: null }
            : { data: { user: null }, error: { message: 'Invalid JWT' } };
        },
      },
      from(table) {
        return makeQuery(table);
      },
      storage,
    },
  };
}

function makeRequest(token, body = {}) {
  return new Request('https://example.supabase.co/functions/v1/sync-account-media-privacy', {
    method: 'POST',
    headers: {
      Authorization: token ? `Bearer ${token}` : '',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

describe('Phase 4 Stage 2C — Mocked Edge Function SDK, Cleanup & Retry Regression Tests', () => {
  const userId = '11111111-1111-1111-1111-111111111111';
  const otherId = '22222222-2222-2222-2222-222222222222';
  const postId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const objPath = `${userId}/${postId}/photo_1.jpg`;
  const thumbPath = `${userId}/${postId}_thumb_1.webp`;

  it('1 & 3. handles realistic SDK .exists() 404/NoSuchKey for deleted-verified and already-absent objects', async () => {
    const { client: c1 } = createMockSupabase({
      initialObjects: {
        'public-posts': {
          [objPath]: { name: objPath, bucketId: 'public-posts', size: 1024, contentType: 'image/jpeg' },
        },
      },
    });
    const deletedRes = await deleteSourceObjectVerified(c1, 'public-posts', objPath);
    expect(deletedRes).toEqual({ deleted: true, outcome: 'deleted_verified', errorMessage: null });

    const { client: c2 } = createMockSupabase({ initialObjects: { 'public-posts': {} } });
    const absentRes = await deleteSourceObjectVerified(c2, 'public-posts', objPath);
    expect(absentRes).toEqual({ deleted: true, outcome: 'already_absent', errorMessage: null });
  });

  it('2 & 4. handles thrown non-404 .exists() errors, permission failures, unexpected responses, and still-present objects safely', async () => {
    // Thrown 500 from .exists()
    const { client: c500 } = createMockSupabase({
      behaviors: {
        existsThrow: {
          'public-posts': [makeStorageApiError('Gateway timeout', 504, '504', 'GatewayTimeout')],
        },
      },
    });
    const res500 = await deleteSourceObjectVerified(c500, 'public-posts', objPath);
    expect(res500.deleted).toBe(false);
    expect(res500.outcome).toBe('api_or_network_failure');

    // Permission failure on .remove() (403 AccessDenied)
    const { client: c403 } = createMockSupabase({
      behaviors: {
        removeFailures: {
          'public-posts': [makeStorageApiError('Forbidden', 403, '403', 'AccessDenied')],
        },
      },
    });
    const res403 = await deleteSourceObjectVerified(c403, 'public-posts', objPath);
    expect(res403.deleted).toBe(false);
    expect(res403.outcome).toBe('permission_failure');

    // Unexpected non-404 error returned alongside data: false
    const { client: cNon404 } = createMockSupabase({
      behaviors: {
        existsNon404Return: {
          'public-posts': { [objPath]: makeStorageApiError('Internal glitch', 500, '500') },
        },
      },
    });
    const resNon404 = await deleteSourceObjectVerified(cNon404, 'public-posts', objPath);
    expect(resNon404.deleted).toBe(false);
    expect(resNon404.outcome).toBe('unexpected_response');

    // Unexpected non-boolean SDK response
    const { client: cBadShape } = createMockSupabase({
      behaviors: {
        existsMalformed: {
          'public-posts': { [objPath]: { data: 'invalid', error: null } },
        },
      },
    });
    const resBadShape = await deleteSourceObjectVerified(cBadShape, 'public-posts', objPath);
    expect(resBadShape.deleted).toBe(false);
    expect(resBadShape.outcome).toBe('unexpected_response');

    // Object still present after silent remove miss
    const { client: cPresent } = createMockSupabase({
      initialObjects: {
        'public-posts': { [objPath]: { name: objPath, bucketId: 'public-posts', size: 1024, contentType: 'image/jpeg' } },
      },
      behaviors: {
        silentRemoveMiss: { 'public-posts': { [objPath]: true } },
      },
    });
    const resPresent = await deleteSourceObjectVerified(cPresent, 'public-posts', objPath);
    expect(resPresent.deleted).toBe(false);
    expect(resPresent.outcome).toBe('still_exists');
  });

  it('rejects unauthenticated, suspended, and unauthorized cross-user callers', async () => {
    const { client } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId }, 'tok-susp': { id: otherId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: true, privacy_sync_status: 'migrating_to_private' },
        [otherId]: { id: otherId, account_status: 'suspended', is_private: false, privacy_sync_status: 'idle' },
      },
      userRoles: {
        [userId]: { user_id: userId, role: 'user' },
        [otherId]: { user_id: otherId, role: 'user' },
      },
    });

    expect((await handlePrivacySyncRequest(makeRequest(''), { supabaseAdmin: client })).status).toBe(401);
    expect((await handlePrivacySyncRequest(makeRequest('tok-susp'), { supabaseAdmin: client })).status).toBe(403);
    expect(
      (await handlePrivacySyncRequest(makeRequest('tok-user', { targetUserId: otherId }), { supabaseAdmin: client })).status
    ).toBe(403);
  });

  it('5 & 11. transitions to cleanup_pending when thumbnail cleanup throws non-404 error, then completes on retry', async () => {
    const { client, db } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: true, privacy_sync_status: 'migrating_to_private' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [
        {
          id: 'job-thumb-retry',
          user_id: userId,
          direction: 'to_private',
          status: 'pending',
          total_items: 1,
          migrated_items: 0,
          retry_count: 0,
          created_at: '2026-12-19T08:00:00Z',
        },
      ],
      postMedia: [
        {
          id: 'pm-1',
          post_id: postId,
          owner_id: userId,
          storage_bucket: 'public-posts',
          object_path: objPath,
          thumbnail_bucket: 'public-thumbnails',
          thumbnail_path: thumbPath,
          mime_type: 'image/jpeg',
          byte_size: 2048,
        },
      ],
      initialObjects: {
        'public-posts': { [objPath]: { name: objPath, bucketId: 'public-posts', size: 2048, contentType: 'image/jpeg' } },
        'public-thumbnails': { [thumbPath]: { name: thumbPath, bucketId: 'public-thumbnails', size: 512, contentType: 'image/webp' } },
      },
      behaviors: {
        existsThrow: {
          'public-thumbnails': [makeStorageApiError('Upstream 502 during exists check', 502, '502')],
        },
      },
    });

    const firstRes = await handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: client });
    expect(firstRes.status).toBe(500);
    const firstBody = await firstRes.json();
    expect(firstBody.status).toBe('cleanup_pending');
    expect(db.jobs[0].status).toBe('cleanup_pending');
    expect(db.profiles[userId].privacy_sync_status).toBe('failed');
    expect(db.cleanupItems.find((c) => c.source_bucket === 'public-posts')?.status).toBe('deleted');
    expect(db.cleanupItems.find((c) => c.source_bucket === 'public-thumbnails')?.status).toBe('failed');

    // Retry run completes cleanly via realistic 404 NoSuchKey absence confirmation
    const retryRes = await handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: client });
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()).status).toBe('completed');
    expect(db.jobs[0].status).toBe('completed');
    expect(db.profiles[userId].privacy_sync_status).toBe('idle');
    expect(db.cleanupItems.every((c) => c.status === 'deleted')).toBe(true);
  });

  it('7. refuses retry with 409 when migration direction disagrees with current account privacy', async () => {
    const { client, db } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        // Profile is public (is_private=false -> expects to_public), while stale job says to_private
        [userId]: { id: userId, account_status: 'active', is_private: false, privacy_sync_status: 'failed' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [
        {
          id: 'job-mismatch',
          user_id: userId,
          direction: 'to_private',
          status: 'failed',
          total_items: 1,
          migrated_items: 1,
          retry_count: 1,
          created_at: '2026-12-19T08:00:00Z',
        },
      ],
      cleanupItems: [
        {
          id: 'cu-1',
          migration_id: 'job-mismatch',
          user_id: userId,
          post_media_id: 'pm-1',
          source_bucket: 'public-posts',
          object_path: objPath,
          status: 'pending',
          retry_count: 0,
        },
      ],
      initialObjects: {
        'public-posts': { [objPath]: { name: objPath, bucketId: 'public-posts', size: 2048, contentType: 'image/jpeg' } },
      },
    });

    const res = await handlePrivacySyncRequest(makeRequest('tok-user', { jobId: 'job-mismatch' }), { supabaseAdmin: client });
    expect(res.status).toBe(409);
    expect(db.removeCalls).toHaveLength(0);
    expect(db.objects['public-posts'][objPath]).toBeDefined();
  });

  it('8. blocks source deletion when cleanup item is still actively referenced by post_media', async () => {
    const { client, db } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: true, privacy_sync_status: 'failed' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [
        {
          id: 'job-ref-guard',
          user_id: userId,
          direction: 'to_private',
          status: 'cleanup_pending',
          total_items: 1,
          migrated_items: 1,
          retry_count: 1,
          created_at: '2026-12-19T08:00:00Z',
        },
      ],
      // post_media row already migrated its primary bucket, EXCEPT another post_media still references public-posts/objPath
      postMedia: [
        {
          id: 'pm-1',
          post_id: postId,
          owner_id: userId,
          storage_bucket: 'private-posts',
          object_path: objPath,
          thumbnail_bucket: null,
          thumbnail_path: null,
          mime_type: 'image/jpeg',
          byte_size: 2048,
        },
        {
          id: 'pm-other',
          post_id: postId,
          owner_id: otherId,
          storage_bucket: 'public-posts',
          object_path: objPath,
          thumbnail_bucket: null,
          thumbnail_path: null,
          mime_type: 'image/jpeg',
          byte_size: 2048,
        },
      ],
      cleanupItems: [
        {
          id: 'cu-active-ref',
          migration_id: 'job-ref-guard',
          user_id: userId,
          post_media_id: 'pm-1',
          source_bucket: 'public-posts',
          object_path: objPath,
          status: 'pending',
          retry_count: 0,
        },
      ],
      initialObjects: {
        'public-posts': { [objPath]: { name: objPath, bucketId: 'public-posts', size: 2048, contentType: 'image/jpeg' } },
      },
    });

    const res = await handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: client });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.status).toBe('cleanup_pending');
    expect(db.removeCalls).toHaveLength(0);
    expect(db.objects['public-posts'][objPath]).toBeDefined();
    expect(db.cleanupItems[0].status).toBe('failed');
    expect(db.cleanupItems[0].last_error).toMatch(/still referenced by post_media/i);
  });

  it('9. rejects stale jobId when a newer migration exists and blocks idle reset when unresolved items remain', async () => {
    const { client, db } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: false, privacy_sync_status: 'migrating_to_public' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [
        {
          id: 'job-old',
          user_id: userId,
          direction: 'to_private',
          status: 'completed',
          total_items: 1,
          migrated_items: 1,
          created_at: '2026-12-19T07:00:00Z',
        },
        {
          id: 'job-newer',
          user_id: userId,
          direction: 'to_public',
          status: 'pending',
          total_items: 1,
          migrated_items: 0,
          created_at: '2026-12-19T08:00:00Z',
        },
      ],
    });

    const staleRes = await handlePrivacySyncRequest(makeRequest('tok-user', { jobId: 'job-old' }), { supabaseAdmin: client });
    expect(staleRes.status).toBe(409);

    // Also test !job path when unresolved cleanup items remain
    db.jobs = [];
    db.cleanupItems = [
      {
        id: 'cu-orphan',
        migration_id: 'gone',
        user_id: userId,
        post_media_id: 'pm-1',
        source_bucket: 'public-posts',
        object_path: objPath,
        status: 'pending',
      },
    ];
    const noJobRes = await handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: client });
    expect(noJobRes.status).toBe(409);
    expect(db.profiles[userId].privacy_sync_status).toBe('migrating_to_public');
  });

  it('10. enforces 409 lock contention on concurrent invocations and 202 when already processing', async () => {
    // 202 check
    const { client: cProc } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: true, privacy_sync_status: 'migrating_to_private' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [{ id: 'j-proc', user_id: userId, direction: 'to_private', status: 'processing', total_items: 1, migrated_items: 0 }],
    });
    expect((await handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: cProc })).status).toBe(202);

    // Concurrent race against pending job -> atomic lock loses second worker with 409
    const { client: cRace } = createMockSupabase({
      authUsers: { 'tok-user': { id: userId } },
      profiles: {
        [userId]: { id: userId, account_status: 'active', is_private: true, privacy_sync_status: 'migrating_to_private' },
      },
      userRoles: { [userId]: { user_id: userId, role: 'user' } },
      jobs: [
        {
          id: 'j-race',
          user_id: userId,
          direction: 'to_private',
          status: 'pending',
          total_items: 0,
          migrated_items: 0,
          created_at: '2026-12-19T08:00:00Z',
        },
      ],
    });

    const [r1, r2] = await Promise.all([
      handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: cRace }),
      handlePrivacySyncRequest(makeRequest('tok-user'), { supabaseAdmin: cRace }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
  });

  it('12. rejects missing/empty name, wrong bucket, invalid byte size, wrong MIME, and truncated pre-existing retry thumbnail', async () => {
    const { client } = createMockSupabase({
      initialObjects: {
        'public-posts': {
          emptyName: { name: '', bucketId: 'public-posts', size: 100, contentType: 'image/jpeg' },
          wrongBucket: { name: 'wrongBucket', bucketId: 'wrong-bucket', size: 100, contentType: 'image/jpeg' },
          zeroBytes: { name: 'zeroBytes', bucketId: 'public-posts', size: 0, contentType: 'image/jpeg' },
          svgType: { name: 'svgType', bucketId: 'public-posts', size: 100, contentType: 'image/svg+xml' },
        },
        'public-thumbnails': {
          [thumbPath]: { name: thumbPath, bucketId: 'public-thumbnails', size: 512, contentType: 'image/webp' },
        },
        'private-thumbnails': {
          // Pre-existing truncated thumbnail at destination (128 bytes vs 512 bytes source)
          [thumbPath]: { name: thumbPath, bucketId: 'private-thumbnails', size: 128, contentType: 'image/webp' },
        },
      },
    });

    await expect(verifyDestinationObject(client, 'public-posts', 'emptyName')).rejects.toThrow(/path mismatch/i);
    await expect(verifyDestinationObject(client, 'public-posts', 'wrongBucket')).rejects.toThrow(/bucket mismatch/i);
    await expect(verifyDestinationObject(client, 'public-posts', 'zeroBytes')).rejects.toThrow(/size invalid/i);
    await expect(
      verifyDestinationObject(client, 'public-posts', 'svgType', { expectedContentType: 'image/jpeg' })
    ).rejects.toThrow(/content type mismatch/i);

    // Retry with truncated destination thumbnail MUST re-copy (or fail upload due to upsert=false) rather than trusting 128-byte object
    await expect(
      copyStorageObjectSafely(client, 'public-thumbnails', 'private-thumbnails', thumbPath, 'image/webp', null)
    ).rejects.toThrow(/Destination upload failed/i);
  });
});

describe('Phase 4 Stage 2C — Local SQL Migration Static Contract Assertions (Not Live Postgres Tests)', () => {
  const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
  const m10 = fs.readFileSync(
    path.join(migrationsDir, '20261219065835_phase4_rate_limits_and_privacy_migrations.sql'),
    'utf8'
  );
  const m11 = fs.readFileSync(
    path.join(migrationsDir, '20261219070229_phase4_posts_media_interactions_and_hashtags.sql'),
    'utf8'
  );
  const m12 = fs.readFileSync(
    path.join(migrationsDir, '20261219070236_phase4_posts_storage_foundation.sql'),
    'utf8'
  );
  const m13 = fs.readFileSync(
    path.join(migrationsDir, '20261219070243_phase4_posts_feed_and_action_rpcs.sql'),
    'utf8'
  );

  it('6. prevents privacy reversal while a failed migration exists in unique index, guard trigger, and create_photo_post', () => {
    expect(m10).toContain("WHERE status IN ('pending', 'processing', 'cleanup_pending', 'failed')");
    expect(m11).toContain("AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')");
    expect(m13).toContain("AND m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')");
    expect(m13).toContain("'!_thumb!_%') ESCAPE '!'");
  });

  it('enforces bucket mismatch errors, privacy-matched upload helper, profiles FOR UPDATE ordering, and search_path pinning', () => {
    expect(m12).not.toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s*DO\s+UPDATE/i);
    expect(m12).toContain('CREATE OR REPLACE FUNCTION private.can_upload_post_media');
    expect(m12).not.toContain("'avatars'");

    const createFn = m13.slice(
      m13.indexOf('CREATE OR REPLACE FUNCTION public.create_photo_post'),
      m13.indexOf('ALTER FUNCTION public.create_photo_post')
    );
    expect(createFn.indexOf('FOR UPDATE;')).toBeGreaterThan(-1);
    expect(createFn.indexOf('FOR UPDATE;')).toBeLessThan(createFn.indexOf('client_upload_id = p_client_upload_id'));

    for (const [name, sql] of [
      ['m10', m10],
      ['m11', m11],
      ['m12', m12],
      ['m13', m13],
    ]) {
      const fnCount = (sql.match(/CREATE OR REPLACE FUNCTION/g) || []).length;
      const searchPathCount = (sql.match(/SET search_path = ''/g) || []).length;
      expect(searchPathCount, `${name} every function pins search_path`).toBe(fnCount);
    }
  });

  it('7. Stage 3D remediation: post_media lookup indexes, unique (post_id, object_path), upload privacy guard, and deterministic hashtag ordering', () => {
    // 1) post_media lookup indexes for worker.ts and can_view_post_storage_object
    expect(m11).toContain('idx_post_media_storage_lookup');
    expect(m11).toContain('ON public.post_media (storage_bucket, object_path)');
    expect(m11).toContain('idx_post_media_thumbnail_lookup');
    expect(m11).toContain('ON public.post_media (thumbnail_bucket, thumbnail_path)');
    expect(m11).toContain('WHERE thumbnail_path IS NOT NULL');

    // 2) Duplicate object_path prevention in post_media table & create_photo_post
    expect(m11).toContain('CONSTRAINT post_media_unique_object_path UNIQUE (post_id, object_path)');
    const createFn = m13.slice(
      m13.indexOf('CREATE OR REPLACE FUNCTION public.create_photo_post'),
      m13.indexOf('ALTER FUNCTION public.create_photo_post')
    );
    expect(createFn).toContain('v_seen_paths text[]');
    expect(createFn).toContain('v_object_path = ANY(v_seen_paths)');
    expect(createFn).toContain('Duplicate media object path in post');
    expect(createFn).toContain('client_upload_id = p_client_upload_id');

    // 3) Upload blocked during unresolved privacy migrations in private.can_upload_post_media
    const uploadFn = m12.slice(
      m12.indexOf('CREATE OR REPLACE FUNCTION private.can_upload_post_media'),
      m12.indexOf('ALTER FUNCTION private.can_upload_post_media')
    );
    expect(uploadFn).toContain('FROM public.media_privacy_migrations m');
    expect(uploadFn).toContain("m.status IN ('pending', 'processing', 'cleanup_pending', 'failed')");

    // 4) Deterministic hashtag lock ordering in private.sync_post_hashtags
    const hashtagFn = m11.slice(
      m11.indexOf('CREATE OR REPLACE FUNCTION private.sync_post_hashtags'),
      m11.indexOf('ALTER FUNCTION private.sync_post_hashtags')
    );
    expect(hashtagFn).toContain(
      'pg_catalog.array_agg(DISTINCT pg_catalog.lower(m[1]) ORDER BY pg_catalog.lower(m[1]))'
    );
  });
});
