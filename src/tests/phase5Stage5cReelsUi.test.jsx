import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { CONTENT_LIMITS } from '../config/constants.js';
import { AuthContext } from '../core/auth/useAuth.js';
import { validateReelFileBasics } from '../utils/reelMediaUtils.js';
import {
  clearSignedUrlCache,
  getSignedUrlCacheKey,
  getSignedUrlsBatch,
  invalidateSignedUrl,
  mapReelError,
  reelService,
  SIGNED_URL_CACHE_TTL_MS,
} from '../services/reelService.js';
import { ReelsFeedPage } from '../features/reels/ReelsFeedPage.jsx';
import { ReelActionsDrawer } from '../features/reels/components/ReelActionsDrawer.jsx';

const mockSupabase = vi.hoisted(() => ({
  rpc: vi.fn(),
  auth: {
    getSession: vi.fn(),
  },
  functions: {
    invoke: vi.fn(),
  },
  storage: {
    from: vi.fn(),
  },
  from: vi.fn(),
}));

vi.mock('../config/supabase.js', () => ({
  supabase: mockSupabase,
}));

function makeFile(name, sizeBytes, type) {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: sizeBytes });
  return f;
}

describe('Phase 5 Stage 5C — Reel Media Utils & Error Mapping', () => {
  it('rejects unsupported MIME types and > 35 MiB files', () => {
    expect(() =>
      validateReelFileBasics(makeFile('clip.mov', 1024, 'video/quicktime'))
    ).toThrow(/MP4 and WebM/i);

    expect(() =>
      validateReelFileBasics(
        makeFile('huge.mp4', CONTENT_LIMITS.MAX_REEL_BYTES + 1, 'video/mp4')
      )
    ).toThrow(/35 MiB/i);

    expect(() =>
      validateReelFileBasics(makeFile('ok.webm', 5 * 1024 * 1024, 'video/webm'))
    ).not.toThrow();
  });

  it('maps RPC and Edge Function errors cleanly', () => {
    expect(mapReelError({ code: '42501' })).toMatch(/not active or lacks permission/i);
    expect(mapReelError({ code: '22023', message: 'Bad duration' })).toBe('Bad duration');
    expect(mapReelError({ code: 'P0001', message: 'Daily quota reached' })).toBe(
      'Daily quota reached'
    );
    expect(mapReelError({ status: 409 })).toMatch(/busy or expired/i);
    expect(mapReelError({ status: 422, message: 'Corrupt box' })).toBe('Corrupt box');
    expect(mapReelError({ status: 503 })).toMatch(/retry finalization/i);
  });
});

describe('Phase 5 Stage 5C — Signed URL Cache (58-min TTL)', () => {
  beforeEach(() => {
    clearSignedUrlCache();
    vi.clearAllMocks();
  });

  it('batches createSignedUrls, caches hits for 58 minutes, expires after TTL, and invalidates explicitly', async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({
      data: [{ path: 'u1/r1.mp4', signedUrl: 'https://cdn.test/r1?sig=1' }],
      error: null,
    });
    mockSupabase.storage.from.mockReturnValue({ createSignedUrls });

    const t0 = 1_700_000_000_000;
    const first = await getSignedUrlsBatch(
      [{ bucket: 'private-reels', path: 'u1/r1.mp4' }],
      t0
    );
    expect(first.get(getSignedUrlCacheKey('private-reels', 'u1/r1.mp4'))).toBe(
      'https://cdn.test/r1?sig=1'
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    // Cache hit before 58-min TTL
    const second = await getSignedUrlsBatch(
      [{ bucket: 'private-reels', path: 'u1/r1.mp4' }],
      t0 + SIGNED_URL_CACHE_TTL_MS - 1000
    );
    expect(second.get(getSignedUrlCacheKey('private-reels', 'u1/r1.mp4'))).toBe(
      'https://cdn.test/r1?sig=1'
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    // Cache miss after 58-min TTL
    createSignedUrls.mockResolvedValueOnce({
      data: [{ path: 'u1/r1.mp4', signedUrl: 'https://cdn.test/r1?sig=2' }],
      error: null,
    });
    const third = await getSignedUrlsBatch(
      [{ bucket: 'private-reels', path: 'u1/r1.mp4' }],
      t0 + SIGNED_URL_CACHE_TTL_MS + 1
    );
    expect(third.get(getSignedUrlCacheKey('private-reels', 'u1/r1.mp4'))).toBe(
      'https://cdn.test/r1?sig=2'
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(2);

    // Explicit invalidation forces refetch
    invalidateSignedUrl('private-reels', 'u1/r1.mp4');
    createSignedUrls.mockResolvedValueOnce({
      data: [{ path: 'u1/r1.mp4', signedUrl: 'https://cdn.test/r1?sig=3' }],
      error: null,
    });
    const fourth = await getSignedUrlsBatch(
      [{ bucket: 'private-reels', path: 'u1/r1.mp4' }],
      t0 + SIGNED_URL_CACHE_TTL_MS + 2
    );
    expect(fourth.get(getSignedUrlCacheKey('private-reels', 'u1/r1.mp4'))).toBe(
      'https://cdn.test/r1?sig=3'
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(3);
  });
});

describe('Phase 5 Stage 5C — Upload Branching & 422 Cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sessionRow = {
    id: 'sess-1',
    storage_bucket: 'private-reels',
    object_path: 'u1/sess-1.mp4',
    thumbnail_bucket: 'private-thumbnails',
    thumbnail_path: 'u1/sess-1_reel_thumb_abc.webp',
  };

  it('uses direct Storage upload for <= 6 MiB files', async () => {
    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    mockSupabase.storage.from.mockReturnValue({ upload: uploadMock });
    mockSupabase.rpc.mockResolvedValue({ data: sessionRow, error: null });
    mockSupabase.functions.invoke.mockResolvedValue({
      data: { id: 'sess-1', status: 'active' },
      error: null,
    });

    const tusUploader = vi.fn();
    const file = makeFile('small.mp4', CONTENT_LIMITS.TUS_THRESHOLD_BYTES, 'video/mp4');
    const thumb = new Blob(['webp'], { type: 'image/webp' });

    const res = await reelService.uploadAndPublishReel({
      file,
      thumbnailBlob: thumb,
      durationSeconds: 12,
      caption: 'Hello',
      tusUploader,
    });

    expect(res.published.status).toBe('active');
    expect(uploadMock).toHaveBeenCalledTimes(2);
    expect(tusUploader).not.toHaveBeenCalled();
    expect(mockSupabase.functions.invoke).toHaveBeenCalledWith(
      'verify-and-finalize-reel',
      expect.any(Object)
    );
  });

  it('uses init-reel-tus-upload + tusUploader for > 6 MiB files and auto-releases on 422', async () => {
    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    mockSupabase.storage.from.mockReturnValue({ upload: uploadMock });
    mockSupabase.rpc.mockResolvedValue({ data: sessionRow, error: null });
    mockSupabase.auth.getSession.mockResolvedValue({
      data: { session: { access_token: 'jwt-123' } },
    });

    mockSupabase.functions.invoke
      .mockResolvedValueOnce({
        data: { uploadUrl: 'https://tus.test/upload/1' },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: {
          message: 'Validation failed',
          context: {
            status: 422,
            json: async () => ({ error: 'Invalid container' }),
          },
        },
      })
      .mockResolvedValueOnce({ data: { ok: true }, error: null });

    const tusUploader = vi.fn().mockResolvedValue(undefined);
    const file = makeFile('big.mp4', CONTENT_LIMITS.TUS_THRESHOLD_BYTES + 1, 'video/mp4');
    const thumb = new Blob(['webp'], { type: 'image/webp' });

    await expect(
      reelService.uploadAndPublishReel({
        file,
        thumbnailBlob: thumb,
        durationSeconds: 20,
        tusUploader,
      })
    ).rejects.toThrow('Invalid container');

    expect(tusUploader).toHaveBeenCalledWith(
      expect.objectContaining({
        uploadUrl: 'https://tus.test/upload/1',
        accessToken: 'jwt-123',
      })
    );
    expect(mockSupabase.rpc).toHaveBeenCalledWith('release_reel_upload', {
      p_session_id: 'sess-1',
    });
    expect(mockSupabase.functions.invoke).toHaveBeenCalledWith('cleanup-reel-upload', {
      body: { sessionId: 'sess-1' },
    });
  });
});

describe('Phase 5 Stage 5C — ReelsFeedPage & ReelActionsDrawer UI', () => {
  beforeEach(() => {
    clearSignedUrlCache();
    vi.clearAllMocks();
  });

  it('toggles between For You (feed) and Trending modes and records view', async () => {
    const sampleReel = {
      id: 'reel-1',
      user_id: 'u1',
      username: 'alice',
      caption: 'Sunset',
      audio_title: 'Original Audio',
      storage_bucket: 'private-reels',
      object_path: 'u1/reel-1.mp4',
      thumbnail_bucket: 'private-thumbnails',
      thumbnail_path: 'u1/reel-1_reel_thumb_1.webp',
      likes_count: 2,
      comments_count: 0,
      saves_count: 1,
      views_count: 5,
      viewer_has_liked: false,
      viewer_has_saved: false,
      comments_disabled: false,
    };

    mockSupabase.rpc.mockImplementation((fnName) => {
      if (fnName === 'get_reels_feed') {
        return Promise.resolve({ data: [sampleReel], error: null });
      }
      if (fnName === 'record_reel_view') {
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mockSupabase.storage.from.mockReturnValue({
      createSignedUrls: vi.fn().mockResolvedValue({
        data: [
          { path: 'u1/reel-1.mp4', signedUrl: 'https://cdn.test/v1' },
          { path: 'u1/reel-1_reel_thumb_1.webp', signedUrl: 'https://cdn.test/t1' },
        ],
        error: null,
      }),
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={{ user: { id: 'u1' } }}>
          <ReelsFeedPage />
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('@alice')).toBeInTheDocument();
    });

    expect(mockSupabase.rpc).toHaveBeenCalledWith(
      'get_reels_feed',
      expect.objectContaining({ p_mode: 'feed' })
    );
    await waitFor(() => {
      expect(mockSupabase.rpc).toHaveBeenCalledWith('record_reel_view', {
        p_reel_id: 'reel-1',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trending' }));
    await waitFor(() => {
      expect(mockSupabase.rpc).toHaveBeenCalledWith(
        'get_reels_feed',
        expect.objectContaining({ p_mode: 'trending' })
      );
    });
  });

  it('handles like, save, comments_disabled, client-side share, and owner soft-delete', async () => {
    const onLikeToggle = vi.fn();
    const onSaveToggle = vi.fn();
    const onDeleted = vi.fn();
    const onNotify = vi.fn();

    mockSupabase.rpc.mockResolvedValue({ data: null, error: null });

    Object.assign(navigator, {
      share: undefined,
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

    const reel = {
      id: 'reel-9',
      user_id: 'u1',
      username: 'alice',
      caption: 'Test reel',
      storage_bucket: 'private-reels',
      object_path: 'u1/reel-9.mp4',
      thumbnail_bucket: 'private-thumbnails',
      thumbnail_path: 'u1/reel-9_reel_thumb_9.webp',
      likes_count: 1,
      comments_count: 0,
      saves_count: 0,
      viewer_has_liked: false,
      viewer_has_saved: false,
      comments_disabled: true,
    };

    render(
      <ReelActionsDrawer
        reel={reel}
        currentUserId="u1"
        onLikeToggle={onLikeToggle}
        onSaveToggle={onSaveToggle}
        onDeleted={onDeleted}
        onNotify={onNotify}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Like Reel' }));
    expect(onLikeToggle).toHaveBeenCalledWith(reel);

    fireEvent.click(screen.getByRole('button', { name: 'Save Reel' }));
    expect(onSaveToggle).toHaveBeenCalledWith(reel);

    fireEvent.click(screen.getByRole('button', { name: 'Share Reel' }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        expect.stringContaining('/reels/reel-9')
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open comments' }));
    expect(screen.getByText(/Comments are turned off/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close comments' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete Reel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(mockSupabase.rpc).toHaveBeenCalledWith('soft_delete_reel', {
        p_reel_id: 'reel-9',
      });
      expect(onDeleted).toHaveBeenCalledWith('reel-9');
    });
  });
});
