import type { MiniAppManifest, RegistryResponse } from '../../index.js';

/** Where a list of mini-apps came from. */
export interface RegistryLoad {
  miniapps: MiniAppManifest[];
  /** `network`: fetched just now. `cache`: the last list saved on this device. */
  from: 'network' | 'cache';
  /** When the list was fetched, in milliseconds since 1970. */
  fetchedAt: number;
  /** Why the network could not be used, when `from` is `cache`. */
  error?: string;
}

/** Strategy: where the list of mini-apps comes from. */
export interface RegistryClient {
  /** A description of the source, for error messages. */
  readonly source: string;
  load(): Promise<MiniAppManifest[]>;
  /**
   * Optional: like `load`, but also says whether the list came from the
   * network or from a saved copy. `CachedRegistryClient` implements it.
   */
  loadWithSource?(): Promise<RegistryLoad>;
}

/** Loads the list from a URL that returns `{ miniapps: MiniAppManifest[] }`. */
export class HttpRegistryClient implements RegistryClient {
  readonly source: string;

  constructor(url: string) {
    this.source = url;
  }

  async load(): Promise<MiniAppManifest[]> {
    const response = await fetch(this.source);
    if (!response.ok) {
      throw new Error(`Registry responded with ${response.status}`);
    }
    const body = (await response.json()) as RegistryResponse;
    return body.miniapps;
  }
}

/** A fixed list, for tests or a shell that ships with its mini-apps built in. */
export class StaticRegistryClient implements RegistryClient {
  readonly source = 'static list';
  private readonly miniapps: MiniAppManifest[];

  constructor(miniapps: MiniAppManifest[]) {
    this.miniapps = miniapps;
  }

  async load(): Promise<MiniAppManifest[]> {
    return this.miniapps;
  }
}
