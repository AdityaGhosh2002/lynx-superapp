import { useCallback, useRef } from '@lynx-js/react';
import type { NodesRef } from '@lynx-js/types';

import { readWebMessage, runInWebview } from '../../webview/scripts.js';

export interface UseWebviewOptions<M> {
  /** Scripts to run in the page each time it finishes loading. */
  scripts?: readonly string[];
  /** Called with each JSON message the page posts with `window.postMessage`. */
  onMessage?: (message: M) => void;
}

/**
 * Wires a `<webview>` to the scripts and messages of a mini-app:
 *
 *   const page = useWebview({ scripts, onMessage });
 *   <webview ref={page.ref} bindload={page.bindload} bindmessage={page.bindmessage} html={html} />
 *   page.run(keyPressScript('ArrowLeft'));
 */
export function useWebview<M = unknown>(options: UseWebviewOptions<M> = {}) {
  const ref = useRef<NodesRef>(null);
  // Always use the latest options without changing the handlers' identity.
  const latest = useRef(options);
  latest.current = options;

  const run = useCallback(
    (script: string) => runInWebview(ref.current, script),
    [],
  );

  const bindload = useCallback(() => {
    for (const script of latest.current.scripts ?? []) {
      run(script);
    }
  }, [run]);

  const bindmessage = useCallback((event: { detail: { msg: string } }) => {
    const message = readWebMessage<M>(event);
    if (message !== undefined) {
      latest.current.onMessage?.(message);
    }
  }, []);

  return { ref, run, bindload, bindmessage };
}
