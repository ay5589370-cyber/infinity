import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockSupabase } = vi.hoisted(() => ({
  mockSupabase: {
    rpc: vi.fn(),
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: 'tok-123' } },
      }),
    },
    storage: {
      from: vi.fn(),
    },
    functions: {
      invoke: vi.fn(),
    },
  },
}));

vi.mock('../config/supabase.js', () => ({
  supabase: mockSupabase,
}));

vi.mock('../utils/reelMediaUtils.js', () => ({
  probeVideoMetadata: vi.fn(async () => ({ durationSeconds: 8, width: 720, height: 1280 })),
  captureAndCompressThumbnail: vi.fn(async () => new Blob([new Uint8Array(16)], { type: 'image/webp' })),
}));

vi.mock('../platform/videoEditorAdapter.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    exportEditedReel: vi.fn(async ({ sourceFile, sourceDurationSeconds }) => ({
      file: sourceFile,
      durationSeconds: Number(sourceDurationSeconds || 8),
      strategy: 'passthrough',
      mimeType: sourceFile.type,
      fallbackReason: null,
    })),
  };
});

import {
  attachVideoAudioSync,
  createWebAudioMixer,
} from '../services/audioService.js';
import { reelService } from '../services/reelService.js';
import { AudioPickerModal } from '../features/reels/components/AudioPickerModal.jsx';
import { CreateReelPage } from '../features/reels/CreateReelPage.jsx';
import { ReelsFeedPage } from '../features/reels/ReelsFeedPage.jsx';
import { AuthContext } from '../core/auth/useAuth.js';
import { handleVerifyAndFinalizeReel } from '../../supabase/functions/verify-and-finalize-reel/worker.ts';

function createFakeAudioFactory({ rejectPlay = false } = {}) {
  const instances = [];
  class FakeAudio {
    constructor() {
      this.src = '';
      this.crossOrigin = null;
      this.preload = '';
      this.volume = 1;
      this.muted = false;
      this.loop = false;
      this.currentTime = 0;
      this.duration = 115;
      this.paused = true;
      this.onended = null;
      this.onerror = null;
      this.ontimeupdate = null;
      this.play = vi.fn(async () => {
        if (rejectPlay) throw new Error('NotAllowedError');
        this.paused = false;
      });
      this.pause = vi.fn(() => {
        this.paused = true;
      });
      this.removeAttribute = vi.fn(() => {
        this.src = '';
      });
      this.load = vi.fn();
      instances.push(this);
    }
  }
  return { FakeAudio, instances };
}

function installFakeWebAudio() {
  const gains = [];
  const sources = [];
  const closeSpy = vi.fn(async () => {});
  const resumeSpy = vi.fn(async () => {});

  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.destination = {};
      this.createGain = () => {
        const g = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
        gains.push(g);
        return g;
      };
      this.createMediaElementSource = vi.fn((el) => {
        const node = { el, connect: vi.fn(), disconnect: vi.fn() };
        sources.push(node);
        return node;
      });
      this.resume = vi.fn(async () => {
        this.state = 'running';
        await resumeSpy();
      });
      this.close = vi.fn(async () => {
        this.state = 'closed';
        await closeSpy();
      });
    }
  }

  window.AudioContext = FakeAudioContext;
  return { gains, sources, closeSpy, resumeSpy };
}

const SAMPLE_TRACKS = [
  {
    id: 'a1000000-0000-4000-8000-000000000001',
    title: 'Interstellar Space',
    artist: 'John Bartmann',
    genre: 'soundtrack',
    duration_seconds: 115,
    storage_bucket: 'audio-assets',
    object_path: 'catalog/interstellar-space.mp3',
  },
  {
    id: 'a1000000-0000-4000-8000-000000000002',
    title: 'Happy Clappy',
    artist: 'John Bartmann',
    genre: 'soundtrack',
    duration_seconds: 53,
    storage_bucket: 'audio-assets',
    object_path: 'catalog/happy-clappy.mp3',
  },
];

describe('Phase 7 — Complete Audio Integration', () => {
  const origAudio = globalThis.Audio;
  const origAudioCtx = window.AudioContext;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSupabase.rpc.mockResolvedValue({ data: SAMPLE_TRACKS, error: null });
    mockSupabase.storage.from.mockImplementation((bucket) => ({
      getPublicUrl: (p) => ({ data: { publicUrl: `https://cdn.test/${bucket}/${p}` } }),
      createSignedUrls: vi.fn().mockImplementation((paths) =>
        Promise.resolve({
          data: paths.map((p) => ({
            path: p,
            signedUrl: `https://signed.test/${bucket}/${p}`,
            error: null,
          })),
          error: null,
        })
      ),
    }));
  });

  afterEach(() => {
    globalThis.Audio = origAudio;
    window.AudioContext = origAudioCtx;
    vi.useRealTimers();
  });

  it('1-3. starts/stops preview, pauses on modal close, and stops previous track on replacement', async () => {
    const { FakeAudio, instances } = createFakeAudioFactory();
    globalThis.Audio = FakeAudio;
    installFakeWebAudio();

    const { rerender } = render(
      <AudioPickerModal open onSelectTrack={vi.fn()} onVolumeChange={vi.fn()} onClose={vi.fn()} />
    );

    await waitFor(() => expect(screen.getByText('Interstellar Space')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Preview Interstellar Space' }));
    await waitFor(() => expect(instances).toHaveLength(1));
    expect(instances[0].crossOrigin).toBe('anonymous');
    expect(instances[0].play).toHaveBeenCalledTimes(1);

    // Replace with second track -> first track paused and handlers cleared
    fireEvent.click(screen.getByRole('button', { name: 'Preview Happy Clappy' }));
    await waitFor(() => expect(instances).toHaveLength(2));
    expect(instances[0].pause).toHaveBeenCalled();
    expect(instances[0].onended).toBeNull();
    expect(instances[0].onerror).toBeNull();
    expect(instances[1].play).toHaveBeenCalledTimes(1);

    // Modal close stops active playback
    rerender(
      <AudioPickerModal open={false} onSelectTrack={vi.fn()} onVolumeChange={vi.fn()} onClose={vi.fn()} />
    );
    expect(instances[1].pause).toHaveBeenCalled();
  });

  it('4. Original Audio button clears selected track', async () => {
    const onSelectTrack = vi.fn();
    const onClose = vi.fn();
    render(
      <AudioPickerModal
        open
        selectedTrack={SAMPLE_TRACKS[0]}
        onSelectTrack={onSelectTrack}
        onVolumeChange={vi.fn()}
        onClose={onClose}
      />
    );
    await waitFor(() => expect(screen.getByText('Original Audio')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Original Audio' }));
    expect(onSelectTrack).toHaveBeenCalledWith(null);
    expect(onClose).toHaveBeenCalled();
  });

  it('5-6. Web Audio GainNode routing works independently, avoids duplicate source nodes, and falls back safely', async () => {
    const { gains, sources, closeSpy } = installFakeWebAudio();
    const mixer = createWebAudioMixer();
    expect(mixer.supported).toBe(true);

    const el = document.createElement('audio');
    expect(mixer.connectMusicElement(el)).toBe(true);
    expect(mixer.connectMusicElement(el)).toBe(false); // prevents duplicate MediaElementSourceNode
    expect(sources).toHaveLength(1);

    mixer.setVideoGain(0.25);
    mixer.setMusicGain(0.8);
    expect(gains[0].gain.value).toBe(0.25);
    expect(gains[1].gain.value).toBe(0.8);

    await mixer.resume();
    expect(mixer.context.state).toBe('running');
    await mixer.close();
    expect(closeSpy).toHaveBeenCalled();

    delete window.AudioContext;
    const fallback = createWebAudioMixer();
    expect(fallback.supported).toBe(false);
    expect(fallback.connectMusicElement(el)).toBe(false);
    expect(await fallback.resume()).toBe(false);
  });

  it('7. handles autoplay rejection and catalog network failure, clearing stale errors', async () => {
    const { FakeAudio } = createFakeAudioFactory({ rejectPlay: true });
    globalThis.Audio = FakeAudio;
    mockSupabase.rpc.mockRejectedValueOnce(new Error('Network down'));

    render(
      <AudioPickerModal open onSelectTrack={vi.fn()} onVolumeChange={vi.fn()} onClose={vi.fn()} />
    );

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Network down'));

    // Typing triggers debounced retry that clears error
    mockSupabase.rpc.mockResolvedValueOnce({ data: SAMPLE_TRACKS, error: null });
    fireEvent.change(screen.getByLabelText('Search audio tracks'), { target: { value: 'Happy' } });
    await waitFor(() => expect(screen.getByText('Interstellar Space')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Preview Interstellar Space' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Audio preview blocked by browser autoplay policy or unavailable.'
      )
    );
  });

  it('8. synchronizes audio with video play, pause, seek, loop restart, and Reel duration cap', () => {
    const videoEl = document.createElement('video');
    let vidTime = 0;
    let vidPaused = true;
    Object.defineProperty(videoEl, 'currentTime', {
      get: () => vidTime,
      set: (v) => {
        vidTime = v;
      },
    });
    Object.defineProperty(videoEl, 'paused', {
      get: () => vidPaused,
    });

    const audioEl = {
      currentTime: 0,
      duration: 50,
      loop: true,
      play: vi.fn(async () => {}),
      pause: vi.fn(),
    };

    const detach = attachVideoAudioSync(videoEl, audioEl, { maxDurationSeconds: 30 });
    expect(audioEl.loop).toBe(false);

    vidPaused = false;
    vidTime = 2;
    videoEl.dispatchEvent(new Event('play'));
    expect(audioEl.currentTime).toBe(2);
    expect(audioEl.play).toHaveBeenCalledTimes(1);

    // Seek past Reel duration cap -> pauses music
    vidTime = 31;
    videoEl.dispatchEvent(new Event('seeked'));
    expect(audioEl.pause).toHaveBeenCalled();

    // Loop back to 0 -> restarts music
    vidTime = 0.1;
    videoEl.dispatchEvent(new Event('timeupdate'));
    expect(audioEl.currentTime).toBe(0.1);
    expect(audioEl.play).toHaveBeenCalledTimes(2);

    videoEl.dispatchEvent(new Event('ended'));
    expect(audioEl.currentTime).toBe(0);
    detach();
  });

  it('9-10. persists selected audio_track_id or null through reelService and validates server-side', async () => {
    mockSupabase.rpc.mockResolvedValue({
      data: {
        id: 'sess-1',
        storage_bucket: 'private-reels',
        object_path: 'u1/sess-1/vid.mp4',
        thumbnail_bucket: 'private-thumbnails',
        thumbnail_path: 'u1/sess-1/thumb.webp',
      },
      error: null,
    });
    mockSupabase.storage.from.mockReturnValue({
      upload: vi.fn().mockResolvedValue({ error: null }),
    });
    mockSupabase.functions.invoke.mockResolvedValue({ ok: true, reelId: 'sess-1' });

    const file = new File([new Uint8Array(100)], 'clip.mp4', { type: 'video/mp4' });
    const thumb = new Blob([new Uint8Array(16)], { type: 'image/webp' });

    await reelService.uploadAndPublishReel({
      file,
      thumbnailBlob: thumb,
      durationSeconds: 12,
      audioTrackId: 'a1000000-0000-4000-8000-000000000001',
    });
    expect(mockSupabase.functions.invoke).toHaveBeenCalledWith('verify-and-finalize-reel', {
      body: expect.objectContaining({
        audioTrackId: 'a1000000-0000-4000-8000-000000000001',
      }),
    });

    await reelService.uploadAndPublishReel({
      file,
      thumbnailBlob: thumb,
      durationSeconds: 12,
      audioTrackId: null,
    });
    expect(mockSupabase.functions.invoke).toHaveBeenLastCalledWith('verify-and-finalize-reel', {
      body: expect.objectContaining({ audioTrackId: null }),
    });

    // Edge Function worker validation
    const baseDeps = {
      getSession: vi.fn(async () => ({
        id: 'sess-1',
        user_id: 'u1',
        status: 'verified',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        expected_mime_type: 'video/mp4',
      })),
      createSignedUrl: vi.fn(),
      headObjectSize: vi.fn(),
      fetchRange: vi.fn(),
      markVerified: vi.fn(),
      commitPublication: vi.fn(async () => ({ ok: true, reel_id: 'sess-1' })),
      markCleanupPending: vi.fn(),
    };

    const badUuidRes = await handleVerifyAndFinalizeReel(
      { userId: 'u1', sessionId: 'sess-1', audioTrackId: 'not-a-uuid' },
      baseDeps
    );
    expect(badUuidRes.status).toBe(400);

    const inactiveRes = await handleVerifyAndFinalizeReel(
      {
        userId: 'u1',
        sessionId: 'sess-1',
        audioTrackId: 'a1000000-0000-4000-8000-000000000001',
      },
      { ...baseDeps, validateAudioTrack: vi.fn(async () => false) }
    );
    expect(inactiveRes.status).toBe(422);
    expect(baseDeps.commitPublication).not.toHaveBeenCalled();

    const validRes = await handleVerifyAndFinalizeReel(
      {
        userId: 'u1',
        sessionId: 'sess-1',
        audioTrackId: 'a1000000-0000-4000-8000-000000000001',
      },
      { ...baseDeps, validateAudioTrack: vi.fn(async () => true) }
    );
    expect(validRes.status).toBe(200);
    expect(baseDeps.commitPublication).toHaveBeenCalledWith(
      expect.objectContaining({ audioTrackId: 'a1000000-0000-4000-8000-000000000001' })
    );
  });

  it('11-13. ReelsFeedPage plays/stops catalog audio, cleans up on unmount, and falls back for missing tracks', async () => {
    const { FakeAudio, instances } = createFakeAudioFactory();
    globalThis.Audio = FakeAudio;
    installFakeWebAudio();

    mockSupabase.rpc.mockImplementation((fn) => {
      if (fn === 'get_reels_feed') {
        return Promise.resolve({
          data: [
            {
              id: 'r1',
              user_id: 'u2',
              username: 'creator1',
              storage_bucket: 'private-reels',
              object_path: 'u2/r1/vid.mp4',
              thumbnail_bucket: 'private-thumbnails',
              thumbnail_path: 'u2/r1/thumb.webp',
              duration_seconds: 15,
              audio_title: 'Interstellar Space · John Bartmann',
              audio_track_id: 'a1000000-0000-4000-8000-000000000001',
              audio_storage_bucket: 'audio-assets',
              audio_object_path: 'catalog/interstellar-space.mp3',
              audio_track_title: 'Interstellar Space',
              audio_track_artist: 'John Bartmann',
            },
            {
              id: 'r2',
              user_id: 'u3',
              username: 'creator2',
              storage_bucket: 'private-reels',
              object_path: 'u3/r2/vid.mp4',
              thumbnail_bucket: 'private-thumbnails',
              thumbnail_path: 'u3/r2/thumb.webp',
              duration_seconds: 10,
              audio_title: 'Original Audio',
              audio_track_id: null,
              audio_object_path: null,
            },
          ],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const { unmount } = render(
      <AuthContext.Provider value={{ user: { id: 'u1' } }}>
        <MemoryRouter>
          <ReelsFeedPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );

    await waitFor(() =>
      expect(screen.getByText('Interstellar Space · John Bartmann')).toBeInTheDocument()
    );
    expect(screen.getByText('Original Audio')).toBeInTheDocument();
    await waitFor(() => expect(instances).toHaveLength(1));

    // Unmute -> triggers audio sync setup cleanly
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unmute Reels' }));
    });
    expect(instances[instances.length - 1].muted).toBe(false);

    // Unmount stops catalog audio cleanly
    const lastAudio = instances[instances.length - 1];
    unmount();
    expect(lastAudio.pause).toHaveBeenCalled();
  });

  it('14. handles idempotent retry on already-existing Storage objects and direct finalizeUploadedSession', async () => {
    const file = new File([new Uint8Array(100)], 'clip.mp4', { type: 'video/mp4' });
    const thumb = new Blob([new Uint8Array(16)], { type: 'image/webp' });

    mockSupabase.rpc.mockResolvedValue({
      data: {
        id: 'sess-retry',
        storage_bucket: 'private-reels',
        object_path: 'u1/sess-retry/vid.mp4',
        thumbnail_bucket: 'private-thumbnails',
        thumbnail_path: 'u1/sess-retry_thumb.webp',
      },
      error: null,
    });
    mockSupabase.storage.from.mockImplementation((bucket) => ({
      upload: vi.fn().mockResolvedValue({
        error: { statusCode: '409', message: 'The resource already exists' },
      }),
      list: vi.fn().mockResolvedValue({
        data: [
          {
            name: bucket === 'private-thumbnails' ? 'sess-retry_thumb.webp' : 'vid.mp4',
            metadata: {
              size: bucket === 'private-thumbnails' ? 16 : 100,
              mimetype: bucket === 'private-thumbnails' ? 'image/webp' : 'video/mp4',
            },
          },
        ],
        error: null,
      }),
    }));
    mockSupabase.functions.invoke.mockResolvedValue({
      data: { ok: true, reelId: 'sess-retry' },
      error: null,
    });

    const res = await reelService.uploadAndPublishReel({
      file,
      thumbnailBlob: thumb,
      durationSeconds: 10,
      idempotencyKey: 'idem-retry',
    });
    expect(res.published).toEqual({ ok: true, reelId: 'sess-retry' });

    mockSupabase.functions.invoke.mockClear();
    const direct = await reelService.finalizeUploadedSession({
      sessionId: 'sess-retry',
      audioTrackId: 'a1000000-0000-4000-8000-000000000001',
    });
    expect(direct).toEqual({ ok: true, reelId: 'sess-retry' });
    expect(mockSupabase.functions.invoke).toHaveBeenCalledTimes(1);
  });

  it('15. ReelsFeedPage shows explicit loadError with functional Retry button', async () => {
    mockSupabase.rpc.mockRejectedValueOnce(new Error('Network timeout'));

    render(
      <AuthContext.Provider value={{ user: { id: 'u1' } }}>
        <MemoryRouter>
          <ReelsFeedPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );

    await waitFor(() => expect(screen.getByText('Could not load Reels')).toBeInTheDocument());
    expect(screen.queryByText('No Reels yet')).not.toBeInTheDocument();

    mockSupabase.rpc.mockResolvedValueOnce({ data: [], error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('No Reels yet')).toBeInTheDocument());
  });

  it('16. CreateReelPage enforces readOnly Original Audio, catalog selection, deselection, and finalization payload', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origPause = HTMLMediaElement.prototype.pause;
    const origLoad = HTMLMediaElement.prototype.load;
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    HTMLMediaElement.prototype.pause = vi.fn();
    HTMLMediaElement.prototype.load = vi.fn();

    const uploadSpy = vi
      .spyOn(reelService, 'uploadAndPublishReel')
      .mockResolvedValue({ session: { id: 's-ui' }, published: { ok: true, reelId: 's-ui' } });

    try {
      const { container } = render(
        <MemoryRouter>
          <CreateReelPage />
        </MemoryRouter>
      );

      const fileInput = container.querySelector('input[type="file"]');
      const mp4Bytes = new Uint8Array(128);
      mp4Bytes.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
      const clip = new File([mp4Bytes], 'clip.mp4', { type: 'video/mp4' });
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [clip] } });
      });

      await waitFor(() => expect(screen.getByRole('button', { name: /continue/i })).toBeInTheDocument());
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /continue/i }));
      });

      const audioInput = await screen.findByLabelText('Audio Title');
      expect(audioInput).toHaveValue('Original Audio');
      expect(audioInput).toHaveAttribute('readonly');

      // Select a catalog track
      fireEvent.click(screen.getByRole('button', { name: 'Browse Audio' }));
      await waitFor(() => expect(screen.getByText('Interstellar Space')).toBeInTheDocument());
      fireEvent.click(screen.getAllByRole('button', { name: 'Use' })[0]);

      expect(screen.getByLabelText('Audio Title')).toHaveValue('Interstellar Space · John Bartmann');
      expect(screen.getByLabelText('Audio Title')).toHaveAttribute('readonly');

      // Deselect back to Original Audio
      fireEvent.click(screen.getByRole('button', { name: 'Original Audio' }));
      expect(screen.getByLabelText('Audio Title')).toHaveValue('Original Audio');
      expect(screen.getByLabelText('Audio Title')).toHaveAttribute('readonly');

      // Re-select and submit to verify finalization payload
      fireEvent.click(screen.getByRole('button', { name: 'Browse Audio' }));
      await waitFor(() => expect(screen.getByText('Interstellar Space')).toBeInTheDocument());
      fireEvent.click(screen.getAllByRole('button', { name: 'Use' })[0]);

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Publish Reel' }));
      });
      expect(uploadSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          audioTitle: 'Interstellar Space · John Bartmann',
          audioTrackId: 'a1000000-0000-4000-8000-000000000001',
        })
      );
    } finally {
      uploadSpy.mockRestore();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      HTMLMediaElement.prototype.pause = origPause;
      HTMLMediaElement.prototype.load = origLoad;
    }
  });
});
