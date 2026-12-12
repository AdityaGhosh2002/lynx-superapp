import type { HostStorage } from '../../index.js';
import type { StorageAdapter } from './services.js';

/** Strategy: storage that lasts only while the shell is running. */
export class MemoryStorage implements StorageAdapter {
  private readonly values = new Map<string, string>();

  get(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.values.set(key, value);
  }

  remove(key: string): void {
    this.values.delete(key);
  }
}

/**
 * The key a namespaced value is stored under. JSON of the pair, so no id
 * and key can produce another pair's key: `["a","b:c"]` and `["a:b","c"]`
 * stay apart, whatever characters either contains.
 */
export function scopedKey(namespace: string, key: string): string {
  return JSON.stringify([namespace, key]);
}

/** The key used before 0.3.0. Read once to migrate, then removed. */
function legacyKey(namespace: string, key: string): string {
  return `${namespace}:${key}`;
}

/**
 * Decorator over a `StorageAdapter`: keeps each mini-app's values apart, and
 * always answers with promises.
 *
 * Values written by earlier versions (`id:key`) are moved to the new key the
 * first time they are read. Mini-app ids cannot contain `:` (the registry
 * refuses them), so the old key of a valid id is never another app's.
 *
 * Errors from the adapter are passed on, never turned into "missing".
 */
export class NamespacedStorage implements HostStorage {
  private readonly inner: StorageAdapter;
  private readonly namespace: string;
  private readonly migrate: boolean;

  constructor(inner: StorageAdapter, namespace: string) {
    this.inner = inner;
    this.namespace = namespace;
    this.migrate = !namespace.includes(':');
  }

  async get(key: string): Promise<string | null> {
    checkKey(key);
    const value = await this.inner.get(scopedKey(this.namespace, key));
    if (value !== null || !this.migrate) {
      return value;
    }
    const old = legacyKey(this.namespace, key);
    const legacy = await this.inner.get(old);
    if (legacy !== null) {
      await this.inner.set(scopedKey(this.namespace, key), legacy);
      await this.inner.remove(old);
    }
    return legacy;
  }

  async set(key: string, value: string): Promise<void> {
    checkKey(key);
    if (typeof value !== 'string') {
      throw new TypeError('host.storage.set takes a string value.');
    }
    await this.inner.set(scopedKey(this.namespace, key), value);
  }

  async remove(key: string): Promise<void> {
    checkKey(key);
    await this.inner.remove(scopedKey(this.namespace, key));
    if (this.migrate) {
      await this.inner.remove(legacyKey(this.namespace, key));
    }
  }
}

/** Storage keys: any non-empty string up to 512 characters. */
export const MAX_STORAGE_KEY = 512;

function checkKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_STORAGE_KEY) {
    throw new TypeError(
      `Storage keys are non-empty strings of at most ${MAX_STORAGE_KEY} characters.`,
    );
  }
}
