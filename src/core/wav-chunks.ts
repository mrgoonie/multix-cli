/**
 * One RIFF/WAVE chunk walker for every caller that reads a WAV header: provider
 * output checks, PCM extraction and `media inspect`. Runtime-neutral (no
 * `node:*` imports): the Worker bundles provider clients that use it.
 *
 * It holds the single rule for a `data` size that is not a length (a streamed
 * or piped WAV's placeholder) and for when a WAV counts as truncated. Callers
 * decide what to do about either (warn, refuse, or read what is present).
 */

/** Random access to a WAV's bytes; `read` returns null when the range is not available. */
export interface WavByteSource {
  /** Total length of the file or body, which may exceed what `read` can reach. */
  size: number;
  read(offset: number, length: number): Uint8Array | null;
}

export type WavContainer = "RIFF" | "RIFX" | "RF64";

export interface WavFormat {
  /** Format code; for WAVE_FORMAT_EXTENSIBLE the SubFormat's code, null for a non-standard GUID. */
  format_tag: number | null;
  channels: number;
  sample_rate: number;
  byte_rate: number;
  block_align: number;
  bits_per_sample: number;
}

export interface WavData {
  /** Byte offset of the first sample. */
  offset: number;
  /** Sample bytes the header declares; null when the size is a placeholder. */
  declared_bytes: number | null;
  /** The `data` size is a placeholder written when the length was unknown. */
  placeholder: boolean;
  /** Sample bytes present after the chunk header, capped at the declared size. */
  present_bytes: number;
  /**
   * Fewer bytes are present than declared, and the RIFF size agrees that the
   * file is short (a writer that miscounts only the `data` size is not truncated).
   */
  truncated: boolean;
}

export interface WavLayout {
  container: WavContainer;
  /** The `fmt ` chunk, when it was found before `data`. */
  format: WavFormat | null;
  /** Sample frames from the `fact` chunk; null when absent or a placeholder. */
  fact_samples: number | null;
  /** The `data` chunk; null when it was not reached. */
  data: WavData | null;
}

/** Chunk headers walked before giving up on finding `data`. */
const MAX_CHUNKS = 64;

/**
 * 32-bit sizes a writer puts in the header when it does not know the length (a piped or
 * streamed WAV): 0, 0xFFFFFFFF (ffmpeg), 0x7FFFF000 (SoX, some streaming servers),
 * 0x7FFF0000 (GStreamer wavenc), 0x80000000 and 0x7FFFFF00 (arecord). Only these exact
 * values: a RIFF WAV of 2-4 GiB is real.
 */
const PLACEHOLDER_SIZES = new Set([0, 0xffffffff, 0x7ffff000, 0x7fff0000, 0x80000000, 0x7fffff00]);

/** Whether a 32-bit RIFF/`data`/`fact` size is a placeholder rather than a length. */
export function isWavPlaceholderSize(size: number): boolean {
  return PLACEHOLDER_SIZES.has(size);
}

const WAVE_FORMAT_EXTENSIBLE = 0xfffe;
/**
 * WAVE_FORMAT_EXTENSIBLE keeps the real format code in the first two bytes of its SubFormat
 * GUID; the other 14 are the KSDATAFORMAT base. The GUID is little-endian even in RIFX.
 */
const KSDATAFORMAT_BASE = [
  0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
];

function tag(buf: Uint8Array, at: number): string {
  return String.fromCharCode(...buf.subarray(at, at + 4));
}

/** Which RIFF container the first 12 bytes name, when they name a WAVE. */
export function wavContainer(head: Uint8Array): WavContainer | null {
  if (head.length < 12 || tag(head, 8) !== "WAVE") return null;
  const magic = tag(head, 0);
  return magic === "RIFF" || magic === "RIFX" || magic === "RF64" ? magic : null;
}

/** A byte source over bytes in memory; `size` defaults to their length. */
export function wavBytesSource(buf: Uint8Array, size = buf.length): WavByteSource {
  return {
    size,
    read: (offset, length) =>
      offset + length <= buf.length ? buf.subarray(offset, offset + length) : null,
  };
}

/**
 * Walk the chunks of a RIFF, RIFX or RF64 WAVE up to its `data` chunk. Null when
 * the bytes are not a WAVE.
 */
export function readWavLayout(src: WavByteSource): WavLayout | null {
  const head = src.read(0, 12);
  if (!head) return null;
  const container = wavContainer(head);
  if (!container) return null;
  const be = container === "RIFX";
  const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u32 = (b: Uint8Array, at: number) => dv(b).getUint32(at, !be);
  const u16 = (b: Uint8Array, at: number) => dv(b).getUint16(at, !be);
  const known = (n: number) => (isWavPlaceholderSize(n) ? null : n);

  const layout: WavLayout = { container, format: null, fact_samples: null, data: null };
  let riffSize = container === "RF64" ? null : known(u32(head, 4));
  let ds64DataSize: number | null = null;
  let offset = 12;
  for (let i = 0; i < MAX_CHUNKS; i++) {
    const header = src.read(offset, 8);
    if (!header) break;
    const id = tag(header, 0);
    const chunkSize = u32(header, 4);
    if (id === "ds64" && container === "RF64" && chunkSize >= 16) {
      // RF64 keeps its 64-bit sizes in ds64: riffSize, then dataSize.
      const body = src.read(offset + 8, 16);
      if (!body) break;
      // The 32-bit placeholders are real lengths here; only 0 and out-of-range sizes are not.
      const size64 = (n: bigint) =>
        n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
      riffSize = size64(dv(body).getBigUint64(0, true));
      ds64DataSize = size64(dv(body).getBigUint64(8, true));
    }
    if (id === "fmt " && chunkSize >= 16) {
      const body = src.read(offset + 8, Math.min(chunkSize, 40)) ?? src.read(offset + 8, 16);
      if (body) {
        let formatTag: number | null = u16(body, 0);
        if (formatTag === WAVE_FORMAT_EXTENSIBLE) {
          formatTag =
            body.length >= 40 && KSDATAFORMAT_BASE.every((b, j) => body[26 + j] === b)
              ? dv(body).getUint16(24, true)
              : null;
        }
        layout.format = {
          format_tag: formatTag,
          channels: u16(body, 2),
          sample_rate: u32(body, 4),
          byte_rate: u32(body, 8),
          block_align: u16(body, 12),
          bits_per_sample: u16(body, 14),
        };
      }
    }
    if (id === "fact" && chunkSize >= 4) {
      const body = src.read(offset + 8, 4);
      if (body) layout.fact_samples = known(u32(body, 0));
    }
    if (id === "data") {
      const declared =
        container === "RF64" && chunkSize === 0xffffffff ? ds64DataSize : known(chunkSize);
      const start = offset + 8;
      const present = Math.max(0, src.size - start);
      layout.data = {
        offset: start,
        declared_bytes: declared,
        placeholder: declared === null,
        // Chunks after `data` (LIST, id3) are not sample bytes.
        present_bytes: declared === null ? present : Math.min(present, declared),
        truncated:
          declared !== null && present < declared && (riffSize === null || riffSize + 8 > src.size),
      };
      return layout;
    }
    // Chunks are padded to an even length.
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return layout;
}

/** Wrap 16-bit little-endian pcm in a RIFF/WAVE header. */
export function pcmToWav(pcm: Uint8Array, sampleRate: number, channels: number): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  const blockAlign = channels * 2;
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  const out = new Uint8Array(44 + pcm.byteLength);
  out.set(new Uint8Array(header), 0);
  out.set(pcm, 44);
  return out;
}
