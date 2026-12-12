import type { HostState } from '../../index.js';
import { Listeners } from './Listeners.js';
import type { ListenerErrorReporter } from './Listeners.js';

/**
 * Observer: each key is a subject that notifies its listeners when it changes.
 * A listener that throws is reported with its key and does not stop the
 * others. A listener may set the same key again: that starts a new
 * notification with the new value, after which the rest of the first one
 * still runs with the value it started with. `get` always returns the latest.
 */
export class StateStore implements HostState {
  private readonly values = new Map<string, unknown>();
  private readonly listeners: Listeners<(value: unknown) => void>;

  constructor(report?: ListenerErrorReporter) {
    this.listeners = new Listeners<(value: unknown) => void>(report);
  }

  get(key: string): unknown {
    return this.values.get(key);
  }

  set(key: string, value: unknown): void {
    if (Object.is(this.values.get(key), value)) {
      return;
    }
    this.values.set(key, value);
    this.listeners.notify(key, `state "${key}"`, value);
  }

  subscribe(key: string, listener: (value: unknown) => void): () => void {
    return this.listeners.add(key, listener);
  }
}
