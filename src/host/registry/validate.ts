import type {
  MiniAppManifest,
  MiniAppMode,
  Permission,
} from '../../index.js';

/**
 * Why a registry could not be used. Shells show their own message for each
 * code instead of the raw error text, which may name internal hosts.
 * - `network`: the request failed (no connection, DNS, refused).
 * - `timeout`: no complete answer in time.
 * - `http`: the server answered with an error status.
 * - `invalid`: the answer was not a valid list of mini-apps.
 * - `too-large`: the answer was bigger than allowed.
 */
export type RegistryErrorCode =
  | 'network'
  | 'timeout'
  | 'http'
  | 'invalid'
  | 'too-large';

export class RegistryError extends Error {
  readonly code: RegistryErrorCode;

  constructor(code: RegistryErrorCode, message: string) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
  }
}

/** The error code of anything thrown while loading a registry. */
export function registryErrorCode(error: unknown): RegistryErrorCode {
  return error instanceof RegistryError ? error.code : 'network';
}

/**
 * Where bundles may come from. Without a policy every absolute http(s) URL
 * is accepted, which suits local development; release shells should set one.
 */
export interface BundleUrlPolicy {
  /** Refuse `http:` bundle URLs. */
  requireHttps?: boolean;
  /**
   * Origins bundles may be loaded from, such as `https://cdn.example.com`
   * (scheme, host and port, no path). Matched exactly, case-insensitively.
   */
  allowedOrigins?: readonly string[];
  /** Refuse manifests without an `integrity` digest. */
  requireIntegrity?: boolean;
}

/** `sha256-` and the base64 of a 32-byte digest. */
export const INTEGRITY = /^sha256-[A-Za-z0-9+/]{43}=$/;

/** Mini-app ids: letters, digits, `.`, `_` and `-`, starting with a letter or digit, at most 64. */
export const MINIAPP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `shell` is the shell's own host; `superapp` prefixes the framework's own storage keys. */
const RESERVED_IDS = new Set(['shell', 'superapp']);

const MODES: readonly MiniAppMode[] = ['embedded', 'route'];
const PERMISSIONS: readonly Permission[] = [
  'events',
  'state',
  'storage',
  'user',
  'toast',
  'catalog',
  'embed',
  'sql',
];
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.+-]{1,64})?$/;

export const REGISTRY_LIMITS = {
  miniapps: 200,
  name: 100,
  description: 500,
  color: 32,
  url: 2048,
  tags: 32,
  tag: 64,
  metaEntries: 32,
  metaKey: 64,
  metaValue: 500,
} as const;

/** The scheme, host and port of an absolute http(s) URL, lower-cased; null if it is not one. */
export function urlOrigin(url: string): string | null {
  const match = /^(https?):\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#]|$)/.exec(
    url,
  );
  if (!match) {
    return null;
  }
  const [, scheme, host, port] = match;
  return `${scheme!.toLowerCase()}://${host!.toLowerCase()}${port ? `:${port}` : ''}`;
}

/** Throws a `RegistryError` unless `url` is allowed by `policy`. */
export function checkBundleUrl(url: string, policy: BundleUrlPolicy = {}): void {
  const origin = urlOrigin(url);
  if (!origin) {
    throw new RegistryError('invalid', 'A bundle URL is not an absolute http(s) URL.');
  }
  if (policy.requireHttps && !origin.startsWith('https://')) {
    throw new RegistryError('invalid', 'A bundle URL is not HTTPS.');
  }
  if (
    policy.allowedOrigins &&
    !policy.allowedOrigins.some((allowed) => allowed.toLowerCase() === origin)
  ) {
    throw new RegistryError('invalid', `Bundles from ${origin} are not allowed.`);
  }
}

function fail(index: number, field: string, problem: string): never {
  throw new RegistryError(
    'invalid',
    `Mini-app #${index + 1} in the registry has ${problem} ${field}.`,
  );
}

function boundedString(
  value: unknown,
  max: number,
  index: number,
  field: string,
): string {
  if (typeof value !== 'string') {
    fail(index, field, 'no valid');
  }
  if (value.length > max) {
    fail(index, field, `a too long (over ${max} characters)`);
  }
  return value;
}

function oneOfEach<T extends string>(
  value: unknown,
  allowed: readonly T[],
  index: number,
  field: string,
): T[] {
  if (!Array.isArray(value)) {
    fail(index, field, 'no valid');
  }
  const seen = new Set<T>();
  for (const item of value) {
    if (!allowed.includes(item as T)) {
      fail(index, field, 'an unknown value in');
    }
    seen.add(item as T);
  }
  return [...seen];
}

/**
 * Checks one entry and returns a clean copy: known fields only, frozen all
 * the way down, so nothing that receives it can change it.
 */
export function validateManifest(
  input: unknown,
  index = 0,
  policy: BundleUrlPolicy = {},
): MiniAppManifest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    fail(index, 'entry', 'no valid');
  }
  const raw = input as Record<string, unknown>;

  const id = raw.id;
  if (typeof id !== 'string' || !MINIAPP_ID.test(id) || RESERVED_IDS.has(id)) {
    fail(index, 'id', 'an invalid');
  }
  const version = raw.version;
  if (typeof version !== 'string' || !VERSION.test(version)) {
    fail(index, 'version (expected x.y.z)', 'an invalid');
  }
  const url = boundedString(raw.url, REGISTRY_LIMITS.url, index, 'url');
  try {
    checkBundleUrl(url, policy);
  } catch (error) {
    throw new RegistryError(
      'invalid',
      `Mini-app "${id}": ${(error as Error).message}`,
    );
  }
  const modes = oneOfEach(raw.modes, MODES, index, 'modes');
  if (modes.length === 0) {
    fail(index, 'modes', 'empty');
  }

  const manifest: MiniAppManifest = {
    id,
    name: boundedString(raw.name, REGISTRY_LIMITS.name, index, 'name'),
    description: boundedString(
      raw.description ?? '',
      REGISTRY_LIMITS.description,
      index,
      'description',
    ),
    version,
    color: boundedString(raw.color ?? '', REGISTRY_LIMITS.color, index, 'color'),
    modes: Object.freeze(modes) as MiniAppMode[],
    permissions: Object.freeze(
      oneOfEach(raw.permissions ?? [], PERMISSIONS, index, 'permissions'),
    ) as Permission[],
    url,
  };

  if (raw.integrity !== undefined) {
    if (typeof raw.integrity !== 'string' || !INTEGRITY.test(raw.integrity)) {
      fail(index, 'integrity (expected sha256-<base64>)', 'an invalid');
    }
    manifest.integrity = raw.integrity;
  } else if (policy.requireIntegrity) {
    fail(index, 'integrity', 'no');
  }
  if (raw.preload !== undefined) {
    if (typeof raw.preload !== 'boolean') {
      fail(index, 'preload (expected true or false)', 'an invalid');
    }
    manifest.preload = raw.preload;
  }
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.length > REGISTRY_LIMITS.tags) {
      fail(index, 'tags', 'invalid');
    }
    manifest.tags = Object.freeze(
      raw.tags.map((tag) => boundedString(tag, REGISTRY_LIMITS.tag, index, 'tags')),
    ) as string[];
  }
  if (raw.meta !== undefined) {
    if (typeof raw.meta !== 'object' || raw.meta === null || Array.isArray(raw.meta)) {
      fail(index, 'meta', 'invalid');
    }
    const entries = Object.entries(raw.meta as Record<string, unknown>);
    if (entries.length > REGISTRY_LIMITS.metaEntries) {
      fail(index, 'meta', 'too many entries in');
    }
    const meta: Record<string, string> = {};
    for (const [key, value] of entries) {
      boundedString(key, REGISTRY_LIMITS.metaKey, index, 'meta key');
      meta[key] = boundedString(value, REGISTRY_LIMITS.metaValue, index, `meta "${key}"`);
    }
    manifest.meta = Object.freeze(meta) as Record<string, string>;
  }
  return Object.freeze(manifest) as MiniAppManifest;
}

/**
 * Checks a registry answer, `{ miniapps: [...] }` or a bare array, and
 * returns frozen, validated manifests. Throws a `RegistryError` with code
 * `invalid` if anything is wrong: a list is used whole or not at all.
 */
export function validateRegistry(
  input: unknown,
  policy: BundleUrlPolicy = {},
): MiniAppManifest[] {
  const list = Array.isArray(input)
    ? input
    : typeof input === 'object' && input !== null
      ? (input as { miniapps?: unknown }).miniapps
      : undefined;
  if (!Array.isArray(list)) {
    throw new RegistryError('invalid', 'The registry did not return a list of mini-apps.');
  }
  if (list.length > REGISTRY_LIMITS.miniapps) {
    throw new RegistryError(
      'invalid',
      `The registry lists more than ${REGISTRY_LIMITS.miniapps} mini-apps.`,
    );
  }
  const ids = new Set<string>();
  const manifests = list.map((entry, index) => {
    const manifest = validateManifest(entry, index, policy);
    if (ids.has(manifest.id)) {
      throw new RegistryError('invalid', `The registry lists "${manifest.id}" twice.`);
    }
    ids.add(manifest.id);
    return manifest;
  });
  return Object.freeze(manifests) as MiniAppManifest[];
}
