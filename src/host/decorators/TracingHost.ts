import type {
  HostApi,
  HostCatalog,
  HostEvents,
  HostSql,
  HostState,
  HostStorage,
  HostUser,
} from '../../index.js';
import type { HostDecoratorFactory } from '../core/services.js';
import { HostDecorator } from './HostDecorator.js';

/** One call a mini-app (or the shell) made on its host. */
export interface HostCall {
  /** The mini-app's id, or `shell`. */
  caller: string;
  /** For example `open` or `events.emit`. */
  method: string;
  args: readonly unknown[];
  /** True if the call was refused because the caller lacks a permission. */
  denied: boolean;
  /** How long the call took, in milliseconds. For async calls, until they settled. */
  duration: number;
}

export type HostTracer = (call: HostCall) => void;

/**
 * Decorator: reports every call to a tracer once it has finished, including
 * calls the permission guard refused.
 */
export class TracingHost extends HostDecorator {
  private readonly callerId: string;
  private readonly tracer: HostTracer;
  private readonly tracedEvents: HostEvents;
  private readonly tracedState: HostState;
  private readonly tracedStorage: HostStorage;
  private readonly tracedCatalog: HostCatalog;
  private readonly tracedSql: HostSql;

  constructor(inner: HostApi, callerId: string, tracer: HostTracer) {
    super(inner);
    this.callerId = callerId;
    this.tracer = tracer;

    const { events, state, storage, catalog, sql } = inner;
    this.tracedEvents = {
      emit: (topic, payload) =>
        this.traced('events.emit', [topic, payload], () =>
          events.emit(topic, payload),
        ),
      on: (topic, handler) =>
        this.traced('events.on', [topic], () => events.on(topic, handler)),
    };
    this.tracedState = {
      get: (key) => this.traced('state.get', [key], () => state.get(key)),
      set: (key, value) =>
        this.traced('state.set', [key, value], () => state.set(key, value)),
      subscribe: (key, listener) =>
        this.traced('state.subscribe', [key], () =>
          state.subscribe(key, listener),
        ),
    };
    this.tracedStorage = {
      get: (key) => this.traced('storage.get', [key], () => storage.get(key)),
      set: (key, value) =>
        this.traced('storage.set', [key, value], () => storage.set(key, value)),
      remove: (key) =>
        this.traced('storage.remove', [key], () => storage.remove(key)),
    };
    this.tracedCatalog = {
      list: () => this.traced('catalog.list', [], () => catalog.list()),
    };
    this.tracedSql = {
      query: (text, params) =>
        this.traced('sql.query', [text, params], () => sql.query(text, params)),
      run: (text, params) =>
        this.traced('sql.run', [text, params], () => sql.run(text, params)),
      batch: (statements) =>
        this.traced('sql.batch', [statements], () => sql.batch(statements)),
      subscribe: (listener) =>
        this.traced('sql.subscribe', [], () => sql.subscribe(listener)),
    };
  }

  override open(id: string, params?: Record<string, string>): void {
    this.traced('open', [id, params], () => super.open(id, params));
  }

  override back(): void {
    this.traced('back', [], () => super.back());
  }

  override get events(): HostEvents {
    return this.tracedEvents;
  }

  override get state(): HostState {
    return this.tracedState;
  }

  override get storage(): HostStorage {
    return this.tracedStorage;
  }

  override get catalog(): HostCatalog {
    return this.tracedCatalog;
  }

  override get sql(): HostSql {
    return this.tracedSql;
  }

  override user(): HostUser | null {
    return this.traced('user', [], () => super.user());
  }

  override toast(message: string): void {
    this.traced('toast', [message], () => super.toast(message));
  }

  /** Runs a call and reports how it ended. Async calls are reported when they settle. */
  private traced<T>(
    method: string,
    args: readonly unknown[],
    run: () => T,
  ): T {
    const started = Date.now();
    let result: T;
    try {
      result = run();
    } catch (error) {
      this.report(method, args, started, error);
      throw error;
    }
    if (result instanceof Promise) {
      result.then(
        () => this.report(method, args, started),
        (error: unknown) => this.report(method, args, started, error),
      );
    } else {
      this.report(method, args, started);
    }
    return result;
  }

  private report(
    method: string,
    args: readonly unknown[],
    started: number,
    error?: unknown,
  ): void {
    this.tracer({
      caller: this.callerId,
      method,
      args,
      denied: error instanceof Error && error.name === 'PermissionError',
      duration: Date.now() - started,
    });
  }
}

/** Adds call tracing to every host. Pass the result to `SuperAppProvider`'s `decorators`. */
export function traceHostCalls(tracer: HostTracer): HostDecoratorFactory {
  return (inner, caller) => new TracingHost(inner, caller.id, tracer);
}
