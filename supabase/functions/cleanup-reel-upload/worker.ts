import { isServiceRoleAuthorized, isTrustedTusUploadUrl } from "../_shared/authAndSsrf.ts";

export interface StorageExistsResult {
  data: boolean;
  error: { message?: string; status?: number; statusCode?: string; code?: string } | null;
}

export interface CleanupSessionRow {
  id: string;
  user_id: string;
  status?: string;
  storage_bucket: string;
  object_path: string;
  thumbnail_bucket: string;
  thumbnail_path: string;
  tus_upload_id: string | null;
  video_deleted_at: string | null;
  thumbnail_deleted_at: string | null;
}

export interface CleanupReelUploadDeps {
  supabaseUrl: string;
  claimExpiredSessions: (batchSize: number, claimToken: string) => Promise<CleanupSessionRow[]>;
  getSessionById?: (sessionId: string) => Promise<CleanupSessionRow | null>;
  failCleanupSession: (sessionId: string, claimToken: string, error: string) => Promise<boolean>;
  reserveObjectForDeletion: (bucket: string, path: string, claimToken: string, excludeReelId: string) => Promise<boolean>;
  confirmObjectDeleted: (bucket: string, path: string, claimToken: string) => Promise<boolean>;
  finalizeRelease: (sessionId: string, mediaRole: "video" | "thumbnail", claimToken: string | null) => Promise<{ ok: boolean; released?: boolean }>;
  objectExists: (bucket: string, path: string) => Promise<StorageExistsResult>;
  removeObject: (bucket: string, path: string) => Promise<{ error: { message: string } | null }>;
  deleteTusUpload: (tusUploadId: string) => Promise<{ ok: boolean; status: number }>;
  newUuid: () => string;
}

function assertObjectConfirmedAbsent(existsRes: StorageExistsResult, bucket: string, path: string): boolean {
  if (existsRes.data === true) {
    return false;
  }
  const err = existsRes.error;
  if (!err) {
    return true;
  }
  if (err.code === "NoSuchKey" || err.status === 404 || err.statusCode === "404") {
    return true;
  }
  throw new Error(`Storage exists() failed for ${bucket}/${path}: ${err.message ?? err.code ?? err.status}`);
}

async function cleanupSingleSession(
  s: CleanupSessionRow,
  sessionClaimToken: string | null,
  deps: CleanupReelUploadDeps,
): Promise<boolean> {
  let released = false;

  if (!s.video_deleted_at) {
    const objClaimToken = deps.newUuid();
    const reserved = await deps.reserveObjectForDeletion(s.storage_bucket, s.object_path, objClaimToken, s.id);
    if (reserved) {
      const existsBefore = await deps.objectExists(s.storage_bucket, s.object_path);
      const absentBefore = assertObjectConfirmedAbsent(existsBefore, s.storage_bucket, s.object_path);

      if (!absentBefore) {
        const rem = await deps.removeObject(s.storage_bucket, s.object_path);
        if (rem.error) throw new Error(rem.error.message);
        const existsAfter = await deps.objectExists(s.storage_bucket, s.object_path);
        if (!assertObjectConfirmedAbsent(existsAfter, s.storage_bucket, s.object_path)) {
          throw new Error(`Video object still exists after remove: ${s.object_path}`);
        }
      } else if (s.tus_upload_id) {
        if (!isTrustedTusUploadUrl(s.tus_upload_id, deps.supabaseUrl)) {
          throw new Error(`Refusing TUS DELETE for untrusted URL on session ${s.id}`);
        }
        const tusRes = await deps.deleteTusUpload(s.tus_upload_id);
        if (!tusRes.ok && tusRes.status !== 404 && tusRes.status !== 410) {
          throw new Error(`TUS DELETE failed with status ${tusRes.status}`);
        }
      }

      await deps.confirmObjectDeleted(s.storage_bucket, s.object_path, objClaimToken);
      const res = await deps.finalizeRelease(s.id, "video", sessionClaimToken);
      if (res.released) released = true;
    }
  }

  if (!s.thumbnail_deleted_at) {
    const objClaimToken = deps.newUuid();
    const reserved = await deps.reserveObjectForDeletion(s.thumbnail_bucket, s.thumbnail_path, objClaimToken, s.id);
    if (reserved) {
      const existsBefore = await deps.objectExists(s.thumbnail_bucket, s.thumbnail_path);
      if (!assertObjectConfirmedAbsent(existsBefore, s.thumbnail_bucket, s.thumbnail_path)) {
        const rem = await deps.removeObject(s.thumbnail_bucket, s.thumbnail_path);
        if (rem.error) throw new Error(rem.error.message);
        const existsAfter = await deps.objectExists(s.thumbnail_bucket, s.thumbnail_path);
        if (!assertObjectConfirmedAbsent(existsAfter, s.thumbnail_bucket, s.thumbnail_path)) {
          throw new Error(`Thumbnail still exists after remove: ${s.thumbnail_path}`);
        }
      }
      await deps.confirmObjectDeleted(s.thumbnail_bucket, s.thumbnail_path, objClaimToken);
      const res = await deps.finalizeRelease(s.id, "thumbnail", sessionClaimToken);
      if (res.released) released = true;
    }
  }

  return released;
}

export async function runCleanupReelUploadBatch(
  deps: CleanupReelUploadDeps,
  limit = 20,
): Promise<{ claimed: number; released: number; errors: string[] }> {
  const sessionClaimToken = deps.newUuid();
  const sessions = await deps.claimExpiredSessions(limit, sessionClaimToken);
  let released = 0;
  const errors: string[] = [];

  for (const s of sessions) {
    try {
      if (await cleanupSingleSession(s, sessionClaimToken, deps)) {
        released += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await deps.failCleanupSession(s.id, sessionClaimToken, msg).catch(() => false);
      errors.push(`${s.id}: ${msg}`);
    }
  }

  return { claimed: sessions.length, released, errors };
}

export async function handleCleanupReelUploadHttp(
  params: {
    token: string;
    serviceRoleKey: string;
    sessionId?: string;
    limit?: number;
    getAuthenticatedUserId: () => Promise<string | null>;
  },
  deps: CleanupReelUploadDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!params.token || !params.serviceRoleKey) {
    return { status: 401, body: { error: "Unauthorized" } };
  }

  if (isServiceRoleAuthorized(params.token, params.serviceRoleKey)) {
    const summary = await runCleanupReelUploadBatch(deps, Math.min(Math.max(params.limit ?? 20, 1), 100));
    return { status: 200, body: summary };
  }

  // Ordinary authenticated users may only clean their own explicit cleanup_pending session
  if (!params.sessionId) {
    return { status: 403, body: { error: "Forbidden: service_role required for global cleanup" } };
  }

  const userId = await params.getAuthenticatedUserId();
  if (!userId) {
    return { status: 401, body: { error: "Unauthorized" } };
  }

  const session = deps.getSessionById ? await deps.getSessionById(params.sessionId) : null;
  if (!session || session.user_id !== userId) {
    return { status: 403, body: { error: "Forbidden: session not owned by caller" } };
  }
  if (session.status !== "cleanup_pending") {
    return { status: 409, body: { error: "Session must be in cleanup_pending state" } };
  }

  const released = await cleanupSingleSession(session, null, deps);
  return { status: 200, body: { sessionId: session.id, released } };
}
