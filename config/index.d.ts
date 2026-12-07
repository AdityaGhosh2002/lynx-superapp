import type { Config } from '@lynx-js/rspeedy';

/** This machine's LAN IPv4 address, or `localhost` if it has none. */
export function lanAddress(): string;

export interface MiniAppConfigOptions {
  /** Port the mini-app's bundle is served on. Must match its registry entry. */
  port: number;
  /** Entry file that default-exports the mini-app component. Defaults to `./src/index.tsx`. */
  entry?: string;
}

/** Rspeedy config for a mini-app, built as a standalone lazy bundle. */
export function defineMiniAppConfig(options: MiniAppConfigOptions): Config;

export interface ShellConfigOptions {
  /**
   * URL that returns the mini-app list.
   * Defaults to `http://<this machine's LAN address>:8080/api/miniapps`.
   * The SUPERAPP_REGISTRY_URL environment variable takes precedence.
   */
  registryUrl?: string;
}

/** Rspeedy config for a shell. Injects the registry URL for `SuperAppProvider`. */
export function defineShellConfig(options?: ShellConfigOptions): Config;
