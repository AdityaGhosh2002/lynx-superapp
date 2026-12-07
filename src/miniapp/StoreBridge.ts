import type { HostApi } from '../index.js';

/**
 * The two methods the bridge needs from a store. Redux and Zustand stores
 * already have this shape; for any other library, wrap it in an object with
 * these two methods.
 */
export interface StoreLike<S> {
  getState(): S;
  /** Calls `listener` after every change. Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

export interface StoreBridgeOptions<S> {
  /**
   * Store to shared state. Each entry maps a shared-state key to a selector;
   * the selected value is written to that key now and after every store change.
   * Needs the `state` permission.
   */
  publish?: Record<string, (state: S) => unknown>;
  /**
   * Shared state to store. Each entry is called with a key's current value
   * (if it has one) and again whenever anyone changes it.
   * Needs the `state` permission.
   */
  consume?: Record<string, (value: unknown) => void>;
  /**
   * Events to store. Each entry is called when that topic is published.
   * Needs the `events` permission.
   */
  on?: Record<string, (payload: unknown, from: string) => void>;
}

/**
 * Connects a mini-app's own store to the shell, whatever library it is built
 * with. The mini-app keeps its store private and chooses what crosses the
 * bridge. Returns a function that disconnects it.
 */
export function bridgeStore<S>(
  host: Pick<HostApi, 'state' | 'events'>,
  store: StoreLike<S>,
  options: StoreBridgeOptions<S>,
): () => void {
  const disconnectors: Array<() => void> = [];

  const publish = Object.entries(options.publish ?? {});
  if (publish.length > 0) {
    // host.state.set ignores unchanged values, so this cannot loop with `consume`.
    const push = () => {
      const state = store.getState();
      for (const [key, select] of publish) {
        host.state.set(key, select(state));
      }
    };
    push();
    disconnectors.push(store.subscribe(push));
  }

  for (const [key, apply] of Object.entries(options.consume ?? {})) {
    const current = host.state.get(key);
    if (current !== undefined) {
      apply(current);
    }
    disconnectors.push(host.state.subscribe(key, apply));
  }

  for (const [topic, handler] of Object.entries(options.on ?? {})) {
    disconnectors.push(host.events.on(topic, handler));
  }

  return () => {
    for (const disconnect of disconnectors) {
      disconnect();
    }
  };
}
