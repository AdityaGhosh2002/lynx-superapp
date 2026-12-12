import type { MiniAppManifest, RegistryResponse } from '../src/index.js';

/**
 * A registered mini-app. The bundle URL is not stored: it is built per request
 * from the host name the client used.
 */
export interface RegistryEntry extends Omit<MiniAppManifest, 'url'> {
  /** Port of the server that serves this mini-app's bundle. */
  port: number;
  /** Bundle file name on that server. Defaults to `main.lynx.bundle`. */
  bundle?: string;
}

export interface ResolveRegistryOptions {
  /**
   * The origin bundles on `port` are served from. Defaults to
   * `http://<hostname>:<port>`; give an `https://` origin in production.
   */
  origin?: (port: number) => string;
}

/** Builds the registry response for a client that reached the registry at `hostname`. */
export function resolveRegistry(
  entries: RegistryEntry[],
  hostname: string,
  options?: ResolveRegistryOptions,
): RegistryResponse;

/** `sha256-<base64>` of the bundle bytes, for a manifest's `integrity` field. */
export function bundleIntegrity(bytes: Uint8Array): string;

export interface SignRegistryOptions {
  /** EC P-256 private key, as a KeyObject or PEM. Never ship it. */
  privateKey: import('node:crypto').KeyLike;
  keyId: string;
  /** Milliseconds the list stays valid. Defaults to 24 hours. */
  ttl?: number;
  /** Never goes down between lists. Defaults to the time of signing. */
  sequence?: number;
  /** The time of signing, for tests. */
  now?: number;
}

/** Signs a registry response for `SignedRegistryClient`: `{ signed, signature, keyId }`. */
export function signRegistry(
  response: { miniapps: unknown[] },
  options: SignRegistryOptions,
): { signed: string; signature: string; keyId: string };
