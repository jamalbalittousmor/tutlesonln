// Keyboard / mouse state with the original 2011 bindings (layout-independent KeyboardEvent.code).
const BIND = {
  forward: ['KeyW', 'ArrowUp', 'Numpad8'],
  back: ['KeyS', 'ArrowDown', 'Numpad2'],
  left: ['KeyA', 'ArrowLeft', 'Numpad4'],
  right: ['KeyD', 'ArrowRight', 'Numpad6'],
  turretLeft: ['KeyZ', 'Comma'],
  turretRight: ['KeyX', 'Period'],
  center: ['KeyC', 'Slash'],
  fire: ['Space'],
  sup1: ['Digit1', 'Numpad1'], sup2: ['Digit2'], sup3: ['Digit3'], sup4: ['Digit4'], sup5: ['Digit5'],
  dropFlag: ['KeyF'],
  camUp: ['KeyQ', 'PageUp', 'BracketLeft'],
  camDown: ['KeyE', 'PageDown', 'BracketRight'],
  stats: ['Tab'],
  chat: ['Enter', 'NumpadEnter'],
  teamChat: ['KeyT'],
  selfDestruct: ['Delete'],
  pause: ['KeyP', 'Pause'],
  bigger: ['Equal', 'NumpadAdd'],
  smaller: ['Minus', 'NumpadSubtract'],
  menu: ['Escape'],
  debug: ['F3'],
  freeCam: ['F4'],
  zoom: ['ShiftLeft', 'ShiftRight'],
};
const GAME_KEYS = new Set(Object.values(BIND).flat().filter(k => k !== 'Escape' && k !== 'F3'));

class Input {
  constructor() {
    this.down = new Set(); this.pressed = new Set(); this.released = new Set();
    this.mouse = { dx: 0, dy: 0, buttons: 0, locked: false, wheel: 0 };
    this.enabled = true;      // false while typing in chat / UI fields
    this.captureGame = false; // true during battle: prevents default browser actions for game keys
    this.listeners = [];
    window.addEventListener('keydown', (e) => {
      if (this.isTyping(e)) return;
      if (this.captureGame && (GAME_KEYS.has(e.code) || e.code === 'Tab')) e.preventDefault();
      if (e.code === 'Backslash' && e.ctrlKey) { this._press('Delete'); return; }
      if (!e.repeat) this._press(e.code);
      for (const fn of this.listeners) fn(e);
    });
    window.addEventListener('keyup', (e) => { this.down.delete(e.code); this.released.add(e.code); });
    window.addEventListener('blur', () => { this.down.clear(); this.mouse.buttons = 0; });
    window.addEventListener('mousemove', (e) => { if (this.mouse.locked) { this.mouse.dx += e.movementX; this.mouse.dy += e.movementY; } });
    window.addEventListener('mousedown', (e) => { if (this.mouse.locked) { this.mouse.buttons |= 1 << e.button; e.preventDefault(); } });
    window.addEventListener('mouseup', (e) => { this.mouse.buttons &= ~(1 << e.button); });
    window.addEventListener('wheel', (e) => { if (this.mouse.locked) this.mouse.wheel += Math.sign(e.deltaY); }, { passive: true });
    document.addEventListener('pointerlockchange', () => { this.mouse.locked = !!document.pointerLockElement; if (!this.mouse.locked) this.mouse.buttons = 0; });
  }
  isTyping(e) { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); }
  _press(code) { this.down.add(code); this.pressed.add(code); }
  onKey(fn) { this.listeners.push(fn); return () => { const i = this.listeners.indexOf(fn); if (i >= 0) this.listeners.splice(i, 1); }; }
  is(action) { if (!this.enabled) return false; const b = BIND[action]; for (const k of b) if (this.down.has(k)) return true; return false; }
  hit(action) { if (!this.enabled) return false; const b = BIND[action]; for (const k of b) if (this.pressed.has(k)) return true; return false; }
  // call once per frame after game logic consumed edges
  endFrame() { this.pressed.clear(); this.released.clear(); this.mouse.dx = 0; this.mouse.dy = 0; this.mouse.wheel = 0; }
  // Запрос захвата курсора. Оба вызова возвращают промис, который ОТКЛОНЯЕТСЯ, когда нет user gesture
  // (первый вход в бой по горячей клавише, автофокус после респауна): без отлова это необработанный reject
  // и ошибка в консоли у игрока. Поэтому гасим оба, а не только первый.
  requestLock(el) {
    const plain = () => {
      try { const p = el.requestPointerLock(); if (p && p.catch) p.catch(() => { /* нет жеста — не страшно */ }); } catch (e) { /* старый браузер кидает синхронно */ }
    };
    try {
      const p = el.requestPointerLock({ unadjustedMovement: true });
      if (p && p.catch) p.catch(plain);
    } catch (e) { plain(); }
  }
  exitLock() { if (document.pointerLockElement) document.exitPointerLock(); }
  clear() { this.down.clear(); this.pressed.clear(); this.released.clear(); }
}
export const input = new Input();
export { BIND };
