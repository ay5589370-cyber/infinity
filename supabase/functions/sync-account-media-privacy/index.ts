// Phase 4 Edge Function: sync-account-media-privacy (DEC-05)
// Prepared locally — NOT yet deployed to Staging or Production.
// Safely migrates post media and thumbnails between public and private Storage buckets.

import { createClient } from "npm:@supabase/supabase-js@2";
import { CORS_HEADERS, handlePrivacySyncRequest } from "./worker.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !supabaseServiceKey) {
    return Response.json(
      { error: "Server configuration incomplete" },
      { status: 500, headers: CORS_HEADERS }
    );
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return handlePrivacySyncRequest(req, { supabaseAdmin });
});
