# Changelog

## 0.5.0

Protects everything on the device and keeps working when a key is lost. Nothing to change when upgrading.

### Encryption

- `EncryptedStorage` encrypts every value of any `StorageAdapter` (mini-app storage, the saved mini-app list) with a `DataCipher` such as `NativeCipher`. Plain values saved earlier are converted on first read. `when` lets values pass through where data is not on the device (a server fallback).
- Recovery from a lost key or damaged data: `unreadable: 'reset'` on `EncryptedStorage` and `EncryptedSnapshots` clears what cannot be decrypted, calls `onReset`, and carries on empty, instead of failing for good. `fail` stays the default.
- `encodeUtf8`, the counterpart of `decodeUtf8`, without `TextEncoder`.

### Registry

- `resolveRegistry(entries, hostname, { origin })` builds bundle URLs from any origin, for example HTTPS through a proxy.

### Maintenance

- Development builds use Rspeedy 0.19 (Rsbuild 2.3, Rspack 2.3), which no longer prints "ObjectRef is not unref" warnings at exit ([rspack#16115](https://github.com/web-infra-dev/rspack/issues/16115)).
- `npm audit`: 12 moderate findings remain, all [css-what](https://github.com/advisories/GHSA-4x64-245j-54h4) below 8.1.0 via `@lynx-js/react-rsbuild-plugin` → cssnano → svgo. They run at build time only, on the project's own CSS. svgo 4.1.0 still requires `css-what ^7`, and `npm audit fix --force` would downgrade the Lynx plugins, so they are accepted until svgo updates.

## 0.4.0

New features. Nothing to change when upgrading.

### Preloading

- Manifests may set `preload: true`. With a `preloader` on `SuperAppProvider`, those mini-apps' bundles are fetched as soon as a list arrives from the registry (on the first launch after install, the first list), so they work offline before they are ever opened. The `preload` prop chooses differently: `true`, `false` or a function.
- `BundlePreloader` interface, `Preloading` (the policy, usable on its own), and `NativeBundlePreloader` for a host app's `SuperAppBundles.preload(url)` module.

### Database encryption

- `EncryptedSnapshots` (in `lynx-superapp/sqlite`) encrypts the SQLite file around any `SnapshotStore`. An unencrypted database saved earlier is encrypted on first load, or refused with `{ plain: 'refuse' }`. A file that cannot be decrypted stops the engine from starting instead of being replaced.
- `DataCipher` interface, and `NativeCipher` for a host app's `SuperAppCrypto` module, whose key never reaches JavaScript.

## 0.3.0

Safe and predictable under failure. Most changes come from an external review in December 2026; [test/hardening.test.js](test/hardening.test.js) has a regression test for each defect it found.

### Breaking changes and how to move

| Change | What to do |
|---|---|
| `host.sql.query` only reads (`SELECT`, `VALUES`, `EXPLAIN`, `WITH ... SELECT`). Anything else is refused. | Use `host.sql.run` (or `batch`) for writes. Before, a write through `query` changed the database without telling subscribers or saving the snapshot. |
| Every registry list is validated. Entries need `id`, `name`, `version` (`x.y.z`), non-empty `modes`, known `permissions` and an absolute http(s) `url`; ids match `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` and may not be `shell` or `superapp`. One bad entry refuses the whole list. | Check your registry. `validateRegistry(list)` from `lynx-superapp/host` reports the first problem. |
| Manifests, the mini-app list and catalog entries are frozen. | Copy before changing (`[...miniapps].sort()`). |
| Storage keys are stored as `JSON.stringify([id, key])` instead of `id:key`. | Nothing: old values are moved the first time they are read. |
| `RegistryState.online` is true whenever the registry answered, even if the device reported no connection. | Nothing for most shells. |

### Security

- `SignedRegistryClient` and `SignatureVerifier`: the registry signs its list (ECDSA P-256), with an expiry and a sequence that never goes down, so changed, expired and replayed lists are refused. `NativeSignatureVerifier` checks signatures in the host app with built-in keys.
- Manifests may carry `integrity` (`sha256-<base64>`); it is added to the bundle URL as `sha256=<hex>` for the host app's fetcher to check. Signed lists require it.
- `lynx-superapp/registry`: `signRegistry` and `bundleIntegrity` for registry servers.
- `policy` prop (`BundleUrlPolicy`): `requireHttps`, `allowedOrigins`, `requireIntegrity`.
- Catalog entries are fresh frozen copies, and hosts copy their permissions, so mutating a catalog entry or manifest can no longer grant a permission.
- Storage keys can no longer collide between ids or keys containing `:`.
- Transaction control is found with a SQL scanner instead of a leading regex, so `/* x */ BEGIN` and `SELECT 1; BEGIN` are refused.

### Reliability

- `HttpRegistryClient`: 10 s timeout (cancels the request where `AbortController` exists), 1 MB size limit, validation, and `RegistryError` with a `code`: `network`, `timeout`, `http`, `invalid`, `too-large`. `useSuperApp().errorCode` exposes it.
- `RegistrySync`: exponential backoff with jitter up to `maxRetryInterval` (provider default 2 minutes), reset on reconnect; reloads asked for while one runs are coalesced, never overlapped; a list replaces the last good one only after it validates.
- `CachedRegistryClient`: validates before saving and when reading the saved copy; optional `maxAge`.
- A listener that throws (events, state, SQL changes) is reported and skipped; the others still run. `EventBus`, `StateStore` and `SqlDatabase` accept a reporter.
- `MiniAppView`: the loader runs inside the error boundary; the boundary starts over when the mini-app's URL or version changes; embedding cycles (A → B → A) and nesting deeper than `MAX_EMBED_DEPTH` (8) show the error UI instead of recursing.
- `bridgeStore` disconnects what it connected if setup fails part way, and cannot loop when a selector returns a fresh object each time.
- `NativeStorage`: native read and write failures reject instead of looking like a missing value or a successful save (`readItem`, and error messages from `setItem` / `removeItem`; older host apps still work).
- `SqliteEngine`: a write reaching `query` directly is still saved; if a rollback fails, the original error is kept.
- `useSqlQuery` no longer round-trips parameters through JSON.
- `NativeBackButton` and the `backButton` prop: Back closes the top mini-app page before the app.

## 0.2.0

Working offline: `CachedRegistryClient`, `RegistrySync`, `NativeStorage`, `NativeNetworkStatus`, `StorageSnapshots`, versioned bundle URLs.

## 0.1.1

Release through GitHub Actions with npm provenance.

## 0.1.0

First release.
