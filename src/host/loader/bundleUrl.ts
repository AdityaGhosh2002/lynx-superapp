import type { MiniAppManifest } from '../../index.js';

/**
 * The URL a mini-app's bundle is loaded from: its manifest URL with its
 * version added, so publishing a new version gives a new URL and Lynx
 * fetches it instead of reusing the old bundle.
 */
export function bundleUrl(app: Pick<MiniAppManifest, 'url' | 'version'>): string {
  if (!app.version) {
    return app.url;
  }
  const hash = app.url.indexOf('#');
  const base = hash === -1 ? app.url : app.url.slice(0, hash);
  const fragment = hash === -1 ? '' : app.url.slice(hash);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}v=${encodeURIComponent(app.version)}${fragment}`;
}
