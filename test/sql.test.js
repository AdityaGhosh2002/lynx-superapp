import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../src/host/core/EventBus.ts';
import { HostFactory } from '../src/host/core/HostFactory.ts';
import { SqlDatabase } from '../src/host/core/SqlDatabase.ts';
import { StateStore } from '../src/host/core/StateStore.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { traceHostCalls } from '../src/host/decorators/TracingHost.ts';

/** An engine that records what it was asked and answers after a delay. */
function fakeEngine({ delay = 0 } = {}) {
  const log = [];
  const later = (value) =>
    new Promise((resolve) => setTimeout(() => resolve(value), delay));
  return {
    log,
    query: (statement) => {
      log.push(['query', statement.sql, statement.params]);
      return later([{ answer: 42 }]);
    },
    run: (statement) => {
      log.push(['run', statement.sql, statement.params]);
      if (statement.sql.includes('FAIL')) {
        return Promise.reject(new Error('engine failed'));
      }
      return later(3);
    },
    transaction: (statements) => {
      log.push(['transaction', statements.map((statement) => statement.sql)]);
      return later();
    },
  };
}

function hostsWith(database, decorators = []) {
  return new HostFactory(
    {
      navigation: { open() {}, back() {} },
      events: new EventBus(),
      state: new StateStore(),
      storage: new MemoryStorage(),
      identity: { current: () => null },
      notifier: { notify() {} },
      catalog: { list: () => [] },
      sql: database,
    },
    decorators,
  );
}

test('query returns rows and run returns the number of rows changed', async () => {
  const engine = fakeEngine();
  const database = new SqlDatabase(engine);

  assert.deepEqual(await database.query('SELECT ?', [1]), [{ answer: 42 }]);
  assert.equal(await database.run('UPDATE t SET a = ?', ['x']), 3);
  assert.deepEqual(engine.log, [
    ['query', 'SELECT ?', [1]],
    ['run', 'UPDATE t SET a = ?', ['x']],
  ]);
});

test('calls reach the engine one at a time, in the order they were made', async () => {
  let active = 0;
  let overlapped = false;
  const order = [];
  const slow = async (name) => {
    active++;
    overlapped ||= active > 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push(name);
    active--;
  };
  const database = new SqlDatabase({
    query: async ({ sql }) => (await slow(sql), []),
    run: async ({ sql }) => (await slow(sql), 0),
    transaction: async () => slow('batch'),
  });

  await Promise.all([
    database.run('first'),
    database.query('SELECT second'),
    database.batch([{ sql: 'x' }]),
    database.query('SELECT fourth'),
  ]);

  assert.equal(overlapped, false);
  assert.deepEqual(order, ['first', 'SELECT second', 'batch', 'SELECT fourth']);
});

test('subscribers hear about writes, and not about reads or failed writes', async () => {
  const database = new SqlDatabase(fakeEngine());
  let changes = 0;
  const unsubscribe = database.subscribe(() => changes++);

  await database.query('SELECT 1');
  assert.equal(changes, 0);

  await database.run('INSERT INTO t VALUES (1)');
  await database.batch([{ sql: 'INSERT INTO t VALUES (2)' }]);
  assert.equal(changes, 2);

  await assert.rejects(database.run('FAIL'), /engine failed/);
  assert.equal(changes, 2);

  unsubscribe();
  await database.run('INSERT INTO t VALUES (3)');
  assert.equal(changes, 2);
});

test('a failed call does not hold up the calls after it', async () => {
  const database = new SqlDatabase(fakeEngine());

  const failed = database.run('FAIL');
  const next = database.query('SELECT 1');

  await assert.rejects(failed);
  assert.deepEqual(await next, [{ answer: 42 }]);
});

test('transactions cannot be opened by hand, only through batch', async () => {
  const engine = fakeEngine();
  const database = new SqlDatabase(engine);

  for (const sql of ['BEGIN', '  begin immediate', 'COMMIT', 'ROLLBACK', 'SAVEPOINT a']) {
    await assert.rejects(database.run(sql), /host\.sql\.batch/);
  }
  await assert.rejects(
    database.batch([{ sql: 'INSERT INTO t VALUES (1)' }, { sql: 'COMMIT' }]),
    /host\.sql\.batch/,
  );
  assert.deepEqual(engine.log, []);

  // An empty batch is nothing to do, not an error.
  await database.batch([]);
  assert.deepEqual(engine.log, []);
});

test('the engine is created only when SQL is first used', async () => {
  let created = 0;
  const database = new SqlDatabase(() => {
    created++;
    return fakeEngine();
  });
  database.subscribe(() => {});
  assert.equal(created, 0);

  await database.query('SELECT 1');
  await database.query('SELECT 1');
  assert.equal(created, 1);
});

test('a shell without an engine refuses SQL with an explanation', async () => {
  await assert.rejects(new SqlDatabase().query('SELECT 1'), /no SQL engine/);
});

test('mini-apps with the permission share one database; others are refused', async () => {
  const engine = fakeEngine();
  const hosts = hostsWith(new SqlDatabase(engine));
  const writer = hosts.hostFor({ id: 'writer', permissions: ['sql'] });
  const reader = hosts.hostFor({ id: 'reader', permissions: ['sql'] });
  const outsider = hosts.hostFor({ id: 'outsider', permissions: ['storage'] });

  let heard = 0;
  reader.sql.subscribe(() => heard++);
  await writer.sql.run('INSERT INTO plays VALUES (?)', [7]);

  assert.equal(heard, 1, 'a write by one mini-app reaches another');
  assert.deepEqual(await reader.sql.query('SELECT * FROM plays'), [{ answer: 42 }]);
  await assert.rejects(outsider.sql.query('SELECT * FROM plays'), {
    name: 'PermissionError',
  });
  assert.equal(engine.log.length, 2, 'the refused call never reached the engine');

  // Methods still work when taken off the host object.
  const { query } = writer.sql;
  assert.deepEqual(await query('SELECT 1'), [{ answer: 42 }]);
});

test('tracing reports SQL calls with their text and how long they took', async () => {
  const calls = [];
  const hosts = hostsWith(new SqlDatabase(fakeEngine({ delay: 20 })), [
    traceHostCalls((call) => calls.push(call)),
  ]);
  const app = hosts.hostFor({ id: 'app', permissions: ['sql'] });

  await app.sql.query('SELECT * FROM plays WHERE game = ?', ['snake']);

  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.method, 'sql.query');
  assert.deepEqual(call.args, ['SELECT * FROM plays WHERE game = ?', ['snake']]);
  assert.equal(call.denied, false);
  assert.ok(call.duration >= 15, `took ${call.duration} ms`);
});
