import type { DataCipher } from '../host/core/services.js';
import type { SnapshotStore } from './SqliteEngine.js';

export interface EncryptedSnapshotsOptions {
  /**
   * What to do with a database saved before encryption was turned on:
   * `encrypt` (the default) saves it again encrypted, at once, and uses it;
   * `refuse` fails, so nothing unencrypted is ever opened.
   */
  plain?: 'encrypt' | 'refuse';
  /**
   * A file that cannot be decrypted (the key is gone, or the bytes were
   * changed): `fail` (the default) stops the engine from starting, so the
   * file is kept for someone to recover; `reset` calls `onReset` and starts
   * an empty database, which replaces the file at the next save.
   */
  unreadable?: 'fail' | 'reset';
  /** Told when `unreadable: 'reset'` gives up on the saved database. */
  onReset?: (error: unknown) => void;
}

/** "SAE1": a database sealed by this class, format 1. */
const MAGIC = [0x53, 0x41, 0x45, 0x31];
/** Every SQLite file starts with these 16 bytes. */
const SQLITE_HEADER = [
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74,
  0x20, 0x33, 0x00,
];

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((byte, i) => bytes[i] === byte);
}

/**
 * Encrypts the database file before another snapshot store keeps it, and
 * decrypts it when it is loaded: a decorator around any `SnapshotStore`.
 *
 *   new EncryptedSnapshots(new StorageSnapshots(new NativeStorage()), new NativeCipher())
 *
 * The key never reaches JavaScript when the cipher is native. By default a
 * file that cannot be decrypted (another key, changed bytes) makes loading
 * fail, so the engine does not start on an empty database and overwrite it;
 * `unreadable: 'reset'` starts afresh instead and says so.
 */
export class EncryptedSnapshots implements SnapshotStore {
  private readonly inner: SnapshotStore;
  private readonly cipher: DataCipher;
  private readonly plain: 'encrypt' | 'refuse';
  private readonly unreadable: 'fail' | 'reset';
  private readonly onReset?: (error: unknown) => void;

  constructor(
    inner: SnapshotStore,
    cipher: DataCipher,
    options: EncryptedSnapshotsOptions = {},
  ) {
    this.inner = inner;
    this.cipher = cipher;
    this.plain = options.plain ?? 'encrypt';
    this.unreadable = options.unreadable ?? 'fail';
    this.onReset = options.onReset;
  }

  async load(): Promise<Uint8Array | null> {
    const stored = await this.inner.load();
    if (!stored || stored.length === 0) {
      return null;
    }
    if (startsWith(stored, MAGIC)) {
      try {
        return await this.cipher.decrypt(stored.subarray(MAGIC.length));
      } catch (error) {
        if (this.unreadable === 'reset') {
          this.onReset?.(error);
          return null;
        }
        throw Object.assign(
          new Error(
            'The saved database could not be decrypted: it was changed, or the key is gone.',
          ),
          { cause: error },
        );
      }
    }
    if (startsWith(stored, SQLITE_HEADER)) {
      if (this.plain === 'refuse') {
        throw new Error('The saved database is not encrypted.');
      }
      // Saved before encryption was turned on: replace it with the sealed copy now.
      await this.inner.save(await this.seal(stored));
      return stored;
    }
    const junk = new Error('The saved database is neither encrypted nor a SQLite file.');
    if (this.unreadable === 'reset') {
      this.onReset?.(junk);
      return null;
    }
    throw junk;
  }

  async save(database: Uint8Array): Promise<void> {
    await this.inner.save(await this.seal(database));
  }

  private async seal(database: Uint8Array): Promise<Uint8Array> {
    const sealed = await this.cipher.encrypt(database);
    const out = new Uint8Array(MAGIC.length + sealed.length);
    out.set(MAGIC);
    out.set(sealed, MAGIC.length);
    return out;
  }
}
