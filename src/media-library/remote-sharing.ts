/** The part of the media library client about public links. Runtime-neutral, like remote-library.ts. */

export interface LibraryShare {
  id: string;
  kind: "asset" | "collection";
  asset_id: string | null;
  collection_id: string | null;
  title: string;
  /** False: it follows the file or the collection. */
  pinned: boolean;
  files: number | null;
  password: boolean;
  state: "active" | "expired" | "revoked";
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  /** The bucket has a public address too, which this link cannot close. */
  originals_public: boolean | null;
}

export interface ShareRequest {
  /** File id or reference. */
  id?: string;
  version?: number;
  collection_id?: string;
  title?: string;
  pinned?: boolean;
  password?: string;
  expires_in_seconds?: number;
}

type Call = <T>(
  path: string,
  options?: { method?: "GET" | "POST" | "DELETE"; body?: unknown },
) => Promise<T>;

export class RemoteSharing {
  constructor(private readonly call: Call) {}

  list(): Promise<{ shares: LibraryShare[] }> {
    return this.call("/library/shares");
  }

  /** `url` opens the files for anyone who has it, and this is its only copy: never log it. */
  create(request: ShareRequest): Promise<{ share: LibraryShare; url: string }> {
    return this.call("/library/shares", { method: "POST", body: request });
  }

  revoke(id: string): Promise<{ revoked: boolean; share: LibraryShare }> {
    return this.call(`/library/shares/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
}
