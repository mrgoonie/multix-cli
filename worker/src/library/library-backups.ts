/**
 * Backups of the library and restores of them, for one account. A backup is
 * made of encrypted files in the account's own bucket (backup-format.ts); its
 * media files stay where they are, and a client may copy them with fresh
 * links. Restoring needs the recovery key, which is shown once when it is made
 * and kept only encrypted, so that backups can be made without asking for it.
 */

import { r2Prefix } from "../accounts/r2-settings.js";
import type { AccountLibraryStub } from "./account-library.js";
import { type BackupListing, backupListing, folderOf, readBackupFile } from "./backup-files.js";
import {
  BACKUP_FILE_RE,
  BACKUP_ID_RE,
  BackupCipher,
  type BackupHeader,
  type BackupManifest,
  type BackupSeal,
  HEADER_NAME,
  type SnapshotPart,
  backupTime,
  corrupt,
  newBackupId,
  newRecoveryKey,
  openHeader,
  parseHeader,
  partName,
  sealHeader,
  sha256Of,
} from "./backup-format.js";
import type { RestoredFile } from "./backup-types.js";
import { restoreView } from "./backup-views.js";
import { bad, isEmpty, text, wholeNumber } from "./input-checks.js";
import { LibraryError, storageCall } from "./library-errors.js";
import type { ConnectedStorage } from "./library-reconciler.js";
import { LIBRARY_SCHEMA_VERSION } from "./library-schema.js";
import { LIBRARY_SNAPSHOT_FORMAT } from "./library-types.js";
import { newId } from "./names.js";
import { parseProjectId } from "./organise-input.js";
import { OLDEST_BACKUP_SCHEMA } from "./snapshot-tables.js";
import { checkValues } from "./snapshot-values.js";

/** Every part is a request or two, and Workers allow 1,000 of them for one call. */
const MAX_PARTS = 400;
const MAX_FILES_PER_CALL = 100;
const LINK_SECONDS = 3_600;
const RESTORE_ID_RE = /^rst_[0-9a-f]{32}$/;
const PART_MIME = "application/octet-stream";

const iso = (time: number): string => new Date(time).toISOString();

/** Encrypts small values under the server's own key, for this account only. */
export interface AccountSealer {
  seal(name: string, value: string): Promise<string>;
  /** Null when it cannot be read any more, such as after the server's key was replaced. */
  open(name: string, sealed: string): Promise<string | null>;
}
const SEALED_AS = "library-recovery-key";

export interface BackupDeps {
  index: AccountLibraryStub;
  storage(): Promise<ConnectedStorage>;
  /** The account's own folder under a directory of the bucket. */
  folder(directory: string): Promise<string>;
  sealer: AccountSealer;
  now(): number;
}

interface OpenBackup {
  id: string;
  folder: string;
  storage: ConnectedStorage;
  header: BackupHeader;
  manifest: BackupManifest;
  seal: BackupSeal;
}

/** Where the files of each bucket of a backup are now. */
type StorageMap = Record<string, "connected" | "keep">;

export class LibraryBackups {
  constructor(private readonly deps: BackupDeps) {}

  private get index(): AccountLibraryStub {
    return this.deps.index;
  }

  /** Start using a recovery key: a new one, or one the account has from another server. */
  async setRecoveryKey(input: { recovery_key?: unknown; replace?: unknown } = {}) {
    const given = text(input.recovery_key, "recovery_key", 100);
    const recoveryKey = given ?? (await newRecoveryKey());
    const cipher = await cipherOf(recoveryKey);
    const { sealer } = this.deps;
    const saved = await this.index.saveRecoveryKey(
      await sealer.seal(SEALED_AS, recoveryKey.trim().toLowerCase()),
      input.replace === true,
    );
    if (!saved) {
      throw new LibraryError(
        "recovery_key_exists",
        "There is a recovery key already. With a new one, earlier backups still need the old key: repeat with replace: true if you have it, or do not need them",
      );
    }
    return {
      key_id: cipher.keyId,
      /** Only here, and only for a new key: it cannot be shown again. */
      recovery_key: given ? null : recoveryKey,
    };
  }

  private async savedCipher(): Promise<BackupCipher | null> {
    const sealed = await this.index.recoveryKey();
    const key = sealed && (await this.deps.sealer.open(SEALED_AS, sealed));
    return key ? cipherOf(key) : null;
  }

  private async requireCipher(given?: string): Promise<BackupCipher> {
    const cipher = given ? await cipherOf(given) : await this.savedCipher();
    if (cipher) return cipher;
    throw new LibraryError(
      "recovery_key_needed",
      "There is no recovery key on this server: create one before the first backup, or give the one the backup was made with",
    );
  }

  private async root(storage: ConnectedStorage): Promise<string> {
    return `${await this.deps.folder(r2Prefix(storage.settings))}/backups`;
  }

  /** Back up the whole library, or one project, as it is now. */
  async create(input: { project_id?: unknown } = {}) {
    const startedAt = this.deps.now();
    const projectId = isEmpty(input.project_id) ? null : (parseProjectId(input.project_id) ?? null);
    const [cipher, storage] = await Promise.all([this.requireCipher(), this.deps.storage()]);
    const id = newBackupId(startedAt);
    const folder = `${await this.root(storage)}/${id}`;
    const staged = await this.index.stageSnapshot(id, projectId);
    if (!staged) throw new LibraryError("project_not_found", "Project not found");
    try {
      if (staged.parts.length > MAX_PARTS) {
        throw new LibraryError(
          "limit_reached",
          "The library is too large for one backup: back up its projects one by one",
        );
      }
      const salt = crypto.getRandomValues(new Uint8Array(32));
      const seal = await cipher.forBackup(id, salt);
      const parts: BackupManifest["parts"] = [];
      const save = async (name: string, body: Uint8Array | string, mime: string) =>
        storageCall(() =>
          storage.client.putObject(storage.binding.bucket, `${folder}/${name}`, body, mime),
        );
      for (const [i, { table, rows }] of staged.parts.entries()) {
        const json = await this.index.snapshotPart(id, i + 1);
        if (json === null) throw new LibraryError("storage_error", "The backup was interrupted");
        const name = partName(i + 1);
        const sealed = await seal.seal(name, json);
        await save(name, sealed, PART_MIME);
        const sha256 = await sha256Of(sealed);
        parts.push({ name, table, rows, bytes: sealed.byteLength, sha256 });
      }
      const manifest: BackupManifest = {
        format: LIBRARY_SNAPSHOT_FORMAT,
        schema_version: LIBRARY_SCHEMA_VERSION,
        project: staged.project,
        counts: staged.counts,
        storage: staged.storage,
        parts,
      };
      const header = await sealHeader(cipher, seal, id, salt, manifest);
      await save(HEADER_NAME, JSON.stringify(header), "application/json");
      await this.index.noteBackup({ id, createdAt: backupTime(id), projectId });
      return {
        ...contents(id, manifest, this.deps.now()),
        key_id: cipher.keyId,
        folder,
        parts: parts.length,
        bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
        seconds: (this.deps.now() - startedAt) / 1000,
        /** Files that were on their way and are not in it. */
        not_included: {
          pending_jobs: staged.pendingJobs,
          pending_uploads: staged.pendingUploads,
        },
      };
    } finally {
      await this.index.dropStage(id);
    }
  }

  /** Backups in the connected bucket, newest first. */
  async list() {
    const [sealed, storage] = await Promise.all([this.index.recoveryKey(), this.deps.storage()]);
    const cipher = sealed ? await this.savedCipher().catch(() => null) : null;
    const root = await this.root(storage);
    const { backups, truncated } = await storageCall(() => backupListing(storage, root));
    const now = this.deps.now();
    const latest = backups.find((backup) => backup.complete);
    return {
      recovery_key: { configured: cipher !== null, key_id: cipher?.keyId ?? null },
      folder: root,
      /** Age of the newest complete backup; null without one. */
      latest_age_seconds: latest ? ageSeconds(latest.id, now) : null,
      backups: backups.map((backup) => listed(backup, now)),
      truncated,
    };
  }

  /** Links to the encrypted files of a backup, to keep a copy elsewhere. */
  async download(id: unknown) {
    const backupId = backupIdOf(id);
    const storage = await this.deps.storage();
    const folder = `${await this.root(storage)}/${backupId}`;
    const { bucket } = storage.binding;
    const { backups } = await storageCall(() => backupListing(storage, folder, true));
    const [found] = backups;
    if (!found) throw notFound();
    if (!found.complete) throw incomplete([HEADER_NAME]);
    const files = await Promise.all(
      found.files.map(async ({ name, bytes }) => ({
        name,
        bytes,
        url: await storage.client.presignGet(bucket, `${folder}/${name}`, LINK_SECONDS, name),
      })),
    );
    return { ...listed(found, this.deps.now()), files, expires_at: this.linkEnd() };
  }

  private linkEnd = (): string => iso(this.deps.now() + LINK_SECONDS * 1000);

  /** The media files a backup is about, some at a time, with links where the bucket is connected. */
  async files(id: unknown, input: { cursor?: unknown } = {}) {
    const cursor = /^(\d{1,5})\.(\d{1,7})$/.exec(
      isEmpty(input.cursor) ? "0.0" : String(input.cursor),
    );
    if (!cursor) bad("cursor is not valid: pass next_cursor of the previous page unchanged");
    const backup = await this.open(id, await this.requireCipher());
    const { manifest, storage } = backup;
    let [at, row] = [Number(cursor?.[1]), Number(cursor?.[2])];
    while (at < manifest.parts.length && manifest.parts[at]?.table !== "asset_versions") at++;
    const part = manifest.parts[at];
    if (!part) return { files: [], next_cursor: null, expires_at: this.linkEnd() };
    const { columns, rows } = await this.readPart(backup, part);
    const page = rows.slice(row, row + MAX_FILES_PER_CALL);
    const files = await Promise.all(
      page.map(async (values) => {
        const of = (name: string) => values[columns.indexOf(name)] ?? null;
        const here = of("binding_id") === storage.binding.id;
        return {
          asset_id: of("asset_id") as string,
          version: of("version") as number,
          bytes: of("bytes") as number,
          sha256: of("sha256") as string | null,
          /** null: the file is in a bucket that is not connected. */
          url: here
            ? await storage.client.presignGet(
                storage.binding.bucket,
                String(of("object_key")),
                LINK_SECONDS,
              )
            : null,
        };
      }),
    );
    row += page.length;
    const more = row < rows.length ? `${at}.${row}` : `${at + 1}.0`;
    const last = row >= rows.length && manifest.parts[at + 1]?.table !== "asset_versions";
    return { files, next_cursor: last ? null : more, expires_at: this.linkEnd() };
  }

  /** Links to send the files of a backup from elsewhere to the connected bucket with. */
  async upload(id: unknown, input: { files?: unknown }) {
    const backupId = backupIdOf(id);
    const listed = Array.isArray(input.files) ? input.files : [];
    if (listed.length === 0 || listed.length > MAX_FILES_PER_CALL) {
      bad(`files must be a list of 1 to ${MAX_FILES_PER_CALL} files`);
    }
    const storage = await this.deps.storage();
    const folder = `${await this.root(storage)}/${backupId}`;
    const files = (listed as Record<string, unknown>[]).map((file) => {
      const { name, sha256 } = file ?? {};
      if (typeof name !== "string" || !BACKUP_FILE_RE.test(name)) {
        bad("files: only the files of a backup, such as part-00001.bin");
      }
      if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
        bad("files: sha256 must be 64 hex characters");
      }
      const bytes = wholeNumber(file.bytes, "files: bytes", 1, 16_000_000);
      return { name: name as string, bytes, sha256: sha256 as string };
    });
    const send = files.map(async ({ name, bytes, sha256 }) => ({
      name,
      send: {
        method: "PUT",
        ...(await storage.client.presignPut(
          storage.binding.bucket,
          `${folder}/${name}`,
          { bytes, sha256, mime: PART_MIME },
          LINK_SECONDS,
        )),
        expires_at: this.linkEnd(),
      },
    }));
    return { id: backupId, files: await Promise.all(send) };
  }

  /** Delete the encrypted files of a backup. Media files are not touched. */
  async remove(id: unknown) {
    const backupId = backupIdOf(id);
    const storage = await this.deps.storage();
    const folder = `${await this.root(storage)}/${backupId}`;
    const { backups } = await storageCall(() => backupListing(storage, folder, true));
    const [found] = backups;
    if (!found) throw notFound();
    // The header first: what is left of an interrupted deletion is no backup any more.
    const names = found.files.map(({ name }) => name).sort();
    for (const name of names) {
      await storageCall(() =>
        storage.client.deleteObject(storage.binding.bucket, `${folder}/${name}`),
      );
    }
    await this.index.forgetBackup(backupId);
    return { deleted: true, id: backupId };
  }

  private async open(id: unknown, cipher: BackupCipher, path?: string): Promise<OpenBackup> {
    const backupId = backupIdOf(id);
    const storage = await this.deps.storage();
    const folder = path ?? `${await this.root(storage)}/${backupId}`;
    const body = await storageCall(() => readBackupFile(storage, `${folder}/${HEADER_NAME}`));
    if (!body) {
      const { backups } = await storageCall(() => backupListing(storage, folder, true));
      throw backups.length > 0 ? incomplete([HEADER_NAME]) : notFound();
    }
    const header = parseHeader(new TextDecoder().decode(body), backupId);
    const { seal, manifest } = await openHeader(cipher, header);
    return { id: backupId, folder, storage, header, manifest, seal };
  }

  private async readPart(
    { storage, folder, seal }: OpenBackup,
    { name, bytes, sha256, table, rows }: BackupManifest["parts"][number],
  ): Promise<SnapshotPart & { json: string }> {
    const body = await storageCall(() => readBackupFile(storage, `${folder}/${name}`));
    if (!body) throw incomplete([name]);
    if (body.byteLength !== bytes || (await sha256Of(body)) !== sha256) {
      throw corrupt(`${name} is not the file that was written`);
    }
    let json: string;
    let part: SnapshotPart;
    try {
      json = await seal.open(name, body);
      part = JSON.parse(json) as SnapshotPart;
      if (part.table !== table || part.rows.length !== rows) throw new Error("another part");
    } catch {
      throw corrupt(`${name} cannot be read`);
    }
    checkValues(part);
    return { ...part, json };
  }

  /**
   * Restore a backup, or with `preview` only check it. Every file of the
   * backup is read and verified before the library is changed, and the rows
   * then arrive all at once. Repeating it adds only what is not there.
   */
  async restore(input: {
    backup_id?: unknown;
    path?: unknown;
    recovery_key?: unknown;
    storage_map?: unknown;
    preview?: unknown;
  }) {
    const startedAt = this.deps.now();
    const given = text(input.recovery_key, "recovery_key", 100);
    const path = isEmpty(input.path) ? undefined : folderOf(input.path);
    const backup = await this.open(input.backup_id, await this.requireCipher(given), path);
    const { manifest, storage } = backup;
    const { schema_version: schema } = manifest;
    if (manifest.format !== LIBRARY_SNAPSHOT_FORMAT || schema > LIBRARY_SCHEMA_VERSION) {
      throw new LibraryError(
        "backup_unsupported",
        `The backup is from a newer server (library schema ${schema}, here ${LIBRARY_SCHEMA_VERSION}): update this server, then restore it`,
      );
    }
    if (schema < OLDEST_BACKUP_SCHEMA) {
      throw new LibraryError(
        "backup_unsupported",
        `The backup is from an older server (library schema ${schema}), and this one reads ${OLDEST_BACKUP_SCHEMA} and later: restore it with that version of multix, then make a new backup`,
      );
    }
    const map = parseStorageMap(input.storage_map);
    const places = manifest.storage.map((place) => ({
      ...place,
      action:
        place.id === storage.binding.id
          ? ("same" as const)
          : (map[place.id] ?? map["*"] ?? ("unknown" as const)),
    }));
    const id = newId("rst");
    const preview = input.preview === true;
    const undecided = places.filter(({ action }) => action === "unknown");
    if (undecided.length > 0 && !preview) {
      const names = undecided.map((place) => `${place.id} (${place.bucket}, ${place.endpoint})`);
      throw new LibraryError(
        "storage_map_needed",
        `The files of this backup are in another bucket than the connected one: ${names.join("; ")}. Say for each in storage_map: "connected" when its files are, or will be copied, under the same keys in ${storage.binding.bucket}; "keep" to leave them where they are`,
      );
    }
    let staged = 0;
    try {
      const problems: LibraryError[] = [];
      for (const part of manifest.parts) {
        try {
          const { json } = await this.readPart(backup, part);
          staged++;
          if (!preview && problems.length === 0) {
            await this.index.stageRestorePart(id, staged, json);
          }
        } catch (error) {
          if (!(error instanceof LibraryError) || error.code === "storage_error") throw error;
          problems.push(error);
        }
      }
      const [first] = problems;
      if (first) {
        const lost = problems.filter(({ code }) => code === "backup_incomplete").length;
        if (problems.length === 1) throw first;
        throw new LibraryError(
          first.code,
          `Nothing was restored: of ${manifest.parts.length} files of the backup, ${lost} are missing and ${problems.length - lost} are damaged`,
        );
      }
      const checked = contents(backup.id, manifest, this.deps.now());
      if (preview) {
        return { preview: true as const, ...checked, storage: places, parts: staged };
      }
      const restored = await this.index.commitRestore(id, {
        backupId: backup.id,
        snapshotAt: backupTime(backup.id),
        schemaVersion: schema,
        project: manifest.project,
        counts: manifest.counts,
        parts: staged,
        startedAt,
        connected: storage.binding,
        moved: places.flatMap(({ id: from, action }) => (action === "connected" ? [from] : [])),
      });
      if ("damaged" in restored) throw new LibraryError("backup_corrupt", restored.damaged);
      return { preview: false as const, ...restoreView(restored) };
    } finally {
      if (!preview) await this.index.dropStage(id);
    }
  }

  async restores() {
    return { restores: (await this.index.restores()).map(restoreView) };
  }

  async restored(id: unknown) {
    const restore = await this.index.restore(restoreIdOf(id));
    if (!restore) throw noRestore();
    return restoreView(restore);
  }

  /** Look again for files that were not in the bucket. */
  async recheck(id: unknown) {
    const restore = await this.index.recheckRestore(restoreIdOf(id));
    if (!restore) throw noRestore();
    return restoreView(restore);
  }

  /**
   * Restored files the bucket does not have, with links to send them to. Links
   * for files that are different there are not given: nothing is overwritten.
   */
  async missing(id: unknown, input: { cursor?: unknown } = {}) {
    const [restore, storage] = await Promise.all([
      this.index.restore(restoreIdOf(id)),
      this.deps.storage(),
    ]);
    if (!restore) throw noRestore();
    if (restore.bindingId !== storage.binding.id) {
      throw new LibraryError(
        "storage_disconnected",
        "This restore was made for a bucket that is no longer connected",
      );
    }
    const cursor = isEmpty(input.cursor)
      ? null
      : /^(med_[0-9a-f]{32}):(\d{1,9})$/.exec(String(input.cursor));
    if (cursor === null && !isEmpty(input.cursor)) {
      bad("cursor is not valid: pass next_cursor of the previous page unchanged");
    }
    const after = cursor ? { assetId: cursor[1] as string, version: Number(cursor[2]) } : undefined;
    const files = await this.index.restoreFiles(restore.id, ["missing"], MAX_FILES_PER_CALL, after);
    const last = files.at(-1);
    const view = async ({ assetId, version, name, key, bytes, mime, sha256 }: RestoredFile) => ({
      asset_id: assetId,
      version,
      name,
      bytes,
      sha256,
      send: {
        method: "PUT",
        ...(await storage.client.presignPut(
          storage.binding.bucket,
          key,
          { bytes, mime: mime ?? PART_MIME, ...(sha256 ? { sha256 } : {}) },
          LINK_SECONDS,
        )),
        expires_at: this.linkEnd(),
      },
    });
    return {
      files: await Promise.all(files.map(view)),
      next_cursor:
        last && files.length === MAX_FILES_PER_CALL ? `${last.assetId}:${last.version}` : null,
    };
  }
}

const ageSeconds = (id: string, now: number): number =>
  Math.max(0, Math.round((now - backupTime(id)) / 1000));

/** What a backup says about itself once it is decrypted. */
function contents(id: string, manifest: BackupManifest, now: number) {
  const { counts, storage, schema_version, project } = manifest;
  return {
    id,
    created_at: iso(backupTime(id)),
    age_seconds: ageSeconds(id, now),
    schema_version,
    project,
    counts,
    files: storage.reduce((sum, { files }) => sum + files, 0),
    file_bytes: storage.reduce((sum, { bytes }) => sum + bytes, 0),
  };
}

const listed = ({ id, complete, bytes, files }: BackupListing, now: number) => ({
  id,
  created_at: iso(backupTime(id)),
  age_seconds: ageSeconds(id, now),
  /** false: it was cut off while it was made, copied or deleted, and cannot be restored. */
  complete,
  bytes,
  parts: files.filter(({ name }) => name !== HEADER_NAME).length,
});

async function cipherOf(recoveryKey: string): Promise<BackupCipher> {
  const cipher = await BackupCipher.of(recoveryKey);
  return cipher ?? bad("recovery_key is not complete or has a typing error (mxrk_…)");
}

function backupIdOf(id: unknown): string {
  if (typeof id === "string" && BACKUP_ID_RE.test(id)) return id;
  throw notFound();
}
function restoreIdOf(id: unknown): string {
  if (typeof id === "string" && RESTORE_ID_RE.test(id)) return id;
  throw noRestore();
}
const notFound = () => new LibraryError("backup_not_found", "Backup not found in this bucket");
const noRestore = () => new LibraryError("restore_not_found", "Restore not found");
const incomplete = (names: string[]) =>
  new LibraryError(
    "backup_incomplete",
    `The backup is not complete, so nothing was restored: ${names.join(", ")} is not there`,
  );

function parseStorageMap(value: unknown): StorageMap {
  if (isEmpty(value)) return {};
  const map = typeof value === "string" ? { "*": value } : value;
  const valid =
    typeof map === "object" &&
    map !== null &&
    Object.values(map).every((place) => place === "connected" || place === "keep");
  if (!valid)
    bad('storage_map must be "connected" or "keep", or give one of them for each sb_… id');
  return map as StorageMap;
}
