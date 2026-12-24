import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import { isTrustedTusUploadUrl } from "../_shared/authAndSsrf.ts";
import { handleCleanupReelUploadHttp, type CleanupSessionRow } from "./worker.ts";

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !anonKey || !serviceRoleKey || !token) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const body = await req.json().catch(() => ({}));
  const result = await handleCleanupReelUploadHttp(
    {
      token,
      serviceRoleKey,
      sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
      limit: Number(body.limit ?? 20),
      getAuthenticatedUserId: async () => {
        const { data, error } = await userClient.auth.getUser();
        if (error || !data.user) return null;
        return data.user.id;
      },
    },
    {
      supabaseUrl,
      claimExpiredSessions: async (lim, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_claim_expired_reel_sessions", {
          p_batch_size: lim,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return (data ?? []) as CleanupSessionRow[];
      },
      getSessionById: async (sessionId) => {
        const { data, error } = await adminClient.rpc("_internal_get_reel_upload_session", {
          p_session_id: sessionId,
        });
        if (error) throw new Error(error.message);
        return data as CleanupSessionRow | null;
      },
      failCleanupSession: async (sessionId, claimToken, errMsg) => {
        const { data, error } = await adminClient.rpc("_internal_fail_reel_cleanup_session", {
          p_session_id: sessionId,
          p_claim_token: claimToken,
          p_error: errMsg,
        });
        if (error) throw new Error(error.message);
        return Boolean(data);
      },
      reserveObjectForDeletion: async (bucket, path, claimToken, excludeReelId) => {
        const { data, error } = await adminClient.rpc("_internal_reserve_object_for_deletion", {
          p_bucket: bucket,
          p_path: path,
          p_claim_token: claimToken,
          p_exclude_reel_id: excludeReelId,
        });
        if (error) throw new Error(error.message);
        return Boolean(data);
      },
      confirmObjectDeleted: async (bucket, path, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_confirm_object_deleted", {
          p_bucket: bucket,
          p_path: path,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return Boolean(data);
      },
      finalizeRelease: async (sessionId, mediaRole, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_finalize_reel_upload_release", {
          p_session_id: sessionId,
          p_media_role: mediaRole,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return data as { ok: boolean; released?: boolean };
      },
      objectExists: async (bucket, path) => {
        return await adminClient.storage.from(bucket).exists(path);
      },
      removeObject: async (bucket, path) => {
        const { error } = await adminClient.storage.from(bucket).remove([path]);
        return { error };
      },
      deleteTusUpload: async (tusUploadId) => {
        if (!isTrustedTusUploadUrl(tusUploadId, supabaseUrl)) {
          throw new Error("Untrusted TUS URL");
        }
        const res = await fetch(tusUploadId, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${serviceRoleKey}`,
            apikey: serviceRoleKey,
            "Tus-Resumable": "1.0.0",
          },
        });
        return { ok: res.ok, status: res.status };
      },
      newUuid: () => crypto.randomUUID(),
    },
  );

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { "Content-Type": "application/json" },
  });
});
