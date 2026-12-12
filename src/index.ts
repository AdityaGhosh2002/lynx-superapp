/**
 * The contract between a shell and its mini-apps.
 * Types only: import with `import type` so nothing from here is bundled.
 *
 * - `lynx-superapp/host`     runtime for the shell (ReactLynx)
 * - `lynx-superapp/miniapp`  hooks for mini-apps (ReactLynx)
 * - `lynx-superapp/webview`  running a web page as a mini-app
 * - `lynx-superapp/sqlite`   SQLite inside the app, as the shell's SQL engine
 * - `lynx-superapp/config`   build presets for shells and mini-apps
 * - `lynx-superapp/registry` helpers for the registry server
 */

import type { ComponentType } from 'react';

/**
 * How a mini-app is mounted.
 * - `embedded`: rendered inline as a widget inside a shell screen.
 * - `route`: opened as its own full-screen page on the shell's navigation stack.
 */
export type MiniAppMode = 'embedded' | 'route';

/**
 * A host capability a mini-app must declare in the registry before using it.
 * Navigation (`open`, `back`) needs no permission.
 * - `events`:  publish and subscribe on the event bus
 * - `state`:   read and write shared state
 * - `storage`: the mini-app's own key-value storage
 * - `user`:    read the signed-in user
 * - `toast`:   show a message through the shell
 * - `catalog`: list the registered mini-apps
 * - `embed`:   mount other mini-apps inside itself
 * - `sql`:     read and write the shared SQL database
 */
export type Permission =
  | 'events'
  | 'state'
  | 'storage'
  | 'user'
  | 'toast'
  | 'catalog'
  | 'embed'
  | 'sql';

/** One mini-app as returned by the registry. */
export interface MiniAppManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  /** Accent colour a shell can use for the mini-app's tile. */
  color: string;
  /** Mount modes this mini-app supports. */
  modes: MiniAppMode[];
  /** Host capabilities this mini-app may use. Anything else is refused. */
  permissions: Permission[];
  /** Free-form labels. Shells and mini-apps use them to find mini-apps of a kind. */
  tags?: string[];
  /** Free-form details about the mini-app, for whoever lists it. */
  meta?: Record<string, string>;
  /** Absolute URL of the mini-app's Lynx bundle. */
  url: string;
  /**
   * Digest of the bundle, as `sha256-<base64>` (the Subresource Integrity
   * format). When present it is added to the bundle URL, and a host app
   * that checks digests refuses a bundle whose bytes do not match, before
   * running or keeping it. Required by `SignedRegistryClient`.
   */
  integrity?: string;
  /**
   * Fetch this mini-app's bundle as soon as the shell has the list, before
   * anyone opens it, so it also works offline. On the first launch after
   * install that is the first list fetched. Needs a `preloader` on the
   * provider; the shell may also choose with its `preload` prop.
   */
  preload?: boolean;
}

/** The registry's response body. */
export interface RegistryResponse {
  miniapps: MiniAppManifest[];
}

/** The signed-in user, as the shell exposes it to mini-apps. */
export interface HostUser {
  id: string;
  name: string;
}

/** Event bus shared by the shell and every mini-app. Needs the `events` permission. */
export interface HostEvents {
  /** Publish `payload` to everyone subscribed to `topic`. */
  emit(topic: string, payload?: unknown): void;
  /**
   * Subscribe to `topic`. `from` is the id of the publisher (`shell` for the shell).
   * Returns a function that unsubscribes.
   */
  on(
    topic: string,
    handler: (payload: unknown, from: string) => void,
  ): () => void;
}

/** Key-value state shared by the shell and every mini-app. Needs the `state` permission. */
export interface HostState {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  /** Calls `listener` whenever `key` changes. Returns a function that unsubscribes. */
  subscribe(key: string, listener: (value: unknown) => void): () => void;
}

/**
 * Key-value storage private to the calling mini-app: two mini-apps using the
 * same key do not see each other's values. Needs the `storage` permission.
 */
export interface HostStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** A registered mini-app, as other mini-apps see it: everything but its bundle URL. */
export type CatalogEntry = Omit<MiniAppManifest, 'url'>;

/** The registered mini-apps. Needs the `catalog` permission. */
export interface HostCatalog {
  list(): CatalogEntry[];
}

/** A value stored in, or read from, the shared database. */
export type SqlValue = string | number | null;

/** One result row, keyed by column name. */
export type SqlRow = Record<string, SqlValue>;

/** SQL text with the values for its `?` placeholders. */
export interface SqlStatement {
  sql: string;
  params?: readonly SqlValue[];
}

/**
 * One SQL database shared by the shell and every mini-app, unlike
 * `HostStorage`, which is private to each. Mini-apps that use the same tables
 * agree on them the way they agree on event topics. Needs the `sql` permission.
 *
 * Always pass values through `params`, never by building them into the SQL text.
 */
export interface HostSql {
  /** Runs a statement that reads, and returns its rows. */
  query<Row = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
  /** Runs a statement that writes. Returns the number of rows it changed. */
  run(sql: string, params?: readonly SqlValue[]): Promise<number>;
  /** Runs several writes as one transaction: either all of them apply or none. */
  batch(statements: readonly SqlStatement[]): Promise<void>;
  /**
   * Calls `listener` after anyone writes with `run` or `batch`, so a
   * mini-app can query again. Returns a function that unsubscribes.
   */
  subscribe(listener: () => void): () => void;
}

/** Moving between mini-apps. Needs no permission. */
export interface HostNavigation {
  /** Open a mini-app as a full-screen route. */
  open(id: string, params?: Record<string, string>): void;
  /** Close the current route and go back. */
  back(): void;
}

/** Who is signed in. Needs the `user` permission. */
export interface HostIdentity {
  /** The signed-in user, or null if nobody is signed in. */
  user(): HostUser | null;
}

/** Messages shown by the shell. Needs the `toast` permission. */
export interface HostNotifications {
  /** Ask the shell to show a short message. */
  toast(message: string): void;
}

/**
 * What the shell lets a mini-app do: the small interfaces above, combined.
 * Each mini-app gets its own instance, limited to the permissions in its
 * manifest: using anything else throws an error whose `name` is
 * `PermissionError`. Code that needs only one capability can depend on that
 * capability's interface instead of the whole `HostApi`.
 */
export interface HostApi
  extends HostNavigation,
    HostIdentity,
    HostNotifications {
  /** Whether this mini-app was granted `permission`. */
  can(permission: Permission): boolean;
  events: HostEvents;
  state: HostState;
  storage: HostStorage;
  catalog: HostCatalog;
  sql: HostSql;
}

export interface EmbedProps {
  /** Id of the mini-app to mount. It must support `embedded` mode. */
  id: string;
  params?: Record<string, string>;
}

/**
 * Props the shell passes to a mini-app.
 * A mini-app's entry file default-exports a component that takes these.
 */
export interface MiniAppProps {
  mode: MiniAppMode;
  host: HostApi;
  /** Set by whoever opened or embedded this mini-app. */
  params?: Record<string, string>;
  /**
   * Mounts another mini-app inside this one, so a mini-app can be a page made
   * of other mini-apps. Needs the `embed` permission. Renders nothing if no
   * embeddable mini-app has that id.
   */
  Embed: ComponentType<EmbedProps>;
}
