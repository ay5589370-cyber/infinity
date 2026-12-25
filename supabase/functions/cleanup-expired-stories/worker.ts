import { requireServiceRoleJwt } from "../_shared/authAndSsrf.ts";

export interface CleanupExpiredDeps {
  supabaseAdmin: {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
    storage: {
      from: (bucket: string) => {
        remove: (paths: string[]) => Promise<{ error: unknown }>;
      };
    };
  };
}

export async function handleCleanupExpiredStories(
  req: Request,
  deps: CleanupExpiredDeps
): Promise<Response> {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body: { limit?: number } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const limit = Math.min(Math.max(Number(body?.limit ?? 25), 1), 100);
  const { data, error } = await deps.supabaseAdmin.rpc(
    "_internal_claim_expired_stories",
    { p_limit: limit }
  );

  if (error) {
    return new Response(JSON.stringify({ error: "Failed to claim expired stories" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const items = Array.isArray(data) ? data : [];
  let cleaned = 0;
  for (const item of items) {
    const paths = [item.object_path, item.thumbnail_path].filter(Boolean);
    if (paths.length > 0) {
      const { error: rmErr } = await deps.supabaseAdmin.storage
        .from(item.storage_bucket || "stories")
        .remove(paths);
      if (rmErr) continue;
    }
    const { data: marked } = await deps.supabaseAdmin.rpc(
      "_internal_mark_story_cleaned",
      { p_story_id: item.id }
    );
    if (marked) cleaned += 1;
  }

  return new Response(JSON.stringify({ claimed: items.length, cleaned }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export async function runWithAuth(
  req: Request,
  createDeps: () => CleanupExpiredDeps | Promise<CleanupExpiredDeps>
): Promise<Response> {
  const auth = requireServiceRoleJwt(req);
  if (!auth.ok) {
    return new Response(JSON.stringify({ error: auth.error }), {
      status: auth.status,
      headers: { "Content-Type": "application/json" },
    });
  }
  return handleCleanupExpiredStories(req, await createDeps());
}
