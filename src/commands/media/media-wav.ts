/**
 * The length a WAV file's header declares for its sample data, compared with
 * the bytes the file actually holds. ffprobe sizes a WAV from the bytes that
 * are present, so a file cut on a sample boundary decodes cleanly and only its
 * `data` chunk header still says how long it should be.
 */

import fs from "node:fs";
import { type WavByteSource, readWavLayout, wavContainer } from "../../core/wav-chunks.js";

export interface WavDataLength {
  /** Sample bytes the `data` chunk header declares. */
  declared_bytes: number;
  /** Sample bytes the file holds after the chunk header, up to the declared size. */
  present_bytes: number;
  truncated: boolean;
  /**
   * Seconds the header declares: the `fact` sample count over the sample rate, or for PCM
   * and float the declared bytes over the byte rate. Null when the header does not say.
   */
  declared_duration_s: number | null;
}

/** WAVE_FORMAT_PCM and WAVE_FORMAT_IEEE_FLOAT: a constant byte rate. */
const CONSTANT_RATE_FORMATS = new Set([1, 3]);

/** Whether a file's first bytes name a RIFF, RIFX or RF64 WAVE. */
export function looksLikeWave(head: Buffer): boolean {
  return wavContainer(head) !== null;
}

/**
 * Reads the declared `data` length of a RIFF, RIFX or RF64 WAVE file. Null when
 * the file is not a WAVE, the header declares no length (a placeholder size), or
 * `data` is not found. The placeholder and truncation rules live in
 * `core/wav-chunks.ts`, shared with the provider output checks.
 */
export async function readWavDataLength(file: string): Promise<WavDataLength | null> {
  const fh = await fs.promises.open(file, "r");
  try {
    const { size } = await fh.stat();
    const source: WavByteSource = {
      size,
      read: (offset, length) => {
        if (offset + length > size) return null;
        const buf = Buffer.alloc(length);
        return fs.readSync(fh.fd, buf, 0, length, offset) === length ? buf : null;
      },
    };
    const layout = readWavLayout(source);
    const data = layout?.data;
    if (!layout || !data || data.declared_bytes === null) return null;
    const declared = data.declared_bytes;
    const fmt = layout.format;
    const seconds =
      layout.fact_samples !== null && fmt && fmt.sample_rate > 0
        ? layout.fact_samples / fmt.sample_rate
        : fmt?.format_tag != null && CONSTANT_RATE_FORMATS.has(fmt.format_tag) && fmt.byte_rate > 0
          ? declared / fmt.byte_rate
          : null;
    return {
      declared_bytes: declared,
      present_bytes: data.present_bytes,
      truncated: data.truncated,
      declared_duration_s: seconds === null ? null : Math.round(seconds * 1e6) / 1e6,
    };
  } finally {
    await fh.close();
  }
}
