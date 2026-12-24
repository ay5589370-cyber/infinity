import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import { handleInitReelTusUpload } from "./worker.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  const userJwt = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!supabaseUrl || !anonKey || !serviceRoleKey || !userJwt) {
    return new Response(JSON.stringify({ error: "Unauthorized or misconfigured" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${userJwt}` } },
    auth: { persistSession: false },
  });
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData.user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const body = await req.json().catch(() => ({}));
  const result = await handleInitReelTusUpload(
    {
      userId: userData.user.id,
      userJwt,
      sessionId: String(body.sessionId ?? ""),
      uploadLength: Number(body.uploadLength ?? 0),
    },
    {
      supabaseUrl,
      anonKey,
      fetchFn: fetch,
      newUuid: () => crypto.randomUUID(),
      getSession: async (sessionId) => {
        const { data, error } = await adminClient.rpc("_internal_get_reel_upload_session", {
          p_session_id: sessionId,
        });
        if (error) throw new Error(error.message);
        return data as Record<string, unknown> | null;
      },
      claimTusInit: async (sessionId, userId, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_claim_reel_tus_init", {
          p_session_id: sessionId,
          p_user_id: userId,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return data as {
          claimed: boolean;
          reason?: string;
          tus_upload_id?: string | null;
          storage_bucket?: string;
          object_path?: string;
          expected_mime_type?: string;
        };
      },
      releaseTusInitClaim: async (sessionId, userId, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_release_reel_tus_init_claim", {
          p_session_id: sessionId,
          p_user_id: userId,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return Boolean(data);
      },
      registerTusUpload: async (sessionId, userId, tusUploadId, claimToken) => {
        const { data, error } = await adminClient.rpc("_internal_register_reel_tus_upload", {
          p_session_id: sessionId,
          p_user_id: userId,
          p_tus_upload_id: tusUploadId,
          p_claim_token: claimToken,
        });
        if (error) throw new Error(error.message);
        return data as { registered: boolean; reason?: string; tus_upload_id?: string | null };
      },
    },
  );

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
