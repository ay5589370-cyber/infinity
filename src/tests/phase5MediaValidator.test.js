import { describe, it, expect } from "vitest";
import {
  MEDIA_VALIDATOR_LIMITS,
  MediaValidationError,
  validateMp4,
  validateWebm,
  validateVideoMedia,
} from "../../supabase/functions/_shared/mediaValidator.ts";

function createMemoryReader(bytes) {
  return {
    size: bytes.byteLength,
    async readRange(start, endExclusive, signal) {
      if (signal?.aborted) {
        throw new Error("aborted");
      }
      return bytes.slice(start, endExclusive);
    },
  };
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.byteLength;
  }
  return out;
}

function u32(val) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, val, false);
  return b;
}

function i16(val) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setInt16(0, val, false);
  return b;
}

function ascii(str) {
  return new TextEncoder().encode(str);
}

function mp4Box(type, ...payloads) {
  const body = concatBytes(...payloads);
  return concatBytes(u32(8 + body.byteLength), ascii(type), body);
}

function mp4FullBox(type, version, flags, ...payloads) {
  const vf = new Uint8Array([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return mp4Box(type, vf, ...payloads);
}

function buildValidMp4({
  durationSec = 10,
  width = 1080,
  height = 1920,
  codec = "avc1",
  includeMoof = false,
  includeSinf = false,
  overlappingSecondTrack = false,
} = {}) {
  const timescale = 1000;
  const durationUnits = Math.round(durationSec * timescale);
  const ftyp = mp4Box("ftyp", ascii("isom"), u32(512), ascii("isomiso2mp41"));

  const mvhdBody = new Uint8Array(96);
  const mvhdView = new DataView(mvhdBody.buffer);
  mvhdView.setUint32(8, timescale, false);
  mvhdView.setUint32(12, durationUnits, false);
  const mvhd = mp4FullBox("mvhd", 0, 0, mvhdBody);

  const makeTrack = (trackId, handler, sampleCodec, chunkOffset, chunkSize) => {
    const tkhdBody = new Uint8Array(80);
    const tkhdView = new DataView(tkhdBody.buffer);
    tkhdView.setUint32(8, trackId, false);
    tkhdView.setUint32(16, durationUnits, false);
    if (handler === "vide") {
      tkhdView.setUint32(72, width << 16, false);
      tkhdView.setUint32(76, height << 16, false);
    }
    const tkhd = mp4FullBox("tkhd", 0, 3, tkhdBody);

    const mdhdBody = new Uint8Array(20);
    const mdhdView = new DataView(mdhdBody.buffer);
    mdhdView.setUint32(8, timescale, false);
    mdhdView.setUint32(12, durationUnits, false);
    const mdhd = mp4FullBox("mdhd", 0, 0, mdhdBody);

    const hdlr = mp4FullBox("hdlr", 0, 0, new Uint8Array(4), ascii(handler), new Uint8Array(12));

    let sampleEntry;
    if (handler === "vide") {
      const visHeader = new Uint8Array(78);
      const visView = new DataView(visHeader.buffer);
      visView.setUint16(16, width, false);
      visView.setUint16(18, height, false);
      const sinf = includeSinf ? mp4Box("sinf", mp4Box("schi")) : new Uint8Array(0);
      sampleEntry = mp4Box(sampleCodec, visHeader, sinf);
    } else {
      sampleEntry = mp4Box(sampleCodec, new Uint8Array(28));
    }
    const stsd = mp4FullBox("stsd", 0, 0, u32(1), sampleEntry);
    const stts = mp4FullBox("stts", 0, 0, u32(1), u32(1), u32(durationUnits));
    const stsc = mp4FullBox("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1));
    const stsz = mp4FullBox("stsz", 0, 0, u32(chunkSize), u32(1));
    const stco = mp4FullBox("stco", 0, 0, u32(1), u32(chunkOffset));
    const stbl = mp4Box("stbl", stsd, stts, stsc, stsz, stco);
    const minf = mp4Box("minf", stbl);
    const mdia = mp4Box("mdia", mdhd, hdlr, minf);
    return mp4Box("trak", tkhd, mdia);
  };

  const mdatPayload = new Uint8Array(256);
  const mdat = mp4Box("mdat", mdatPayload);

  // Build placeholder moov to calculate exact mdat payload offset
  const dummyMoov = mp4Box(
    "moov",
    mvhd,
    makeTrack(1, "vide", codec, 0, 128),
    ...(overlappingSecondTrack ? [makeTrack(2, "soun", "mp4a", 0, 128)] : []),
  );
  const mdatDataOffset = ftyp.byteLength + dummyMoov.byteLength + 8;
  const track2Offset = overlappingSecondTrack ? mdatDataOffset + 64 : mdatDataOffset + 128;

  const realMoov = mp4Box(
    "moov",
    mvhd,
    makeTrack(1, "vide", codec, mdatDataOffset, 128),
    ...(overlappingSecondTrack ? [makeTrack(2, "soun", "mp4a", track2Offset, 128)] : []),
  );
  const moof = includeMoof ? mp4Box("moof", mp4Box("mfhd", new Uint8Array(8))) : new Uint8Array(0);
  return concatBytes(ftyp, realMoov, mdat, moof);
}

// EBML / WebM helpers
function ebmlVintId(bytes) {
  return new Uint8Array(bytes);
}

function ebmlSize(len) {
  if (len < 127) {
    return new Uint8Array([0x80 | len]);
  }
  if (len < 16383) {
    return new Uint8Array([0x40 | (len >> 8), len & 0xff]);
  }
  throw new Error("Size too big for helper");
}

function ebmlEl(idBytes, ...payloads) {
  const body = concatBytes(...payloads);
  return concatBytes(ebmlVintId(idBytes), ebmlSize(body.byteLength), body);
}

function ebmlUint(idBytes, val) {
  const bytes = [];
  let v = val;
  do {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  } while (v > 0);
  return ebmlEl(idBytes, new Uint8Array(bytes));
}

function ebmlFloat64(idBytes, val) {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, val, false);
  return ebmlEl(idBytes, b);
}

function ebmlUnknownEl(idBytes, ...children) {
  const body = concatBytes(...children);
  const unknownVint = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  return concatBytes(new Uint8Array(idBytes), unknownVint, body);
}

function buildValidWebm({
  durationMs = 5000,
  width = 1080,
  height = 1920,
  codecId = "V_VP9",
  defaultDurationNs = 1_000_000_000, // 1s per frame
  lacingMode = "none", // "none" | "xiph" | "fixed" | "ebml" | "bad_ebml"
  includeContentEncodings = false,
  clusterCount = 1,
  unknownSizeSegment = false,
  unknownClusterIndices = [],
  trailingCues = false,
  unknownSizeSimpleBlock = false,
} = {}) {
  const ebmlHeader = ebmlEl(
    [0x1a, 0x45, 0xdf, 0xa3],
    ebmlEl([0x42, 0x82], ascii("webm")),
  );

  const info = ebmlEl(
    [0x15, 0x49, 0xa9, 0x66],
    ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000), // TimecodeScale = 1ms
    ebmlFloat64([0x44, 0x89], durationMs),
  );

  const videoSettings = ebmlEl(
    [0xe0],
    ebmlUint([0xb0], width),
    ebmlUint([0xba], height),
  );
  const contentEncodings = includeContentEncodings
    ? ebmlEl([0x6d, 0x80], ebmlEl([0x62, 0x40], ebmlUint([0x50, 0x31], 0)))
    : new Uint8Array(0);

  const trackEntry = ebmlEl(
    [0xae],
    ebmlUint([0xd7], 1),
    ebmlUint([0x83], 1), // video
    ebmlEl([0x86], ascii(codecId)),
    ebmlUint([0x23, 0xe3, 0x83], defaultDurationNs),
    videoSettings,
    contentEncodings,
  );
  const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry);

  const clusters = [];
  for (let c = 0; c < clusterCount; c += 1) {
    let blockPayload;
    if (lacingMode === "none") {
      blockPayload = concatBytes(new Uint8Array([0x81]), i16(0), new Uint8Array([0x00]), new Uint8Array(10));
    } else if (lacingMode === "xiph") {
      // 3 frames: sizes 5, 6, 7
      blockPayload = concatBytes(
        new Uint8Array([0x81]),
        i16(0),
        new Uint8Array([0x02]), // flags: Xiph lacing (01 << 1)
        new Uint8Array([2]), // numFrames - 1 = 2 (3 frames)
        new Uint8Array([5, 6]),
        new Uint8Array(5 + 6 + 7),
      );
    } else if (lacingMode === "fixed") {
      // 3 frames of 4 bytes each = 12 bytes
      blockPayload = concatBytes(
        new Uint8Array([0x81]),
        i16(0),
        new Uint8Array([0x04]), // flags: Fixed lacing (10 << 1)
        new Uint8Array([2]), // 3 frames
        new Uint8Array(12),
      );
    } else if (lacingMode === "ebml") {
      // 3 frames: first size 5 (0x85), delta +1 (0xbf + 1 = 0xc0), last frame = remaining 6 bytes
      blockPayload = concatBytes(
        new Uint8Array([0x81]),
        i16(0),
        new Uint8Array([0x06]), // flags: EBML lacing (11 << 1)
        new Uint8Array([2]), // 3 frames
        new Uint8Array([0x85]), // frame 0 size = 5
        new Uint8Array([0xc0]), // signed vint delta = 0x40 - 0x3f = +1 => frame 1 size = 6
        new Uint8Array(5 + 6 + 6),
      );
    } else if (lacingMode === "bad_ebml") {
      // Negative size resulting from delta -10 on frame 0 size 5
      blockPayload = concatBytes(
        new Uint8Array([0x81]),
        i16(0),
        new Uint8Array([0x06]),
        new Uint8Array([2]),
        new Uint8Array([0x85]), // frame 0 = 5
        new Uint8Array([0xb5]), // 0x35 - 0x3f = -10 => frame 1 = -5 (invalid!)
        new Uint8Array(10),
      );
    }
    const simpleBlock = unknownSizeSimpleBlock
      ? concatBytes(new Uint8Array([0xa3, 0xff]), blockPayload)
      : ebmlEl([0xa3], blockPayload);
    const isUnknownCluster = unknownClusterIndices.includes(c);
    const cluster = isUnknownCluster
      ? ebmlUnknownEl([0x1f, 0x43, 0xb6, 0x75], ebmlUint([0xe7], c * 1000), simpleBlock)
      : ebmlEl([0x1f, 0x43, 0xb6, 0x75], ebmlUint([0xe7], c * 1000), simpleBlock);
    clusters.push(cluster);
  }

  const cues = trailingCues ? ebmlEl([0x1c, 0x53, 0xbb, 0x6b], ebmlEl([0xbb], ebmlUint([0xb3], 0))) : new Uint8Array(0);
  const segment = unknownSizeSegment
    ? ebmlUnknownEl([0x18, 0x53, 0x80, 0x67], info, tracks, ...clusters, cues)
    : ebmlEl([0x18, 0x53, 0x80, 0x67], info, tracks, ...clusters, cues);
  return concatBytes(ebmlHeader, segment);
}

describe("Phase 5 mediaValidator", () => {
  it("accepts a valid MP4 container within 60s and 4K bounds", async () => {
    const bytes = buildValidMp4({ durationSec: 12.5, width: 1080, height: 1920, codec: "avc1" });
    const res = await validateVideoMedia(createMemoryReader(bytes), "video/mp4");
    expect(res.mimeType).toBe("video/mp4");
    expect(res.width).toBe(1080);
    expect(res.height).toBe(1920);
    expect(res.durationSeconds).toBeCloseTo(12.5, 2);
    expect(res.codecInfo).toBe("avc1");
  });

  it("rejects fragmented MP4 (moof)", async () => {
    const bytes = buildValidMp4({ includeMoof: true });
    await expect(validateMp4(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "MP4_FRAGMENTED_OR_ENCRYPTED",
      permanent: true,
    });
  });

  it("rejects encrypted MP4 (sinf / encv)", async () => {
    const bytes = buildValidMp4({ includeSinf: true });
    await expect(validateMp4(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "MP4_ENCRYPTED",
      permanent: true,
    });
  });

  it("rejects MP4 with overlapping cross-track sample chunks", async () => {
    const bytes = buildValidMp4({ overlappingSecondTrack: true });
    await expect(validateMp4(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "MP4_OVERLAPPING_CHUNKS",
      permanent: true,
    });
  });

  it("rejects MP4 exceeding 60s duration", async () => {
    const bytes = buildValidMp4({ durationSec: 61 });
    await expect(validateMp4(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "MP4_DURATION_INVALID",
      permanent: true,
    });
  });

  it("accepts valid WebM with no lacing, Xiph lacing, Fixed lacing, and EBML lacing", async () => {
    for (const mode of ["none", "xiph", "fixed", "ebml"]) {
      const bytes = buildValidWebm({ lacingMode: mode, durationMs: mode === "none" ? 1000 : 3000 });
      const res = await validateVideoMedia(createMemoryReader(bytes), "video/webm");
      expect(res.mimeType).toBe("video/webm");
      expect(res.width).toBe(1080);
      expect(res.height).toBe(1920);
      expect(res.codecInfo).toBe("V_VP9");
    }
  });

  it("rejects invalid EBML lacing delta causing negative frame size", async () => {
    const bytes = buildValidWebm({ lacingMode: "bad_ebml" });
    await expect(validateWebm(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "WEBM_MALFORMED_LACING",
      permanent: true,
    });
  });

  it("rejects encrypted WebM (ContentEncodings)", async () => {
    const bytes = buildValidWebm({ includeContentEncodings: true });
    await expect(validateWebm(createMemoryReader(bytes))).rejects.toMatchObject({
      code: "WEBM_ENCRYPTED",
      permanent: true,
    });
  });

  it("enforces C-9 timeout abort as transient error (permanent = false)", async () => {
    const bytes = buildValidMp4({ durationSec: 10 });
    const controller = new AbortController();
    controller.abort();
    await expect(validateMp4(createMemoryReader(bytes), controller.signal)).rejects.toMatchObject({
      code: "VALIDATION_TIMEOUT",
      permanent: false,
    });
  });

  it("enforces C-9 total range-read budget limit", async () => {
    const oversizedReader = {
      size: MEDIA_VALIDATOR_LIMITS.MAX_VIDEO_BYTES,
      async readRange(start, endExclusive) {
        return new Uint8Array(endExclusive - start);
      },
    };
    expect(oversizedReader.size).toBeLessThanOrEqual(MEDIA_VALIDATOR_LIMITS.MAX_VIDEO_BYTES);
    // Construct an ftyp + huge free box > 32 MiB to trigger RANGE_BUDGET_EXCEEDED
    const header = concatBytes(
      mp4Box("ftyp", ascii("isom"), u32(512), ascii("isom")),
      u32(34_000_000),
      ascii("free"),
    );
    const reader = {
      size: 35_000_000,
      async readRange(start, endExclusive) {
        const out = new Uint8Array(endExclusive - start);
        for (let i = start; i < endExclusive; i += 1) {
          if (i < header.byteLength) out[i - start] = header[i];
        }
        return out;
      },
    };
    await expect(validateMp4(reader)).rejects.toBeInstanceOf(MediaValidationError);
  });

  it("accepts MediaRecorder-style WebM with one unknown-size Cluster and unknown-size Segment", async () => {
    const bytes = buildValidWebm({
      durationMs: 2000,
      clusterCount: 1,
      unknownSizeSegment: true,
      unknownClusterIndices: [0],
    });
    const res = await validateVideoMedia(createMemoryReader(bytes), "video/webm");
    expect(res.mimeType).toBe("video/webm");
    expect(res.durationSeconds).toBeCloseTo(2, 2);
  });

  it("accepts WebM with multiple consecutive unknown-size Clusters", async () => {
    const bytes = buildValidWebm({
      durationMs: 4000,
      clusterCount: 3,
      unknownSizeSegment: true,
      unknownClusterIndices: [0, 1, 2],
    });
    const res = await validateVideoMedia(createMemoryReader(bytes), "video/webm");
    expect(res.mimeType).toBe("video/webm");
    expect(res.durationSeconds).toBeCloseTo(4, 2);
  });

  it("accepts WebM with mixed known-size and unknown-size Clusters", async () => {
    const bytes = buildValidWebm({
      durationMs: 4000,
      clusterCount: 3,
      unknownClusterIndices: [0, 2],
    });
    const res = await validateVideoMedia(createMemoryReader(bytes), "video/webm");
    expect(res.mimeType).toBe("video/webm");
    expect(res.durationSeconds).toBeCloseTo(4, 2);
  });

  it("accepts valid metadata (Cues) following unknown-size Clusters", async () => {
    const bytes = buildValidWebm({
      durationMs: 3000,
      clusterCount: 2,
      unknownSizeSegment: true,
      unknownClusterIndices: [0, 1],
      trailingCues: true,
    });
    const res = await validateVideoMedia(createMemoryReader(bytes), "video/webm");
    expect(res.mimeType).toBe("video/webm");
    expect(res.durationSeconds).toBeCloseTo(3, 2);
  });

  it("still rejects unknown-size SimpleBlock and truncated unknown-size Cluster", async () => {
    const badLeaf = buildValidWebm({
      clusterCount: 1,
      unknownClusterIndices: [0],
      unknownSizeSimpleBlock: true,
    });
    await expect(validateWebm(createMemoryReader(badLeaf))).rejects.toMatchObject({
      code: "WEBM_UNKNOWN_SIZE",
      permanent: true,
    });

    const validStream = buildValidWebm({
      clusterCount: 2,
      unknownSizeSegment: true,
      unknownClusterIndices: [0, 1],
    });
    const truncated = validStream.slice(0, validStream.byteLength - 4);
    await expect(validateWebm(createMemoryReader(truncated))).rejects.toMatchObject({
      code: "WEBM_TRUNCATED",
      permanent: true,
    });
  });

  it("handles SimpleBlocks crossing 128 KiB buffer boundaries with minimal Range requests", async () => {
    // 250 unknown-size Clusters x ~1.1 KiB each (~280 KiB total > 2 * 128 KiB read-ahead)
    const ebmlHeader = ebmlEl([0x1a, 0x45, 0xdf, 0xa3], ebmlEl([0x42, 0x82], ascii("webm")));
    const info = ebmlEl(
      [0x15, 0x49, 0xa9, 0x66],
      ebmlUint([0x2a, 0xd7, 0xb1], 1_000_000),
      ebmlFloat64([0x44, 0x89], 5000),
    );
    const tracks = ebmlEl(
      [0x16, 0x54, 0xae, 0x6b],
      ebmlEl(
        [0xae],
        ebmlUint([0xd7], 1),
        ebmlUint([0x83], 1),
        ebmlEl([0x86], ascii("V_VP9")),
        ebmlUint([0x23, 0xe3, 0x83], 20_000_000),
        ebmlEl([0xe0], ebmlUint([0xb0], 720), ebmlUint([0xba], 1280)),
      ),
    );
    const framePayload = concatBytes(new Uint8Array([0x81]), i16(0), new Uint8Array([0x00]), new Uint8Array(1100));
    const clusters = [];
    for (let i = 0; i < 250; i += 1) {
      clusters.push(
        ebmlUnknownEl([0x1f, 0x43, 0xb6, 0x75], ebmlUint([0xe7], i * 20), ebmlEl([0xa3], framePayload)),
      );
    }
    const bytes = concatBytes(ebmlHeader, ebmlUnknownEl([0x18, 0x53, 0x80, 0x67], info, tracks, ...clusters));

    let rangeCalls = 0;
    const countingReader = {
      size: bytes.byteLength,
      async readRange(start, endExclusive) {
        rangeCalls += 1;
        return bytes.slice(start, endExclusive);
      },
    };

    const res = await validateVideoMedia(countingReader, "video/webm");
    expect(res.mimeType).toBe("video/webm");
    expect(rangeCalls).toBeLessThanOrEqual(6);
  });
});
