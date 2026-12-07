import type { HostState } from '../../index.js';
import { Listeners } from './Listeners.js';

/** Observer: each key is a subject that notifies its listeners when it changes. */
export class StateStore implements HostState {
  private readonly values = new Map<string, unknown>();
  private readonly listeners = new Listeners<(value: unknown) => void>();

  get(key: string): unknown {
    return this.values.get(key);
  }

  set(key: string, value: unknown): void {
    if (Object.is(this.values.get(key), value)) {
      return;
    }
    this.values.set(key, value);
    for (const listener of this.listeners.of(key)) {
      listener(value);
    }
  }

  subscribe(key: string, listener: (value: unknown) => void): () => void {
    return this.listeners.add(key, listener);
  }
}
