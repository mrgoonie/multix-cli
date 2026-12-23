/**
 * Local run ledger: one JSON line per command in ~/.multix/history.jsonl
 * (override with MULTIX_HISTORY_FILE, disable with MULTIX_HISTORY=0). It keeps
 * what is needed to measure and repeat work: argv (secret-looking option
 * values redacted), resolved model, outcome, error code, outputs with hashes,
 * provider usage (tokens, cost, credits, timings) and HTTP call counts. It
 * never stores env values or API keys. The file is rotated at 20 MB.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CostReceipt } from "../budget/cost-receipt.js";
import type { HttpPhases, JobIdentity, RunMediaInput, UsageSummary } from "./run-state.js";

export interface HistoryEntry {
  v: 1;
  id: string;
  ts: string;
  duration_ms: number;
  cwd: string;
  version: string;
  command: string;
  provider: string;
  model?: string;
  /** Present when a model was requested or reported; absent on entries before they existed. */
  model_requested?: string | null;
  model_resolved?: string | null;
  job?: JobIdentity;
  argv: string[];
  ok: boolean;
  exit_code: number;
  dry_run?: boolean;
  estimate_only?: boolean;
  error?: { code: string; message: string };
  outputs?: Array<{
    path: string;
    bytes: number;
    mime?: string;
    sha256?: string;
    duration_s?: number;
  }>;
  usage?: UsageSummary;
  http?: { requests: number; errors: number; ms: number; phases?: HttpPhases };
  /** The one scene a `scene render` run worked on; absent when it covered several. */
  scene?: string;
  provider_ids?: string[];
  /** Library files the run read, with the version each reference named. */
  media_inputs?: RunMediaInput[];
  /** Reconciled cost receipt (multix.cost/v1); absent on entries before it existed. */
  cost?: CostReceipt;
}

const ROTATE_BYTES = 20 * 1024 * 1024;
// --image-key is an image id (Leonardo), not a credential.
const SECRET_OPTION =
  /^(?!--?image-key$)--?[\w-]*(key|token|secret|password|authorization)[\w-]*$/i;
/**
 * Query or fragment parameter names that make a URL a bearer credential:
 * presigned storage (S3 `X-Amz-*`, GCS `X-Goog-*`, Azure SAS `sv`/`se`/`sp`/`sig`,
 * CloudFront `Policy`/`Signature`/`Key-Pair-Id`) and tokens under any name that
 * says so (`auth`, `access_token`, `apikey`, `jwt`, `session`, ...). Other
 * queries (a YouTube `watch?v=`) stay, so `multix rerun` can replay the argv.
 */
const CREDENTIAL_PARAM =
  /token|key|sig|secret|auth|credential|passw|pwd|jwt|session|policy|hmac|^(se|sp|sv|sr|st|skoid|sktid|expires)$|^x-(amz|goog)-/i;
const SCHEME = "[a-z][a-z0-9+.-]{0,31}:\\/\\/";
/** A URL that is the whole argument, or the value of `--opt=<url>`. */
const WHOLE_URL = new RegExp(`^(--?[\\w-]+=)?(${SCHEME}\\S+)$`, "i");
/** URLs inside text (a prompt); a query cut off by a space is caught by QUERY_TAIL. */
const URL_IN_TEXT = new RegExp(`\\b${SCHEME}[^\\s"'<>]+`, "gi");
const USERINFO = new RegExp(`^(${SCHEME})[^/?#@]*@`, "i");
const QUERY_TAIL = /[?#][^\s"'<>]*/g;

export function historyEnabled(): boolean {
  const flag = process.env.MULTIX_HISTORY?.trim().toLowerCase();
  return !(flag === "0" || flag === "false" || flag === "off");
}

export function historyFile(): string {
  return process.env.MULTIX_HISTORY_FILE
    ? path.resolve(process.env.MULTIX_HISTORY_FILE)
    : path.join(os.homedir(), ".multix", "history.jsonl");
}

/** Short, sortable, unique-enough id: h_<base36 ms><4 random>. */
export function newHistoryId(now = Date.now()): string {
  return `h_${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * argv with values of secret-looking options replaced, and credentials in
 * URLs (userinfo, signed or token query parameters) replaced wherever a URL
 * appears: as an argument, as `--opt=<url>`, or inside text.
 */
export function redactArgv(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    if (SECRET_OPTION.test(name)) {
      if (eq > 0) out.push(`${name}=[redacted]`);
      else {
        out.push(arg, "[redacted]");
        i++;
      }
    } else out.push(redactArgUrls(arg));
  }
  return out;
}

/** True when a query/fragment tail (its leading `?` or `#` removed) has a credential-named parameter. */
function namesCredential(tail: string): boolean {
  return tail.split(/[?#&;]/).some((pair) => {
    if (!pair.includes("=")) return false;
    const name = pair.slice(0, pair.indexOf("="));
    let decoded = name;
    try {
      decoded = decodeURIComponent(name);
    } catch {}
    return CREDENTIAL_PARAM.test(decoded.trim());
  });
}

/**
 * A URL with its userinfo (`user:password@`) replaced and, when any query or
 * fragment parameter names a credential, its whole query and fragment replaced.
 */
export function redactUrlCredentials(url: string): string {
  let out = url.replace(USERINFO, "$1[redacted]@");
  const cut = out.search(/[?#]/);
  if (cut >= 0 && namesCredential(out.slice(cut + 1))) out = `${out.slice(0, cut)}?[redacted]`;
  return out;
}

/** One argv value with credentials in its URLs redacted: a whole URL, `--opt=<url>`, or URLs in text. */
function redactArgUrls(arg: string): string {
  if (!arg.includes("://")) return arg;
  const whole = arg.match(WHOLE_URL);
  if (whole) return `${whole[1] ?? ""}${redactUrlCredentials(whole[2] ?? "")}`;
  // In text, a query cut off by a space in the URL's path is caught as a tail.
  return arg
    .replace(URL_IN_TEXT, (u) => redactUrlCredentials(u))
    .replace(QUERY_TAIL, (tail) =>
      tail !== "?[redacted]" && namesCredential(tail.slice(1)) ? "?[redacted]" : tail,
    );
}

export function appendHistory(entry: HistoryEntry): void {
  if (!historyEnabled()) return;
  const file = historyFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      if (fs.statSync(file).size > ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
    } catch {}
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // History is best effort; never fail the command because of it.
  }
}

/**
 * All entries, oldest first (current file only). Malformed lines are skipped,
 * including valid JSON that is not an object with a string `id` and `ts`.
 */
export function readHistory(): HistoryEntry[] {
  let text: string;
  try {
    text = fs.readFileSync(historyFile(), "utf8");
  } catch {
    return [];
  }
  const entries: HistoryEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (isEntryShape(value)) entries.push(value);
  }
  return entries;
}

function isEntryShape(value: unknown): value is HistoryEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.ts === "string";
}

/** Find by id, id prefix, or `last` / `last-N` (1 = most recent). */
export function findHistory(ref: string, entries = readHistory()): HistoryEntry | undefined {
  const last = ref.match(/^last(?:-(\d+))?$/);
  if (last) {
    const n = Number(last[1] ?? "1");
    return entries[entries.length - n];
  }
  return [...entries].reverse().find((e) => e.id === ref || e.id.startsWith(ref));
}

/** Parse "30m", "12h", "7d" into a cutoff timestamp (ms). */
export function parseSince(value: string, now = Date.now()): number {
  const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*([smhdw])$/i);
  if (!m) {
    const t = Date.parse(value);
    if (Number.isNaN(t))
      throw new Error(`Invalid --since: ${value}. Use 30m, 12h, 7d or an ISO date.`);
    return t;
  }
  const unit = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2]?.toLowerCase() as "s"];
  return now - Number(m[1]) * unit;
}
