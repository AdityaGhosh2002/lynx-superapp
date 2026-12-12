/**
 * Adapters for native modules a host app can provide. The framework does not
 * require them: without them the shell keeps everything in memory and only
 * notices it is offline when the registry cannot be reached.
 *
 * The contract a host app implements (see the README, "Working offline"):
 *
 *   module SuperAppStorage   getItem(key): string | null
 *                            setItem(key, value): void
 *                            removeItem(key): void
 *   module SuperAppNetwork   isOnline(): boolean
 *   global event superapp:network   payload { online: boolean }
 *
 * Native modules exist only on the background thread, where mini-app code
 * runs. Both adapters therefore look for their module on first use, not when
 * they are created, so they can be created while the shell renders.
 */
import type { NetworkStatus, StorageAdapter } from './core/services.js';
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
    const value = target.native.getItem!(key);
    return typeof value === 'string' ? value : null;
  }

  set(key: string, value: string): Promise<void> | void {
    const target = this.resolve();
    if ('adapter' in target) {
      return target.adapter.set(key, value);
    }
    target.native.setItem!(key, value);
  }

  remove(key: string): Promise<void> | void {
    const target = this.resolve();
    if ('adapter' in target) {
      return target.adapter.remove(key);
    }
    target.native.removeItem!(key);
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
    const emitter = lynxGlobal<LynxGlobal>('lynx')?.getJSModule?.(
      'GlobalEventEmitter',
    );
    if (!emitter || !NativeNetworkStatus.available(this.moduleName)) {
      return () => {};
    }
    // Each subscriber compares with what it last heard, so none misses a change.
    let last = this.online();
    const handle = (...args: unknown[]) => {
      // Lynx passes the event's parameters either spread or as one array.
      const payload = (Array.isArray(args[0]) ? args[0][0] : args[0]) as
        | { online?: unknown }
        | undefined;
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
