/**
 * Run this in the page once it has loaded. It defines `superappKey(key, phase)`,
 * which sends keyboard events as if they came from a hardware keyboard.
 */
export declare const KEYBOARD_BRIDGE_SCRIPT: string;

/** Which half of a key press to send. Omit for a full press. */
export type KeyPhase = 'down' | 'up';

/** The script that presses `key` in a page that has `KEYBOARD_BRIDGE_SCRIPT`. */
export declare function keyPressScript(key: string, phase?: KeyPhase): string;

/** The part of a `<webview>` ref these helpers use. */
export interface WebviewRef {
  invoke(options: {
    method: 'eval';
    params: { func: string };
  }): { exec(): void };
}

/** Runs `script` inside the page. Does nothing if the web view is not mounted yet. */
export declare function runInWebview(webview: WebviewRef | null, script: string): void;

/**
 * Reads a `bindmessage` event as JSON. Returns undefined for anything that is
 * not valid JSON, since pages may post messages of their own.
 */
export declare function readWebMessage<T>(event: {
  detail: { msg: string };
}): T | undefined;
