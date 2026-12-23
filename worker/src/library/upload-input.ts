/** Checks and cleans what a client says about a file it wants to upload. */

import { parseMediaReference } from "../../../src/media-library/media-reference.js";
import { LibraryError } from "./library-errors.js";
import type { UploadRequest } from "./library-types.js";
import { LOCAL_RUN_ID_RE } from "./lineage-types.js";
import { mimeOfName } from "./media-kind.js";

/** Largest file the library takes, as for job outputs (container/job-outputs.mjs). */
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
/**
 * Largest file sent through the server itself, held in memory while it is
 * stored; bigger ones go straight to the bucket over a link. Below the
 * 16 MiB request limit of the self-hosted server.
 */
export const MAX_DIRECT_UPLOAD_BYTES = 15 * 1024 * 1024;
export const UPLOAD_SOURCES = ["synced", "uploaded"] as const;

const MAX_NAME_CHARS = 200;
/** Keeps the object key under the 1,024 byte limit of S3, whatever the characters. */
const MAX_OBJECT_NAME_CHARS = 100;
const MAX_TEXT_CHARS = 128;
const MAX_RUN_INPUTS = 50;
const MIME_RE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}(?:; ?charset=[a-z0-9-]{1,32})?$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: removing control characters is the point
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

export interface UploadInput {
  name?: unknown;
  bytes?: unknown;
  mime?: unknown;
  sha256?: unknown;
  source?: unknown;
  duration_s?: unknown;
  command?: unknown;
  provider?: unknown;
  model?: unknown;
  project?: unknown;
  /** Id of the local run that made the file. */
  run_id?: unknown;
  /** Library files that run read, in order: `{ input, ref }` with a reference to one version. */
  inputs?: unknown;
}

function bad(message: string): never {
  throw new LibraryError("bad_request", message);
}

/** The base name of a file without control characters; undefined when nothing usable is left. */
export function cleanFileName(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 4096) return undefined;
  const base = raw.split(/[\\/]/).pop() ?? "";
  const chars = [...base.replace(CONTROL_RE, "").trim()].filter(
    (c) => !/^[\ud800-\udfff]$/.test(c),
  );
  const name = chars.slice(-MAX_NAME_CHARS).join("").trim();
  return name === "" || name === "." || name === ".." ? undefined : name;
}

function text(value: unknown, name: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > MAX_TEXT_CHARS) {
    bad(`${name} must be text of at most ${MAX_TEXT_CHARS} characters`);
  }
  return (value as string).replace(CONTROL_RE, "").trim() || null;
}

export function assertUploadSize(bytes: number, max = MAX_UPLOAD_BYTES): void {
  if (bytes <= max) return;
  throw new LibraryError(
    "upload_too_large",
    `The file is larger than ${max / (1024 * 1024)} MB; nothing was stored`,
  );
}

/** The local run a synced file came from. Its id never looks like the id of a server job. */
function runOf({ run_id: raw, inputs }: UploadInput): UploadRequest["run"] {
  if (raw === undefined || raw === null || raw === "") {
    if (inputs !== undefined && inputs !== null) bad("inputs need the run_id they belong to");
    return null;
  }
  const id = `cli_${typeof raw === "string" ? raw.replace(/^cli_/, "") : ""}`;
  if (!LOCAL_RUN_ID_RE.test(id)) {
    bad('run_id must be 1 to 120 letters, digits, ".", "_" or "-"');
  }
  const files = inputs ?? [];
  if (!Array.isArray(files) || files.length > MAX_RUN_INPUTS) {
    bad(`inputs must be a list of at most ${MAX_RUN_INPUTS} files`);
  }
  return {
    id,
    inputs: (files as { input?: unknown; ref?: unknown }[]).map((item) => {
      const reference = typeof item?.ref === "string" ? parseMediaReference(item.ref) : null;
      const input = typeof item?.input === "string" ? item.input : "";
      if (!/^[A-Za-z0-9-]{1,64}$/.test(input)) bad("inputs: input must be the name of an option");
      if (reference?.type !== "asset" || reference.version === null) {
        return bad("inputs: ref must name one version, as in multix://media/<id>@<version>");
      }
      return { input, file: { assetId: reference.id, version: reference.version } };
    }),
  };
}

export function parseUpload(
  input: UploadInput,
): Omit<UploadRequest, "bindingId" | "folder" | "expiresAt"> {
  const name = cleanFileName(input.name) ?? bad("name must be a file name");
  const { bytes, sha256, source = "uploaded", duration_s: duration } = input;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 1) {
    bad("bytes must be the size of the file, at least 1");
  }
  assertUploadSize(bytes as number);
  if (sha256 !== undefined && sha256 !== null && !/^[0-9a-f]{64}$/.test(String(sha256))) {
    bad("sha256 must be 64 lowercase hex characters");
  }
  if (!UPLOAD_SOURCES.includes(source as "uploaded")) {
    bad(`source must be one of: ${UPLOAD_SOURCES.join(", ")}`);
  }
  if (duration !== undefined && duration !== null) {
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
      bad("duration_s must be a number of seconds");
    }
  }
  const mime = text(input.mime, "mime")?.toLowerCase() ?? null;
  if (mime !== null && !MIME_RE.test(mime)) bad("mime must be a media type such as image/png");
  const objectName = [...name].slice(-MAX_OBJECT_NAME_CHARS).join("");
  return {
    name,
    objectName: objectName === "." || objectName === ".." ? "file" : objectName,
    bytes: bytes as number,
    mime: mime ?? mimeOfName(name) ?? "application/octet-stream",
    sha256: (sha256 as string | null | undefined) ?? null,
    durationS: (duration as number | null | undefined) ?? null,
    source: source as "uploaded" | "synced",
    command: text(input.command, "command"),
    provider: text(input.provider, "provider"),
    model: text(input.model, "model"),
    project: text(input.project, "project"),
    run: runOf(input),
  };
}
