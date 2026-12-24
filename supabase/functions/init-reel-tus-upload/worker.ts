import { isTrustedTusUploadUrl } from "../_shared/authAndSsrf.ts";

export interface InitTusDeps {
  supabaseUrl: string;
  anonKey: string;
  fetchFn: typeof fetch;
  newUuid: () => string;
  getSession: (sessionId: string) => Promise<Record<string, unknown> | null>;
  claimTusInit: (
    sessionId: string,
    userId: string,
    claimToken: string,
  ) => Promise<{
    claimed: boolean;
    reason?: string;
    tus_upload_id?: string | null;
    storage_bucket?: string;
    object_path?: string;
    expected_mime_type?: string;
  }>;
  releaseTusInitClaim: (sessionId: string, userId: string, claimToken: string) => Promise<boolean>;
  registerTusUpload: (
    sessionId: string,
    userId: string,
    tusUploadId: string,
    claimToken: string,
  ) => Promise<{ registered: boolean; reason?: string; tus_upload_id?: string | null }>;
}

export interface InitTusInput {
  userId: string;
  userJwt: string;
  sessionId: string;
  uploadLength: number;
}

export interface InitTusResult {
  status: number;
  body: Record<string, unknown>;
}

function toBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function buildTusUploadMetadata(params: {
  bucketName: string;
  objectName: string;
  contentType: string;
}): string {
  return [
    `bucketName ${toBase64(params.bucketName)}`,
    `objectName ${toBase64(params.objectName)}`,
    `contentType ${toBase64(params.contentType)}`,
    `cacheControl ${toBase64("3600")}`,
  ].join(",");
}

async function deleteUnregisteredTusUpload(
  fetchFn: typeof fetch,
  tusUrl: string,
  supabaseUrl: string,
  userJwt: string,
  anonKey: string,
): Promise<void> {
  if (!isTrustedTusUploadUrl(tusUrl, supabaseUrl)) return;
  try {
    await fetchFn(tusUrl, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${userJwt}`,
        apikey: anonKey,
        "Tus-Resumable": "1.0.0",
      },
    });
  } catch {
    // Best-effort compensation when DB registration fails
  }
}

export async function handleInitReelTusUpload(
  input: InitTusInput,
  deps: InitTusDeps,
): Promise<InitTusResult> {
  if (!input.sessionId || !Number.isInteger(input.uploadLength) || input.uploadLength < 1 || input.uploadLength > 36_700_160) {
    return { status: 400, body: { error: "Invalid sessionId or uploadLength" } };
  }

  const session = await deps.getSession(input.sessionId);
  if (!session || session.user_id !== input.userId) {
    return { status: 404, body: { error: "Upload session not found" } };
  }

  if (session.status !== "reserved") {
    return { status: 409, body: { error: `Session cannot be initialized in status ${String(session.status)}` } };
  }

  if (new Date(String(session.expires_at)).getTime() <= Date.now()) {
    return { status: 409, body: { error: "Upload session has expired" } };
  }

  if (typeof session.tus_upload_id === "string" && session.tus_upload_id.length > 0) {
    if (!isTrustedTusUploadUrl(session.tus_upload_id, deps.supabaseUrl)) {
      return { status: 409, body: { error: "Stored TUS upload URL failed origin validation" } };
    }
    return {
      status: 200,
      body: {
        uploadUrl: session.tus_upload_id,
        tusUploadId: session.tus_upload_id,
        idempotent: true,
      },
    };
  }

  // Serialize BEFORE TUS POST using DB pre-POST claim
  const claimToken = deps.newUuid();
  const claim = await deps.claimTusInit(input.sessionId, input.userId, claimToken);
  if (!claim.claimed) {
    if (claim.reason === "already_registered" && typeof claim.tus_upload_id === "string") {
      return {
        status: 200,
        body: {
          uploadUrl: claim.tus_upload_id,
          tusUploadId: claim.tus_upload_id,
          idempotent: true,
        },
      };
    }
    if (claim.reason === "in_flight") {
      return { status: 409, body: { error: "TUS upload initialization already in flight", retryable: true } };
    }
    return { status: 409, body: { error: `Session cannot be initialized (${claim.reason ?? "conflict"})` } };
  }

  const tusEndpoint = `${deps.supabaseUrl.replace(/\/$/, "")}/storage/v1/upload/resumable`;
  const metadata = buildTusUploadMetadata({
    bucketName: String(claim.storage_bucket ?? session.storage_bucket),
    objectName: String(claim.object_path ?? session.object_path),
    contentType: String(claim.expected_mime_type ?? session.expected_mime_type),
  });

  let tusResponse: Response;
  try {
    tusResponse = await deps.fetchFn(tusEndpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.userJwt}`,
        apikey: deps.anonKey,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": String(input.uploadLength),
        "Upload-Metadata": metadata,
        "x-upsert": "false",
      },
    });
  } catch (err) {
    await deps.releaseTusInitClaim(input.sessionId, input.userId, claimToken).catch(() => false);
    return {
      status: 502,
      body: { error: err instanceof Error ? err.message : "TUS POST failed" },
    };
  }

  if (!tusResponse.ok) {
    await deps.releaseTusInitClaim(input.sessionId, input.userId, claimToken).catch(() => false);
    return {
      status: tusResponse.status >= 400 && tusResponse.status < 500 ? tusResponse.status : 502,
      body: { error: `Failed to initialize TUS upload (${tusResponse.status})` },
    };
  }

  const location = tusResponse.headers.get("Location") ?? tusResponse.headers.get("location");
  if (!location) {
    await deps.releaseTusInitClaim(input.sessionId, input.userId, claimToken).catch(() => false);
    return { status: 502, body: { error: "Storage TUS POST response missing Location header" } };
  }

  const tusUploadUrl = new URL(location, tusEndpoint).toString();
  if (!isTrustedTusUploadUrl(tusUploadUrl, deps.supabaseUrl)) {
    await deps.releaseTusInitClaim(input.sessionId, input.userId, claimToken).catch(() => false);
    return { status: 502, body: { error: "Untrusted Storage TUS Location URL" } };
  }

  let reg: { registered: boolean; reason?: string; tus_upload_id?: string | null };
  try {
    reg = await deps.registerTusUpload(input.sessionId, input.userId, tusUploadUrl, claimToken);
  } catch (err) {
    await deleteUnregisteredTusUpload(deps.fetchFn, tusUploadUrl, deps.supabaseUrl, input.userJwt, deps.anonKey);
    await deps.releaseTusInitClaim(input.sessionId, input.userId, claimToken).catch(() => false);
    return {
      status: 503,
      body: { error: err instanceof Error ? err.message : "Failed to persist TUS upload ID" },
    };
  }

  if (!reg.registered) {
    await deleteUnregisteredTusUpload(deps.fetchFn, tusUploadUrl, deps.supabaseUrl, input.userJwt, deps.anonKey);
    if (reg.reason === "already_registered" && typeof reg.tus_upload_id === "string" && reg.tus_upload_id.length > 0) {
      return {
        status: 200,
        body: {
          uploadUrl: reg.tus_upload_id,
          tusUploadId: reg.tus_upload_id,
          idempotent: true,
        },
      };
    }
    return { status: 409, body: { error: `Could not register TUS upload (${reg.reason ?? "conflict"})` } };
  }

  return {
    status: 200,
    body: {
      uploadUrl: tusUploadUrl,
      tusUploadId: tusUploadUrl,
      idempotent: false,
    },
  };
}
