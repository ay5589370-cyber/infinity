import { useCallback, useEffect, useRef, useState } from 'react';
import { Music, Pause, Play, RotateCcw, Volume2, X } from 'lucide-react';
import {
  audioService,
  createWebAudioMixer,
  isWebAudioSupported,
} from '../../../services/audioService.js';

export function AudioPickerModal({
  open,
  selectedTrack,
  videoVolume = 1,
  musicVolume = 0.7,
  reelDurationSeconds = null,
  onSelectTrack,
  onVolumeChange,
  onClose,
}) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [tracks, setTracks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [playingId, setPlayingId] = useState(null);
  const [error, setError] = useState('');
  const audioRef = useRef(null);
  const mixerRef = useRef(null);
  const routedThroughWebAudioRef = useRef(false);

  const stopPreview = useCallback(() => {
    const current = audioRef.current;
    if (current) {
      current.onended = null;
      current.onerror = null;
      current.ontimeupdate = null;
      try {
        current.pause();
        current.removeAttribute?.('src');
        current.load?.();
      } catch {
        // Ignore teardown errors
      }
      audioRef.current = null;
    }
    routedThroughWebAudioRef.current = false;
    setPlayingId(null);
  }, []);

  // Debounce search query (~250ms)
  useEffect(() => {
    if (!open) return undefined;
    const trimmed = query.trim();
    if (trimmed === '') {
      setDebouncedQuery('');
      return undefined;
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [open, query]);

  // Fetch catalog tracks when open or debouncedQuery changes
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setError('');
    setLoading(true);
    audioService
      .searchTracks(debouncedQuery)
      .then((rows) => {
        if (active) setTracks(rows ?? []);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Could not load audio catalog.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, debouncedQuery]);

  // Stop preview immediately whenever modal closes
  useEffect(() => {
    if (!open) {
      stopPreview();
    }
  }, [open, stopPreview]);

  // Cleanup audio and AudioContext on unmount
  useEffect(() => {
    return () => {
      stopPreview();
      mixerRef.current?.close().catch(() => null);
      mixerRef.current = null;
    };
  }, [stopPreview]);

  if (!open) return null;

  const togglePreview = async (track) => {
    setError('');
    if (playingId === track.id) {
      stopPreview();
      return;
    }

    const url = audioService.getTrackPublicUrl(track);
    if (!url) {
      setError('Audio preview unavailable for this track.');
      return;
    }

    try {
      stopPreview();

      if (!mixerRef.current) {
        mixerRef.current = createWebAudioMixer();
      }
      await mixerRef.current.resume();
      mixerRef.current.setVideoGain(videoVolume);
      mixerRef.current.setMusicGain(musicVolume);

      const audio = new Audio();
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      audio.src = url;

      const connected = mixerRef.current.connectMusicElement(audio);
      routedThroughWebAudioRef.current = connected;
      // Avoid double attenuation: when routed through GainNode, keep element volume at 1
      audio.volume = connected ? 1 : musicVolume;

      audio.onended = () => {
        if (audioRef.current === audio) {
          setPlayingId(null);
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          setError('Audio preview unavailable for this track.');
          setPlayingId(null);
        }
      };
      if (Number.isFinite(Number(reelDurationSeconds)) && Number(reelDurationSeconds) > 0) {
        const capSec = Number(reelDurationSeconds);
        audio.ontimeupdate = () => {
          if (audio.currentTime >= capSec) {
            stopPreview();
          }
        };
      }

      audioRef.current = audio;
      await audio.play();
      setPlayingId(track.id);
    } catch {
      stopPreview();
      setError('Audio preview blocked by browser autoplay policy or unavailable.');
    }
  };

  const handleClose = () => {
    stopPreview();
    onClose?.();
  };

  const handleSelectOriginalAudio = () => {
    stopPreview();
    onSelectTrack?.(null);
    onClose?.();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Audio catalog"
      className="fixed inset-0 z-[75] flex items-end justify-center bg-black/75 pb-20 md:items-center md:pb-0"
    >
      <div className="flex max-h-[80dvh] w-full max-w-md flex-col rounded-t-2xl border border-white/15 bg-[#18181b] p-4 text-white md:rounded-2xl">
        <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2">
            <Music className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
            <h2 className="text-sm font-semibold">Audio Catalog &amp; Mixer</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close audio catalog"
            className="rounded-full p-1 hover:bg-white/10"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tracks or genre..."
            aria-label="Search audio tracks"
            className="w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white focus:border-[var(--accent-primary)] focus:outline-none"
          />
          {selectedTrack && (
            <button
              type="button"
              onClick={handleSelectOriginalAudio}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/20 bg-white/5 px-2.5 py-2 text-[11px] font-medium text-zinc-200 hover:bg-white/10"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Original Audio
            </button>
          )}
        </div>

        {!isWebAudioSupported() && (
          <p className="mt-2 text-[11px] text-amber-300">
            Web Audio API unavailable; using standard volume fallback.
          </p>
        )}

        <div className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-black/40 p-2.5 text-xs">
          <div>
            <label htmlFor="mix-video-vol" className="flex items-center gap-1 text-zinc-300">
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              Original ({Math.round(videoVolume * 100)}%)
            </label>
            <input
              id="mix-video-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={videoVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                mixerRef.current?.setVideoGain(v);
                onVolumeChange?.({ videoVolume: v, musicVolume });
              }}
              className="mt-1 w-full"
            />
          </div>
          <div>
            <label htmlFor="mix-music-vol" className="flex items-center gap-1 text-zinc-300">
              <Music className="h-3.5 w-3.5" aria-hidden="true" />
              Track ({Math.round(musicVolume * 100)}%)
            </label>
            <input
              id="mix-music-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={musicVolume}
              onChange={(e) => {
                const v = Number(e.target.value);
                mixerRef.current?.setMusicGain(v);
                if (audioRef.current && !routedThroughWebAudioRef.current) {
                  audioRef.current.volume = v;
                }
                onVolumeChange?.({ videoVolume, musicVolume: v });
              }}
              className="mt-1 w-full"
            />
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-2 text-xs text-red-300">
            {error}
          </p>
        )}

        <div className="my-3 flex-1 space-y-2 overflow-y-auto text-xs">
          {loading ? (
            <p className="py-6 text-center text-zinc-400">Loading tracks...</p>
          ) : tracks.length === 0 ? (
            <p className="py-6 text-center text-zinc-400">No audio tracks found.</p>
          ) : (
            tracks.map((track) => {
              const active = selectedTrack?.id === track.id;
              return (
                <div
                  key={track.id}
                  data-selected={active ? 'true' : 'false'}
                  className={`flex items-center justify-between rounded-xl border p-2.5 ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/15'
                      : 'border-white/10 bg-black/40'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate font-semibold">{track.title}</p>
                      {active && (
                        <span className="rounded bg-[var(--accent-primary)]/30 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          Selected
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-zinc-400">
                      {track.artist} · {track.genre} · {track.duration_seconds}s
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => togglePreview(track)}
                      aria-label={
                        playingId === track.id ? `Pause ${track.title}` : `Preview ${track.title}`
                      }
                      className="rounded-lg bg-white/10 p-1.5"
                    >
                      {playingId === track.id ? (
                        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        stopPreview();
                        onSelectTrack?.(track);
                        onClose?.();
                      }}
                      className="rounded-lg bg-[var(--accent-primary)] px-2.5 py-1 font-semibold text-white"
                    >
                      {active ? 'Using' : 'Use'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
