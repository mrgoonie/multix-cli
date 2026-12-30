/**
 * Library files in the media inputs of a CLI command. Before a command is
 * priced or run, every `multix://media/<id>` or `@project/alias` in one of its
 * file inputs is looked up on the multix server, checked and downloaded to a
 * temporary file, whose path the command then gets. An option that only takes
 * a URL gets a short-lived link instead. Prompts and other options are never
 * looked at, and history keeps the reference, not the path or the link.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { resolveRemoteUrl } from "../commands/agent/history-sync.js";
import { ProviderError, ValidationError } from "../core/errors.js";
import { downloadToFile, maxDownloadBytes } from "../core/http-client.js";
import {
  type MediaKind,
  mediaKindsOf,
  takesMediaLink,
} from "../media-library/media-input-kinds.js";
import { parseMediaReference } from "../media-library/media-reference.js";
import { requireApiKey } from "../media-library/output-sync.js";
import { type LibraryAsset, RemoteLibrary } from "../media-library/remote-library.js";
import { untrackedFetch } from "./fetch-telemetry.js";
import { run } from "./run-state.js";

/** `field=` in front (`--file image=<ref>`) or `:role` behind (`--ref <ref>:first_frame`) stay as they are. */
const DECORATED = /^([\w.-]+=)?((?:multix:|@)[^=]*?)(:[A-Za-z_-]+)?$/;

interface Found {
  before: string;
  ref: string;
  after: string;
}

/** The reference in the value of a media input; undefined for a path or a URL. */
export function referenceIn(value: string): Found | undefined {
  const [, before = "", ref = "", after = ""] = DECORATED.exec(value) ?? [];
  if (parseMediaReference(ref)) {
    // A folder may be called "@assets": a file that is there is that file.
    return ref.startsWith("@") && fs.existsSync(ref) ? undefined : { before, ref, after };
  }
  if (ref.startsWith("multix:")) {
    throw new ValidationError(
      `Not a media reference: ${ref}. Use multix://media/<id>, multix://media/<id>@<version> or @project/alias`,
    );
  }
  return undefined;
}

interface Input {
  name: string;
  value: unknown;
  set(value: unknown): void;
}

function inputsOf(action: Command): Input[] {
  const options = action.options.map((option) => {
    const key = option.attributeName();
    return {
      name: (option.long ?? "").replace(/^--/, ""),
      value: action.getOptionValue(key),
      set: (value: unknown) => void action.setOptionValue(key, value),
    };
  });
  const positionals = action.registeredArguments.map((argument, i) => ({
    name: argument.name(),
    value: action.processedArgs[i],
    set: (value: unknown) => {
      action.processedArgs[i] = value;
    },
  }));
  return [...positionals, ...options];
}

/** A folder for this run's downloads, removed when the process ends. */
function scratchDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-media-"));
  process.once("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The name decides how a command reads the file, so its extension is kept. */
const safeName = (name: string): string =>
  name
    .replace(/[^\p{L}\p{N}._ -]+/gu, "_")
    .replace(/^\.+/, "")
    .slice(-120) || "file";

function assertKind(asset: LibraryAsset, kinds: readonly MediaKind[], input: string): void {
  if ((kinds as readonly string[]).includes(asset.kind)) return;
  throw new ValidationError(
    `${input}: this input takes ${kinds.join(", ")}, and ${asset.name} is ${asset.kind}`,
  );
}

/** Put local files (or links) in place of the references of the command that is about to run. */
export async function resolveMediaReferences(action: Command, command: string): Promise<void> {
  const uses = inputsOf(action).flatMap((input) => {
    const kinds = mediaKindsOf(command, input.name);
    if (!kinds) return [];
    const values: unknown[] = Array.isArray(input.value) ? input.value : [input.value];
    const found = values.map((v) => (typeof v === "string" ? referenceIn(v) : undefined));
    // QA history needs the library reference itself. A downloaded file would select local sidecars.
    if (command === "video qa-history" && input.name === "video") return [];
    return found.some(Boolean) ? [{ input, kinds, values, found }] : [];
  });
  if (uses.length === 0) return;

  const server = resolveRemoteUrl();
  const fetch = untrackedFetch();
  const library = new RemoteLibrary(server, requireApiKey(server, "library:read"), fetch);
  // Every reference is checked before the first file is downloaded.
  const resolved = new Map<string, { pinned: string; asset: LibraryAsset }>();
  for (const { input, kinds, found } of uses) {
    for (const use of found) {
      if (!use) continue;
      let file = resolved.get(use.ref);
      if (!file) {
        const { pinned_ref, asset } = await library.resolve(use.ref);
        file = { pinned: pinned_ref, asset };
        resolved.set(use.ref, file);
      }
      assertKind(file.asset, kinds, input.name);
      run.mediaInputs.push({
        input: input.name,
        ref: use.ref,
        pinned_ref: file.pinned,
        asset_id: file.asset.id,
        version: file.asset.version,
        name: file.asset.name,
      });
    }
  }

  let dir: string | undefined;
  const files = new Map<string, string>();
  const localFile = async ({ pinned, asset }: { pinned: string; asset: LibraryAsset }) => {
    const known = files.get(pinned);
    if (known) return known;
    dir ??= scratchDir();
    const dest = path.join(dir, String(files.size), safeName(asset.name));
    const { url } = await library.link(pinned);
    const { bytes } = await downloadToFile(url, { dest, maxBytes: maxDownloadBytes(), fetch });
    if (bytes !== asset.bytes) {
      throw new ProviderError(
        `${asset.name} arrived with ${bytes} bytes instead of ${asset.bytes}; run it again`,
        "multix",
      );
    }
    files.set(pinned, dest);
    return dest;
  };
  for (const { input, values, found } of uses) {
    const replaced: unknown[] = [];
    for (const [i, use] of found.entries()) {
      const file = use && resolved.get(use.ref);
      if (!use || !file) {
        replaced.push(values[i]);
        continue;
      }
      const given = takesMediaLink(command, input.name)
        ? (await library.link(file.pinned)).url
        : await localFile(file);
      replaced.push(`${use.before}${given}${use.after}`);
    }
    input.set(Array.isArray(input.value) ? replaced : replaced[0]);
  }
}
