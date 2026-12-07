import type {
  HostApi,
  HostCatalog,
  HostEvents,
  HostSql,
  HostState,
  HostStorage,
  HostUser,
  Permission,
} from '../../index.js';
import type { Caller } from '../core/services.js';
import { HostDecorator } from './HostDecorator.js';

/** Thrown when a mini-app uses a capability it did not declare. */
export class PermissionError extends Error {
  constructor(callerId: string, used: string, permission: Permission) {
    super(
      `Mini-app "${callerId}" used ${used} without the "${permission}" permission. Declare it in the registry.`,
    );
    this.name = 'PermissionError';
  }
}

/**
 * Decorator: refuses every capability the caller was not granted.
 * Navigation passes through, because it needs no permission.
 */
export class PermissionGuard extends HostDecorator {
  private readonly callerId: string;
  private readonly granted: ReadonlySet<Permission>;
  private readonly guardedEvents: HostEvents;
  private readonly guardedState: HostState;
  private readonly guardedStorage: HostStorage;
  private readonly guardedCatalog: HostCatalog;
  private readonly guardedSql: HostSql;

  constructor(inner: HostApi, caller: Caller) {
    super(inner);
    this.callerId = caller.id;
    this.granted = new Set(caller.permissions);

    const { events, state, storage, catalog, sql } = inner;
    this.guardedCatalog = {
      list: () => {
        this.need('catalog', 'host.catalog.list');
        return catalog.list();
      },
    };
    this.guardedEvents = {
      emit: (topic, payload) => {
        this.need('events', 'host.events.emit');
        events.emit(topic, payload);
      },
      on: (topic, handler) => {
        this.need('events', 'host.events.on');
        return events.on(topic, handler);
      },
    };
    this.guardedState = {
      get: (key) => {
        this.need('state', 'host.state.get');
        return state.get(key);
      },
      set: (key, value) => {
        this.need('state', 'host.state.set');
        state.set(key, value);
      },
      subscribe: (key, listener) => {
        this.need('state', 'host.state.subscribe');
        return state.subscribe(key, listener);
      },
    };
    // Async, so a refusal is a rejected promise like any other storage failure.
    this.guardedStorage = {
      get: async (key) => {
        this.need('storage', 'host.storage.get');
        return storage.get(key);
      },
      set: async (key, value) => {
        this.need('storage', 'host.storage.set');
        await storage.set(key, value);
      },
      remove: async (key) => {
        this.need('storage', 'host.storage.remove');
        await storage.remove(key);
      },
    };
    // Async like storage: a refusal is a rejected promise.
    this.guardedSql = {
      query: async (text, params) => {
        this.need('sql', 'host.sql.query');
        return sql.query(text, params);
      },
      run: async (text, params) => {
        this.need('sql', 'host.sql.run');
        return sql.run(text, params);
      },
      batch: async (statements) => {
        this.need('sql', 'host.sql.batch');
        await sql.batch(statements);
      },
      subscribe: (listener) => {
        this.need('sql', 'host.sql.subscribe');
        return sql.subscribe(listener);
      },
    };
  }

  override can(permission: Permission): boolean {
    return this.granted.has(permission);
  }

  override get events(): HostEvents {
    return this.guardedEvents;
  }

  override get state(): HostState {
    return this.guardedState;
  }

  override get storage(): HostStorage {
    return this.guardedStorage;
  }

  override get catalog(): HostCatalog {
    return this.guardedCatalog;
  }

  override get sql(): HostSql {
    return this.guardedSql;
  }

  override user(): HostUser | null {
    this.need('user', 'host.user');
    return super.user();
  }

  override toast(message: string): void {
    this.need('toast', 'host.toast');
    super.toast(message);
  }

  private need(permission: Permission, used: string): void {
    if (!this.granted.has(permission)) {
      throw new PermissionError(this.callerId, used, permission);
    }
  }
}
