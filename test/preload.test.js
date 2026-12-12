import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { afterEach, test } from 'node:test';

import { Preloading } from '../src/host/core/Preloading.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { bundleUrl } from '../src/host/loader/bundleUrl.ts';
import { NativeBundlePreloader, NativeCipher } from '../src/host/native.ts';
import { validateManifest } from '../src/host/registry/validate.ts';
import { EncryptedSnapshots } from '../src/sqlite/EncryptedSnapshots.ts';
import { StorageSnapshots } from '../src/sqlite/StorageSnapshots.ts';

afterEach(() => {
  delete globalThis.NativeModules;
});

const app = (id, extra = {}) => ({
  id,
  name: id,
  description: '',
  version: '1.0.0',
  color: '',
  modes: ['route'],
  permissions: [],
  url: `http://x/${id}.bundle`,
  ...extra,
});

const ready = (miniapps, extra = {}) => ({
  status: 'ready',
  miniapps,
  from: 'network',
  online: true,
  generation: 0,
  ...extra,
});

function recorder() {
  const urls = [];
  return { urls, preloader: { preload: (url) => void urls.push(url) } };
}

// ---- Preloading ----

test('preloads only mini-apps whose registry entry asks for it, by default', () => {
  const { urls, preloader } = recorder();
  new Preloading(preloader).update(
    ready([app('a', { preload: true }), app('b'), app('c', { preload: false })]),
  );
  assert.deepEqual(urls, [bundleUrl(app('a'))]);
});

test('the shell can choose all, none, or with a function', () => {
  const list = ready([app('a'), app('b', { preload: true })]);
  const all = recorder();
  new Preloading(all.preloader, true).update(list);
  assert.equal(all.urls.length, 2);
  const none = recorder();
  new Preloading(none.preloader, false).update(list);
  assert.equal(none.urls.length, 0);
  const some = recorder();
  new Preloading(some.preloader, (m) => m.id === 'a').update(list);
  assert.deepEqual(some.urls, [bundleUrl(app('a'))]);
});

test('a saved list, or one still loading, preloads nothing', () => {
  const { urls, preloader } = recorder();
  const preloading = new Preloading(preloader, true);
  preloading.update(ready([app('a')], { from: 'cache', online: false }));
  preloading.update({ status: 'loading', miniapps: [], online: true, generation: 0 });
  assert.equal(urls.length, 0);
});

test('each URL is asked for once, and again when its version changes', () => {
  const { urls, preloader } = recorder();
  const preloading = new Preloading(preloader, true);
  preloading.update(ready([app('a')]));
  preloading.update(ready([app('a')]));
  preloading.update(ready([app('a', { version: '1.0.1' })]));
  assert.deepEqual(urls, [bundleUrl(app('a')), bundleUrl(app('a', { version: '1.0.1' }))]);
});

test('coming back online asks for everything again', () => {
  const { urls, preloader } = recorder();
  const preloading = new Preloading(preloader, true);
  preloading.update(ready([app('a')]));
  preloading.update(ready([app('a')], { generation: 1 }));
  assert.equal(urls.length, 2);
});

test('a refused or failing preload is reported and asked for again with the next list', async () => {
  const reported = [];
  let calls = 0;
  const preloading = new Preloading(
    {
      preload() {
        calls++;
        if (calls === 1) throw new Error('no');
        if (calls === 2) return Promise.reject(new Error('later no'));
      },
    },
    (m) => {
      if (m.id === 'bad') throw new Error('choice threw');
      return true;
    },
    (error) => reported.push(error.message),
  );
  preloading.update(ready([app('a'), app('bad')]));
  preloading.update(ready([app('a')]));
  await new Promise((resolve) => setTimeout(resolve, 0));
  preloading.update(ready([app('a')]));
  assert.equal(calls, 3);
  assert.deepEqual(reported, ['no', 'choice threw', 'later no']);
});

test('preload must be a boolean in the registry, and is kept when it is', () => {
  assert.equal(validateManifest(app('a', { preload: true })).preload, true);
  assert.equal(validateManifest(app('a')).preload, undefined);
  assert.throws(() => validateManifest(app('a', { preload: 'yes' })), /preload/);
});

test('NativeBundlePreloader calls the module, reports refusals, and does nothing without it', () => {
  new NativeBundlePreloader().preload('http://x/a'); // no module: nothing happens
  const asked = [];
  globalThis.NativeModules = {
    SuperAppBundles: {
      preload: (url) => (url.includes('bad') ? 'not allowed' : (asked.push(url), null)),
    },
  };
  assert.equal(NativeBundlePreloader.available(), true);
  new NativeBundlePreloader().preload('http://x/a');
  assert.deepEqual(asked, ['http://x/a']);
  assert.throws(() => new NativeBundlePreloader().preload('http://x/bad'), /not allowed/);
});

// ---- Encryption ----

/** AES-256-GCM in Node, standing in for the Keystore: iv(12) | ciphertext | tag(16). */
function testCipher(key = randomBytes(32)) {
  return {
    encrypt(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(plain), c.final()]);
      return new Uint8Array(Buffer.concat([iv, body, c.getAuthTag()]));
    },
    decrypt(sealed) {
      const bytes = Buffer.from(sealed);
      const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      d.setAuthTag(bytes.subarray(bytes.length - 16));
      return new Uint8Array(Buffer.concat([d.update(bytes.subarray(12, bytes.length - 16)), d.final()]));
    },
  };
}

const SQLITE = new Uint8Array([...Buffer.from('SQLite format 3\0'), 1, 2, 3, 4]);

test('the database is stored encrypted and loads back the same', async () => {
  const storage = new MemoryStorage();
  const store = new EncryptedSnapshots(new StorageSnapshots(storage), testCipher());
  assert.equal(await store.load(), null);
  await store.save(SQLITE);
  const raw = await new StorageSnapshots(storage).load();
  assert.equal(Buffer.from(raw.subarray(0, 4)).toString(), 'SAE1');
  assert.equal(Buffer.from(raw).includes(Buffer.from('SQLite format 3')), false);
  assert.deepEqual(await store.load(), SQLITE);
});

test('a plain database saved before is encrypted at once, or refused if asked', async () => {
  const storage = new MemoryStorage();
  await new StorageSnapshots(storage).save(SQLITE);
  const refusing = new EncryptedSnapshots(new StorageSnapshots(storage), testCipher(), {
    plain: 'refuse',
  });
  await assert.rejects(refusing.load(), /not encrypted/);

  const store = new EncryptedSnapshots(new StorageSnapshots(storage), testCipher());
  assert.deepEqual(await store.load(), SQLITE);
  const raw = await new StorageSnapshots(storage).load();
  assert.equal(Buffer.from(raw.subarray(0, 4)).toString(), 'SAE1');
});

test('changed bytes, another key, or junk make loading fail instead of starting empty', async () => {
  const storage = new MemoryStorage();
  const cipher = testCipher();
  await new EncryptedSnapshots(new StorageSnapshots(storage), cipher).save(SQLITE);

  const otherKey = new EncryptedSnapshots(new StorageSnapshots(storage), testCipher());
  await assert.rejects(otherKey.load(), /could not be decrypted/);

  const raw = await new StorageSnapshots(storage).load();
  raw[raw.length - 1] ^= 1;
  await new StorageSnapshots(storage).save(raw);
  await assert.rejects(
    new EncryptedSnapshots(new StorageSnapshots(storage), cipher).load(),
    /could not be decrypted/,
  );

  await new StorageSnapshots(storage).save(new Uint8Array([9, 9, 9, 9, 9]));
  await assert.rejects(
    new EncryptedSnapshots(new StorageSnapshots(storage), cipher).load(),
    /neither encrypted nor a SQLite file/,
  );
});

test('NativeCipher sends base64 with the key alias, and fails loudly', () => {
  assert.throws(() => new NativeCipher().encrypt(SQLITE), /no SuperAppCrypto module/);
  const seen = [];
  globalThis.NativeModules = {
    SuperAppCrypto: {
      // Reverses the base64 text: enough to check the round trip and the alias.
      encrypt: (alias, b64) => (seen.push(alias), { value: Buffer.from(b64, 'base64').reverse().toString('base64') }),
      decrypt: (alias, b64) => ({ value: Buffer.from(b64, 'base64').reverse().toString('base64') }),
    },
  };
  const cipher = new NativeCipher({ keyAlias: 'db' });
  assert.deepEqual(cipher.decrypt(cipher.encrypt(SQLITE)), SQLITE);
  assert.deepEqual(seen, ['db']);
  globalThis.NativeModules.SuperAppCrypto.decrypt = () => ({ error: 'bad tag' });
  assert.throws(() => cipher.decrypt(SQLITE), /bad tag/);
  globalThis.NativeModules.SuperAppCrypto.decrypt = () => null;
  assert.throws(() => cipher.decrypt(SQLITE), /no result/);
});

test('the real SQLite engine saves through EncryptedSnapshots and reopens the data', async () => {
  const { SqliteEngine } = await import('../src/sqlite/SqliteEngine.ts');
  const { SqlDatabase } = await import('../src/host/core/SqlDatabase.ts');
  const storage = new MemoryStorage();
  const cipher = testCipher();
  const snapshots = () => new EncryptedSnapshots(new StorageSnapshots(storage), cipher);

  const engine = new SqliteEngine({ snapshots: snapshots() });
  const database = new SqlDatabase(engine);
  await database.run('CREATE TABLE plays (game TEXT, score INTEGER)');
  await database.run('INSERT INTO plays VALUES (?, ?)', ['snake', 42]);
  await engine.flush();

  const raw = await new StorageSnapshots(storage).load();
  assert.equal(Buffer.from(raw).includes(Buffer.from('snake')), false, 'no plain text on disk');

  const reopened = new SqlDatabase(new SqliteEngine({ snapshots: snapshots() }));
  assert.deepEqual(await reopened.query('SELECT game, score FROM plays'), [{ game: 'snake', score: 42 }]);
});
