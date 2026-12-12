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
import { Preloading } from './core/Preloading.js';
import type { PreloadChoice } from './core/Preloading.js';
import { RegistrySync } from './core/RegistrySync.js';
import type { RegistryState } from './core/RegistrySync.js';
import { SqlDatabase } from './core/SqlDatabase.js';
import { StateStore } from './core/StateStore.js';
import type {
  BackButton,
  BundlePreloader,
  HostDecoratorFactory,
  NetworkStatus,
  SqlEngine,
  StorageAdapter,
} from './core/services.js';
import { MemoryStorage } from './core/storage.js';
import { LazyBundleLoader } from './loader/BundleLoader.js';
import type { BundleLoader } from './loader/BundleLoader.js';
import { HttpRegistryClient } from './registry/RegistryClient.js';
import type { RegistryClient } from './registry/RegistryClient.js';
import type {
  BundleUrlPolicy,
  RegistryErrorCode,
} from './registry/validate.js';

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
  /**
   * Why the registry could not be loaded, when `status` is `error`. Raw
   * text for logs: it may name internal hosts, so show users a message
   * chosen from `errorCode` instead.
   */
  error?: string;
  /** The kind of the last registry failure, while offline or in error. */
  errorCode?: RegistryErrorCode;
  /** Every mini-app in the registry. Empty until `status` is `ready`. */
  miniapps: MiniAppManifest[];
  /** Mini-apps that can be embedded as widgets. */
  widgets: MiniAppManifest[];
  /** Mini-apps that can be opened as routes. */
  pages: MiniAppManifest[];
  /** Fetch the registry again. */
  reload(): void;
  /**
   * False while the device has no connection or the registry cannot be
   * reached. The shell keeps running on the saved list and cached bundles,
   * and tries again until it is back.
   */
  online: boolean;
  /** Where the current list came from: `network`, or `cache` (a saved copy). */
  registryFrom?: 'network' | 'cache';
  /** When the current list was fetched, in milliseconds since 1970. */
  registryFetchedAt?: number;
  /** Goes up by one each time the shell comes back online. */
  generation: number;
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
  /**
   * The device's connection, such as `NativeNetworkStatus`. Optional: without
   * it the shell only learns it is offline when the registry cannot be reached.
   */
  network?: NetworkStatus;
  /** How long to wait before the first registry retry while offline, in milliseconds. Defaults to 15000. */
  retryInterval?: number;
  /** Later retries back off up to this, in milliseconds. Defaults to 120000. */
  maxRetryInterval?: number;
  /**
   * Where mini-app bundles may come from. Every registry list is checked
   * against it, and a list that breaks it is refused whole. Release shells
   * should require HTTPS and name their origins.
   */
  policy?: BundleUrlPolicy;
  /**
   * The platform's Back button, such as `NativeBackButton`. With it, Back
   * closes the top mini-app page first and closes the app only when the
   * shell is on its own screen.
   */
  backButton?: BackButton;
  /**
   * Fetches bundles ahead of time, such as `NativeBundlePreloader`. With it,
   * the mini-apps chosen by `preload` are fetched as soon as a list arrives
   * from the registry (on the first launch after install, the first list),
   * so they work offline before they are ever opened.
   */
  preloader?: BundlePreloader;
  /**
   * Which mini-apps the `preloader` fetches: those whose registry entry sets
   * `preload: true` (the default), all (`true`), none (`false`), or a function.
   */
  preload?: PreloadChoice;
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

function resolveRegistry(
  registry: string | RegistryClient | undefined,
  policy: BundleUrlPolicy | undefined,
) {
  if (registry && typeof registry !== 'string') {
    return registry;
  }
  const url = registry ?? buildRegistryUrl();
  if (!url) {
    throw new Error(
      'SuperAppProvider needs a registry: pass the prop or build the shell with defineShellConfig.',
    );
  }
  return new HttpRegistryClient(url, { policy });
}

let navigationCount = 0;
let toastCount = 0;

/** Loads the registry, owns the navigation stack and provides the host services. */
export function SuperAppProvider({
  registry,
  user = null,
  storage,
  sql,
  network,
  retryInterval = 15000,
  maxRetryInterval = 120000,
  policy,
  backButton,
  preloader,
  preload,
  loader,
  decorators,
  toastDuration = 2500,
  renderLoading,
  renderError,
  children,
}: SuperAppProviderProps) {
  const [stack, setStack] = useState<StackEntry[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);

  // Refs let the long-lived services below see the latest props.
  const userRef = useRef(user);
  userRef.current = user;
  const toastDurationRef = useRef(toastDuration);
  toastDurationRef.current = toastDuration;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const miniappsRef = useRef<MiniAppManifest[]>([]);

  // Composition root: the one place that picks concrete implementations.
  const { registryClient, registrySync, bundleLoader, hosts } = useMemo(
    () => {
      const registryClient = resolveRegistry(registry, policy);
      return {
      registryClient,
      registrySync: new RegistrySync(registryClient, {
        network,
        retryInterval,
        maxRetryInterval,
        policy,
      }),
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
      };
    },
    [],
  );

  const [list, setList] = useState<RegistryState>(() => registrySync.current);
  miniappsRef.current = list.miniapps;
  const stackRef = useRef(stack);
  stackRef.current = stack;

  // Back closes the top page; with no page open it is the platform's to handle.
  useEffect(() => {
    if (!backButton) {
      return undefined;
    }
    return backButton.subscribe(() => {
      if (stackRef.current.length > 0) {
        setStack((entries) => entries.slice(0, -1));
      } else {
        backButton.exit();
      }
    });
  }, [backButton]);

  useEffect(() => {
    const unsubscribe = registrySync.subscribe(setList);
    const preloading = preloader ? new Preloading(preloader, preload) : undefined;
    const stopPreloading = preloading
      ? registrySync.subscribe((state) => preloading.update(state))
      : undefined;
    registrySync.start();
    return () => {
      unsubscribe();
      stopPreloading?.();
      registrySync.stop();
    };
  }, [registrySync]);

  useEffect(
    () => () => {
      if (toastTimer.current) {
        clearTimeout(toastTimer.current);
      }
    },
    [],
  );

  const reload = useCallback(() => {
    void registrySync.reload();
  }, [registrySync]);

  const value = useMemo<SuperApp>(() => {
    const { miniapps } = list;
    const pages = miniapps.filter((app) => app.modes.includes('route'));
    const top = stack[stack.length - 1];
    return {
      registryUrl: registryClient.source,
      status: list.status,
      error: list.error,
      errorCode: list.errorCode,
      miniapps,
      widgets: miniapps.filter((app) => app.modes.includes('embedded')),
      pages,
      reload,
      online: list.online,
      registryFrom: list.from,
      registryFetchedAt: list.fetchedAt,
      generation: list.generation,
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
