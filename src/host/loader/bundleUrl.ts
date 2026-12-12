import type { MiniAppManifest } from '../../index.js';

/**
 * The URL a mini-app's bundle is loaded from: its manifest URL with its
 * version added, so publishing a new version gives a new URL and Lynx
 * fetches it instead of reusing the old bundle.
 *
 * With an `integrity` digest, `sha256=<hex>` is added too. The host app's
 * bundle fetcher reads it and refuses bytes that do not match, before
 * running them and before keeping them for offline use.
 */
export function bundleUrl(
  app: Pick<MiniAppManifest, 'url' | 'version'> & { integrity?: string },
): string {
  const params: string[] = [];
  if (app.version) {
    params.push(`v=${encodeURIComponent(app.version)}`);
  }
  if (app.integrity?.startsWith('sha256-')) {
    params.push(`sha256=${base64ToHex(app.integrity.slice('sha256-'.length))}`);
  }
  if (params.length === 0) {
    return app.url;
  }
  const hash = app.url.indexOf('#');
  const base = hash === -1 ? app.url : app.url.slice(0, hash);
  const fragment = hash === -1 ? '' : app.url.slice(hash);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}${params.join('&')}${fragment}`;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Hex is what native code compares most easily; and it needs no URL escaping. */
function base64ToHex(base64: string): string {
  let bits = 0;
  let value = 0;
  let hex = '';
  for (const char of base64) {
    if (char === '=') {
      break;
    }
    const index = BASE64.indexOf(char);
    if (index === -1) {
      return '';
    }
    value = (value << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      hex += ((value >> bits) & 0xff).toString(16).padStart(2, '0');
      value &= (1 << bits) - 1;
    }
  }
  return hex;
}
