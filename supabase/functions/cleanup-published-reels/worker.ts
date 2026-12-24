import { isServiceRoleAuthorized } from "../_shared/authAndSsrf.ts";

export interface StorageExistsResult {
  data: boolean;
  error: { message?: string; status?: number; statusCode?: string; code?: string } | null;
}

export interface PublishedCleanupItem {
  id: string;
  reel_id: string;
  user_id: string;
  media_role: "video" | "thumbnail";
  storage_bucket: string;
  object_path: string;
}

export interface CleanupPublishedReelsDeps {
  claimItems: (limit: number, workerClaimToken: string) => Promise<PublishedCleanupItem[]>;
  reserveObjectForDeletion: (bucket: string, path: string, claimToken: string, excludeReelId: string) => Promise<boolean>;
  confirmObjectDeleted: (bucket: string, path: string, claimToken: string) => Promise<boolean>;
  completeItem: (itemId: string, workerClaimToken: string) => Promise<boolean>;
  failItem: (itemId: string, workerClaimToken: string, error: string) => Promise<boolean>;
  objectExists: (bucket: string, path: string) => Promise<StorageExistsResult>;
  removeObject: (bucket: string, path: string) => Promise<{ error: { message: string } | null }>;
  newUuid: () => string;
}

export function validatePublishedCleanupItemLocation(item: PublishedCleanupItem): void {
  if (
    typeof item.user_id !== "string" ||
    item.user_id.length === 0 ||
    /\s/.test(item.user_id) ||
    /[\\/?#%]/.test(item.user_id)
  ) {
    throw new Error("Invalid cleanup item owner user_id");
  }

  const expectedBucket =
    item.media_role === "video"
      ? "private-reels"
      : item.media_role === "thumbnail"
        ? "private-thumbnails"
        : null;
  if (!expectedBucket || item.storage_bucket !== expectedBucket) {
    throw new Error(
      `Invalid bucket "${String(item.storage_bucket)}" for media_role "${String(item.media_role)}"`
    );
  }

  const p = item.object_path;
  if (typeof p !== "string" || p.length === 0 || /\s/.test(p) || p.includes("\\") || /[?#%]/.test(p)) {
    throw new Error("Unsafe or malformed cleanup object_path");
  }

  const expectedPrefix = `${item.user_id}/`;
  if (!p.startsWith(expectedPrefix) || p.length <= expectedPrefix.length) {
    throw new Error("Cleanup object_path does not match expected owner prefix");
  }

  const suffix = p.slice(expectedPrefix.length);
  for (const seg of suffix.split("/")) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new Error(`Invalid path segment "${seg}" in cleanup object_path`);
    }
  }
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

export async function runCleanupPublishedReelsBatch(
  deps: CleanupPublishedReelsDeps,
  limit = 25,
): Promise<{ claimed: number; completed: number; failed: number; errors: string[] }> {
  const workerClaimToken = deps.newUuid();
  const items = await deps.claimItems(limit, workerClaimToken);
  let completed = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const item of items) {
    try {
      validatePublishedCleanupItemLocation(item);

      const objClaimToken = deps.newUuid();
      const reserved = await deps.reserveObjectForDeletion(
        item.storage_bucket,
        item.object_path,
        objClaimToken,
        item.reel_id,
      );

      if (!reserved) {
        await deps.failItem(item.id, workerClaimToken, "Object still referenced or locked");
        failed += 1;
        continue;
      }

      const existsBefore = await deps.objectExists(item.storage_bucket, item.object_path);
      if (!assertObjectConfirmedAbsent(existsBefore, item.storage_bucket, item.object_path)) {
        const rem = await deps.removeObject(item.storage_bucket, item.object_path);
        if (rem.error) throw new Error(rem.error.message);
        const existsAfter = await deps.objectExists(item.storage_bucket, item.object_path);
        if (!assertObjectConfirmedAbsent(existsAfter, item.storage_bucket, item.object_path)) {
          throw new Error(`Object still exists after remove: ${item.object_path}`);
        }
      }

      const confirmed = await deps.confirmObjectDeleted(item.storage_bucket, item.object_path, objClaimToken);
      if (!confirmed) {
        throw new Error(`Failed to confirm object deletion for ${item.object_path}`);
      }
      const completedOk = await deps.completeItem(item.id, workerClaimToken);
      if (!completedOk) {
        throw new Error(`Failed to complete cleanup item ${item.id} (lease expired or claim lost)`);
      }
      completed += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await deps.failItem(item.id, workerClaimToken, msg);
      failed += 1;
      errors.push(`${item.id}: ${msg}`);
    }
  }

  return { claimed: items.length, completed, failed, errors };
}

export interface CleanupPublishedReelsHttpInput {
  method: string;
  supabaseUrl: string;
  serviceRoleKey: string;
  token: string;
  limit?: unknown;
  rawBody?: string;
}

export function parseCleanupPublishedReelsRequestBody(
  rawBody: string,
): { ok: true; limit: unknown } | { ok: false; error: string } {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return { ok: true, limit: undefined };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Malformed JSON request body" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: true, limit: undefined };
  }
  return { ok: true, limit: (parsed as Record<string, unknown>).limit };
}

export async function handleCleanupPublishedReelsHttp(
  input: CleanupPublishedReelsHttpInput,
  deps: CleanupPublishedReelsDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (input.method !== "POST") {
    return { status: 405, body: { error: "Method not allowed" } };
  }

  if (!input.supabaseUrl || !input.serviceRoleKey || !input.token) {
    return { status: 401, body: { error: "Unauthorized" } };
  }

  if (!isServiceRoleAuthorized(input.token, input.serviceRoleKey)) {
    return { status: 403, body: { error: "Forbidden: service_role required" } };
  }

  let effectiveLimit = input.limit;
  if (typeof input.rawBody === "string") {
    const parsedBody = parseCleanupPublishedReelsRequestBody(input.rawBody);
    if (!parsedBody.ok) {
      return { status: 400, body: { error: parsedBody.error } };
    }
    effectiveLimit = parsedBody.limit;
  }

  const parsedLimit = Number(effectiveLimit ?? 25);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 100)
    : 25;

  const summary = await runCleanupPublishedReelsBatch(deps, limit);
  return { status: 200, body: summary };
}
