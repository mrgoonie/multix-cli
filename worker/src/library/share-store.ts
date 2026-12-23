/**
 * Public links of one account. Every read starts with the hash of the link's
 * secret and checks here, in the account's own database, that the link still
 * works, so an expired or revoked one is refused at once and nowhere cached.
 *
 * A pinned link keeps the list of versions it was made with. One that follows
 * its collection looks the files up when it is opened; its rows in
 * `share_items` then only give each file a name that reveals nothing.
 */

import { base64UrlToBytes } from "../accounts/base64.js";
import { pbkdf2 } from "../accounts/local-auth.js";
import { tokensMatch } from "../http-guards.js";
import { ASSET_COLUMNS, type AssetRow, toAsset } from "./asset-row.js";
import type { LibraryIndex } from "./library-index.js";
import type { AssetFilter } from "./library-types.js";
import { newId } from "./names.js";
import {
  ENDED_SHARES_KEPT_MS,
  MAX_ACTIVE_SHARES,
  MAX_PASSWORD_ATTEMPTS,
  MAX_SHARED_FILES,
  PASSWORD_WINDOW_MS,
  type PasswordCheck,
  SHARED_PAGE,
  type Share,
  type ShareKind,
  type ShareRequest,
  type ShareResult,
  type SharedFile,
  type SharedItem,
  type SharedPage,
} from "./share-types.js";

interface ShareRow {
  [column: string]: string | number | null;
  id: string;
  kind: string;
  asset_id: string | null;
  collection_id: string | null;
  title: string;
  pinned: number;
  password_hash: string | null;
  password_salt: string | null;
  password_iterations: number | null;
  attempts: number;
  attempts_since: number | null;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
  files: number;
}

const SELECT =
  "SELECT s.*, (SELECT count(*) FROM share_items i WHERE i.share_id = s.id) AS files FROM shares s";
/** Works now; takes the present time once. */
const ACTIVE = "s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)";
/** Files a working link shows, with `now` twice as parameters; see ShareStore.showing. */
export const SHARED_FILES = `SELECT i.asset_id FROM share_items i JOIN shares s ON s.id = i.share_id
    WHERE ${ACTIVE}
  UNION SELECT c.asset_id FROM collection_assets c JOIN shares s ON s.collection_id = c.collection_id
    WHERE s.pinned = 0 AND ${ACTIVE}`;
/** The files of a pinned link that are still in the library, in the version it was made with. */
const FROM_ITEMS = `FROM share_items i JOIN assets a ON a.id = i.asset_id AND a.trashed_at IS NULL
  JOIN asset_versions v ON v.asset_id = a.id AND v.version = ifnull(i.version, a.current_version)
  WHERE i.share_id = ?`;

const itemName = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

type ItemRow = AssetRow & { item: string };

export class ShareStore {
  constructor(
    private readonly index: LibraryIndex,
    /** The filters that find a collection's files; null when there is no such collection. */
    private readonly collectionFilters: (id: string) => AssetFilter[] | null,
  ) {}

  private get sql() {
    return this.index.sql;
  }

  private toShare(row: ShareRow): Share {
    const pinned = row.pinned === 1;
    const expired = row.expires_at !== null && row.expires_at <= this.index.now();
    return {
      id: row.id,
      kind: row.kind as ShareKind,
      assetId: row.asset_id,
      collectionId: row.collection_id,
      title: row.title,
      pinned,
      files: row.revoked_at !== null || (!pinned && row.collection_id) ? null : Number(row.files),
      password: row.password_hash !== null,
      state: row.revoked_at !== null ? "revoked" : expired ? "expired" : "active",
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  /** Links that stopped working a while ago leave the list. */
  private prune(): void {
    const before = this.index.now() - ENDED_SHARES_KEPT_MS;
    const old = "SELECT id FROM shares WHERE revoked_at < ? OR expires_at < ?";
    this.sql.exec(`DELETE FROM share_items WHERE share_id IN (${old})`, before, before);
    this.sql.exec(`DELETE FROM shares WHERE id IN (${old})`, before, before);
  }

  create(request: ShareRequest): ShareResult {
    const { target, pinned, password } = request;
    this.prune();
    const now = this.index.now();
    const active = this.sql.exec(`SELECT count(*) AS n FROM shares s WHERE ${ACTIVE}`, now)[0];
    if (Number(active?.n) >= MAX_ACTIVE_SHARES) return { problem: "limit_reached" };
    let items: { id: string; version: number | null }[] = [];
    if ("assetId" in target) {
      if (!this.index.getVersion(target.assetId, target.version)) return { problem: "not_found" };
      items = [{ id: target.assetId, version: pinned ? target.version : null }];
    } else {
      const filters = this.collectionFilters(target.collectionId);
      if (!filters) return { problem: "collection_not_found" };
      if (pinned) {
        items = this.index.members(filters, MAX_SHARED_FILES + 1);
        if (items.length === 0) return { problem: "share_empty" };
        if (items.length > MAX_SHARED_FILES) return { problem: "share_too_large" };
      }
    }
    const id = newId("shr");
    this.sql.transaction(() => {
      this.sql.exec(
        `INSERT INTO shares (id, token_hash, kind, asset_id, collection_id, title, pinned,
           password_hash, password_salt, password_iterations, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        request.tokenHash,
        "assetId" in target ? "asset" : "collection",
        "assetId" in target ? target.assetId : null,
        "collectionId" in target ? target.collectionId : null,
        request.title,
        pinned ? 1 : 0,
        password?.hash ?? null,
        password?.salt ?? null,
        password?.iterations ?? null,
        request.lifetime === null ? null : now + request.lifetime,
        now,
      );
      this.addItems(id, items);
    });
    return { share: this.get(id) as Share };
  }

  /** Give files their names in a link; files that have one keep it. */
  private addItems(id: string, items: { id: string; version: number | null }[]): void {
    const rows = items.map(({ id: asset, version }) => [itemName(), asset, version]);
    this.sql.exec(
      `INSERT INTO share_items (share_id, item, position, asset_id, version)
       SELECT ?, json_extract(value, '$[0]'), key, json_extract(value, '$[1]'), json_extract(value, '$[2]')
       FROM json_each(?) WHERE true ON CONFLICT DO NOTHING`,
      id,
      JSON.stringify(rows),
    );
  }

  get(id: string): Share | null {
    const row = this.sql.exec<ShareRow>(`${SELECT} WHERE s.id = ?`, id)[0];
    return row ? this.toShare(row) : null;
  }

  /**
   * Working links that show a file. One to a collection by filter that follows it counts from
   * the first time somebody opened it.
   */
  showing(assetId: string): string[] {
    return this.sql
      .exec<{ id: string }>(
        `SELECT s.id FROM shares s WHERE ${ACTIVE} AND (
           s.id IN (SELECT share_id FROM share_items WHERE asset_id = ?)
           OR (s.pinned = 0 AND s.collection_id IN
             (SELECT collection_id FROM collection_assets WHERE asset_id = ?)))
         ORDER BY s.created_at, s.id`,
        this.index.now(),
        assetId,
        assetId,
      )
      .map((row) => row.id);
  }

  /** Newest first, with those that stopped working in the last weeks. */
  list(): Share[] {
    this.prune();
    return this.sql
      .exec<ShareRow>(`${SELECT} ORDER BY s.created_at DESC, s.id`)
      .map((row) => this.toShare(row));
  }

  private end(where: string, value: string): void {
    this.sql.exec(
      `UPDATE shares SET revoked_at = ?, password_hash = NULL, password_salt = NULL
       WHERE ${where} = ? AND revoked_at IS NULL`,
      this.index.now(),
      value,
    );
    this.sql.exec(
      `DELETE FROM share_items WHERE share_id IN (SELECT id FROM shares WHERE ${where} = ?)`,
      value,
    );
  }

  /** From now on nothing opens it. Safe to repeat. */
  revoke(id: string): ShareResult {
    if (!this.get(id)) return { problem: "share_not_found" };
    this.sql.transaction(() => this.end("id", id));
    return { share: this.get(id) as Share };
  }

  /** The links to a collection end with it. */
  revokeCollection(collectionId: string): void {
    this.end("collection_id", collectionId);
  }

  private working(tokenHash: string): ShareRow | undefined {
    return this.sql.exec<ShareRow>(
      `${SELECT} WHERE s.token_hash = ? AND ${ACTIVE}`,
      tokenHash,
      this.index.now(),
    )[0];
  }

  /** The link behind a secret, or why it stays closed. `unlocked`: the link whose password the visitor gave. */
  private open(tokenHash: string, unlocked: string | null) {
    const row = this.working(tokenHash);
    if (!row) return { state: "gone" } as const;
    if (row.password_hash !== null && row.id !== unlocked) {
      return { state: "locked", id: row.id } as const;
    }
    return { state: "open", row } as const;
  }

  private followed(row: ShareRow): AssetFilter[] | null {
    if (row.pinned === 1 || row.collection_id === null) return null;
    return this.collectionFilters(row.collection_id);
  }

  page(tokenHash: string, unlocked: string | null, page: number): SharedPage {
    const opened = this.open(tokenHash, unlocked);
    if (opened.state !== "open") return opened;
    const { row } = opened;
    const offset = (page - 1) * SHARED_PAGE;
    const filters = this.followed(row);
    let files: SharedFile[];
    if (filters) {
      const found = this.index.members(filters, SHARED_PAGE + 1, offset);
      this.addItems(
        row.id,
        found.map(({ id }) => ({ id, version: null })),
      );
      files = found.flatMap(({ id }) => this.items(row.id, "AND i.asset_id = ?", id));
    } else {
      files = this.items(row.id, "ORDER BY i.position LIMIT ? OFFSET ?", SHARED_PAGE + 1, offset);
    }
    return {
      state: "open",
      id: row.id,
      title: row.title,
      files: files.slice(0, SHARED_PAGE),
      more: files.length > SHARED_PAGE,
    };
  }

  private items(id: string, rest: string, ...params: (string | number)[]): SharedFile[] {
    return this.sql
      .exec<ItemRow>(`SELECT i.item, ${ASSET_COLUMNS} ${FROM_ITEMS} ${rest}`, id, ...params)
      .map((row) => ({ item: row.item, asset: toAsset(row) }));
  }

  /** One file of a link; `gone` too when it left the library or the collection the link follows. */
  item(tokenHash: string, unlocked: string | null, item: string): SharedItem {
    const opened = this.open(tokenHash, unlocked);
    if (opened.state !== "open") return opened;
    const { row } = opened;
    const [file] = this.items(row.id, "AND i.item = ?", item);
    const filters = this.followed(row);
    if (!file || (filters && !this.index.matches(filters, file.asset.id))) return { state: "gone" };
    return { state: "open", file };
  }

  /** Whether a password opens a link. Each try counts before it is checked, so parallel ones do too. */
  async checkPassword(tokenHash: string, password: string): Promise<PasswordCheck> {
    const row = this.working(tokenHash);
    if (!row) return { state: "gone" };
    const { id, password_hash: hash, password_salt: salt, password_iterations: iterations } = row;
    if (hash === null || salt === null || iterations === null) return { state: "open", id };
    const now = this.index.now();
    const since = row.attempts_since ?? 0;
    const fresh = now - since >= PASSWORD_WINDOW_MS;
    if (!fresh && row.attempts >= MAX_PASSWORD_ATTEMPTS) {
      return { state: "busy", retryAt: since + PASSWORD_WINDOW_MS };
    }
    this.sql.exec(
      "UPDATE shares SET attempts = ?, attempts_since = ? WHERE id = ?",
      fresh ? 1 : row.attempts + 1,
      fresh ? now : since,
      id,
    );
    const given = await pbkdf2(password, base64UrlToBytes(salt), iterations);
    if (!(await tokensMatch(given, hash))) return { state: "wrong" };
    // It may have been revoked while the hash was computed.
    if (!this.working(tokenHash)) return { state: "gone" };
    this.sql.exec("UPDATE shares SET attempts = 0, attempts_since = NULL WHERE id = ?", id);
    return { state: "open", id };
  }
}
