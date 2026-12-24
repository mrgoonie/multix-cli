/**
 * A stored file, or the part of it a browser asked for, as an answer of this
 * server itself. The headers keep a browser from treating the bytes as
 * anything but the given type or running them, whatever the file contains.
 */

import { type ByteRange, byteRange } from "../library/preview-types.js";
import { storedBody } from "./stored-body.js";

const FILE_HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'none'; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "accept-ranges": "bytes",
};

export interface StoredFile {
  /** One of the types of library/preview-types.ts, or `application/octet-stream` to only save it. */
  type: string;
  bytes: number;
  /** Most bytes to pass on when the bucket does not say how many it sends. */
  limit: number;
  /** `inline`, or `attachment` with a name. */
  disposition: string;
  cacheControl: string;
  /** The bytes from the bucket. Not called for a HEAD request. */
  read(range: ByteRange | undefined): Promise<Response>;
}

export async function storedFileResponse(request: Request, file: StoredFile): Promise<Response> {
  const headers = new Headers({
    ...FILE_HEADERS,
    "content-type": file.type,
    "content-disposition": file.disposition,
    "cache-control": file.cacheControl,
  });
  if (request.method === "HEAD") return new Response(null, { headers });
  const range = byteRange(request.headers.get("range"), file.bytes);
  if (range === null) {
    headers.set("content-range", `bytes */${file.bytes}`);
    headers.set("cache-control", "no-store");
    return new Response(null, { status: 416, headers });
  }
  const body = await file.read(range);
  // A bucket may ignore the range and send everything, which is a valid answer too.
  if (range === undefined || body.status !== 206) {
    const { stream, length } = await storedBody(body, file.limit);
    if (length !== null) headers.set("content-length", String(length));
    return new Response(stream, { headers });
  }
  const part = partSent(body.headers.get("content-range"), range, file.bytes);
  const { stream, length } = await storedBody(body, part.size);
  if (length !== null) headers.set("content-length", String(length));
  headers.set("content-range", part.header);
  return new Response(stream, { status: 206, headers });
}

/** Which part the bucket says it sends: the one asked for, or less when its object is shorter. */
function partSent(
  header: string | null,
  range: ByteRange,
  total: number,
): { header: string; size: number } {
  const said = /^bytes (\d{1,15})-(\d{1,15})\/\d{1,15}$/.exec(header ?? "");
  const end = said ? Number(said[2]) : range.end;
  if (said && Number(said[1]) === range.start && end >= range.start && end <= range.end) {
    return { header: said[0], size: end - range.start + 1 };
  }
  return {
    header: `bytes ${range.start}-${range.end}/${total}`,
    size: range.end - range.start + 1,
  };
}
