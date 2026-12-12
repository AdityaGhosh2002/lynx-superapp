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
 *
 * - If connecting fails part way (a missing permission, a throwing
 *   selector), whatever was already connected is disconnected again before
 *   the error is thrown.
 * - Publishing does not re-enter itself: a `consume` handler that changes
 *   the store while a publish is running does not start another publish
 *   inside it; the store's latest state is published once that one ends.
 *   So a selector returning a fresh object each time cannot loop.
 */
export function bridgeStore<S>(
  host: Pick<HostApi, 'state' | 'events'>,
  store: StoreLike<S>,
  options: StoreBridgeOptions<S>,
): () => void {
  const disconnectors: Array<() => void> = [];
  const disconnect = () => {
    for (const off of disconnectors.splice(0).reverse()) {
      try {
        off();
      } catch {
        // Keep disconnecting the rest.
      }
    }
  };

  try {
    const publish = Object.entries(options.publish ?? {});
    if (publish.length > 0) {
      let publishing = false;
      let pending = false;
      const push = () => {
        if (publishing) {
          pending = true;
          return;
        }
        publishing = true;
        try {
          // At most a few follow-up rounds: changes made while publishing are
          // published once more, but a store that changes on every publish
          // cannot keep this going for ever.
          let rounds = 0;
          do {
            pending = false;
            const state = store.getState();
            for (const [key, select] of publish) {
              host.state.set(key, select(state));
            }
          } while (pending && ++rounds < 3);
        } finally {
          publishing = false;
          pending = false;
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
  } catch (error) {
    disconnect();
    throw error;
  }

  return disconnect;
}
