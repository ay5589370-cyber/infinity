import { supabase } from '../config/supabase.js';

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export const exploreService = {
  async searchHashtags(query = '', limit = 20) {
    const client = assertClient();
    const { data, error } = await client.rpc('search_hashtags', {
      p_query: query,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  async getExplorePosts({ tag = null, limit = 18 } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_explore_posts', {
      p_tag: tag,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  async getExploreReels({ tag = null, limit = 18 } = {}) {
    const client = assertClient();
    const { data, error } = await client.rpc('get_explore_reels', {
      p_tag: tag,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },
};
