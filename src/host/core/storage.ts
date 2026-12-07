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
 * Decorator over a `StorageAdapter`: prefixes every key with a namespace, so
 * each mini-app sees only its own values, and always answers with promises.
 */
export class NamespacedStorage implements HostStorage {
  private readonly inner: StorageAdapter;
  private readonly namespace: string;

  constructor(inner: StorageAdapter, namespace: string) {
    this.inner = inner;
    this.namespace = namespace;
  }

  async get(key: string): Promise<string | null> {
    return this.inner.get(this.scoped(key));
  }

  async set(key: string, value: string): Promise<void> {
    await this.inner.set(this.scoped(key), value);
  }

  async remove(key: string): Promise<void> {
    await this.inner.remove(this.scoped(key));
  }

  private scoped(key: string): string {
    return `${this.namespace}:${key}`;
  }
}
