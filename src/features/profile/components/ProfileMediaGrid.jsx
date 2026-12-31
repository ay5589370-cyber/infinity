import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Film, Grid3X3 } from 'lucide-react';
import {
  getPostMediaCacheKey,
  getPostMediaUrlsBatch,
  postService,
} from '../../../services/postService.js';
import {
  getSignedUrlCacheKey,
  getSignedUrlsBatch,
  reelService,
} from '../../../services/reelService.js';

export function ProfileMediaGrid({ targetUserId, activeTab, isOwn }) {
  const [items, setItems] = useState([]);
  const [urlMap, setUrlMap] = useState(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!targetUserId) return;
    let active = true;
    setLoading(true);
    setError('');

    async function load() {
      try {
        if (activeTab === 'posts') {
          const rows = await postService.getProfilePosts({
            targetUserId,
            limit: 12,
          });
          const targets = [];
          const normalized = rows.map((p) => {
            const first = p.media?.[0];
            const bucket = first?.thumbnail_bucket || first?.storage_bucket;
            const path = first?.thumbnail_path || first?.object_path;
            if (bucket && path) targets.push({ bucket, path });
            return {
              kind: 'post',
              id: p.id,
              to: `/post/${p.id}`,
              label: p.caption || 'Photo post',
              bucket,
              path,
            };
          });
          const urls =
            targets.length > 0 ? await getPostMediaUrlsBatch(targets) : new Map();
          if (active) {
            setItems(normalized);
            setUrlMap(urls);
          }
          return;
        }

        if (activeTab === 'reels') {
          const rows = await reelService.getReelsFeed({
            mode: 'feed',
            authorId: targetUserId,
            limit: 12,
          });
          const targets = [];
          const normalized = rows.map((r) => {
            if (r.thumbnail_bucket && r.thumbnail_path) {
              targets.push({ bucket: r.thumbnail_bucket, path: r.thumbnail_path });
            }
            return {
              kind: 'reel',
              id: r.id,
              to: `/reels/${r.id}`,
              label: r.caption || 'Reel video',
              bucket: r.thumbnail_bucket,
              path: r.thumbnail_path,
            };
          });
          const urls =
            targets.length > 0 ? await getSignedUrlsBatch(targets) : new Map();
          if (active) {
            setItems(normalized);
            setUrlMap(urls);
          }
          return;
        }

        if (activeTab === 'saved' && isOwn) {
          const [savedPosts, savedReels] = await Promise.all([
            postService.getSavedPosts({ limit: 12 }),
            postService.getSavedReels(targetUserId, 12),
          ]);
          const postTargets = [];
          const reelTargets = [];
          const normalized = [
            ...savedPosts.map((p) => {
              const first = p.media?.[0];
              const bucket = first?.thumbnail_bucket || first?.storage_bucket;
              const path = first?.thumbnail_path || first?.object_path;
              if (bucket && path) postTargets.push({ bucket, path });
              return {
                kind: 'post',
                id: `post-${p.id}`,
                to: `/post/${p.id}`,
                label: p.caption || 'Saved post',
                bucket,
                path,
              };
            }),
            ...savedReels.map((r) => {
              if (r.thumbnail_bucket && r.thumbnail_path) {
                reelTargets.push({
                  bucket: r.thumbnail_bucket,
                  path: r.thumbnail_path,
                });
              }
              return {
                kind: 'reel',
                id: `reel-${r.id}`,
                to: `/reels/${r.id}`,
                label: r.caption || 'Saved reel',
                bucket: r.thumbnail_bucket,
                path: r.thumbnail_path,
              };
            }),
          ];
          const [postUrls, reelUrls] = await Promise.all([
            postTargets.length > 0
              ? getPostMediaUrlsBatch(postTargets)
              : Promise.resolve(new Map()),
            reelTargets.length > 0
              ? getSignedUrlsBatch(reelTargets)
              : Promise.resolve(new Map()),
          ]);
          const combined = new Map([...postUrls, ...reelUrls]);
          if (active) {
            setItems(normalized);
            setUrlMap(combined);
          }
        }
      } catch (err) {
        if (active) setError(err?.message || 'Could not load items.');
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
    };
  }, [targetUserId, activeTab, isOwn]);

  if (loading) {
    return (
      <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
        Loading {activeTab}...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-8 text-center text-xs text-red-400">{error}</div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="p-8 text-center">
        <p className="text-sm font-medium text-[var(--text-primary)]">
          No {activeTab} yet
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 gap-1 p-1">
      {items.map((item) => {
        const key =
          item.kind === 'reel'
            ? getSignedUrlCacheKey(item.bucket, item.path)
            : getPostMediaCacheKey(item.bucket, item.path);
        const src = item.bucket && item.path ? urlMap.get(key) : null;
        return (
          <Link
            key={item.id}
            to={item.to}
            aria-label={item.label}
            className="relative aspect-square overflow-hidden bg-black/40"
          >
            {src ? (
              <img
                src={src}
                alt={item.label}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[var(--text-secondary)]">
                {item.kind === 'reel' ? (
                  <Film className="h-5 w-5" aria-hidden="true" />
                ) : (
                  <Grid3X3 className="h-5 w-5" aria-hidden="true" />
                )}
              </div>
            )}
            {item.kind === 'reel' && (
              <Film
                className="absolute top-1.5 right-1.5 h-4 w-4 text-white drop-shadow"
                aria-hidden="true"
              />
            )}
          </Link>
        );
      })}
    </div>
  );
}
