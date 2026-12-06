// Battle HUD (v3): score + time on top, kill feed top-right, centre messages, crosshair + gun marker with reload ring,
// hit markers, floating damage numbers, damage direction arcs, nameplates with HP bars, own tank status + supplies
// at the bottom, chat (Enter / T), Tab statistics, Shaft scope, results, battle menu (Esc), FPS / debug overlay.
import * as THREE from 'three';
import { el, clamp, fmtTime, fmtNum, lerp } from '../core/util.js';
import { rankIcon, icon } from './icons.js';
import { net } from '../net/session.js';
import { openNetGarage } from './netgarage.js';
import { openWindow, openHelp, anyWindowOpen } from './windows.js';
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { audio } from '../core/audio.js';
import * as S from '../data/stats.js';
import { MODE_RU } from '../game/battle.js';
import { ZOOMS } from '../game/camera.js';

const SUP = ['medkit', 'da', 'dd', 'nitro', 'mine'];
const SUP_RU = { medkit: 'Аптечка', da: 'Двойная защита', dd: 'Двойной урон', nitro: 'Ускорение', mine: 'Мина' };
const EFFECT_RU = { da: 'Защита ×2', dd: 'Урон ×2', nitro: 'Ускорение' };
export const WEAPON_RU = { smoky: 'Смоки', smoky_xt: 'Смоки XT', firebird: 'Огнемёт', twins: 'Твинс', railgun: 'Рельса', isida: 'Изида', thunder: 'Гром',
  freeze: 'Фриз', ricochet: 'Рикошет', shaft: 'Шафт', mine: 'мина', fall: 'падение', self: 'самоуничтожение', pumpkin: 'Тыква', snowman: 'Снеговик' };
const _v = new THREE.Vector3(), _f = new THREE.Vector3();

export class Hud {
  constructor(app, root) {
    this.app = app; this.root = root; root.id = 'hud';
    this.b = null; this.offs = [];
    const E = (cls, ...c) => el('div', { class: cls }, ...c);
    this.flash = E('dmg-flash');
    this.scopeEl = E('scope hidden', E('vign'),
      el('div', { class: 'ret', html: '<svg viewBox="0 0 220 220" width="220" height="220"><g fill="none" stroke="rgba(255,240,200,.85)" stroke-width="1.5"><circle cx="110" cy="110" r="96"/><circle cx="110" cy="110" r="3"/><path d="M110 4V84M110 136V216M4 110H84M136 110H216"/><path d="M100 150h20M104 166h12M96 134h28" stroke-width="1"/></g></svg>' }),
      E('chg', el('i')), E('lbl'));
    this.platesEl = E('plates');
    this.numsEl = E('nums');
    // aim: crosshair (screen centre), gun marker (where the shell would go) with the reload ring, hit marker, damage arcs
    // WoT mode: a small dot where the camera aims + the gun marker (where the barrel really points: exactly where the shot
    // goes); keyboard (2011) mode: only a discreet barrel marker. Neither ever jumps to a target.
    this.crossEl = el('div', { class: 'cross hidden', html: '<svg viewBox="-12 -12 24 24" width="24" height="24"><circle r="4.5" class="o" fill="none"/><circle r="1.6" class="d"/></svg>' });
    this.markEl = el('div', { class: 'gunmark hidden', html: '<svg viewBox="-40 -40 80 80" width="80" height="80"><circle class="rl" r="21" fill="none" stroke-width="3" pathLength="100" stroke-dasharray="100 100" transform="rotate(-90)"/><circle class="ring" r="16" fill="none" stroke-width="1.6"/><g class="ticks" stroke-width="1.8" stroke-linecap="round"><path d="M0 -24V-29M0 24V29M-24 0H-29M24 0H29"/></g><circle class="dot" r="1.4"/></svg><b class="dist"></b>' });
    this.markRing = this.markEl.querySelector('.ring'); this.markRl = this.markEl.querySelector('.rl'); this.markDist = this.markEl.querySelector('.dist');
    // WoT sniper view: light scope overlay with the zoom factor
    this.snipeEl = E('snipe hidden', el('div', { class: 'vign' }), el('div', { class: 'grid', html: '<svg viewBox="-300 -40 600 80" width="600" height="80"><g stroke="rgba(255,255,255,.55)" stroke-width="1" fill="none"><path d="M-300 0H-40M40 0H300"/><path d="M-200 -5V5M-120 -4V4M-80 -3V3M80 -3V3M120 -4V4M200 -5V5"/></g></svg>' }), el('b', { class: 'z' }));
    this.snipeZ = this.snipeEl.querySelector('.z');
    this.hitEl = el('div', { class: 'hitmark', html: '<svg viewBox="-20 -20 40 40" width="40" height="40"><g stroke-width="2.4" stroke-linecap="round"><path d="M-12 -12L-6 -6M12 -12L6 -6M-12 12L-6 6M12 12L6 6"/></g></svg>' });
    this.dirEl = E('dmgdir');
    this.dirs = [0, 1, 2, 3].map(() => { const d = el('div', { class: 'arc' }); this.dirEl.append(d); return { e: d, t: 0, ang: 0, src: null }; });
    // top: score / time
    this.topEl = E('top');
    // right: kill feed; left: chat
    this.feedEl = E('feed'); this.chatEl = E('chat'); this.centerEl = E('center');
    this.hintEl = E('hint-msg hidden');
    this.captureHint = el('button', { class: 'capture-hint hidden', type: 'button', onclick: () => this.app.focusGame() }, 'Нажмите, чтобы управлять танком', el('small', {}, 'Esc — меню · V — сменить управление'));
    this.controlHint = E('control-hint');
    // bottom: own tank status (HP / weapon / effects) + supplies
    this.hpFill = el('i'); this.hpTxt = el('span', { class: 'v' }); this.enFill = el('i');
    this.effEl = E('effs');
    this.supsEl = E('sups');
    this.statusEl = E('status', E('bars', E('bar hp', this.hpFill, this.hpTxt), E('bar en', this.enFill)), this.effEl);
    this.bottomEl = E('bottom', this.statusEl, this.supsEl);
    this.sups = SUP.map((id, i) => {
      const cd = E('cd'), t = el('span', { class: 't' });
      const e = el('div', { class: 'sup', title: SUP_RU[id] + ' — клавиша ' + (i + 1) }, el('span', { class: 'k' }, String(i + 1)), el('span', { html: icon(id, 26) }), cd, t);
      this.supsEl.append(e); return { id, e, cd, t };
    });
    this.fpsEl = E('fps hidden'); this.deadEl = E('dead hidden');
    this.pausedEl = E('paused hidden', 'Пауза', el('small', {}, 'Нажмите P, чтобы продолжить'));
    this.statsEl = E('stats-tab hidden'); this.debugEl = el('div', { id: 'debug', class: 'hidden' });
    root.append(this.flash, this.scopeEl, this.snipeEl, this.platesEl, this.numsEl, this.crossEl, this.markEl, this.hitEl, this.dirEl, this.topEl, this.feedEl, this.centerEl,
      this.hintEl, this.captureHint, this.controlHint, this.chatEl, this.bottomEl, this.fpsEl, this.deadEl, this.pausedEl, this.statsEl, this.debugEl);
    this.nums = []; this.numPool = [];
    this.fpsT = 0; this.fpsN = 0; this.fps = 60;
    this.flashV = 0; this.centerT = 0; this.hitT = 0;
    this.plates = new Map(); this.dot = new Map();
    this.chatInput = null; this.resultsWin = null; this.menuWin = null;
    root.classList.add('hidden');
  }

  // ---------------------------------------------------------------- binding
  bind(b) {
    this.unbind();
    this.b = b; this.root.classList.remove('hidden');
    for (const x of [this.feedEl, this.chatEl, this.platesEl, this.numsEl]) x.replaceChildren();
    this.plates.clear(); this.nums = []; this.numPool = []; this.dot.clear();
    this._hpV = this._enV = this._effSig = null;
    const on = (ev, fn) => this.offs.push(b.on(ev, fn));
    on('feed', (it) => this.addFeed(it));
    on('center', (m) => this.center(m.text, m.color, m.dur));
    on('chat', (m) => this.addChat(m));
    on('damage', (t, d, src, wid, o) => this.onDamage(t, d, src, wid, o || {}));
    on('death', (t, killer) => { this.killer = killer && killer !== t ? killer : null; });
    on('kill', (v, k) => { if (k && k === b.player && v !== b.player) this.hitMark(true); });
    on('end', (res) => this.showResults(res));
    on('restart', () => { if (this.resultsWin) { this.resultsWin.close(); this.resultsWin = null; } });
    on('pause', (p) => this.pausedEl.classList.toggle('hidden', !p));
    this.buildTop();
    this.center(b.meta.name + ' — ' + MODE_RU[b.mode], '#e8f5c8', 3);
  }
  unbind() {
    for (const f of this.offs) f(); this.offs = [];
    this.closeChat(); if (this.resultsWin) { this.resultsWin.close(); this.resultsWin = null; } if (this.menuWin) { this.menuWin.close(); this.menuWin = null; }
    this.b = null; this.root.classList.add('hidden');
  }
  rel(t) { const b = this.b; return !t ? '' : t.isPlayer ? 'me' : b.isAlly(b.player, t) ? 'ally' : 'enemy'; }

  // ---------------------------------------------------------------- feed / centre / chat
  nameEl(t) {
    if (!t) return el('span');
    const b = this.b;
    const team = b && b.teamMode ? (t.team === 'red' ? ' tr' : ' tb') : '';
    return el('span', { class: 'nm ' + this.rel(t) + team }, el('span', { class: 'rank', html: rankIcon(t.rankIdx || 0, 15) }), t.name);
  }
  addFeed(it) {
    if (settings.get('pKillFeed') === false && it.kind === 'kill') return;
    let l;
    if (it.kind === 'kill') l = el('div', { class: 'l kill' + (it.who && it.who.isPlayer ? ' mine' : it.target && it.target.isPlayer ? ' me-dead' : '') },
      this.nameEl(it.who), el('span', { class: 'w' }, WEAPON_RU[it.weapon] || '✕'), this.nameEl(it.target));
    else l = el('div', { class: 'l' }, it.who ? this.nameEl(it.who) : null, el('span', { class: 'tx', style: { color: it.color || '' } }, ' ' + it.text + ' '), it.target ? this.nameEl(it.target) : null);
    l._t = performance.now();
    this.feedEl.append(l);
    while (this.feedEl.children.length > 7) this.feedEl.firstChild.remove();
  }
  center(text, color = '#e8f5c8', dur = 3) {
    this.centerEl.textContent = text; this.centerEl.style.color = color; this.centerEl.classList.add('on');
    this.centerT = dur;
  }
  addChat(m) {
    const line = el('div', { class: 'm' }, m.team ? el('span', { class: 't' }, '[команде] ') : null, this.nameEl(m.who), el('span', {}, ': ' + m.text));
    line._t = performance.now();
    this.chatEl.append(line);
    while (this.chatEl.children.length > 7) this.chatEl.firstChild.remove();
  }
  openChat(team) {
    const b = this.b; if (!b || this.chatInput) return;
    team = team && b.teamMode;
    const inp = el('input', { type: 'text', maxlength: '120' });
    const box = el('div', { class: 'chat-input' }, el('span', { class: 'lbl' }, team ? 'Команде:' : 'Всем:'), inp);
    this.root.append(box); this.chatInput = box;
    b.chatOpen = true; input.enabled = false; input.clear();
    if (document.pointerLockElement) input.exitLock();
    setTimeout(() => inp.focus(), 0);
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const t = inp.value.trim(); if (t) b.say(t, team); this.closeChat(); }
      else if (e.key === 'Escape') this.closeChat();
    });
    inp.addEventListener('blur', () => setTimeout(() => this.closeChat(), 50));
  }
  closeChat() {
    if (!this.chatInput) return;
    this.chatInput.remove(); this.chatInput = null;
    if (this.b) this.b.chatOpen = false;
    input.enabled = true; input.clear();
    this.app.focusGame && this.app.focusGame();
  }
  get chatOpen() { return !!this.chatInput; }

  // ---------------------------------------------------------------- top: score + time
  buildTop() {
    const b = this.b;
    this.timeV = el('b', { class: 'time' }); this.limV = el('span', { class: 'lim' });
    if (b.teamMode) {
      this.redV = el('b'); this.blueV = el('b');
      const ico = b.mode === 'CTF' ? 'flag' : 'skull';
      this.topEl.replaceChildren(el('div', { class: 'sc red' }, el('span', { html: icon(ico, 15) }), this.redV), el('div', { class: 'mid' }, this.timeV, this.limV), el('div', { class: 'sc blue' }, this.blueV, el('span', { html: icon(ico, 15) })));
    } else {
      this.placeV = el('b'); this.killsV = el('b');
      this.topEl.replaceChildren(el('div', { class: 'sc dm' }, el('span', { class: 'cap' }, 'Место'), this.placeV), el('div', { class: 'mid' }, this.timeV, this.limV), el('div', { class: 'sc dm' }, el('span', { class: 'cap' }, 'Убийства'), this.killsV));
    }
  }

  // ---------------------------------------------------------------- hits: damage numbers, hit marker, direction arcs
  onDamage(t, d, src, wid, o) {
    const b = this.b; if (!b) return;
    const p = b.player;
    if (t === p) {
      this.flashV = Math.min(1, this.flashV + d / Math.max(1, t.maxHp) * 2.6);
      if (src && src !== p && !o.dot) this.addDir(src);
      else if (src && src !== p && o.dot) this.addDir(src, 0.5);
      return;
    }
    if (src !== p) return;
    if (o.dot) {
      // flamethrower / freeze / isida: accumulate and show every 0.35 s
      let a = this.dot.get(t); if (!a) { a = { sum: 0, t: 0 }; this.dot.set(t, a); }
      a.sum += d; a.last = performance.now();
      if (!this._dotMark || performance.now() - this._dotMark > 180) { this._dotMark = performance.now(); this.hitMark(false, true); }
      return;
    }
    this.addNum(t, d, o.point);
    this.hitMark(false);
  }
  hitMark(kill, light) {
    if (settings.get('sHitSound') !== false && (kill || !light)) {
      const now = performance.now();
      if (kill || !this._hitSndAt || now - this._hitSndAt > 70) { this._hitSndAt = now; audio.play(kill ? 'killMark' : 'hitMark', { ui: true, vol: kill ? 0.75 : 0.5 }); }
    }
    if (settings.get('pHitMarkers') === false) return;
    this.hitT = kill ? 0.55 : light ? 0.12 : 0.28;
    this.hitEl.classList.toggle('kill', !!kill);
    this.hitEl.classList.add('on');
    this.hitEl.style.setProperty('--s', kill ? '1.35' : '1');
  }
  addNum(t, d, point) {
    if (settings.get('pDmgNumbers') === false) return;
    const now = performance.now();
    // merge hits on the same tank within 120 ms (railgun / twins bursts)
    const last = this.nums.find(n => n.t === t && now - n.born < 120);
    if (last) { last.v += d; last.e.textContent = String(Math.round(last.v)); last.born = now; if (t.hp <= 0.001) last.e.classList.add('kill'); else if (last.v >= t.maxHp * 0.25) last.e.classList.add('big'); return; }
    const e = this.numPool.pop() || el('div', { class: 'num' });
    e.textContent = String(Math.max(1, Math.round(d)));
    const big = d >= t.maxHp * 0.25;
    e.className = 'num' + (big ? ' big' : '') + (t.hp <= 0.001 ? ' kill' : '');
    this.numsEl.append(e);
    const pos = point ? point.clone() : t.centerWorld(new THREE.Vector3());
    pos.y += 0.8;
    this.nums.push({ t, e, pos, born: now, v: d, dx: (Math.random() - 0.5) * 30 });
    while (this.nums.length > 24) { const n = this.nums.shift(); n.e.remove(); this.numPool.push(n.e); }
  }
  addDir(src, k = 1) {
    let slot = this.dirs.find(d => d.src === src) || this.dirs.reduce((a, c) => (c.t < a.t ? c : a));
    slot.src = src; slot.t = Math.max(slot.t, 1.3 * k); slot.pos = src.root.position.clone();
  }
  flushDot() {
    const now = performance.now();
    for (const [t, a] of this.dot) {
      if (a.sum <= 0) { if (now - (a.last || 0) > 1000) this.dot.delete(t); continue; }
      if (!a.t || now - a.t > 350) { this.addNum(t, a.sum, null); a.sum = 0; a.t = now; }
    }
  }

  // ---------------------------------------------------------------- Tab statistics
  statsTable(rows, final) {
    const b = this.b, flags = b.mode === 'CTF';
    const th = (t, c) => el('th', { class: c || 'num' }, t);
    const pingOf = (t) => {
      if (!net.role) return '';
      if (t.netPeer === net.hostId) return 'хост';
      const ping = net.pingOf(t.netPeer);
      return t.netPeer ? (ping == null ? '…' : ping + ' мс') : 'бот';
    };
    const head = el('tr', {}, th('#'), th('Игрок', 'nm-c'), th('Пинг'), th('Убийства'), th('Смерти'), flags ? th('Флаги') : null, th('У/С'), th('Урон'), th('Очки'));
    const tr = rows.map((r, i) => {
      const t = r.t || r, st = t.stats || r;
      return el('tr', { class: (t.isPlayer ? 'me ' : '') + (t.team || '') }, el('td', { class: 'num' }, String(i + 1)),
        el('td', { class: 'nm-c' }, el('span', { class: 'rank', html: rankIcon(t.rankIdx || 0, 16) }), ' ', t.name),
        el('td', { class: 'num' }, pingOf(t)),
        el('td', { class: 'num' }, String(st.kills)), el('td', { class: 'num' }, String(st.deaths)), flags ? el('td', { class: 'num' }, String(st.flags || 0)) : null,
        el('td', { class: 'num' }, (st.deaths ? st.kills / st.deaths : st.kills).toFixed(2)), el('td', { class: 'num' }, fmtNum(st.damage || 0)), el('td', { class: 'num b' }, String(st.score)));
    });
    return el('table', { class: 'grid' }, head, ...tr);
  }
  renderStats() {
    const b = this.b;
    const sorted = b.tanks.filter(t => !t.left).slice().sort((x, y) => y.stats.score - x.stats.score || y.stats.kills - x.stats.kills);
    const title = el('div', { class: 'ttl' }, b.meta.name + ' · ' + MODE_RU[b.mode], el('span', { class: 'sp' }), b.timeLeft === null ? '' : fmtTime(b.timeLeft));
    let cols;
    if (b.teamMode) cols = el('div', { class: 'cols two' }, ...['red', 'blue'].map(tm => el('div', {}, el('h4', { class: tm }, (tm === 'red' ? 'Красные' : 'Синие') + ' — ' + b.score[tm]), this.statsTable(sorted.filter(t => t.team === tm), false))));
    else cols = el('div', { class: 'cols' }, this.statsTable(sorted, false));
    this.statsEl.replaceChildren(title, cols);
  }

  // ---------------------------------------------------------------- results (end of round)
  showResults(res) {
    const b = this.b; if (!b) return;
    if (this.app.mode !== 'battle') return;
    if (document.pointerLockElement) input.exitLock();
    let head;
    if (b.teamMode) head = el('div', { class: 'res-head ' + (res.winner || '') }, res.winner ? (res.winner === 'red' ? 'Победили красные' : 'Победили синие') : 'Ничья', el('span', { class: 'sc' }, res.score.red + ' : ' + res.score.blue));
    else head = el('div', { class: 'res-head' + (res.win ? ' win' : '') }, res.winner ? (res.win ? 'Вы победили!' : 'Победитель: ' + res.winner.name) : 'Раунд окончен');
    const me = res.me;
    const mine = me ? el('div', { class: 'res-me' }, 'Ваш результат: место ', el('b', {}, String(res.rows.indexOf(me) + 1)), ' · убийств ', el('b', {}, String(me.kills)), ' · смертей ', el('b', {}, String(me.deaths)), ' · урон ', el('b', {}, fmtNum(me.damage || 0)), ' · очки ', el('b', {}, String(me.score))) : null;
    let tables;
    if (b.teamMode) tables = el('div', { class: 'cols two' }, ...['red', 'blue'].map(tm => el('div', {}, el('h4', { class: tm }, tm === 'red' ? 'Красные' : 'Синие'), this.statsTable(res.rows.filter(r => r.team === tm), true))));
    else tables = this.statsTable(res.rows, true);
    this.cdEl = el('div', { class: 'hint' });
    this.resultsWin = openWindow({ title: 'Итоги боя — ' + b.meta.name, width: 'min(900px, 94vw)', closable: true, onClose: () => { this.resultsWin = null; },
      body: el('div', { class: 'results' }, head, mine, tables, this.cdEl),
      buttons: b.cfg.net ? [{ label: 'В комнату', cls: 'primary', onclick: () => this.app.network.returnLobby() }] :
        [{ label: 'Покинуть бой', cls: 'ghost', onclick: () => this.app.leaveBattle(true) }, { label: 'Следующий раунд', cls: 'primary', onclick: () => b.restartRound() }] });
  }

  // ---------------------------------------------------------------- battle menu (Esc)
  openMenu() {
    if (this.menuWin || !this.b) return;
    if (document.pointerLockElement) input.exitLock();
    const close = () => { if (this.menuWin) { this.menuWin.close(); this.menuWin = null; } };
    const btn = (label, cls, fn) => el('button', { class: 'btn wide ' + cls, onclick: () => { close(); fn(); } }, label);
    const b = this.b;
    input.clear();
    this.menuWin = openWindow({ title: b.cfg.net ? 'Бой продолжается' : 'Меню паузы', width: '340px', cls: 'menu-win', onClose: () => { this.menuWin = null; },
      body: el('div', { class: 'menu-list' },
        btn('Продолжить', 'primary', () => this.app.focusGame && this.app.focusGame()),
        btn('Настройки', '', () => this.app.openSettings()),
        btn('Управление', '', () => openHelp()),
        b.cfg.net ? btn('Техника (B)', '', () => openNetGarage(this.app)) : btn(b.paused ? 'Снять паузу' : 'Пауза', '', () => b.setPaused(!b.paused)),
        b.cfg.net ? btn('Открыть лобби', '', () => this.app.network.returnLobby()) : btn('Начать раунд заново', '', () => { b.restartRound(); this.app.focusGame && this.app.focusGame(); }),
         btn('Покинуть бой', 'danger', () => this.app.leaveBattle(true)),
         b.cfg.net ? el('p', { class: 'net-hint' }, 'Лобби открывается поверх боя. Выход из боя сохраняет комнату.') : null) });
  }

  // ---------------------------------------------------------------- per frame
  update(dt) {
    const b = this.b; if (!b || b.state === 'loading') return;
    const now = performance.now();
    const p = b.player;
    this.captureHint.classList.toggle('hidden', input.mouse.locked || anyWindowOpen() || this.chatOpen || this.app.mode !== 'battle');
    const controlText = b.turretLocked ? 'Башня зафиксирована · отпустите ПКМ' : b.tcam.focusAim ? 'Точное прицеливание · отпустите СКМ' : b.tcam.mouseStyle ? 'Мышь · V — управление 2011 · СКМ — прицел' : 'Управление 2011 · V — мышь';
    if (this.controlHint.textContent !== controlText) this.controlHint.textContent = controlText;
    // fps
    this.fpsT += dt; this.fpsN++;
    if (this.fpsT >= 0.5) { this.fps = this.fpsN / this.fpsT; this.fpsT = 0; this.fpsN = 0; }
    const showFps = settings.get('showFps');
    this.fpsEl.classList.toggle('hidden', !showFps);
    if (showFps) this.fpsEl.textContent = Math.round(this.fps) + ' FPS';
    if (!this.chatInput) {
      if (input.hit('chat')) this.openChat(false);
      else if (input.hit('teamChat') && b.teamMode) this.openChat(true);
      if (input.hit('debug')) this._dbg = !this._dbg;
    }
    const dbg = this._dbg || settings.get('dShowDebug');
    this.debugEl.classList.toggle('hidden', !dbg);
    // centre message / feed / chat fade
    if (this.centerT > 0) { this.centerT -= dt; if (this.centerT <= 0) this.centerEl.classList.remove('on'); }
    for (const l of this.feedEl.children) if (now - l._t > 9000) l.classList.add('old');
    for (const l of this.chatEl.children) if (now - l._t > 15000) l.classList.add('old');
    // damage flash
    this.flashV = Math.max(0, this.flashV - dt * 1.6);
    this.flash.style.opacity = (this.flashV * 0.9).toFixed(3);
    // top
    const tl = b.timeLeft; this.timeV.textContent = tl === null ? '∞' : fmtTime(tl);
    const L = b.cfg.scoreLimit | 0;
    if (b.teamMode) { this.redV.textContent = String(b.score.red); this.blueV.textContent = String(b.score.blue); this.limV.textContent = L ? 'до ' + L : ''; }
    else { this.placeV.textContent = b.playerPlace() + '/' + b.tanks.filter(t => !t.left).length; this.killsV.textContent = String(p.stats.kills) + (L ? '/' + L : ''); this.limV.textContent = ''; }
    this.updateStatus(p);
    // dead / respawn
    if (!p.alive && b.state === 'play') {
      const left = Math.max(0, Math.ceil(p.respawnAt - b.time));
      this.deadEl.classList.remove('hidden');
      const txt = (this.killer ? 'Вас уничтожил ' + this.killer.name : 'Танк уничтожен') + ' · возрождение через ' + left + ' с';
      if (this.deadEl.textContent !== txt) this.deadEl.textContent = txt;
    } else this.deadEl.classList.add('hidden');
    const hint = p.alive && p.ghost > 0 && b.time - p.spawnTime > 0.3 && b.state === 'play';
    if (hint !== this._hint) { this._hint = hint; this.hintEl.textContent = 'Начните движение или выстрелите, чтобы вступить в бой'; this.hintEl.classList.toggle('hidden', !hint); }
    // Shaft scope
    const w = p.weapon;
    const scoping = !!(w && w.scoping && p.alive);
    this.scopeEl.classList.toggle('hidden', !scoping);
    if (scoping) {
      this.scopeEl.querySelector('.chg i').style.width = (w.charge * 100).toFixed(1) + '%';
      const s = p.ts; const dmg = Math.round(lerp(s.aimDmg[0], s.aimDmg[1], w.charge));
      this.scopeEl.querySelector('.lbl').textContent = 'Прицельный выстрел: ' + dmg + ' урона' + (w.charge >= 1 ? ' (максимум)' : '');
    }
    // Tab statistics
    const tab = input.is('stats') && !this.resultsWin;
    this.statsEl.classList.toggle('hidden', !tab);
    if (tab && (!this._statsT || now - this._statsT > 300)) { this._statsT = now; this.renderStats(); }
    if (this.resultsWin && this.cdEl && b.state === 'end') this.cdEl.textContent = b.cfg.net ? 'Следующий бой начнёт хост. Комната и приглашение сохраняются.' : 'Следующий раунд начнётся через ' + Math.max(0, Math.ceil(b.restartAt - b.time)) + ' с';
    this.flushDot();
    this.updateAim(dt, scoping);
    this.updateNums(dt);
    this.updateDirs(dt);
    this.updatePlates(dt);
    if (dbg) this.updateDebug();
  }

  updateStatus(p) {
    const b = this.b;
    const hp = clamp(p.hp / p.maxHp, 0, 1);
    if (this._hpV !== hp) { this._hpV = hp; this.hpFill.style.width = (hp * 100).toFixed(1) + '%'; this.hpTxt.textContent = p.alive ? Math.ceil(p.hp) + ' / ' + p.maxHp : '—'; this.statusEl.classList.toggle('low', hp < 0.3 && p.alive); }
    const en = p.weapon ? clamp(p.weapon.energy(), 0, 1) : 1;
    if (this._enV !== en) { this._enV = en; this.enFill.style.width = (en * 100).toFixed(1) + '%'; }
    // effects
    const eff = [];
    for (const k of ['da', 'dd', 'nitro']) if (p.effects[k] > 0) eff.push(k + Math.ceil(p.effects[k]));
    if (p.flag) eff.push('flag');
    if (p.burn > 0.05) eff.push('burn'); if (p.freeze > 0.05) eff.push('freeze');
    const sig = eff.join('|');
    if (sig !== this._effSig) {
      this._effSig = sig;
      const items = [];
      for (const k of ['da', 'dd', 'nitro']) if (p.effects[k] > 0) items.push(el('div', { class: 'e ' + k }, el('span', { html: icon(k, 16) }), EFFECT_RU[k] + ' ' + Math.ceil(p.effects[k]) + ' с'));
      if (p.flag) items.push(el('div', { class: 'e flag' }, el('span', { html: icon('flag', 16) }), 'Флаг у вас — F бросить'));
      if (p.burn > 0.05) items.push(el('div', { class: 'e burn' }, 'Горит'));
      if (p.freeze > 0.05) items.push(el('div', { class: 'e freeze' }, 'Заморожен'));
      this.effEl.replaceChildren(...items);
    }
    // supplies (infinite, only cooldowns)
    const supOn = b.cfg.supplies === 'all';
    this.supsEl.classList.toggle('hidden', !supOn);
    if (supOn) for (const s of this.sups) {
      const cdUntil = p.supplyCd[s.id] || 0, total = s.id === 'mine' ? 30 : S.SUPPLY_COOLDOWN;
      const left = Math.max(0, cdUntil - b.time);
      const h = left > 0 ? clamp(left / total, 0, 1) * 100 : 0;
      if (s._h !== h) { s._h = h; s.cd.style.height = h + '%'; s.t.textContent = left > 0 ? String(Math.ceil(left)) : ''; }
      const active = (s.id === 'da' && p.effects.da > 0) || (s.id === 'dd' && p.effects.dd > 0) || (s.id === 'nitro' && p.effects.nitro > 0);
      s.e.classList.toggle('hidden', s.id === 'mine' && b.cfg.net?.lobby.mines === false);
      s.e.classList.toggle('act', active);
      s.e.classList.toggle('na', !p.alive || left > 0);
    }
  }

  // screen position of a world point inside the HUD root (null when behind the camera / off screen)
  toScreen(v, margin = 0.05) {
    const b = this.b, cam = b.cam;
    _v.copy(v).project(cam);
    if (_v.z > 1 || _v.z < -1 || Math.abs(_v.x) > 1 + margin || Math.abs(_v.y) > 1 + margin) return null;
    const r = this._rect;
    return { x: r.ox + (_v.x * 0.5 + 0.5) * r.w, y: r.oy + (-_v.y * 0.5 + 0.5) * r.h };
  }
  updateAim(dt, scoping) {
    const b = this.b, p = b.player, tc = b.tcam;
    const rect = this.app.R.canvas.getBoundingClientRect(), root = this.root.getBoundingClientRect();
    this._rect = { ox: rect.left - root.left, oy: rect.top - root.top, w: rect.width, h: rect.height };
    const active = p.alive && b.state === 'play' && tc.mode !== 'free' && tc.mode !== 'fixed' && tc.mode !== 'swoop' && !scoping;
    const mouse = tc.mouseStyle;
    // camera aim point (WoT): the projection of the point under the aim ray
    let cp = null;
    if (active && mouse && settings.get('pCrosshair') !== false && b.aimPoint) cp = this.toScreen(b.aimPoint, 0);
    const showCross = !!cp;
    this.crossEl.classList.toggle('hidden', !showCross);
    if (showCross) this.crossEl.style.transform = `translate(${cp.x.toFixed(1)}px,${cp.y.toFixed(1)}px)`;
    const sn = active && mouse && tc.sniper;
    this.snipeEl.classList.toggle('hidden', !sn);
    if (sn) { const z = '×' + ZOOMS[tc.zoomI]; if (this.snipeZ.textContent !== z) this.snipeZ.textContent = z; }
    // gun marker
    const gm = b.gunMarker;
    let sp = null;
    const showMark = active && gm && gm.point && (mouse || settings.get('pBarrelMark') !== false);
    if (showMark) sp = this.toScreen(gm.point, 0);
    this.markEl.classList.toggle('hidden', !sp);
    if (sp) {
      this.markEl.style.transform = `translate(${sp.x.toFixed(1)}px,${sp.y.toFixed(1)}px)`;
      const ally = gm.tank && !b.canDamage(p, gm.tank);
      const cls = (mouse ? 'wot' : 'kb') + (gm.tank ? (ally ? ' ally' : ' lock') : gm.blocked ? ' block' : '');
      if (cls !== this._mk) { this._mk = cls; this.markEl.className = 'gunmark ' + cls; }
      const en = p.weapon ? clamp(p.weapon.energy(), 0, 1) : 1;
      const q = Math.round(en * 100);
      if (q !== this._rlq) { this._rlq = q; this.markRl.setAttribute('stroke-dasharray', q + ' 100'); this.markEl.classList.toggle('ready', q >= 100); }
      const dt2 = mouse && gm.tank && gm.dist != null ? Math.round(gm.dist) + ' м' : '';
      if (dt2 !== this._mdist) { this._mdist = dt2; this.markDist.textContent = dt2; }
    }
    // hit marker sits on the crosshair (mouse) or on the gun marker (keyboard)
    if (this.hitT > 0) {
      this.hitT -= dt;
      const at = sp || cp;
      if (at && this.hitT > 0) this.hitEl.style.transform = `translate(${at.x.toFixed(1)}px,${at.y.toFixed(1)}px) scale(var(--s,1))`;
      if (this.hitT <= 0 || !at) this.hitEl.classList.remove('on');
    }
  }
  updateNums(dt) {
    const now = performance.now();
    for (let i = this.nums.length - 1; i >= 0; i--) {
      const n = this.nums[i], age = (now - n.born) / 1000;
      if (age > 1.15) { n.e.remove(); this.numPool.push(n.e); this.nums.splice(i, 1); continue; }
      const s = this.toScreen(n.pos, 0.2);
      if (!s) { n.e.style.opacity = '0'; continue; }
      const rise = 30 + age * 46, pop = age < 0.08 ? 1.35 - age * 4 : 1;
      n.e.style.transform = `translate(${(s.x + n.dx * age).toFixed(1)}px,${(s.y - rise).toFixed(1)}px) translate(-50%,-50%) scale(${pop.toFixed(2)})`;
      n.e.style.opacity = age > 0.75 ? ((1.15 - age) / 0.4).toFixed(2) : '1';
    }
  }
  updateDirs(dt) {
    const b = this.b, cam = b.cam;
    cam.getWorldDirection(_f); const yaw = Math.atan2(-_f.x, -_f.z);
    for (const d of this.dirs) {
      if (d.t <= 0) { if (d.e.style.opacity !== '0') d.e.style.opacity = '0'; continue; }
      d.t -= dt;
      const sp = d.src && d.src.alive ? d.src.root.position : d.pos;
      const dx = sp.x - cam.position.x, dz = sp.z - cam.position.z;
      const a = Math.atan2(-dx, -dz) - yaw; // 0 = ahead
      d.e.style.transform = `rotate(${(-a * 180 / Math.PI).toFixed(1)}deg)`;
      d.e.style.opacity = Math.min(1, d.t / 0.5).toFixed(2);
    }
  }

  updatePlates(dt) {
    const b = this.b, cam = b.cam;
    const showName = settings.get('pNameplates') !== false, showHp = settings.get('pHpBars') !== false;
    const showEffects = settings.get('pSupplyIcons') !== false;
    const seen = new Set();
    const scope = b.player.weapon && b.player.weapon.scoping;
    if (showName || showHp || showEffects) for (const t of b.tanks) {
      if (t.left || !t.alive || !t.root.visible) continue;
      if (t.isPlayer && (scope || b.tcam.sniper || !showEffects)) continue;
      _v.copy(t.root.position); _v.y += (t.height || 2.2) + 0.5;
      const d = cam.position.distanceTo(_v);
      const ally = b.isAlly(b.player, t);
      if (d > (ally ? 320 : 240)) continue;
      if (!ally && !b.camSees(t)) continue;
      const s = this.toScreen(_v, 0);
      if (!s) continue;
      let pl = this.plates.get(t); if (!pl) pl = this.makePlate(t);
      seen.add(t);
      const names = showName && !t.isPlayer, health = showHp && !t.isPlayer;
      if (pl.mode !== (names ? 1 : 0) + (health ? 2 : 0)) { pl.mode = (names ? 1 : 0) + (health ? 2 : 0); pl.n.style.display = names ? '' : 'none'; pl.h.style.display = health ? '' : 'none'; }
      const visibleEffects = showEffects && (t.isPlayer || b.camSees(t));
      for (const [id, node] of pl.effects) {
        const left = id === 'medkit' ? Math.max(0, (t.supplyCd.medkit || 0) - S.SUPPLY_COOLDOWN + 1.2 - b.time) : t.effects[id] || 0;
        node.classList.toggle('hidden', !visibleEffects || left <= 0);
        node.classList.toggle('expiring', id !== 'medkit' && left > 0 && left < 3);
        node.title = SUP_RU[id] + (id === 'medkit' ? '' : ' · ' + Math.ceil(left) + ' с');
      }
      const sc = clamp(1.15 - d / 260, 0.62, 1) * (scope ? 0.9 : 1);
      pl.e.style.display = '';
      pl.e.style.transform = `translate(${s.x.toFixed(1)}px,${(s.y - (t.isPlayer ? 28 : 0)).toFixed(1)}px) translate(-50%,-100%) scale(${sc.toFixed(2)})`;
      const hp = clamp(t.hp / t.maxHp, 0, 1);
      if (pl.hpV !== hp) { pl.hpV = hp; pl.hp.style.width = (hp * 100).toFixed(1) + '%'; }
      const rel = ally ? 'ally' : 'enemy';
      if (pl.rel !== rel) { pl.rel = rel; pl.e.className = 'plate ' + rel; }
      pl.e.style.opacity = t.ghost > 0 ? '0.55' : '1';
      const fl = !!t.flag; if (pl.flV !== fl) { pl.flV = fl; pl.fl.style.display = fl ? '' : 'none'; pl.fl.style.color = t.flag ? (t.flag.team === 'red' ? '#ff5a40' : '#4aa2ff') : ''; }
    }
    for (const [t, pl] of this.plates) {
      if (t.left || !b.tanks.includes(t)) { pl.e.remove(); this.plates.delete(t); }
      else if (!seen.has(t) && pl.e.style.display !== 'none') pl.e.style.display = 'none';
    }
  }
  makePlate(t) {
    const hp = el('i');
    const fl = el('span', { class: 'fl', html: icon('flag', 14), style: { display: 'none' } });
    const n = el('div', { class: 'n' }, fl, el('span', { class: 'rank', html: rankIcon(t.rankIdx || 0, 14) }), el('span', { class: 'nmx' }, t.name));
    const h = el('div', { class: 'h' }, hp);
    const effects = new Map(['medkit', 'da', 'dd', 'nitro'].map(id => [id, el('span', { class: 'plate-effect ' + id + ' hidden', html: icon(id, 18), 'aria-label': SUP_RU[id] })]));
    const e = el('div', { class: 'plate' }, el('div', { class: 'plate-effects' }, ...effects.values()), n, h);
    const pl = { e, n, h, hp, fl, effects, mode: -1 };
    this.platesEl.append(e); this.plates.set(t, pl);
    return pl;
  }
  updateDebug() {
    const b = this.b, r = this.app.R.r, p = b.player;
    const info = r.info;
    const gm = b.gunMarker;
    const lines = [
      'FPS ' + Math.round(this.fps) + '  рендер ' + this.app.R.qName + '  draw ' + info.render.calls + '  tris ' + fmtNum(info.render.triangles),
      'карта ' + b.meta.id + '  режим ' + b.mode + '  танков ' + b.tanks.length + '  время ' + fmtTime(b.elapsed),
      'игрок ' + (p.alive ? 'HP ' + Math.round(p.hp) + '/' + p.maxHp : 'уничтожен') + '  поз ' + p.root.position.toArray().map(v => v.toFixed(1)).join(', '),
      'скорость ' + (p.body ? Math.hypot(p.body.linvel().x, p.body.linvel().z).toFixed(1) : '0') + ' м/с  камера ' + b.tcam.mode + (b.tcam.sniper ? ' (снайпер ×' + [2, 4, 8][b.tcam.zoomI] + ')' : ''),
      'прицел ' + (gm ? (gm.tank ? 'цель ' + gm.tank.name : gm.blocked ? 'упор' : 'нет цели') + (p.weapon && p.weapon.lock ? ' · последний выстрел доведён' : '') : '—') + '  ствол ' + ((p.gunPitch || 0) * 57.3).toFixed(1) + '° (нужно ' + ((b.aimPrefer || 0) * 57.3).toFixed(1) + '°)',
      'отладка: ' + ['dGod', 'dOneShot', 'dNoReload'].filter(k => settings.get(k)).map(k => ({ dGod: 'бессмертие', dOneShot: 'убийство с выстрела', dNoReload: 'без перезарядки' })[k]).join(', '),
      'боты: ' + b.bots.slice(0, 6).map(x => x.t.name + ':' + (x.state || x.role || '')).join('  '),
    ];
    this.debugEl.textContent = lines.join('\n');
  }
}
