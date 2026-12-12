import type {
  HostApi,
  HostNavigation,
  HostSql,
  MiniAppManifest,
  HostState,
  HostUser,
  Permission,
  SqlRow,
  SqlStatement,
} from '../../index.js';

/**
 * The abstractions the host is built on. Everything in `core` and `decorators`
 * depends on these interfaces, never on a concrete implementation, so each
 * one can be replaced by the shell or by a test.
 */

/** Publishes events to subscribers. Implemented by `EventBus`. */
export interface EventChannel {
  publish(topic: string, payload: unknown, from: string): void;
  subscribe(
    topic: string,
    handler: (payload: unknown, from: string) => void,
  ): () => void;
}

/** Where mini-app storage is kept. Methods may be synchronous or return promises. */
export interface StorageAdapter {
  get(key: string): Promise<string | null> | string | null;
  set(key: string, value: string): Promise<void> | void;
  remove(key: string): Promise<void> | void;
}

/**
 * Whether the device has a network connection, as the platform reports it.
 * The shell also treats itself as offline while the registry cannot be
 * reached, whatever this says.
 */
export interface NetworkStatus {
  online(): boolean;
  /** Calls `listener` when the connection comes or goes. Returns a function that unsubscribes. */
  subscribe(listener: (online: boolean) => void): () => void;
}

/**
 * The platform's Back button. The shell goes back through its own
 * navigation first and calls `exit` only when there is nothing left.
 */
export interface BackButton {
  /** Calls `listener` each time Back is pressed. Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
  /** Does what Back does when the shell has nothing to go back to: close the app. */
  exit(): void;
}

/**
 * Fetches mini-app bundles ahead of time and keeps them on the device, so a
 * mini-app works offline before it has ever been opened. Implemented by the
 * host app (`NativeBundlePreloader`); its bundle fetcher applies the same
 * digest checks as when a bundle is opened.
 */
export interface BundlePreloader {
  /**
   * Starts fetching `url` in the background and returns at once. Fails only
   * if the host app refuses the request; download errors stay native.
   * Fetching a URL that is already kept should do nothing.
   */
  preload(url: string): Promise<void> | void;
}

/**
 * Encrypts and decrypts bytes with a key the cipher keeps to itself, such as
 * one in the Android Keystore (`NativeCipher`). Used by `EncryptedSnapshots`
 * for the database file. `decrypt` must fail on bytes that were changed.
 */
export interface DataCipher {
  encrypt(plain: Uint8Array): Promise<Uint8Array> | Uint8Array;
  decrypt(sealed: Uint8Array): Promise<Uint8Array> | Uint8Array;
}

/** Knows who is signed in. */
export interface IdentityProvider {
  current(): HostUser | null;
}

/** Shows a message on behalf of the shell or a mini-app. */
export interface Notifier {
  notify(message: string, from: string): void;
}

/** Knows which mini-apps are registered. */
export interface CatalogProvider {
  list(): MiniAppManifest[];
}

/**
 * Runs SQL. The shell chooses the engine: SQLite inside the app
 * (`lynx-superapp/sqlite`), a server, a native module.
 * Calls arrive one at a time, in order; `SqlDatabase` sees to that.
 */
export interface SqlEngine {
  /** Runs a statement that reads. */
  query(statement: SqlStatement): Promise<SqlRow[]>;
  /** Runs a statement that writes. Resolves with the number of rows changed. */
  run(statement: SqlStatement): Promise<number>;
  /** Runs the statements as one transaction. */
  transaction(statements: readonly SqlStatement[]): Promise<void>;
}

/** Everything a host needs, supplied by the shell. */
export interface HostServices {
  navigation: HostNavigation;
  events: EventChannel;
  state: HostState;
  storage: StorageAdapter;
  identity: IdentityProvider;
  notifier: Notifier;
  catalog: CatalogProvider;
  sql: HostSql;
}

/** Who a host is built for. */
export interface Caller {
  /** The mini-app's id, or `shell`. */
  id: string;
  permissions: readonly Permission[];
}

/**
 * Wraps a host to add behaviour. Shells pass these to `SuperAppProvider` to
 * extend every host without changing the framework.
 */
export type HostDecoratorFactory = (inner: HostApi, caller: Caller) => HostApi;
