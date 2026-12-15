import { envConfig } from '../config/env.js';
import { supabase } from '../config/supabase.js';

/**
 * Phase 1 safe Supabase status summary (performs zero DB/network writes and exposes no credentials).
 */
export function getSupabaseStatus() {
  return {
    isConfigured: envConfig.isValid && Boolean(supabase),
    appEnv: envConfig.appEnv,
    keySource: envConfig.keySource,
    errors: envConfig.errors,
  };
}
