import { createClient } from '@supabase/supabase-js';
import { envConfig } from './env.js';

/**
 * Safely initializes the singleton Supabase client when envConfig is valid.
 * Performs ZERO network or database queries on import.
 */
export function createSafeSupabaseClient(config = envConfig) {
  if (!config.isValid) {
    return null;
  }

  return createClient(config.supabaseUrl, config.supabaseKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

export const supabase = createSafeSupabaseClient();
