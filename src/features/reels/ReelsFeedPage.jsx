import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Clapperboard,
  Music,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ROUTES } from '../../config/constants.js';
import { AuthContext } from '../../core/auth/useAuth.js';
import { isLikelyWebmUnsupportedViewer } from '../../platform/mediaCapabilities.js';
import {
  attachVideoAudioSync,
  audioService,
  createWebAudioMixer,
} from '../../services/audioService.js';
import {
  getSignedUrlCacheKey,
  getSignedUrlsBatch,
  invalidateSignedUrl,
  mapReelError,
  reelService,
} from '../../services/reelService.js';
import { ReelActionsDrawer } from './components/ReelActionsDrawer.jsx';
import { ReelToast } from './components/ReelToast.jsx';

export function ReelsFeedPage({ deepLink = false }) {
  const { id: deepLinkId } = useParams();
  const navigate = useNavigate();
  const currentUserId = useContext(AuthContext)?.user?.id ?? null;

  const [mode, setMode] = useState('feed');
  const [reels, setReels] = useState([]);
  const [signedUrls, setSignedUrls] = useState(() => new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [muted, setMuted] = useState(true);
  const [activeReelId, setActiveReelId] = useState(null);
  const [toast, setToast] = useState(null);
  const videoRefs = useRef(new Map());
  const audioRef = useRef(null);
  const mixerRef = useRef(null);
  const syncCleanupRef = useRef(null);

  const hydrateSignedUrls = useCallback(async (items) => {
    const targets = [];
    for (const r of items) {
      if (r.storage_bucket && r.object_path) {
        targets.push({ bucket: r.storage_bucket, path: r.object_path });
      }
      if (r.thumbnail_bucket && r.thumbnail_path) {
        targets.push({ bucket: r.thumbnail_bucket, path: r.thumbnail_path });
      }
    }
    if (targets.length === 0) return;
    const urlMap = await getSignedUrlsBatch(targets);
    setSignedUrls(new Map(urlMap));
  }, []);

  const loadReels = useCallback(
    async (selectedMode) => {
      setLoading(true);
      setLoadError(null);
      try {
        const rows = await reelService.getReelsFeed({ mode: selectedMode, limit: 15 });
        let ordered = rows;
        if (deepLink && deepLinkId) {
          const targetIdx = rows.findIndex((r) => r.id === deepLinkId);
          if (targetIdx > 0) {
            const copy = [...rows];
            const [picked] = copy.splice(targetIdx, 1);
            ordered = [picked, ...copy];
          }
        }
        setReels(ordered);
        setActiveReelId(ordered[0]?.id ?? null);
        await hydrateSignedUrls(ordered);
      } catch (err) {
        if (import.meta.env.DEV) {
          console.error('[ReelsFeedPage] Failed to load reels:', err);
        }
        const message = mapReelError(err);
        setLoadError(message);
        setToast({ type: 'error', message });
      } finally {
        setLoading(false);
      }
    },
    [deepLink, deepLinkId, hydrateSignedUrls]
  );

  useEffect(() => {
    loadReels(mode);
  }, [mode, loadReels]);

  useEffect(() => {
    if (!activeReelId) return;
    reelService.recordView(activeReelId).catch(() => null);
  }, [activeReelId]);

  useEffect(() => {
    const stopCatalogAudio = () => {
      syncCleanupRef.current?.();
      syncCleanupRef.current = null;
      if (audioRef.current) {
        audioRef.current.onerror = null;
        audioRef.current.pause();
        audioRef.current.removeAttribute?.('src');
        audioRef.current.load?.();
        audioRef.current = null;
      }
    };

    stopCatalogAudio();

    if (!activeReelId) return undefined;
    const activeReel = reels.find((r) => r.id === activeReelId);
    const activeVideo = videoRefs.current.get(activeReelId);

    for (const [id, vid] of videoRefs.current.entries()) {
      if (id !== activeReelId && vid && !vid.paused) {
        vid.pause();
      }
    }

    if (!activeReel?.audio_object_path || !activeVideo) {
      return undefined;
    }

    const trackUrl = audioService.getTrackPublicUrl({
      storage_bucket: activeReel.audio_storage_bucket || 'audio-assets',
      object_path: activeReel.audio_object_path,
    });
    if (!trackUrl) return undefined;

    if (!mixerRef.current) {
      mixerRef.current = createWebAudioMixer();
    }
    mixerRef.current.setVideoGain(muted ? 0 : 1);
    mixerRef.current.setMusicGain(muted ? 0 : 0.7);
    mixerRef.current.connectVideoElement(activeVideo);

    const audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.src = trackUrl;
    const connected = mixerRef.current.connectMusicElement(audio);
    audio.muted = muted;
    audio.volume = connected ? 1 : 0.7;
    audio.onerror = () => {
      // Missing/unavailable audio degrades gracefully to video-only playback
      stopCatalogAudio();
    };
    audioRef.current = audio;

    syncCleanupRef.current = attachVideoAudioSync(activeVideo, audio, {
      maxDurationSeconds: activeReel.duration_seconds,
    });

    if (!muted && !activeVideo.paused) {
      mixerRef.current.resume().catch(() => null);
      audio.currentTime = Number(activeVideo.currentTime || 0);
      audio.play().catch(() => null);
    }

    return stopCatalogAudio;
  }, [activeReelId, reels, muted]);

  useEffect(() => {
    return () => {
      syncCleanupRef.current?.();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      mixerRef.current?.close().catch(() => null);
      mixerRef.current = null;
    };
  }, []);

  const handleVideoError = async (reel) => {
    invalidateSignedUrl(reel.storage_bucket, reel.object_path);
    try {
      const refreshed = await getSignedUrlsBatch([
        { bucket: reel.storage_bucket, path: reel.object_path },
      ]);
      setSignedUrls((prev) => {
        const next = new Map(prev);
        for (const [k, v] of refreshed.entries()) next.set(k, v);
        return next;
      });
    } catch {
      setToast({
        type: 'error',
        message: 'Video playback failed or access was revoked.',
      });
    }
  };

  const handleLikeToggle = async (reel) => {
    if (!currentUserId) return;
    try {
      const nextLiked = await reelService.toggleLike(
        reel.id,
        currentUserId,
        reel.viewer_has_liked
      );
      setReels((prev) =>
        prev.map((r) =>
          r.id === reel.id
            ? {
                ...r,
                viewer_has_liked: nextLiked,
                likes_count: Math.max(0, (r.likes_count ?? 0) + (nextLiked ? 1 : -1)),
              }
            : r
        )
      );
    } catch (err) {
      setToast({ type: 'error', message: mapReelError(err) });
    }
  };

  const handleSaveToggle = async (reel) => {
    if (!currentUserId) return;
    try {
      const nextSaved = await reelService.toggleSave(
        reel.id,
        currentUserId,
        reel.viewer_has_saved
      );
      setReels((prev) =>
        prev.map((r) =>
          r.id === reel.id
            ? {
                ...r,
                viewer_has_saved: nextSaved,
                saves_count: Math.max(0, (r.saves_count ?? 0) + (nextSaved ? 1 : -1)),
              }
            : r
        )
      );
    } catch (err) {
      setToast({ type: 'error', message: mapReelError(err) });
    }
  };

  const handleDeleted = (deletedId) => {
    setReels((prev) => prev.filter((r) => r.id !== deletedId));
    setToast({ type: 'success', message: 'Reel deleted.' });
  };

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(ROUTES.REELS);
    }
  };

  return (
    <section aria-label="Reels viewport" className="relative min-h-[calc(100dvh-56px)] text-white md:min-h-[100dvh]">
      <h1 className="sr-only">Infinity Reels</h1>
      <ReelToast toast={toast} onDismiss={() => setToast(null)} />

      <div className="safe-top sticky top-0 z-30 flex items-center justify-between px-3 py-2">
        {deepLink ? (
          <button
            type="button"
            onClick={handleBack}
            aria-label="Back from Reel"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md hover:bg-black/80"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : (
          <div className="flex gap-1.5 rounded-full bg-black/60 p-1 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setMode('feed')}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                mode === 'feed' ? 'bg-[var(--accent-primary)] text-white' : 'text-zinc-300'
              }`}
            >
              For You
            </button>
            <button
              type="button"
              onClick={() => setMode('trending')}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                mode === 'trending' ? 'bg-[var(--accent-primary)] text-white' : 'text-zinc-300'
              }`}
            >
              Trending
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          aria-label={muted ? 'Unmute Reels' : 'Mute Reels'}
          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-md"
        >
          {muted ? (
            <VolumeX className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Volume2 className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {loading ? (
        <div className="flex min-h-[70dvh] items-center justify-center text-sm text-zinc-400">
          Loading Reels...
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center"
        >
          <Clapperboard className="h-10 w-10 text-red-400" aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold">Could not load Reels</h1>
          <p className="mt-1 max-w-xs text-xs text-zinc-400">{loadError}</p>
          <button
            type="button"
            onClick={() => loadReels(mode)}
            className="mt-4 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-semibold text-white"
          >
            Retry
          </button>
        </div>
      ) : reels.length === 0 ? (
        <div className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center">
          <Clapperboard className="h-10 w-10 text-[var(--accent-primary)]" aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold">No Reels yet</h1>
          <p className="mt-1 text-xs text-zinc-400">
            Be the first to share a short vertical video.
          </p>
          <Link
            to={ROUTES.CREATE_REEL}
            className="mt-4 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-xs font-semibold text-white"
          >
            Create Reel
          </Link>
        </div>
      ) : (
        <div className="snap-y snap-mandatory space-y-4 px-3 pb-16">
          {reels.map((reel) => {
            const videoUrl = signedUrls.get(
              getSignedUrlCacheKey(reel.storage_bucket, reel.object_path)
            );
            const posterUrl = signedUrls.get(
              getSignedUrlCacheKey(reel.thumbnail_bucket, reel.thumbnail_path)
            );

            return (
              <article
                key={reel.id}
                onMouseEnter={() => setActiveReelId(reel.id)}
                className="relative mx-auto flex aspect-[9/16] max-h-[82dvh] w-full max-w-[380px] snap-start items-end overflow-hidden rounded-2xl border border-white/15 bg-[#121215] shadow-2xl"
              >
                {videoUrl ? (
                  <>
                    <video
                      ref={(el) => {
                        if (el) {
                          videoRefs.current.set(reel.id, el);
                        } else {
                          videoRefs.current.delete(reel.id);
                        }
                      }}
                      src={videoUrl}
                      poster={posterUrl}
                      autoPlay={activeReelId === reel.id}
                      loop
                      muted={muted}
                      playsInline
                      onPlay={() => setActiveReelId(reel.id)}
                      onError={() => handleVideoError(reel)}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                    {isLikelyWebmUnsupportedViewer() &&
                      (reel.mime_type === 'video/webm' ||
                        reel.object_path?.endsWith('.webm')) && (
                        <div className="absolute top-3 right-3 left-3 z-10 rounded-xl border border-amber-500/40 bg-black/75 px-3 py-1.5 text-[11px] text-amber-200 backdrop-blur-sm">
                          WebM clip: Safari/iOS may not support this codec without an MP4 alternative.
                        </div>
                      )}
                  </>
                ) : (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
                    Preparing video...
                  </div>
                )}

                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />

                <div className="relative z-10 flex w-full items-end justify-between p-4">
                  <div className="min-w-0 flex-1 pr-3">
                    <Link
                      to={`/u/${reel.username}`}
                      className="text-sm font-bold text-white hover:underline"
                    >
                      @{reel.username}
                    </Link>
                    {reel.caption && (
                      <p className="mt-1 line-clamp-2 text-xs text-zinc-200">{reel.caption}</p>
                    )}
                    <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-300">
                      <Music className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {reel.audio_track_title
                          ? `${reel.audio_track_title}${reel.audio_track_artist ? ` · ${reel.audio_track_artist}` : ''}`
                          : reel.audio_title || 'Original Audio'}
                      </span>
                    </div>
                  </div>

                  <ReelActionsDrawer
                    reel={reel}
                    currentUserId={currentUserId}
                    onLikeToggle={handleLikeToggle}
                    onSaveToggle={handleSaveToggle}
                    onDeleted={handleDeleted}
                    onNotify={setToast}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
