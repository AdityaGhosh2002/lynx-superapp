// Registry helpers. Plain JavaScript because a Node server loads this directly.

/**
 * Builds the registry response for a client that reached the registry at
 * `hostname`. Bundle URLs use that host name, so a phone on the LAN gets
 * LAN URLs instead of "localhost".
 */
export function resolveRegistry(entries, hostname) {
  return {
    miniapps: entries.map(({ port, bundle = 'main.lynx.bundle', ...rest }) => ({
      ...rest,
      url: `http://${hostname}:${port}/${bundle}`,
    })),
  };
}
