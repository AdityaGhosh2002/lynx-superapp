/**
 * Helpers for mini-apps that run a web page in a Lynx `<webview>`.
 *
 * The page is not modified. Scripts are run inside it with the web view's
 * `eval` method, and the page talks back with `window.postMessage(string)`,
 * which arrives as the web view's `bindmessage` event.
 */
export {
  KEYBOARD_BRIDGE_SCRIPT,
  keyPressScript,
  readWebMessage,
  runInWebview,
} from '../../webview/scripts.js';
export type { KeyPhase, WebviewRef } from '../../webview/scripts.js';
export { useWebview } from './useWebview.js';
export type { UseWebviewOptions } from './useWebview.js';
