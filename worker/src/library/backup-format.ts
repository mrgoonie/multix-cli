/**
 * The files of a library backup and how they are encrypted. Standard
 * primitives only: HKDF-SHA-256 derives a key for each backup from the
 * recovery key and a random salt, and AES-256-GCM encrypts every file with it
 * under a fresh 96-bit IV. The additional data binds each file to its backup
 * and its place in it, so files cannot be swapped or renamed unnoticed.
 *
 *   part-00001.bin …  IV + encrypted JSON of one SnapshotPart
 *   backup.json       BackupHeader; written last, so a backup without it is not complete
 *
 * Whoever has the recovery key can read a backup without multix: see
 * docs-site guides/library-backups.
 */

import { base64ToBytes, bytesToBase64 } from "../accounts/base64.js";
import { LibraryError } from "./library-errors.js";
import type { LIBRARY_SNAPSHOT_FORMAT, StorageBinding } from "./library-types.js";

export const BACKUP_FORMAT = "multix.library-backup/v1";
export const HEADER_NAME = "backup.json";
/** `bkp_<UTC time>_<random>`: sorts by age, and tells it before anything is decrypted. */
export const BACKUP_ID_RE = /^bkp_(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z_[0-9a-f]{16}$/;
export const BACKUP_FILE_RE = /^(?:backup\.json|part-\d{5}\.bin)$/;
const RECOVERY_KEY_RE = /^mxrk_([0-9a-f]{64})_([0-9a-f]{8})$/;
const IV_BYTES = 12;

export interface SnapshotPart {
  table: string;
  columns: string[];
  rows: (string | number | null)[][];
}

export interface BackupManifest {
  format: typeof LIBRARY_SNAPSHOT_FORMAT;
  /** Schema of the library it was written from. */
  schema_version: number;
  /** The one project it holds; null: the whole library. */
  project: { id: string; name: string } | null;
  counts: Record<string, number>;
  /** Buckets the files are in, with how many. */
  storage: (StorageBinding & { files: number; bytes: number })[];
  parts: { name: string; table: string; rows: number; bytes: number; sha256: string }[];
}

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  id: string;
  created_at: string;
  /** Tells which recovery key opens it, without helping to guess it. */
  key_id: string;
  salt: string;
  /** Base64 of IV + encrypted JSON of the BackupManifest. */
  manifest: string;
}

const encoder = new TextEncoder();
export const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

export async function sha256Of(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}

export const partName = (index: number): string => `part-${String(index).padStart(5, "0")}.bin`;

export function newBackupId(at: number): string {
  const time = new Date(at).toISOString().replace(/[-:]|\.\d+/g, "");
  return `bkp_${time}_${hex(crypto.getRandomValues(new Uint8Array(8)))}`;
}

/** When the backup with this id was made (epoch ms). */
export function backupTime(id: string): number {
  const [, y, mo, d, h, mi, s] = BACKUP_ID_RE.exec(id) ?? [];
  return Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
}

/** The last 8 characters are a checksum, so a mistyped key is told apart from a wrong one. */
export async function newRecoveryKey(): Promise<string> {
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  return `mxrk_${secret}_${(await sha256Of(encoder.encode(secret))).slice(0, 8)}`;
}

/** Encrypts and decrypts with one recovery key. */
export class BackupCipher {
  private constructor(
    private readonly secret: CryptoKey,
    readonly keyId: string,
  ) {}

  /** Undefined when the text is not a recovery key. */
  static async of(recoveryKey: string): Promise<BackupCipher | undefined> {
    const [, secret, checksum] = RECOVERY_KEY_RE.exec(recoveryKey.trim().toLowerCase()) ?? [];
    if (!secret || !checksum) return undefined;
    if (!(await sha256Of(encoder.encode(secret))).startsWith(checksum)) return undefined;
    const key = await crypto.subtle.importKey("raw", fromHex(secret), "HKDF", false, [
      "deriveBits",
      "deriveKey",
    ]);
    const id = await crypto.subtle.deriveBits(hkdf(new Uint8Array(), "key-id"), key, 64);
    return new BackupCipher(key, hex(new Uint8Array(id)));
  }

  /** What encrypts one backup, or decrypts it. */
  async forBackup(id: string, salt: Uint8Array): Promise<BackupSeal> {
    const key = await crypto.subtle.deriveKey(
      hkdf(salt, "backup"),
      this.secret,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    return new BackupSeal(key, id);
  }
}

const hkdf = (salt: Uint8Array, purpose: string) => ({
  name: "HKDF",
  hash: "SHA-256",
  salt: salt as BufferSource,
  info: encoder.encode(`${BACKUP_FORMAT} ${purpose}`),
});

export class BackupSeal {
  constructor(
    private readonly key: CryptoKey,
    private readonly id: string,
  ) {}

  private gcm(iv: Uint8Array, name: string) {
    const additionalData = encoder.encode([BACKUP_FORMAT, this.id, name].join("\n"));
    return { name: "AES-GCM", iv: iv as BufferSource, additionalData };
  }

  async seal(name: string, text: string): Promise<Uint8Array> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const body = await crypto.subtle.encrypt(this.gcm(iv, name), this.key, encoder.encode(text));
    const sealed = new Uint8Array(IV_BYTES + body.byteLength);
    sealed.set(iv);
    sealed.set(new Uint8Array(body), IV_BYTES);
    return sealed;
  }

  /** Throws when a single bit is not what was sealed under this name. */
  async open(name: string, sealed: Uint8Array): Promise<string> {
    const iv = sealed.slice(0, IV_BYTES);
    const body = sealed.slice(IV_BYTES);
    const plain = await crypto.subtle.decrypt(this.gcm(iv, name), this.key, body as BufferSource);
    return new TextDecoder().decode(plain);
  }
}

export async function sealHeader(
  cipher: BackupCipher,
  seal: BackupSeal,
  id: string,
  salt: Uint8Array,
  manifest: BackupManifest,
): Promise<BackupHeader> {
  return {
    format: BACKUP_FORMAT,
    id,
    created_at: new Date(backupTime(id)).toISOString(),
    key_id: cipher.keyId,
    salt: bytesToBase64(salt),
    manifest: bytesToBase64(await seal.seal(HEADER_NAME, JSON.stringify(manifest))),
  };
}

export const corrupt = (detail: string): LibraryError =>
  new LibraryError("backup_corrupt", `The backup is damaged and nothing was restored: ${detail}`);

/** Read `backup.json` of backup `id`; throws LibraryError when it is not one this server knows. */
export function parseHeader(text: string, id: string): BackupHeader {
  let header: Partial<Record<keyof BackupHeader, unknown>> | null = null;
  try {
    header = JSON.parse(text);
  } catch {
    // Answered below.
  }
  if (!header || typeof header.format !== "string") throw corrupt(`${HEADER_NAME} is unreadable`);
  if (header.format !== BACKUP_FORMAT) {
    throw new LibraryError(
      "backup_unsupported",
      `This server reads ${BACKUP_FORMAT}, and the backup is ${header.format.slice(0, 40)}: update the server`,
    );
  }
  const texts = [header.key_id, header.salt, header.manifest];
  if (header.id !== id || texts.some((value) => typeof value !== "string")) {
    throw corrupt(`${HEADER_NAME} belongs to another backup or is cut off`);
  }
  return header as unknown as BackupHeader;
}

export async function openHeader(
  cipher: BackupCipher,
  header: BackupHeader,
): Promise<{ seal: BackupSeal; manifest: BackupManifest }> {
  if (header.key_id !== cipher.keyId) {
    throw new LibraryError(
      "wrong_recovery_key",
      "This backup was made with another recovery key: give the one that was shown before it was made",
    );
  }
  try {
    const seal = await cipher.forBackup(header.id, base64ToBytes(header.salt));
    const text = await seal.open(HEADER_NAME, base64ToBytes(header.manifest));
    return { seal, manifest: JSON.parse(text) as BackupManifest };
  } catch {
    throw corrupt(`${HEADER_NAME} does not match its own checksum`);
  }
}
