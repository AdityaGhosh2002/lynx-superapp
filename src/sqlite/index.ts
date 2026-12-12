/**
 * SQLite inside the app, for shells that want `host.sql` without a server
 * round trip or a native module. Pass it to `SuperAppProvider` as `sql`.
 *
 * Import this only where the engine is created: it carries SQLite itself,
 * about 1.4 MB of JavaScript.
 */
export { SqliteEngine } from './SqliteEngine.js';
export type { SnapshotStore, SqliteEngineOptions } from './SqliteEngine.js';
export { StorageSnapshots } from './StorageSnapshots.js';
export { EncryptedSnapshots } from './EncryptedSnapshots.js';
export type { EncryptedSnapshotsOptions } from './EncryptedSnapshots.js';
export { base64ToBytes, bytesToBase64 } from './base64.js';
