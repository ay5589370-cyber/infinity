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
      connectVideoElement: () => false,
      connectMusicElement: () => false,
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

  const connectedElements = new WeakMap();
  const sourceNodes = new Set();

  const connectElement = (element, gainNode) => {
    if (!element || typeof ctx.createMediaElementSource !== 'function') {
      return false;
    }
    if (connectedElements.has(element)) {
      return false;
    }
    try {
      const source = ctx.createMediaElementSource(element);
      source.connect(gainNode);
      connectedElements.set(element, source);
      sourceNodes.add(source);
      return true;
    } catch {
      return false;
    }
  };

  return {
    supported: true,
    context: ctx,
    videoGain,
    musicGain,
    connectVideoElement(element) {
      return connectElement(element, videoGain);
    },
    connectMusicElement(element) {
      return connectElement(element, musicGain);
    },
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
      for (const node of sourceNodes) {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors during teardown
        }
      }
      sourceNodes.clear();
      try {
        videoGain.disconnect();
        musicGain.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
      if (ctx.state !== 'closed') {
        await ctx.close();
      }
    },
  };
}

/**
 * Attaches synchronized playback listeners between a Reel <video> and an <audio> track.
 * Policy:
 * - Music starts at 0s with the video.
 * - Longer tracks stop/reset when the video ends or loops back to 0s.
 * - Shorter tracks play once per Reel pass (no mid-pass loop) and restart when the video restarts/loops.
 */
export function attachVideoAudioSync(videoEl, audioEl, { onPlayError, maxDurationSeconds } = {}) {
  if (!videoEl || !audioEl) return () => {};

  let lastTime = Number(videoEl.currentTime || 0);
  audioEl.loop = false;

  const isWithinAudioBounds = (t) => {
    const dur = Number(audioEl.duration);
    const hasAudioDur = Number.isFinite(dur) && dur > 0;
    const withinAudio = !hasAudioDur || t < dur - 0.05;
    const withinReel =
      !Number.isFinite(Number(maxDurationSeconds)) ||
      Number(maxDurationSeconds) <= 0 ||
      t < Number(maxDurationSeconds);
    return withinAudio && withinReel;
  };

  const syncPlay = () => {
    const t = Number(videoEl.currentTime || 0);
    if (!isWithinAudioBounds(t)) {
      audioEl.pause();
      return;
    }
    if (Math.abs(Number(audioEl.currentTime || 0) - t) > 0.25) {
      audioEl.currentTime = t;
    }
    const p = audioEl.play();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => onPlayError?.(err));
    }
  };

  const handlePlay = () => {
    syncPlay();
  };

  const handlePause = () => {
    audioEl.pause();
  };

  const handleSeeked = () => {
    const t = Number(videoEl.currentTime || 0);
    lastTime = t;
    if (!isWithinAudioBounds(t)) {
      audioEl.pause();
      return;
    }
    audioEl.currentTime = t;
    if (!videoEl.paused) {
      syncPlay();
    }
  };

  const handleEnded = () => {
    audioEl.pause();
    audioEl.currentTime = 0;
    lastTime = 0;
  };

  const handleTimeUpdate = () => {
    const t = Number(videoEl.currentTime || 0);
    if (
      Number.isFinite(Number(maxDurationSeconds)) &&
      Number(maxDurationSeconds) > 0 &&
      t >= Number(maxDurationSeconds)
    ) {
      audioEl.pause();
    } else if (t + 0.5 < lastTime) {
      // Video looped back to start
      audioEl.currentTime = t;
      if (!videoEl.paused) {
        syncPlay();
      }
    }
    lastTime = t;
  };

  videoEl.addEventListener('play', handlePlay);
  videoEl.addEventListener('pause', handlePause);
  videoEl.addEventListener('seeked', handleSeeked);
  videoEl.addEventListener('ended', handleEnded);
  videoEl.addEventListener('timeupdate', handleTimeUpdate);

  return () => {
    videoEl.removeEventListener('play', handlePlay);
    videoEl.removeEventListener('pause', handlePause);
    videoEl.removeEventListener('seeked', handleSeeked);
    videoEl.removeEventListener('ended', handleEnded);
    videoEl.removeEventListener('timeupdate', handleTimeUpdate);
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
