import { buildCorsHeaders, drainJobStorageBatch, type DeleteAccountDeps } from "../delete-account/worker.ts";

export interface CleanupWorkerDeps {
  supabaseAdmin: DeleteAccountDeps["supabaseAdmin"] & {
    auth: {
      admin: {
        getUserById: (id: string) => Promise<{
          data: { user: { id: string } | null };
          error: { status?: number; message?: string } | null;
        }>;
      };
    };
  };
}

function isAuthUserNotFound(error: { status?: number; message?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  return error.status === 404 || msg.includes("not found");
}

function decodeJwtRole(authHeader: string | null): string | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload?.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

export async function runCleanupDeletedAccounts(
  deps: CleanupWorkerDeps
): Promise<{ reconciled: number; storageProcessed: number; storageFailed: number }> {
  let reconciled = 0;
  const { data: preparedJobs } = await deps.supabaseAdmin.rpc(
    "_internal_claim_prepared_deletion_jobs",
    { p_limit: 10 }
  );

  if (Array.isArray(preparedJobs)) {
    for (const rawJob of preparedJobs) {
      const job = rawJob as { job_id: string; user_id: string };
      const { data, error } = await deps.supabaseAdmin.auth.admin.getUserById(job.user_id);

      if (!data?.user && isAuthUserNotFound(error)) {
        await deps.supabaseAdmin.rpc("_internal_set_account_deletion_status", {
          p_job_id: job.job_id,
          p_status: "cleanup_pending",
          p_error: null,
        });
        reconciled += 1;
      } else if (data?.user) {
        // User still exists: never clean Storage prematurely
        await deps.supabaseAdmin.rpc("_internal_set_account_deletion_status", {
          p_job_id: job.job_id,
          p_status: "failed",
          p_error: "Auth user still active during reconciliation",
        });
      }
      // On 5xx / network error, leave status as 'prepared' for next scheduled run
    }
  }

  const batch = await drainJobStorageBatch(deps.supabaseAdmin, null, 100);
  return {
    reconciled,
    storageProcessed: batch.processed,
    storageFailed: batch.failed,
  };
}

export async function handleCleanupDeletedAccounts(
  req: Request,
  deps: CleanupWorkerDeps
): Promise<Response> {
  const corsHeaders = buildCorsHeaders(req.headers.get("Origin"));
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const role = decodeJwtRole(req.headers.get("Authorization"));
  if (role !== "service_role") {
    return new Response(JSON.stringify({ error: "Service role authorization required" }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const result = await runCleanupDeletedAccounts(deps);
  return new Response(JSON.stringify({ ok: true, ...result }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
