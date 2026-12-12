// Signed registries and bundle digests: the server signs with a P-256 key,
// the client verifies with the public key (here in Node, on a device in
// native code), and bundle URLs carry the digest native code checks.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';

import { MemoryStorage } from '../src/host/core/storage.ts';
import { bundleUrl } from '../src/host/loader/bundleUrl.ts';
import { SignedRegistryClient } from '../src/host/registry/SignedRegistryClient.ts';
import { RegistryError, validateRegistry } from '../src/host/registry/validate.ts';
import { bundleIntegrity, signRegistry } from '../registry/index.js';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });

/** Verifies like the Android module: SHA256withECDSA, DER signature, keys by id. */
const verifier = {
  verify: (payload, signature, keyId) =>
    keyId === 'k1' &&
    verify('sha256', Buffer.from(payload, 'utf8'), { key: publicKey, dsaEncoding: 'der' }, Buffer.from(signature, 'base64')),
};

const BUNDLE = Buffer.from('lynx bundle bytes');
const entry = (overrides = {}) => ({
  id: 'a',
  name: 'A',
  description: '',
  version: '1.0.0',
  color: '',
  modes: ['route'],
  permissions: [],
  url: 'https://cdn.example.com/a.bundle',
  integrity: bundleIntegrity(BUNDLE),
  ...overrides,
});

function client(envelope, options = {}) {
  return new SignedRegistryClient('https://registry.example/api', verifier, {
    fetch: async () => new Response(JSON.stringify(typeof envelope === 'function' ? envelope() : envelope)),
    now: () => 1_000_000,
    ...options,
  });
}

const sign = (miniapps, options = {}) =>
  signRegistry({ miniapps }, { privateKey, keyId: 'k1', now: 1_000_000, ...options });

const invalid = (pattern) => (error) => error instanceof RegistryError && error.code === 'invalid' && pattern.test(error.message);

test('a correctly signed list is accepted', async () => {
  const [app] = await client(sign([entry()])).load();
  assert.equal(app.id, 'a');
  assert.equal(app.integrity, bundleIntegrity(BUNDLE));
});

test('a list changed after signing is refused', async () => {
  const envelope = sign([entry()]);
  envelope.signed = envelope.signed.replace('"permissions":[]', '"permissions":["sql"]');
  await assert.rejects(client(envelope).load(), invalid(/signature/));
});

test('a list signed by another key, or under an unknown key id, is refused', async () => {
  const foreign = signRegistry({ miniapps: [entry()] }, { privateKey: other.privateKey, keyId: 'k1', now: 1_000_000 });
  await assert.rejects(client(foreign).load(), invalid(/signature/));
  await assert.rejects(client(sign([entry()], { keyId: 'k9' })).load(), invalid(/signature/));
});

test('an unsigned answer is refused', async () => {
  await assert.rejects(client({ miniapps: [entry()] }).load(), invalid(/not signed/));
});

test('an expired list, or one from the future, is refused', async () => {
  await assert.rejects(client(sign([entry()], { now: 0, ttl: 1000 })).load(), invalid(/expired/));
  await assert.rejects(client(sign([entry()], { now: 1_000_000 + 60 * 60 * 1000 })).load(), invalid(/future/));
});

test('an older list than one already seen is refused, also after a restart', async () => {
  const storage = new MemoryStorage();
  await client(sign([entry()], { sequence: 5 }), { storage }).load();

  await assert.rejects(client(sign([entry()], { sequence: 4 }), { storage }).load(), invalid(/older/));
  // The same list again is fine.
  await client(sign([entry()], { sequence: 5 }), { storage }).load();
});

test('signed lists must carry a digest for every bundle', async () => {
  const { integrity: _, ...withoutDigest } = entry();
  await assert.rejects(client(sign([withoutDigest])).load(), invalid(/integrity/));
});

test('digests are validated and carried into the bundle URL as hex', () => {
  assert.throws(() => validateRegistry([entry({ integrity: 'sha256-short' })]), RegistryError);
  assert.throws(() => validateRegistry([entry({ integrity: 'md5-' + 'A'.repeat(43) + '=' })]), RegistryError);

  const [app] = validateRegistry([entry()]);
  const hex = createHash('sha256').update(BUNDLE).digest('hex');
  assert.equal(bundleUrl(app), `https://cdn.example.com/a.bundle?v=1.0.0&sha256=${hex}`);
});
