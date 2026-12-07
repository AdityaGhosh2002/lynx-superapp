// Plain JavaScript with no ReactLynx imports, so Node can load it from an
// installed package: mini-app tests run these scripts against their real page.

/**
 * Run this in the page once it has loaded. It defines `superappKey(key, phase)`,
 * which sends keyboard events as if they came from a hardware keyboard: the
 * page's own `keydown`/`keyup` listeners handle them, so a keyboard-driven
 * page needs no changes to be driven from outside.
 *
 * `key` is a `KeyboardEvent.key` value: `ArrowLeft`, `ArrowUp`, `ArrowRight`,
 * `ArrowDown`, `Enter`, `Escape`, ` ` (space), or a single letter or digit.
 * `phase` is `down`, `up`, or omitted for a full press (down then up).
 */
export const KEYBOARD_BRIDGE_SCRIPT = `(function () {
  if (window.superappKey) return;
  var codes = {
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
    Enter: 13, Escape: 27, ' ': 32
  };
  function fire(type, key) {
    var keyCode = codes[key] || key.toUpperCase().charCodeAt(0);
    var code = codes[key] ? (key === ' ' ? 'Space' : key)
      : /[0-9]/.test(key) ? 'Digit' + key : 'Key' + key.toUpperCase();
    var event = new KeyboardEvent(type, {
      key: key, code: code, keyCode: keyCode, which: keyCode,
      bubbles: true, cancelable: true
    });
    // Older engines ignore the legacy fields above, and many games read them.
    ['keyCode', 'which'].forEach(function (name) {
      if (event[name] !== keyCode) {
        Object.defineProperty(event, name, { get: function () { return keyCode; } });
      }
    });
    (document.activeElement || document.body || document).dispatchEvent(event);
  }
  window.superappKey = function (key, phase) {
    if (phase !== 'up') fire('keydown', key);
    if (phase !== 'down') fire('keyup', key);
  };
})();`;

/** The script that presses `key` in a page that has `KEYBOARD_BRIDGE_SCRIPT`. */
export function keyPressScript(key, phase) {
  const args = phase ? [key, phase] : [key];
  return `superappKey(${args.map((arg) => JSON.stringify(arg)).join(',')})`;
}

/** Runs `script` inside the page. Does nothing if the web view is not mounted yet. */
export function runInWebview(webview, script) {
  webview?.invoke({ method: 'eval', params: { func: script } }).exec();
}

/**
 * Reads a `bindmessage` event as JSON. Returns undefined for anything that is
 * not valid JSON, since pages may post messages of their own.
 */
export function readWebMessage(event) {
  try {
    return JSON.parse(event.detail.msg);
  } catch {
    return undefined;
  }
}
