import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { RegistrySync } from '../src/host/core/RegistrySync.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { bundleUrl } from '../src/host/loader/bundleUrl.ts';
import { NativeNetworkStatus, NativeStorage } from '../src/host/native.ts';
import { CachedRegistryClient } from '../src/host/registry/CachedRegistryClient.ts';
import { StorageSnapshots } from '../src/sqlite/StorageSnapshots.ts';

const app = (version) => ({
  id: 'a',
  name: 'A',
  description: '',
  version,
  color: '',
  modes: ['route'],
  permissions: [],
  url: 'http://x/a.bundle',
});
const APPS = [app('1.0.0')];
const NEWER = [app('1.1.0')];

/** A registry that answers with whatever `next` is: a list, or an Error to throw. */
function fakeRegistry(first) {
  const registry = {
    source: 'fake',
    next: first,
    calls: 0,
    async load() {
      registry.calls++;
      if (registry.next instanceof Error) throw registry.next;
      return registry.next;
    },
  };
  return registry;
}

/** Timers that fire only when the test says so. */
function manualTimers() {
  let pending = null;
  return {
    setTimeout: (callback, ms) => (pending = { callback, ms }),
    clearTimeout: () => (pending = null),
    get pending() {
      return pending;
    },
    fire() {
      const { callback } = pending;
      pending = null;
      callback();
    },
  };
}

function fakeNetwork(online = true) {
  const listeners = new Set();
  return {
    online: () => online,
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    set(value) {
      online = value;
      for (const listener of listeners) listener(value);
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  delete globalThis.NativeModules;
  delete globalThis.lynx;
});

// CachedRegistryClient

test('a fetched list is saved and reported as from the network', async () => {
  const storage = new MemoryStorage();
  const client = new CachedRegistryClient(fakeRegistry(APPS), storage, { now: () => 1000 });

  const load = await client.loadWithSource();

  assert.deepEqual(load, { miniapps: APPS, from: 'network', fetchedAt: 1000 });
  assert.deepEqual(JSON.parse(storage.get('superapp:registry')), { miniapps: APPS, fetchedAt: 1000 });
});

test('when the network fails, the saved list is used and the error kept', async () => {
  const registry = fakeRegistry(APPS);
  const client = new CachedRegistryClient(registry, new MemoryStorage(), { now: () => 1000 });
  await client.load();

  registry.next = new Error('offline');
  const load = await client.loadWithSource();

  assert.deepEqual(load, { miniapps: APPS, from: 'cache', fetchedAt: 1000, error: 'offline', errorCode: 'network' });
  assert.deepEqual(await client.load(), APPS);
});

test('with nothing saved, or a damaged copy, the network error is thrown', async () => {
  const storage = new MemoryStorage();
  const client = new CachedRegistryClient(fakeRegistry(new Error('offline')), storage);
  await assert.rejects(client.load(), /offline/);

  storage.set('superapp:registry', '{not json');
  await assert.rejects(client.load(), /offline/);
});

test('a list that cannot be saved is still returned', async () => {
  const storage = { get: () => null, set: () => { throw new Error('disk full'); }, remove() {} };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const client = new CachedRegistryClient(fakeRegistry(APPS), storage);
    assert.deepEqual(await client.load(), APPS);
  } finally {
    console.warn = warn;
  }
});

// RegistrySync

test('online from the start: ready, online, no retry scheduled', async () => {
  const timers = manualTimers();
  const sync = new RegistrySync(fakeRegistry(APPS), { retryInterval: 5000, timers });
  sync.start();
  await settle();

  assert.equal(sync.current.status, 'ready');
  assert.equal(sync.current.online, true);
  assert.equal(sync.current.from, 'network');
  assert.equal(timers.pending, null);
  sync.stop();
});

test('starting offline uses the saved list, retries, and moves up a generation when back', async () => {
  const registry = fakeRegistry(APPS);
  const storage = new MemoryStorage();
  await new CachedRegistryClient(registry, storage).load();
  registry.next = new Error('offline');

  const timers = manualTimers();
  const sync = new RegistrySync(new CachedRegistryClient(registry, storage), {
    retryInterval: 5000,
    timers,
  });
  const seen = [];
  sync.subscribe((state) => seen.push(state));
  sync.start();
  await settle();

  assert.equal(sync.current.status, 'ready');
  assert.equal(sync.current.from, 'cache');
  assert.equal(sync.current.online, false);
  assert.deepEqual(sync.current.miniapps, APPS);
  assert.equal(timers.pending.ms, 5000);

  // Still offline at the first retry: try again later.
  timers.fire();
  await settle();
  assert.equal(sync.current.online, false);
  assert.ok(timers.pending);

  // Back online with a newer list.
  registry.next = NEWER;
  timers.fire();
  await settle();
  assert.equal(sync.current.online, true);
  assert.equal(sync.current.from, 'network');
  assert.deepEqual(sync.current.miniapps, NEWER);
  assert.equal(sync.current.generation, 1);
  assert.equal(timers.pending, null);
  assert.ok(seen.length >= 2);
  sync.stop();
});

test('with no saved list, an error is shown and retried until the registry answers', async () => {
  const registry = fakeRegistry(new Error('offline'));
  const timers = manualTimers();
  const sync = new RegistrySync(registry, { retryInterval: 1000, timers });
  sync.start();
  await settle();

  assert.equal(sync.current.status, 'error');
  assert.equal(sync.current.error, 'offline');
  assert.equal(sync.current.online, false);

  registry.next = APPS;
  timers.fire();
  await settle();
  assert.equal(sync.current.status, 'ready');
  assert.equal(sync.current.online, true);
  assert.equal(sync.current.generation, 1);
  sync.stop();
});

test('a failed refresh keeps the list already shown', async () => {
  const registry = fakeRegistry(APPS);
  const timers = manualTimers();
  const sync = new RegistrySync(registry, { retryInterval: 1000, timers });
  sync.start();
  await settle();

  registry.next = new Error('offline');
  await sync.reload();

  assert.equal(sync.current.status, 'ready');
  assert.deepEqual(sync.current.miniapps, APPS);
  assert.equal(sync.current.online, false);
  assert.ok(timers.pending);
  sync.stop();
});

test('the device reporting a connection retries at once', async () => {
  const registry = fakeRegistry(new Error('offline'));
  const network = fakeNetwork(false);
  const timers = manualTimers();
  const sync = new RegistrySync(registry, { network, retryInterval: 60000, timers });
  sync.start();
  await settle();
  assert.equal(sync.current.online, false);

  registry.next = APPS;
  network.set(true);
  await settle();

  assert.equal(sync.current.status, 'ready');
  assert.equal(sync.current.online, true);
  assert.equal(timers.pending, null, 'the scheduled retry was cancelled');
  sync.stop();
});

test('losing the connection marks the shell offline without reloading', async () => {
  const registry = fakeRegistry(APPS);
  const network = fakeNetwork(true);
  const sync = new RegistrySync(registry, { network, retryInterval: 1000, timers: manualTimers() });
  sync.start();
  await settle();
  const calls = registry.calls;

  network.set(false);
  assert.equal(sync.current.online, false);
  assert.equal(registry.calls, calls);

  network.set(true);
  assert.equal(sync.current.online, true);
  sync.stop();
});

test('nothing happens after stop', async () => {
  const registry = fakeRegistry(new Error('offline'));
  const timers = manualTimers();
  const sync = new RegistrySync(registry, { retryInterval: 1000, timers });
  sync.start();
  sync.stop();
  await settle();
  assert.equal(sync.current.status, 'loading');
  assert.equal(timers.pending, null);
});

// Native adapters

function fakeNativeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    values,
  };
}

test('NativeStorage uses the native module when the host app has one', () => {
  const module = fakeNativeStorage();
  globalThis.NativeModules = { SuperAppStorage: module };

  const storage = new NativeStorage();
  storage.set('k', 'v');
  assert.equal(storage.get('k'), 'v');
  assert.equal(module.values.get('k'), 'v');
  assert.equal(storage.native, true);
  storage.remove('k');
  assert.equal(storage.get('k'), null);
});

test('NativeStorage falls back when the module is missing, and looks only on first use', () => {
  const fallback = new MemoryStorage();
  const storage = new NativeStorage({ fallback });
  assert.equal(NativeStorage.available(), false);

  // Created before the module exists (as on Lynx's main thread), used after.
  globalThis.NativeModules = { SuperAppStorage: fakeNativeStorage() };
  storage.set('k', 'v');
  assert.equal(storage.native, true);
  assert.equal(fallback.get('k'), null);

  delete globalThis.NativeModules;
  const other = new NativeStorage({ fallback });
  other.set('k', 'v');
  assert.equal(other.native, false);
  assert.equal(fallback.get('k'), 'v');
});

test('NativeNetworkStatus asks the module and follows the global event', () => {
  let online = true;
  const listeners = new Map();
  globalThis.NativeModules = { SuperAppNetwork: { isOnline: () => online } };
  globalThis.lynx = {
    getJSModule: () => ({
      addListener: (event, listener) => listeners.set(event, listener),
      removeListener: (event) => listeners.delete(event),
    }),
  };

  const status = new NativeNetworkStatus();
  assert.equal(status.online(), true);
  const heard = [];
  const stop = status.subscribe((value) => heard.push(value));

  listeners.get('superapp:network')({ online: false }); // spread form
  listeners.get('superapp:network')([{ online: false }]); // array form, no change
  online = true;
  listeners.get('superapp:network')([{ online: true }]);

  assert.deepEqual(heard, [false, true]);
  assert.equal(status.online(), true);
  stop();
  assert.equal(listeners.size, 0);
});

test('NativeNetworkStatus without the module reports online and never fires', () => {
  const status = new NativeNetworkStatus();
  assert.equal(status.online(), true);
  const stop = status.subscribe(() => assert.fail('should not fire'));
  stop();
});

// bundleUrl and StorageSnapshots

test('bundleUrl adds the version, keeping any query and fragment', () => {
  assert.equal(bundleUrl({ url: 'http://x/a.bundle', version: '1.2.0' }), 'http://x/a.bundle?v=1.2.0');
  assert.equal(bundleUrl({ url: 'http://x/a?b=1', version: '1 2' }), 'http://x/a?b=1&v=1%202');
  assert.equal(bundleUrl({ url: 'http://x/a#f', version: '2' }), 'http://x/a?v=2#f');
  assert.equal(bundleUrl({ url: 'http://x/a', version: '' }), 'http://x/a');
});

test('StorageSnapshots round-trips the database file through storage', async () => {
  const storage = new MemoryStorage();
  const snapshots = new StorageSnapshots(storage, 'db');
  assert.equal(await snapshots.load(), null);

  const file = new Uint8Array([83, 81, 76, 0, 255, 1, 2]);
  await snapshots.save(file);
  assert.equal(typeof storage.get('db'), 'string');
  assert.deepEqual(await snapshots.load(), file);
});
