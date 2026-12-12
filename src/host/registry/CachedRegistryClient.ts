import type { MiniAppManifest } from '../../index.js';
import type { StorageAdapter } from '../core/services.js';
import type { RegistryClient, RegistryLoad } from './RegistryClient.js';

interface SavedList {
  miniapps: MiniAppManifest[];
  fetchedAt: number;
}

export interface CachedRegistryClientOptions {
  /** Storage key the list is saved under. Defaults to `superapp:registry`. */
  key?: string;
  /** The clock, for tests. */
  now?: () => number;
}

/**
 * Decorator over a `RegistryClient`: saves every list it fetches, and answers
 * with the saved list when the network fails, so the shell can start offline
 * with the mini-apps it saw last.
 *
 * Use a `StorageAdapter` that lasts between launches, such as `NativeStorage`;
 * with `MemoryStorage` the list is only kept while the shell runs.
 */
export class CachedRegistryClient implements RegistryClient {
  readonly source: string;
  private readonly inner: RegistryClient;
  private readonly storage: StorageAdapter;
  private readonly key: string;
  private readonly now: () => number;

  constructor(
    inner: RegistryClient,
    storage: StorageAdapter,
    options: CachedRegistryClientOptions = {},
  ) {
    this.inner = inner;
    this.storage = storage;
    this.source = inner.source;
    this.key = options.key ?? 'superapp:registry';
    this.now = options.now ?? Date.now;
  }

  async load(): Promise<MiniAppManifest[]> {
    return (await this.loadWithSource()).miniapps;
  }

  async loadWithSource(): Promise<RegistryLoad> {
    let miniapps: MiniAppManifest[];
    try {
      miniapps = await this.inner.load();
    } catch (error) {
      const saved = await this.read();
      if (!saved) {
        throw error;
      }
      return {
        ...saved,
        from: 'cache',
        error: error instanceof Error ? error.message : String(error),
      };
    }

    const fetchedAt = this.now();
    try {
      const saved: SavedList = { miniapps, fetchedAt };
      await this.storage.set(this.key, JSON.stringify(saved));
    } catch (error) {
      // The list is still good; it just will not be there offline.
      console.warn('[superapp] could not save the mini-app list:', error);
    }
    return { miniapps, from: 'network', fetchedAt };
  }

  private async read(): Promise<SavedList | null> {
    try {
      const text = await this.storage.get(this.key);
      if (!text) {
        return null;
      }
      const saved = JSON.parse(text) as Partial<SavedList>;
      return Array.isArray(saved.miniapps) && typeof saved.fetchedAt === 'number'
        ? { miniapps: saved.miniapps, fetchedAt: saved.fetchedAt }
        : null;
    } catch {
      // A damaged copy is as good as none.
      return null;
    }
  }
}
