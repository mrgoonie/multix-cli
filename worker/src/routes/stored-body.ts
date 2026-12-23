/**
 * The body of an object from the account's own bucket, made safe to pass on.
 * The bucket decides what it sends, so the size in the index is never
 * promised to the browser: only a length the bucket's own answer was framed
 * with is, and an answer without one is cut off at the limit.
 */

import { LibraryError } from "../library/library-errors.js";

export interface StoredBody {
  stream: ReadableStream<Uint8Array> | null;
  /** The exact length to announce; null when it is not known. */
  length: number | null;
}

/** Fails the stream after `limit` bytes, so a cut-off file never looks complete. */
function atMost(stream: ReadableStream<Uint8Array>, limit: number): ReadableStream<Uint8Array> {
  let seen = 0;
  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) controller.error(new Error("The stored file is larger than allowed"));
        else controller.enqueue(chunk);
      },
    }),
  );
}

export async function storedBody(answer: Response, limit: number): Promise<StoredBody> {
  const { body: stream, headers } = answer;
  const declared = headers.get("content-length") ?? "";
  // A compressed object is unpacked on the way, so its stored length is not the one sent.
  const known = /^\d{1,15}$/.test(declared) && !headers.has("content-encoding");
  if (known && Number(declared) > limit) {
    await stream?.cancel();
    throw new LibraryError("storage_error", "The stored file is not the size it was");
  }
  if (known || !stream) return { stream, length: known ? Number(declared) : null };
  return { stream: Number.isFinite(limit) ? atMost(stream, limit) : stream, length: null };
}
