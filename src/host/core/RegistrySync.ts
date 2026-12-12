import type { MiniAppManifest } from '../../index.js';
import type {
  RegistryClient,
  RegistryLoad,
} from '../registry/RegistryClient.js';
import { registryErrorCode, validateRegistry } from '../registry/validate.js';
import type {
  BundleUrlPolicy,
  RegistryErrorCode,
} from '../registry/validate.js';
import type { NetworkStatus } from './services.js';

/** What the shell knows about its mini-app list and its connection. */
export interface RegistryState {
  status: 'loading' | 'error' | 'ready';
  /** Why nothing could be loaded, when `status` is `error`. For logs, not for users. */
  error?: string;
  /**
   * What kind of failure the last attempt was, while the shell is offline
   * or in error. Shells choose the message to show from this.
   */
  errorCode?: RegistryErrorCode;
  miniapps: MiniAppManifest[];
  /** Where the current list came from, once there is one. */
  from?: RegistryLoad['from'];
  /** When the current list was fetched, in milliseconds since 1970. */
  fetchedAt?: number;
  /**
   * False while the registry cannot be reached and the list is a saved copy,
   * or after the device reports losing its connection, until the registry
   * answers again. A successful answer always means online.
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
  /** How long to wait before the first retry, in milliseconds. */
  retryInterval: number;
  /**
   * Later retries wait twice as long each time, up to this, in milliseconds.
   * Defaults to eight times `retryInterval`. A connection coming back
   * always retries at once, whatever the wait.
   */
  maxRetryInterval?: number;
  /** Where bundles may come from. Every list is checked against it. */
  policy?: BundleUrlPolicy;
  /** For tests: a number in [0, 1). Defaults to `Math.random`. */
  random?: () => number;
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
 * (the list is a saved copy, or nothing could be loaded) it tries again:
 * first after `retryInterval`, then backing off exponentially with jitter up
 * to `maxRetryInterval`, and at once when the device reports a connection.
 *
 * Only one request runs at a time. Asking for a reload while one is running
 * runs another as soon as it ends, so a reconnect is never missed.
 * Every list is validated before it replaces the one shown.
 */
export class RegistrySync {
  private readonly client: RegistryClient;
  private readonly network?: NetworkStatus;
  private readonly retryInterval: number;
  private readonly maxRetryInterval: number;
  private readonly policy: BundleUrlPolicy;
  private readonly random: () => number;
  private readonly timers: Timers;
  private failures = 0;
  private inFlight: Promise<void> | null = null;
  private again = false;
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
    this.maxRetryInterval =
      options.maxRetryInterval ?? options.retryInterval * 8;
    this.policy = options.policy ?? {};
    this.random = options.random ?? Math.random;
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
        // A new connection deserves a fresh start, not the longest wait so far.
        this.failures = 0;
        void this.reload();
      } else {
        this.update({ online: online && this.state.from !== 'cache' });
      }
    });
    void this.reload();
  }

  /** Fetches the list again now, or as soon as the request already running ends. */
  reload(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    const run = async () => {
      try {
        do {
          this.again = false;
          await this.attempt();
        } while (this.again && !this.stopped);
      } finally {
        this.inFlight = null;
      }
    };
    this.inFlight = run();
    return this.inFlight;
  }

  private async attempt(): Promise<void> {
    this.cancelRetry();
    const request = ++this.request;
    const wasOffline = this.needsRetry();
    if (this.state.status === 'error') {
      this.update({ status: 'loading', error: undefined });
    }

    let load: RegistryLoad;
    try {
      const raw = this.client.loadWithSource
        ? await this.client.loadWithSource()
        : {
            miniapps: await this.client.load(),
            from: 'network' as const,
            fetchedAt: Date.now(),
          };
      load = { ...raw, miniapps: validateRegistry(raw.miniapps, this.policy) };
    } catch (error) {
      if (request !== this.request || this.stopped) {
        return;
      }
      const errorCode = registryErrorCode(error);
      if (this.state.status === 'ready') {
        // Keep the list already shown; it is now the best copy there is.
        this.update({ from: 'cache', online: false, errorCode });
        this.scheduleRetry();
        return;
      }
      this.update({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        errorCode,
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
    if (fresh) {
      this.failures = 0;
    }
    this.update({
      status: 'ready',
      error: undefined,
      errorCode: fresh ? undefined : (load.errorCode ?? 'network'),
      miniapps: load.miniapps,
      from: load.from,
      fetchedAt: load.fetchedAt,
      // The registry answering is the truth; the device's report is a hint
      // (it can lag, or miss a captive portal).
      online: fresh,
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
    }, this.nextDelay());
  }

  /** The first retry waits `retryInterval`; later ones double, with ±20% jitter, up to the cap. */
  private nextDelay(): number {
    const failures = this.failures++;
    if (failures === 0) {
      return this.retryInterval;
    }
    const base = Math.min(
      this.maxRetryInterval,
      this.retryInterval * 2 ** Math.min(failures, 16),
    );
    const jittered = base * (0.8 + 0.4 * this.random());
    return Math.round(Math.min(this.maxRetryInterval, jittered));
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
