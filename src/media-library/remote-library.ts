/**
 * Client of a multix server's media library REST API (`/api/v1/library`).
 * Runtime-neutral: takes the server origin, the account API key and fetch.
 * Failures keep the server's own error code, which is the same one REST and
 * MCP callers see.
 */

import { ConfigError, HttpError, ProviderError } from "../core/errors.js";
import { type FetchLike, fetchJson } from "../core/fetch-json.js";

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
  created_at: string;
  status: string;
  [field: string]: unknown;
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

const MEDIA_REF_PREFIX = "multix://media/";
const bareId = (id: string) =>
  id.startsWith(MEDIA_REF_PREFIX) ? id.slice(MEDIA_REF_PREFIX.length) : id;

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
  return error;
}

export class RemoteLibrary {
  constructor(
    readonly url: string,
    private readonly apiKey: string,
    private readonly fetch?: FetchLike,
  ) {}

  private async call<T>(
    path: string,
    options: { method?: "GET" | "POST"; body?: unknown } = {},
  ): Promise<T> {
    let answer: T | undefined;
    try {
      answer = await fetchJson<T>({
        url: `${this.url}/api/v1${path}`,
        method: options.method,
        headers: { authorization: `Bearer ${this.apiKey}` },
        body: options.body,
        timeoutMs: 60_000,
        maxBytes: 16 * 1024 * 1024,
        fetch: this.fetch,
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        throw new ConfigError(
          `${this.url} rejected MULTIX_API_KEY (invalid API key). Check it in the API keys card at ${this.url}/dashboard.`,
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

  /** `id` is a file id or a `multix://media/…` reference. */
  asset(id: string): Promise<LibraryAsset> {
    return this.call(`/library/assets/${encodeURIComponent(bareId(id))}`);
  }

  /** The link opens the file for anyone who has it: never log it. */
  link(id: string, seconds?: string): Promise<DownloadLink> {
    const query = seconds ? `?expires_seconds=${encodeURIComponent(seconds)}` : "";
    return this.call(`/library/assets/${encodeURIComponent(bareId(id))}/download${query}`);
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
}
