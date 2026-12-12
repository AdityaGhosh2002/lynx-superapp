import type {
  CatalogEntry,
  HostApi,
  HostCatalog,
  HostEvents,
  HostSql,
  HostState,
  HostStorage,
  HostUser,
  MiniAppManifest,
  Permission,
} from '../../index.js';
import type { HostServices } from './services.js';
import { NamespacedStorage } from './storage.js';

/** A frozen copy of a manifest without its URL, nested arrays and objects included. */
function catalogEntry(app: MiniAppManifest): CatalogEntry {
  const entry: CatalogEntry = {
    id: app.id,
    name: app.name,
    description: app.description,
    version: app.version,
    color: app.color,
    modes: Object.freeze([...app.modes]) as CatalogEntry['modes'],
    permissions: Object.freeze([...app.permissions]) as CatalogEntry['permissions'],
  };
  if (app.tags) {
    entry.tags = Object.freeze([...app.tags]) as string[];
  }
  if (app.meta) {
    entry.meta = Object.freeze({ ...app.meta });
  }
  return Object.freeze(entry);
}

/**
 * Facade: one object in front of the shell's services, on behalf of one
 * caller. It allows everything; restrictions are added by decorators.
 */
export class BaseHost implements HostApi {
  readonly events: HostEvents;
  readonly state: HostState;
  readonly storage: HostStorage;
  readonly catalog: HostCatalog;
  readonly sql: HostSql;
  private readonly callerId: string;
  private readonly services: HostServices;

  constructor(callerId: string, services: HostServices) {
    this.callerId = callerId;
    this.services = services;
    this.events = {
      emit: (topic, payload) =>
        services.events.publish(topic, payload, callerId),
      on: (topic, handler) => services.events.subscribe(topic, handler),
    };
    this.state = services.state;
    this.sql = services.sql;
    this.storage = new NamespacedStorage(services.storage, callerId);
    this.catalog = {
      // Bundle URLs stay with the shell: mini-apps get to know each other, not load each other.
      // Fresh frozen copies: nothing a mini-app does to them reaches a manifest.
      list: () => services.catalog.list().map(catalogEntry),
    };
  }

  open(id: string, params?: Record<string, string>): void {
    this.services.navigation.open(id, params);
  }

  back(): void {
    this.services.navigation.back();
  }

  can(_permission: Permission): boolean {
    return true;
  }

  user(): HostUser | null {
    return this.services.identity.current();
  }

  toast(message: string): void {
    this.services.notifier.notify(message, this.callerId);
  }
}
