import type { MiniAppManifest } from '../../index.js';
import type {
  RegistryClient,
  RegistryLoad,
} from '../registry/RegistryClient.js';
import type { NetworkStatus } from './services.js';

/** What the shell knows about its mini-app list and its connection. */
export interface RegistryState {
  status: 'loading' | 'error' | 'ready';
  /** Why nothing could be loaded, when `status` is `error`. */
  error?: string;
  miniapps: MiniAppManifest[];
  /** Where the current list came from, once there is one. */
  from?: RegistryLoad['from'];
  /** When the current list was fetched, in milliseconds since 1970. */
  fetchedAt?: number;
  /**
   * False while the device reports no connection, or while the registry
   * cannot be reached and the list is a saved copy.
   */
  online: boolean;
  /**
   * Goes up by one each time the shell comes back online after being
   * offline. Mini-app views watch it to retry what failed while offline.
   */
  generation: number;
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface RegistrySyncOptions {
  network?: NetworkStatus;
  /** How long to wait between attempts while offline, in milliseconds. */
  retryInterval: number;
  /** For tests. Defaults to the global timer functions. */
  timers?: Timers;
}

const globalTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Loads the mini-app list and keeps it current. While the shell is offline
 * (the list is a saved copy, or nothing could be loaded) it tries again every
 * `retryInterval`, and at once when the device reports a connection.
 */
export class RegistrySync {
  private readonly client: RegistryClient;
  private readonly network?: NetworkStatus;
  private readonly retryInterval: number;
  private readonly timers: Timers;
  private readonly listeners = new Set<(state: RegistryState) => void>();
  private state: RegistryState;
  private retryTimer: unknown = null;
  private request = 0;
  private unsubscribeNetwork?: () => void;
  private stopped = false;

  constructor(client: RegistryClient, options: RegistrySyncOptions) {
    this.client = client;
    this.network = options.network;
    this.retryInterval = options.retryInterval;
    this.timers = options.timers ?? globalTimers;
    this.state = {
      status: 'loading',
      miniapps: [],
      online: this.network?.online() ?? true,
      generation: 0,
    };
  }

  get current(): RegistryState {
    return this.state;
  }

  subscribe(listener: (state: RegistryState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts loading and following the network. Call once. */
  start(): void {
    this.unsubscribeNetwork = this.network?.subscribe((online) => {
      if (online && this.needsRetry()) {
        void this.reload();
      } else {
        this.update({ online: online && this.state.from !== 'cache' });
      }
    });
    void this.reload();
  }

  /** Fetches the list again now. */
  async reload(): Promise<void> {
    this.cancelRetry();
    const request = ++this.request;
    const wasOffline = this.needsRetry();
    if (this.state.status === 'error') {
      this.update({ status: 'loading', error: undefined });
    }

    let load: RegistryLoad;
    try {
      load = this.client.loadWithSource
        ? await this.client.loadWithSource()
        : {
            miniapps: await this.client.load(),
            from: 'network',
            fetchedAt: Date.now(),
          };
    } catch (error) {
      if (request !== this.request || this.stopped) {
        return;
      }
      if (this.state.status === 'ready') {
        // Keep the list already shown; it is now the best copy there is.
        this.update({ from: 'cache', online: false });
        this.scheduleRetry();
        return;
      }
      this.update({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        miniapps: [],
        online: false,
      });
      this.scheduleRetry();
      return;
    }
    if (request !== this.request || this.stopped) {
      return;
    }

    const fresh = load.from === 'network';
    const deviceOnline = this.network?.online() ?? true;
    this.update({
      status: 'ready',
      error: undefined,
      miniapps: load.miniapps,
      from: load.from,
      fetchedAt: load.fetchedAt,
      online: fresh && deviceOnline,
      generation:
        fresh && wasOffline ? this.state.generation + 1 : this.state.generation,
    });
    if (!fresh) {
      this.scheduleRetry();
    }
  }

  stop(): void {
    this.stopped = true;
    this.cancelRetry();
    this.unsubscribeNetwork?.();
    this.listeners.clear();
  }

  /** Offline in the sense that matters: the list is not from the network. */
  private needsRetry(): boolean {
    return this.state.status === 'error' || this.state.from === 'cache';
  }

  private scheduleRetry(): void {
    if (this.stopped) {
      return;
    }
    this.cancelRetry();
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      void this.reload();
    }, this.retryInterval);
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private update(change: Partial<RegistryState>): void {
    const next = { ...this.state, ...change };
    const changed = (Object.keys(next) as (keyof RegistryState)[]).some(
      (key) => next[key] !== this.state[key],
    );
    if (!changed) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}
