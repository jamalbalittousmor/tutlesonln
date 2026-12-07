// «Ангар» (v3 sandbox): the tank on the turntable fills the screen; on the left — turrets / hulls / paints,
// on the right — the selected item with M0–M3, description and stats. Everything is open: a click equips.
import { el, clamp } from '../core/util.js';
import { getManifest, getJSON, ORIG } from '../core/assets.js';
import * as S from '../data/stats.js';
import { Hangar } from '../gfx/hangar.js';
import { Thumbs } from '../gfx/thumbs.js';
import { audio } from '../core/audio.js';
import { WEAPON_RU } from './hud.js';

const SPECIAL_DESC = {
  smoky_xt: 'Особая версия Смоки с удлинённым стволом и усиленным казёнником: урон как у Грома M3, перезарядка быстрее обычного Смоки M3.',
  pumpkin: 'Праздничная пушка к Хэллоуину: Смоки M3 в виде светящейся тыквы.',
  snowman: 'Новогодняя пушка: Смоки M3 в виде снеговика с ведром на голове.',
};
function rangeText(ts) {
  if (!ts) return null;
  if (!ts.range) return ts.kind === 'rail' || ts.kind === 'shaft' ? 'без ограничений' : null;
  const [a, b, m] = ts.range;
  if (m > 0 && m < 1) return a + '–' + b + ' м, дальше ' + Math.round(m * 100) + '% урона';
  return 'до ' + b + ' м';
}
const avg = (d) => (Array.isArray(d) ? (d[0] + d[1]) / 2 : d);
const fmtD = (d) => (Array.isArray(d) ? d[0] + '–' + d[1] : d);
function turretRows(id, s) {
  const base = S.turretKey(id), rows = [];
  if (s.dps != null) rows.push(['dps', 'Урон в секунду', s.dps, s.dps]);
  if (s.heal != null) rows.push(['heal', 'Лечение в секунду', s.heal, s.heal]);
  if (s.dmg) rows.push(['dmg', base === 'shaft' ? 'Урон без прицела' : 'Урон', avg(s.dmg), fmtD(s.dmg)]);
  if (s.aimDmg) rows.push(['aim', 'Урон в прицеле', avg(s.aimDmg), fmtD(s.aimDmg)]);
  if (s.fullCharge) rows.push(['fc', 'Зарядка прицела, с', -s.fullCharge, s.fullCharge]);
  if (s.charge) rows.push(['chg', 'Задержка выстрела, с', -s.charge, s.charge]);
  if (s.dps != null) rows.push(['fuel', 'Запас огня, с', s.fuel, s.fuel], ['rl', 'Перезарядка бака, с', -s.reload, s.reload]);
  else if (s.shots) rows.push(['rl', 'Перезарядка, с', -s.reload, s.reload], ['shots', 'Зарядов', s.shots, s.shots]);
  else rows.push(['rl', 'Перезарядка, с', -s.reload, s.reload]);
  if (s.freeze != null) rows.push(['frz', 'Заморозка', -s.freeze, s.freeze]);
  rows.push(['rot', 'Поворот башни, °/с', s.rot, Math.round(s.rot)]);
  return rows;
}
const hullRows = (s) => [['hp', 'Прочность', s.hp, s.hp], ['spd', 'Скорость, м/с', s.speed, s.speed], ['turn', 'Поворот, °/с', s.turn, s.turn], ['mass', 'Масса, кг', s.mass, s.mass]];
const RANGES = {};
function rangeOf(kind, key) {
  const k = kind + key; if (RANGES[k]) return RANGES[k];
  const vals = [];
  if (kind === 'hulls') for (const id of S.HULLS) for (let m = 0; m < 4; m++) for (const r of hullRows(S.STATS.hulls[id][m])) if (r[0] === key) vals.push(r[2]);
  if (kind === 'turrets') for (const id of S.TURRETS) for (let m = 0; m < 4; m++) for (const r of turretRows(id, S.turret(id, m))) if (r[0] === key) vals.push(r[2]);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return (RANGES[k] = [lo - (hi - lo) * 0.12, hi]);
}
const frac = (kind, key, v) => { const [lo, hi] = rangeOf(kind, key); return hi > lo ? clamp((v - lo) / (hi - lo), 0.03, 1) : 1; };

export class HangarScreen {
  constructor(app, root) {
    this.app = app; this.man = getManifest();
    this.visible = false; this.tab = 'turrets';
    this.texts = { hulls: {}, turrets: {}, paints: {}, supplies: {} };
    getJSON('texts.json').then(t => { if (t) { this.texts = t; if (this.visible) this.renderInfo(); } }).catch(() => {});
    this.view = el('div', { class: 'view3d' });
    this.loadEl = el('div', { class: 'h-load' }, 'Загрузка ангара…');
    this.listEl = el('div', { class: 'h-list' });
    this.tabsEl = el('div', { class: 'tabs' }, ...[['turrets', 'Пушки'], ['hulls', 'Корпуса'], ['paints', 'Краски']].map(([k, t]) => el('button', { class: 'tab', 'data-k': k, onclick: () => { this.tab = k; this.renderList(); this.renderInfo(); } }, t)));
    this.infoEl = el('div', { class: 'h-info card' });
    this.sumEl = el('div', { class: 'h-sum' });
    this.root = el('div', { id: 'hangar', class: 'screen hidden' }, this.view, this.loadEl,
      el('div', { class: 'h-left card' }, this.tabsEl, this.listEl), this.infoEl,
      el('div', { class: 'h-bottom' }, this.sumEl, el('button', { class: 'btn primary xl', onclick: () => app.goPlay() }, 'К выбору боя')),
      el('div', { class: 'h-hint' }, 'Вращайте танк мышью · колесо — приближение · двойной клик — сброс'));
    root.append(this.root);
    this.offP = app.profile.on('change', () => { if (this.visible) this.refreshSoon(); });
  }
  get P() { return this.app.profile; }
  get E() { return this.P.equipped; }

  show() {
    this.visible = true; this.root.classList.remove('hidden');
    this.ensure3D();
    if (this.thumbs) this.thumbs.setPaused(false);
    this.refresh();
  }
  hide() { this.visible = false; this.root.classList.add('hidden'); if (this.thumbs) this.thumbs.setPaused(true); }
  ensure3D() {
    if (this.initP) return this.initP;
    const R = this.app.R;
    this.h = new Hangar(R, this.view);
    if (!this.thumbs) this.thumbs = new Thumbs(R.r, this.man);
    this.loadEl.textContent = 'Загрузка ангара…'; this.loadEl.classList.remove('hidden');
    const h = this.h;
    this.initP = h.init(R.qName).then(() => {
      if (h !== this.h || h.disposed) return;
      this.loadEl.classList.add('hidden'); this.updatePreview(); this.renderList();
    }).catch(e => { if (h !== this.h || h.disposed) return; console.error(e); this.loadEl.textContent = 'Не удалось загрузить ангар: ' + e.message; });
    return this.initP;
  }
  rebuild3D() { if (!this.h) return; this.h.dispose(); this.h = null; this.initP = null; if (this.visible) this.ensure3D(); }
  frame(dt) {
    if (!this.visible) return;
    const ok = !!(this.h && this.h.ready), cv = this.app.canvas, vis = ok ? 'visible' : 'hidden';
    if (cv.style.visibility !== vis) cv.style.visibility = vis;
    if (ok) this.h.frame(dt);
  }
  refreshSoon() { if (this._rq) return; this._rq = requestAnimationFrame(() => { this._rq = 0; this.refresh(); }); }
  refresh() { this.renderList(); this.renderInfo(); this.updatePreview(); }

  // ---------------------------------------------------------------- items
  paint(id) { return this.man.paints.find(p => p.id === id) || this.man.holidayPaints.find(p => p.id === id); }
  items() {
    if (this.tab === 'hulls') return S.HULLS.map(id => ({ kind: 'hulls', id }));
    if (this.tab === 'turrets') return [...S.TURRETS.map(id => ({ kind: 'turrets', id })), ...this.man.specialTurrets.map(s => ({ kind: 'specials', id: s.id }))];
    return [...this.man.paints.map(p => ({ kind: 'paints', id: p.id })), ...this.man.holidayPaints.map(p => ({ kind: 'paints', id: p.id, holiday: true }))];
  }
  isOn(it) {
    const e = this.E;
    if (it.kind === 'hulls') return e.hull === it.id;
    if (it.kind === 'turrets') return e.turret === it.id && !e.skin;
    if (it.kind === 'specials') return e.skin === it.id;
    return e.paint === it.id;
  }
  modOf(it) { return it.kind === 'hulls' ? this.E.hullMod : it.kind === 'turrets' ? this.E.turretMod : 3; }
  renderList() {
    for (const b of this.tabsEl.children) b.classList.toggle('on', b.dataset.k === this.tab);
    const its = this.items();
    if (!this.sel || (this.tab === 'paints') !== (this.sel.kind === 'paints') || (this.tab === 'hulls') !== (this.sel.kind === 'hulls')) this.sel = its.find(i => this.isOn(i)) || its[0];
    const paints = this.tab === 'paints';
    this.listEl.className = 'h-list' + (paints ? ' paints' : '');
    this.listEl.replaceChildren(...its.map(it => {
      const on = this.isOn(it), sel = this.sel && this.sel.kind === it.kind && this.sel.id === it.id;
      if (paints) {
        const p = this.paint(it.id);
        return el('button', { class: 'pt' + (on ? ' on' : '') + (sel ? ' sel' : ''), title: p ? p.name : it.id, onclick: () => this.pick(it) }, el('div', { class: 'sw', style: { backgroundImage: p ? `url("${ORIG}${p.file}")` : 'none' } }), el('span', {}, p ? p.name : it.id));
      }
      const th = el('div', { class: 'th' });
      this.fillThumb(th, it);
      return el('button', { class: 'it' + (on ? ' on' : '') + (sel ? ' sel' : ''), onclick: () => this.pick(it) }, th,
        el('div', { class: 'tx' }, el('b', {}, S.NAMES[it.id]), el('span', {}, it.kind === 'specials' ? 'особая' : on ? 'M' + this.modOf(it) + ' · установлена' : it.kind === 'hulls' ? 'корпус' : WEAPON_RU[it.id] ? 'пушка' : '')));
    }));
  }
  fillThumb(th, it) {
    if (!this.thumbs) return;
    const img = el('img', { alt: '', draggable: 'false' }); th.append(img);
    const mod = this.isOn(it) ? this.modOf(it) : (it.kind === 'hulls' ? this.E.hullMod : this.E.turretMod);
    const p = it.kind === 'hulls' ? this.thumbs.hull(it.id, mod, 120, 72) : this.thumbs.turret(it.id, it.kind === 'specials' ? 3 : mod, 120, 72);
    p.then(u => { if (u) img.src = u; });
  }
  // a click on an item equips it right away (sandbox: everything is open)
  pick(it) {
    this.sel = it;
    const P = this.P;
    if (it.kind === 'hulls') P.equip('hull', it.id);
    else if (it.kind === 'turrets') P.equip('turret', it.id);
    else if (it.kind === 'specials') P.equip('skin', it.id);
    else P.equip('paint', it.id);
    audio.play('click', { ui: true, vol: 0.5 });
  }
  setMod(kind, m) { this.P.equip(kind === 'hulls' ? 'hullMod' : 'turretMod', m); audio.play('click', { ui: true, vol: 0.5 }); }

  // ---------------------------------------------------------------- info card
  renderInfo() {
    const it = this.sel; if (!it) { this.infoEl.replaceChildren(); return; }
    const T = this.texts;
    const body = [];
    if (it.kind === 'paints') {
      const p = this.paint(it.id);
      const st = p ? S.PAINT_STATS.get(p.name) : null;
      body.push(el('h2', {}, p ? p.name : it.id), el('div', { class: 'sw big', style: { backgroundImage: p ? `url("${ORIG}${p.file}")` : 'none' } }));
      const prot = Object.entries((st && st.prot) || {});
      body.push(el('div', { class: 'sub-h' }, prot.length ? 'Защита от оружия' : 'Без защиты от оружия'));
      if (prot.length) body.push(el('div', { class: 'prot' }, ...prot.map(([w, v]) => el('span', {}, (WEAPON_RU[w] || w) + ' −' + v + '%'))));
      const d = (p && T.paints[p.name]) || (/^h_/.test(it.id) ? 'Праздничная краска из коллекции 2010–2012 годов.' : '');
      if (d) body.push(el('p', { class: 'desc' }, d));
    } else {
      const mod = it.kind === 'specials' ? 3 : this.modOf(it);
      const isTur = it.kind !== 'hulls';
      body.push(el('h2', {}, S.NAMES[it.id] + (it.kind === 'specials' ? '' : ' M' + mod)));
      if (it.kind !== 'specials') {
        const on = this.isOn(it);
        body.push(el('div', { class: 'seg mods' }, ...[0, 1, 2, 3].map(m => el('button', { class: m === mod ? 'on' : '', onclick: () => { if (!on) this.pick(it); this.setMod(it.kind, m); } }, 'M' + m))));
      }
      const rows = isTur ? turretRows(it.id, S.turret(it.id, mod)) : hullRows(S.STATS.hulls[it.id][mod]);
      const kind = isTur ? 'turrets' : 'hulls';
      body.push(el('div', { class: 'stats' }, ...rows.map(r => el('div', { class: 'statrow' }, el('span', { class: 'k' }, r[1]),
        el('div', { class: 'bar' }, el('i', { style: { width: (frac(kind, r[0], r[2]) * 100).toFixed(1) + '%' } })), el('span', { class: 'v' }, String(r[3]))))));
      const rng = isTur ? rangeText(S.turret(it.id, mod)) : null;
      if (rng) body.push(el('div', { class: 'statrow txt' }, el('span', { class: 'k' }, 'Дальность'), el('span', { class: 'v2' }, rng)));
      const d = it.kind === 'hulls' ? T.hulls[it.id] : it.kind === 'turrets' ? T.turrets[it.id] : SPECIAL_DESC[it.id];
      if (d) body.push(el('p', { class: 'desc' }, d));
    }
    this.infoEl.replaceChildren(...body);
  }
  updatePreview() {
    const L = this.P.loadout();
    const tn = L.skin ? S.NAMES[L.skin] : S.NAMES[L.turret] + ' M' + L.turretMod;
    const paint = this.paint(L.paint);
    const hs = S.hull(L.hull, L.hullMod), ts = S.turret(L.skin || L.turret, L.turretMod);
    const dmg = ts.dps != null ? ts.dps + '/с' : fmtD(ts.dmg);
    this.sumEl.replaceChildren(el('div', { class: 'tn' }, tn + ' · ' + S.NAMES[L.hull] + ' M' + L.hullMod, el('span', {}, paint ? paint.name : '')),
      el('div', { class: 'kv' }, ...[['Прочность', hs.hp], ['Скорость', hs.speed + ' м/с'], [ts.heal ? 'Урон / лечение' : 'Урон', dmg + (ts.heal ? ' / ' + ts.heal + '/с' : '')], ['Перезарядка', ts.reload + ' с']]
        .map(([k, v]) => el('span', {}, el('i', {}, k), el('b', {}, String(v))))));
    if (this.h && this.h.ready) this.h.setTank(this.man, L).catch(e => console.warn('hangar tank', e));
  }
  dispose() { this.offP && this.offP(); this.h && this.h.dispose(); this.h = null; this.initP = null; }
}
