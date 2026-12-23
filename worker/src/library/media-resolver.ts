/**
 * The one place where a reference in a media input becomes a file. REST, MCP,
 * workflows and the dashboard use it in two steps:
 *
 * - `resolve`, when a run is submitted: every reference is checked and pinned
 *   to the version it names then, so a later change of an alias, a project or
 *   the file does not change what a waiting run reads;
 * - `sign`, right before the run starts: the pinned version is checked again
 *   and gets a short-lived link. The link is a bearer credential that goes
 *   only into the job, never into a record or an answer.
 *
 * It is built for one authenticated account, whose index holds only its own
 * files: a reference to somebody else's file is `not_found`.
 */

import type { MediaKind } from "../../../src/media-library/media-input-kinds.js";
import {
  type MediaReference,
  parseMediaReference,
  pinnedReference,
} from "../../../src/media-library/media-reference.js";
import { R2RequestError, publicObjectUrl } from "../storage/r2-client.js";
import type { AccountLibraryStub } from "./account-library.js";
import { LibraryError } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import type { Asset, ReferenceProblem } from "./library-types.js";

/** Long enough for a job to start and for a provider to fetch the file itself. */
export const INPUT_LINK_SECONDS = 3_600;

export const REFERENCE_FORMS =
  "A media reference is multix://media/<id>, multix://media/<id>@<version> or @project/alias";

const PROBLEMS: Record<ReferenceProblem, string> = {
  not_found: "File not found",
  ambiguous_reference:
    "Two projects are written alike in references: rename one, or name the project by id as in @prj_<id>/alias",
};
export const referenceError = (code: ReferenceProblem, where = ""): LibraryError =>
  new LibraryError(code, `${where}${PROBLEMS[code]}`);

/** A reference where a command takes a file. */
export interface MediaUse {
  ref: string;
  /** Names the input in error messages, such as `inputs.ref`. */
  where: string;
  kinds: readonly MediaKind[];
  /** Largest file the input takes. */
  maxBytes?: number;
}

/** One version of a file, as a run keeps it. Holds no link. */
export interface PinnedMedia {
  /** What the caller wrote. */
  ref: string;
  /** `multix://media/<id>@<version>`. */
  pinned: string;
  id: string;
  version: number;
  name: string;
  kind: MediaKind;
  /** Hash of its content; null when it was never computed. */
  sha256: string | null;
}

export interface MediaResolverDeps {
  /** Undefined when this server has no library. */
  index: AccountLibraryStub | undefined;
  storage(): Promise<ConnectedStorage | null>;
  /** False when the caller may start runs but not read the library. */
  mayRead: boolean;
}

export class MediaResolver {
  constructor(private readonly deps: MediaResolverDeps) {}

  get mayRead(): boolean {
    return this.deps.mayRead;
  }

  /**
   * Links to files that a finished run stored, after a look at the bucket; null when one of them
   * cannot be handed out any more.
   */
  async outputs(files: readonly Asset[], linkSeconds?: number) {
    const storage = await this.deps.storage();
    const outputs: { name: string; url: string; bytes: number }[] = [];
    for (const asset of files) {
      try {
        const { binding, client, settings } = await this.check(asset, storage, "");
        outputs.push({
          name: asset.key.slice(asset.key.lastIndexOf("/") + 1),
          bytes: asset.bytes,
          url:
            publicObjectUrl(settings.publicBaseUrl, asset.key) ??
            (await client.presignGet(binding.bucket, asset.key, linkSeconds)),
        });
      } catch (error) {
        if (error instanceof LibraryError && error.code !== "storage_error") return null;
        throw error;
      }
    }
    return outputs;
  }

  private get index(): AccountLibraryStub {
    if (this.deps.index) return this.deps.index;
    throw new LibraryError("unavailable", "The media library is not available on this server");
  }

  /**
   * Pin every reference, or refuse all of them for the first one that cannot
   * be used. `granted`: a caller who may read the library submitted them earlier.
   */
  async resolve(uses: readonly MediaUse[], granted = false): Promise<PinnedMedia[]> {
    if (uses.length === 0) return [];
    if (!granted && !this.deps.mayRead) {
      throw new LibraryError(
        "insufficient_scope",
        "Files of the library can only be used with an API key that has the library:read scope",
      );
    }
    const references = uses.map(({ ref, where }): MediaReference => {
      const reference = parseMediaReference(ref);
      if (reference) return reference;
      throw new LibraryError("bad_request", `${where}: ${REFERENCE_FORMS}`);
    });
    const [matches, storage] = await Promise.all([
      this.index.resolve(references),
      this.deps.storage(),
    ]);
    const pinned: PinnedMedia[] = [];
    const checked = new Set<string>();
    for (const [i, use] of uses.entries()) {
      const { ref, kinds, maxBytes } = use;
      const where = `${use.where}: `;
      const match = matches[i];
      if (!match || !("asset" in match)) throw referenceError(match?.problem ?? "not_found", where);
      const { asset } = match;
      const { id, version, name, kind } = asset;
      if (!kinds.includes(kind)) {
        throw new LibraryError(
          "incompatible_media",
          `${where}this input takes ${kinds.join(", ")}, and ${name} is ${kind}`,
        );
      }
      if (maxBytes !== undefined && asset.bytes > maxBytes) {
        throw new LibraryError(
          "input_too_large",
          `${where}${name} is larger than the ${Math.floor(maxBytes / 1024 / 1024)} MB a job can take`,
        );
      }
      const pin = pinnedReference(id, version);
      if (!checked.has(pin)) await this.check(asset, storage, where);
      checked.add(pin);
      pinned.push({ ref, pinned: pin, id, version, name, kind, sha256: asset.sha256 });
    }
    return pinned;
  }

  /** Links to pinned files, by pinned reference; each file is checked again first. */
  async sign(media: readonly PinnedMedia[]): Promise<Map<string, string>> {
    const links = new Map<string, string>();
    if (media.length === 0) return links;
    const [matches, storage] = await Promise.all([
      this.index.resolve(media.map(({ id, version }) => ({ type: "asset", id, version }))),
      this.deps.storage(),
    ]);
    for (const [i, { pinned, name }] of media.entries()) {
      if (links.has(pinned)) continue;
      const match = matches[i];
      const where = `${name}: `;
      if (!match || !("asset" in match)) throw referenceError(match?.problem ?? "not_found", where);
      const { asset } = match;
      const { binding, client } = await this.check(asset, storage, where);
      links.set(pinned, await client.presignGet(binding.bucket, asset.key, INPUT_LINK_SECONDS));
      await this.index.markUsed(asset.id, "run");
    }
    return links;
  }

  /** The bucket of a file that is there and can be read now. */
  private async check(
    asset: Asset,
    storage: ConnectedStorage | null,
    where: string,
  ): Promise<ConnectedStorage> {
    if (!storage) {
      throw new LibraryError("storage_not_configured", `${where}no output storage is set up`);
    }
    if (storage.binding.id !== asset.bindingId) {
      throw new LibraryError(
        "storage_disconnected",
        `${where}this file is in a bucket that is no longer connected`,
      );
    }
    let gone: boolean;
    try {
      gone = (await storage.client.headObject(storage.binding.bucket, asset.key)) === null;
    } catch (error) {
      if (!(error instanceof R2RequestError)) throw error;
      throw new LibraryError("storage_error", `${where}${error.message}`);
    }
    if (gone !== (asset.missingAt !== null)) {
      await this.index.markMissing(asset.id, gone, asset.version);
    }
    if (gone) {
      throw new LibraryError("file_missing", `${where}the bucket no longer has this file`);
    }
    return storage;
  }
}
