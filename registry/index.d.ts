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

/** Builds the registry response for a client that reached the registry at `hostname`. */
export function resolveRegistry(
  entries: RegistryEntry[],
  hostname: string,
): RegistryResponse;
