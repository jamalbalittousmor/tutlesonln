// «Бой» (v3): pick a map from the grid (search, filters, previews) and set up an offline battle with bots:
// mode, bots count / skill / equipment, team, limits, supplies, sky, gravity. The last setup is remembered.
import { el, clamp, pick } from '../core/util.js';
import { ORIG } from '../core/assets.js';
import { settings } from '../core/settings.js';
import { MODE_RU } from '../game/battle.js';
import { audio } from '../core/audio.js';
import { icon } from './icons.js';
import { TOD_LIST, TOD_KEYS, todPreset, normTod, todIsDefault } from '../gfx/tod.js';

const FILTERS = [['all', 'Все'], ['summer', 'Лето'], ['winter', 'Зима'], ['ctf', 'С флагами'], ['small', 'Маленькие'], ['big', 'Большие'], ['test', 'Тестовые'], ['misc', 'Прочие']];
const DEF = { name: 'Сандал', variant: 'summer', mode: 'TDM', bots: 7, botLevel: 'normal', botTier: 'mine', team: 'auto', time: 15, limit: 0, supplies: 'all', sky: 'auto', space: false, ff: false, tod: { preset: 'map' } };
const LIMITS = { DM: [0, 10, 20, 30, 50], TDM: [0, 20, 50, 100], CTF: [0, 3, 5, 7, 10] };
const area = (m) => m.size[0] * m.size[1];

export class PlayScreen {
  constructor(app, root) {
    this.app = app; this.man = app.man;
    // one card per map name; summer / winter versions are variants of the same card
    const groups = new Map();
    for (const m of this.man.maps.filter(x => x.ok)) {
      const key = m.cat === 'summer' || m.cat === 'winter' ? 'sw:' + m.name : m.cat + ':' + m.id;
      let g = groups.get(key);
      if (!g) { g = { key, name: m.name, cat: m.cat === 'winter' ? 'summer' : m.cat, catName: m.catName, v: {} }; groups.set(key, g); }
      g.v[m.cat === 'winter' ? 'winter' : m.cat === 'summer' ? 'summer' : 'main'] = m;
    }
    this.groups = [...groups.values()].sort((a, b) => (a.cat === 'summer' ? 0 : 1) - (b.cat === 'summer' ? 0 : 1) || a.name.localeCompare(b.name, 'ru'));
    this.st = { ...DEF, ...(settings.get('lastBattle') || {}) };
    this.st.tod = normTod(this.st.tod); this.todOpen = false;
    this.filter = 'all'; this.q = '';
    this.sel = this.groups.find(g => g.name === this.st.name) || this.groups.find(g => g.name === 'Сандал') || this.groups[0];
    // «Сброс» in settings emits '*'; without this the next panel save would
    // write the old setup back over the reset defaults.
    settings.on('change', (key) => {
      if (key !== '*') return;
      const saved = settings.get('lastBattle') || {};
      this.st = { ...DEF, ...saved }; this.st.tod = normTod(this.st.tod);
      this.sel = this.groups.find(g => g.name === this.st.name) || this.sel;
      for (const c of this.grid.children) c.classList.toggle('sel', c._g === this.sel);
      if (!this.root.classList.contains('hidden')) this.renderPanel();
    });
    this.build(root);
  }
  meta(g = this.sel, variant = this.st.variant) { return g.v[variant] || g.v.summer || g.v.winter || g.v.main; }

  build(root) {
    this.search = el('input', { type: 'search', class: 'inp', placeholder: 'Поиск карты…', oninput: (e) => { this.q = e.target.value.trim().toLowerCase(); this.renderGrid(); } });
    this.search.addEventListener('keydown', (e) => e.stopPropagation());
    this.chips = el('div', { class: 'chips' }, ...FILTERS.map(([k, t]) => el('button', { class: 'chip' + (k === this.filter ? ' on' : ''), 'data-k': k, onclick: () => { this.filter = k; for (const c of this.chips.children) c.classList.toggle('on', c.dataset.k === k); this.renderGrid(); } }, t)));
    this.count = el('span', { class: 'cnt' });
    this.grid = el('div', { class: 'map-grid' });
    this.panel = el('div', { class: 'setup' });
    this.root = el('div', { id: 'play', class: 'screen hidden' },
      el('div', { class: 'maps card' }, el('div', { class: 'maps-head' }, el('h2', {}, 'Карты', this.count), this.search, el('button', { class: 'btn', title: 'Случайная карта', onclick: () => this.random() }, el('span', { html: icon('play', 12) }), 'Случайная')), this.chips, this.grid),
      this.panel);
    root.append(this.root);
  }
  show() { this.root.classList.remove('hidden'); if (!this._built) { this._built = true; this.renderGrid(); } this.renderPanel(); }
  hide() { this.root.classList.add('hidden'); }
  update() {}

  match(g) {
    const f = this.filter, m = this.meta(g, g.v.summer ? 'summer' : g.v.winter ? 'winter' : 'main');
    if (this.q && !g.name.toLowerCase().includes(this.q)) return false;
    if (f === 'all') return g.cat === 'summer';
    if (f === 'summer') return !!g.v.summer;
    if (f === 'winter') return !!g.v.winter;
    if (f === 'ctf') return g.cat === 'summer' && Object.values(g.v).some(x => x.modes.includes('CTF'));
    if (f === 'small') return g.cat === 'summer' && area(m) < 140 * 140;
    if (f === 'big') return g.cat === 'summer' && area(m) >= 260 * 260;
    return g.cat === f;
  }
  renderGrid() {
    const list = this.groups.filter(g => this.match(g));
    this.count.textContent = ' ' + list.length;
    const variant = this.filter === 'winter' ? 'winter' : null;
    this.grid.replaceChildren(...list.map(g => {
      const m = variant && g.v.winter ? g.v.winter : (g === this.sel ? this.meta(g) : this.meta(g, g.v.summer ? 'summer' : g.v.winter ? 'winter' : 'main'));
      const modes = [...new Set(Object.values(g.v).flatMap(x => x.modes))];
      const card = el('button', { class: 'map-card' + (g === this.sel ? ' sel' : ''), onclick: () => this.select(g, variant), ondblclick: () => { this.select(g, variant); this.start(); } },
        el('div', { class: 'pv' }, m.preview ? el('img', { src: ORIG + m.preview, loading: 'lazy', alt: '', draggable: 'false' }) : null,
          el('div', { class: 'badges' }, ...modes.map(x => el('span', { class: 'b ' + x.toLowerCase() }, x)), g.v.winter && g.v.summer ? el('span', { class: 'b ws', title: 'Есть зимний вариант' }, '❄') : null)),
        el('div', { class: 'nm' }, g.name), el('div', { class: 'sub' }, m.size[0] + '×' + m.size[1] + ' м' + (m.players ? ' · до ' + m.players : '')));
      card._g = g;
      return card;
    }));
  }
  select(g, variant) {
    audio.play('click', { ui: true, vol: 0.4 });
    this.sel = g;
    if (variant && g.v[variant]) this.st.variant = variant;
    if (!g.v[this.st.variant]) this.st.variant = g.v.summer ? 'summer' : g.v.winter ? 'winter' : 'main';
    const m = this.meta();
    if (!m.modes.includes(this.st.mode)) this.st.mode = m.modes.includes('TDM') ? 'TDM' : m.modes[0];
    for (const c of this.grid.children) c.classList.toggle('sel', c._g === g);
    this.renderPanel();
  }
  random() {
    const list = this.groups.filter(g => this.match(g));
    if (!list.length) return;
    const g = pick(list); this.select(g);
    const c = [...this.grid.children].find(x => x._g === g); if (c) c.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  renderPanel() {
    const scroll = this.panel.querySelector('.opts')?.scrollTop || 0;
    const active = document.activeElement;
    const hadPanelFocus = this.panel.contains(active);
    const focusKey = hadPanelFocus ? active.dataset.focus : null;
    const g = this.sel, st = this.st; if (!g) return;
    const m = this.meta();
    const maxBots = clamp((m.players || 16) - 1 + 4, 3, 31);
    st.bots = clamp(st.bots, 0, maxBots);
    const seg = (key, opts, onSet, setter) => el('div', { class: 'seg' }, ...opts.map(([v, t, dis]) => el('button', {
      'data-focus': `${key}:${v}`,
      class: String(key === 'tod-preset' ? st.tod.preset : st[key]) === String(v) ? 'on' : '',
      disabled: !!dis, onclick: () => { if (setter) setter(v); else st[key] = v; onSet && onSet(v); this.renderPanel(); },
    }, t)));
    const row = (label, ctl) => el('div', { class: 'prow' }, el('label', {}, label), ctl);
    const variants = [['summer', 'Лето', !g.v.summer], ['winter', 'Зима', !g.v.winter]];
    const prev = st.space && m.previewSpace ? m.previewSpace : m.preview;
    const botsOut = el('b', {}, String(st.bots));
    const bots = el('input', { type: 'range', 'data-focus': 'bots', min: 0, max: maxBots, step: 1, value: st.bots, oninput: (e) => { st.bots = +e.target.value; botsOut.textContent = String(st.bots); }, onchange: () => this.save() });
    const team = st.mode !== 'DM';
    const lim = LIMITS[st.mode];
    if (!lim.includes(st.limit)) st.limit = 0;
    const skies = [['auto', 'Как на карте'], ['proc', 'Процедурное (по времени суток)'], ...(this.man.skies || []).map(s => [s.id, s.name])];
    const skySel = el('select', { class: 'inp', 'data-focus': 'sky', onchange: (e) => { st.sky = e.target.value; this.save(); } }, ...skies.map(([v, t]) => el('option', { value: v, selected: v === st.sky }, t)));
    this.panel.replaceChildren(el('div', { class: 'card setup-in' },
      el('div', { class: 'big-pv', style: { backgroundImage: prev ? `url("${ORIG}${prev}")` : 'none' } }, el('div', { class: 'cap' }, el('h2', {}, g.name), el('span', {}, (g.v.main ? g.catName + ' · ' : '') + m.size[0] + '×' + m.size[1] + ' м · точек появления: ' + m.spawns))),
      el('div', { class: 'opts', tabindex: -1 },
        g.v.main ? null : row('Вариант', seg('variant', variants, () => { const mm = this.meta(); if (!mm.modes.includes(st.mode)) st.mode = mm.modes.includes('TDM') ? 'TDM' : mm.modes[0]; this.renderGrid(); })),
        row('Режим', seg('mode', ['DM', 'TDM', 'CTF'].map(x => [x, MODE_RU[x], !m.modes.includes(x)]))),
        row('Боты', el('div', { class: 'slider' }, bots, botsOut)),
        row('Уровень ботов', seg('botLevel', [['easy', 'новички'], ['normal', 'обычные'], ['hard', 'опытные']])),
        row('Техника ботов', seg('botTier', [['mine', 'как у меня'], [0, 'M0'], [1, 'M1'], [2, 'M2'], [3, 'M3'], ['mixed', 'разная']])),
        team ? row('Моя команда', seg('team', [['auto', 'авто'], ['red', 'красные'], ['blue', 'синие']])) : null,
        row('Время', seg('time', [[0, '∞'], [5, '5'], [10, '10'], [15, '15'], [20, '20'], [30, '30 мин']])),
        row(st.mode === 'CTF' ? 'Лимит флагов' : 'Лимит убийств', seg('limit', lim.map(x => [x, x ? String(x) : 'нет']))),
        row('Припасы', seg('supplies', [['all', 'припасы + бонусы'], ['bonuses', 'только бонусы'], ['none', 'ничего']])),
        row('Время суток', seg('tod-preset', TOD_LIST.map(([v, t]) => [v, t]), null, (v) => { st.tod = todPreset(v); if (st.sky === 'auto' || st.sky === 'proc') st.sky = st.tod.sky; })),
        this.todPanel(),
        row('Небо', skySel),
        el('div', { class: 'prow' }, el('label', {}, 'Особое'), el('div', { class: 'checks' },
          el('label', { class: 'chk' }, el('input', { type: 'checkbox', 'data-focus': 'space', checked: !!st.space, onchange: (e) => { st.space = e.target.checked; this.renderPanel(); } }), 'Космос (низкая гравитация)'),
          team ? el('label', { class: 'chk' }, el('input', { type: 'checkbox', 'data-focus': 'ff', checked: !!st.ff, onchange: (e) => { st.ff = e.target.checked; this.save(); } }), 'Огонь по своим') : null))),
      el('div', { class: 'go' }, el('button', { class: 'btn primary xl', 'data-focus': 'start', onclick: () => this.start() }, 'В бой'))));
    this.save();
    const opts = this.panel.querySelector('.opts');
    opts.scrollTop = scroll;
    if (hadPanelFocus) {
      const target = focusKey ? this.panel.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`) : null;
      target?.focus({ preventScroll: true });
      // The control may be gone, disabled (Reset), or hidden in closed details.
      if (document.activeElement !== target) opts.focus({ preventScroll: true });
    }
  }
  // v4: fine time-of-day sliders (collapsible)
  todPanel() {
    const t = this.st.tod;
    const pct = (x) => Math.round(x * 100) + '%';
    const rng = (key, label, min, max, step, fmt) => {
      const out = el('b', {}, fmt(t[key]));
      return el('div', { class: 'prow' }, el('label', {}, label), el('div', { class: 'slider' },
        el('input', { type: 'range', 'data-focus': `tod:${key}`, min, max, step, value: t[key], oninput: (e) => { t[key] = +e.target.value; out.textContent = fmt(t[key]); }, onchange: () => {
          this.save(); const summary = this.panel.querySelector('details.tod summary');
          if (summary) summary.textContent = 'Тонкая настройка освещения' + (!todIsDefault(t) ? ' · изменено' : '');
          const reset = this.panel.querySelector('.tod-act button'); if (reset) reset.disabled = todIsDefault(t);
        } }), out));
    };
    const custom = !todIsDefault(t);
    const d = el('details', { class: 'tod', open: this.todOpen, ontoggle: (e) => { this.todOpen = e.target.open; } },
      el('summary', { 'data-focus': 'tod-summary' }, 'Тонкая настройка освещения' + (custom ? ' · изменено' : '')),
      rng('elev', t.preset === 'night' ? 'Высота луны' : 'Высота солнца', 2, 88, 1, (x) => Math.round(x) + '°'),
      rng('az', t.preset === 'night' ? 'Поворот луны' : 'Поворот солнца', -180, 180, 5, (x) => Math.abs(x) < 0.5 ? 'по небу' : (x > 0 ? '+' : '') + Math.round(x) + '°'),
      rng('sun', t.preset === 'night' ? 'Яркость луны' : 'Яркость солнца', 0, 2, 0.05, pct),
      rng('amb', 'Рассеянный свет', 0, 2, 0.05, pct),
      rng('fog', 'Дымка', 0, 3, 0.1, (x) => x < 0.05 ? 'нет' : pct(x)),
      rng('tint', 'Оттенок', -1, 1, 0.05, (x) => Math.abs(x) < 0.025 ? 'нейтральный' : (x > 0 ? 'теплее ' : 'холоднее ') + Math.round(Math.abs(x) * 100) + '%'),
      el('div', { class: 'tod-act' }, el('button', { class: 'btn sm', 'data-focus': 'tod-reset', disabled: !custom, onclick: () => { this.st.tod = todPreset(t.preset); this.save(); this.renderPanel(); } }, 'Сбросить к пресету')));
    return d;
  }
  save() { settings.set('lastBattle', { ...this.st, name: this.sel ? this.sel.name : this.st.name }); }
  config() {
    const st = this.st, m = this.meta();
    const mode = m.modes.includes(st.mode) ? st.mode : m.modes[0];
    return { mapId: m.id, mode, timeLimit: st.time, scoreLimit: st.limit, bots: st.bots, maxPlayers: st.bots + 1, botLevel: st.botLevel, botTier: st.botTier,
      playerTeam: mode !== 'DM' && st.team !== 'auto' ? st.team : null, supplies: st.supplies, ff: mode !== 'DM' && !!st.ff,
      theme: st.space ? 'space' : null, sky: st.sky !== 'auto' ? st.sky : null, autobalance: true,
      tod: Object.fromEntries([['preset', st.tod.preset], ...TOD_KEYS.map(k => [k, st.tod[k]])]) };
  }
  start() { audio.play('click', { ui: true, vol: 0.6 }); this.save(); this.app.startBattle(this.config()); }
}
