import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

import {
  KEYBOARD_BRIDGE_SCRIPT,
  keyPressScript,
  readWebMessage,
  runInWebview,
} from '../webview/scripts.js';

/** A fake page that records the keyboard events dispatched in it. */
function loadPage({ legacyFields = true } = {}) {
  const events = [];
  class KeyboardEvent {
    constructor(type, init) {
      this.type = type;
      this.key = init.key;
      this.code = init.code;
      // Some engines ignore keyCode and which in the constructor.
      if (legacyFields) {
        this.keyCode = init.keyCode;
        this.which = init.which;
      }
    }
  }
  const page = {
    KeyboardEvent,
    document: {
      activeElement: null,
      body: { dispatchEvent: (event) => events.push(event) },
    },
  };
  page.window = page;
  vm.createContext(page);
  vm.runInContext(KEYBOARD_BRIDGE_SCRIPT, page);
  return {
    events,
    press: (key, phase) => vm.runInContext(keyPressScript(key, phase), page),
  };
}

const summary = (event) => [event.type, event.key, event.code, event.keyCode, event.which];

test('a key press is a keydown then a keyup with the right codes', () => {
  const { events, press } = loadPage();

  press('ArrowLeft');

  assert.deepEqual(events.map(summary), [
    ['keydown', 'ArrowLeft', 'ArrowLeft', 37, 37],
    ['keyup', 'ArrowLeft', 'ArrowLeft', 37, 37],
  ]);
});

test('a key can be held: down and up are sent separately', () => {
  const { events, press } = loadPage();

  press('ArrowRight', 'down');
  assert.deepEqual(events.map((event) => event.type), ['keydown']);

  press('ArrowRight', 'up');
  assert.deepEqual(events.map((event) => event.type), ['keydown', 'keyup']);
});

test('space, letters and digits get keyboard codes too', () => {
  const { events, press } = loadPage();

  press(' ');
  press('a');
  press('7');

  const downs = events.filter((event) => event.type === 'keydown').map(summary);
  assert.deepEqual(downs, [
    ['keydown', ' ', 'Space', 32, 32],
    ['keydown', 'a', 'KeyA', 65, 65],
    ['keydown', '7', 'Digit7', 55, 55],
  ]);
});

test('keyCode and which are filled in on engines that ignore them', () => {
  const { events, press } = loadPage({ legacyFields: false });

  press('ArrowDown');

  assert.equal(events[0].keyCode, 40);
  assert.equal(events[0].which, 40);
});

test('the event goes to the focused element when there is one', () => {
  const focused = [];
  const page = {
    KeyboardEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    document: {
      activeElement: { dispatchEvent: (event) => focused.push(event.type) },
      body: { dispatchEvent: () => assert.fail('should go to the focused element') },
    },
  };
  page.window = page;
  vm.createContext(page);
  vm.runInContext(KEYBOARD_BRIDGE_SCRIPT, page);

  vm.runInContext(keyPressScript('Enter'), page);

  assert.deepEqual(focused, ['keydown', 'keyup']);
});

test('keyPressScript quotes the key safely', () => {
  assert.equal(keyPressScript('ArrowUp'), 'superappKey("ArrowUp")');
  assert.equal(keyPressScript('"'), 'superappKey("\\"")');
  assert.equal(keyPressScript('ArrowUp', 'down'), 'superappKey("ArrowUp","down")');
});

test('runInWebview calls eval on the web view, and tolerates a missing one', () => {
  const calls = [];
  const webview = {
    invoke: (options) => ({ exec: () => calls.push(options) }),
  };

  runInWebview(webview, 'go()');
  runInWebview(null, 'go()');

  assert.deepEqual(calls, [{ method: 'eval', params: { func: 'go()' } }]);
});

test('readWebMessage parses JSON and ignores anything else', () => {
  assert.deepEqual(readWebMessage({ detail: { msg: '{"type":"score","score":3}' } }), {
    type: 'score',
    score: 3,
  });
  assert.equal(readWebMessage({ detail: { msg: 'not json' } }), undefined);
});
