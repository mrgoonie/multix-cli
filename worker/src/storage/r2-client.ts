/**
 * Minimal S3 API client for Cloudflare R2 and any other S3-compatible
 * service, signed with aws4fetch (SigV4).
 *
 * Runtime-neutral: no `node:*` imports and fetch is injected, so the same
 * module runs in the Worker (dashboard credential check, presigned links) and
 * in Node 20+. The target is either an R2 account id (path-style URLs on
 * `https://<accountId>.r2.cloudflarestorage.com/<bucket>/<key>`, region
 * `auto`) or a custom https endpoint with its region and path-style
 * (`https://<host>/<bucket>/<key>`) or virtual-hosted
 * (`https://<bucket>.<host>/<key>`) addressing.
 *
 * Errors carry the HTTP status and the S3 error code only, never the request
 * URL (presigned or not), headers or credentials.
 */

import { AwsV4Signer } from "aws4fetch";
import type { FetchLike } from "../../../src/core/fetch-json.js";
import { assertPublicHttpsUrl } from "../url-guard.js";

/** Longest lifetime R2 accepts for a presigned URL (7 days). */
export const MAX_PRESIGN_SECONDS = 604_800;
/** Longest object key R2 accepts, in UTF-8 bytes. */
export const MAX_KEY_BYTES = 1024;

export const ACCOUNT_ID_RE = /^[0-9a-f]{32}$/;
/** R2 bucket names: 3–63 chars of lower-case letters, digits and hyphens, not starting or ending with a hyphen. */
export const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** Bucket names on a custom endpoint with path-style addressing may also contain dots (S3 rules). */
export const DOTTED_BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
/** Signing region: lower-case letters, digits and hyphens (`auto` for R2, `us-east-1` style elsewhere). */
export const REGION_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Region used for a custom endpoint when none is given (what most S3-compatible services accept). */
export const DEFAULT_S3_REGION = "us-east-1";

export type S3Addressing = "path" | "virtual";

/** Where the bucket lives: an R2 account id, or a custom S3-compatible endpoint. Exactly one of the two. */
export interface StorageTarget {
  /** Cloudflare account id (32 lower-case hex characters); selects R2. */
  accountId?: string;
  /** https origin of an S3-compatible API, e.g. `https://s3.eu-central-1.amazonaws.com`. */
  endpoint?: string;
  /** Signing region; `auto` for R2, DEFAULT_S3_REGION for a custom endpoint when unset. */
  region?: string;
  /** Path-style (default) or virtual-hosted bucket URLs. R2 always uses path-style. */
  addressing?: S3Addressing;
}

export interface R2Credentials extends StorageTarget {
  accessKeyId: string;
  secretAccessKey: string;
}

/** The resolved request target. */
export interface ResolvedTarget {
  /** https origin of the S3 API host, without the bucket. */
  origin: string;
  region: string;
  addressing: S3Addressing;
  /** True for a Cloudflare R2 account endpoint. */
  r2: boolean;
}

/**
 * Normalise a custom endpoint to its https origin. It must be a public https
 * host name (url-guard.ts: no IP literal, internal name, credentials or
 * non-default port) with no path, query or fragment. Returns undefined when
 * the value is rejected.
 */
export function normaliseEndpoint(raw: string): string | undefined {
  let normalized: string;
  try {
    normalized = assertPublicHttpsUrl(raw.trim(), "endpoint");
  } catch {
    return undefined;
  }
  const url = new URL(normalized);
  if (url.pathname !== "/" || url.search || url.hash || /[?#]/.test(raw)) return undefined;
  return url.origin;
}

/** Resolve where requests go; throws on an invalid or ambiguous target. */
export function resolveTarget(target: StorageTarget): ResolvedTarget {
  if (target.accountId !== undefined && target.endpoint !== undefined) {
    throw new Error("Give either an R2 account id or an endpoint, not both");
  }
  if (target.region !== undefined && !REGION_RE.test(target.region)) {
    throw new Error("Invalid storage region");
  }
  if (target.endpoint !== undefined) {
    const origin = normaliseEndpoint(target.endpoint);
    if (!origin || origin !== target.endpoint) throw new Error("Invalid storage endpoint");
    return {
      origin,
      region: target.region ?? DEFAULT_S3_REGION,
      addressing: target.addressing === "virtual" ? "virtual" : "path",
      r2: false,
    };
  }
  if (!ACCOUNT_ID_RE.test(target.accountId ?? "")) throw new Error("Invalid R2 account id");
  return {
    origin: `https://${target.accountId}.r2.cloudflarestorage.com`,
    region: target.region ?? "auto",
    addressing: "path",
    r2: true,
  };
}

/** Whether `bucket` is a valid name for this target (dots only with path-style on a custom endpoint). */
export function validBucket(bucket: string, target: ResolvedTarget): boolean {
  if (BUCKET_RE.test(bucket)) return true;
  return (
    !target.r2 &&
    target.addressing === "path" &&
    DOTTED_BUCKET_RE.test(bucket) &&
    !bucket.includes("..") &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(bucket)
  );
}

/** Base URL of a bucket, without a trailing slash. */
export function bucketBaseUrl(bucket: string, target: ResolvedTarget): string {
  if (!validBucket(bucket, target)) {
    throw new Error(target.r2 ? "Invalid R2 bucket name" : "Invalid bucket name");
  }
  if (target.addressing === "virtual") {
    const url = new URL(target.origin);
    return `${url.protocol}//${bucket}.${url.host}`;
  }
  return `${target.origin}/${bucket}`;
}

/** Clamp a presigned-link lifetime to 1 s – 7 days; anything not finite means the maximum. */
export function clampPresignSeconds(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds)) return MAX_PRESIGN_SECONDS;
  return Math.min(Math.max(Math.floor(seconds), 1), MAX_PRESIGN_SECONDS);
}

export interface R2ClientOptions extends R2Credentials {
  /** Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Abort each request after this many milliseconds (unset = no timeout). */
  timeoutMs?: number;
}

export class R2RequestError extends Error {
  constructor(
    readonly operation: string,
    /** HTTP status, or 0 when the storage service could not be reached. */
    readonly status: number,
    /** S3 error code from the response body, e.g. `NoSuchBucket`. */
    readonly code?: string,
  ) {
    super(
      status === 0
        ? `Storage ${operation} failed: the storage service could not be reached`
        : `Storage ${operation} failed: HTTP ${status}${code ? ` ${code}` : ""}`,
    );
    this.name = "R2RequestError";
  }
}

/** One object as ListObjectsV2 or HEAD describes it. */
export interface StoredObject {
  key: string;
  bytes: number;
  etag: string | null;
  /** When it was stored (epoch ms); null when the service did not say. */
  lastModified: number | null;
}

export interface ObjectHead extends StoredObject {
  mime: string | null;
  /** SHA-256 (hex) the service itself computed or verified; null when it keeps none. */
  sha256: string | null;
}

export interface ObjectListPage {
  objects: StoredObject[];
  /** More keys follow; continue with `startAfter` set to the last key. */
  truncated: boolean;
}

const encoder = new TextEncoder();

/** RFC 3986 encoding; encodeURIComponent leaves !'()* raw, which SigV4 signs encoded. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Encode an object key as a URL path. Empty, "." and ".." segments are refused:
 * URL parsing collapses dot segments, so they could address another bucket.
 */
function encodeKey(key: string): string {
  const bytes = encoder.encode(key).byteLength;
  const segments = key.split("/");
  if (
    bytes === 0 ||
    bytes > MAX_KEY_BYTES ||
    segments.some((s) => s === "" || s === "." || s === "..")
  ) {
    throw new Error("Invalid R2 object key");
  }
  return segments.map(encodeSegment).join("/");
}

const MAX_ERROR_BODY_BYTES = 64 * 1024;

/** Read at most MAX_ERROR_BODY_BYTES of an error body, then drop the rest. */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    return "";
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(Math.min(total, MAX_ERROR_BODY_BYTES));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - offset);
    bytes.set(part, offset);
    offset += part.length;
    if (offset >= bytes.length) break;
  }
  return new TextDecoder().decode(bytes);
}

/** A list page holds at most 1000 keys of 1 KiB; anything much larger is not one. */
const MAX_LIST_BODY_BYTES = 16 * 1024 * 1024;

async function readListBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > MAX_LIST_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new R2RequestError("list", response.status, "ResponseTooLarge");
    }
    text += decoder.decode(value, { stream: true });
  }
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function xmlText(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return XML_ENTITIES[name] ?? whole;
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function xmlValue(xml: string, tag: string): string | undefined {
  const raw = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1];
  return raw === undefined ? undefined : xmlText(raw);
}

const unquote = (etag: string | null | undefined): string | null =>
  etag?.replace(/^W\//, "").replace(/^"|"$/g, "") || null;

function timeOf(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? time : null;
}

/** Parse a ListObjectsV2 answer (Workers have no XML parser); undefined when it is not one. */
export function parseObjectList(xml: string): ObjectListPage | undefined {
  if (!/<ListBucketResult[\s>]/.test(xml)) return undefined;
  const encoded = xmlValue(xml, "EncodingType") === "url";
  const objects: StoredObject[] = [];
  for (const [, body = ""] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const rawKey = xmlValue(body, "Key");
    const bytes = Number(xmlValue(body, "Size") ?? Number.NaN);
    if (rawKey === undefined || !Number.isSafeInteger(bytes) || bytes < 0) return undefined;
    let key = rawKey;
    try {
      if (encoded) key = decodeURIComponent(rawKey.replace(/\+/g, " "));
    } catch {
      return undefined;
    }
    objects.push({
      key,
      bytes,
      etag: unquote(xmlValue(body, "ETag")),
      lastModified: timeOf(xmlValue(body, "LastModified")),
    });
  }
  return { objects, truncated: xmlValue(xml, "IsTruncated") === "true" };
}

function base64ToHex(value: string): string | null {
  try {
    const hex = [...atob(value)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
    return hex.length === 64 ? hex : null;
  } catch {
    return null;
  }
}

function hexToBase64(hex: string): string {
  return btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((b) => Number.parseInt(b, 16))));
}

async function errorCode(response: Response): Promise<string | undefined> {
  const body = await readCapped(response);
  return /<Code>([A-Za-z]{1,64})<\/Code>/.exec(body)?.[1];
}

export class R2Client {
  readonly target: ResolvedTarget;
  private readonly doFetch: FetchLike;

  constructor(private readonly options: R2ClientOptions) {
    this.target = resolveTarget(options);
    this.doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** Unsigned object URL on the S3 API host (path-style or virtual-hosted). */
  objectUrl(bucket: string, key: string): string {
    return `${bucketBaseUrl(bucket, this.target)}/${encodeKey(key)}`;
  }

  private signer(
    url: string,
    method: string,
    extra: {
      headers?: HeadersInit;
      body?: BodyInit;
      signQuery?: boolean;
      allHeaders?: boolean;
    } = {},
  ) {
    return new AwsV4Signer({
      url,
      method,
      ...extra,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      service: "s3",
      region: this.target.region,
    });
  }

  private async send(
    operation: string,
    url: string,
    method: string,
    headers?: HeadersInit,
    body?: BodyInit,
    /** The time limit ends once the answer starts, for a body passed on at the reader's pace. */
    streamed = false,
  ): Promise<Response> {
    const signed = await this.signer(url, method, { headers, body }).sign();
    // Never follow a redirect: the signed request would go to a host that was not checked.
    const init: RequestInit = { method, headers: signed.headers, body, redirect: "manual" };
    const { timeoutMs } = this.options;
    const starting = new AbortController();
    const timer = timeoutMs && streamed ? setTimeout(() => starting.abort(), timeoutMs) : undefined;
    if (timeoutMs) init.signal = streamed ? starting.signal : AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.doFetch(signed.url.toString(), init);
    } catch {
      throw new R2RequestError(operation, 0);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    if (!response.ok)
      throw new R2RequestError(operation, response.status, await errorCode(response));
    return response;
  }

  /** ListObjectsV2 with max-keys=1: proves read access to one bucket (works with bucket-scoped tokens). */
  async listProbe(bucket: string): Promise<void> {
    const response = await this.send(
      "list",
      // Virtual-hosted URLs need the root path; path-style keeps R2's original form.
      `${bucketBaseUrl(bucket, this.target)}${this.target.addressing === "virtual" ? "/" : ""}?list-type=2&max-keys=1`,
      "GET",
    );
    await response.body?.cancel();
  }

  /**
   * One page of the keys under `prefix`, in key order. Continue after the last
   * key of a truncated page: unlike a continuation token, a key never expires,
   * so a scan can resume days later.
   */
  async listObjects(
    bucket: string,
    prefix: string,
    options: { startAfter?: string; maxKeys?: number } = {},
  ): Promise<ObjectListPage> {
    const base = bucketBaseUrl(bucket, this.target);
    const query = new URLSearchParams({
      "encoding-type": "url",
      "list-type": "2",
      "max-keys": String(options.maxKeys ?? 1000),
      prefix,
    });
    if (options.startAfter) query.set("start-after", options.startAfter);
    // SigV4 signs a space as %20, URLSearchParams writes "+".
    const search = query.toString().replace(/\+/g, "%20");
    const slash = this.target.addressing === "virtual" ? "/" : "";
    const response = await this.send("list", `${base}${slash}?${search}`, "GET");
    const page = parseObjectList(await readListBody(response));
    const foreign = page?.objects.some((o) => !o.key.startsWith(prefix));
    if (!page || foreign || (page.truncated && page.objects.length === 0)) {
      throw new R2RequestError("list", response.status, "UnexpectedListResponse");
    }
    return page;
  }

  /** What the service knows about one object; null when it is not there. */
  async headObject(bucket: string, key: string): Promise<ObjectHead | null> {
    let response: Response;
    try {
      response = await this.send("head", this.objectUrl(bucket, key), "HEAD", {
        "x-amz-checksum-mode": "ENABLED",
      });
    } catch (error) {
      if (error instanceof R2RequestError && error.status === 404) return null;
      throw error;
    }
    const { headers } = response;
    const length = headers.get("content-length");
    // A proxy may drop the length of a HEAD answer; the listing always has the size.
    const bytes =
      length === null
        ? (await this.listObjects(bucket, key, { maxKeys: 1 })).objects.find((o) => o.key === key)
            ?.bytes
        : Number(length);
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0) {
      throw new R2RequestError("head", response.status, "UnexpectedHeadResponse");
    }
    const checksum = headers.get("x-amz-checksum-sha256");
    return {
      key,
      bytes,
      mime: headers.get("content-type"),
      etag: unquote(headers.get("etag")),
      lastModified: timeOf(headers.get("last-modified")),
      sha256: checksum ? base64ToHex(checksum) : null,
    };
  }

  /** Read an object, or the inclusive byte `range` of it; the caller consumes the body. */
  async getObject(
    bucket: string,
    key: string,
    range?: { start: number; end?: number },
  ): Promise<Response> {
    const headers = range ? { range: `bytes=${range.start}-${range.end ?? ""}` } : undefined;
    return this.send("download", this.objectUrl(bucket, key), "GET", headers, undefined, true);
  }

  /** Upload one object with a single PUT (R2 accepts up to ~5 GiB per PUT). */
  async putObject(
    bucket: string,
    key: string,
    body: Uint8Array | ArrayBuffer | string,
    contentType = "application/octet-stream",
  ): Promise<void> {
    const response = await this.send(
      "upload",
      this.objectUrl(bucket, key),
      "PUT",
      {
        "content-type": contentType,
      },
      body,
    );
    await response.body?.cancel();
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    const response = await this.send("delete", this.objectUrl(bucket, key), "DELETE");
    await response.body?.cancel();
  }

  /**
   * Presigned GET URL, valid for `expiresSeconds` (clamped to 1 s – 7 days).
   * The URL is a bearer credential: never log it.
   */
  async presignGet(
    bucket: string,
    key: string,
    expiresSeconds = MAX_PRESIGN_SECONDS,
    /** Save the download under this file name instead of showing it in the browser. */
    downloadName?: string,
  ): Promise<string> {
    const seconds = clampPresignSeconds(expiresSeconds);
    const url = new URL(this.objectUrl(bucket, key));
    url.searchParams.set("X-Amz-Expires", String(seconds));
    if (downloadName !== undefined) {
      url.searchParams.set("response-content-disposition", attachmentHeader(downloadName));
    }
    const signed = await this.signer(url.toString(), "GET", { signQuery: true }).sign();
    return signedUrl(signed.url);
  }

  /**
   * Presigned PUT of exactly `bytes` bytes. The size, type and checksum are
   * signed headers the uploader must send as returned, so the service itself
   * refuses a body of another size before it stores anything.
   */
  async presignPut(
    bucket: string,
    key: string,
    object: { bytes: number; mime: string; sha256?: string },
    expiresSeconds: number,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const url = new URL(this.objectUrl(bucket, key));
    url.searchParams.set("X-Amz-Expires", String(clampPresignSeconds(expiresSeconds)));
    const headers: Record<string, string> = {
      "content-length": String(object.bytes),
      "content-type": object.mime,
    };
    if (object.sha256) headers["x-amz-checksum-sha256"] = hexToBase64(object.sha256);
    const signed = await this.signer(url.toString(), "PUT", {
      signQuery: true,
      allHeaders: true,
      headers,
    }).sign();
    return { url: signedUrl(signed.url), headers };
  }
}

/** URLSearchParams writes a space as "+", which S3 services read as a plus sign. */
const signedUrl = (url: URL): string => url.toString().replace(/\+/g, "%20");

/** RFC 6266 header with an ASCII fallback; control characters and quotes never pass. */
export function attachmentHeader(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeSegment(name)}`;
}

/** Public URL of an object under an https base URL (custom domain or r2.dev), or undefined without one. */
export function publicObjectUrl(
  publicBaseUrl: string | undefined,
  key: string,
): string | undefined {
  if (!publicBaseUrl) return undefined;
  return `${publicBaseUrl.replace(/\/+$/, "")}/${encodeKey(key)}`;
}
