/**
 * An S3 service in memory, spoken to over `fetch`: PUT, GET (with ranges),
 * HEAD, DELETE and ListObjectsV2 with paging, for path-style URLs. It checks
 * every SigV4 signature (header or presigned) by signing the request again,
 * refuses expired links and bodies that differ from the signed length or
 * checksum, and can be told to fail.
 */

import { createHash } from "node:crypto";
import { AwsV4Signer } from "aws4fetch";

export interface MockObject {
  body: Uint8Array;
  mime: string | null;
  storedAt: number;
  sha256?: string;
}

export interface MockS3Options {
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  now?: () => number;
  /** Largest list page, whatever the caller asks for. */
  pageSize?: number;
}

const amzTime = (stamp: string): number =>
  Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
const etagOf = (body: Uint8Array) => `"${createHash("md5").update(body).digest("hex")}"`;
const failure = (status: number, code: string) =>
  new Response(`<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status });
const toBytes = async (body: BodyInit | null | undefined): Promise<Uint8Array> =>
  body === null || body === undefined
    ? new Uint8Array()
    : new Uint8Array(await new Response(body, { duplex: "half" } as never).arrayBuffer());

export function mockS3(options: MockS3Options) {
  const now = options.now ?? Date.now;
  /** `<bucket>/<key>` → object. */
  const objects = new Map<string, MockObject>();
  const requests: { method: string; path: string; query: string }[] = [];
  let fault: ((method: string, path: string) => Response | "unreachable" | undefined) | undefined;

  async function signatureError(url: URL, method: string, headers: Headers) {
    const presigned = url.searchParams.get("X-Amz-Signature");
    const authorization = headers.get("authorization") ?? "";
    const signedNames =
      url.searchParams.get("X-Amz-SignedHeaders") ??
      /SignedHeaders=([^,]+)/.exec(authorization)?.[1] ??
      "";
    const stamp = url.searchParams.get("X-Amz-Date") ?? headers.get("x-amz-date") ?? "";
    if (presigned) {
      const expires = Number(url.searchParams.get("X-Amz-Expires"));
      if (now() > amzTime(stamp) + expires * 1000) return "AccessDenied";
    }
    const clean = new URL(url);
    clean.searchParams.delete("X-Amz-Signature");
    const kept: Record<string, string> = {};
    for (const name of signedNames.split(";")) {
      if (name === "host") continue;
      const value = headers.get(name);
      if (value === null) return "AccessDenied";
      kept[name] = value;
    }
    const again = await new AwsV4Signer({
      url: clean.toString(),
      method,
      headers: kept,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      service: "s3",
      region: options.region ?? "auto",
      datetime: stamp,
      signQuery: Boolean(presigned),
      allHeaders: true,
    }).sign();
    const expected = presigned
      ? again.url.searchParams.get("X-Amz-Signature")
      : /Signature=(\w+)/.exec(new Headers(again.headers).get("authorization") ?? "")?.[1];
    const given = presigned ?? /Signature=(\w+)/.exec(authorization)?.[1];
    return expected === given ? undefined : "SignatureDoesNotMatch";
  }

  function list(bucket: string, url: URL): Response {
    const prefix = url.searchParams.get("prefix") ?? "";
    const after = url.searchParams.get("start-after") ?? "";
    const max = Math.min(
      Number(url.searchParams.get("max-keys") ?? 1000),
      options.pageSize ?? 1000,
    );
    const encode = url.searchParams.get("encoding-type") === "url";
    const keys = [...objects.keys()]
      .filter((path) => path.startsWith(`${bucket}/`))
      .map((path) => path.slice(bucket.length + 1))
      .filter((key) => key.startsWith(prefix) && key > after)
      .sort();
    const shown = keys.slice(0, max).map((key) => {
      const object = objects.get(`${bucket}/${key}`) as MockObject;
      const name = encode
        ? encodeURIComponent(key).replace(/%2F/g, "/").replace(/%20/g, "+")
        : key.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      return `<Contents><Key>${name}</Key><LastModified>${new Date(object.storedAt).toISOString()}</LastModified><ETag>${etagOf(object.body).replace(/"/g, "&quot;")}</ETag><Size>${object.body.byteLength}</Size></Contents>`;
    });
    return new Response(
      `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IsTruncated>${keys.length > max}</IsTruncated>${encode ? "<EncodingType>url</EncodingType>" : ""}${shown.join("")}</ListBucketResult>`,
      { headers: { "content-type": "application/xml" } },
    );
  }

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const path = decodeURIComponent(url.pathname.slice(1));
    requests.push({ method, path, query: url.search });
    const broken = fault?.(method, path);
    if (broken === "unreachable") throw new TypeError("fetch failed");
    if (broken) return broken;
    const refused = await signatureError(url, method, headers);
    if (refused) return failure(403, refused);
    const slash = path.indexOf("/");
    if (slash < 0 && method === "GET") return list(path, url);
    if (method === "PUT") {
      const body = await toBytes(init?.body);
      const length = headers.get("content-length");
      if (length !== null && Number(length) !== body.byteLength) {
        return failure(400, "IncompleteBody");
      }
      const checksum = headers.get("x-amz-checksum-sha256");
      const actual = createHash("sha256").update(body).digest("base64");
      if (checksum !== null && checksum !== actual) return failure(400, "BadDigest");
      const object: MockObject = { body, mime: headers.get("content-type"), storedAt: now() };
      if (checksum !== null) object.sha256 = checksum;
      objects.set(path, object);
      return new Response(null, { status: 200, headers: { etag: etagOf(body) } });
    }
    if (method === "DELETE") {
      objects.delete(path);
      return new Response(null, { status: 204 });
    }
    const object = objects.get(path);
    if (!object) return failure(404, "NoSuchKey");
    const answer = new Headers({
      "content-length": String(object.body.byteLength),
      etag: etagOf(object.body),
      "last-modified": new Date(object.storedAt).toUTCString(),
    });
    if (object.mime) answer.set("content-type", object.mime);
    if (object.sha256) answer.set("x-amz-checksum-sha256", object.sha256);
    if (method === "HEAD") return new Response(null, { status: 200, headers: answer });
    const range = /^bytes=(\d+)-(\d*)$/.exec(headers.get("range") ?? "");
    if (!range) return new Response(object.body as BodyInit, { status: 200, headers: answer });
    const end = range[2] ? Number(range[2]) + 1 : object.body.byteLength;
    const part = object.body.slice(Number(range[1]), end);
    answer.set("content-length", String(part.byteLength));
    answer.set(
      "content-range",
      `bytes ${range[1]}-${Number(range[1]) + part.byteLength - 1}/${object.body.byteLength}`,
    );
    return new Response(part as BodyInit, { status: 206, headers: answer });
  };

  return {
    objects,
    requests,
    fetch,
    /** Put an object directly, as an older version of multix would have. */
    seed(path: string, body = path, mime: string | null = null, storedAt = now()) {
      objects.set(path, { body: new TextEncoder().encode(body), mime, storedAt });
    },
    failWith(next: typeof fault) {
      fault = next;
    },
  };
}
