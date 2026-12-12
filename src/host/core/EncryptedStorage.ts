import { base64ToBytes, bytesToBase64 } from '../../sqlite/base64.js';
import { decodeUtf8, encodeUtf8 } from '../../sqlite/textDecoder.js';
import type { DataCipher, StorageAdapter } from './services.js';

/** What to do with stored data that cannot be decrypted. */
export type UnreadablePolicy = 'fail' | 'reset';

export interface EncryptedStorageOptions {
  /**
   * Whether to encrypt, asked on every call. While it answers false, values
   * pass through as they are: for a storage whose data is not on the device
   * at all, such as a server fallback in Lynx Explorer. Defaults to always.
   */
  when?: () => boolean;
  /**
   * A value saved before encryption was turned on: `encrypt` (the default)
   * returns it and saves it again encrypted; `refuse` fails.
   */
  plain?: 'encrypt' | 'refuse';
  /**
   * A value that cannot be decrypted (the key is gone, or the bytes were
   * changed): `fail` (the default) throws; `reset` deletes it, calls
   * `onReset`, and reads it as missing.
   */
  unreadable?: UnreadablePolicy;
  /** Told about each value deleted by `unreadable: 'reset'`. */
  onReset?: (error: unknown, key: string) => void;
}

/** Marks a value sealed by this class, format 1. */
const PREFIX = 'superapp-enc1:';

/**
 * Encrypts every value before another `StorageAdapter` keeps it, and
 * decrypts it on the way back: a decorator, so it works over any storage.
 *
 *   new EncryptedStorage(new NativeStorage(), new NativeCipher({ keyAlias: 'superapp-storage' }))
 *
 * Keys are not encrypted; values are, as UTF-8 then base64 text. Values
 * saved before encryption are converted the first time they are read.
 */
export class EncryptedStorage implements StorageAdapter {
  private readonly inner: StorageAdapter;
  private readonly cipher: DataCipher;
  private readonly when: () => boolean;
  private readonly plain: 'encrypt' | 'refuse';
  private readonly unreadable: UnreadablePolicy;
  private readonly onReset?: (error: unknown, key: string) => void;

  constructor(
    inner: StorageAdapter,
    cipher: DataCipher,
    options: EncryptedStorageOptions = {},
  ) {
    this.inner = inner;
    this.cipher = cipher;
    this.when = options.when ?? (() => true);
    this.plain = options.plain ?? 'encrypt';
    this.unreadable = options.unreadable ?? 'fail';
    this.onReset = options.onReset;
  }

  async get(key: string): Promise<string | null> {
    const stored = await this.inner.get(key);
    if (stored === null || stored === undefined || !this.when()) {
      return stored ?? null;
    }
    if (!stored.startsWith(PREFIX)) {
      if (this.plain === 'refuse') {
        throw new Error(`The saved value for "${key}" is not encrypted.`);
      }
      try {
        await this.inner.set(key, await this.seal(stored));
      } catch {
        // Converted on a later read instead; the value itself is fine.
      }
      return stored;
    }
    try {
      const sealed = base64ToBytes(stored.slice(PREFIX.length));
      return decodeUtf8(await this.cipher.decrypt(sealed));
    } catch (error) {
      if (this.unreadable === 'reset') {
        await this.inner.remove(key);
        this.onReset?.(error, key);
        return null;
      }
      throw Object.assign(
        new Error(
          `The saved value for "${key}" could not be decrypted: it was changed, or the key is gone.`,
        ),
        { cause: error },
      );
    }
  }

  async set(key: string, value: string): Promise<void> {
    await this.inner.set(key, this.when() ? await this.seal(value) : value);
  }

  async remove(key: string): Promise<void> {
    await this.inner.remove(key);
  }

  private async seal(value: string): Promise<string> {
    return PREFIX + bytesToBase64(await this.cipher.encrypt(encodeUtf8(value)));
  }
}
