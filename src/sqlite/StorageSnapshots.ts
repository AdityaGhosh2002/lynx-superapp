import type { StorageAdapter } from '../host/core/services.js';
import { base64ToBytes, bytesToBase64 } from './base64.js';
import type { SnapshotStore } from './SqliteEngine.js';

/**
 * Keeps the database file in a `StorageAdapter`, as base64 text under one
 * key. With `NativeStorage` the database stays on the device, so it works
 * offline and lasts between launches.
 */
export class StorageSnapshots implements SnapshotStore {
  private readonly storage: StorageAdapter;
  private readonly key: string;

  constructor(storage: StorageAdapter, key = 'superapp:database') {
    this.storage = storage;
    this.key = key;
  }

  async load(): Promise<Uint8Array | null> {
    const text = await this.storage.get(this.key);
    return text ? base64ToBytes(text) : null;
  }

  async save(database: Uint8Array): Promise<void> {
    await this.storage.set(this.key, bytesToBase64(database));
  }
}
