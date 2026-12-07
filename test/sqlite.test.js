// Runs the real SQLite engine, the same code the shell bundles.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { SqlDatabase } from '../src/host/core/SqlDatabase.ts';
import { SqliteEngine } from '../src/sqlite/SqliteEngine.ts';
import { base64ToBytes, bytesToBase64 } from '../src/sqlite/base64.ts';
import { decodeUtf8 } from '../src/sqlite/textDecoder.ts';

const CREATE = 'CREATE TABLE plays (id INTEGER PRIMARY KEY, game TEXT NOT NULL, score INTEGER NOT NULL)';
const INSERT = 'INSERT INTO plays (game, score) VALUES (?, ?)';

/** A snapshot store that keeps saves in memory. */
function memorySnapshots(initial = null) {
  const store = {
    saved: initial,
    saves: 0,
    load: async () => store.saved,
    save: async (file) => {
      store.saved = file;
      store.saves++;
    },
  };
  return store;
}

test('SQL runs with bound values and returns rows by column name', async () => {
  const database = new SqlDatabase(new SqliteEngine());

  await database.run(CREATE);
  assert.equal(await database.run(INSERT, ['snake', 12]), 1);
  await database.run(INSERT, ['dodge', 30]);
  await database.run(INSERT, ["Robert'); DROP TABLE plays;--", 1]);

  assert.deepEqual(
    await database.query('SELECT game, score FROM plays WHERE score > ? ORDER BY score', [5]),
    [
      { game: 'snake', score: 12 },
      { game: 'dodge', score: 30 },
    ],
  );
  assert.deepEqual(
    await database.query('SELECT COUNT(*) AS games, MAX(score) AS best, NULL AS empty FROM plays'),
    [{ games: 3, best: 30, empty: null }],
  );
  assert.equal(await database.run('UPDATE plays SET score = score + 1'), 3);
});

test('text survives a round trip whatever the language', async () => {
  const database = new SqlDatabase(new SqliteEngine());
  const text = 'héllo ✓ 你好 😀';

  assert.deepEqual(await database.query('SELECT ? AS text', [text]), [{ text }]);
  // The decoder supplied where a runtime has none gives the same answer.
  assert.equal(decodeUtf8(new TextEncoder().encode(text)), text);
  const long = 'aé✓😀'.repeat(5000);
  assert.equal(decodeUtf8(new TextEncoder().encode(long)), long);
});

test('a batch applies completely or not at all', async () => {
  const database = new SqlDatabase(new SqliteEngine());
  await database.run(CREATE);

  await database.batch([
    { sql: INSERT, params: ['snake', 1] },
    { sql: INSERT, params: ['snake', 2] },
  ]);
  await assert.rejects(
    database.batch([
      { sql: INSERT, params: ['dodge', 3] },
      { sql: INSERT, params: [null, 4] }, // game may not be null
    ]),
    /NOT NULL/,
  );

  assert.deepEqual(await database.query('SELECT game, score FROM plays ORDER BY id'), [
    { game: 'snake', score: 1 },
    { game: 'snake', score: 2 },
  ]);
  // The database is usable after the failed batch.
  assert.equal(await database.run(INSERT, ['dodge', 5]), 1);
});

test('a mistake in the SQL is reported and does no harm', async () => {
  const database = new SqlDatabase(new SqliteEngine());

  await assert.rejects(database.query('SELEC 1'), /syntax error/);
  await assert.rejects(database.query('SELECT * FROM missing'), /no such table/);
  assert.deepEqual(await database.query('SELECT 1 AS one'), [{ one: 1 }]);
});

test('the database is saved after a burst of writes and restored on the next start', async () => {
  const snapshots = memorySnapshots();
  const engine = new SqliteEngine({ snapshots, saveDelay: 10 });
  const database = new SqlDatabase(engine);

  await database.run(CREATE);
  for (let score = 0; score < 20; score++) {
    await database.run(INSERT, ['snake', score]);
  }
  assert.equal(snapshots.saves, 0, 'nothing is saved while writes keep coming');

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(snapshots.saves, 1, 'one save for the whole burst');

  // Queries keep working after a save, which resets the statement cache.
  assert.deepEqual(await database.query('SELECT COUNT(*) AS n FROM plays'), [{ n: 20 }]);
  await database.run(INSERT, ['dodge', 99]);
  await engine.flush();
  assert.equal(snapshots.saves, 2);

  // Reading does not save.
  await database.query('SELECT * FROM plays');
  await engine.flush();
  assert.equal(snapshots.saves, 2);

  const restarted = new SqlDatabase(new SqliteEngine({ snapshots }));
  assert.deepEqual(
    await restarted.query('SELECT game, COUNT(*) AS n FROM plays GROUP BY game ORDER BY game'),
    [
      { game: 'dodge', n: 1 },
      { game: 'snake', n: 20 },
    ],
  );
});

test('a saved database is an ordinary SQLite file', async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    t.skip('this Node has no built-in SQLite to compare with');
    return;
  }
  const snapshots = memorySnapshots();
  const engine = new SqliteEngine({ snapshots });
  const database = new SqlDatabase(engine);
  await database.run(CREATE);
  await database.run(INSERT, ['snake', 41]);
  await engine.flush();

  // Through base64, the way a snapshot store would send it to a server.
  const file = base64ToBytes(bytesToBase64(snapshots.saved));
  const folder = mkdtempSync(path.join(tmpdir(), 'superapp-sqlite-'));
  try {
    const location = path.join(folder, 'shared.sqlite');
    writeFileSync(location, file);
    const native = new DatabaseSync(location);
    const rows = native.prepare('SELECT game, score FROM plays').all();
    native.close();
    assert.deepEqual(rows.map((row) => ({ ...row })), [{ game: 'snake', score: 41 }]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a saved database that cannot be read is never replaced by an empty one', async () => {
  let reachable = false;
  const snapshots = memorySnapshots();
  const load = snapshots.load;
  snapshots.load = async () => {
    if (!reachable) throw new Error('server unreachable');
    return load();
  };
  const database = new SqlDatabase(new SqliteEngine({ snapshots, saveDelay: 1 }));

  await assert.rejects(database.run(CREATE), /server unreachable/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(snapshots.saves, 0);

  // Once the store answers, the same engine starts normally.
  reachable = true;
  await database.run(CREATE);
  assert.deepEqual(await database.query('SELECT COUNT(*) AS n FROM plays'), [{ n: 0 }]);
});

test('a failed save is reported and retried after the next write', async () => {
  const errors = [];
  const snapshots = memorySnapshots();
  const save = snapshots.save;
  let failing = true;
  snapshots.save = async (file) => {
    if (failing) throw new Error('disk full');
    return save(file);
  };
  const engine = new SqliteEngine({ snapshots, onSaveError: (error) => errors.push(error.message) });
  const database = new SqlDatabase(engine);

  await database.run(CREATE);
  await engine.flush();
  assert.deepEqual(errors, ['disk full']);

  failing = false;
  await engine.flush();
  assert.equal(snapshots.saves, 1);
});

test('statements beyond the cache size are still correct', async () => {
  const database = new SqlDatabase(new SqliteEngine({ statementCache: 2 }));

  for (let round = 0; round < 3; round++) {
    for (let n = 0; n < 5; n++) {
      assert.deepEqual(await database.query(`SELECT ${n} + ? AS sum`, [round]), [{ sum: n + round }]);
    }
  }
});

test('base64 round-trips every byte and length', () => {
  for (const length of [0, 1, 2, 3, 4, 255, 256, 10_000]) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) % 256);
    const text = bytesToBase64(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64'));
    assert.deepEqual(base64ToBytes(text), bytes);
  }
});
