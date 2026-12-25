export const MEDIA_VALIDATOR_LIMITS = {
  MAX_VIDEO_BYTES: 36_700_160,
  MAX_DURATION_SECONDS: 60,
  MAX_WIDTH: 4096,
  MAX_HEIGHT: 4096,
  RANGE_CHUNK_BYTES: 65_536,
  READ_AHEAD_BYTES: 131_072,
  MAX_TOTAL_RANGE_BYTES: 33_554_432,
  MAX_METADATA_BYTES: 8_388_608,
  MAX_NESTING_DEPTH: 16,
  MAX_ELEMENT_COUNT: 50_000,
  MAX_WEBM_CLUSTERS: 10_000,
  MAX_WEBM_FRAMES: 10_000,
  ABORT_TIMEOUT_MS: 10_000,
} as const;

export interface RangeReader {
  readonly size: number;
  readRange(start: number, endExclusive: number, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface ValidatedMediaResult {
  mimeType: "video/mp4" | "video/webm";
  byteSize: number;
  width: number;
  height: number;
  durationSeconds: number;
  codecInfo: string;
}

export class MediaValidationError extends Error {
  readonly permanent: boolean;
  readonly code: string;

  constructor(code: string, message: string, permanent = true) {
    super(message);
    this.name = "MediaValidationError";
    this.code = code;
    this.permanent = permanent;
  }
}

class BoundedReader {
  private bytesRead = 0;
  private elementCount = 0;
  private cacheStart = 0;
  private cacheEnd = 0;
  private cacheBuf = new Uint8Array(0);
  private readonly reader: RangeReader;
  private readonly signal?: AbortSignal;

  constructor(reader: RangeReader, signal?: AbortSignal) {
    this.reader = reader;
    this.signal = signal;
  }

  get size(): number {
    return this.reader.size;
  }

  get totalBytesRead(): number {
    return this.bytesRead;
  }

  tickElement(): void {
    this.elementCount += 1;
    if (this.elementCount > MEDIA_VALIDATOR_LIMITS.MAX_ELEMENT_COUNT) {
      throw new MediaValidationError("ELEMENT_LIMIT_EXCEEDED", "Container element count exceeds limit");
    }
  }

  async read(start: number, endExclusive: number): Promise<Uint8Array> {
    if (!Number.isFinite(start) || !Number.isFinite(endExclusive) || start < 0 || endExclusive < start || endExclusive > this.reader.size) {
      throw new MediaValidationError("INVALID_RANGE", "Requested read range is out of file bounds");
    }
    const len = endExclusive - start;
    if (len === 0) return new Uint8Array(0);

    if (len <= MEDIA_VALIDATOR_LIMITS.READ_AHEAD_BYTES) {
      const out = new Uint8Array(len);
      let written = 0;
      let cur = start;
      while (written < len) {
        if (this.signal?.aborted) {
          throw new MediaValidationError("VALIDATION_TIMEOUT", "Media validation aborted due to timeout", false);
        }
        if (cur >= this.cacheStart && cur < this.cacheEnd) {
          const avail = Math.min(len - written, this.cacheEnd - cur);
          out.set(this.cacheBuf.subarray(cur - this.cacheStart, cur - this.cacheStart + avail), written);
          written += avail;
          cur += avail;
          continue;
        }
        const fetchEnd = Math.min(this.reader.size, cur + MEDIA_VALIDATOR_LIMITS.READ_AHEAD_BYTES);
        const fetchLen = fetchEnd - cur;
        if (this.bytesRead + fetchLen > MEDIA_VALIDATOR_LIMITS.MAX_TOTAL_RANGE_BYTES) {
          throw new MediaValidationError("RANGE_BUDGET_EXCEEDED", "Total Range-read bytes exceed 32 MiB limit");
        }
        const fetched = await this.reader.readRange(cur, fetchEnd, this.signal);
        if (fetched.byteLength !== fetchLen) {
          throw new MediaValidationError("TRUNCATED_READ", "Short read from storage object");
        }
        this.bytesRead += fetchLen;
        this.cacheStart = cur;
        this.cacheEnd = fetchEnd;
        this.cacheBuf = fetched;
      }
      return out;
    }

    if (this.bytesRead + len > MEDIA_VALIDATOR_LIMITS.MAX_TOTAL_RANGE_BYTES) {
      throw new MediaValidationError("RANGE_BUDGET_EXCEEDED", "Total Range-read bytes exceed 32 MiB limit");
    }
    const out = new Uint8Array(len);
    let offset = 0;
    while (offset < len) {
      if (this.signal?.aborted) {
        throw new MediaValidationError("VALIDATION_TIMEOUT", "Media validation aborted due to timeout", false);
      }
      const chunkLen = Math.min(MEDIA_VALIDATOR_LIMITS.RANGE_CHUNK_BYTES, len - offset);
      const chunk = await this.reader.readRange(start + offset, start + offset + chunkLen, this.signal);
      if (chunk.byteLength !== chunkLen) {
        throw new MediaValidationError("TRUNCATED_READ", "Short read from storage object");
      }
      out.set(chunk, offset);
      this.bytesRead += chunkLen;
      offset += chunkLen;
    }
    return out;
  }
}

export function createHttpRangeReader(url: string, size: number): RangeReader {
  return {
    size,
    async readRange(start: number, endExclusive: number, signal?: AbortSignal): Promise<Uint8Array> {
      const res = await fetch(url, {
        headers: { Range: `bytes=${start}-${endExclusive - 1}` },
        signal,
      });
      if (!res.ok && res.status !== 206) {
        const transient = res.status === 429 || res.status >= 500;
        throw new MediaValidationError("STORAGE_RANGE_HTTP_ERROR", `Range fetch failed (${res.status})`, !transient);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf;
    },
  };
}

function readU32(buf: Uint8Array, off: number): number {
  return (((buf[off] << 24) >>> 0) + (buf[off + 1] << 16) + (buf[off + 2] << 8) + buf[off + 3]) >>> 0;
}

function readI32(buf: Uint8Array, off: number): number {
  return (buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
}

function readU64Big(buf: Uint8Array, off: number): bigint {
  const hi = BigInt(readU32(buf, off));
  const lo = BigInt(readU32(buf, off + 4));
  return (hi << 32n) | lo;
}

function readFourCC(buf: Uint8Array, off: number): string {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
}

const FORBIDDEN_MP4_BOXES = new Set(["moof", "mvex", "trex", "trun", "sidx", "mfra", "sinf", "schi", "schm", "encv", "enca"]);
const ALLOWED_MP4_VIDEO_CODECS = new Set(["avc1", "hev1", "hvc1"]);
const ALLOWED_MP4_AUDIO_CODECS = new Set(["mp4a", "Opus"]);

interface Mp4TrackInfo {
  kind: "vide" | "soun" | "other";
  codec: string;
  width: number;
  height: number;
  timescale: number;
  sampleDurationSeconds: number;
  chunkIntervals: Array<{ start: bigint; end: bigint }>;
}

function parseMp4SampleTable(
  stbl: Uint8Array,
  baseOff: number,
  endOff: number,
  kind: "vide" | "soun" | "other",
  timescale: number,
  reader: BoundedReader,
  depth: number
): { codec: string; sampleDurationSeconds: number; chunkIntervals: Array<{ start: bigint; end: bigint }> } {
  if (depth > MEDIA_VALIDATOR_LIMITS.MAX_NESTING_DEPTH) {
    throw new MediaValidationError("MP4_DEPTH_EXCEEDED", "MP4 box nesting depth exceeds limit");
  }
  let codec = "";
  let sttsTotalSamples = 0;
  let sttsTotalDuration = 0n;
  let cttsTotalSamples = 0;
  let hasCtts = false;
  let stszSampleSize = 0;
  let stszSampleCount = 0;
  let stszSizes: number[] | null = null;
  const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
  const chunkOffsets: bigint[] = [];

  let pos = baseOff;
  while (pos + 8 <= endOff) {
    reader.tickElement();
    const rawSize = readU32(stbl, pos);
    const type = readFourCC(stbl, pos + 4);
    if (FORBIDDEN_MP4_BOXES.has(type)) {
      throw new MediaValidationError("MP4_FORBIDDEN_BOX", `Forbidden MP4 box: ${type}`);
    }
    let headerLen = 8;
    let boxSize = rawSize;
    if (rawSize === 1) {
      if (pos + 16 > endOff) throw new MediaValidationError("MP4_TRUNCATED", "Truncated 64-bit box");
      const big = readU64Big(stbl, pos + 8);
      if (big > BigInt(endOff - pos)) throw new MediaValidationError("MP4_INVALID_SIZE", "Invalid 64-bit box size");
      boxSize = Number(big);
      headerLen = 16;
    } else if (rawSize === 0) {
      boxSize = endOff - pos;
    }
    if (boxSize < headerLen || pos + boxSize > endOff) {
      throw new MediaValidationError("MP4_INVALID_SIZE", `Malformed ${type} box size`);
    }
    const bodyStart = pos + headerLen;
    const bodyEnd = pos + boxSize;

    if (type === "stsd") {
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stsd");
      const entryCount = readU32(stbl, bodyStart + 4);
      if (entryCount !== 1) throw new MediaValidationError("MP4_UNSUPPORTED_STSD", "stsd must contain 1 sample entry");
      if (bodyStart + 16 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated sample entry");
      const entrySize = readU32(stbl, bodyStart + 8);
      const entryType = readFourCC(stbl, bodyStart + 12);
      if (FORBIDDEN_MP4_BOXES.has(entryType)) {
        throw new MediaValidationError("MP4_ENCRYPTED", `Encrypted sample entry ${entryType} rejected`);
      }
      if (entrySize < 8 || bodyStart + 8 + entrySize > bodyEnd) {
        throw new MediaValidationError("MP4_INVALID_SIZE", "Invalid sample entry size");
      }
      // Scan child boxes inside sample entry for sinf/encryption
      const fixedEntryHeader = kind === "vide" ? 86 : kind === "soun" ? 36 : 16;
      let childPos = bodyStart + 8 + fixedEntryHeader;
      const entryEnd = bodyStart + 8 + entrySize;
      while (childPos + 8 <= entryEnd) {
        reader.tickElement();
        const cs = readU32(stbl, childPos);
        const ct = readFourCC(stbl, childPos + 4);
        if (FORBIDDEN_MP4_BOXES.has(ct)) {
          throw new MediaValidationError("MP4_ENCRYPTED", `Encrypted protection box ${ct} rejected`);
        }
        if (cs < 8 || childPos + cs > entryEnd) break;
        childPos += cs;
      }
      codec = entryType;
    } else if (type === "stts") {
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stts");
      const count = readU32(stbl, bodyStart + 4);
      if (bodyStart + 8 + count * 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stts entries");
      for (let i = 0; i < count; i++) {
        const sc = readU32(stbl, bodyStart + 8 + i * 8);
        const sd = readU32(stbl, bodyStart + 12 + i * 8);
        sttsTotalSamples += sc;
        sttsTotalDuration += BigInt(sc) * BigInt(sd);
      }
    } else if (type === "ctts") {
      hasCtts = true;
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated ctts");
      const version = stbl[bodyStart];
      const count = readU32(stbl, bodyStart + 4);
      if (bodyStart + 8 + count * 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated ctts entries");
      for (let i = 0; i < count; i++) {
        const sc = readU32(stbl, bodyStart + 8 + i * 8);
        const offset = version === 0 ? readU32(stbl, bodyStart + 12 + i * 8) : readI32(stbl, bodyStart + 12 + i * 8);
        if (offset < -timescale) {
          throw new MediaValidationError("MP4_INVALID_CTTS", "Negative composition time offset exceeds tolerance");
        }
        cttsTotalSamples += sc;
      }
    } else if (type === "stsz") {
      if (bodyStart + 12 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stsz");
      stszSampleSize = readU32(stbl, bodyStart + 4);
      stszSampleCount = readU32(stbl, bodyStart + 8);
      if (stszSampleSize === 0) {
        if (bodyStart + 12 + stszSampleCount * 4 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stsz table");
        stszSizes = new Array<number>(stszSampleCount);
        for (let i = 0; i < stszSampleCount; i++) {
          stszSizes[i] = readU32(stbl, bodyStart + 12 + i * 4);
        }
      }
    } else if (type === "stsc") {
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stsc");
      const count = readU32(stbl, bodyStart + 4);
      if (bodyStart + 8 + count * 12 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stsc entries");
      let prevChunk = 0;
      for (let i = 0; i < count; i++) {
        const firstChunk = readU32(stbl, bodyStart + 8 + i * 12);
        const samplesPerChunk = readU32(stbl, bodyStart + 12 + i * 12);
        if (firstChunk < 1 || firstChunk <= prevChunk || samplesPerChunk < 1) {
          throw new MediaValidationError("MP4_INVALID_STSC", "Invalid or non-monotonic stsc entry");
        }
        prevChunk = firstChunk;
        stscEntries.push({ firstChunk, samplesPerChunk });
      }
    } else if (type === "stco") {
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stco");
      const count = readU32(stbl, bodyStart + 4);
      if (bodyStart + 8 + count * 4 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated stco offsets");
      for (let i = 0; i < count; i++) {
        chunkOffsets.push(BigInt(readU32(stbl, bodyStart + 8 + i * 4)));
      }
    } else if (type === "co64") {
      if (bodyStart + 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated co64");
      const count = readU32(stbl, bodyStart + 4);
      if (bodyStart + 8 + count * 8 > bodyEnd) throw new MediaValidationError("MP4_TRUNCATED", "Truncated co64 offsets");
      for (let i = 0; i < count; i++) {
        chunkOffsets.push(readU64Big(stbl, bodyStart + 8 + i * 8));
      }
    }
    pos += boxSize;
  }

  if (kind === "vide" && !ALLOWED_MP4_VIDEO_CODECS.has(codec)) {
    throw new MediaValidationError("MP4_UNSUPPORTED_CODEC", `Unsupported MP4 video codec: ${codec}`);
  }
  if (kind === "soun" && !ALLOWED_MP4_AUDIO_CODECS.has(codec)) {
    throw new MediaValidationError("MP4_UNSUPPORTED_CODEC", `Unsupported MP4 audio codec: ${codec}`);
  }
  if (stszSampleCount === 0 || sttsTotalSamples !== stszSampleCount) {
    throw new MediaValidationError("MP4_SAMPLE_MISMATCH", "stts sample count does not match stsz sample count");
  }
  if (hasCtts && cttsTotalSamples !== stszSampleCount) {
    throw new MediaValidationError("MP4_SAMPLE_MISMATCH", "ctts sample count does not match stsz sample count");
  }
  if (chunkOffsets.length === 0 || stscEntries.length === 0) {
    throw new MediaValidationError("MP4_MISSING_CHUNKS", "Missing chunk offset or stsc table");
  }

  // Derive chunk byte intervals [start, end)
  const chunkIntervals: Array<{ start: bigint; end: bigint }> = [];
  let sampleIdx = 0;
  let stscIdx = 0;
  for (let chunkNum = 1; chunkNum <= chunkOffsets.length; chunkNum++) {
    while (stscIdx + 1 < stscEntries.length && stscEntries[stscIdx + 1].firstChunk <= chunkNum) {
      stscIdx += 1;
    }
    const spc = stscEntries[stscIdx].samplesPerChunk;
    if (sampleIdx + spc > stszSampleCount) {
      throw new MediaValidationError("MP4_CHUNK_OVERFLOW", "stsc sample count exceeds stsz sample_count");
    }
    let chunkBytes = 0n;
    if (stszSampleSize > 0) {
      chunkBytes = BigInt(spc) * BigInt(stszSampleSize);
    } else if (stszSizes) {
      for (let j = 0; j < spc; j++) {
        chunkBytes += BigInt(stszSizes[sampleIdx + j]);
      }
    }
    sampleIdx += spc;
    const start = chunkOffsets[chunkNum - 1];
    if (chunkBytes <= 0n) {
      throw new MediaValidationError("MP4_EMPTY_CHUNK", "Chunk byte size must be positive");
    }
    chunkIntervals.push({ start, end: start + chunkBytes });
  }
  if (sampleIdx !== stszSampleCount) {
    throw new MediaValidationError("MP4_SAMPLE_MISMATCH", "Chunk sample total does not equal stsz sample_count");
  }

  const sampleDurationSeconds = Number(sttsTotalDuration) / timescale;
  return { codec, sampleDurationSeconds, chunkIntervals };
}

function parseMp4Trak(
  moov: Uint8Array,
  baseOff: number,
  endOff: number,
  reader: BoundedReader,
  depth: number
): Mp4TrackInfo {
  if (depth > MEDIA_VALIDATOR_LIMITS.MAX_NESTING_DEPTH) {
    throw new MediaValidationError("MP4_DEPTH_EXCEEDED", "MP4 trak nesting depth exceeds limit");
  }
  let width = 0;
  let height = 0;
  let kind: "vide" | "soun" | "other" = "other";
  let timescale = 0;
  let stblRange: { start: number; end: number } | null = null;
  let elstDurationSec: number | null = null;

  const scan = (start: number, end: number, d: number): void => {
    if (d > MEDIA_VALIDATOR_LIMITS.MAX_NESTING_DEPTH) {
      throw new MediaValidationError("MP4_DEPTH_EXCEEDED", "MP4 box nesting depth exceeds limit");
    }
    let p = start;
    while (p + 8 <= end) {
      reader.tickElement();
      const s = readU32(moov, p);
      const t = readFourCC(moov, p + 4);
      if (FORBIDDEN_MP4_BOXES.has(t)) {
        throw new MediaValidationError("MP4_FORBIDDEN_BOX", `Forbidden MP4 box: ${t}`);
      }
      if (s < 8 || p + s > end) throw new MediaValidationError("MP4_INVALID_SIZE", `Malformed ${t} box size`);
      const bs = p + 8;
      const be = p + s;
      if (t === "tkhd") {
        const ver = moov[bs];
        const off = ver === 1 ? bs + 88 : bs + 76;
        if (off + 8 <= be) {
          width = readU32(moov, off) >>> 16;
          height = readU32(moov, off + 4) >>> 16;
        }
      } else if (t === "mdhd") {
        const ver = moov[bs];
        timescale = ver === 1 ? readU32(moov, bs + 20) : readU32(moov, bs + 12);
      } else if (t === "hdlr") {
        if (bs + 12 <= be) {
          const h = readFourCC(moov, bs + 8);
          kind = h === "vide" ? "vide" : h === "soun" ? "soun" : "other";
        }
      } else if (t === "elst") {
        const ver = moov[bs];
        if (bs + 8 > be) throw new MediaValidationError("MP4_TRUNCATED", "Truncated elst");
        const entryCount = readU32(moov, bs + 4);
        const entrySize = ver === 1 ? 20 : 12;
        if (bs + 8 + entryCount * entrySize > be) throw new MediaValidationError("MP4_TRUNCATED", "Truncated elst entries");
        let totalTicks = 0n;
        for (let i = 0; i < entryCount; i++) {
          const eo = bs + 8 + i * entrySize;
          const segDur = ver === 1 ? readU64Big(moov, eo) : BigInt(readU32(moov, eo));
          const mediaTime = ver === 1 ? Number(readU64Big(moov, eo + 8)) : readI32(moov, eo + 4);
          if (mediaTime < -1) {
            throw new MediaValidationError("MP4_INVALID_ELST", "Negative edit list media_time rejected");
          }
          totalTicks += segDur;
        }
        elstDurationSec = Number(totalTicks) / 1000;
      } else if (t === "stbl") {
        stblRange = { start: bs, end: be };
      } else if (t === "mdia" || t === "minf" || t === "edts") {
        scan(bs, be, d + 1);
      }
      p += s;
    }
  };

  scan(baseOff, endOff, depth);
  if (kind === "other") {
    return { kind, codec: "", width: 0, height: 0, timescale: 1, sampleDurationSeconds: 0, chunkIntervals: [] };
  }
  if (timescale <= 0 || !stblRange) {
    throw new MediaValidationError("MP4_MISSING_METADATA", "Missing mdhd timescale or stbl");
  }
  const stbl = parseMp4SampleTable(moov, stblRange.start, stblRange.end, kind, timescale, reader, depth + 1);
  const durationSec = elstDurationSec !== null ? Math.max(stbl.sampleDurationSeconds, elstDurationSec) : stbl.sampleDurationSeconds;
  return {
    kind,
    codec: stbl.codec,
    width,
    height,
    timescale,
    sampleDurationSeconds: durationSec,
    chunkIntervals: stbl.chunkIntervals,
  };
}

export async function validateMp4(rawReader: RangeReader, signal?: AbortSignal): Promise<ValidatedMediaResult> {
  const reader = new BoundedReader(rawReader, signal);
  if (reader.size < 24 || reader.size > MEDIA_VALIDATOR_LIMITS.MAX_VIDEO_BYTES) {
    throw new MediaValidationError("MP4_SIZE_OUT_OF_RANGE", "Video file size outside allowed bounds");
  }

  let pos = 0;
  let sawFtyp = false;
  let moovRange: { start: number; end: number } | null = null;
  let mdatRange: { dataStart: bigint; dataEnd: bigint } | null = null;

  while (pos + 8 <= reader.size) {
    reader.tickElement();
    const hdr = await reader.read(pos, Math.min(pos + 16, reader.size));
    const rawSize = readU32(hdr, 0);
    const type = readFourCC(hdr, 4);
    if (pos === 0 && type !== "ftyp") {
      throw new MediaValidationError("MP4_MISSING_FTYP", "MP4 must begin with ftyp box");
    }
    if (type === "ftyp") sawFtyp = true;
    if (FORBIDDEN_MP4_BOXES.has(type)) {
      throw new MediaValidationError("MP4_FRAGMENTED_OR_ENCRYPTED", `Unsupported fragmented/encrypted MP4 box: ${type}`);
    }

    let headerLen = 8;
    let boxSize = rawSize;
    if (rawSize === 1) {
      if (hdr.byteLength < 16) throw new MediaValidationError("MP4_TRUNCATED", "Truncated 64-bit top-level box");
      const big = readU64Big(hdr, 8);
      if (big > BigInt(reader.size - pos)) throw new MediaValidationError("MP4_INVALID_SIZE", "Top-level box exceeds file size");
      boxSize = Number(big);
      headerLen = 16;
    } else if (rawSize === 0) {
      boxSize = reader.size - pos;
    }
    if (boxSize < headerLen || pos + boxSize > reader.size) {
      throw new MediaValidationError("MP4_INVALID_SIZE", `Malformed top-level ${type} box size`);
    }

    if (type === "moov") {
      if (moovRange) throw new MediaValidationError("MP4_MULTIPLE_MOOV", "Multiple moov boxes rejected");
      if (boxSize > MEDIA_VALIDATOR_LIMITS.MAX_METADATA_BYTES) {
        throw new MediaValidationError("MP4_MOOV_TOO_LARGE", "moov box exceeds 8 MiB metadata cap");
      }
      moovRange = { start: pos + headerLen, end: pos + boxSize };
    } else if (type === "mdat") {
      if (mdatRange) throw new MediaValidationError("MP4_MULTIPLE_MDAT", "Multiple mdat boxes rejected");
      mdatRange = { dataStart: BigInt(pos + headerLen), dataEnd: BigInt(pos + boxSize) };
    }
    pos += boxSize;
  }

  if (!sawFtyp || !moovRange || !mdatRange) {
    throw new MediaValidationError("MP4_INCOMPLETE", "Missing required ftyp, moov, or mdat box");
  }

  const moovBuf = await reader.read(moovRange.start, moovRange.end);
  let mp = 0;
  let mvhdDurationSec = 0;
  const tracks: Mp4TrackInfo[] = [];

  while (mp + 8 <= moovBuf.byteLength) {
    reader.tickElement();
    const s = readU32(moovBuf, mp);
    const t = readFourCC(moovBuf, mp + 4);
    if (FORBIDDEN_MP4_BOXES.has(t)) {
      throw new MediaValidationError("MP4_FRAGMENTED_OR_ENCRYPTED", `Unsupported box inside moov: ${t}`);
    }
    if (s < 8 || mp + s > moovBuf.byteLength) {
      throw new MediaValidationError("MP4_INVALID_SIZE", `Invalid box size inside moov: ${t}`);
    }
    if (t === "mvhd") {
      const bs = mp + 8;
      const ver = moovBuf[bs];
      const ts = ver === 1 ? readU32(moovBuf, bs + 20) : readU32(moovBuf, bs + 12);
      const dur = ver === 1 ? Number(readU64Big(moovBuf, bs + 24)) : readU32(moovBuf, bs + 16);
      if (ts <= 0) throw new MediaValidationError("MP4_INVALID_MVHD", "Invalid mvhd timescale");
      mvhdDurationSec = dur / ts;
    } else if (t === "trak") {
      tracks.push(parseMp4Trak(moovBuf, mp + 8, mp + s, reader, 2));
    }
    mp += s;
  }

  const videoTracks = tracks.filter((t) => t.kind === "vide");
  const audioTracks = tracks.filter((t) => t.kind === "soun");
  if (videoTracks.length !== 1 || audioTracks.length > 1) {
    throw new MediaValidationError("MP4_TRACK_COUNT_INVALID", "MP4 must contain exactly 1 video track and at most 1 audio track");
  }

  const v = videoTracks[0];
  if (v.width < 1 || v.width > MEDIA_VALIDATOR_LIMITS.MAX_WIDTH || v.height < 1 || v.height > MEDIA_VALIDATOR_LIMITS.MAX_HEIGHT) {
    throw new MediaValidationError("MP4_DIMENSIONS_INVALID", "Video dimensions outside allowed range (1..4096)");
  }

  const allIntervals = tracks.flatMap((t) => t.chunkIntervals);
  if (allIntervals.length === 0) {
    throw new MediaValidationError("MP4_NO_MEDIA_CHUNKS", "No media chunks found");
  }
  for (const iv of allIntervals) {
    if (iv.start < mdatRange.dataStart || iv.end > mdatRange.dataEnd || iv.start >= iv.end) {
      throw new MediaValidationError("MP4_CHUNK_OUT_OF_MDAT", "Chunk byte range falls outside mdat payload");
    }
  }
  allIntervals.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0));
  for (let i = 0; i + 1 < allIntervals.length; i++) {
    if (allIntervals[i].end > allIntervals[i + 1].start) {
      throw new MediaValidationError("MP4_OVERLAPPING_CHUNKS", "Overlapping or duplicate chunk byte ranges detected");
    }
  }

  const maxDuration = Math.max(mvhdDurationSec, ...tracks.map((t) => t.sampleDurationSeconds));
  if (!Number.isFinite(maxDuration) || maxDuration <= 0 || maxDuration > MEDIA_VALIDATOR_LIMITS.MAX_DURATION_SECONDS) {
    throw new MediaValidationError("MP4_DURATION_INVALID", `Video duration (${maxDuration}s) exceeds 60s limit or is invalid`);
  }

  const codecInfo = audioTracks.length === 1 ? `${v.codec}/${audioTracks[0].codec}` : v.codec;
  return {
    mimeType: "video/mp4",
    byteSize: reader.size,
    width: v.width,
    height: v.height,
    durationSeconds: Number(maxDuration.toFixed(2)),
    codecInfo,
  };
}

// ============================================================================
// WebM (EBML) Streaming Validator
// ============================================================================

function readVintId(buf: Uint8Array, off: number): { id: number; len: number } {
  if (off >= buf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated EBML ID");
  const first = buf[off];
  let mask = 0x80;
  let len = 1;
  while (len <= 4 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 4 || off + len > buf.byteLength) {
    throw new MediaValidationError("WEBM_INVALID_VINT", "Invalid EBML element ID");
  }
  let id = 0;
  for (let i = 0; i < len; i++) {
    id = id * 256 + buf[off + i];
  }
  return { id, len };
}

function readVintSize(buf: Uint8Array, off: number, allowUnknown = false): { size: number; len: number; unknown: boolean } {
  if (off >= buf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated EBML size");
  const first = buf[off];
  let mask = 0x80;
  let len = 1;
  while (len <= 8 && (first & mask) === 0) {
    mask >>= 1;
    len += 1;
  }
  if (len > 8 || off + len > buf.byteLength) {
    throw new MediaValidationError("WEBM_INVALID_VINT", "Invalid EBML VINT size");
  }
  let val = BigInt(first & ~mask);
  let allOnes = val === BigInt((1 << (8 - len)) - 1);
  for (let i = 1; i < len; i++) {
    val = (val << 8n) | BigInt(buf[off + i]);
    if (buf[off + i] !== 0xff) allOnes = false;
  }
  if (allOnes) {
    if (!allowUnknown) throw new MediaValidationError("WEBM_UNKNOWN_SIZE", "Unexpected unknown-size EBML element");
    return { size: -1, len, unknown: true };
  }
  if (val > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MediaValidationError("WEBM_SIZE_OVERFLOW", "EBML size overflow");
  }
  return { size: Number(val), len, unknown: false };
}

function readEbmlUint(buf: Uint8Array, start: number, end: number): number {
  if (end - start > 6) throw new MediaValidationError("WEBM_UINT_OVERFLOW", "EBML uint exceeds safe integer");
  let v = 0;
  for (let i = start; i < end; i++) v = v * 256 + buf[i];
  return v;
}

function readEbmlFloat(buf: Uint8Array, start: number, end: number): number {
  const len = end - start;
  const view = new DataView(buf.buffer, buf.byteOffset + start, len);
  if (len === 4) return view.getFloat32(0, false);
  if (len === 8) return view.getFloat64(0, false);
  throw new MediaValidationError("WEBM_INVALID_FLOAT", "Invalid EBML float length");
}

const ALLOWED_WEBM_VIDEO_CODECS = new Set(["V_VP8", "V_VP9", "V_AV1"]);
const ALLOWED_WEBM_AUDIO_CODECS = new Set(["A_OPUS", "A_VORBIS"]);
const WEBM_SEGMENT_CHILD_IDS = new Set([
  0x114d9b74, // SeekHead
  0x1549a966, // Info
  0x1654ae6b, // Tracks
  0x1043a770, // Chapters
  0x1f43b675, // Cluster
  0x1c53bb6b, // Cues
  0x1941a469, // Attachments
  0x1254c367, // Tags
]);

interface WebmTrack {
  trackNumber: number;
  trackType: number;
  codecId: string;
  defaultDurationNs: number;
  width: number;
  height: number;
}

function parseWebmBlock(
  blockBuf: Uint8Array,
  clusterTs: number,
  tracksByNum: Map<number, WebmTrack>,
  videoTrackNum: number,
  timestampScaleNs: number,
  blockDurationTicks: number | null
): { isVideo: boolean; frameCount: number; maxEndMs: number } {
  const tn = readVintSize(blockBuf, 0, false);
  const hdrEnd = tn.len + 3;
  if (hdrEnd > blockBuf.byteLength) {
    throw new MediaValidationError("WEBM_TRUNCATED_BLOCK", "Truncated WebM Block header");
  }
  const track = tracksByNum.get(tn.size);
  if (!track) {
    throw new MediaValidationError("WEBM_UNKNOWN_TRACK", `Block references unknown track ${tn.size}`);
  }
  const relTs = (blockBuf[tn.len] << 24 >> 16) | blockBuf[tn.len + 1];
  const blockTsTicks = clusterTs + relTs;
  if (blockTsTicks < 0) {
    throw new MediaValidationError("WEBM_NEGATIVE_TIMESTAMP", "Negative WebM Block timestamp rejected");
  }

  const flags = blockBuf[tn.len + 2];
  const lacing = (flags >> 1) & 0x03;
  let pos = hdrEnd;
  let frameCount = 1;

  if (lacing !== 0) {
    if (pos >= blockBuf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED_LACING", "Missing lacing count");
    frameCount = blockBuf[pos] + 1;
    pos += 1;
    const payloadTotal = blockBuf.byteLength - pos;

    if (lacing === 1) {
      // Xiph lacing
      let sum = 0;
      for (let i = 0; i < frameCount - 1; i++) {
        let fsize = 0;
        while (true) {
          if (pos >= blockBuf.byteLength) throw new MediaValidationError("WEBM_MALFORMED_LACING", "Truncated Xiph lacing");
          const b = blockBuf[pos++];
          fsize += b;
          if (b < 255) break;
        }
        sum += fsize;
      }
      if (sum > blockBuf.byteLength - pos) {
        throw new MediaValidationError("WEBM_MALFORMED_LACING", "Xiph laced frame sizes exceed payload");
      }
    } else if (lacing === 2) {
      // Fixed-size lacing
      if (payloadTotal % frameCount !== 0) {
        throw new MediaValidationError("WEBM_MALFORMED_LACING", "Fixed-size lacing payload not divisible by frame count");
      }
    } else if (lacing === 3) {
      // EBML lacing
      const first = readVintSize(blockBuf, pos, false);
      pos += first.len;
      let prevSize = first.size;
      let sum = prevSize;
      for (let i = 1; i < frameCount - 1; i++) {
        const deltaRaw = readVintSize(blockBuf, pos, false);
        pos += deltaRaw.len;
        const bias = (1 << (7 * deltaRaw.len - 1)) - 1;
        const delta = deltaRaw.size - bias;
        const nextSize = prevSize + delta;
        if (nextSize < 0) throw new MediaValidationError("WEBM_MALFORMED_LACING", "Negative EBML laced frame size");
        prevSize = nextSize;
        sum += nextSize;
      }
      if (sum > blockBuf.byteLength - pos) {
        throw new MediaValidationError("WEBM_MALFORMED_LACING", "EBML laced frame sizes exceed payload");
      }
    }
  }

  const blockStartMs = (blockTsTicks * timestampScaleNs) / 1_000_000;
  let blockEndMs = blockStartMs;
  if (blockDurationTicks !== null && blockDurationTicks > 0) {
    blockEndMs = ((blockTsTicks + blockDurationTicks) * timestampScaleNs) / 1_000_000;
  } else if (track.defaultDurationNs > 0) {
    blockEndMs = blockStartMs + (frameCount * track.defaultDurationNs) / 1_000_000;
  }
  return { isVideo: tn.size === videoTrackNum, frameCount, maxEndMs: blockEndMs };
}

export async function validateWebm(rawReader: RangeReader, signal?: AbortSignal): Promise<ValidatedMediaResult> {
  const reader = new BoundedReader(rawReader, signal);
  if (reader.size < 32 || reader.size > MEDIA_VALIDATOR_LIMITS.MAX_VIDEO_BYTES) {
    throw new MediaValidationError("WEBM_SIZE_OUT_OF_RANGE", "Video file size outside allowed bounds");
  }

  const headerProbe = await reader.read(0, Math.min(4096, reader.size));
  const ebmlId = readVintId(headerProbe, 0);
  if (ebmlId.id !== 0x1a45dfa3) {
    throw new MediaValidationError("WEBM_MISSING_EBML", "File does not start with EBML header");
  }
  const ebmlSize = readVintSize(headerProbe, ebmlId.len, false);
  const ebmlEnd = ebmlId.len + ebmlSize.len + ebmlSize.size;
  if (ebmlEnd > headerProbe.byteLength) {
    throw new MediaValidationError("WEBM_TRUNCATED", "Truncated EBML header");
  }

  let docType = "";
  let hp = ebmlId.len + ebmlSize.len;
  while (hp < ebmlEnd) {
    reader.tickElement();
    const cid = readVintId(headerProbe, hp);
    const csz = readVintSize(headerProbe, hp + cid.len, false);
    const cs = hp + cid.len + csz.len;
    const ce = cs + csz.size;
    if (ce > ebmlEnd) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated EBML child");
    if (cid.id === 0x4282) {
      docType = new TextDecoder().decode(headerProbe.subarray(cs, ce)).replace(/\0+$/, "");
    }
    hp = ce;
  }
  if (docType !== "webm") {
    throw new MediaValidationError("WEBM_INVALID_DOCTYPE", `Expected EBML DocType 'webm', got '${docType}'`);
  }

  const segId = readVintId(headerProbe, ebmlEnd);
  if (segId.id !== 0x18538067) {
    throw new MediaValidationError("WEBM_MISSING_SEGMENT", "Missing WebM Segment element");
  }
  const segSize = readVintSize(headerProbe, ebmlEnd + segId.len, true);
  const segStart = ebmlEnd + segId.len + segSize.len;
  const segEnd = segSize.unknown ? reader.size : Math.min(reader.size, segStart + segSize.size);

  let timestampScaleNs = 1_000_000;
  let infoDurationTicks = 0;
  const tracks: WebmTrack[] = [];
  let clusterCount = 0;
  let totalVideoFrames = 0;
  let maxPresentationEndMs = 0;

  let pos = segStart;
  while (pos + 2 < segEnd) {
    reader.tickElement();
    const peek = await reader.read(pos, Math.min(pos + 16, segEnd));
    const eid = readVintId(peek, 0);
    const esz = readVintSize(peek, eid.len, true);
    const bodyStart = pos + eid.len + esz.len;
    const bodyEnd = esz.unknown ? segEnd : bodyStart + esz.size;
    if (bodyEnd > segEnd) {
      throw new MediaValidationError("WEBM_TRUNCATED_ELEMENT", "Segment child extends past Segment end");
    }

    if (eid.id === 0x1549a966) {
      // Info
      if (bodyEnd - bodyStart > MEDIA_VALIDATOR_LIMITS.MAX_METADATA_BYTES) {
        throw new MediaValidationError("WEBM_INFO_TOO_LARGE", "Info element exceeds metadata cap");
      }
      const infoBuf = await reader.read(bodyStart, bodyEnd);
      let ip = 0;
      while (ip < infoBuf.byteLength) {
        reader.tickElement();
        const cid = readVintId(infoBuf, ip);
        const csz = readVintSize(infoBuf, ip + cid.len, false);
        const cs = ip + cid.len + csz.len;
        const ce = cs + csz.size;
        if (ce > infoBuf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated Info child");
        if (cid.id === 0x2ad7b1) timestampScaleNs = readEbmlUint(infoBuf, cs, ce);
        if (cid.id === 0x4489) infoDurationTicks = readEbmlFloat(infoBuf, cs, ce);
        ip = ce;
      }
    } else if (eid.id === 0x1654ae6b) {
      // Tracks
      if (bodyEnd - bodyStart > MEDIA_VALIDATOR_LIMITS.MAX_METADATA_BYTES) {
        throw new MediaValidationError("WEBM_TRACKS_TOO_LARGE", "Tracks element exceeds metadata cap");
      }
      const tracksBuf = await reader.read(bodyStart, bodyEnd);
      let tp = 0;
      while (tp < tracksBuf.byteLength) {
        reader.tickElement();
        const tid = readVintId(tracksBuf, tp);
        const tsz = readVintSize(tracksBuf, tp + tid.len, false);
        const ts = tp + tid.len + tsz.len;
        const te = ts + tsz.size;
        if (te > tracksBuf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated TrackEntry");
        if (tid.id === 0xae) {
          const track: WebmTrack = { trackNumber: 0, trackType: 0, codecId: "", defaultDurationNs: 0, width: 0, height: 0 };
          let ep = ts;
          while (ep < te) {
            reader.tickElement();
            const fid = readVintId(tracksBuf, ep);
            const fsz = readVintSize(tracksBuf, ep + fid.len, false);
            const fs = ep + fid.len + fsz.len;
            const fe = fs + fsz.size;
            if (fe > te) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated TrackEntry field");
            if (fid.id === 0x6d80) {
              throw new MediaValidationError("WEBM_ENCRYPTED", "Encrypted WebM ContentEncodings rejected");
            } else if (fid.id === 0xd7) track.trackNumber = readEbmlUint(tracksBuf, fs, fe);
            else if (fid.id === 0x83) track.trackType = readEbmlUint(tracksBuf, fs, fe);
            else if (fid.id === 0x86) track.codecId = new TextDecoder().decode(tracksBuf.subarray(fs, fe)).replace(/\0+$/, "");
            else if (fid.id === 0x23e383) track.defaultDurationNs = readEbmlUint(tracksBuf, fs, fe);
            else if (fid.id === 0xe0) {
              let vp = fs;
              while (vp < fe) {
                reader.tickElement();
                const vid = readVintId(tracksBuf, vp);
                const vsz = readVintSize(tracksBuf, vp + vid.len, false);
                const vs = vp + vid.len + vsz.len;
                const ve = vs + vsz.size;
                if (ve > fe) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated Video dimensions");
                if (vid.id === 0xb0) track.width = readEbmlUint(tracksBuf, vs, ve);
                if (vid.id === 0xba) track.height = readEbmlUint(tracksBuf, vs, ve);
                vp = ve;
              }
            }
            ep = fe;
          }
          tracks.push(track);
        }
        tp = te;
      }
    } else if (eid.id === 0x1f43b675) {
      // Cluster
      clusterCount += 1;
      if (clusterCount > MEDIA_VALIDATOR_LIMITS.MAX_WEBM_CLUSTERS) {
        throw new MediaValidationError("WEBM_CLUSTER_LIMIT_EXCEEDED", "WebM cluster count exceeds 10,000 limit");
      }
      const videoTracks = tracks.filter((t) => t.trackType === 1);
      const audioTracks = tracks.filter((t) => t.trackType === 2);
      if (videoTracks.length !== 1 || audioTracks.length > 1) {
        throw new MediaValidationError("WEBM_TRACK_COUNT_INVALID", "WebM must contain 1 video track and at most 1 audio track");
      }
      const tracksByNum = new Map<number, WebmTrack>(tracks.map((t) => [t.trackNumber, t]));
      let clusterTs = 0;

      const handleClusterChild = (cidId: number, childBuf: Uint8Array) => {
        if (cidId === 0xe7) {
          clusterTs = readEbmlUint(childBuf, 0, childBuf.byteLength);
        } else if (cidId === 0xa3) {
          const parsed = parseWebmBlock(
            childBuf,
            clusterTs,
            tracksByNum,
            videoTracks[0].trackNumber,
            timestampScaleNs,
            null
          );
          if (parsed.isVideo) {
            totalVideoFrames += parsed.frameCount;
            if (totalVideoFrames > MEDIA_VALIDATOR_LIMITS.MAX_WEBM_FRAMES) {
              throw new MediaValidationError("WEBM_FRAME_LIMIT_EXCEEDED", "WebM frame count exceeds 10,000 limit");
            }
          }
          if (parsed.maxEndMs > maxPresentationEndMs) maxPresentationEndMs = parsed.maxEndMs;
        } else if (cidId === 0xa0) {
          let gp = 0;
          let blockBytes: Uint8Array | null = null;
          let blockDuration: number | null = null;
          while (gp < childBuf.byteLength) {
            reader.tickElement();
            const gid = readVintId(childBuf, gp);
            const gsz = readVintSize(childBuf, gp + gid.len, false);
            const gs = gp + gid.len + gsz.len;
            const ge = gs + gsz.size;
            if (ge > childBuf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated BlockGroup child");
            if (gid.id === 0xa1) blockBytes = childBuf.subarray(gs, ge);
            if (gid.id === 0x9b) blockDuration = readEbmlUint(childBuf, gs, ge);
            gp = ge;
          }
          if (blockBytes) {
            const parsed = parseWebmBlock(
              blockBytes,
              clusterTs,
              tracksByNum,
              videoTracks[0].trackNumber,
              timestampScaleNs,
              blockDuration
            );
            if (parsed.isVideo) {
              totalVideoFrames += parsed.frameCount;
              if (totalVideoFrames > MEDIA_VALIDATOR_LIMITS.MAX_WEBM_FRAMES) {
                throw new MediaValidationError("WEBM_FRAME_LIMIT_EXCEEDED", "WebM frame count exceeds 10,000 limit");
              }
            }
            if (parsed.maxEndMs > maxPresentationEndMs) maxPresentationEndMs = parsed.maxEndMs;
          }
        }
      };

      if (!esz.unknown) {
        const clusterBuf = await reader.read(bodyStart, bodyEnd);
        let cp = 0;
        while (cp < clusterBuf.byteLength) {
          reader.tickElement();
          const cid = readVintId(clusterBuf, cp);
          const csz = readVintSize(clusterBuf, cp + cid.len, false);
          const cs = cp + cid.len + csz.len;
          const ce = cs + csz.size;
          if (ce > clusterBuf.byteLength) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated Cluster child");
          handleClusterChild(cid.id, clusterBuf.subarray(cs, ce));
          cp = ce;
        }
      } else {
        // Unknown-size Cluster (e.g., Chromium MediaRecorder streaming WebM):
        // parse children sequentially until the next top-level Segment child ID or segEnd.
        let cp = bodyStart;
        while (cp + 2 < segEnd) {
          reader.tickElement();
          const cPeek = await reader.read(cp, Math.min(cp + 16, segEnd));
          const cid = readVintId(cPeek, 0);
          if (WEBM_SEGMENT_CHILD_IDS.has(cid.id)) {
            break;
          }
          const csz = readVintSize(cPeek, cid.len, false);
          const cs = cp + cid.len + csz.len;
          const ce = cs + csz.size;
          if (ce > segEnd) throw new MediaValidationError("WEBM_TRUNCATED", "Truncated Cluster child");
          if (cid.id === 0xe7 || cid.id === 0xa3 || cid.id === 0xa0) {
            const childBuf = await reader.read(cs, ce);
            handleClusterChild(cid.id, childBuf);
          }
          cp = ce;
        }
        pos = cp;
        continue;
      }
    }
    pos = bodyEnd;
  }

  const videoTracks = tracks.filter((t) => t.trackType === 1);
  const audioTracks = tracks.filter((t) => t.trackType === 2);
  if (videoTracks.length !== 1 || audioTracks.length > 1) {
    throw new MediaValidationError("WEBM_TRACK_COUNT_INVALID", "WebM must contain exactly 1 video track and at most 1 audio track");
  }
  const v = videoTracks[0];
  if (!ALLOWED_WEBM_VIDEO_CODECS.has(v.codecId)) {
    throw new MediaValidationError("WEBM_UNSUPPORTED_CODEC", `Unsupported WebM video codec: ${v.codecId}`);
  }
  if (audioTracks.length === 1 && !ALLOWED_WEBM_AUDIO_CODECS.has(audioTracks[0].codecId)) {
    throw new MediaValidationError("WEBM_UNSUPPORTED_CODEC", `Unsupported WebM audio codec: ${audioTracks[0].codecId}`);
  }
  if (v.width < 1 || v.width > MEDIA_VALIDATOR_LIMITS.MAX_WIDTH || v.height < 1 || v.height > MEDIA_VALIDATOR_LIMITS.MAX_HEIGHT) {
    throw new MediaValidationError("WEBM_DIMENSIONS_INVALID", "WebM video dimensions outside 1..4096");
  }
  if (totalVideoFrames < 1) {
    throw new MediaValidationError("WEBM_NO_FRAMES", "WebM contains zero video frames");
  }

  const infoDurationMs = (infoDurationTicks * timestampScaleNs) / 1_000_000;
  const durationSeconds = Math.max(maxPresentationEndMs, infoDurationMs) / 1000;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > MEDIA_VALIDATOR_LIMITS.MAX_DURATION_SECONDS) {
    throw new MediaValidationError("WEBM_DURATION_INVALID", `WebM duration (${durationSeconds}s) exceeds 60s limit or is invalid`);
  }

  const codecInfo = audioTracks.length === 1 ? `${v.codecId}/${audioTracks[0].codecId}` : v.codecId;
  return {
    mimeType: "video/webm",
    byteSize: reader.size,
    width: v.width,
    height: v.height,
    durationSeconds: Number(durationSeconds.toFixed(2)),
    codecInfo,
  };
}

export async function validateVideoMedia(
  reader: RangeReader,
  expectedMimeType: "video/mp4" | "video/webm"
): Promise<ValidatedMediaResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MEDIA_VALIDATOR_LIMITS.ABORT_TIMEOUT_MS);
  try {
    if (expectedMimeType === "video/mp4") {
      return await validateMp4(reader, controller.signal);
    }
    return await validateWebm(reader, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
