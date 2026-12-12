import type {
  HostApi,
  HostCatalog,
  HostEvents,
  HostSql,
  HostState,
  HostStorage,
  MiniAppManifest,
  Permission,
} from '../../index.js';
import { PermissionGuard } from '../decorators/PermissionGuard.js';
import { BaseHost } from './BaseHost.js';
import type {
  Caller,
  HostDecoratorFactory,
  HostServices,
} from './services.js';

const ALL_PERMISSIONS: readonly Permission[] = [
  'events',
  'state',
  'storage',
  'user',
  'toast',
  'catalog',
  'embed',
  'sql',
];

/**
 * Turns a host built from classes into a plain object of bound functions, so
 * `const { open } = host` and `bindtap={host.back}` keep working.
 */
function seal(host: HostApi): HostApi {
  const { events, state, storage, catalog, sql } = host;
  const sealedCatalog: HostCatalog = {
    list: () => catalog.list(),
  };
  const sealedEvents: HostEvents = {
    emit: (topic, payload) => events.emit(topic, payload),
    on: (topic, handler) => events.on(topic, handler),
  };
  const sealedState: HostState = {
    get: (key) => state.get(key),
    set: (key, value) => state.set(key, value),
    subscribe: (key, listener) => state.subscribe(key, listener),
  };
  const sealedStorage: HostStorage = {
    get: (key) => storage.get(key),
    set: (key, value) => storage.set(key, value),
    remove: (key) => storage.remove(key),
  };
  const sealedSql: HostSql = {
    query: (text, params) => sql.query(text, params),
    run: (text, params) => sql.run(text, params),
    batch: (statements) => sql.batch(statements),
    subscribe: (listener) => sql.subscribe(listener),
  };
  const sealed: HostApi = {
    open: (id, params) => host.open(id, params),
    back: () => host.back(),
    can: (permission) => host.can(permission),
    events: Object.freeze(sealedEvents),
    state: Object.freeze(sealedState),
    storage: Object.freeze(sealedStorage),
    catalog: Object.freeze(sealedCatalog),
    sql: Object.freeze(sealedSql),
    user: () => host.user(),
    toast: (message) => host.toast(message),
  };
  return Object.freeze(sealed);
}

/**
 * Factory: assembles the host for each caller as a stack of decorators.
 *
 *   BaseHost -> PermissionGuard (mini-apps only) -> the shell's decorators
 *
 * The shell's decorators sit outermost, so they see every call, and the guard
 * stays beneath them, so they cannot weaken it.
 */
export class HostFactory {
  /** The unrestricted host for the shell itself. Its events are published as `shell`. */
  readonly shell: HostApi;
  private readonly services: HostServices;
  private readonly decorators: readonly HostDecoratorFactory[];
  private readonly hosts = new Map<string, HostApi>();

  constructor(
    services: HostServices,
    decorators: readonly HostDecoratorFactory[] = [],
  ) {
    this.services = services;
    this.decorators = decorators;
    this.shell = this.build(
      Object.freeze({ id: 'shell', permissions: ALL_PERMISSIONS }),
      false,
    );
  }

  /** The host for one mini-app, limited to the permissions in its manifest. */
  hostFor(app: Pick<MiniAppManifest, 'id' | 'permissions'>): HostApi {
    // A copy, frozen: the host must not change if the array it came from does.
    const permissions = Object.freeze([...(app.permissions ?? [])].sort());
    const key = JSON.stringify([app.id, permissions]);
    let host = this.hosts.get(key);
    if (!host) {
      host = this.build(Object.freeze({ id: app.id, permissions }), true);
      this.hosts.set(key, host);
    }
    return host;
  }

  private build(caller: Caller, guarded: boolean): HostApi {
    let host: HostApi = new BaseHost(caller.id, this.services);
    if (guarded) {
      host = new PermissionGuard(host, caller);
    }
    for (const decorate of this.decorators) {
      host = decorate(host, caller);
    }
    return seal(host);
  }
}
