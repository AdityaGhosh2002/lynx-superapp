import { Component, Suspense, useEffect, useState } from '@lynx-js/react';
import type { ComponentType, ReactNode } from 'react';

import type { EmbedProps, MiniAppManifest, MiniAppMode } from '../index.js';
import { PermissionError } from './decorators/PermissionGuard.js';
import { useSuperApp } from './SuperApp.js';

interface BoundaryProps {
  fallback: ReactNode;
  children: ReactNode;
  onError?: () => void;
}

/** Keeps a mini-app that fails to load or crashes from taking the shell down. */
class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    this.props.onError?.();
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

// One `Embed` component per embedding mini-app. Its identity must not change
// between renders, or everything embedded through it would remount.
const embeds = new Map<string, ComponentType<EmbedProps>>();

/** The component a mini-app uses to mount other mini-apps inside itself. */
function embedFor(parentId: string): ComponentType<EmbedProps> {
  let Embed = embeds.get(parentId);
  if (!Embed) {
    Embed = function Embed({ id, params }: EmbedProps) {
      const { miniapps, widgets, hostFor } = useSuperApp();
      const parent = miniapps.find((app) => app.id === parentId);
      if (!parent || !hostFor(parent).can('embed')) {
        throw new PermissionError(parentId, 'Embed', 'embed');
      }
      const target = widgets.find((app) => app.id === id);
      // A mini-app embedding itself would never stop.
      if (!target || id === parentId) {
        return null;
      }
      return <MiniAppView app={target} mode="embedded" params={params} />;
    };
    embeds.set(parentId, Embed);
  }
  return Embed;
}

export interface MiniAppViewProps {
  app: MiniAppManifest;
  /** `embedded` to render it inline, `route` to render it as a page. */
  mode: MiniAppMode;
  params?: Record<string, string>;
  /** Shown while the bundle downloads. Defaults to the provider's `renderLoading`. */
  loading?: ReactNode;
  /** Shown if the mini-app fails to load or throws. Defaults to the provider's `renderError`. */
  renderError?: (retry: () => void) => ReactNode;
}

/**
 * Mounts a mini-app in the given mode. How the bundle is loaded is the
 * provider's `BundleLoader`; what the mini-app may do is its own host.
 * The framework renders no UI of its own: loading and error states are the shell's.
 */
export function MiniAppView({
  app,
  mode,
  params,
  loading,
  renderError,
}: MiniAppViewProps) {
  const { loader, hostFor, ui, generation } = useSuperApp();
  const [attempt, setAttempt] = useState(0);
  // The generation in which this mini-app last failed, or null.
  const [failedIn, setFailedIn] = useState<number | null>(null);
  const Remote = loader.load(app);

  const retry = () => {
    loader.evict(app);
    setFailedIn(null);
    setAttempt((n) => n + 1);
  };

  // Back online: try again whatever failed while offline.
  useEffect(() => {
    if (failedIn !== null && failedIn !== generation) {
      retry();
    }
  }, [generation, failedIn]);

  const errorUi = renderError
    ? renderError(retry)
    : (ui.renderError?.(app, retry) ?? null);
  const loadingUi =
    loading !== undefined ? loading : (ui.renderLoading?.(app) ?? null);

  return (
    <Boundary
      key={attempt}
      fallback={errorUi}
      onError={() => setFailedIn(generation)}
    >
      <Suspense fallback={loadingUi}>
        <Remote
          mode={mode}
          host={hostFor(app)}
          params={params}
          Embed={embedFor(app.id)}
        />
      </Suspense>
    </Boundary>
  );
}
