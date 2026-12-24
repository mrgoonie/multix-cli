/**
 * Library files in a run: finds the references in the media inputs of a
 * request, has them pinned, and later puts links in their place. Only file
 * inputs and options that take a media URL are read; a reference in a prompt
 * or any other text stays text.
 */

import { ValidationError } from "../../../src/core/errors.js";
import { mediaKindsOf } from "../../../src/media-library/media-input-kinds.js";
import { looksLikeReference } from "../../../src/media-library/media-reference.js";
import { LibraryError } from "../library/library-errors.js";
import type { MediaResolver, MediaUse, PinnedMedia } from "../library/media-resolver.js";
import { normaliseCommand } from "./cli-catalog.js";
import { policyFor } from "./cli-command-policy.js";
import { MAX_JOB_INPUT_BYTES } from "./job-protocol.js";
import type { PreparedRun, RunRequest } from "./run-argv-builder.js";

/** A pinned file and the input of the command it is given to. */
export interface RunMedia extends PinnedMedia {
  input: string;
}

export const bare = (name: string): string => name.replace(/^-+/, "");
export const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

/** The references of a request, with what their inputs take. */
export function mediaUses(request: RunRequest): (MediaUse & { input: string })[] {
  const command = normaliseCommand(request.command);
  const urlOptions = new Set(policyFor(command).urlOptions);
  const uses: (MediaUse & { input: string })[] = [];
  const collect = (from: "inputs" | "options", rawName: string, raw: unknown) => {
    const input = bare(rawName);
    const kinds = mediaKindsOf(command, input);
    for (const ref of listed(raw)) {
      if (typeof ref !== "string" || !looksLikeReference(ref)) continue;
      // An input that is no file, such as a callback address, or a name the command does not have.
      if (!kinds) throw new ValidationError(`${from}.${input} does not take a library file`);
      const maxBytes = from === "inputs" ? MAX_JOB_INPUT_BYTES : undefined;
      uses.push({ ref, input, where: `${from}.${input}`, kinds, maxBytes });
    }
  };
  for (const [name, raw] of Object.entries(request.inputs ?? {})) collect("inputs", name, raw);
  for (const [name, raw] of Object.entries(request.options ?? {})) {
    if (urlOptions.has(bare(name))) collect("options", name, raw);
  }
  return uses;
}

/**
 * The request with every reference pinned. `pins` are references an earlier
 * step of the same run pinned already: they keep the version they had then.
 */
export async function withPinnedMedia(
  request: RunRequest,
  resolver: MediaResolver | undefined,
  pins: Readonly<Record<string, string>> = {},
): Promise<RunRequest> {
  const { media: _never, ...given } = request;
  const uses = mediaUses(given);
  if (uses.length === 0) return given;
  if (!resolver) {
    throw new LibraryError("unavailable", "The media library is not available on this server");
  }
  const known = uses.map(({ ref }) => (Object.hasOwn(pins, ref) ? pins[ref] : undefined));
  const pinned = await resolver.resolve(
    uses.map((use, i) => ({ ...use, ref: known[i] ?? use.ref })),
    // Whoever pinned them was allowed to read the library.
    known.every((pin) => pin !== undefined),
  );
  const media = pinned.map(
    (file, i): RunMedia => ({
      ...file,
      ref: (uses[i] as MediaUse).ref,
      input: (uses[i] as { input: string }).input,
    }),
  );
  const replace = <T>(values: Record<string, T> | undefined) =>
    values &&
    (Object.fromEntries(
      Object.entries(values).map(([name, raw]) => {
        const swap = (value: unknown) =>
          media.find((m) => m.ref === value && m.input === bare(name))?.pinned ?? value;
        return [name, Array.isArray(raw) ? raw.map(swap) : swap(raw)];
      }),
    ) as Record<string, T>);
  return {
    ...given,
    ...(request.inputs ? { inputs: replace(request.inputs) } : {}),
    ...(request.options ? { options: replace(request.options) } : {}),
    media,
  };
}

/** The inputs and arguments the job gets: pinned references replaced by fresh links. */
export async function withSignedMedia(
  { inputs, argv, media, mediaArgs }: PreparedRun,
  resolver: MediaResolver | undefined,
): Promise<Pick<PreparedRun, "inputs" | "argv">> {
  if (!media?.length || !resolver) return { inputs, argv };
  const links = await resolver.sign(media);
  const signed = [...argv];
  for (const { index, pinned } of mediaArgs ?? []) {
    signed[index] = (argv[index] as string).slice(0, -pinned.length) + links.get(pinned);
  }
  return {
    inputs: inputs.map((file) => ({ ...file, url: links.get(file.url) ?? file.url })),
    argv: signed,
  };
}

/** What a run read from the library, for its answer. */
export const mediaView = (media: readonly RunMedia[]) =>
  media.map(({ input, ref, pinned, id, version, name }) => ({
    input,
    ref,
    pinned_ref: pinned,
    asset_id: id,
    version,
    name,
  }));
