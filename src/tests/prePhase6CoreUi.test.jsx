import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthContext } from '../core/auth/useAuth.js';
import {
  clearPostMediaCache,
  getPostMediaCacheKey,
  getPostMediaUrlsBatch,
  invalidatePostMediaUrl,
  POST_SIGNED_URL_CACHE_TTL_MS,
  postService,
} from '../services/postService.js';
import { HomeFeedPage } from '../features/posts/HomeFeedPage.jsx';
import { PostDetailPage } from '../features/posts/PostDetailPage.jsx';
import { ProfileMediaGrid } from '../features/profile/components/ProfileMediaGrid.jsx';

const mockSupabase = vi.hoisted(() => ({
  rpc: vi.fn(),
  storage: {
    from: vi.fn(),
  },
  from: vi.fn(),
}));

const mockPostMediaUtils = vi.hoisted(() => ({
  validatePostImages: vi.fn((files) => Array.from(files || [])),
  getMimeExtension: vi.fn(() => 'jpg'),
  readImageDimensions: vi.fn(async () => ({ width: 1080, height: 1080 })),
  createPostThumbnailWebp: vi.fn(
    async () => new Blob(['webp'], { type: 'image/webp' })
  ),
}));

vi.mock('../config/supabase.js', () => ({
  supabase: mockSupabase,
}));

vi.mock('../utils/postMediaUtils.js', () => mockPostMediaUtils);

function makeImageFile(name = 'photo.jpg', size = 2048, type = 'image/jpeg') {
  const f = new File(['img'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
}

describe('Pre-Phase 6 — postService & Signed URL Cache', () => {
  beforeEach(() => {
    clearPostMediaCache();
    vi.clearAllMocks();
  });

  it('uses _thumb_ namespace and private/public buckets in createPhotoPost', async () => {
    const uploadMock = vi.fn().mockResolvedValue({ error: null });
    mockSupabase.storage.from.mockReturnValue({ upload: uploadMock });
    mockSupabase.rpc.mockResolvedValue({
      data: { id: 'post-1', status: 'active' },
      error: null,
    });

    const file = makeImageFile();
    const created = await postService.createPhotoPost({
      userId: 'u1',
      isPrivate: true,
      files: [file],
      caption: 'Sunset',
    });

    expect(created.id).toBe('post-1');
    expect(mockSupabase.storage.from).toHaveBeenCalledWith('private-posts');
    expect(mockSupabase.storage.from).toHaveBeenCalledWith('private-thumbnails');

    const thumbCall = uploadMock.mock.calls.find((c) =>
      String(c[0]).includes('_thumb_')
    );
    expect(thumbCall).toBeTruthy();
    expect(String(thumbCall[0])).toMatch(/^u1\/[0-9a-f-]+_thumb_0_[0-9a-f]+\.webp$/);

    expect(mockSupabase.rpc).toHaveBeenCalledWith(
      'create_photo_post',
      expect.objectContaining({
        p_caption: 'Sunset',
        p_media: expect.arrayContaining([
          expect.objectContaining({
            storage_bucket: 'private-posts',
            thumbnail_bucket: 'private-thumbnails',
          }),
        ]),
      })
    );
  });

  it('caches private createSignedUrls for 58 minutes and invalidates explicitly', async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({
      data: [{ path: 'u1/p1/0.jpg', signedUrl: 'https://cdn.test/p1?s=1' }],
      error: null,
    });
    mockSupabase.storage.from.mockReturnValue({ createSignedUrls });

    const t0 = 1_700_000_000_000;
    const first = await getPostMediaUrlsBatch(
      [{ bucket: 'private-posts', path: 'u1/p1/0.jpg' }],
      t0
    );
    expect(first.get(getPostMediaCacheKey('private-posts', 'u1/p1/0.jpg'))).toBe(
      'https://cdn.test/p1?s=1'
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    await getPostMediaUrlsBatch(
      [{ bucket: 'private-posts', path: 'u1/p1/0.jpg' }],
      t0 + POST_SIGNED_URL_CACHE_TTL_MS - 1000
    );
    expect(createSignedUrls).toHaveBeenCalledTimes(1);

    invalidatePostMediaUrl('private-posts', 'u1/p1/0.jpg');
    createSignedUrls.mockResolvedValueOnce({
      data: [{ path: 'u1/p1/0.jpg', signedUrl: 'https://cdn.test/p1?s=2' }],
      error: null,
    });
    const refreshed = await getPostMediaUrlsBatch(
      [{ bucket: 'private-posts', path: 'u1/p1/0.jpg' }],
      t0 + 1000
    );
    expect(
      refreshed.get(getPostMediaCacheKey('private-posts', 'u1/p1/0.jpg'))
    ).toBe('https://cdn.test/p1?s=2');
  });

  it('omits user_id on addPostComment and calls soft_delete_content on softDeletePost', async () => {
    const singleMock = vi.fn().mockResolvedValue({
      data: { id: 'c1', post_id: 'p1', body: 'Nice!' },
      error: null,
    });
    const selectMock = vi.fn(() => ({ single: singleMock }));
    const insertMock = vi.fn(() => ({ select: selectMock }));
    mockSupabase.from.mockReturnValue({ insert: insertMock });

    await postService.addPostComment('p1', '  Nice!  ');
    expect(insertMock).toHaveBeenCalledWith({
      post_id: 'p1',
      parent_id: null,
      target_type: 'post',
      body: 'Nice!',
    });

    mockSupabase.rpc.mockResolvedValue({ data: { deleted: true }, error: null });
    await postService.softDeletePost({
      id: 'p1',
      media: [
        {
          storage_bucket: 'private-posts',
          object_path: 'u1/p1/0.jpg',
          thumbnail_bucket: 'private-thumbnails',
          thumbnail_path: 'u1/p1_thumb_0.webp',
        },
      ],
    });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('soft_delete_content', {
      p_target_type: 'post',
      p_target_id: 'p1',
    });
  });
});

describe('Pre-Phase 6 — HomeFeedPage, PostDetailPage & ProfileMediaGrid UI', () => {
  beforeEach(() => {
    clearPostMediaCache();
    vi.clearAllMocks();
  });

  const samplePost = {
    id: 'post-1',
    user_id: 'u1',
    author_username: 'alice',
    caption: 'Morning coffee',
    location: 'Cafe',
    likes_count: 3,
    comments_count: 1,
    shares_count: 0,
    comments_disabled: false,
    created_at: '2026-12-24T10:00:00Z',
    viewer_has_liked: false,
    viewer_has_saved: false,
    media: [
      {
        id: 'm1',
        storage_bucket: 'public-posts',
        object_path: 'u1/post-1/0_abc.jpg',
        thumbnail_bucket: 'public-thumbnails',
        thumbnail_path: 'u1/post-1_thumb_0_abc.webp',
      },
    ],
  };

  it('renders HomeFeedPage with posts and suggested accounts', async () => {
    mockSupabase.storage.from.mockReturnValue({
      getPublicUrl: vi.fn((path) => ({
        data: { publicUrl: `https://public.test/${path}` },
      })),
    });
    mockSupabase.rpc.mockImplementation((fnName) => {
      if (fnName === 'get_home_feed') {
        return Promise.resolve({ data: [samplePost], error: null });
      }
      if (fnName === 'get_suggested_accounts') {
        return Promise.resolve({
          data: [{ id: 'u2', username: 'bob', followers_count: 42 }],
          error: null,
        });
      }
      return Promise.resolve({ data: [], error: null });
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={{ user: { id: 'u1' } }}>
          <HomeFeedPage />
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Morning coffee')).toBeInTheDocument();
      expect(screen.getByText('@bob')).toBeInTheDocument();
    });
  });

  it('supports comments, share, and owner delete on PostDetailPage', async () => {
    mockSupabase.storage.from.mockReturnValue({
      getPublicUrl: vi.fn((path) => ({
        data: { publicUrl: `https://public.test/${path}` },
      })),
    });
    mockSupabase.rpc.mockImplementation((fnName) => {
      if (fnName === 'get_post_detail') {
        return Promise.resolve({ data: [samplePost], error: null });
      }
      if (fnName === 'get_post_comments') {
        return Promise.resolve({
          data: [{ id: 'c1', author_username: 'bob', body: 'Great shot' }],
          error: null,
        });
      }
      if (fnName === 'record_content_share') {
        return Promise.resolve({ data: 1, error: null });
      }
      if (fnName === 'soft_delete_content') {
        return Promise.resolve({ data: { deleted: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    Object.assign(navigator, {
      share: undefined,
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });

    render(
      <MemoryRouter initialEntries={['/post/post-1']}>
        <AuthContext.Provider value={{ user: { id: 'u1' } }}>
          <Routes>
            <Route path="/post/:id" element={<PostDetailPage />} />
            <Route path="/" element={<div>Home Redirected</div>} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Morning coffee')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Share post' }));
    await waitFor(() => {
      expect(mockSupabase.rpc).toHaveBeenCalledWith('record_content_share', {
        p_target_type: 'post',
        p_target_id: 'post-1',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Open post comments' }));
    await waitFor(() => {
      expect(screen.getByText('Great shot')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close post comments' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete post' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(screen.getByText('Home Redirected')).toBeInTheDocument();
    });
  });

  it('renders Posts, Reels, and Saved grids in ProfileMediaGrid', async () => {
    mockSupabase.storage.from.mockReturnValue({
      getPublicUrl: vi.fn((path) => ({
        data: { publicUrl: `https://public.test/${path}` },
      })),
      createSignedUrls: vi.fn().mockResolvedValue({
        data: [{ path: 'u1/r1_reel_thumb_1.webp', signedUrl: 'https://cdn.test/r1' }],
        error: null,
      }),
    });

    mockSupabase.rpc.mockImplementation((fnName) => {
      if (fnName === 'get_profile_posts') {
        return Promise.resolve({ data: [samplePost], error: null });
      }
      if (fnName === 'get_reels_feed') {
        return Promise.resolve({
          data: [
            {
              id: 'r1',
              caption: 'My Reel',
              thumbnail_bucket: 'private-thumbnails',
              thumbnail_path: 'u1/r1_reel_thumb_1.webp',
            },
          ],
          error: null,
        });
      }
      if (fnName === 'get_saved_posts') {
        return Promise.resolve({ data: [samplePost], error: null });
      }
      return Promise.resolve({ data: [], error: null });
    });

    mockSupabase.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({
        data: [
          {
            id: 'sr1',
            reels: {
              id: 'r1',
              caption: 'Saved Reel',
              thumbnail_bucket: 'private-thumbnails',
              thumbnail_path: 'u1/r1_reel_thumb_1.webp',
              status: 'active',
            },
          },
        ],
        error: null,
      }),
    });

    const { rerender } = render(
      <MemoryRouter>
        <ProfileMediaGrid targetUserId="u1" activeTab="posts" isOwn />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Morning coffee' })).toHaveAttribute(
        'href',
        '/post/post-1'
      );
    });

    rerender(
      <MemoryRouter>
        <ProfileMediaGrid targetUserId="u1" activeTab="reels" isOwn />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'My Reel' })).toHaveAttribute(
        'href',
        '/reels/r1'
      );
    });

    rerender(
      <MemoryRouter>
        <ProfileMediaGrid targetUserId="u1" activeTab="saved" isOwn />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Saved Reel' })).toHaveAttribute(
        'href',
        '/reels/r1'
      );
    });
  });
});
