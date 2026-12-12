import { lazy } from '@lynx-js/react';
import type { ComponentType } from 'react';

import type { MiniAppManifest, MiniAppProps } from '../../index.js';
import { bundleUrl } from './bundleUrl.js';

export { bundleUrl };

export type MiniAppComponent = ComponentType<MiniAppProps>;

/** Strategy: how a mini-app's manifest becomes a component the shell can mount. */
export interface BundleLoader {
  /** The component for this mini-app. Must return the same one on every call. */
  load(app: MiniAppManifest): MiniAppComponent;
  /** Forget the mini-app, so the next `load` fetches it again. */
  evict(app: MiniAppManifest): void;
}

/**
 * Loads each mini-app from its bundle URL as a Lynx lazy bundle, on first
 * render. One component per URL and version, so an embedded widget and a
 * route of the same mini-app share a single download and module instance.
 */
export class LazyBundleLoader implements BundleLoader {
  private readonly components = new Map<string, MiniAppComponent>();

  load(app: MiniAppManifest): MiniAppComponent {
    const url = bundleUrl(app);
    let component = this.components.get(url);
    if (!component) {
      component = lazy(
        () =>
          import(url, { with: { type: 'component' } }) as Promise<{
            default: MiniAppComponent;
          }>,
      );
      this.components.set(url, component);
    }
    return component;
  }

  evict(app: MiniAppManifest): void {
    this.components.delete(bundleUrl(app));
  }
}
