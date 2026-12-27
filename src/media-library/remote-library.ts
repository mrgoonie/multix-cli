/**
 * Client of a multix server's media library REST API (`/api/v1/library`).
 * Runtime-neutral: takes the server origin, the account API key and fetch.
 * Failures keep the server's own error code, which is the same one REST and
 * MCP callers see.
 */

import { HttpError, ProviderError } from "../core/errors.js";
import { type FetchLike, SNIPPET_MAX, fetchJson } from "../core/fetch-json.js";

import { parseMediaReference } from "./media-reference.js";
import { RemoteAi, type SimilarFiles } from "./remote-ai.js";
import { RemoteAnalyses } from "./remote-analyses.js";
import { RemoteBackups } from "./remote-backups.js";
import { RemoteCosts } from "./remote-costs.js";
import { RemoteLineage } from "./remote-lineage.js";
import { RemoteSharing } from "./remote-sharing.js";
import { RemoteTrash } from "./remote-trash.js";
import { RemoteWorkflows } from "./remote-workflows.js";

export interface LibraryAsset {
  id: string;
  ref: string;
  name: string;
  kind: string;
  mime: string | null;
  bytes: number;
  sha256: string | null;
  duration_s: number | null;
  source: string;
  favorite: boolean;
  rating: number | null;
  color: string | null;
  review: string | null;
  tags: string[];
  /** Those of `tags` that a model wrote. */
  ai_tags: string[];
  description: { text: string; source: "ai" | "user"; model: string | null } | null;
  folder_id: string | null;
  project_id: string | null;
  alias: string | null;
  /** `@project/alias`; null without an alias. */
  alias_ref: string | null;
  collection_ids: string[];
  version: number;
  created_at: string;
  status: string;
  [field: string]: unknown;
}

/** What a reference names now. */
export interface ResolvedReference {
  ref: string;
  /** Keeps naming this version of the file. */
  pinned_ref: string;
  asset: LibraryAsset;
}

export interface LibraryAction {
  command: string;
  input: string;
  field: "inputs" | "options";
  required: boolean;
  multiple: boolean;
  tasks: string[];
  has_keys: boolean;
  description: string;
}

export interface LibraryActions {
  ref: string;
  alias_ref: string | null;
  kind: string;
  actions: LibraryAction[];
}

export interface UploadAnnouncement {
  name: string;
  bytes: number;
  sha256: string;
  mime?: string;
  source?: "synced" | "uploaded";
  duration_s?: number;
  command?: string;
  provider?: string;
  model?: string;
  project?: string;
  /** The run on this machine that made the file, and the library files it read, in order. */
  run_id?: string;
  inputs?: { input: string; ref: string }[];
}

export interface RemoteUpload {
  id: string | null;
  state: "pending" | "done" | "failed";
  asset: LibraryAsset | null;
  send: { method: string; url: string; headers: Record<string, string>; expires_at: string } | null;
}

export interface RemoteAccount {
  id: string;
  login: string;
  api_key_scopes: string[];
}

export interface LibraryPage {
  assets: LibraryAsset[];
  next_cursor: string | null;
}

export interface LibraryStatus {
  storage: { configured: boolean; bucket: string | null };
  assets: { total: number };
  indexing: { pending_jobs: number };
  [field: string]: unknown;
}

export interface DownloadLink {
  asset: LibraryAsset;
  url: string;
  expires_at: string;
}

/** What to change about files; what is left out stays. */
export interface AssetChanges {
  name?: string;
  description?: string;
  favorite?: boolean;
  rating?: number;
  color?: string;
  review?: string;
  folder_id?: string;
  tags?: string[];
  add_tags?: string[];
  remove_tags?: string[];
  project_id?: string;
  alias?: string;
  /** Make this version the current one. */
  version?: number;
  add_to_collections?: string[];
  remove_from_collections?: string[];
}

export interface EditReport {
  changed: number;
  failed: number;
  results: {
    id: string;
    ok: boolean;
    asset: LibraryAsset | null;
    error: { code: string; message: string } | null;
  }[];
}

export interface LibraryFolder {
  id: string;
  parent_id: string | null;
  name: string;
  files: number;
}

export interface LibraryProject {
  id: string;
  name: string;
  files: number;
}

export interface LibraryCollection {
  id: string;
  name: string;
  kind: "manual" | "smart";
  filter: Record<string, unknown> | null;
  filter_version: number | null;
  filter_problem: string | null;
  /** Null when the server did not count them. */
  files: number | null;
  filter_versions?: { version: number; filter: Record<string, unknown>; created_at: string }[];
}

/** A request the media library refused, with the server's error code. */
export class RemoteLibraryError extends HttpError {
  constructor(
    /** Such as `not_found` or `storage_disconnected`. */
    readonly remoteCode: string,
    message: string,
    cause: HttpError,
  ) {
    super(cause.status, cause.snippet, cause.rawUrl, cause.retryAfterMs);
    this.name = "RemoteLibraryError";
    this.message = message;
  }
}

function toLibraryError(error: unknown): unknown {
  if (!(error instanceof HttpError) || error.status === 0) return error;
  try {
    const { code, message } = (JSON.parse(error.snippet) as { error: Record<string, unknown> })
      .error;
    if (typeof code === "string" && typeof message === "string") {
      return new RemoteLibraryError(code, message, error);
    }
  } catch {
    // Not an answer of the library (a proxy page, a cut-off body).
  }
  return new HttpError(
    error.status,
    error.snippet.slice(0, SNIPPET_MAX),
    error.rawUrl,
    error.retryAfterMs,
  );
}

export class RemoteLibrary {
  /** How files were made, and making one again. */
  readonly lineage = new RemoteLineage(
    (path, options) => this.call(path, options),
    (id, version) => this.filePath(id, version),
  );
  /** What videos show second by second. */
  readonly analyses = new RemoteAnalyses(
    (path, options) => this.call(path, options),
    (id, version) => this.filePath(id, version),
  );
  /** What files cost and take up. */
  readonly costs = new RemoteCosts(
    (path, options) => this.call(path, options),
    (id, version) => this.filePath(id, version),
  );
  /** Encrypted copies of the library and restoring them. */
  readonly backups = new RemoteBackups((path, options) => this.call(path, options));
  /** Workflows of the account's skills, on the same server. */
  readonly workflows = new RemoteWorkflows((path, options) => this.call(path, options));

  /** Descriptions and tags by an AI model. */
  readonly ai = new RemoteAi((path, options) => this.call(path, options));

  /** Public links. */
  readonly sharing = new RemoteSharing((path, options) => this.call(path, options));

  /** The trash, its rules, cleanups, duplicates and missing files. */
  readonly trash = new RemoteTrash((path, options) => this.call(path, options));

  constructor(
    readonly url: string,
    private readonly apiKey: string,
    private readonly fetch?: FetchLike,
  ) {}

  private async call<T>(
    path: string,
    options: {
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      body?: unknown;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    let answer: T | undefined;
    try {
      answer = await fetchJson<T>({
        url: `${this.url}/api/v1${path}`,
        method: options.method,
        headers: { authorization: `Bearer ${this.apiKey}` },
        body: options.body,
        timeoutMs: options.timeoutMs ?? 60_000,
        maxBytes: 16 * 1024 * 1024,
        // Enough to parse any refusal, such as one that names every file it is about.
        errorBodyMax: 64 * 1024,
        fetch: this.fetch,
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        throw new RemoteLibraryError(
          "unauthorized",
          `${this.url} rejected MULTIX_API_KEY (invalid API key). Check it in the API keys card at ${this.url}/dashboard.`,
          error,
        );
      }
      throw toLibraryError(error);
    }
    if (!answer || typeof answer !== "object") {
      throw new ProviderError(`Unexpected response from ${this.url}/api/v1${path}`, "multix");
    }
    return answer;
  }

  account(): Promise<RemoteAccount> {
    return this.call("/me");
  }

  status(): Promise<LibraryStatus> {
    return this.call("/library");
  }

  list(filter: Record<string, string | undefined>): Promise<LibraryPage> {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filter)) if (value) query.set(name, value);
    return this.call(`/library/assets${query.size ? `?${query}` : ""}`);
  }

  /** The file a reference names now; `ref` may also be a file id. */
  resolve(ref: string): Promise<ResolvedReference> {
    return this.call(`/library/resolve?${new URLSearchParams({ ref })}`);
  }

  /** Path of a file named by its id or any reference, and the version the reference asks for. */
  private async filePath(id: string, version?: string): Promise<{ path: string; query: string }> {
    const reference = parseMediaReference(id);
    const file = reference?.type === "alias" ? (await this.resolve(id)).asset.id : reference?.id;
    const wanted = version ?? (reference?.version ? String(reference.version) : "");
    return {
      path: `/library/assets/${encodeURIComponent(file ?? id)}`,
      query: wanted && `version=${encodeURIComponent(wanted)}`,
    };
  }

  /** `id` is a file id or any reference to a file. */
  async asset(id: string, version?: string): Promise<LibraryAsset> {
    const { path, query } = await this.filePath(id, version);
    return this.call(query ? `${path}?${query}` : path);
  }

  /** The commands that take this file as an input. */
  async actions(id: string, task?: string): Promise<LibraryActions> {
    const { path } = await this.filePath(id);
    return this.call(`${path}/actions${task ? `?task=${encodeURIComponent(task)}` : ""}`);
  }

  /** Files like this one, compared by what was prepared for search by meaning. */
  async similar(id: string, limit?: string): Promise<SimilarFiles> {
    const { path } = await this.filePath(id);
    return this.call(`${path}/similar${limit ? `?limit=${encodeURIComponent(limit)}` : ""}`);
  }

  /** The link opens the file for anyone who has it: never log it. */
  async link(id: string, seconds?: string, version?: string): Promise<DownloadLink> {
    const { path, query } = await this.filePath(id, version);
    const expires = seconds ? `expires_seconds=${encodeURIComponent(seconds)}` : "";
    const search = [query, expires].filter(Boolean).join("&");
    return this.call(`${path}/download${search && `?${search}`}`);
  }

  startUpload(file: UploadAnnouncement): Promise<RemoteUpload> {
    return this.call("/library/uploads", { method: "POST", body: file });
  }

  renewUpload(id: string): Promise<RemoteUpload> {
    return this.call(`/library/uploads/${encodeURIComponent(id)}`, { method: "POST" });
  }

  finishUpload(id: string): Promise<LibraryAsset> {
    return this.call(`/library/uploads/${encodeURIComponent(id)}/finish`, { method: "POST" });
  }

  async edit(files: string[], changes: AssetChanges): Promise<EditReport> {
    const ids: string[] = [];
    for (const file of files) {
      const alias = parseMediaReference(file)?.type === "alias";
      ids.push(alias ? (await this.resolve(file)).asset.id : file);
    }
    return this.call("/library/assets/edit", { method: "POST", body: { ids, changes } });
  }

  tags(): Promise<{ tags: { tag: string; files: number }[] }> {
    return this.call("/library/tags");
  }

  folders(): Promise<{ folders: LibraryFolder[] }> {
    return this.call("/library/folders");
  }

  createFolder(name: string, parent?: string): Promise<LibraryFolder> {
    return this.call("/library/folders", { method: "POST", body: { name, parent_id: parent } });
  }

  renameFolder(id: string, name: string): Promise<LibraryFolder> {
    return this.call(folderPath(id), { method: "PATCH", body: { name } });
  }

  /** `parent` null: to the top level. */
  moveFolder(id: string, parent: string | null): Promise<LibraryFolder> {
    return this.call(folderPath(id), { method: "PATCH", body: { parent_id: parent } });
  }

  deleteFolder(id: string): Promise<{ deleted: boolean; folder: LibraryFolder }> {
    return this.call(folderPath(id), { method: "DELETE" });
  }

  projects(): Promise<{ projects: LibraryProject[] }> {
    return this.call("/library/projects");
  }

  createProject(name: string): Promise<LibraryProject> {
    return this.call("/library/projects", { method: "POST", body: { name } });
  }

  renameProject(id: string, name: string): Promise<LibraryProject> {
    return this.call(projectPath(id), { method: "PATCH", body: { name } });
  }

  deleteProject(id: string): Promise<{ deleted: boolean; project: LibraryProject }> {
    return this.call(projectPath(id), { method: "DELETE" });
  }

  collections(): Promise<{ collections: LibraryCollection[] }> {
    return this.call("/library/collections");
  }

  collection(id: string): Promise<LibraryCollection> {
    return this.call(collectionPath(id));
  }

  /** With a filter, files that match join by themselves. */
  createCollection(name: string, filter?: Record<string, string>): Promise<LibraryCollection> {
    return this.call("/library/collections", { method: "POST", body: { name, filter } });
  }

  updateCollection(
    id: string,
    change: { name?: string; filter?: Record<string, string> },
  ): Promise<LibraryCollection> {
    return this.call(collectionPath(id), { method: "PATCH", body: change });
  }

  deleteCollection(id: string): Promise<{ deleted: boolean; collection: LibraryCollection }> {
    return this.call(collectionPath(id), { method: "DELETE" });
  }
}

const folderPath = (id: string) => `/library/folders/${encodeURIComponent(id)}`;
const projectPath = (id: string) => `/library/projects/${encodeURIComponent(id)}`;
const collectionPath = (id: string) => `/library/collections/${encodeURIComponent(id)}`;
