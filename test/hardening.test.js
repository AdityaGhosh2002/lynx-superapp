// Regressions for the defects found in the 2026-12-12 review, and the
// behaviour that replaced them. One test (or group) per finding.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { EventBus } from '../src/host/core/EventBus.ts';
import { HostFactory } from '../src/host/core/HostFactory.ts';
import { RegistrySync } from '../src/host/core/RegistrySync.ts';
import { SqlDatabase } from '../src/host/core/SqlDatabase.ts';
import { StateStore } from '../src/host/core/StateStore.ts';
import { controlsTransaction, isReadOnly } from '../src/host/core/sqlText.ts';
import { MemoryStorage, NamespacedStorage, scopedKey } from '../src/host/core/storage.ts';
import { NativeBackButton, NativeStorage } from '../src/host/native.ts';
import { HttpRegistryClient } from '../src/host/registry/RegistryClient.ts';
import { RegistryError, validateRegistry } from '../src/host/registry/validate.ts';
import { bridgeStore } from '../src/miniapp/StoreBridge.ts';
import { SqliteEngine } from '../src/sqlite/SqliteEngine.ts';

const manifest = (overrides = {}) => ({
  id: 'a',
  name: 'A',
  description: '',
  version: '1.0.0',
  color: '',
  modes: ['embedded'],
  permissions: ['state'],
  url: 'https://cdn.example.com/a.bundle',
  ...overrides,
});

function services(catalog) {
  return {
    navigation: { open() {}, back() {} },
    events: new EventBus(),
    state: new StateStore(),
    storage: new MemoryStorage(),
    identity: { current: () => null },
    notifier: { notify() {} },
    catalog: { list: () => catalog },
    sql: new SqlDatabase(),
  };
}

const quiet = (fn) => async (...args) => {
  const error = console.error;
  console.error = () => {};
  try {
    return await fn(...args);
  } finally {
    console.error = error;
  }
};

afterEach(() => {
  delete globalThis.NativeModules;
  delete globalThis.lynx;
});

// 1. Catalog mutation cannot change permissions

test('catalog entries are frozen copies: pushing a permission changes nothing', () => {
  const catalog = validateRegistry([manifest({ id: 'a', permissions: ['catalog'] }), manifest({ id: 'b', permissions: [] })]);
  const factory = new HostFactory(services(catalog));
  const a = factory.hostFor(catalog[0]);

  const entries = a.catalog.list();
  assert.throws(() => entries[1].permissions.push('sql'), TypeError);
  assert.throws(() => entries[0].permissions.push('sql'), TypeError);
  assert.throws(() => { entries[1].id = 'x'; }, TypeError);

  assert.deepEqual(catalog[1].permissions, []);
  assert.equal(factory.hostFor(catalog[1]).can('sql'), false);
});

test('catalog copies are fresh even when the provider hands out mutable objects', () => {
  const raw = [manifest({ id: 'a', permissions: ['catalog'], tags: ['t'], meta: { k: 'v' } })];
  const factory = new HostFactory(services(raw));
  const entries = factory.hostFor(raw[0]).catalog.list();

  assert.notEqual(entries[0].permissions, raw[0].permissions);
  assert.ok(Object.isFrozen(entries[0].tags) && Object.isFrozen(entries[0].meta));
});

test('a host keeps the permissions it was built with when the source array changes', () => {
  const factory = new HostFactory(services([]));
  const app = { id: 'a', permissions: ['state'] };
  const host = factory.hostFor(app);
  app.permissions.push('sql');

  assert.equal(host.can('sql'), false);
});

test('validated manifests are frozen all the way down', () => {
  const [app] = validateRegistry([manifest({ tags: ['x'], meta: { k: 'v' } })]);
  for (const value of [app, app.modes, app.permissions, app.tags, app.meta]) {
    assert.ok(Object.isFrozen(value));
  }
});

// 2. Storage keys cannot collide across delimiter-containing ids

test('ids and keys containing ":" never share a storage key', async () => {
  const backing = new MemoryStorage();
  const a = new NamespacedStorage(backing, 'a');
  const ab = new NamespacedStorage(backing, 'a:b');

  await a.set('b:c', 'from a');
  await ab.set('c', 'from a:b');

  assert.equal(await a.get('b:c'), 'from a');
  assert.equal(await ab.get('c'), 'from a:b');
  assert.notEqual(scopedKey('a', 'b:c'), scopedKey('a:b', 'c'));
});

test('the registry refuses ids that could be confused with another namespace', () => {
  for (const id of ['a:b', '', 'shell', 'superapp', '-a', 'a b', 'x'.repeat(65)]) {
    assert.throws(() => validateRegistry([manifest({ id })]), RegistryError, id);
  }
});

test('values saved under the old id:key format are moved on first read', async () => {
  const backing = new MemoryStorage();
  backing.set('wallet:balance', '42');
  const storage = new NamespacedStorage(backing, 'wallet');

  assert.equal(await storage.get('balance'), '42');
  assert.equal(backing.get('wallet:balance'), null);
  assert.equal(backing.get(scopedKey('wallet', 'balance')), '42');

  await storage.remove('balance');
  assert.equal(await storage.get('balance'), null);
});

test('storage keys must be non-empty and bounded', async () => {
  const storage = new NamespacedStorage(new MemoryStorage(), 'a');
  await assert.rejects(storage.get(''), TypeError);
  await assert.rejects(storage.set('x'.repeat(513), 'v'), TypeError);
});

// 3. Query-originated writes notify and persist

test('host.sql.query refuses SQL that may write', async () => {
  const calls = [];
  const database = new SqlDatabase({
    query: async ({ sql }) => (calls.push(sql), []),
    run: async () => 0,
    transaction: async () => {},
  });

  for (const sql of [
    'INSERT INTO t VALUES (1)',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x',
    'SELECT 1; DELETE FROM t',
    'PRAGMA user_version = 3',
    'CREATE TABLE t (a)',
  ]) {
    await assert.rejects(database.query(sql), /only reads/, sql);
  }
  assert.deepEqual(calls, []);

  await database.query('  -- note\n select 1');
  await database.query('WITH x AS (SELECT 1) SELECT * FROM x');
  await database.query("SELECT 'INSERT; BEGIN' AS text");
  assert.equal(calls.length, 3);
});

test('a write reaching the SQLite engine through query is still saved', async () => {
  const saved = [];
  const engine = new SqliteEngine({
    snapshots: { load: async () => null, save: async (file) => saved.push(file) },
    saveDelay: 10_000,
  });
  await engine.run({ sql: 'CREATE TABLE t (a)' });
  await engine.flush();
  saved.length = 0;

  await engine.query({ sql: 'INSERT INTO t VALUES (1) RETURNING a' });
  await engine.flush();

  assert.equal(saved.length, 1, 'the write marked the database for saving');
});

// 4. Comment-prefixed transaction control is rejected

test('transaction control is found however it is written', () => {
  for (const sql of [
    'BEGIN',
    'begin transaction',
    '/* leading comment */ BEGIN',
    '-- line comment\nBEGIN',
    '  \n\tCOMMIT',
    'SELECT 1; BEGIN',
    'SAVEPOINT s',
    'release s',
    'END',
    'ROLLBACK',
  ]) {
    assert.equal(controlsTransaction(sql), true, sql);
  }
  for (const sql of [
    "SELECT 'BEGIN'",
    'SELECT "begin" FROM t',
    '-- BEGIN\nSELECT 1',
    '/* COMMIT */ SELECT 1',
    'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE t SET a = 1; END',
    'CREATE TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT CASE WHEN 1 THEN 1 END; END',
  ]) {
    assert.equal(controlsTransaction(sql), false, sql);
  }
});

test('a commented BEGIN cannot leave a transaction open on the shared database', async () => {
  const database = new SqlDatabase(new SqliteEngine());
  await database.run('CREATE TABLE t (a)');

  await assert.rejects(database.run('/* leading comment */ BEGIN'), /Transactions cannot/);
  await assert.rejects(database.query('/**/BEGIN'), /Transactions cannot/);
  await assert.rejects(database.batch([{ sql: '-- x\nCOMMIT' }]), /Transactions cannot/);

  // The next batch works, so nothing was left open.
  await database.batch([{ sql: 'INSERT INTO t VALUES (1)' }, { sql: 'INSERT INTO t VALUES (2)' }]);
  assert.deepEqual(await database.query('SELECT COUNT(*) AS n FROM t'), [{ n: 2 }]);
});

test('read-only detection', () => {
  assert.equal(isReadOnly('SELECT 1'), true);
  assert.equal(isReadOnly('VALUES (1)'), true);
  assert.equal(isReadOnly('EXPLAIN SELECT 1'), true);
  assert.equal(isReadOnly('SELECT 1;'), true);
  assert.equal(isReadOnly('SELECT 1; SELECT 2'), false);
  assert.equal(isReadOnly(''), false);
});

// 5. One listener cannot block the others

test('a throwing event handler does not stop later handlers or reach the publisher', () => {
  const reports = [];
  const bus = new EventBus((error, where) => reports.push(where));
  const heard = [];
  bus.subscribe('t', () => { throw new Error('boom'); });
  bus.subscribe('t', (payload) => heard.push(payload));

  assert.doesNotThrow(() => bus.publish('t', 1, 'a'));
  assert.deepEqual(heard, [1]);
  assert.deepEqual(reports, ['event "t" from a']);
});

test('a throwing state listener does not stop later listeners', () => {
  const state = new StateStore(() => {});
  const heard = [];
  state.subscribe('k', () => { throw new Error('boom'); });
  state.subscribe('k', (value) => heard.push(value));

  state.set('k', 1);
  assert.deepEqual(heard, [1]);
  assert.equal(state.get('k'), 1);
});

test('a throwing SQL change listener does not stop the others', async () => {
  const database = new SqlDatabase(
    { query: async () => [], run: async () => 1, transaction: async () => {} },
    () => {},
  );
  let heard = 0;
  database.subscribe(() => { throw new Error('boom'); });
  database.subscribe(() => heard++);

  await database.run('UPDATE t SET a = 1');
  assert.equal(heard, 1);
});

// 6. Store bridges

test('a bridge that fails part way disconnects what it had connected', () => {
  const state = new StateStore();
  let storeListeners = 0;
  const store = {
    getState: () => ({ n: 1 }),
    subscribe: () => (storeListeners++, () => storeListeners--),
  };
  const host = {
    state,
    events: { on: () => { throw new Error('no events permission'); }, emit() {} },
  };

  assert.throws(
    () => bridgeStore(host, store, { publish: { n: (s) => s.n }, on: { ping() {} } }),
    /no events permission/,
  );
  assert.equal(storeListeners, 0);
});

test('a selector returning a fresh object each time cannot loop through consume', () => {
  const state = new StateStore();
  let value = 0;
  const listeners = new Set();
  const store = {
    getState: () => ({ value }),
    subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
  };
  let publishes = 0;
  const disconnect = bridgeStore({ state, events: { on() {}, emit() {} } }, store, {
    publish: { snapshot: (s) => (publishes++, { ...s }) },
    consume: {
      snapshot: () => {
        // Changing the store from consume would re-enter publish for ever.
        value++;
        for (const l of [...listeners]) l();
      },
    },
  });
  disconnect();

  assert.ok(publishes < 10, `published ${publishes} times`);
});

// 7. Invalid registry answers never reach the loader

test('the HTTP client refuses malformed, oversized and policy-breaking answers', async () => {
  const respond = (body, init = {}) => async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
  const cases = [
    [respond('not json'), 'invalid'],
    [respond({ miniapps: 'nope' }), 'invalid'],
    [respond({ miniapps: [manifest({ modes: ['popup'] })] }), 'invalid'],
    [respond({ miniapps: [manifest(), manifest()] }), 'invalid'],
    [respond({ miniapps: [manifest({ url: 'javascript:alert(1)' })] }), 'invalid'],
    [respond({ miniapps: [manifest({ url: 'http://cdn.example.com/a.bundle' })] }), 'invalid'],
    [respond({ miniapps: [manifest({ url: 'https://evil.example/a.bundle' })] }), 'invalid'],
    [respond('x'.repeat(2000)), 'too-large'],
    [respond('{}', { status: 503 }), 'http'],
    [async () => { throw new TypeError('fetch failed'); }, 'network'],
  ];
  for (const [fetch, code] of cases) {
    const client = new HttpRegistryClient('https://registry.example/api', {
      fetch,
      maxBytes: 1000,
      policy: { requireHttps: true, allowedOrigins: ['https://cdn.example.com'] },
    });
    await assert.rejects(client.load(), (error) => error instanceof RegistryError && error.code === code, code);
  }
});

test('a valid answer comes back validated and frozen', async () => {
  const client = new HttpRegistryClient('https://registry.example/api', {
    fetch: async () => new Response(JSON.stringify({ miniapps: [{ ...manifest(), extra: 'dropped' }] })),
  });
  const [app] = await client.load();
  assert.equal('extra' in app, false);
  assert.ok(Object.isFrozen(app));
});

test('an invalid list from any client leaves the shell in error, not rendering it', async () => {
  const sync = new RegistrySync(
    { source: 'x', load: async () => [{ id: 'bad id' }] },
    { retryInterval: 1000, timers: { setTimeout: () => 1, clearTimeout() {} } },
  );
  await sync.reload();
  assert.equal(sync.current.status, 'error');
  assert.equal(sync.current.errorCode, 'invalid');
  assert.deepEqual(sync.current.miniapps, []);
});

// 8. A registry timeout enters retry and fallback

test('a stalled registry times out with code "timeout"', async () => {
  let aborted = false;
  const client = new HttpRegistryClient('https://registry.example/api', {
    timeout: 20,
    fetch: (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      }),
  });
  await assert.rejects(client.load(), (error) => error.code === 'timeout');
  assert.equal(aborted, true, 'the request was cancelled');
});

test('retries back off exponentially with jitter, capped, and reset on reconnect', async () => {
  const delays = [];
  let fire;
  const timers = {
    setTimeout: (callback, ms) => (delays.push(ms), (fire = callback), delays.length),
    clearTimeout() {},
  };
  const listeners = new Set();
  const network = {
    online: () => true,
    subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
  };
  const sync = new RegistrySync(
    { source: 'x', load: async () => { throw new Error('down'); } },
    { retryInterval: 1000, maxRetryInterval: 5000, random: () => 0.5, timers, network },
  );
  sync.start();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 4; i++) {
    fire();
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 5000, 5000]);

  for (const l of listeners) l(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(delays.at(-1), 1000, 'a reconnect starts the backoff over');
  sync.stop();
});

test('reloads asked for while one is running are coalesced, never overlapped', async () => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const sync = new RegistrySync(
    {
      source: 'x',
      load: async () => {
        calls++;
        maxActive = Math.max(maxActive, ++active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return [manifest()];
      },
    },
    { retryInterval: 1000 },
  );
  await Promise.all([sync.reload(), sync.reload(), sync.reload()]);

  assert.equal(maxActive, 1);
  assert.equal(calls, 2, 'one request, then one more for the calls made meanwhile');
  sync.stop();
});

// Offline freshness

test('a saved list older than maxAge is not used', async () => {
  const { CachedRegistryClient } = await import('../src/host/registry/CachedRegistryClient.ts');
  const storage = new MemoryStorage();
  let now = 0;
  let next = [manifest()];
  const inner = { source: 'x', load: async () => { if (next instanceof Error) throw next; return next; } };
  const client = new CachedRegistryClient(inner, storage, { now: () => now, maxAge: 1000 });
  await client.load();

  next = new Error('offline');
  now = 1000;
  assert.equal((await client.loadWithSource()).from, 'cache');
  now = 1001;
  await assert.rejects(client.load(), /offline/);
});

// 10. Native disk errors reject instead of looking like missing data or success

test('a native read error rejects instead of looking like a missing value', quiet(async () => {
  globalThis.NativeModules = {
    SuperAppStorage: {
      readItem: () => ({ error: 'EIO' }),
      getItem: () => null,
      setItem: () => 'ENOSPC: no space left',
      removeItem: () => 'EACCES',
    },
  };
  const storage = new NativeStorage();

  assert.throws(() => storage.get('k'), /Could not read "k".*EIO/);
  assert.throws(() => storage.set('k', 'v'), /Could not save "k".*ENOSPC/);
  assert.throws(() => storage.remove('k'), /Could not remove "k".*EACCES/);
}));

test('readItem results and older host apps both work', () => {
  globalThis.NativeModules = {
    SuperAppStorage: { readItem: () => ({ value: 'v' }), getItem: () => 'old', setItem: () => null, removeItem: () => undefined },
  };
  const storage = new NativeStorage();
  assert.equal(storage.get('k'), 'v');
  assert.doesNotThrow(() => storage.set('k', 'v'));
  assert.doesNotThrow(() => storage.remove('k'));

  globalThis.NativeModules = { SuperAppStorage: { getItem: () => 'old', setItem() {}, removeItem() {} } };
  assert.equal(new NativeStorage().get('k'), 'old');
});

test('a database whose snapshot cannot be read does not start empty', async () => {
  globalThis.NativeModules = {
    SuperAppStorage: { readItem: () => ({ error: 'EIO' }), getItem: () => null, setItem: () => null, removeItem: () => null },
  };
  const { StorageSnapshots } = await import('../src/sqlite/StorageSnapshots.ts');
  const database = new SqlDatabase(new SqliteEngine({ snapshots: new StorageSnapshots(new NativeStorage()) }));

  await assert.rejects(database.query('SELECT 1'), /Could not read/);
});

// Back button

test('the native Back button subscribes to the event and exits through the module', () => {
  const handlers = new Map();
  let exited = 0;
  globalThis.lynx = {
    getJSModule: () => ({
      addListener: (name, handler) => handlers.set(name, handler),
      removeListener: (name) => handlers.delete(name),
    }),
  };
  const handled = [];
  globalThis.NativeModules = {
    SuperAppNavigation: { exit: () => exited++, setBackHandled: (on) => handled.push(on) },
  };

  const back = new NativeBackButton();
  let pressed = 0;
  const off = back.subscribe(() => pressed++);
  handlers.get('superapp:back')();
  back.exit();
  off();

  assert.equal(pressed, 1);
  assert.equal(exited, 1);
  assert.equal(handlers.size, 0);
  assert.deepEqual(handled, [true, false], 'Back is routed here only while subscribed');
});
