const ALLOWED_ORIGINS = new Set([
  "https://infinity-theta-smoky.vercel.app",
  "https://localhost",
  "http://localhost",
  "http://localhost:5173",
  "capacitor://localhost",
]);

export function buildCorsHeaders(origin: string | null): Record<string, string> {
  const allowedOrigin = origin && ALLOWED_ORIGINS.has(origin)
    ? origin
    : "https://infinity-theta-smoky.vercel.app";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function isNotFoundStorageError(error: { message?: string; statusCode?: string | number } | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  return error.statusCode === 404 || error.statusCode === "404" || msg.includes("not found");
}

export interface DeleteAccountDeps {
  userClient: {
    auth: {
      getUser: () => Promise<{ data: { user: { id: string } | null }; error: unknown }>;
    };
  };
  supabaseAdmin: {
    rpc: (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;
    auth: {
      admin: {
        deleteUser: (id: string) => Promise<{ error: { message?: string } | null }>;
      };
    };
    storage: {
      from: (bucket: string) => {
        remove: (paths: string[]) => Promise<{ error: { message?: string; statusCode?: string | number } | null }>;
      };
    };
  };
}

export async function drainJobStorageBatch(
  supabaseAdmin: DeleteAccountDeps["supabaseAdmin"],
  jobId: string | null,
  limit = 100
): Promise<{ processed: number; failed: number }> {
  const { data: items, error: claimErr } = await supabaseAdmin.rpc(
    "_internal_claim_deletion_storage_batch",
    { p_limit: limit, p_job_id: jobId }
  );

  if (claimErr || !Array.isArray(items) || items.length === 0) {
    return { processed: 0, failed: 0 };
  }

  let processed = 0;
  let failed = 0;

  for (const rawItem of items) {
    const item = rawItem as { id: string; bucket_id: string; object_path: string };
    if (item.bucket_id === "audio-assets") {
      await supabaseAdmin.rpc("_internal_mark_deletion_storage_item", {
        p_item_id: item.id,
        p_status: "dead_letter",
        p_error: "Shared audio-assets bucket is protected",
      });
      failed += 1;
      continue;
    }

    const { error: rmErr } = await supabaseAdmin.storage
      .from(item.bucket_id)
      .remove([item.object_path]);

    if (!rmErr || isNotFoundStorageError(rmErr)) {
      await supabaseAdmin.rpc("_internal_mark_deletion_storage_item", {
        p_item_id: item.id,
        p_status: "deleted",
        p_error: null,
      });
      processed += 1;
    } else {
      await supabaseAdmin.rpc("_internal_mark_deletion_storage_item", {
        p_item_id: item.id,
        p_status: "failed",
        p_error: rmErr.message ?? "Storage removal failed",
      });
      failed += 1;
    }
  }

  await supabaseAdmin.rpc("_internal_finalize_completed_deletion_jobs");
  return { processed, failed };
}

export async function handleDeleteAccount(
  req: Request,
  deps: DeleteAccountDeps
): Promise<Response> {
  const corsHeaders = buildCorsHeaders(req.headers.get("Origin"));

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, corsHeaders);
  }

  const { data: authData, error: authErr } = await deps.userClient.auth.getUser();
  const uid = authData?.user?.id;
  if (authErr || !uid) {
    return jsonResponse({ error: "Authentication required" }, 401, corsHeaders);
  }

  const { data: jobId, error: prepErr } = await deps.supabaseAdmin.rpc(
    "_internal_prepare_account_deletion",
    { p_user_id: uid }
  );

  if (prepErr || !jobId) {
    const isAdminBlocked = prepErr?.code === "42501" || (prepErr?.message ?? "").includes("Admin");
    return jsonResponse(
      { error: isAdminBlocked ? "Admin accounts cannot self-delete." : "Unable to prepare account deletion." },
      isAdminBlocked ? 403 : 500,
      corsHeaders
    );
  }

  const { error: deleteErr } = await deps.supabaseAdmin.auth.admin.deleteUser(uid);
  if (deleteErr) {
    await deps.supabaseAdmin.rpc("_internal_set_account_deletion_status", {
      p_job_id: jobId,
      p_status: "failed",
      p_error: "Auth user deletion failed",
    });
    return jsonResponse({ error: "Unable to delete account right now." }, 500, corsHeaders);
  }

  await deps.supabaseAdmin.rpc("_internal_set_account_deletion_status", {
    p_job_id: jobId,
    p_status: "cleanup_pending",
    p_error: null,
  });

  await drainJobStorageBatch(deps.supabaseAdmin, String(jobId), 100);

  return jsonResponse({ ok: true, jobId: String(jobId) }, 200, corsHeaders);
}
