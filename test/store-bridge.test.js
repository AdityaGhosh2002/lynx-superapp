import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../src/host/core/EventBus.ts';
import { HostFactory } from '../src/host/core/HostFactory.ts';
import { StateStore } from '../src/host/core/StateStore.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { bridgeStore } from '../src/miniapp/StoreBridge.ts';

function hosts() {
  return new HostFactory({
    navigation: { open() {}, back() {} },
    events: new EventBus(),
    state: new StateStore(),
    storage: new MemoryStorage(),
    identity: { current: () => null },
    notifier: { notify() {} },
    catalog: { list: () => [] },
  });
}

/** A minimal store with the same shape as a Redux or Zustand store. */
function createStore(initial) {
  let state = initial;
  const listeners = new Set();
  return {
    getState: () => state,
    setState(patch) {
      state = { ...state, ...patch };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

test('publish writes selected store values to shared state, now and on change', () => {
  const factory = hosts();
  const wallet = factory.hostFor({ id: 'wallet', permissions: ['state'] });
  const store = createStore({ balance: 120, secret: 'pin' });

  bridgeStore(wallet, store, { publish: { 'wallet:balance': (s) => s.balance } });
  assert.equal(factory.shell.state.get('wallet:balance'), 120);

  store.setState({ balance: 130 });
  assert.equal(factory.shell.state.get('wallet:balance'), 130);
  assert.equal(factory.shell.state.get('wallet:secret'), undefined);
});

test('consume feeds shared state into the store, including the current value', () => {
  const factory = hosts();
  factory.shell.state.set('theme', 'dark');
  const app = factory.hostFor({ id: 'app', permissions: ['state'] });
  const store = createStore({ theme: 'light' });

  bridgeStore(app, store, { consume: { theme: (value) => store.setState({ theme: value }) } });
  assert.equal(store.getState().theme, 'dark');

  factory.shell.state.set('theme', 'light');
  assert.equal(store.getState().theme, 'light');
});

test('on feeds events into the store', () => {
  const factory = hosts();
  const wallet = factory.hostFor({ id: 'wallet', permissions: ['events'] });
  const tasks = factory.hostFor({ id: 'tasks', permissions: ['events'] });
  const store = createStore({ balance: 0 });

  bridgeStore(wallet, store, {
    on: { 'tasks:completed': () => store.setState({ balance: store.getState().balance + 1 }) },
  });
  tasks.events.emit('tasks:completed');
  tasks.events.emit('tasks:completed');

  assert.equal(store.getState().balance, 2);
});

test('two stores bridged to the same key stay in sync without looping', () => {
  const factory = hosts();
  const a = createStore({ count: 0 });
  const b = createStore({ count: 0 });
  const link = (id, store) =>
    bridgeStore(factory.hostFor({ id, permissions: ['state'] }), store, {
      publish: { count: (s) => s.count },
      consume: { count: (value) => store.setState({ count: value }) },
    });
  link('a', a);
  link('b', b);

  a.setState({ count: 5 });
  assert.equal(b.getState().count, 5);
  b.setState({ count: 7 });
  assert.equal(a.getState().count, 7);
});

test('disconnecting stops traffic in both directions', () => {
  const factory = hosts();
  const app = factory.hostFor({ id: 'app', permissions: ['state', 'events'] });
  const store = createStore({ n: 1, pings: 0 });

  const disconnect = bridgeStore(app, store, {
    publish: { n: (s) => s.n },
    on: { ping: () => store.setState({ pings: store.getState().pings + 1 }) },
  });
  disconnect();
  store.setState({ n: 2 });
  factory.shell.events.emit('ping');

  assert.equal(factory.shell.state.get('n'), 1);
  assert.equal(store.getState().pings, 0);
});

test('the bridge only needs the permissions for the directions it uses', () => {
  const factory = hosts();
  const stateOnly = factory.hostFor({ id: 'a', permissions: ['state'] });
  const none = factory.hostFor({ id: 'b', permissions: [] });
  const store = createStore({ n: 1 });

  bridgeStore(stateOnly, store, { publish: { n: (s) => s.n } });
  assert.throws(() => bridgeStore(none, store, { publish: { n: (s) => s.n } }), {
    name: 'PermissionError',
  });
  assert.throws(() => bridgeStore(stateOnly, store, { on: { ping() {} } }), {
    name: 'PermissionError',
  });
});
