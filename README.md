# lynx-superapp

[![npm version](https://img.shields.io/npm/v/lynx-superapp)](https://www.npmjs.com/package/lynx-superapp)
[![npm downloads](https://img.shields.io/npm/dm/lynx-superapp)](https://www.npmjs.com/package/lynx-superapp)
[![licence](https://img.shields.io/npm/l/lynx-superapp)](LICENSE)

Published on npm as [**lynx-superapp**](https://www.npmjs.com/package/lynx-superapp).

- Package page: https://www.npmjs.com/package/lynx-superapp
- Source: https://github.com/AdityaGhosh2002/lynx-superapp

Install it with:

```sh
npm install lynx-superapp
```

Micro-frontends for mobile, built on [Lynx](https://lynxjs.org) (ReactLynx + Rspeedy).

A **shell** app loads independently built and deployed **mini-apps** at runtime, from a list served by a **registry**. A mini-app can be mounted two ways, and can support either or both:

- **embedded**: rendered inline as a widget inside a shell screen
- **route**: opened as its own full-screen page on the shell's navigation stack

Mini-apps never import each other. They meet only through the **host**, an object the shell hands to each of them, limited to the permissions in that mini-app's registry entry.

Two repositories use it:

- [superapp-examples](https://github.com/AdityaGhosh2002/superapp-examples): a minimal shell and four small mini-apps, one idea each. Start there.
- [superapp-demo](https://github.com/AdityaGhosh2002/superapp-demo): an arcade super app with a registry server, eight mini-apps and an Android app.

## Contents

- [Entry points](#entry-points)
- [Architecture](#architecture)
- [Writing a shell](#writing-a-shell)
- [Writing a mini-app](#writing-a-mini-app)
- [Shared state and the store bridge](#shared-state-and-the-store-bridge)
- [The shared SQL database](#the-shared-sql-database)
- [Running a web page as a mini-app](#running-a-web-page-as-a-mini-app)
- [Working offline](#working-offline)
- [Security model](#security-model)
- [Design patterns](#design-patterns)
- [Installing](#installing)
- [Tests](#tests)
- [Limits](#limits)

## Entry points

| Import | For | What it gives |
|---|---|---|
| `lynx-superapp` | everyone | Types only: `MiniAppProps`, `HostApi`, `MiniAppManifest`, `Permission`, `HostSql`, ... |
| `lynx-superapp/host` | shells | `SuperAppProvider`, `useSuperApp`, `MiniAppView`, and the extension points |
| `lynx-superapp/miniapp` | mini-apps | `useSharedState`, `useHostEvent`, `useSqlQuery`, `bridgeStore`, `isPermissionError` |
| `lynx-superapp/sqlite` | shells | `SqliteEngine`: SQLite running inside the app, as the engine behind `host.sql` |
| `lynx-superapp/webview` | mini-apps | `useWebview` and keyboard scripts, for running a web page as a mini-app |
| `lynx-superapp/config` | build | `defineShellConfig`, `defineMiniAppConfig` (Rspeedy presets) |
| `lynx-superapp/registry` | servers | `resolveRegistry`: builds the registry response (`origin` option for HTTPS bundle URLs) |

## Architecture

### The pieces

```mermaid
flowchart LR
  subgraph Phone["Phone"]
    subgraph Shell["Shell app (one Lynx bundle)"]
      Provider["SuperAppProvider"]
      View["MiniAppView"]
      Services["Host services<br/>events, state, storage, sql,<br/>catalog, navigation, toast"]
    end
    A["Mini-app A<br/>(lazy bundle)"]
    B["Mini-app B<br/>(lazy bundle)"]
  end
  Registry["Registry<br/>(list of mini-apps)"]
  CDN["Bundle servers<br/>(one per mini-app)"]

  Provider -- "1. load the list" --> Registry
  View -- "2. download bundle by URL" --> CDN
  View -- "3. mount with a host" --> A
  View --> B
  A -- "host calls" --> Services
  B -- "host calls" --> Services
```

1. `SuperAppProvider` asks its `RegistryClient` for the mini-app list.
2. `MiniAppView` asks the `BundleLoader` for a mini-app's component. By default that is a Lynx lazy bundle downloaded from the manifest's URL, so a mini-app can be redeployed without rebuilding the shell.
3. The component is mounted with `MiniAppProps`: its `mode`, its `params`, an `Embed` component, and its own `host`.

### The host is a stack of decorators

Every mini-app gets its own `host`. `HostFactory` builds it in layers:

```mermaid
flowchart LR
  M["Mini-app code"] --> S["Sealed host<br/>(frozen, bound functions)"]
  S --> D["Shell's decorators<br/>e.g. traceHostCalls"]
  D --> G["PermissionGuard<br/>(mini-apps only)"]
  G --> Base["BaseHost<br/>(facade)"]
  Base --> E["EventBus"]
  Base --> St["StateStore"]
  Base --> Ns["NamespacedStorage → StorageAdapter"]
  Base --> Q["SqlDatabase → SqlEngine"]
  Base --> O["navigation, identity,<br/>catalog, notifier"]
```

- `BaseHost` is a facade over the shell's services. It stamps events with the caller's id and prefixes storage keys with it, so storage is private per mini-app.
- `PermissionGuard` refuses anything the manifest did not declare, with an error whose `name` is `PermissionError`. Navigation needs no permission.
- The shell's own decorators sit outside the guard: they see every call, including refused ones, and cannot weaken the guard.
- The result is sealed into a frozen object of bound functions, so `const { open } = host` works.

### Permissions

| Permission | Unlocks |
|---|---|
| `events` | `host.events.emit` / `on` |
| `state` | `host.state.get` / `set` / `subscribe` |
| `storage` | `host.storage` (private to the mini-app) |
| `user` | `host.user()` |
| `toast` | `host.toast()` |
| `catalog` | `host.catalog.list()` |
| `embed` | the `Embed` component (mount other mini-apps inside itself) |
| `sql` | `host.sql` (the shared database) |

Permissions keep mini-apps to their contracts and catch mistakes. They are not a sandbox: every mini-app runs in the shell's JavaScript runtime. What protects against code you do not trust is controlling which code runs at all; see [Security model](#security-model).

## Writing a shell

```ts
// lynx.config.ts
import { defineShellConfig } from 'lynx-superapp/config';
export default defineShellConfig(); // or { registryUrl }
```

```tsx
// src/index.tsx
import { root } from '@lynx-js/react';
import { SuperAppProvider } from 'lynx-superapp/host';
import { SqliteEngine } from 'lynx-superapp/sqlite';

function createDatabase() {
  'background only'; // keep SQLite off the thread that draws
  return new SqliteEngine();
}

root.render(
  <SuperAppProvider user={{ id: 'u1', name: 'Ada' }} sql={createDatabase}>
    <App />
  </SuperAppProvider>,
);
```

```tsx
// src/App.tsx
import { MiniAppView, useSuperApp } from 'lynx-superapp/host';

export function App() {
  const { widgets, route, toast, host } = useSuperApp();
  if (route?.app) {
    return <MiniAppView key={route.key} app={route.app} mode="route" params={route.params} />;
  }
  return widgets.map((app) => <MiniAppView key={app.id} app={app} mode="embedded" />);
}
```

The framework renders no UI of its own: the page header, the toast, and the loading and error states are the shell's.

Everything the shell can replace is a prop of `SuperAppProvider`, each with a default:

| Prop | Interface | Default |
|---|---|---|
| `registry` | URL or `RegistryClient` | `HttpRegistryClient` on the URL injected by `defineShellConfig`. `StaticRegistryClient` takes a fixed list. |
| `storage` | `StorageAdapter` | `MemoryStorage` |
| `sql` | `SqlEngine` or a function returning one | none: `host.sql` calls fail |
| `loader` | `BundleLoader` | `LazyBundleLoader` |
| `network` | `NetworkStatus` | none: offline is noticed only when the registry fails. `NativeNetworkStatus` is provided. |
| `retryInterval` | milliseconds | 15000: the first registry retry while offline; later ones back off exponentially with jitter |
| `maxRetryInterval` | milliseconds | 120000: the longest wait between retries. A reconnect always retries at once. |
| `policy` | `BundleUrlPolicy` | none: `{ requireHttps, allowedOrigins, requireIntegrity }` for where bundles may come from. Every list is checked; one that breaks it is refused whole. |
| `backButton` | `BackButton` | none. `NativeBackButton` is provided: Back closes the top mini-app page before the app. |
| `preloader` | `BundlePreloader` | none. `NativeBundlePreloader` is provided: fetches chosen bundles ahead of time so they open offline (see [Preloading](#preloading-mini-apps)). |
| `preload` | `boolean` or `(app) => boolean` | registry entries with `preload: true`. `true` preloads every mini-app, `false` none. |
| `decorators` | `HostDecoratorFactory[]` | none. `traceHostCalls(tracer)` is provided. |
| `user`, `toastDuration`, `renderLoading`, `renderError` | | |

`user`, `toastDuration` and the two render functions may change while the shell runs. Every other prop is read once, when the provider mounts: to change one, remount the provider (give it a new `key`).

`useSuperApp()` gives `status`, `error` and `errorCode`. Show users a message chosen from `errorCode` (`network`, `timeout`, `http`, `invalid`, `too-large`); `error` is raw text for logs and may name internal hosts.

## Writing a mini-app

```ts
// lynx.config.ts
import { defineMiniAppConfig } from 'lynx-superapp/config';
export default defineMiniAppConfig({ port: 3100 }); // must match its registry entry
```

```tsx
// src/index.tsx: the shell mounts the default export
import type { MiniAppProps } from 'lynx-superapp';

export default function App({ mode, host, params, Embed }: MiniAppProps) {
  return (
    <view bindtap={() => host.open('tasks')}>
      <text>{mode === 'embedded' ? 'Widget' : 'Page'}</text>
    </view>
  );
}
```

Its registry entry declares what it may do:

```ts
{ id: 'progress', name: 'Progress', modes: ['embedded'], permissions: ['sql'], url: '...' }
```

A mini-app with the `embed` permission can mount other mini-apps with `<Embed id="snake" />`, so a page can be composed of other mini-apps.

## Shared state and the store bridge

Mini-apps have three ways to share, in increasing weight:

| | Shape | Good for | API |
|---|---|---|---|
| **Events** | topic + payload, not kept | "something happened" | `host.events`, `useHostEvent` |
| **Shared state** | key → latest value, in memory | "the current value of X" | `host.state`, `useSharedState` |
| **Shared SQL** | tables, queryable, can persist | records several mini-apps query | `host.sql`, `useSqlQuery` |

The framework does **not** impose a state library. A mini-app keeps its own store, in whatever library it likes, and uses `bridgeStore` to choose what crosses to the shell:

```mermaid
flowchart LR
  subgraph MiniApp["Mini-app (private)"]
    Store["Its own store<br/>Zustand, Redux, anything with<br/>getState() and subscribe()"]
  end
  Bridge["bridgeStore"]
  subgraph Host["Shell (shared)"]
    State["host.state<br/>key → value"]
    Events["host.events<br/>topics"]
  end

  Store -- "publish: selector → key" --> Bridge --> State
  State -- "consume: key → store action" --> Bridge
  Events -- "on: topic → store action" --> Bridge
  Bridge --> Store
```

```ts
import { bridgeStore } from 'lynx-superapp/miniapp';
import { createStore } from 'zustand/vanilla';

const walletStore = createStore<WalletState>()(/* ... */);

const disconnect = bridgeStore(host, walletStore, {
  // store → shared state: written now and after every store change
  publish: { 'wallet:balance': (state) => state.balance },
  // shared state → store: called with the current value and on every change
  consume: { 'game:score': (value) => store.getState().setCurrent(Number(value)) },
  // events → store
  on: { 'tasks:completed': () => walletStore.getState().credit(1, 'Reward') },
});
```

The bridge needs only `getState()` and `subscribe(listener)`, the shape Redux and Zustand stores already have; anything else is wrapped in an object with those two methods. `host.state.set` ignores unchanged values, so `publish` and `consume` on the same key cannot loop. Only what is listed crosses; the rest of the store stays private.

In a component that does not need a store, `useSharedState(host, key)` returns `[value, set]` and re-renders on change.

## The shared SQL database

`host.sql` is one database shared by the shell and every mini-app with the `sql` permission. Mini-apps that use the same tables agree on them the way they agree on event topics.

```ts
await host.sql.batch([                       // one transaction: all or nothing
  { sql: 'CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, title TEXT, done INTEGER)' },
  { sql: 'INSERT INTO tasks (title) VALUES (?)', params: ['First'] },
]);
const changed = await host.sql.run('UPDATE tasks SET done = 1 WHERE id = ?', [1]);
const rows = await host.sql.query<{ title: string }>('SELECT title FROM tasks'); // reads only
const stop = host.sql.subscribe(() => { /* someone wrote: query again */ });
```

`useSqlQuery(host, sql, params)` wraps this into a live query. It returns `{ rows, loading, error }` and runs again whenever anyone writes:

```tsx
const { rows } = useSqlQuery<Totals>(host, 'SELECT COUNT(*) AS total, SUM(done) AS done FROM tasks');
```

```mermaid
sequenceDiagram
  participant T as Tasks mini-app
  participant H as host.sql (guard, decorators)
  participant D as SqlDatabase
  participant E as SqlEngine (SqliteEngine)
  participant P as Progress mini-app

  P->>H: useSqlQuery(SELECT ...)
  H->>D: query
  D->>E: query
  E-->>P: rows
  T->>H: run(UPDATE tasks ...)
  H->>D: run (queued behind earlier calls)
  D->>E: run
  E-->>D: rows changed
  D-->>P: notify subscribers
  P->>H: query again
  E-->>P: fresh rows
  E--)E: save a snapshot (debounced)
```

Two layers:

- **`SqlDatabase`** (always there) runs calls one at a time in order, notifies subscribers after writes, and creates the engine the first time it is needed. It reads SQL with a small scanner that skips comments, strings and quoted names, and uses it to:
  - keep `query` read-only (`SELECT`, `VALUES`, `EXPLAIN`, `WITH ... SELECT`), so every write goes through `run` or `batch` and is never missed by subscribers or the engine's save;
  - refuse `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT` and `RELEASE` outside `batch`, however they are written (`/* x */ BEGIN`, `select 1; begin`), so one mini-app cannot leave a transaction open over another's calls. `BEGIN ... END` inside `CREATE TRIGGER` is allowed.

  A subscriber that throws is reported and skipped; the others still hear about the write. The same holds for event handlers and state listeners.
- **`SqlEngine`** (the shell's choice) actually runs SQL. It is a three-method interface (`query`, `run`, `transaction`), so a shell can put a native SQLite module or a server behind it.

### `SqliteEngine`: SQLite inside the app

`lynx-superapp/sqlite` is an engine that runs SQLite in the app's JavaScript runtime (the [sql.js](https://github.com/sql-js/sql.js) asm.js build, pinned to 1.17.0). Queries make no network round trip and need no native module, so it also works in Lynx Explorer.

```ts
new SqliteEngine({
  snapshots,            // SnapshotStore: { load(): Promise<Uint8Array | null>; save(file) }. Omit for memory only.
  saveDelay: 400,       // ms to wait after the last write before saving
  statementCache: 64,   // prepared statements kept, least recently used dropped
  onSaveError,          // called if a save fails
});
```

- Prepared statements are cached by SQL text, so a repeated query is not parsed again.
- The whole database file is handed to the `SnapshotStore` after writes, debounced; `flush()` saves at once. The file is a normal SQLite file.
- If loading the snapshot fails, the engine refuses to start instead of starting empty and later overwriting good data.
- `bytesToBase64` / `base64ToBytes` are exported for snapshot stores that send the file as JSON.

#### Encrypting data on the device

`EncryptedSnapshots` is a decorator around any `SnapshotStore`. It encrypts the file before it is saved and decrypts it on load, with a `DataCipher` (`encrypt(bytes)`, `decrypt(bytes)`). `NativeCipher` hands that work to the host app's `SuperAppCrypto` module, so the key never reaches JavaScript:

```ts
import { NativeCipher, NativeStorage } from 'lynx-superapp/host';
import { EncryptedSnapshots, SqliteEngine, StorageSnapshots } from 'lynx-superapp/sqlite';

new SqliteEngine({
  snapshots: new EncryptedSnapshots(
    new StorageSnapshots(new NativeStorage()),
    new NativeCipher({ keyAlias: 'superapp-database' }),
  ),
});
```

- The host app creates the key the first time something is encrypted and reuses it after. The [demo](https://github.com/AdityaGhosh2002/superapp-demo) keeps an AES-256-GCM key in the Android Keystore.
- A database saved unencrypted before is encrypted the first time it loads. Pass `{ plain: 'refuse' }` to fail instead.
- If the file cannot be decrypted (the key is gone, or the bytes were changed), by default loading fails and the engine does not start, the same as any unreadable snapshot. It never starts empty over the old file without being told to. Pass `{ unreadable: 'reset', onReset }` to start with an empty database instead and tell the user.
- Without the `SuperAppCrypto` module, `NativeCipher` fails every call. Encryption you asked for is never silently skipped.
`EncryptedStorage` does the same for any `StorageAdapter`, such as mini-app storage and the saved mini-app list. It encrypts each value; keys stay readable.

```ts
const storage = new EncryptedStorage(
  new NativeStorage(),
  new NativeCipher({ keyAlias: 'superapp-storage' }),
  {
    when: () => NativeStorage.available(), // pass through where data is not on the device
    unreadable: 'reset',                   // or 'fail' (the default)
    onReset: (error, key) => tellTheUser(key),
  },
);
```

- Values saved before encryption are converted the first time they are read (`plain: 'refuse'` fails instead).
- `unreadable: 'reset'` deletes a value that cannot be decrypted, reports it, and reads it as missing. Use it when losing the data is better than an app stuck on it. The default, `fail`, throws and keeps the value.
- Values are encoded as UTF-8 without `TextEncoder`, which Lynx may not have.

It adds about 1.4 MB of JavaScript to the shell, so import it only where the engine is created, inside a `'background only'` function.

## Running a web page as a mini-app

`lynx-superapp/webview` lets a mini-app be an existing web page in a Lynx `<webview>`:

```tsx
const page = useWebview<Message>({
  scripts: [KEYBOARD_BRIDGE_SCRIPT],                     // injected after each load
  onMessage: (message) => host.state.set('game:score', message.score),
});
useHostEvent(host, 'input:key', ({ key, phase }) => page.run(keyPressScript(key, phase)));

<webview ref={page.ref} bindload={page.bindload} bindmessage={page.bindmessage} html={html} />
```

The page talks out with `window.postMessage(JSON.stringify(...))`; the mini-app talks in by running scripts. `KEYBOARD_BRIDGE_SCRIPT` turns `keyPressScript` calls into real keyboard events, so a keyboard-driven page needs no changes. The scripts are also exported as plain JavaScript from `lynx-superapp/webview/scripts`, for tests that run the page in Node.

## Working offline

A shell can keep running without a connection, on what it saw last, and catch up by itself when the connection is back.

<p align="center"><a href="https://github.com/AdityaGhosh2002/superapp-demo/blob/main/docs/OFFLINE.md"><img src="https://raw.githubusercontent.com/AdityaGhosh2002/superapp-demo/main/docs/media/offline-demo.gif" width="260" alt="Recording: the demo app going offline and coming back online"></a></p>

The recording above is the [demo app](https://github.com/AdityaGhosh2002/superapp-demo) on Android: restarted in airplane mode, it runs from what it saved; when the connection comes back, a mini-app that could not load offline loads by itself. The [demo's OFFLINE.md](https://github.com/AdityaGhosh2002/superapp-demo/blob/main/docs/OFFLINE.md) walks through it step by step, including the Android side.

```mermaid
flowchart LR
  subgraph JS["Shell (lynx-superapp)"]
    Sync["RegistrySync<br/>online? retry with back-off"]
    Pre["Preloading"]
    Cached["CachedRegistryClient"]
    Store["NativeStorage"]
    Net["NativeNetworkStatus"]
    View["MiniAppView<br/>retries when back online"]
  end
  subgraph App["Host app (native)"]
    SM["SuperAppStorage module<br/>files on the device"]
    NM["SuperAppNetwork module<br/>+ superapp:network event"]
    Fetch["Bundle fetcher<br/>network first, kept copy offline"]
    BM["SuperAppBundles module<br/>preload"]
  end
  Registry["Registry"]

  Sync --> Cached
  Cached -- "1. fetch" --> Registry
  Cached -- "2. save / fall back" --> Store --> SM
  Net --> NM
  Net -- "connection back" --> Sync
  Sync -- "generation + 1" --> View
  View -- "lazy bundle" --> Fetch
  Sync -- "fresh list" --> Pre --> BM --> Fetch
```

What happens:

1. **Starting offline.** `CachedRegistryClient` saves every mini-app list it fetches. When the registry cannot be reached it answers with the saved list, and `useSuperApp()` reports `online: false`, `registryFrom: 'cache'` and `registryFetchedAt`.
2. **Running offline.** Mini-apps opened or preloaded before load from the copy of their bundle the app kept. Data stays usable when storage and the SQL database are on the device (`NativeStorage`, `StorageSnapshots`). A mini-app neither opened nor preloaded on this device fails to load, and the shell can say so.
3. **Coming back.** `RegistrySync` retries after `retryInterval`, backing off to `maxRetryInterval`, and at once when `NativeNetworkStatus` reports a connection. On success, `online` turns true, the list is replaced, and `generation` goes up by one: every `MiniAppView` that failed while offline retries by itself.
4. **Updating.** Bundles are loaded from their URL plus `?v=<version>` (`bundleUrl`), so a mini-app whose version changed in the registry is fetched fresh, and the old one is replaced. Bump the version in the registry when you deploy a mini-app.

The shell is offline in either of two cases: the device reports no connection, or the registry cannot be reached (the server is down) whatever the device says.

### Setting it up in a shell

```tsx
import {
  CachedRegistryClient,
  HttpRegistryClient,
  NativeNetworkStatus,
  NativeStorage,
  SuperAppProvider,
} from 'lynx-superapp/host';
import { SqliteEngine, StorageSnapshots } from 'lynx-superapp/sqlite';

const registry = new CachedRegistryClient(new HttpRegistryClient(url), new NativeStorage(), {
  maxAge: 7 * 24 * 60 * 60 * 1000, // optional: never start from a list older than a week
});

function createDatabase() {
  'background only';
  return new SqliteEngine({ snapshots: new StorageSnapshots(new NativeStorage()) });
}

<SuperAppProvider
  registry={registry}
  storage={new NativeStorage()}        // mini-app storage on the device
  network={new NativeNetworkStatus()}
  sql={createDatabase}
>
```

```tsx
const { online, registryFetchedAt } = useSuperApp();
{!online && <text>Offline: showing mini-apps as of {new Date(registryFetchedAt!).toLocaleTimeString()}</text>}
```

`NativeStorage` and `NativeNetworkStatus` look for their native module on first use, not when created, because Lynx also renders the shell on its main thread, where native modules do not exist. Without the modules (for example in Lynx Explorer), `NativeStorage` uses its `fallback` (default: memory) and `NativeNetworkStatus` always reports online.

### Preloading mini-apps

A mini-app normally works offline only after it has been opened once. Preloading fetches chosen bundles as soon as the shell gets a list from the registry. On the first launch after install, that is the first list, so those mini-apps work offline before anyone opens them.

```ts
// In the registry: per mini-app
{ id: 'snake', version: '1.0.0', preload: true, /* ... */ }
```

```tsx
<SuperAppProvider
  preloader={new NativeBundlePreloader()}
  // optional; defaults to the registry's preload flags
  preload={(app) => app.tags?.includes('game') ?? false}
>
```

- Only lists that came from the network trigger preloading, never a saved copy. Each bundle URL is asked for once per session. The URL carries the version and digest, so a mini-app updated in the registry is preloaded again.
- After the shell comes back online, everything chosen is asked for again in case downloads failed. The host app skips bundles it already keeps.
- The host app downloads in the background and applies the same checks as when a bundle is opened, including the digest. Without the `SuperAppBundles` module (Lynx Explorer), `NativeBundlePreloader` does nothing.
- Code cannot run when Android installs an app, so "at install" means the first launch with a connection. A first launch with no connection preloads nothing until the registry answers.

### What the host app implements

The framework cannot keep files or watch the network from JavaScript, so the native app provides three things. The [demo's Android app](https://github.com/AdityaGhosh2002/superapp-demo/tree/main/android) is a complete example.

| | Name | Contract |
|---|---|---|
| Native module | `SuperAppStorage` | `readItem(key): { value: string \| null } \| { error: string }`, `setItem(key, value)` and `removeItem(key)` returning an error message or null. Synchronous, values kept on the device, writes atomic. `getItem(key): string \| null` is used when `readItem` is missing. |
| Native module | `SuperAppNetwork` | `isOnline(): boolean`, ideally only for a validated connection |
| Global event | `superapp:network` | sent with `{ online: boolean }` whenever the connection changes |
| Bundle fetcher | | fetch over the network first; keep every bundle fetched; when the network fails, answer with the kept copy. Optional but recommended: honour `sha256=<hex>` in the URL (see [Security model](#security-model)). |
| Optional | `SuperAppNavigation` + `superapp:back` | `setBackHandled(boolean)`, `exit()`; while handled, send `superapp:back` instead of closing. For `NativeBackButton`. |
| Optional | `SuperAppIntegrity` | `verify(payload, signatureBase64, keyId): boolean` with public keys built into the app. For `NativeSignatureVerifier`. |
| Optional | `SuperAppBundles` | `preload(url): string \| null`: queue a background fetch and keep the bundle (skip it if a matching copy is kept); return an error message or null. For `NativeBundlePreloader`. |
| Optional | `SuperAppCrypto` | `encrypt(keyAlias, base64)` and `decrypt(keyAlias, base64)` returning `{ value: base64 } \| { error: string }`. The key is created on first use and kept by the app. For `NativeCipher`. |

Storage errors must be reported, not answered as "missing" or "saved": the framework relies on that to never replace a database it could not read with an empty one. Host apps whose `setItem` returns nothing keep working; they just cannot report failed writes.

On Android, the modules are `LynxModule` subclasses with `@LynxMethod` methods, registered with `LynxEnv.inst().registerModule(name, Class, param)`; the event is sent with `LynxView.sendGlobalEvent`; and the fetcher is whatever the app passes to `LynxViewBuilder` for lazy bundles.

## Security model

Mini-apps share the shell's JavaScript runtime. A mini-app bundle can do anything JavaScript in that runtime can, whatever its permissions say, so **the security boundary is which bundles run**, not the host object.

| Layer | Protects against | Where |
|---|---|---|
| Signed registry | A changed, replayed or expired mini-app list | `SignedRegistryClient` + a `SignatureVerifier` with keys in native code |
| Bundle digests | A bundle changed on the server, the network or the device | `integrity` in each signed manifest, `sha256=` in the URL, checked by the host app's fetcher before running or keeping |
| URL policy | Bundles from unexpected places, plain http | `policy` prop: `requireHttps`, `allowedOrigins`, `requireIntegrity` |
| Registry validation | Malformed, oversized or ambiguous lists reaching rendering | every list, from any client or the offline copy, is validated and frozen; ids are `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`, unique, not `shell` or `superapp` |
| Permissions | Mistakes, contract drift | `PermissionGuard`; catalog entries and manifests are frozen copies, so permissions cannot be changed by mutating them |
| Storage namespaces | One mini-app reading another's values | keys are `JSON.stringify([id, key])`, so no id and key can produce another pair's key |

```mermaid
sequenceDiagram
  participant R as Registry (private key)
  participant S as Shell: SignedRegistryClient
  participant N as Host app (public keys, fetcher)
  participant C as CDN

  S->>R: GET /api/miniapps
  R-->>S: { signed, signature, keyId }
  S->>N: verify(signed, signature, keyId)
  N-->>S: true
  S->>S: check expiry and sequence, validate, freeze
  S->>N: load bundle ...?v=1.2.0&sha256=ab12...
  N->>C: GET bundle
  C-->>N: bytes
  N->>N: sha256(bytes) == ab12...? run and keep : refuse
```

Signing on the registry side, with the helpers in `lynx-superapp/registry`:

```js
import { bundleIntegrity, signRegistry } from 'lynx-superapp/registry';

const miniapps = entries.map((app) => ({ ...app, integrity: bundleIntegrity(bundleBytes(app)) }));
return signRegistry({ miniapps }, { privateKey, keyId: 'prod-1', ttl: 24 * 60 * 60 * 1000 });
```

The signature is ECDSA P-256 with SHA-256 (DER) over the exact `signed` text, which Java's `SHA256withECDSA` verifies; the demo's `SuperAppIntegrityModule` is a complete Android verifier. `sequence` must never go down: the client remembers the highest it has seen (in the `storage` you give it) and refuses older lists, so a withdrawn mini-app cannot come back through a replayed list. Rotate keys by shipping the new public key in the app under a new `keyId` before signing with it.

What this does not cover:

- A mini-app that is trusted enough to be signed but is buggy or malicious still runs with full runtime access. Review what you sign.
- Data on the device is in the app's private storage, not encrypted by the framework. Encrypt sensitive values in the host app's storage module (for example with Android Keystore).
- Offline, a list stays usable until `CachedRegistryClient`'s `maxAge`, if you set one; the signature's expiry is checked when the list is fetched, not again while offline.

## Design patterns

| Pattern | Where | Why |
|---|---|---|
| Decorator | `PermissionGuard`, `TracingHost`, `NamespacedStorage`, base `HostDecorator`, `CachedRegistryClient`, `EncryptedSnapshots`, `EncryptedStorage` | Add permissions, tracing, key prefixes, an offline copy and encryption without conditions inside the host |
| Factory | `HostFactory` | One place assembles each caller's host stack |
| Facade | `BaseHost` | One `HostApi` over many services |
| Observer | `EventBus`, `StateStore`, `SqlDatabase.subscribe`, `RegistrySync` | Mini-apps react to each other without references |
| Strategy | `RegistryClient`, `BundleLoader`, `StorageAdapter`, `SqlEngine`, `SnapshotStore`, `NetworkStatus`, `BackButton`, `SignatureVerifier`, `BundlePreloader`, `DataCipher`, `PreloadChoice` | The shell swaps how things are done |
| Template method | `HttpRegistryClient.parse`, overridden by `SignedRegistryClient` | Signed lists reuse the timeout, size limit and validation |
| Adapter | `bridgeStore`, the `Native*` classes | Any store library fits the host's state and events; native modules fit the framework's interfaces |

SOLID, briefly: `HostApi` is composed of small interfaces (`HostEvents`, `HostSql`, ...), and hooks take `Pick<HostApi, 'sql'>`-style arguments, so code depends only on what it uses. `SuperAppProvider` is the composition root, the one place concrete classes are chosen; everything else depends on the interfaces in `src/host/core/services.ts`. New behaviour arrives as a new decorator or strategy rather than as an edit to an existing class.

## Installing

```sh
npm install lynx-superapp
```

It needs `@lynx-js/react` and `@lynx-js/rspeedy` in the project, which a ReactLynx project already has. The package ships TypeScript source (`src/`); the Rspeedy presets in `lynx-superapp/config` compile it as part of the shell's or mini-app's build.

### Working on the framework next to an app

The demo and examples repositories depend on the published package. To try a local change in one of them, install this checkout as a copy:

```sh
# in the app's repository, with this one cloned beside it
npm install ../lynx-superapp --install-links
```

`--install-links` makes npm copy the package instead of linking it, so the app resolves `@lynx-js/react` from its own `node_modules`. Run it again after each change, and `npm install lynx-superapp@^0.5.0` to return to the published version.

## Tests

```sh
npm install
npm test        # 121 tests, Node's built-in runner
```

They cover the host stack and permissions, `SqlDatabase`, `SqliteEngine` (including opening a saved snapshot with Node's own `node:sqlite`), the store bridge with Redux- and Zustand-shaped stores, the web view scripts, offline behaviour, signed registries with a real P-256 key, preloading, and database encryption, including a round trip through the real SQLite engine. [test/hardening.test.js](test/hardening.test.js) holds one regression per defect found in the December 2026 review. The tests import the TypeScript source directly and need Node 24 or newer.

## Changes

See [CHANGELOG.md](CHANGELOG.md), including how to move from 0.2 to 0.3. 0.4 and 0.5 add features only.

## Licence

Apache-2.0. See [LICENSE](LICENSE). The SQLite engine uses [sql.js](https://github.com/sql-js/sql.js) (MIT).

## Limits

- Permissions are enforced in JavaScript, on the host object. Mini-apps run in the shell's runtime, so this guards against mistakes and keeps contracts honest; it is not a security sandbox against hostile code. Control which code runs with signed registries and bundle digests ([Security model](#security-model)).
- Shared SQL has no per-table permissions: a mini-app with `sql` can read and write every table.
- `SqliteEngine` keeps the whole database in memory and saves the whole file, which suits small databases (a few MB). sql.js's asm.js build is deprecated upstream in favour of WebAssembly, which Lynx's runtime does not offer; the version is pinned for that reason.
- Shared state lives in memory and is lost when the shell closes. Use storage or SQL for anything that must last.
- Offline support covers mini-apps opened or preloaded on the device. Nothing syncs device data back to a server: with `NativeStorage` the data lives on that one phone.
- `SqliteEngine` saves the whole database as one snapshot; it is not safe for several processes writing the same database.
- No telemetry is built in. `traceHostCalls` and `RegistryState.errorCode` are the hooks to build it on.
- Dependencies: `npm audit` reports 12 moderate findings, all one advisory chain in `css-what` (below 8.1.0), pulled in by the Lynx build plugins through cssnano and svgo. It runs only at build time, on your own stylesheets. The fix is out, but svgo does not accept it yet (svgo 4.1.0 needs `css-what ^7`), and npm's suggested fix downgrades the Lynx plugins. It is accepted until svgo moves; see [CHANGELOG.md](CHANGELOG.md).
- iOS and HarmonyOS shells have not been built or tested. See the [demo](https://github.com/AdityaGhosh2002/superapp-demo#what-has-been-verified) for what has been verified on Android.
