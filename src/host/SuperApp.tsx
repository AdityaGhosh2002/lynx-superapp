import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from '@lynx-js/react';
import type { ReactNode } from 'react';

import type { HostApi, HostUser, MiniAppManifest } from '../index.js';
import { EventBus } from './core/EventBus.js';
import { HostFactory } from './core/HostFactory.js';
import { SqlDatabase } from './core/SqlDatabase.js';
import { StateStore } from './core/StateStore.js';
import type {
  HostDecoratorFactory,
  SqlEngine,
  StorageAdapter,
} from './core/services.js';
import { MemoryStorage } from './core/storage.js';
import { LazyBundleLoader } from './loader/BundleLoader.js';
import type { BundleLoader } from './loader/BundleLoader.js';
import { HttpRegistryClient } from './registry/RegistryClient.js';
import type { RegistryClient } from './registry/RegistryClient.js';

/** Set by `defineShellConfig` at build time. Absent if the shell is built another way. */
declare const __SUPERAPP_REGISTRY_URL__: string | undefined;

/** The route-based mini-app currently on top of the navigation stack. */
export interface ActiveRoute {
  /** Unique per navigation, so opening the same mini-app twice remounts it. */
  key: string;
  id: string;
  params?: Record<string, string>;
  /** Undefined if no mini-app with this id supports `route` mode. */
  app?: MiniAppManifest;
}

/** A message the shell should show, requested through `host.toast`. */
export interface Toast {
  /** Unique per toast. */
  key: number;
  message: string;
  /** Id of the mini-app that asked for it, or `shell`. */
  from: string;
}

export interface SuperApp {
  /** Where the mini-app list was requested from. */
  registryUrl: string;
  status: 'loading' | 'error' | 'ready';
  /** Why the registry could not be loaded, when `status` is `error`. */
  error?: string;
  /** Every mini-app in the registry. Empty until `status` is `ready`. */
  miniapps: MiniAppManifest[];
  /** Mini-apps that can be embedded as widgets. */
  widgets: MiniAppManifest[];
  /** Mini-apps that can be opened as routes. */
  pages: MiniAppManifest[];
  /** Fetch the registry again. */
  reload(): void;
  /** The shell's own, unrestricted host API: navigation, events, state, toasts. */
  host: HostApi;
  /** The host API for one mini-app, limited to its declared permissions. */
  hostFor(app: MiniAppManifest): HostApi;
  /** Turns a mini-app's manifest into a component. Used by `MiniAppView`. */
  loader: BundleLoader;
  /** The shell's loading and error UI for mini-apps. Used by `MiniAppView`. */
  ui: MiniAppUi;
  /** Top of the navigation stack, or null on the shell's own screen. */
  route: ActiveRoute | null;
  /** The toast to show right now, or null. The shell decides how it looks. */
  toast: Toast | null;
  /** The signed-in user passed to the provider. */
  user: HostUser | null;
}

/** How the shell looks while a mini-app loads and when it fails. */
export interface MiniAppUi {
  renderLoading?: (app: MiniAppManifest) => ReactNode;
  /** Call `retry` to load the mini-app again. */
  renderError?: (app: MiniAppManifest, retry: () => void) => ReactNode;
}

const SuperAppContext = createContext<SuperApp | null>(null);

/**
 * Everything below `children` is a dependency the shell may replace. Each has
 * a default, and each is read once, when the shell starts.
 */
export interface SuperAppProviderProps extends MiniAppUi {
  /**
   * Where the mini-app list comes from: a URL returning
   * `{ miniapps: MiniAppManifest[] }`, or any `RegistryClient`.
   * Defaults to the URL `defineShellConfig` injected at build time.
   */
  registry?: string | RegistryClient;
  /** The signed-in user that mini-apps with the `user` permission can read. May change over time. */
  user?: HostUser | null;
  /** Where mini-app storage is kept. Defaults to memory, lost when the shell closes. */
  storage?: StorageAdapter;
  /**
   * What runs the shared SQL database: an engine, or a function that creates
   * one, called the first time anyone uses `host.sql`. Without it, every
   * `host.sql` call fails.
   */
  sql?: SqlEngine | (() => SqlEngine);
  /** How mini-app bundles are loaded. Defaults to Lynx lazy bundles by URL. */
  loader?: BundleLoader;
  /** Extra behaviour wrapped around every host, such as `traceHostCalls`. */
  decorators?: readonly HostDecoratorFactory[];
  /** How long a toast stays up, in milliseconds. Defaults to 2500. */
  toastDuration?: number;
  children?: ReactNode;
}

interface StackEntry {
  key: string;
  id: string;
  params?: Record<string, string>;
}

/** The registry URL `defineShellConfig` injected at build time, if the shell was built with it. */
export function buildRegistryUrl(): string | undefined {
  return typeof __SUPERAPP_REGISTRY_URL__ === 'string'
    ? __SUPERAPP_REGISTRY_URL__
    : undefined;
}

function resolveRegistry(registry: string | RegistryClient | undefined) {
  if (registry && typeof registry !== 'string') {
    return registry;
  }
  const url = registry ?? buildRegistryUrl();
  if (!url) {
    throw new Error(
      'SuperAppProvider needs a registry: pass the prop or build the shell with defineShellConfig.',
    );
  }
  return new HttpRegistryClient(url);
}

let navigationCount = 0;
let toastCount = 0;

/** Loads the registry, owns the navigation stack and provides the host services. */
export function SuperAppProvider({
  registry,
  user = null,
  storage,
  sql,
  loader,
  decorators,
  toastDuration = 2500,
  renderLoading,
  renderError,
  children,
}: SuperAppProviderProps) {
  const [list, setList] = useState<{
    status: SuperApp['status'];
    error?: string;
    miniapps: MiniAppManifest[];
  }>({ status: 'loading', miniapps: [] });
  const [stack, setStack] = useState<StackEntry[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);

  // Refs let the long-lived services below see the latest props.
  const userRef = useRef(user);
  userRef.current = user;
  const toastDurationRef = useRef(toastDuration);
  toastDurationRef.current = toastDuration;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const miniappsRef = useRef(list.miniapps);
  miniappsRef.current = list.miniapps;

  // Composition root: the one place that picks concrete implementations.
  const { registryClient, bundleLoader, hosts } = useMemo(
    () => ({
      registryClient: resolveRegistry(registry),
      bundleLoader: loader ?? new LazyBundleLoader(),
      hosts: new HostFactory(
        {
          navigation: {
            open: (id, params) =>
              setStack((entries) => [
                ...entries,
                { key: `${id}:${++navigationCount}`, id, params },
              ]),
            back: () => setStack((entries) => entries.slice(0, -1)),
          },
          events: new EventBus(),
          state: new StateStore(),
          storage: storage ?? new MemoryStorage(),
          identity: { current: () => userRef.current },
          catalog: { list: () => miniappsRef.current },
          sql: new SqlDatabase(sql),
          notifier: {
            notify: (message, from) => {
              if (toastTimer.current) {
                clearTimeout(toastTimer.current);
              }
              setToast({ key: ++toastCount, message, from });
              toastTimer.current = setTimeout(
                () => setToast(null),
                toastDurationRef.current,
              );
            },
          },
        },
        decorators,
      ),
    }),
    [],
  );

  useEffect(
    () => () => {
      if (toastTimer.current) {
        clearTimeout(toastTimer.current);
      }
    },
    [],
  );

  const reload = useCallback(() => {
    setList({ status: 'loading', miniapps: [] });
    registryClient
      .load()
      .then((miniapps) => setList({ status: 'ready', miniapps }))
      .catch((error: unknown) =>
        setList({
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
          miniapps: [],
        }),
      );
  }, [registryClient]);

  useEffect(reload, [reload]);

  const value = useMemo<SuperApp>(() => {
    const { miniapps } = list;
    const pages = miniapps.filter((app) => app.modes.includes('route'));
    const top = stack[stack.length - 1];
    return {
      registryUrl: registryClient.source,
      status: list.status,
      error: list.error,
      miniapps,
      widgets: miniapps.filter((app) => app.modes.includes('embedded')),
      pages,
      reload,
      host: hosts.shell,
      hostFor: (app) => hosts.hostFor(app),
      loader: bundleLoader,
      ui: { renderLoading, renderError },
      route: top
        ? { ...top, app: pages.find((app) => app.id === top.id) }
        : null,
      toast,
      user,
    };
  }, [
    registryClient,
    bundleLoader,
    hosts,
    list,
    stack,
    reload,
    toast,
    user,
    renderLoading,
    renderError,
  ]);

  return (
    <SuperAppContext.Provider value={value}>{children}</SuperAppContext.Provider>
  );
}

/** The registry state, navigation and host services of the surrounding `SuperAppProvider`. */
export function useSuperApp(): SuperApp {
  const superApp = useContext(SuperAppContext);
  if (!superApp) {
    throw new Error('useSuperApp must be used inside <SuperAppProvider>.');
  }
  return superApp;
}
