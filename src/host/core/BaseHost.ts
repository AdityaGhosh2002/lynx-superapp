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
import type { HostServices } from './services.js';
import { NamespacedStorage } from './storage.js';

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
      list: () => services.catalog.list().map(({ url: _url, ...entry }) => entry),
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
