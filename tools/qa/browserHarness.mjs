// Install on the context before creating pages or loading any application code.
// Native Pointer Lock methods are never called, including after reload / in frames.
export async function installBrowserHarness(context) {
  await context.addInitScript(() => {
    let lockedElement = null;
    const changeLock = element => {
      if (lockedElement === element) return;
      lockedElement = element;
      document.dispatchEvent(new Event('pointerlockchange'));
    };
    const requestPointerLock = function () {
      const element = this;
      return new Promise((resolve, reject) => setTimeout(() => {
        if (!(element instanceof Element) || !element.isConnected || element.ownerDocument !== document) {
          document.dispatchEvent(new Event('pointerlockerror'));
          reject(new DOMException('Pointer lock target must belong to the current document.', 'WrongDocumentError'));
          return;
        }
        changeLock(element);
        resolve();
      }, 0));
    };
    const exitPointerLock = function () { setTimeout(() => changeLock(null), 0); };
    // Lock the replacements so later application code cannot restore native capture.
    Object.defineProperty(Element.prototype, 'requestPointerLock', { value: requestPointerLock, writable: false, configurable: false });
    Object.defineProperties(Document.prototype, {
      exitPointerLock: { value: exitPointerLock, writable: false, configurable: false },
      pointerLockElement: { get: () => lockedElement, configurable: false },
    });
    for (const prefix of ['moz', 'webkit']) {
      if (`${prefix}RequestPointerLock` in Element.prototype) Object.defineProperty(Element.prototype, `${prefix}RequestPointerLock`, { value: requestPointerLock, writable: false, configurable: false });
      if (`${prefix}ExitPointerLock` in Document.prototype) Object.defineProperty(Document.prototype, `${prefix}ExitPointerLock`, { value: exitPointerLock, writable: false, configurable: false });
      if (`${prefix}PointerLockElement` in Document.prototype) Object.defineProperty(Document.prototype, `${prefix}PointerLockElement`, { get: () => lockedElement, configurable: false });
    }
  });
}

// These helpers only dispatch untrusted DOM events inside the page. They do not
// move the desktop cursor, focus a browser window, or write to the game's input.
export async function sendKey(page, type, code) {
  await page.evaluate(({ type, code }) => {
    const key = /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : code === 'Space' ? ' ' : code;
    if (!['keydown', 'keyup', 'press'].includes(type)) throw new Error(`Unsupported key event: ${type}`);
    const target = document.activeElement || document.body;
    for (const eventType of type === 'press' ? ['keydown', 'keyup'] : [type]) {
      target.dispatchEvent(new KeyboardEvent(eventType, { code, key, bubbles: true, cancelable: true, view: window }));
    }
  }, { type, code });
}

export async function sendMouse(page, type, options = {}) {
  await page.evaluate(({ type, target = '#view', button = 0, buttons = 0, x, y, movementX = 0, movementY = 0 }) => {
    if (!['mousedown', 'mouseup', 'mousemove', 'click'].includes(type)) throw new Error(`Unsupported mouse event: ${type}`);
    const element = typeof target === 'string' ? document.querySelector(target) : target;
    if (!(element instanceof Element)) throw new Error(`Mouse target not found: ${target}`);
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(element).visibility === 'hidden') throw new Error('Mouse target is not visible.');
    if (element.matches(':disabled')) throw new Error('Mouse target is disabled.');
    const init = { button, buttons, clientX: x ?? rect.left + rect.width / 2, clientY: y ?? rect.top + rect.height / 2,
      movementX, movementY, bubbles: true, cancelable: true, view: window };
    if (type === 'click') {
      const mask = [1, 4, 2][button];
      if (!mask) throw new Error(`Unsupported mouse button: ${button}`);
      element.focus({ preventScroll: true });
      element.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: buttons | mask, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: buttons | mask, detail: 1 }));
      element.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: buttons & ~mask, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: buttons & ~mask, detail: 1 }));
      element.dispatchEvent(new MouseEvent('click', { ...init, buttons: buttons & ~mask, detail: 1 }));
    } else element.dispatchEvent(new MouseEvent(type, init));
  }, { type, ...options });
}

export async function clickButton(page, name) {
  const button = page.getByRole('button', { name, exact: true });
  await button.waitFor({ state: 'visible' });
  const element = await button.elementHandle();
  if (!element) throw new Error(`Button not found: ${name}`);
  try { await sendMouse(page, 'click', { target: element }); }
  finally { await element.dispose(); }
}
