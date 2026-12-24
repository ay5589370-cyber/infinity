import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  handleCleanupPublishedReelsHttp,
  type CleanupPublishedReelsDeps,
  type PublishedCleanupItem,
} from "./worker.ts";

function buildAdminDeps(adminClient: SupabaseClient): CleanupPublishedReelsDeps {
  return {
    claimItems: async (lim, claimToken) => {
      const { data, error } = await adminClient.rpc("_internal_claim_published_reel_cleanup_items", {
        p_limit: lim,
        p_claim_token: claimToken,
      });
      if (error) throw new Error(error.message);
      return (data ?? []) as PublishedCleanupItem[];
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
    completeItem: async (itemId, claimToken) => {
      const { data, error } = await adminClient.rpc("_internal_complete_published_reel_cleanup_item", {
        p_item_id: itemId,
        p_claim_token: claimToken,
      });
      if (error) throw new Error(error.message);
      return Boolean(data);
    },
    failItem: async (itemId, claimToken, errMsg) => {
      const { data, error } = await adminClient.rpc("_internal_fail_published_reel_cleanup_item", {
        p_item_id: itemId,
        p_claim_token: claimToken,
        p_error: errMsg,
      });
      if (error) throw new Error(error.message);
      return Boolean(data);
    },
    objectExists: async (bucket, path) => {
      return await adminClient.storage.from(bucket).exists(path);
    },
    removeObject: async (bucket, path) => {
      const { error } = await adminClient.storage.from(bucket).remove([path]);
      return { error };
    },
    newUuid: () => crypto.randomUUID(),
  };
}

const UNCONFIGURED_DEPS: CleanupPublishedReelsDeps = {
  claimItems: async () => {
    throw new Error("Supabase admin client not configured");
  },
  reserveObjectForDeletion: async () => false,
  confirmObjectDeleted: async () => false,
  completeItem: async () => false,
  failItem: async () => false,
  objectExists: async () => ({ data: false, error: { message: "Not configured" } }),
  removeObject: async () => ({ error: { message: "Not configured" } }),
  newUuid: () => crypto.randomUUID(),
};

Deno.serve(async (req: Request) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const rawBody = req.method === "POST" ? await req.text() : undefined;

  const deps =
    supabaseUrl && serviceRoleKey
      ? buildAdminDeps(createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } }))
      : UNCONFIGURED_DEPS;

  const result = await handleCleanupPublishedReelsHttp(
    {
      method: req.method,
      supabaseUrl,
      serviceRoleKey,
      token,
      rawBody,
    },
    deps,
  );

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { "Content-Type": "application/json" },
  });
});
