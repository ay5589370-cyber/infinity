import { supabase } from '../config/supabase.js';
import { queryClient } from '../core/query/queryClient.js';
import { ROUTES } from '../config/constants.js';

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export const authService = {
  async getSession() {
    const client = assertClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    return data.session;
  },

  onAuthStateChange(callback) {
    if (!supabase) {
      return { unsubscribe: () => {} };
    }
    const { data } = supabase.auth.onAuthStateChange(callback);
    return data.subscription;
  },

  async signUp({ email, password }) {
    const client = assertClient();
    const redirectTo =
      typeof window !== 'undefined'
        ? `${window.location.origin}${ROUTES.ONBOARDING}`
        : undefined;
    const { data, error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
    });
    if (error) throw error;
    return data;
  },

  async resendVerificationEmail(email) {
    const client = assertClient();
    const redirectTo =
      typeof window !== 'undefined'
        ? `${window.location.origin}${ROUTES.ONBOARDING}`
        : undefined;
    const { error } = await client.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: redirectTo ? { emailRedirectTo: redirectTo } : undefined,
    });
    if (error) throw error;
  },

  async signIn({ email, password }) {
    const client = assertClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw error;
    return data;
  },

  async signOut() {
    const client = assertClient();
    const { error } = await client.auth.signOut();
    queryClient.clear();
    if (error) throw error;
  },

  async requestPasswordReset(email) {
    const client = assertClient();
    const redirectTo =
      typeof window !== 'undefined'
        ? `${window.location.origin}${ROUTES.RESET_PASSWORD}`
        : undefined;
    const { error } = await client.auth.resetPasswordForEmail(
      email.trim(),
      redirectTo ? { redirectTo } : undefined
    );
    if (error) throw error;
  },

  async updatePassword(newPassword) {
    const client = assertClient();
    const { data, error } = await client.auth.updateUser({
      password: newPassword,
    });
    if (error) throw error;
    return data;
  },
};
