/**
 * Adapters for native modules a host app can provide. The framework does not
 * require them: without them the shell keeps everything in memory and only
 * notices it is offline when the registry cannot be reached.
 *
 * The contract a host app implements (see the README, "Working offline"):
 *
 *   module SuperAppStorage   readItem(key): { value: string | null } | { error: string }
 *                            getItem(key): string | null    (used if readItem is missing)
 *                            setItem(key, value): string | null   error message, or null when saved
 *                            removeItem(key): string | null       error message, or null when removed
 *   module SuperAppNetwork   isOnline(): boolean
 *   global event superapp:network   payload { online: boolean }
 *   module SuperAppNavigation  setBackHandled(handled: boolean): void
 *                                 while true, Back sends superapp:back instead of closing
 *                              exit(): void   do what Back would have done: close the app
 *   global event superapp:back      the user pressed the system Back button
 *   module SuperAppIntegrity   verify(payload, signatureBase64, keyId): boolean
 *                              with public keys built into the app
 *   bundle URLs with sha256=<hex>   the fetcher refuses bytes with another digest
 *   module SuperAppBundles     preload(url): string | null   error message, or null once queued
 *                              fetches and keeps the bundle in the background, unless kept
 *   module SuperAppCrypto      encrypt(keyAlias, base64): { value: base64 } | { error: string }
 *                              decrypt(keyAlias, base64): { value: base64 } | { error: string }
 *                              with a key the host app creates on first use and keeps
 *
 * Storage failures must be reported, never answered as "missing" or
 * "saved": the framework relies on that to avoid replacing data it could
 * not read. Older host apps whose setItem returns nothing keep working.
 *
 * Native modules exist only on the background thread, where mini-app code
 * runs. Both adapters therefore look for their module on first use, not when
 * they are created, so they can be created while the shell renders.
 */
import type {
  BackButton,
  BundlePreloader,
  DataCipher,
  NetworkStatus,
  StorageAdapter,
} from './core/services.js';
import { base64ToBytes, bytesToBase64 } from '../sqlite/base64.js';
import type { SignatureVerifier } from './registry/SignedRegistryClient.js';
import { MemoryStorage } from './core/storage.js';

type NativeModule = Record<string, ((...args: unknown[]) => unknown) | undefined>;

interface EventEmitter {
  addListener(event: string, listener: (...args: unknown[]) => void): void;
  removeListener(event: string, listener: (...args: unknown[]) => void): void;
}

interface LynxGlobal {
  getJSModule?(name: string): EventEmitter | undefined;
}

// Lynx gives app code `NativeModules` and `lynx` as variables in scope, not
// as properties of globalThis, so they are read by name. Elsewhere (tests)
// the names resolve to globals.
function lynxGlobal<T>(name: 'NativeModules' | 'lynx'): T | undefined {
  try {
    return (name === 'NativeModules'
      ? typeof NativeModules === 'undefined'
        ? undefined
        : NativeModules
      : typeof lynx === 'undefined'
        ? undefined
        : lynx) as T | undefined;
  } catch {
    return undefined;
  }
}

function nativeModule(name: string): NativeModule | undefined {
  return lynxGlobal<Record<string, NativeModule>>('NativeModules')?.[name];
}

function hasMethods(module: NativeModule | undefined, methods: string[]) {
  return !!module && methods.every((method) => typeof module[method] === 'function');
}

const STORAGE_METHODS = ['getItem', 'setItem', 'removeItem'];

/** A native write answers with an error message, or nothing when it worked. */
function failIfError(result: unknown, action: string, key: string): void {
  if (typeof result === 'string' && result.length > 0) {
    throw new Error(`Could not ${action} "${key}" in device storage: ${result}`);
  }
}

/** The handler's payload: Lynx passes event parameters spread or as one array. */
function eventPayload<T>(args: unknown[]): T | undefined {
  return (Array.isArray(args[0]) ? args[0][0] : args[0]) as T | undefined;
}

function globalEvents(): EventEmitter | undefined {
  return lynxGlobal<LynxGlobal>('lynx')?.getJSModule?.('GlobalEventEmitter');
}

export interface NativeStorageOptions {
  /** Defaults to `SuperAppStorage`. */
  moduleName?: string;
  /**
   * Used when the host app has no such module, such as in Lynx Explorer.
   * Defaults to `MemoryStorage`.
   */
  fallback?: StorageAdapter;
}

/**
 * Storage on the device, through the host app's `SuperAppStorage` native
 * module, so it lasts between launches and works offline. Falls back to
 * `fallback` when the module is missing.
 */
export class NativeStorage implements StorageAdapter {
  /** Whether the host app provides the module. Only meaningful on the background thread. */
  static available(moduleName = 'SuperAppStorage'): boolean {
    return hasMethods(nativeModule(moduleName), STORAGE_METHODS);
  }

  private readonly moduleName: string;
  private readonly fallback: StorageAdapter;
  private target?: { native: NativeModule } | { adapter: StorageAdapter };

  constructor(options: NativeStorageOptions = {}) {
    this.moduleName = options.moduleName ?? 'SuperAppStorage';
    this.fallback = options.fallback ?? new MemoryStorage();
  }

  /** True once used, if the native module was found. */
  get native(): boolean {
    return !!this.target && 'native' in this.target;
  }

  get(key: string): Promise<string | null> | string | null {
    const target = this.resolve();
    if ('adapter' in target) {
      return target.adapter.get(key);
    }
    if (typeof target.native.readItem === 'function') {
      const result = target.native.readItem(key) as
        | { value?: unknown; error?: unknown }
        | null
        | undefined;
      if (result && typeof result.error === 'string') {
        throw new Error(`Could not read "${key}" from device storage: ${result.error}`);
      }
      return typeof result?.value === 'string' ? result.value : null;
    }
    const value = target.native.getItem!(key);
    return typeof value === 'string' ? value : null;
  }

  set(key: string, value: string): Promise<void> | void {
    const target = this.resolve();
    if ('adapter' in target) {
      return target.adapter.set(key, value);
    }
    failIfError(target.native.setItem!(key, value), 'save', key);
  }

  remove(key: string): Promise<void> | void {
    const target = this.resolve();
    if ('adapter' in target) {
      return target.adapter.remove(key);
    }
    failIfError(target.native.removeItem!(key), 'remove', key);
  }

  private resolve() {
    if (!this.target) {
      const module = nativeModule(this.moduleName);
      this.target =
        module && hasMethods(module, STORAGE_METHODS)
          ? { native: module }
          : { adapter: this.fallback };
    }
    return this.target;
  }
}

export interface NativeNetworkStatusOptions {
  /** Defaults to `SuperAppNetwork`. */
  moduleName?: string;
  /** Defaults to `superapp:network`. */
  eventName?: string;
}

/**
 * The connection state as the host app reports it: asked from the
 * `SuperAppNetwork` module, then followed through a Lynx global event.
 * Without the module it always reports online, and the shell relies on
 * whether the registry answers.
 */
export class NativeNetworkStatus implements NetworkStatus {
  /** Whether the host app provides the module. Only meaningful on the background thread. */
  static available(moduleName = 'SuperAppNetwork'): boolean {
    return hasMethods(nativeModule(moduleName), ['isOnline']);
  }

  private readonly moduleName: string;
  private readonly eventName: string;
  private current?: boolean;

  constructor(options: NativeNetworkStatusOptions = {}) {
    this.moduleName = options.moduleName ?? 'SuperAppNetwork';
    this.eventName = options.eventName ?? 'superapp:network';
  }

  online(): boolean {
    this.current ??= this.ask();
    return this.current;
  }

  subscribe(listener: (online: boolean) => void): () => void {
    const emitter = globalEvents();
    if (!emitter || !NativeNetworkStatus.available(this.moduleName)) {
      return () => {};
    }
    // Each subscriber compares with what it last heard, so none misses a change.
    let last = this.online();
    const handle = (...args: unknown[]) => {
      const payload = eventPayload<{ online?: unknown }>(args);
      const online =
        typeof payload?.online === 'boolean' ? payload.online : this.ask();
      this.current = online;
      if (online !== last) {
        last = online;
        listener(online);
      }
    };
    emitter.addListener(this.eventName, handle);
    return () => emitter.removeListener(this.eventName, handle);
  }

  private ask(): boolean {
    const module = nativeModule(this.moduleName);
    if (!module || typeof module.isOnline !== 'function') {
      return true;
    }
    try {
      return module.isOnline() !== false;
    } catch {
      return true;
    }
  }
}

/**
 * Checks registry signatures in native code, with public keys built into
 * the host app (the `SuperAppIntegrity` module). Without the module every
 * signature is refused: a shell that asks for signed lists never silently
 * accepts unsigned ones.
 */
export class NativeSignatureVerifier implements SignatureVerifier {
  static available(moduleName = 'SuperAppIntegrity'): boolean {
    return hasMethods(nativeModule(moduleName), ['verify']);
  }

  private readonly moduleName: string;

  constructor(options: { moduleName?: string } = {}) {
    this.moduleName = options.moduleName ?? 'SuperAppIntegrity';
  }

  verify(payload: string, signature: string, keyId: string): boolean {
    const module = nativeModule(this.moduleName);
    if (!module || typeof module.verify !== 'function') {
      return false;
    }
    return module.verify(payload, signature, keyId) === true;
  }
}

export interface NativeBackButtonOptions {
  /** Defaults to `SuperAppNavigation`. */
  moduleName?: string;
  /** Defaults to `superapp:back`. */
  eventName?: string;
}

/**
 * The system Back button, as the host app reports it: the host app sends
 * the `superapp:back` global event instead of closing, and the shell calls
 * `exit` (the `SuperAppNavigation` module) when it has nothing to go back
 * to. Without the module, `subscribe` does nothing and the host app keeps
 * its own Back behaviour.
 */
export class NativeBackButton implements BackButton {
  static available(moduleName = 'SuperAppNavigation'): boolean {
    return hasMethods(nativeModule(moduleName), ['exit']);
  }

  private readonly moduleName: string;
  private readonly eventName: string;

  constructor(options: NativeBackButtonOptions = {}) {
    this.moduleName = options.moduleName ?? 'SuperAppNavigation';
    this.eventName = options.eventName ?? 'superapp:back';
  }

  subscribe(listener: () => void): () => void {
    const emitter = globalEvents();
    if (!emitter || !NativeBackButton.available(this.moduleName)) {
      return () => {};
    }
    const handle = () => listener();
    emitter.addListener(this.eventName, handle);
    // Only now does the host app send Back here. If the shell never gets this
    // far (it failed to load), Back keeps closing the app as usual.
    const module = nativeModule(this.moduleName);
    module?.setBackHandled?.(true);
    return () => {
      emitter.removeListener(this.eventName, handle);
      module?.setBackHandled?.(false);
    };
  }

  exit(): void {
    nativeModule(this.moduleName)?.exit?.();
  }
}

/**
 * Preloads mini-app bundles through the host app's `SuperAppBundles` module,
 * which fetches and keeps them like bundles that were opened, digest checks
 * included. Without the module (Lynx Explorer) it does nothing: mini-apps
 * then work offline only once opened.
 */
export class NativeBundlePreloader implements BundlePreloader {
  static available(moduleName = 'SuperAppBundles'): boolean {
    return hasMethods(nativeModule(moduleName), ['preload']);
  }

  private readonly moduleName: string;

  constructor(options: { moduleName?: string } = {}) {
    this.moduleName = options.moduleName ?? 'SuperAppBundles';
  }

  preload(url: string): void {
    const module = nativeModule(this.moduleName);
    if (!module || typeof module.preload !== 'function') {
      return;
    }
    const result = module.preload(url);
    if (typeof result === 'string' && result.length > 0) {
      throw new Error(`The host app would not preload ${url}: ${result}`);
    }
  }
}

export interface NativeCipherOptions {
  /**
   * Names the key in the host app. The host app creates it on first use and
   * reuses it after. Defaults to `superapp-database`.
   */
  keyAlias?: string;
  /** Defaults to `SuperAppCrypto`. */
  moduleName?: string;
}

/**
 * Encrypts with a key that stays in the host app, such as an AES key in the
 * Android Keystore (the `SuperAppCrypto` module). JavaScript only ever sees
 * the encrypted bytes and the plain ones, never the key.
 *
 * Without the module every call fails: a shell that asks for encryption
 * never quietly stores plain data instead.
 */
export class NativeCipher implements DataCipher {
  static available(moduleName = 'SuperAppCrypto'): boolean {
    return hasMethods(nativeModule(moduleName), ['encrypt', 'decrypt']);
  }

  private readonly keyAlias: string;
  private readonly moduleName: string;

  constructor(options: NativeCipherOptions = {}) {
    this.keyAlias = options.keyAlias ?? 'superapp-database';
    this.moduleName = options.moduleName ?? 'SuperAppCrypto';
  }

  encrypt(plain: Uint8Array): Uint8Array {
    return base64ToBytes(this.call('encrypt', bytesToBase64(plain)));
  }

  decrypt(sealed: Uint8Array): Uint8Array {
    return base64ToBytes(this.call('decrypt', bytesToBase64(sealed)));
  }

  private call(method: 'encrypt' | 'decrypt', input: string): string {
    const module = nativeModule(this.moduleName);
    const run = module?.[method];
    if (typeof run !== 'function') {
      throw new Error(
        `The host app has no ${this.moduleName} module, so data cannot be ${method}ed.`,
      );
    }
    const result = run(this.keyAlias, input) as
      | { value?: unknown; error?: unknown }
      | null
      | undefined;
    if (result && typeof result.error === 'string') {
      throw new Error(`Could not ${method}: ${result.error}`);
    }
    if (typeof result?.value !== 'string') {
      throw new Error(`Could not ${method}: the host app gave no result.`);
    }
    return result.value;
  }
}
