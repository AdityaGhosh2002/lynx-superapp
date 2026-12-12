import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../src/host/core/EventBus.ts';
import { HostFactory } from '../src/host/core/HostFactory.ts';
import { SqlDatabase } from '../src/host/core/SqlDatabase.ts';
import { StateStore } from '../src/host/core/StateStore.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { HostDecorator } from '../src/host/decorators/HostDecorator.ts';
import { traceHostCalls } from '../src/host/decorators/TracingHost.ts';

function setup(decorators = []) {
  const toasts = [];
  const opened = [];
  const kernel = new HostFactory(
    {
      navigation: {
        open: (id, params) => opened.push({ id, params }),
        back: () => opened.pop(),
      },
      events: new EventBus(),
      state: new StateStore(),
      storage: new MemoryStorage(),
      identity: { current: () => ({ id: 'u1', name: 'Demo User' }) },
      notifier: { notify: (message, from) => toasts.push({ message, from }) },
      catalog: {
        list: () => [
          { id: 'snake', name: 'Snake', description: 'A game', version: '1.0.0', color: '#0a0', modes: ['embedded'], permissions: [], tags: ['game'], url: 'http://host/snake.bundle' },
        ],
      },
      sql: new SqlDatabase({
        query: async () => [{ n: 1 }],
        run: async () => 1,
        transaction: async () => {},
      }),
    },
    decorators,
  );
  return { kernel, toasts, opened };
}

const ALL = ['events', 'state', 'storage', 'user', 'toast', 'catalog', 'embed', 'sql'];

test('events reach subscribers with the publisher id', () => {
  const { kernel } = setup();
  const a = kernel.hostFor({ id: 'a', permissions: ['events'] });
  const b = kernel.hostFor({ id: 'b', permissions: ['events'] });
  const received = [];
  const off = b.events.on('ping', (payload, from) => received.push({ payload, from }));

  a.events.emit('ping', 1);
  kernel.shell.events.emit('ping', 2);
  off();
  a.events.emit('ping', 3);

  assert.deepEqual(received, [
    { payload: 1, from: 'a' },
    { payload: 2, from: 'shell' },
  ]);
});

test('shared state is visible across mini-apps and notifies on change only', () => {
  const { kernel } = setup();
  const a = kernel.hostFor({ id: 'a', permissions: ['state'] });
  const b = kernel.hostFor({ id: 'b', permissions: ['state'] });
  const seen = [];
  b.state.subscribe('count', (value) => seen.push(value));

  a.state.set('count', 1);
  a.state.set('count', 1);
  a.state.set('count', 2);

  assert.equal(b.state.get('count'), 2);
  assert.deepEqual(seen, [1, 2]);
});

test('storage is private to each mini-app', async () => {
  const { kernel } = setup();
  const a = kernel.hostFor({ id: 'a', permissions: ['storage'] });
  const b = kernel.hostFor({ id: 'b', permissions: ['storage'] });

  await a.storage.set('token', 'from-a');

  assert.equal(await a.storage.get('token'), 'from-a');
  assert.equal(await b.storage.get('token'), null);
  await a.storage.remove('token');
  assert.equal(await a.storage.get('token'), null);
});

test('user and toast work when granted', () => {
  const { kernel, toasts } = setup();
  const a = kernel.hostFor({ id: 'a', permissions: ['user', 'toast'] });

  assert.deepEqual(a.user(), { id: 'u1', name: 'Demo User' });
  a.toast('hello');
  assert.deepEqual(toasts, [{ message: 'hello', from: 'a' }]);
});

test('every capability is refused without its permission', async () => {
  const { kernel, toasts } = setup();
  const none = kernel.hostFor({ id: 'none', permissions: [] });
  const denied = { name: 'PermissionError' };

  assert.throws(() => none.events.emit('x'), denied);
  assert.throws(() => none.events.on('x', () => {}), denied);
  assert.throws(() => none.state.get('x'), denied);
  assert.throws(() => none.state.set('x', 1), denied);
  assert.throws(() => none.state.subscribe('x', () => {}), denied);
  assert.throws(() => none.user(), denied);
  assert.throws(() => none.toast('x'), denied);
  assert.throws(() => none.catalog.list(), denied);
  await assert.rejects(none.storage.get('x'), denied);
  await assert.rejects(none.storage.set('x', '1'), denied);
  await assert.rejects(none.storage.remove('x'), denied);
  await assert.rejects(none.sql.query('SELECT 1'), denied);
  await assert.rejects(none.sql.run('DELETE FROM t'), denied);
  await assert.rejects(none.sql.batch([{ sql: 'DELETE FROM t' }]), denied);
  assert.throws(() => none.sql.subscribe(() => {}), denied);

  assert.deepEqual(toasts, []);
  for (const permission of ALL) {
    assert.equal(none.can(permission), false);
  }
});

test('navigation needs no permission', () => {
  const { kernel, opened } = setup();
  const none = kernel.hostFor({ id: 'none', permissions: [] });

  none.open('wallet', { tab: 'history' });
  assert.deepEqual(opened, [{ id: 'wallet', params: { tab: 'history' } }]);
  none.back();
  assert.deepEqual(opened, []);
});

test('a mini-app keeps one host, and a permission change gives it a new one', () => {
  const { kernel } = setup();
  const first = kernel.hostFor({ id: 'a', permissions: ['toast'] });

  assert.equal(kernel.hostFor({ id: 'a', permissions: ['toast'] }), first);
  const widened = kernel.hostFor({ id: 'a', permissions: ['toast', 'user'] });
  assert.notEqual(widened, first);
  assert.equal(widened.can('user'), true);
  assert.equal(first.can('user'), false);
});

test('a manifest without permissions is treated as having none', () => {
  const { kernel } = setup();
  const legacy = kernel.hostFor({ id: 'legacy' });

  assert.throws(() => legacy.toast('x'), { name: 'PermissionError' });
});

test('host methods work when detached from the host object', () => {
  const { kernel, opened, toasts } = setup();
  const { open, back, toast, events, state } = kernel.hostFor({
    id: 'a',
    permissions: ['toast', 'events', 'state'],
  });
  const { emit, on } = events;
  const { set, get } = state;
  const received = [];

  open('wallet');
  toast('hi');
  on('t', (payload) => received.push(payload));
  emit('t', 1);
  set('k', 2);

  assert.deepEqual(opened, [{ id: 'wallet', params: undefined }]);
  assert.deepEqual(toasts, [{ message: 'hi', from: 'a' }]);
  assert.deepEqual(received, [1]);
  assert.equal(get('k'), 2);
  back();
  assert.deepEqual(opened, []);
});

test('tracing reports each call and whether it was refused', async () => {
  const calls = [];
  const durations = [];
  const { kernel, toasts } = setup([
    traceHostCalls(({ duration, ...call }) => {
      durations.push(duration);
      calls.push(call);
    }),
  ]);
  const clock = kernel.hostFor({ id: 'clock', permissions: [] });

  clock.open('wallet');
  assert.throws(() => clock.toast('nope'), { name: 'PermissionError' });
  kernel.shell.toast('from shell');

  assert.deepEqual(calls, [
    { caller: 'clock', method: 'open', args: ['wallet', undefined], denied: false },
    { caller: 'clock', method: 'toast', args: ['nope'], denied: true },
    { caller: 'shell', method: 'toast', args: ['from shell'], denied: false },
  ]);
  assert.deepEqual(toasts, [{ message: 'from shell', from: 'shell' }]);

  // Async calls are reported when they settle.
  calls.length = 0;
  await assert.rejects(clock.storage.get('k'), { name: 'PermissionError' });
  await kernel.shell.storage.set('k', 'v');
  assert.deepEqual(calls, [
    { caller: 'clock', method: 'storage.get', args: ['k'], denied: true },
    { caller: 'shell', method: 'storage.set', args: ['k', 'v'], denied: false },
  ]);

  // Every call is timed.
  assert.equal(durations.length, 5);
  assert.ok(durations.every((duration) => duration >= 0));
});

test('a shell can add its own decorator, and cannot bypass the guard with it', () => {
  class ShoutingToasts extends HostDecorator {
    toast(message) {
      super.toast(message.toUpperCase());
    }
  }
  const { kernel, toasts } = setup([(inner) => new ShoutingToasts(inner)]);

  kernel.hostFor({ id: 'a', permissions: ['toast'] }).toast('hello');
  assert.deepEqual(toasts, [{ message: 'HELLO', from: 'a' }]);
  assert.throws(() => kernel.hostFor({ id: 'b', permissions: [] }).toast('x'), {
    name: 'PermissionError',
  });
});

test('the catalog lists registered mini-apps without their bundle URLs', () => {
  const { kernel } = setup();
  const dashboard = kernel.hostFor({ id: 'dashboard', permissions: ['catalog'] });

  const entries = dashboard.catalog.list();

  assert.deepEqual(entries, [
    { id: 'snake', name: 'Snake', description: 'A game', version: '1.0.0', color: '#0a0', modes: ['embedded'], permissions: [], tags: ['game'] },
  ]);
  assert.equal('url' in entries[0], false);
});

test('embed is a permission like any other', () => {
  const { kernel } = setup();

  assert.equal(kernel.hostFor({ id: 'arcade', permissions: ['embed'] }).can('embed'), true);
  assert.equal(kernel.hostFor({ id: 'promo', permissions: [] }).can('embed'), false);
  assert.equal(kernel.shell.can('embed'), true);
});
