import { supabase } from '../config/supabase.js';

function assertClient() {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

export function isWebAudioSupported() {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.AudioContext || window.webkitAudioContext)
  );
}

export function createWebAudioMixer() {
  if (!isWebAudioSupported()) {
    return {
      supported: false,
      setVideoGain: () => {},
      setMusicGain: () => {},
      resume: async () => false,
      close: async () => {},
    };
  }

  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  const videoGain = ctx.createGain();
  const musicGain = ctx.createGain();
  videoGain.gain.value = 1;
  musicGain.gain.value = 0.7;
  videoGain.connect(ctx.destination);
  musicGain.connect(ctx.destination);

  return {
    supported: true,
    context: ctx,
    videoGain,
    musicGain,
    setVideoGain(val) {
      videoGain.gain.value = Math.min(1, Math.max(0, Number(val)));
    },
    setMusicGain(val) {
      musicGain.gain.value = Math.min(1, Math.max(0, Number(val)));
    },
    async resume() {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx.state === 'running';
    },
    async close() {
      if (ctx.state !== 'closed') {
        await ctx.close();
      }
    },
  };
}

export const audioService = {
  async searchTracks(query = '', limit = 20) {
    const client = assertClient();
    const { data, error } = await client.rpc('search_audio_tracks', {
      p_query: query,
      p_limit: limit,
    });
    if (error) throw error;
    return data ?? [];
  },

  getTrackPublicUrl(track) {
    if (!track?.object_path) return null;
    const client = assertClient();
    const { data } = client.storage
      .from(track.storage_bucket || 'audio-assets')
      .getPublicUrl(track.object_path);
    return data?.publicUrl ?? null;
  },
};
