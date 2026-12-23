/**
 * Where a piece of catalogue data came from and which exact content was read.
 * Shared by provider discovery and any other external listing: a revision is
 * a hash of the content, so two readers that saw the same data report the
 * same revision whatever the order the source listed it in.
 * Runtime-neutral (Web Crypto, no node:* imports).
 */

export interface Provenance {
  /** The URL that was read (never with a credential in it). */
  source_url: string;
  /**
   * provider_api: the provider's own listing or schema endpoint.
   * external_feed: a third party's data about providers (display only).
   */
  source_kind: "provider_api" | "external_feed";
  /** When this content was last read successfully (ISO 8601). */
  fetched_at: string;
  /** `sha256:<16 hex>` of the canonical content. */
  revision: string;
}

/** JSON with object keys sorted at every level, so equal content gives equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Short content hash of a JSON value: `sha256:<16 hex>`. */
export async function contentRevision(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}
