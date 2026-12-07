// Build presets. Plain JavaScript because Node loads this from lynx.config.ts.
import os from 'node:os';

import { pluginQRCode } from '@lynx-js/qrcode-rsbuild-plugin';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';
import { defineConfig } from '@lynx-js/rspeedy';
import { pluginTypeCheck } from '@rsbuild/plugin-type-check';

/** This machine's LAN IPv4 address, or `localhost` if it has none. */
export function lanAddress() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) {
        return address.address;
      }
    }
  }
  return 'localhost';
}

/**
 * Rspeedy config for a mini-app: a standalone lazy bundle that exports a
 * component instead of rendering a page, served on a fixed port.
 */
export function defineMiniAppConfig({ port, entry = './src/index.tsx' }) {
  return defineConfig({
    source: { entry },
    server: { port, strictPort: true },
    tools: {
      rspack: {
        module: {
          // `import html from './page.html?raw'` gives the file as a string,
          // for mini-apps that run a web page in a <webview>.
          rules: [{ resourceQuery: /raw/, type: 'asset/source' }],
        },
      },
    },
    plugins: [
      pluginReactLynx({ experimental_isLazyBundle: true }),
      pluginTypeCheck(),
    ],
  });
}

/**
 * Rspeedy config for a shell. Injects the registry URL that
 * `SuperAppProvider` uses by default.
 *
 * The shell runs on a phone, where "localhost" is the phone itself, so the
 * default points at this machine's LAN address. Override with the
 * `registryUrl` option or the SUPERAPP_REGISTRY_URL environment variable.
 */
export function defineShellConfig({ registryUrl } = {}) {
  const url =
    process.env.SUPERAPP_REGISTRY_URL ??
    registryUrl ??
    `http://${lanAddress()}:8080/api/miniapps`;

  return defineConfig({
    source: {
      define: {
        __SUPERAPP_REGISTRY_URL__: JSON.stringify(url),
      },
    },
    tools: {
      rspack: (config, { rspack, appendPlugins }) => {
        // Libraries built to run anywhere, such as the SQLite engine, mention
        // Node's own modules for when they run under Node. A Lynx app has
        // none, and those branches are never taken there.
        appendPlugins(new rspack.IgnorePlugin({ resourceRegExp: /^node:/ }));
        config.node = { ...config.node, __filename: 'mock', __dirname: 'mock' };
        return config;
      },
    },
    plugins: [
      pluginQRCode({
        // `?fullscreen=true` opens the page full screen in Lynx Explorer.
        schema: (bundleUrl) => `${bundleUrl}?fullscreen=true`,
      }),
      pluginReactLynx(),
      pluginTypeCheck(),
    ],
  });
}
