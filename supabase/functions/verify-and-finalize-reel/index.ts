import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import { handleVerifyAndFinalizeReel } from "./worker.ts";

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
  const result = await handleVerifyAndFinalizeReel(
    {
      userId: userData.user.id,
      sessionId: String(body.sessionId ?? ""),
      caption: typeof body.caption === "string" ? body.caption : "",
      audioTitle: typeof body.audioTitle === "string" ? body.audioTitle : "Original Audio",
      audioTrackId: typeof body.audioTrackId === "string" && body.audioTrackId.trim()
        ? body.audioTrackId.trim()
        : null,
      commentsDisabled: Boolean(body.commentsDisabled),
    },
    {
      getSession: async (sessionId) => {
        const { data, error } = await adminClient.rpc("_internal_get_reel_upload_session", {
          p_session_id: sessionId,
        });
        if (error) throw new Error(error.message);
        return data as Record<string, unknown> | null;
      },
      createSignedUrl: async (bucket, path, expiresIn) => {
        const { data, error } = await adminClient.storage.from(bucket).createSignedUrl(path, expiresIn);
        if (error || !data?.signedUrl) {
          throw new Error(error?.message ?? "Failed to create signed URL");
        }
        return data.signedUrl;
      },
      headObjectSize: async (signedUrl) => {
        const res = await fetch(signedUrl, { method: "HEAD" });
        if (!res.ok) throw new Error(`HEAD object failed (${res.status})`);
        return Number(res.headers.get("content-length") ?? "0");
      },
      fetchRange: async (signedUrl, start, endExclusive) => {
        const res = await fetch(signedUrl, {
          headers: { Range: `bytes=${start}-${endExclusive - 1}` },
        });
        if (!res.ok) throw new Error(`Range read failed (${res.status})`);
        return new Uint8Array(await res.arrayBuffer());
      },
      markVerified: async (p) => {
        const { data, error } = await adminClient.rpc("_internal_mark_reel_verified", {
          p_session_id: p.sessionId,
          p_user_id: p.userId,
          p_actual_video_bytes: p.videoBytes,
          p_actual_thumb_bytes: p.thumbBytes,
          p_width: p.width,
          p_height: p.height,
          p_duration_seconds: p.durationSeconds,
          p_codec_info: p.codecInfo,
        });
        if (error) throw new Error(error.message);
        return data as { ok: boolean; reason?: string };
      },
      validateAudioTrack: async (audioTrackId) => {
        const { data, error } = await adminClient
          .from("audio_tracks")
          .select("id, is_active")
          .eq("id", audioTrackId)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return Boolean(data && data.is_active === true);
      },
      commitPublication: async (p) => {
        const { data, error } = await adminClient.rpc("_internal_commit_reel_publication", {
          p_session_id: p.sessionId,
          p_user_id: p.userId,
          p_caption: p.caption,
          p_audio_title: p.audioTitle,
          p_comments_disabled: p.commentsDisabled,
          p_audio_track_id: p.audioTrackId,
        });
        if (error) throw new Error(error.message);
        return data as { ok: boolean; reel_id?: string; idempotent?: boolean; reason?: string };
      },
      markCleanupPending: async (sessionId, userId, reason) => {
        await adminClient.rpc("_internal_mark_session_cleanup_pending", {
          p_session_id: sessionId,
          p_user_id: userId,
          p_reason: reason,
        });
      },
    },
  );

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
