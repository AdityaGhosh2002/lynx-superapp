/** Told when a listener throws. Receives what failed, never the payload. */
export type ListenerErrorReporter = (error: unknown, where: string) => void;

const consoleReporter: ListenerErrorReporter = (error, where) => {
  console.error(`[superapp] a listener for ${where} threw:`, error);
};

/**
 * Listeners grouped by key. The bookkeeping shared by `EventBus`,
 * `StateStore` and `SqlDatabase`.
 *
 * Semantics, for every user of this class:
 * - Listeners run in the order they were added.
 * - A listener that throws is reported and skipped; the others still run,
 *   and the caller that published never sees the error.
 * - Listeners added or removed while a notification runs take effect from
 *   the next notification: each one works on a copy taken when it starts.
 */
export class Listeners<L extends (...args: never[]) => unknown> {
  private readonly byKey = new Map<string, Set<L>>();
  private readonly report: ListenerErrorReporter;

  constructor(report: ListenerErrorReporter = consoleReporter) {
    this.report = report;
  }

  /** Adds a listener and returns a function that removes it. */
  add(key: string, listener: L): () => void {
    const set = this.byKey.get(key) ?? new Set<L>();
    this.byKey.set(key, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.byKey.get(key) === set) {
        this.byKey.delete(key);
      }
    };
  }

  /** A copy, so a listener may unsubscribe while the caller iterates. */
  of(key: string): L[] {
    return [...(this.byKey.get(key) ?? [])];
  }

  /** Calls every listener for `key` with `args`, isolating each one's failures. */
  notify(key: string, where: string, ...args: Parameters<L>): void {
    for (const listener of this.of(key)) {
      try {
        listener(...args);
      } catch (error) {
        try {
          this.report(error, where);
        } catch {
          // A broken reporter must not break notification either.
        }
      }
    }
  }
}
