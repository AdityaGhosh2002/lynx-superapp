import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { EncryptedStorage } from '../src/host/core/EncryptedStorage.ts';
import { MemoryStorage } from '../src/host/core/storage.ts';
import { EncryptedSnapshots } from '../src/sqlite/EncryptedSnapshots.ts';
import { StorageSnapshots } from '../src/sqlite/StorageSnapshots.ts';
import { decodeUtf8, encodeUtf8 } from '../src/sqlite/textDecoder.ts';
import { resolveRegistry } from '../registry/index.js';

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
      return new Uint8Array(
        Buffer.concat([d.update(bytes.subarray(12, bytes.length - 16)), d.final()]),
      );
    },
  };
}

const TEXT = '{"best":18,"name":"Zoë 🐍 ✓"}';

test('encodeUtf8 matches TextEncoder, including emoji and lone surrogates', () => {
  for (const text of ['', 'abc', TEXT, 'a\uD800b', '\u{10FFFF}', 'ü'.repeat(5000)]) {
    assert.deepEqual(encodeUtf8(text), new TextEncoder().encode(text), text.slice(0, 10));
  }
  assert.equal(decodeUtf8(encodeUtf8(TEXT)), TEXT);
});

test('EncryptedStorage stores ciphertext and reads back the same text', async () => {
  const inner = new MemoryStorage();
  const storage = new EncryptedStorage(inner, testCipher());
  await storage.set('scores', TEXT);
  const raw = await inner.get('scores');
  assert.match(raw, /^superapp-enc1:/);
  assert.equal(raw.includes('best'), false);
  assert.equal(await storage.get('scores'), TEXT);
  assert.equal(await storage.get('missing'), null);
  await storage.remove('scores');
  assert.equal(await inner.get('scores'), null);
});

test('a plain value saved before is converted on first read, or refused if asked', async () => {
  const inner = new MemoryStorage();
  await inner.set('old', TEXT);
  await assert.rejects(
    new EncryptedStorage(inner, testCipher(), { plain: 'refuse' }).get('old'),
    /not encrypted/,
  );
  const storage = new EncryptedStorage(inner, testCipher());
  assert.equal(await storage.get('old'), TEXT);
  assert.match(await inner.get('old'), /^superapp-enc1:/);
  assert.equal(await storage.get('old'), TEXT);
});

test('a failed conversion still returns the plain value', async () => {
  const inner = new MemoryStorage();
  await inner.set('old', 'x');
  const storage = new EncryptedStorage(
    { get: (k) => inner.get(k), set: () => Promise.reject(new Error('disk full')), remove: (k) => inner.remove(k) },
    testCipher(),
  );
  assert.equal(await storage.get('old'), 'x');
});

test('an unreadable value fails by default, or is reset and reported', async () => {
  const inner = new MemoryStorage();
  await new EncryptedStorage(inner, testCipher()).set('k', TEXT);

  await assert.rejects(new EncryptedStorage(inner, testCipher()).get('k'), /could not be decrypted/);
  assert.notEqual(await inner.get('k'), null, 'fail keeps the value');

  const reset = [];
  const storage = new EncryptedStorage(inner, testCipher(), {
    unreadable: 'reset',
    onReset: (error, key) => reset.push(key),
  });
  assert.equal(await storage.get('k'), null);
  assert.deepEqual(reset, ['k']);
  assert.equal(await inner.get('k'), null, 'reset deletes it');
});

test('when() false passes values through untouched', async () => {
  const inner = new MemoryStorage();
  let on = false;
  const storage = new EncryptedStorage(inner, testCipher(), { when: () => on });
  await storage.set('k', 'plain');
  assert.equal(await inner.get('k'), 'plain');
  assert.equal(await storage.get('k'), 'plain');
  on = true;
  await storage.set('k', 'sealed');
  assert.match(await inner.get('k'), /^superapp-enc1:/);
});

const SQLITE = new Uint8Array([...Buffer.from('SQLite format 3\0'), 1, 2, 3]);

test('EncryptedSnapshots with reset starts empty on an unreadable file and says why', async () => {
  const storage = new MemoryStorage();
  await new EncryptedSnapshots(new StorageSnapshots(storage), testCipher()).save(SQLITE);

  const reasons = [];
  const store = new EncryptedSnapshots(new StorageSnapshots(storage), testCipher(), {
    unreadable: 'reset',
    onReset: (error) => reasons.push(error.message),
  });
  assert.equal(await store.load(), null);
  assert.equal(reasons.length, 1);

  await new StorageSnapshots(storage).save(new Uint8Array([7, 7, 7, 7, 7]));
  assert.equal(await store.load(), null);
  assert.match(reasons[1], /neither encrypted nor a SQLite file/);

  await assert.rejects(
    new EncryptedSnapshots(new StorageSnapshots(storage), testCipher()).load(),
    /neither/,
  );
});

test('resolveRegistry builds http URLs by default and any origin when asked', () => {
  const entries = [{ id: 'a', name: 'A', description: '', version: '1.0.0', color: '', modes: ['route'], permissions: [], port: 3104 }];
  assert.equal(resolveRegistry(entries, 'h').miniapps[0].url, 'http://h:3104/main.lynx.bundle');
  const https = resolveRegistry(entries, 'h', { origin: (port) => `https://h:${port + 1000}` });
  assert.equal(https.miniapps[0].url, 'https://h:4104/main.lynx.bundle');
  assert.equal('port' in https.miniapps[0], false);
});
