/** Listeners grouped by key. The bookkeeping shared by `EventBus` and `StateStore`. */
export class Listeners<L> {
  private readonly byKey = new Map<string, Set<L>>();

  /** Adds a listener and returns a function that removes it. */
  add(key: string, listener: L): () => void {
    const set = this.byKey.get(key) ?? new Set<L>();
    this.byKey.set(key, set);
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** A copy, so a listener may unsubscribe while the caller iterates. */
  of(key: string): L[] {
    return [...(this.byKey.get(key) ?? [])];
  }
}
