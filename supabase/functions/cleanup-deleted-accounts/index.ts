import { createClient } from "npm:@supabase/supabase-js@2";
import { handleCleanupDeletedAccounts } from "./worker.ts";

Deno.serve((req) => {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabaseAdmin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return handleCleanupDeletedAccounts(req, { supabaseAdmin });
});
