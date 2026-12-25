import { createClient } from "npm:@supabase/supabase-js@2";
import { runWithAuth } from "./worker.ts";

Deno.serve((req) =>
  runWithAuth(req, () => {
    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    return {
      supabaseAdmin: createClient(url, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    };
  })
);
