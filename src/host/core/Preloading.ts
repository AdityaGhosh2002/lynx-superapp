import type { MiniAppManifest } from '../../index.js';
import { bundleUrl } from '../loader/bundleUrl.js';
import type { RegistryState } from './RegistrySync.js';
import type { BundlePreloader } from './services.js';

/**
 * Which mini-apps to preload: those whose registry entry says `preload: true`
 * (the default), all of them (`true`), none (`false`), or the shell's choice.
 */
export type PreloadChoice = boolean | ((app: MiniAppManifest) => boolean);

export type PreloadErrorReporter = (error: unknown, url: string) => void;

const consoleReporter: PreloadErrorReporter = (error, url) => {
  console.warn(`[superapp] could not preload ${url}:`, error);
};

const byRegistry = (app: MiniAppManifest) => app.preload === true;

/**
 * Asks the host app to fetch the chosen mini-apps' bundles as soon as a list
 * arrives from the registry, so they open offline without having been
 * opened first. On the first launch after install, that is the first list.
 *
 * - Only lists fresh from the network count: a saved list is what the
 *   device already had, and the network is likely down.
 * - Each bundle URL is asked for once per session. URLs carry the version
 *   and digest, so a mini-app updated in the registry is preloaded again.
 * - After the shell comes back online (`generation` changes) everything is
 *   asked for again, in case downloads failed while offline. The host app
 *   skips what it already keeps.
 */
export class Preloading {
  private readonly preloader: BundlePreloader;
  private readonly choose: (app: MiniAppManifest) => boolean;
  private readonly report: PreloadErrorReporter;
  private readonly requested = new Set<string>();
  private generation: number | undefined;

  constructor(
    preloader: BundlePreloader,
    choice: PreloadChoice = byRegistry,
    report: PreloadErrorReporter = consoleReporter,
  ) {
    this.preloader = preloader;
    this.choose =
      typeof choice === 'function' ? choice : () => choice;
    this.report = report;
  }

  /** Call with each registry state. Returns the URLs asked for this time. */
  update(state: RegistryState): string[] {
    if (state.status !== 'ready' || state.from !== 'network') {
      return [];
    }
    if (this.generation !== state.generation) {
      this.generation = state.generation;
      this.requested.clear();
    }
    const asked: string[] = [];
    for (const app of state.miniapps) {
      if (!this.chosen(app)) {
        continue;
      }
      const url = bundleUrl(app);
      if (this.requested.has(url)) {
        continue;
      }
      this.requested.add(url);
      asked.push(url);
      this.ask(url);
    }
    return asked;
  }

  private chosen(app: MiniAppManifest): boolean {
    try {
      return this.choose(app) === true;
    } catch (error) {
      this.report(error, app.url);
      return false;
    }
  }

  private ask(url: string): void {
    const failed = (error: unknown) => {
      // Asked again with the next list.
      this.requested.delete(url);
      this.report(error, url);
    };
    try {
      const result = this.preloader.preload(url);
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).then(undefined, failed);
      }
    } catch (error) {
      failed(error);
    }
  }
}
