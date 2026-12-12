// Registry helpers. Plain JavaScript because a Node server loads this directly.
import { createHash, sign } from 'node:crypto';

/**
 * Builds the registry response for a client that reached the registry at
 * `hostname`. Bundle URLs use that host name, so a phone on the LAN gets
 * LAN URLs instead of "localhost". `origin` changes how a port becomes an
 * origin, for example to serve bundles over HTTPS through a proxy.
 */
export function resolveRegistry(
  entries,
  hostname,
  { origin = (port) => `http://${hostname}:${port}` } = {},
) {
  return {
    miniapps: entries.map(({ port, bundle = 'main.lynx.bundle', ...rest }) => ({
      ...rest,
      url: `${origin(port)}/${bundle}`,
    })),
  };
}

/**
 * The integrity digest of a bundle, `sha256-<base64>`, for a manifest's
 * `integrity` field. Compute it from the exact bytes that will be served.
 */
export function bundleIntegrity(bytes) {
  return `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
}

/**
 * Signs a registry response for `SignedRegistryClient`.
 *
 * - `privateKey`: an EC P-256 private key (a `KeyObject` or PEM). Keep it out
 *   of the repository and out of anything shipped to devices.
 * - `keyId`: which key this is; the app holds the matching public key under it.
 * - `ttl`: how long the list stays valid, in milliseconds. Defaults to 24 hours.
 * - `sequence`: must never go down between lists. Defaults to the time of signing.
 *
 * The signature is ECDSA with SHA-256, DER-encoded, over the UTF-8 bytes of
 * `signed`, which is what Java's `SHA256withECDSA` verifies.
 */
export function signRegistry(response, { privateKey, keyId, ttl = 24 * 60 * 60 * 1000, sequence, now = Date.now() }) {
  const signed = JSON.stringify({
    miniapps: response.miniapps,
    issuedAt: now,
    expiresAt: now + ttl,
    sequence: sequence ?? now,
  });
  const signature = sign('sha256', Buffer.from(signed, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'der',
  }).toString('base64');
  return { signed, signature, keyId };
}
