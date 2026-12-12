import type { MiniAppManifest } from '../../index.js';
import { RegistryError, validateRegistry } from './validate.js';
import type { BundleUrlPolicy, RegistryErrorCode } from './validate.js';

/** Where a list of mini-apps came from. */
export interface RegistryLoad {
  miniapps: MiniAppManifest[];
  /** `network`: fetched just now. `cache`: the last list saved on this device. */
  from: 'network' | 'cache';
  /** When the list was fetched, in milliseconds since 1970. */
  fetchedAt: number;
  /** Why the network could not be used, when `from` is `cache`. */
  error?: string;
  /** The kind of failure, when `from` is `cache`. */
  errorCode?: RegistryErrorCode;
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

export interface HttpRegistryClientOptions {
  /** Give up after this many milliseconds. Defaults to 10000. */
  timeout?: number;
  /** Refuse answers bigger than this many characters. Defaults to 1 MB. */
  maxBytes?: number;
  /** Where bundles may come from. See `BundleUrlPolicy`. */
  policy?: BundleUrlPolicy;
  /** The fetch function, for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/**
 * Loads the list from a URL that returns `{ miniapps: MiniAppManifest[] }`.
 * The answer is validated before it is returned: a list that is malformed,
 * too large or names a bundle the policy refuses never reaches the shell.
 * Failures are `RegistryError`s with a code.
 */
export class HttpRegistryClient implements RegistryClient {
  readonly source: string;
  private readonly timeout: number;
  private readonly maxBytes: number;
  protected readonly policy: BundleUrlPolicy;
  private readonly fetchImpl: typeof fetch | undefined;

  constructor(url: string, options: HttpRegistryClientOptions = {}) {
    this.source = url;
    this.timeout = options.timeout ?? 10000;
    this.maxBytes = options.maxBytes ?? 1024 * 1024;
    this.policy = options.policy ?? {};
    this.fetchImpl = options.fetch;
  }

  async load(): Promise<MiniAppManifest[]> {
    const doFetch = this.fetchImpl ?? fetch;
    // AbortController cancels the request where the runtime supports it;
    // the timer rejects either way, so a stalled request never hangs the shell.
    const controller =
      typeof AbortController === 'function' ? new AbortController() : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(
          new RegistryError(
            'timeout',
            `The registry did not answer within ${this.timeout} ms.`,
          ),
        );
      }, this.timeout);
    });

    try {
      const text = await Promise.race([this.request(doFetch, controller), timedOut]);
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new RegistryError('invalid', 'The registry did not return JSON.');
      }
      return await this.parse(body);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Turns the parsed JSON body into manifests. Subclasses add checks (signatures). */
  protected async parse(body: unknown): Promise<MiniAppManifest[]> {
    return validateRegistry(body, this.policy);
  }

  private async request(
    doFetch: typeof fetch,
    controller: AbortController | undefined,
  ): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(
        this.source,
        controller ? { signal: controller.signal } : undefined,
      );
    } catch (error) {
      throw new RegistryError(
        'network',
        `The registry could not be reached: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      throw new RegistryError('http', `Registry responded with ${response.status}`);
    }
    const declared = Number(response.headers?.get?.('content-length') ?? NaN);
    if (declared > this.maxBytes) {
      throw new RegistryError('too-large', 'The registry answer is too large.');
    }
    const text = await response.text();
    if (text.length > this.maxBytes) {
      throw new RegistryError('too-large', 'The registry answer is too large.');
    }
    return text;
  }
}

/** A fixed list, for tests or a shell that ships with its mini-apps built in. */
export class StaticRegistryClient implements RegistryClient {
  readonly source = 'static list';
  private readonly miniapps: MiniAppManifest[];

  constructor(miniapps: MiniAppManifest[]) {
    this.miniapps = miniapps;
  }

  /** Validated like any other source, so a bad entry is an error state, not a crash. */
  async load(): Promise<MiniAppManifest[]> {
    return validateRegistry(this.miniapps);
  }
}
