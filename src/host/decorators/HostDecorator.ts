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

/**
 * Decorator base: a host that wraps another host and passes every call
 * through unchanged. Subclasses override only the members they change, and
 * remain usable anywhere a `HostApi` is expected.
 */
export abstract class HostDecorator implements HostApi {
  protected readonly inner: HostApi;

  constructor(inner: HostApi) {
    this.inner = inner;
  }

  open(id: string, params?: Record<string, string>): void {
    this.inner.open(id, params);
  }

  back(): void {
    this.inner.back();
  }

  can(permission: Permission): boolean {
    return this.inner.can(permission);
  }

  get events(): HostEvents {
    return this.inner.events;
  }

  get state(): HostState {
    return this.inner.state;
  }

  get storage(): HostStorage {
    return this.inner.storage;
  }

  get catalog(): HostCatalog {
    return this.inner.catalog;
  }

  get sql(): HostSql {
    return this.inner.sql;
  }

  user(): HostUser | null {
    return this.inner.user();
  }

  toast(message: string): void {
    this.inner.toast(message);
  }
}
