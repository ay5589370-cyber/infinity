// Pure, dependency-injected worker for sync-account-media-privacy (DEC-05).
// Used by index.ts (Deno Edge runtime) and imported directly by Vitest regression tests.

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

export const BATCH_SIZE = 25;

export interface StorageVerifyExpectation {
  expectedSize?: number | null;
  expectedContentType?: string | null;
  minSize?: number;
}

export interface StorageObjectInfo {
  name?: string;
  bucketId?: string;
  size?: number;
  contentType?: string;
  metadata?: {
    size?: number;
    contentLength?: number;
    mimetype?: string;
  } | null;
}

export type CleanupDeleteOutcome =
  | "deleted_verified"
  | "already_absent"
  | "still_exists"
  | "permission_failure"
  | "api_or_network_failure"
  | "unexpected_response"
  | "blocked_active_reference";

export interface CleanupDeleteResult {
  deleted: boolean;
  outcome: CleanupDeleteOutcome;
  errorMessage: string | null;
}

interface StorageErrorShape {
  code?: string;
  status?: number;
  statusCode?: string | number;
  message?: string;
}

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Unknown error");
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .slice(0, 300);
}

function jsonResponse(payload: unknown, status: number): Response {
  return Response.json(payload, { status, headers: CORS_HEADERS });
}

function normalizeObjectName(name: string | undefined, bucket: string): string {
  const trimmed = (name ?? "").replace(/^\/+/, "");
  const bucketPrefix = `${bucket}/`;
  return trimmed.startsWith(bucketPrefix)
    ? trimmed.slice(bucketPrefix.length)
    : trimmed;
}

function extractByteSize(info: StorageObjectInfo | null | undefined): number {
  return Number(
    info?.size ?? info?.metadata?.size ?? info?.metadata?.contentLength ?? 0
  );
}

function isNotFoundStorageError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as StorageErrorShape;
  return (
    e.code === "NoSuchKey" ||
    e.status === 404 ||
    e.statusCode === 404 ||
    e.statusCode === "404"
  );
}

function isPermissionStorageError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as StorageErrorShape;
  return (
    e.code === "AccessDenied" ||
    e.code === "InvalidJWT" ||
    e.status === 401 ||
    e.status === 403 ||
    e.statusCode === 401 ||
    e.statusCode === "401" ||
    e.statusCode === 403 ||
    e.statusCode === "403"
  );
}

function classifyStorageErrorOutcome(err: unknown): CleanupDeleteOutcome {
  if (isPermissionStorageError(err)) return "permission_failure";
  return "api_or_network_failure";
}

/**
 * Verifies destination Storage object existence and metadata consistency via Storage `info()`.
 * Note: This verifies object existence, non-empty normalized path/bucket metadata, byte size, and
 * stored Content-Type/MIME metadata reported by Supabase Storage; it does not perform
 * pixel-level image decoding inside the Edge Function.
 */
export async function verifyDestinationObject(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  bucket: string,
  objectPath: string,
  expectation: StorageVerifyExpectation = {}
): Promise<StorageObjectInfo> {
  const { data, error } = await supabaseAdmin.storage
    .from(bucket)
    .info(objectPath);

  if (error || !data || typeof data !== "object") {
    throw new Error(
      `Destination metadata verify failed (${bucket}/${objectPath}): ${
        error?.message || "object info missing"
      }`
    );
  }

  const normalizedName = normalizeObjectName(data.name, bucket);
  if (!normalizedName || normalizedName !== objectPath) {
    throw new Error(
      `Destination path mismatch (${bucket}): expected ${objectPath}, got ${
        normalizedName || "empty"
      }`
    );
  }

  if (data.bucketId && data.bucketId !== bucket) {
    throw new Error(
      `Destination bucket mismatch (${objectPath}): expected ${bucket}, got ${data.bucketId}`
    );
  }

  const actualSize = extractByteSize(data);
  const minSize = expectation.minSize ?? 1;
  if (!Number.isFinite(actualSize) || actualSize < minSize) {
    throw new Error(
      `Destination size invalid (${bucket}/${objectPath}): got ${actualSize} bytes`
    );
  }

  if (
    expectation.expectedSize != null &&
    actualSize !== expectation.expectedSize
  ) {
    throw new Error(
      `Destination byte size mismatch (${bucket}/${objectPath}): expected ${expectation.expectedSize}, got ${actualSize}`
    );
  }

  const actualType = String(
    data.contentType ?? data.metadata?.mimetype ?? ""
  ).toLowerCase();
  if (
    expectation.expectedContentType &&
    actualType !== expectation.expectedContentType.toLowerCase()
  ) {
    throw new Error(
      `Destination content type mismatch (${bucket}/${objectPath}): expected ${expectation.expectedContentType}, got ${actualType || "missing"}`
    );
  }

  return data as StorageObjectInfo;
}

export async function copyStorageObjectSafely(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  sourceBucket: string,
  targetBucket: string,
  objectPath: string,
  contentType: string,
  expectedSize?: number | null
): Promise<void> {
  let expectedDestinationSize = expectedSize ?? null;

  // If expectedSize was omitted (e.g. thumbnails), attempt to read authoritative source size
  // so destination retry parity verifies exact byte size whenever source still exists.
  if (expectedDestinationSize == null) {
    try {
      const { data: sourceInfo, error: sourceInfoError } =
        await supabaseAdmin.storage.from(sourceBucket).info(objectPath);
      if (!sourceInfoError && sourceInfo) {
        const sourceSize = extractByteSize(sourceInfo);
        if (Number.isFinite(sourceSize) && sourceSize > 0) {
          expectedDestinationSize = sourceSize;
        }
      }
    } catch {
      // Source info probe is best-effort before download fallback below.
    }
  }

  // Check if a valid destination object already exists from an earlier partial attempt.
  try {
    await verifyDestinationObject(supabaseAdmin, targetBucket, objectPath, {
      expectedSize: expectedDestinationSize,
      expectedContentType: contentType,
      minSize: 1,
    });
    return;
  } catch {
    // Either missing or mismatched at destination; proceed with source download + verified copy.
  }

  const { data: blob, error: downloadError } = await supabaseAdmin.storage
    .from(sourceBucket)
    .download(objectPath);

  if (downloadError || !blob) {
    throw new Error(
      `Source download failed (${sourceBucket}/${objectPath}): ${
        downloadError?.message || "missing blob"
      }`
    );
  }

  const downloadedSize =
    typeof blob.size === "number" && blob.size > 0 ? blob.size : null;
  if (
    expectedDestinationSize != null &&
    downloadedSize != null &&
    downloadedSize !== expectedDestinationSize
  ) {
    throw new Error(
      `Source blob size mismatch (${sourceBucket}/${objectPath}): expected ${expectedDestinationSize}, got ${downloadedSize}`
    );
  }
  if (expectedDestinationSize == null) {
    expectedDestinationSize = downloadedSize;
  }

  const { error: uploadError } = await supabaseAdmin.storage
    .from(targetBucket)
    .upload(objectPath, blob, {
      contentType,
      upsert: false,
    });

  if (uploadError) {
    try {
      await verifyDestinationObject(supabaseAdmin, targetBucket, objectPath, {
        expectedSize: expectedDestinationSize,
        expectedContentType: contentType,
        minSize: 1,
      });
      return;
    } catch {
      throw new Error(
        `Destination upload failed (${targetBucket}/${objectPath}): ${uploadError.message}`
      );
    }
  }

  await verifyDestinationObject(supabaseAdmin, targetBucket, objectPath, {
    expectedSize: expectedDestinationSize,
    expectedContentType: contentType,
    minSize: 1,
  });
}

/**
 * Deletes a source Storage object and confirms absence using real @supabase/storage-js `.exists()` semantics:
 * - `.exists()` returns `{ data: true, error: null }` when present.
 * - `.exists()` returns `{ data: false, error: StorageApiError(NoSuchKey / 404) }` when absent.
 * - `.exists()` THROWS non-404 errors (permission failure, 5xx, network failure).
 */
export async function deleteSourceObjectVerified(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  bucket: string,
  objectPath: string
): Promise<CleanupDeleteResult> {
  let removeData: unknown = null;
  let removeError: StorageErrorShape | null = null;

  try {
    const removeRes = await supabaseAdmin.storage
      .from(bucket)
      .remove([objectPath]);
    if (!removeRes || typeof removeRes !== "object") {
      return {
        deleted: false,
        outcome: "unexpected_response",
        errorMessage: "Unexpected SDK response from storage.remove()",
      };
    }
    removeData = removeRes.data ?? null;
    removeError = removeRes.error ?? null;
  } catch (thrownRemoveErr) {
    return {
      deleted: false,
      outcome: classifyStorageErrorOutcome(thrownRemoveErr),
      errorMessage: sanitizeErrorMessage(
        (thrownRemoveErr as StorageErrorShape)?.message ||
          "Storage remove threw unexpected error"
      ),
    };
  }

  if (removeError && isPermissionStorageError(removeError)) {
    return {
      deleted: false,
      outcome: "permission_failure",
      errorMessage: sanitizeErrorMessage(
        removeError.message || `Permission denied deleting ${bucket}/${objectPath}`
      ),
    };
  }

  let existsRes: { data?: unknown; error?: unknown } | null = null;
  try {
    existsRes = await supabaseAdmin.storage.from(bucket).exists(objectPath);
  } catch (thrownExistsErr) {
    return {
      deleted: false,
      outcome: classifyStorageErrorOutcome(thrownExistsErr),
      errorMessage: sanitizeErrorMessage(
        (thrownExistsErr as StorageErrorShape)?.message ||
          removeError?.message ||
          "Storage exists check failed"
      ),
    };
  }

  if (
    !existsRes ||
    typeof existsRes !== "object" ||
    typeof existsRes.data !== "boolean"
  ) {
    return {
      deleted: false,
      outcome: "unexpected_response",
      errorMessage: "Unexpected SDK response from storage.exists()",
    };
  }

  const stillExists = existsRes.data;
  const existsError = existsRes.error ?? null;

  if (stillExists) {
    return {
      deleted: false,
      outcome: removeError
        ? classifyStorageErrorOutcome(removeError)
        : "still_exists",
      errorMessage: sanitizeErrorMessage(
        removeError?.message ||
          `Source object still exists in ${bucket}/${objectPath}`
      ),
    };
  }

  // When stillExists === false, @supabase/storage-js returns a 404/NoSuchKey error (or null in synthetic absence).
  // Any non-404 error returned alongside data=false is an unexpected/unverified state and must remain retryable.
  if (existsError && !isNotFoundStorageError(existsError)) {
    return {
      deleted: false,
      outcome: "unexpected_response",
      errorMessage: sanitizeErrorMessage(
        (existsError as StorageErrorShape)?.message ||
          "Unexpected non-404 error returned with exists=false"
      ),
    };
  }

  const removedAtLeastOne =
    Array.isArray(removeData) && removeData.length > 0;
  return {
    deleted: true,
    outcome: !removeError && removedAtLeastOne ? "deleted_verified" : "already_absent",
    errorMessage: null,
  };
}

async function verifySafeToDeleteCleanupItem(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  cleanupItem: {
    id: string;
    user_id: string;
    post_media_id: string;
    source_bucket: string;
    object_path: string;
  },
  targetUserId: string,
  targetBucket: string,
  targetThumbBucket: string
): Promise<{ safe: boolean; reason: string | null }> {
  if (cleanupItem.user_id !== targetUserId) {
    return {
      safe: false,
      reason: `Blocked source deletion: cleanup item user mismatch (${cleanupItem.id})`,
    };
  }

  if (
    cleanupItem.source_bucket === targetBucket ||
    cleanupItem.source_bucket === targetThumbBucket
  ) {
    return {
      safe: false,
      reason: `Blocked source deletion: source bucket ${cleanupItem.source_bucket} matches active account privacy`,
    };
  }

  // Verify no existing post_media row references (source_bucket, object_path) as either main media or thumbnail
  const [mainRefRes, thumbRefRes, linkedRes] = await Promise.all([
    supabaseAdmin
      .from("post_media")
      .select("id", { count: "exact", head: true })
      .eq("storage_bucket", cleanupItem.source_bucket)
      .eq("object_path", cleanupItem.object_path),
    supabaseAdmin
      .from("post_media")
      .select("id", { count: "exact", head: true })
      .eq("thumbnail_bucket", cleanupItem.source_bucket)
      .eq("thumbnail_path", cleanupItem.object_path),
    supabaseAdmin
      .from("post_media")
      .select("id, posts!inner(user_id)")
      .eq("id", cleanupItem.post_media_id)
      .maybeSingle(),
  ]);

  if (mainRefRes.error || thumbRefRes.error || linkedRes.error) {
    return {
      safe: false,
      reason: sanitizeErrorMessage(
        `Blocked source deletion: unable to verify post_media references (${
          mainRefRes.error?.message ||
          thumbRefRes.error?.message ||
          linkedRes.error?.message
        })`
      ),
    };
  }

  if ((mainRefRes.count ?? 0) > 0 || (thumbRefRes.count ?? 0) > 0) {
    return {
      safe: false,
      reason: `Blocked source deletion: ${cleanupItem.source_bucket}/${cleanupItem.object_path} is still referenced by post_media`,
    };
  }

  const linkedPost = linkedRes.data?.posts;
  const linkedOwnerId = Array.isArray(linkedPost)
    ? linkedPost[0]?.user_id
    : linkedPost?.user_id;

  if (linkedOwnerId && linkedOwnerId !== targetUserId) {
    return {
      safe: false,
      reason: `Blocked source deletion: post_media owner mismatch (${cleanupItem.post_media_id})`,
    };
  }

  return { safe: true, reason: null };
}

async function checkUserSyncInvariants(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  targetUserId: string,
  targetBucket: string,
  targetThumbBucket: string
): Promise<{ clean: boolean; reason: string | null }> {
  const [unresolvedJobsRes, mismatchedMediaRes, uncleanedItemsRes] =
    await Promise.all([
      supabaseAdmin
        .from("media_privacy_migrations")
        .select("id", { count: "exact", head: true })
        .eq("user_id", targetUserId)
        .in("status", ["pending", "processing", "cleanup_pending", "failed"]),
      supabaseAdmin
        .from("post_media")
        .select("id, posts!inner(user_id)", { count: "exact", head: true })
        .eq("posts.user_id", targetUserId)
        .or(
          `storage_bucket.neq.${targetBucket},and(thumbnail_path.not.is.null,thumbnail_bucket.neq.${targetThumbBucket})`
        ),
      supabaseAdmin
        .from("media_privacy_cleanup_items")
        .select("id", { count: "exact", head: true })
        .eq("user_id", targetUserId)
        .in("status", ["pending", "failed"]),
    ]);

  if (
    unresolvedJobsRes.error ||
    mismatchedMediaRes.error ||
    uncleanedItemsRes.error
  ) {
    return {
      clean: false,
      reason: sanitizeErrorMessage(
        unresolvedJobsRes.error?.message ||
          mismatchedMediaRes.error?.message ||
          uncleanedItemsRes.error?.message ||
          "Invariant check query failed"
      ),
    };
  }

  if ((unresolvedJobsRes.count ?? 0) > 0) {
    return {
      clean: false,
      reason: `${unresolvedJobsRes.count} unresolved privacy migration jobs remain`,
    };
  }

  if ((mismatchedMediaRes.count ?? 0) > 0) {
    return {
      clean: false,
      reason: `${mismatchedMediaRes.count} mismatched post_media records remain`,
    };
  }

  if ((uncleanedItemsRes.count ?? 0) > 0) {
    return {
      clean: false,
      reason: `${uncleanedItemsRes.count} pending/failed cleanup items remain`,
    };
  }

  return { clean: true, reason: null };
}

export interface PrivacySyncDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any;
}

export async function handlePrivacySyncRequest(
  req: Request,
  { supabaseAdmin }: PrivacySyncDeps
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!authHeader.toLowerCase().startsWith("bearer ") || !token) {
    return jsonResponse({ error: "Missing Authorization header" }, 401);
  }

  const {
    data: { user: caller },
    error: authError,
  } = await supabaseAdmin.auth.getUser(token);

  if (authError || !caller) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  let body: { targetUserId?: string; jobId?: string } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const targetUserId = body.targetUserId || caller.id;

  const [callerProfileRes, callerRoleRes] = await Promise.all([
    supabaseAdmin
      .from("profiles")
      .select("id, account_status")
      .eq("id", caller.id)
      .maybeSingle(),
    supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", caller.id)
      .maybeSingle(),
  ]);

  if (callerProfileRes.error || callerRoleRes.error) {
    return jsonResponse({ error: "Unable to verify caller authorization" }, 500);
  }

  const callerProfile = callerProfileRes.data;
  const callerRole = callerRoleRes.data;

  if (!callerProfile || callerProfile.account_status !== "active") {
    return jsonResponse({ error: "Active account required" }, 403);
  }

  const isCallerAdmin = callerRole?.role === "admin";
  if (targetUserId !== caller.id && !isCallerAdmin) {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  const { data: targetProfile, error: targetError } = await supabaseAdmin
    .from("profiles")
    .select("id, is_private, privacy_sync_status")
    .eq("id", targetUserId)
    .maybeSingle();

  if (targetError || !targetProfile) {
    return jsonResponse({ error: "Target profile not found" }, 404);
  }

  const expectedDirection = targetProfile.is_private
    ? "to_private"
    : "to_public";
  const targetBucket = targetProfile.is_private
    ? "private-posts"
    : "public-posts";
  const targetThumbBucket = targetProfile.is_private
    ? "private-thumbnails"
    : "public-thumbnails";

  let jobQuery = supabaseAdmin
    .from("media_privacy_migrations")
    .select("*")
    .eq("user_id", targetUserId)
    .in("status", ["pending", "failed", "cleanup_pending", "processing"])
    .order("created_at", { ascending: false })
    .limit(1);

  if (body.jobId) {
    jobQuery = supabaseAdmin
      .from("media_privacy_migrations")
      .select("*")
      .eq("id", body.jobId)
      .eq("user_id", targetUserId)
      .limit(1);
  }

  const { data: jobs, error: jobFetchError } = await jobQuery;
  if (jobFetchError) {
    return jsonResponse({ error: "Unable to inspect privacy migration job" }, 500);
  }

  const job = jobs?.[0] ?? null;

  // Guard against stale superseded jobId requests
  if (body.jobId) {
    const { data: latestJobs, error: latestError } = await supabaseAdmin
      .from("media_privacy_migrations")
      .select("id, created_at")
      .eq("user_id", targetUserId)
      .order("created_at", { ascending: false })
      .limit(1);

    if (latestError) {
      return jsonResponse({ error: "Unable to verify latest migration job" }, 500);
    }

    const latestJob = latestJobs?.[0] ?? null;
    if (!job || (latestJob && latestJob.id !== job.id)) {
      return jsonResponse(
        {
          error:
            "Stale or unknown migration job ID; a newer privacy migration supersedes it",
        },
        409
      );
    }
  }

  if (!job || job.status === "completed") {
    const invariant = await checkUserSyncInvariants(
      supabaseAdmin,
      targetUserId,
      targetBucket,
      targetThumbBucket
    );

    if (!invariant.clean) {
      return jsonResponse(
        {
          error: `Cannot mark privacy sync idle: ${invariant.reason}`,
        },
        409
      );
    }

    if (targetProfile.privacy_sync_status !== "idle") {
      const { error: idleError } = await supabaseAdmin
        .from("profiles")
        .update({ privacy_sync_status: "idle" })
        .eq("id", targetUserId);
      if (idleError) {
        return jsonResponse(
          { error: `Unable to reset idle sync status: ${idleError.message}` },
          500
        );
      }
    }

    return jsonResponse(
      {
        status: "completed",
        migrated_items: job?.migrated_items ?? 0,
        total_items: job?.total_items ?? 0,
      },
      200
    );
  }

  if (job.status === "processing") {
    return jsonResponse(
      {
        status: "processing",
        jobId: job.id,
        migrated_items: job.migrated_items,
        total_items: job.total_items,
      },
      202
    );
  }

  // Never execute or delete cleanup objects for a job whose direction disagrees with current profile privacy.
  if (job.direction !== expectedDirection) {
    return jsonResponse(
      {
        error: `Stale migration job direction (${job.direction}) does not match current account privacy (${expectedDirection})`,
      },
      409
    );
  }

  const { data: lockedJob, error: lockError } = await supabaseAdmin
    .from("media_privacy_migrations")
    .update({
      status: "processing",
      started_at: job.started_at ?? new Date().toISOString(),
      last_error: null,
    })
    .eq("id", job.id)
    .eq("user_id", targetUserId)
    .eq("direction", expectedDirection)
    .in("status", ["pending", "failed", "cleanup_pending"])
    .select("*")
    .maybeSingle();

  if (lockError || !lockedJob) {
    return jsonResponse(
      { error: "Migration already running or modified concurrently" },
      409
    );
  }

  let migratedCount = lockedJob.migrated_items ?? 0;

  try {
    // Stage 1: Copy mismatched media & thumbnails, persist durable cleanup queue rows, then update DB pointers.
    while (true) {
      const { data: mediaBatch, error: batchError } = await supabaseAdmin
        .from("post_media")
        .select(
          "id, post_id, storage_bucket, object_path, thumbnail_bucket, thumbnail_path, mime_type, byte_size, posts!inner(user_id)"
        )
        .eq("posts.user_id", targetUserId)
        .or(
          `storage_bucket.neq.${targetBucket},and(thumbnail_path.not.is.null,thumbnail_bucket.neq.${targetThumbBucket})`
        )
        .limit(BATCH_SIZE);

      if (batchError) {
        throw new Error(`Media batch query failed: ${batchError.message}`);
      }

      if (!mediaBatch || mediaBatch.length === 0) {
        break;
      }

      for (const item of mediaBatch) {
        const sourceBucket = item.storage_bucket;
        const sourceThumbBucket = item.thumbnail_bucket;
        const cleanupRecords: Array<{
          migration_id: string;
          user_id: string;
          post_media_id: string;
          source_bucket: string;
          object_path: string;
          status: string;
        }> = [];

        if (sourceBucket !== targetBucket) {
          await copyStorageObjectSafely(
            supabaseAdmin,
            sourceBucket,
            targetBucket,
            item.object_path,
            item.mime_type,
            item.byte_size
          );
          cleanupRecords.push({
            migration_id: lockedJob.id,
            user_id: targetUserId,
            post_media_id: item.id,
            source_bucket: sourceBucket,
            object_path: item.object_path,
            status: "pending",
          });
        }

        if (
          item.thumbnail_path &&
          sourceThumbBucket &&
          sourceThumbBucket !== targetThumbBucket
        ) {
          await copyStorageObjectSafely(
            supabaseAdmin,
            sourceThumbBucket,
            targetThumbBucket,
            item.thumbnail_path,
            "image/webp",
            null
          );
          cleanupRecords.push({
            migration_id: lockedJob.id,
            user_id: targetUserId,
            post_media_id: item.id,
            source_bucket: sourceThumbBucket,
            object_path: item.thumbnail_path,
            status: "pending",
          });
        }

        // Persist durable source-cleanup queue BEFORE mutating post_media so source paths are never lost.
        if (cleanupRecords.length > 0) {
          const { error: cleanupQueueError } = await supabaseAdmin
            .from("media_privacy_cleanup_items")
            .upsert(cleanupRecords, {
              onConflict: "migration_id,source_bucket,object_path",
              ignoreDuplicates: true,
            });

          if (cleanupQueueError) {
            throw new Error(
              `Cleanup queue persistence failed (${item.id}): ${cleanupQueueError.message}`
            );
          }
        }

        const updatePayload: Record<string, string> = {
          storage_bucket: targetBucket,
        };
        if (item.thumbnail_path) {
          updatePayload.thumbnail_bucket = targetThumbBucket;
        }

        const { error: dbUpdateError } = await supabaseAdmin
          .from("post_media")
          .update(updatePayload)
          .eq("id", item.id);

        if (dbUpdateError) {
          throw new Error(
            `Metadata update failed (${item.id}): ${dbUpdateError.message}`
          );
        }

        migratedCount += 1;
        const { error: progressError } = await supabaseAdmin
          .from("media_privacy_migrations")
          .update({ migrated_items: migratedCount })
          .eq("id", lockedJob.id);

        if (progressError) {
          throw new Error(
            `Progress counter update failed (${lockedJob.id}): ${progressError.message}`
          );
        }
      }
    }

    // Verify all post_media pointers match target privacy before source cleanup gate.
    const { count: remainingCount, error: verifyRemainingError } =
      await supabaseAdmin
        .from("post_media")
        .select("id, posts!inner(user_id)", { count: "exact", head: true })
        .eq("posts.user_id", targetUserId)
        .or(
          `storage_bucket.neq.${targetBucket},and(thumbnail_path.not.is.null,thumbnail_bucket.neq.${targetThumbBucket})`
        );

    if (verifyRemainingError || (remainingCount ?? 0) > 0) {
      throw new Error(
        `Verification found ${remainingCount ?? "unknown"} unmigrated items remaining`
      );
    }

    // Stage 2: Execute durable source cleanup for pending/failed items after verifying zero active post_media refs.
    const { data: cleanupItems, error: cleanupFetchError } = await supabaseAdmin
      .from("media_privacy_cleanup_items")
      .select(
        "id, user_id, post_media_id, source_bucket, object_path, retry_count"
      )
      .eq("migration_id", lockedJob.id)
      .eq("user_id", targetUserId)
      .in("status", ["pending", "failed"]);

    if (cleanupFetchError) {
      throw new Error(
        `Cleanup queue query failed: ${cleanupFetchError.message}`
      );
    }

    let firstCleanupFailure: string | null = null;

    for (const cleanupItem of cleanupItems ?? []) {
      const safetyCheck = await verifySafeToDeleteCleanupItem(
        supabaseAdmin,
        cleanupItem,
        targetUserId,
        targetBucket,
        targetThumbBucket
      );

      let result: CleanupDeleteResult;
      if (!safetyCheck.safe) {
        result = {
          deleted: false,
          outcome: "blocked_active_reference",
          errorMessage: safetyCheck.reason,
        };
      } else {
        result = await deleteSourceObjectVerified(
          supabaseAdmin,
          cleanupItem.source_bucket,
          cleanupItem.object_path
        );
      }

      if (result.deleted) {
        const { error: markDeletedError } = await supabaseAdmin
          .from("media_privacy_cleanup_items")
          .update({ status: "deleted", last_error: null })
          .eq("id", cleanupItem.id);

        if (markDeletedError) {
          throw new Error(
            `Failed to persist cleanup deletion status (${cleanupItem.id}): ${markDeletedError.message}`
          );
        }
      } else {
        const failureMsg =
          result.errorMessage ||
          `Failed deleting ${cleanupItem.source_bucket}/${cleanupItem.object_path}`;
        if (!firstCleanupFailure) {
          firstCleanupFailure = failureMsg;
        }
        const { error: markFailedError } = await supabaseAdmin
          .from("media_privacy_cleanup_items")
          .update({
            status: "failed",
            retry_count: (cleanupItem.retry_count ?? 0) + 1,
            last_error: failureMsg,
          })
          .eq("id", cleanupItem.id);

        if (markFailedError) {
          throw new Error(
            `Failed to persist cleanup failure (${cleanupItem.id}): ${markFailedError.message}`
          );
        }
      }
    }

    // Stage 3: Final completion gate — zero unmigrated media AND zero uncleaned source objects.
    const { count: uncleanedCount, error: uncleanedCountError } =
      await supabaseAdmin
        .from("media_privacy_cleanup_items")
        .select("id", { count: "exact", head: true })
        .eq("migration_id", lockedJob.id)
        .in("status", ["pending", "failed"]);

    if (uncleanedCountError) {
      throw new Error(
        `Cleanup verification query failed: ${uncleanedCountError.message}`
      );
    }

    if ((uncleanedCount ?? 0) > 0) {
      const cleanupErrorMessage = sanitizeErrorMessage(
        firstCleanupFailure ||
          `${uncleanedCount} source objects still require deletion retry`
      );

      const { error: cleanupPendingJobError } = await supabaseAdmin
        .from("media_privacy_migrations")
        .update({
          status: "cleanup_pending",
          migrated_items: migratedCount,
          retry_count: (lockedJob.retry_count ?? 0) + 1,
          last_error: cleanupErrorMessage,
        })
        .eq("id", lockedJob.id);

      const { error: profileSyncFailError } = await supabaseAdmin
        .from("profiles")
        .update({ privacy_sync_status: "failed" })
        .eq("id", targetUserId);

      if (cleanupPendingJobError || profileSyncFailError) {
        throw new Error(
          cleanupPendingJobError?.message ||
            profileSyncFailError?.message ||
            "Failed to persist cleanup_pending state"
        );
      }

      return jsonResponse(
        {
          status: "cleanup_pending",
          jobId: lockedJob.id,
          migrated_items: migratedCount,
          total_items: lockedJob.total_items,
          uncleaned_items: uncleanedCount,
          error: cleanupErrorMessage,
        },
        500
      );
    }

    const { error: completeJobError } = await supabaseAdmin
      .from("media_privacy_migrations")
      .update({
        status: "completed",
        migrated_items: migratedCount,
        completed_at: new Date().toISOString(),
        last_error: null,
      })
      .eq("id", lockedJob.id);

    if (completeJobError) {
      throw new Error(
        `Failed to mark migration completed: ${completeJobError.message}`
      );
    }

    const { error: idleProfileError } = await supabaseAdmin
      .from("profiles")
      .update({ privacy_sync_status: "idle" })
      .eq("id", targetUserId);

    if (idleProfileError) {
      throw new Error(
        `Failed to update profile sync status to idle: ${idleProfileError.message}`
      );
    }

    return jsonResponse(
      {
        status: "completed",
        jobId: lockedJob.id,
        direction: expectedDirection,
        migrated_items: migratedCount,
        total_items: lockedJob.total_items,
      },
      200
    );
  } catch (err) {
    const safeMessage = sanitizeErrorMessage(err);

    const { error: markJobFailedError } = await supabaseAdmin
      .from("media_privacy_migrations")
      .update({
        status: "failed",
        migrated_items: migratedCount,
        retry_count: (lockedJob.retry_count ?? 0) + 1,
        last_error: safeMessage,
      })
      .eq("id", lockedJob.id);

    const { error: markProfileFailedError } = await supabaseAdmin
      .from("profiles")
      .update({ privacy_sync_status: "failed" })
      .eq("id", targetUserId);

    const combinedError =
      markJobFailedError || markProfileFailedError
        ? `${safeMessage} (state persistence warning: ${sanitizeErrorMessage(
            markJobFailedError?.message || markProfileFailedError?.message
          )})`
        : safeMessage;

    return jsonResponse(
      {
        status: "failed",
        jobId: lockedJob.id,
        migrated_items: migratedCount,
        total_items: lockedJob.total_items,
        error: combinedError,
      },
      500
    );
  }
}
