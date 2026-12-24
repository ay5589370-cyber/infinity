import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  detectContainerFromMagicBytes,
  detectMediaCapabilities,
  isLikelyWebmUnsupportedViewer,
} from '../platform/mediaCapabilities.js';
import {
  computeEditedDurationSeconds,
  DEFAULT_EDIT_STATE,
  exportEditedReel,
  selectEditorStrategy,
} from '../platform/videoEditorAdapter.js';
import { ReelCaptureStage } from '../features/reels/components/ReelCaptureStage.jsx';
import { ReelEditorStage } from '../features/reels/components/ReelEditorStage.jsx';
import { CreateReelPage } from '../features/reels/CreateReelPage.jsx';

vi.mock('../config/supabase.js', () => ({
  supabase: {
    rpc: vi.fn(),
    auth: { getSession: vi.fn() },
    functions: { invoke: vi.fn() },
    storage: { from: vi.fn() },
  },
}));

describe('Phase 6 — mediaCapabilities & Magic Bytes', () => {
  it('detects MP4 (ftyp), WebM (EBML), and rejects invalid containers', async () => {
    const mp4Bytes = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const webmBytes = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81,
    ]);
    const badBytes = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0, 0, 0, 0]);

    expect(
      await detectContainerFromMagicBytes(new Blob([mp4Bytes]))
    ).toBe('video/mp4');
    expect(
      await detectContainerFromMagicBytes(new Blob([webmBytes]))
    ).toBe('video/webm');
    expect(
      await detectContainerFromMagicBytes(new Blob([badBytes]))
    ).toBeNull();
  });

  it('probes runtime media capabilities safely and detects Safari/iOS viewers', () => {
    const caps = detectMediaCapabilities();
    expect(typeof caps.hasWasm).toBe('boolean');
    expect(typeof caps.crossOriginIsolated).toBe('boolean');
    expect(Array.isArray(caps.supportedRecorderMimes)).toBe(true);

    expect(
      isLikelyWebmUnsupportedViewer(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
      )
    ).toBe(true);
    expect(
      isLikelyWebmUnsupportedViewer(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
      )
    ).toBe(true);
    expect(
      isLikelyWebmUnsupportedViewer(
        'Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0 Mobile Safari/537.36'
      )
    ).toBe(false);
  });
});

describe('Phase 6 — videoEditorAdapter Strategy & Duration', () => {
  const sampleFile = new File([new Uint8Array(1024)], 'clip.mp4', {
    type: 'video/mp4',
  });

  it('computes finite durationSeconds under trim and speed adjustments', () => {
    expect(computeEditedDurationSeconds(0, 30, 1)).toBe(30);
    expect(computeEditedDurationSeconds(5, 25, 2)).toBe(10);
    expect(computeEditedDurationSeconds(0, 20, 0.5)).toBe(40);
    expect(computeEditedDurationSeconds(0, 50, 0.5)).toBe(60); // clamped to 60s
  });

  it('selects passthrough, tier2-canvas, or tier1-wasm based on edits, RAM, and flag', () => {
    expect(
      selectEditorStrategy({
        editState: { ...DEFAULT_EDIT_STATE, endSec: 12 },
        sourceFile: sampleFile,
        sourceDurationSeconds: 12,
        capabilities: { hasWasm: true, deviceMemory: 8 },
        enableWasmFlag: true,
      })
    ).toBe('passthrough');

    expect(
      selectEditorStrategy({
        editState: { ...DEFAULT_EDIT_STATE, endSec: 12, filter: 'bw' },
        sourceFile: sampleFile,
        sourceDurationSeconds: 12,
        capabilities: { hasWasm: true, deviceMemory: 2 },
        enableWasmFlag: true,
      })
    ).toBe('tier2-canvas');

    expect(
      selectEditorStrategy({
        editState: { ...DEFAULT_EDIT_STATE, endSec: 12, filter: 'bw' },
        sourceFile: sampleFile,
        sourceDurationSeconds: 12,
        capabilities: { hasWasm: true, deviceMemory: 8 },
        enableWasmFlag: true,
      })
    ).toBe('tier1-wasm');
  });

  it('returns passthrough directly when unedited and within limits', async () => {
    const res = await exportEditedReel({
      sourceFile: sampleFile,
      sourceDurationSeconds: 12,
      editState: { ...DEFAULT_EDIT_STATE, endSec: 12 },
    });
    expect(res.strategy).toBe('passthrough');
    expect(res.file).toBe(sampleFile);
    expect(res.durationSeconds).toBe(12);
    expect(res.fallbackReason).toBeNull();
  });
});

describe('Phase 6 — Capture, Editor & CreateReelPage UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = vi.fn();
  });

  it('renders ReelCaptureStage and handles missing getUserMedia gracefully', async () => {
    const origDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: undefined,
      configurable: true,
    });

    render(<ReelCaptureStage onMediaSelected={vi.fn()} onError={vi.fn()} />);
    expect(screen.getByLabelText('Select Reel video file')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Record with Camera/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/i);
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      value: origDevices,
      configurable: true,
    });
  });

  it('renders ReelEditorStage controls and updates trim/filter/overlay state', () => {
    const onEditChange = vi.fn();
    const file = new File([new Uint8Array(64)], 'clip.mp4', { type: 'video/mp4' });

    render(
      <ReelEditorStage
        sourceFile={file}
        sourceMeta={{ durationSeconds: 20, width: 720, height: 1280 }}
        editState={{ ...DEFAULT_EDIT_STATE, endSec: 20 }}
        onEditChange={onEditChange}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        exporting={false}
        exportProgress={0}
      />
    );

    expect(screen.getByLabelText('Reel editor preview canvas')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'B&W' }));
    expect(onEditChange).toHaveBeenCalledWith(
      expect.objectContaining({ filter: 'bw' })
    );

    fireEvent.change(screen.getByLabelText('Text overlay'), {
      target: { value: 'Hello Phase 6' },
    });
    expect(onEditChange).toHaveBeenCalledWith(
      expect.objectContaining({ overlayText: 'Hello Phase 6' })
    );
  });

  it('renders CreateReelPage capture stage cleanly', () => {
    render(
      <MemoryRouter>
        <CreateReelPage />
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { name: 'New Reel' })).toBeInTheDocument();
    expect(screen.getByText('capture')).toBeInTheDocument();
    expect(screen.getByLabelText('Select Reel video file')).toBeInTheDocument();
  });
});
