// Real input handlers against the browser EventTarget contract; no WebGL/client.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = new EventTarget();
globalThis.document = new EventTarget();
document.pointerLockElement = null;
document.exitPointerLock = () => { document.pointerLockElement = null; document.dispatchEvent(new Event('pointerlockchange')); };
const { input } = await import('../../game/js/core/input.js');
function send(type, fields = {}) { const e = new Event(type, { cancelable: true }); Object.assign(e, fields); window.dispatchEvent(e); return e; }
function lock() { input.enabled = true; input.captureGame = true; document.pointerLockElement = {}; document.dispatchEvent(new Event('pointerlockchange')); }

test('right and middle mouse buttons stay distinct, including combined holds and releases', () => {
  lock();
  send('mousedown', { button: 2, buttons: 2 }); assert.equal(input.mouse.buttons, 2);
  send('mousedown', { button: 1, buttons: 6 }); assert.equal(input.mouse.buttons, 6);
  send('mouseup', { button: 2, buttons: 4 }); assert.equal(input.mouse.buttons, 4);
  send('mouseup', { button: 1, buttons: 0 }); assert.equal(input.mouse.buttons, 0);
});

test('focus loss clears motion, fire, zoom, wheel and keyboard edges together', () => {
  lock(); send('keydown', { code: 'KeyW' }); send('keydown', { code: 'KeyV' });
  send('mousedown', { button: 1, buttons: 7 }); send('mousemove', { movementX: 42, movementY: -3 });
  send('wheel', { deltaY: 1 }); send('blur');
  assert.equal(input.is('forward'), false); assert.equal(input.hit('controlMode'), false);
  assert.deepEqual({ ...input.mouse }, { locked: true, dx: 0, dy: 0, wheel: 0, buttons: 0 });
});

test('UI-disabled input does not retain mouse actions and lock loss distinguishes intentional release', () => {
  lock(); input.enabled = false; send('mousedown', { button: 0, buttons: 1 }); send('wheel', { deltaY: 1 });
  assert.equal(input.mouse.buttons, 0); assert.equal(input.mouse.wheel, 0);
  const releases = []; input.onUnlock = intentional => releases.push(!!intentional);
  input.exitLock(); assert.deepEqual(releases, [true]);
  lock(); document.pointerLockElement = null; document.dispatchEvent(new Event('pointerlockchange'));
  assert.deepEqual(releases, [true, false]);
});

test('pointer capture requests are single-flight and require the active game', async () => {
  input.clear(); input.enabled = true; input.captureGame = false; let requests = 0;
  const element = { requestPointerLock: () => { requests++; return Promise.resolve(); } };
  input.requestLock(element); assert.equal(requests, 0);
  input.captureGame = true; input.requestLock(element); input.requestLock(element);
  await Promise.resolve(); assert.equal(requests, 1);
  document.pointerLockElement = element; document.dispatchEvent(new Event('pointerlockchange'));
  input.requestLock(element); assert.equal(requests, 1); input.exitLock();
});

test('a delayed capture cannot steal the cursor from a newly opened dialog', () => {
  input.enabled = false; input.captureGame = true;
  document.pointerLockElement = {}; document.dispatchEvent(new Event('pointerlockchange'));
  assert.equal(document.pointerLockElement, null); assert.equal(input.mouse.locked, false);
});
