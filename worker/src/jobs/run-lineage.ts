/**
 * What the library remembers about a run (library/lineage-store.ts): its
 * inputs in order, what it was asked for without anything secret, and a
 * fingerprint that finds an earlier run of exactly the same request.
 */

import { version as cliVersion } from "../../../package.json";
import { commandCapability } from "../../../src/capabilities/command-capabilities.js";
import { redactUrlsInText } from "../../../src/core/redact.js";
import { mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import type { R2Settings } from "../accounts/r2-settings.js";
import type {
  OptionScalar,
  RecordedRequest,
  ReuseMiss,
  RunInput,
} from "../library/lineage-types.js";
import {
  accountFolder,
  outputDirectories,
  parseOutputKey,
  sha256Hex,
} from "../library/storage-binding.js";
import { bucketBaseUrl, resolveTarget } from "../storage/r2-client.js";
import { policyFor } from "./cli-command-policy.js";
import type { PreparedRun, RunRequest } from "./run-argv-builder.js";
import { bare, listed } from "./run-media.js";

/** Goes up when what is hashed changes, so results of the old form are not matched any more. */
const FINGERPRINT_VERSION = 1;
/** Characters of one request that are kept; a value beyond them is left out and named. */
const MAX_REQUEST_CHARS = 64_000;
const LEFT_OUT = "[redacted]";
/** A reference to a library file is no address: nothing in it is secret. */
const REFERENCE_RE = /(multix:\/\/media\/[\w@]+)/;

export interface GivenInput {
  input: string;
  field: "inputs" | "options";
  value: string;
}

/** Whether an option of this command takes the address of a media file. */
export const isMediaOption = (command: string, name: string): boolean =>
  Boolean(policyFor(command).urlOptions?.includes(name) && mediaKindsOf(command, name));

const ADDRESS_RE = /\b[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Whether a text or JSON value names a file somewhere else, such as an
 * `image_url` in a request body that is passed on as it is. What is at that
 * address can change while the text stays the same.
 */
function holdsAddress(value: string): boolean {
  if (ADDRESS_RE.test(value)) return true;
  try {
    // JSON may write the same address with escapes.
    return value.includes("\\") && ADDRESS_RE.test(JSON.stringify(JSON.parse(value)));
  } catch {
    return false;
  }
}

/** Every input of a request, in the order it names them. */
export function givenInputs({ command, inputs, options }: RunRequest): GivenInput[] {
  const found: GivenInput[] = [];
  const add = (field: GivenInput["field"], name: string, raw: unknown) => {
    for (const value of listed(raw)) {
      if (typeof value === "string") found.push({ input: bare(name), field, value });
    }
  };
  for (const [name, raw] of Object.entries(inputs ?? {})) add("inputs", name, raw);
  for (const [name, raw] of Object.entries(options ?? {})) {
    if (isMediaOption(command, bare(name))) add("options", name, raw);
  }
  return found;
}

/** The job and file an address names, when it is an output in the account's own bucket. */
async function ownOutput(
  raw: string,
  storage: R2Settings,
  userId: string,
): Promise<{ runId: string; name: string } | undefined> {
  const { publicBaseUrl, bucket } = storage;
  const address = raw.replace(/[?#].*$/s, "");
  const bases = [bucketBaseUrl(bucket, resolveTarget(storage)), publicBaseUrl ?? ""];
  for (const base of bases.map((b) => b.replace(/\/+$/, "")).filter(Boolean)) {
    if (!address.startsWith(`${base}/`)) continue;
    let key: string;
    try {
      key = decodeURIComponent(address.slice(base.length + 1));
    } catch {
      return undefined;
    }
    for (const directory of outputDirectories(storage)) {
      const output = parseOutputKey(await accountFolder(userId, directory), key);
      if (output) return { runId: output.jobId, name: output.name };
    }
  }
  return undefined;
}

/** The inputs as the library keeps them, and the names of those that cannot be used again. */
export async function lineageInputs(
  request: RunRequest,
  storage: R2Settings | null,
  userId: string,
): Promise<{ inputs: RunInput[]; redacted: string[] }> {
  const pinned = new Map((request.media ?? []).map((m) => [m.pinned, m]));
  const redacted = new Set<string>();
  const inputs: RunInput[] = [];
  for (const { input, field, value } of givenInputs(request)) {
    const file = pinned.get(value);
    if (file) {
      inputs.push({ input, file: { assetId: file.id, version: file.version } });
      continue;
    }
    const output = storage ? await ownOutput(value, storage, userId) : undefined;
    if (output) {
      inputs.push({ input, output });
      continue;
    }
    // The query of an address may be what gives access to it.
    const bareUrl = value.replace(/[?#].*$/s, "");
    if (bareUrl === value) inputs.push({ input, url: value });
    else {
      redacted.add(`${field}.${input}`);
      inputs.push({ input, url: URL.canParse(value) ? new URL(value).origin : LEFT_OUT });
    }
  }
  return { inputs, redacted: [...redacted] };
}

/** What was asked for, without keys, signed links and input files. `redacted` names what is incomplete. */
export function recordedRequest(
  { request, settings }: PreparedRun,
  secrets: readonly string[],
  redactedInputs: readonly string[] = [],
): RecordedRequest {
  const redacted = [...redactedInputs];
  let room = MAX_REQUEST_CHARS;
  const text = (field: string, value: string): string => {
    let clean = value;
    for (const secret of secrets) clean = clean.split(secret).join(LEFT_OUT);
    clean = clean
      .split(REFERENCE_RE)
      .map((part, i) => (i % 2 === 1 ? part : redactUrlsInText(part)))
      .join("");
    if (clean.length > room) clean = LEFT_OUT;
    room -= clean.length;
    if (clean !== value && !redacted.includes(field)) redacted.push(field);
    return clean;
  };
  const scalar = (field: string, value: OptionScalar): OptionScalar => {
    if (typeof value === "string") return text(field, value);
    return Array.isArray(value) ? value.map((item) => text(field, item)) : value;
  };
  const args = (request.args ?? []).map((value, i) => text(`args.${i}`, value));
  const options: RecordedRequest["options"] = {};
  for (const [rawName, value] of Object.entries(request.options ?? {})) {
    const name = bare(rawName);
    if (!isMediaOption(request.command, name)) options[name] = scalar(`options.${name}`, value);
  }
  const applied: RecordedRequest["applied"] = {};
  for (const [name, value] of Object.entries(settings)) {
    if (!Object.hasOwn(options, name) && !isMediaOption(request.command, name)) {
      applied[name] = scalar(`options.${name}`, value);
    }
  }
  return { args, options, applied, redacted, cli: cliVersion };
}

/**
 * A hash of everything that decides a result: account, command, provider,
 * model, all settings, arguments and the content of the inputs in order. Only
 * the hash is kept, and it differs between accounts for the same request.
 */
export async function runFingerprint(
  userId: string,
  prepared: PreparedRun,
): Promise<{ fingerprint: string } | { miss: ReuseMiss }> {
  const { command, group, target, settings, request, openModel } = prepared;
  if (!commandCapability(command)) return { miss: "not_reusable" };
  if (openModel) return { miss: "model_not_fixed" };
  const hashes = new Map((request.media ?? []).map((m) => [m.pinned, m.sha256]));
  const inputs: [string, string][] = [];
  for (const { input, value } of givenInputs(request)) {
    const sha256 = hashes.get(value);
    if (!sha256) return { miss: "input_hash_unknown" };
    inputs.push([input, sha256]);
  }
  const options = Object.entries(settings)
    .filter(([name]) => !isMediaOption(command, name))
    // The name of the output does not change what is in it, its type does.
    .map(([name, value]) => [name, name === "output" ? fileType(String(value)) : value])
    .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
  const texts = [...(request.args ?? []), ...options.flatMap(([, value]) => value)];
  if (texts.some((text) => typeof text === "string" && holdsAddress(text))) {
    return { miss: "input_hash_unknown" };
  }
  const fingerprint = await sha256Hex(
    JSON.stringify({
      v: FINGERPRINT_VERSION,
      account: userId,
      command,
      provider: target?.provider ?? group,
      model: target?.model ?? null,
      // Without a model to name, what the command does may change with its version.
      cli: target ? null : cliVersion,
      args: request.args ?? [],
      options,
      inputs,
    }),
  );
  return { fingerprint };
}

const fileType = (name: string): string => /\.([^.]*)$/.exec(name)?.[1]?.toLowerCase() ?? "";
