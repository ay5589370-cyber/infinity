import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../core/auth/useAuth.js';
import {
  clearStoryUrlCache,
  getStorySignedUrls,
  STORY_MAX_BYTES,
  storyService,
  validateStoryFile,
} from '../services/storyService.js';
import { StoriesTray } from '../features/stories/components/StoriesTray.jsx';
import {
  audioService,
  createWebAudioMixer,
} from '../services/audioService.js';
import { AudioPickerModal } from '../features/reels/components/AudioPickerModal.jsx';
import { ExplorePage } from '../features/social/pages/ExplorePage.jsx';
import { handleCleanupExpiredStories } from '../../supabase/functions/cleanup-expired-stories/worker.ts';

const mockSupabase = vi.hoisted(() => ({
  rpc: vi.fn(),
  storage: {
    from: vi.fn(),
  },
  from: vi.fn(),
}));

vi.mock('../config/supabase.js', () => ({
  supabase: mockSupabase,
}));

describe('Phase 7 — Stage 7A Stories Service, UI & Cleanup Worker', () => {
  beforeEach(() => {
    clearStoryUrlCache();
    vi.clearAllMocks();
  });

  it('validates story MIME types and 20 MiB size limit', () => {
    const bad = new File(['x'], 'doc.pdf', { type: 'application/pdf' });
    expect(() => validateStoryFile(bad)).toThrow(/Stories support/i);

    const big = new File(['x'], 'big.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: STORY_MAX_BYTES + 1 });
    expect(() => validateStoryFile(big)).toThrow(/20 MiB/i);

    const ok = new File(['x'], 'pic.webp', { type: 'image/webp' });
    Object.defineProperty(ok, 'size', { value: 1024 });
    expect(() => validateStoryFile(ok)).not.toThrow();
  });

  it('caches story signed URLs and renders StoriesTray + StoryViewerModal', async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({
      data: [{ path: 'u2/s1/media.jpg', signedUrl: 'https://cdn.test/s1' }],
      error: null,
    });
    mockSupabase.storage.from.mockReturnValue({ createSignedUrls });
    mockSupabase.rpc.mockImplementation((fn) => {
      if (fn === 'get_story_tray') {
        return Promise.resolve({
          data: [
            {
              id: 's1',
              user_id: 'u2',
              username: 'bob',
              media_type: 'image',
              object_path: 'u2/s1/media.jpg',
              caption: 'Evening sky',
              views_count: 3,
              viewer_has_seen: false,
            },
          ],
          error: null,
        });
      }
      if (fn === 'record_story_view') {
        return Promise.resolve({ data: { counted: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const first = await getStorySignedUrls(['u2/s1/media.jpg'], 1000);
    expect(first.get('u2/s1/media.jpg')).toBe('https://cdn.test/s1');
    await getStorySignedUrls(['u2/s1/media.jpg'], 2000);
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    render(
      <MemoryRouter>
        <AuthContext.Provider value={{ user: { id: 'u1' } }}>
          <StoriesTray />
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('@bob')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('@bob'));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Story viewer' })).toBeInTheDocument();
      expect(mockSupabase.rpc).toHaveBeenCalledWith('record_story_view', {
        p_story_id: 's1',
      });
    });
  });

  it('cleans expired unarchived stories in cleanup-expired-stories worker', async () => {
    const getRes = await handleCleanupExpiredStories(
      new Request('https://fn.test', { method: 'GET' }),
      { supabaseAdmin: mockSupabase }
    );
    expect(getRes.status).toBe(405);

    const removeMock = vi.fn().mockResolvedValue({ error: null });
    const rpcMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            id: 's-exp',
            storage_bucket: 'stories',
            object_path: 'u1/s-exp/media.jpg',
            thumbnail_path: null,
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null });

    const postRes = await handleCleanupExpiredStories(
      new Request('https://fn.test', {
        method: 'POST',
        body: JSON.stringify({ limit: 10 }),
      }),
      {
        supabaseAdmin: {
          rpc: rpcMock,
          storage: { from: () => ({ remove: removeMock }) },
        },
      }
    );
    expect(postRes.status).toBe(200);
    const payload = await postRes.json();
    expect(payload).toEqual({ claimed: 1, cleaned: 1 });
    expect(removeMock).toHaveBeenCalledWith(['u1/s-exp/media.jpg']);
  });
});

describe('Phase 7 — Stage 7B Audio Catalog & Mixer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('falls back gracefully when Web Audio API is unavailable', async () => {
    const mixer = createWebAudioMixer();
    expect(mixer.supported).toBe(false);
    expect(await mixer.resume()).toBe(false);
  });

  it('searches tracks and selects track in AudioPickerModal', async () => {
    mockSupabase.rpc.mockResolvedValue({
      data: [
        {
          id: 'a1',
          title: 'Midnight Pulse',
          artist: 'Infinity Studio',
          genre: 'electronic',
          duration_seconds: 30,
          storage_bucket: 'audio-assets',
          object_path: 'catalog/midnight-pulse.mp3',
        },
      ],
      error: null,
    });
    mockSupabase.storage.from.mockReturnValue({
      getPublicUrl: () => ({ data: { publicUrl: 'https://cdn.test/a1.mp3' } }),
    });

    const tracks = await audioService.searchTracks('Midnight');
    expect(tracks).toHaveLength(1);

    const onSelectTrack = vi.fn();
    const onClose = vi.fn();
    render(
      <AudioPickerModal
        open
        onSelectTrack={onSelectTrack}
        onVolumeChange={vi.fn()}
        onClose={onClose}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Midnight Pulse')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Use' }));
    expect(onSelectTrack).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a1', title: 'Midnight Pulse' })
    );
  });

  it('enforces verify_jwt = true for cleanup-expired-stories in supabase/config.toml', async () => {
    const fs = await import('node:fs');
    const toml = fs.readFileSync('supabase/config.toml', 'utf8');
    expect(toml).toMatch(
      /\[functions\.cleanup-expired-stories\][\s\S]*verify_jwt\s*=\s*true/
    );
  });
});

describe('Phase 7 — Stage 7C Explore & Hashtag Discovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('switches to Hashtags, filters Posts by selected hashtag, and loads Reels', async () => {
    mockSupabase.storage.from.mockReturnValue({
      getPublicUrl: (p) => ({ data: { publicUrl: `https://pub.test/${p}` } }),
      createSignedUrls: vi.fn().mockResolvedValue({ data: [], error: null }),
    });

    mockSupabase.rpc.mockImplementation((fn) => {
      if (fn === 'search_hashtags') {
        return Promise.resolve({
          data: [{ id: 'h1', tag: 'travel', usage_count: 12 }],
          error: null,
        });
      }
      if (fn === 'get_explore_posts') {
        return Promise.resolve({
          data: [
            {
              id: 'p1',
              author_username: 'alice',
              caption: 'Mountain #travel',
              media: [
                {
                  storage_bucket: 'public-posts',
                  object_path: 'u1/p1/0.jpg',
                  thumbnail_bucket: 'public-thumbnails',
                  thumbnail_path: 'u1/p1_thumb_0.webp',
                },
              ],
            },
          ],
          error: null,
        });
      }
      return Promise.resolve({ data: [], error: null });
    });

    render(
      <MemoryRouter>
        <ExplorePage />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Hashtags' }));
    await waitFor(() => {
      expect(screen.getByText('#travel · 12')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('#travel · 12'));
    await waitFor(() => {
      expect(mockSupabase.rpc).toHaveBeenCalledWith('get_explore_posts', {
        p_tag: 'travel',
        p_limit: 18,
      });
      expect(screen.getByRole('link', { name: 'Mountain #travel' })).toHaveAttribute(
        'href',
        '/post/p1'
      );
    });
  });
});

// Keep storyService imported & exercised in type/runtime check
expect(typeof storyService.createStory).toBe('function');
