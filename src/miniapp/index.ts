/**
 * Hooks for mini-apps (and shells) built on the `host` object.
 * This small module is bundled into each mini-app that imports it.
 */
import { useCallback, useEffect, useRef, useState } from '@lynx-js/react';

import type { HostApi, SqlRow, SqlValue } from '../index.js';

export { bridgeStore } from './StoreBridge.js';
export type { StoreBridgeOptions, StoreLike } from './StoreBridge.js';

/**
 * Reads and writes one key of the state shared by the shell and all mini-apps.
 * Re-renders when anyone changes it. Needs the `state` permission.
 */
export function useSharedState<T>(
  host: Pick<HostApi, 'state'>,
  key: string,
): [T | undefined, (value: T) => void] {
  const [value, setValue] = useState(() => host.state.get(key) as T | undefined);

  useEffect(() => {
    // Catch a change made between the first render and this subscription.
    setValue(host.state.get(key) as T | undefined);
    return host.state.subscribe(key, (next) => setValue(next as T | undefined));
  }, [host, key]);

  const set = useCallback(
    (next: T) => host.state.set(key, next),
    [host, key],
  );
  return [value, set];
}

/**
 * Subscribes to an event bus topic for as long as the component is mounted.
 * Needs the `events` permission.
 */
export function useHostEvent(
  host: Pick<HostApi, 'events'>,
  topic: string,
  handler: (payload: unknown, from: string) => void,
): void {
  // Keep the latest handler without resubscribing on every render.
  const latest = useRef(handler);
  latest.current = handler;

  useEffect(
    () => host.events.on(topic, (payload, from) => latest.current(payload, from)),
    [host, topic],
  );
}

export interface SqlQueryState<Row> {
  /** The latest result. Empty until the first one arrives. */
  rows: Row[];
  /** True until the first result or error. */
  loading: boolean;
  /** Why the latest attempt failed, or null. */
  error: string | null;
}

/**
 * Runs a query on the shared database and keeps its result up to date: it
 * runs again whenever anyone writes to the database, and when `sql` or
 * `params` change. Needs the `sql` permission.
 */
export function useSqlQuery<Row = SqlRow>(
  host: Pick<HostApi, 'sql'>,
  sql: string,
  params: readonly SqlValue[] = [],
): SqlQueryState<Row> {
  const [state, setState] = useState<SqlQueryState<Row>>({
    rows: [],
    loading: true,
    error: null,
  });
  // Callers pass a new array on every render; compare by content. The key
  // keeps each value's type and exact text, so NaN, Infinity and -0 are not
  // turned into null the way a JSON round trip would.
  const paramsKey = params
    .map((value) =>
      typeof value === 'number' && Object.is(value, -0)
        ? 'number:-0'
        : `${typeof value}:${String(value)}`,
    )
    .join('\u0000');
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    let current = true;
    let latest = 0;
    const load = () => {
      const request = ++latest;
      host.sql.query<Row>(sql, paramsRef.current).then(
        (rows) => {
          // A slower, older query must not replace a newer result.
          if (current && request === latest) {
            setState({ rows, loading: false, error: null });
          }
        },
        (error: unknown) => {
          if (current && request === latest) {
            setState((previous) => ({
              rows: previous.rows,
              loading: false,
              error: error instanceof Error ? error.message : String(error),
            }));
          }
        },
      );
    };

    load();
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = host.sql.subscribe(load);
    } catch {
      // No permission: the query above has already reported it.
    }
    return () => {
      current = false;
      unsubscribe?.();
    };
  }, [host, sql, paramsKey]);

  return state;
}

/** Whether `error` was thrown because the mini-app lacks a permission. */
export function isPermissionError(error: unknown): error is Error {
  return error instanceof Error && error.name === 'PermissionError';
}
