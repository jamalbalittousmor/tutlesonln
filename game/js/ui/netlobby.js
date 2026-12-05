// Экран «Сеть»: создать лобби или войти по коду; состав, права хоста, настройки боя и ТТХ.
// Источник истины — net (session.js). Экран ничего не считает, только показывает и отправляет правки.
import { el, clamp } from '../core/util.js';
import { net, DEFAULT_LOBBY } from '../net/session.js';
import { profile } from '../core/profile.js';
import { TRANSPORTS } from '../net/transport.js';
import { HULLS, TURRETS, NAMES, hull as hullStats, turret as turretStats } from '../data/stats.js';

const MODES = [['DM', 'Каждый за себя'], ['TDM', 'Командный бой'], ['CTF', 'Захват флага']];
const LEVELS = [['easy', 'Лёгкие'], ['normal', 'Средние'], ['hard', 'Сложные']];
const TIERS = [['any', 'Любая'], ['mine', 'Как у меня'], ['low', 'Слабые'], ['mixed', 'Разные']];
const HULL_FIELDS = [['hp', 'Прочность'], ['speed', 'Скорость'], ['turn', 'Поворот'], ['mass', 'Масса']];
const TURRET_FIELDS = [['reload', 'Перезарядка'], ['dmg0', 'Урон мин'], ['dmg1', 'Урон макс'], ['rot', 'Башня °/с'], ['dps', 'DPS']];
const MOD_NAMES = ['М0', 'М1', 'М2', 'М3'];

export class NetLobby {
  constructor(app, root) {
    this.app = app;
    this.root = el('div', { id: 'netlobby', class: 'screen hidden' });
    root.append(this.root);
    // состояние редактора ТТХ: какой корпус/пушка и модификация открыты
    this.ttx = { hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3 };
    const q = new URLSearchParams(location.search).get('room');
    this.pendingRoom = q ? q.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) : null;
    for (const ev of ['lobby', 'peer', 'peerLeft', 'state']) net.on(ev, () => this.render());
    net.on('start', (cfg) => { this.status('Бой начинается…'); this.app.startNetBattle(cfg); });
    net.on('kick', (reason) => { this.status('Вас исключили: ' + reason, true); net.leave(); this.render(); });
    net.on('chat', (m) => this.addChat(m));
    net.on('joined', (name) => this.status('Вы вошли как ' + name));
    net.on('hostLost', () => this.status('Хост не отвечает…', true));
    this.render();
  }

  show() { this.root.classList.remove('hidden'); this.render(); }
  hide() { this.root.classList.add('hidden'); }
  update() {}

  status(text, bad = false) {
    if (!this.msg) return;
    this.msg.textContent = text;
    this.msg.className = 'nl-msg' + (bad ? ' bad' : '');
  }

  render() {
    if (net.state === 'connecting') return this.renderConnecting();
    if (net.state === 'lobby' || net.state === 'battle') return this.renderLobby();
    return this.renderEntry();
  }

  renderConnecting() {
    this.msg = this.msg || el('div', { class: 'nl-msg' });
    const relays = net.transport && net.transport.relaysOpen >= 0 ? net.transport.relaysOpen : null;
    const cancel = el('button', { class: 'btn ghost', onclick: () => { net.leave(); this.render(); } }, 'Отменить');
    this.root.replaceChildren(el('div', { class: 'nl-wrap' }, el('div', { class: 'card nl-card' },
      el('h2', {}, net.isHost ? 'Создаём лобби…' : 'Подключаемся…'),
      el('p', { class: 'nl-p' }, net.isHost
        ? 'Держим канал через релеи. Обычно 3–10 секунд.'
        : 'Ищем хоста по коду ' + net.code + '. Обычно 3–15 секунд.'),
      relays === null ? null : el('p', { class: 'nl-hint' }, 'Открытых релеев: ' + relays),
      net.connectError ? el('p', { class: 'nl-msg bad' }, net.connectError + '. Проверьте код; для одного браузера выберите «Локально».') : null,
      this.msg,
      el('div', { class: 'nl-btns' }, cancel))));
  }

  // ---------------------------------------------------------------- вход
  renderEntry() {
    const nick = el('input', { class: 'inp', value: profile.name, maxlength: 20, placeholder: 'Позывной' });
    const code = el('input', { class: 'inp code', maxlength: 12, placeholder: 'код лобби', value: this.pendingRoom || '' });
    const tr = el('select', { class: 'inp' }, ...TRANSPORTS.map(t => el('option', { value: t.id, selected: t.id === DEFAULT_LOBBY.transport }, t.label)));
    const hint = el('div', { class: 'nl-hint' }, TRANSPORTS.find(t => t.id === DEFAULT_LOBBY.transport).hint);
    tr.onchange = () => { hint.textContent = (TRANSPORTS.find(t => t.id === tr.value) || {}).hint || ''; };
    this.msg = el('div', { class: 'nl-msg' });
    const go = async (fn) => {
      try { await fn(); } catch (e) {
        const m = String(e && e.message || e);
        const hint2 = tr.value === 'local' ? ' Нужны окна ОДНОГО браузера.' : ' Если вы в одном браузере, выберите «Локально».';
        this.status('Ошибка сети: ' + m + hint2, true);
        console.error(e);
      }
    };
    const create = el('button', { class: 'btn primary', onclick: () => go(async () => {
      this.status('Создаю лобби…');
      await net.host(nick.value, { transport: tr.value });
      history.replaceState(null, '', location.pathname);
      this.render();
    }) }, 'Создать лобби');
    const join = el('button', { class: 'btn', onclick: () => go(async () => {
      const c = (code.value || '').trim();
      if (c.length < 4) return this.status('Код слишком короткий', true);
      this.status('Подключаюсь…');
      await net.join(c, nick.value, tr.value);
      history.replaceState(null, '', location.pathname);
      this.status('Ждём ответа хоста…');
      setTimeout(() => this.render(), 1200);
    }) }, 'Войти по коду');
    code.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') join.click(); });
    nick.addEventListener('keydown', (e) => e.stopPropagation());

    this.root.replaceChildren(el('div', { class: 'nl-wrap' },
      el('div', { class: 'card nl-card' },
        el('h2', {}, 'Сетевая игра'),
        el('p', { class: 'nl-p' }, 'Хост создаёт лобби и раздаёт код или ссылку. Бой считает хост: остальные присылают только управление.'),
        el('div', { class: 'nl-row' }, el('label', {}, 'Позывной'), nick),
        el('div', { class: 'nl-row' }, el('label', {}, 'Технология'), tr),
        hint,
        el('div', { class: 'nl-btns' }, create),
        el('div', { class: 'nl-sep' }, 'или'),
        el('div', { class: 'nl-row' }, el('label', {}, 'Код лобби'), code),
        el('div', { class: 'nl-btns' }, join),
        this.msg)));
  }

  // ---------------------------------------------------------------- лобби
  renderLobby() {
    const isHost = net.isHost;
    const code = net.code;
    const link = location.origin + location.pathname + '?room=' + code;

    const copyCode = el('button', { class: 'btn sm', onclick: async () => {
      try { await navigator.clipboard.writeText(code); this.status('Код ' + code + ' скопирован'); }
      catch (e) { this.status('Код: ' + code); }
    } }, 'Копировать код');
    const copyLink = el('button', { class: 'btn sm', onclick: async () => {
      try { await navigator.clipboard.writeText(link); this.status('Ссылка скопирована — по ней сразу входят в лобби'); }
      catch (e) { this.status('Ссылка: ' + link); }
    } }, 'Ссылка-приглашение');
    const leave = el('button', { class: 'btn ghost sm', onclick: () => { net.leave(); this.render(); } }, 'Выйти');

    this.msg = this.msg || el('div', { class: 'nl-msg' });

    this.root.replaceChildren(el('div', { class: 'nl-wrap nl-wide' },
      el('div', { class: 'card nl-card' },
        el('div', { class: 'nl-head' },
          el('h2', {}, 'Лобби ', el('code', { class: 'nl-code' }, code)),
          el('div', { class: 'nl-hb' }, copyCode, copyLink, leave)),
        el('p', { class: 'nl-p' }, isHost
          ? 'Раздайте код или ссылку. Бой начнёте вы — остальные ждут здесь.'
          : 'Ждите старта: бой начнёт хост. Настройки показывает он же.'),
        el('div', { class: 'nl-cols' },
          el('div', { class: 'nl-left' }, this.rosterBlock(), this.actionsBlock(isHost), this.msg, this.chatBlock()),
          el('div', { class: 'nl-right nl-scroll' }, this.battleBlock(isHost), this.adminBlock(isHost), this.poolBlock(isHost), this.ttxBlock(isHost))))));
  }

  rosterBlock() {
    const players = [...net.players.values()].sort((a, b) => (b.admin ? 1 : 0) - (a.admin ? 1 : 0));
    const pingOf = (p) => {
      if (p.peerId === net.transport.selfId) return net.isHost ? 'хост' : (net.myRtt ? net.myRtt + ' мс' : '…');
      return p.rtt ? p.rtt + ' мс' : (p.peerId === net.hostPeer ? (net.myRtt ? net.myRtt + ' мс' : '…') : '…');
    };
    return el('div', { class: 'nl-roster' }, ...players.map((p) => el('div', { class: 'nl-pl' + (p.admin ? ' host' : '') },
      el('span', { class: 'nm' }, (p.admin ? '★ ' : '') + p.name),
      el('span', { class: 'tg' }, p.admin ? 'хост' : 'в лобби'),
      el('span', { class: 'rt' }, pingOf(p)),
      net.isHost && !p.admin ? el('button', { class: 'btn ghost sm', onclick: () => net.kick(p.peerId) }, 'Кикнуть') : null)));
  }

  actionsBlock(isHost) {
    const startBtn = isHost
      ? el('button', { class: 'btn primary', onclick: () => this.app.startNetBattleFromLobby() }, 'Начать бой')
      : el('div', { class: 'nl-wait' }, 'Ждём, когда хост начнёт бой');
    return el('div', { class: 'nl-btns' }, startBtn);
  }

  chatBlock() {
    if (this.chatEl) return this.chatEl;
    const input = el('input', { class: 'inp', placeholder: 'Сообщение… (Enter)', maxlength: 200 });
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { net.chat(input.value); input.value = ''; } });
    this.chatEl = el('div', { class: 'nl-chat' }, el('div', { class: 'nl-log' }), input);
    return this.chatEl;
  }

  addChat(m) {
    const log = this.chatEl && this.chatEl.firstChild;
    if (!log) return;
    log.append(el('div', { class: 'nl-line' + (m.self ? ' self' : '') }, el('b', {}, m.from + ': '), m.text));
    log.scrollTop = log.scrollHeight;
  }

  // ---------------------------------------------------------------- настройки
  battleBlock(isHost) {
    const set = (patch) => { if (isHost) net.setLobby(patch); };
    const opts = this.mapOptions();
    // если текущий mapId не из списка — берём первый и поправляем лобби (иначе в списке одна карта, а спавнит на другой)
    if (!opts.some(o => o.id === net.lobby.mapId)) {
      const fallback = opts[0];
      if (isHost && fallback) set({ mapId: fallback.id });
      else if (fallback) net.lobby.mapId = fallback.id;
    }
    const mapSel = el('select', { class: 'inp', onchange: (e) => set({ mapId: e.target.value }) },
      ...opts.map(o => el('option', { value: o.id, selected: o.id === net.lobby.mapId }, o.name + (o.name !== o.id ? '' : ''))));
    const modeSel = el('select', { class: 'inp', onchange: (e) => set({ mode: e.target.value }) },
      ...MODES.map(([v, t]) => el('option', { value: v, selected: v === net.lobby.mode }, t)));
    const num = (key, min, max, step = 1) => el('input', {
      class: 'inp num', type: 'number', min, max, step, value: net.lobby[key],
      onchange: (e) => set({ [key]: clamp(+e.target.value || 0, min, max) }),
    });
    const lvl = el('select', { class: 'inp', onchange: (e) => set({ botLevel: e.target.value }) },
      ...LEVELS.map(([v, t]) => el('option', { value: v, selected: v === net.lobby.botLevel }, t)));
    const tier = el('select', { class: 'inp', onchange: (e) => set({ botTier: e.target.value }) },
      ...TIERS.map(([v, t]) => el('option', { value: v, selected: v === net.lobby.botTier }, t)));
    return el('section', { class: 'nl-sec' }, el('h3', {}, 'Бой'),
      el('div', { class: 'nl-grid' },
        el('label', {}, 'Карта', mapSel),
        el('label', {}, 'Режим', modeSel),
        el('label', {}, 'Минут', num('timeLimit', 0, 60)),
        el('label', {}, 'Ботов', num('bots', 0, 20)),
        el('label', {}, 'Сложность ботов', lvl),
        el('label', {}, 'Техника ботов', tier)));
  }

  adminBlock(isHost) {
    const set = (patch) => { if (isHost) net.setLobby(patch); };
    const chk = (key, label) => el('label', { class: 'nl-chk' },
      el('input', { type: 'checkbox', checked: !!net.lobby[key], onchange: (e) => set({ [key]: e.target.checked }) }), label);
    return el('section', { class: 'nl-sec' }, el('h3', {}, 'Права хоста'),
      el('div', { class: 'nl-flags' },
        chk('noReload', 'Без перезарядки'),
        chk('oneShot', 'Убийство с одного выстрела'),
        chk('god', 'Бессмертие игроков'),
        chk('ff', 'Урон по своим')));
  }

  poolBlock(isHost) {
    const set = (patch) => { if (isHost) net.setLobby(patch); };
    const pool = (key, list) => el('div', { class: 'nl-pool' }, ...list.map((id) => el('label', { class: 'nl-chk' },
      el('input', {
        type: 'checkbox', checked: !(net.lobby[key] || []).includes(id),
        onchange: (e) => {
          const off = new Set(net.lobby[key] || []);
          if (e.target.checked) off.delete(id); else off.add(id);
          set({ [key]: [...off] });
        },
      }), NAMES[id] || id)));
    return el('section', { class: 'nl-sec' }, el('h3', {}, 'Пул вооружения'),
      el('div', { class: 'nl-sub' }, 'Корпуса'), pool('hullsOff', HULLS),
      el('div', { class: 'nl-sub' }, 'Пушки'), pool('turretsOff', TURRETS));
  }

  // ТТХ: не множители, а конкретные числа для выбранного корпуса/пушки и модификации
  ttxBlock(isHost) {
    const tun = net.lobby.tuning || { hull: {}, turret: {} };
    const setTuning = (kind, id, mod, field, value) => {
      if (!isHost) return;
      const t = JSON.parse(JSON.stringify(tun));
      t[kind] = t[kind] || {}; t[kind][id] = t[kind][id] || {}; t[kind][id][mod] = t[kind][id][mod] || {};
      if (field === 'dmg0' || field === 'dmg1') {
        const base = t[kind][id][mod].dmg || hullOrTurretBase('turret', id, mod).dmg.slice();
        const arr = [base[0], base[1]];
        arr[field === 'dmg0' ? 0 : 1] = value;
        t[kind][id][mod].dmg = arr;
      } else if (value == null) delete t[kind][id][mod][field];
      else t[kind][id][mod][field] = value;
      net.setLobby({ tuning: t });
      this.render();
    };
    const current = (kind, id, mod, field) => {
      const over = ((tun[kind] || {})[id] || {})[mod] || {};
      if (field === 'dmg0' || field === 'dmg1') return (over.dmg || [null, null])[field === 'dmg0' ? 0 : 1];
      return over[field];
    };
    const baseVal = (kind, id, mod, field) => {
      const b = kind === 'hull' ? hullStats(id, mod) : turretStats(id, mod);
      if (field === 'dmg0' || field === 'dmg1') return b.dmg[field === 'dmg0' ? 0 : 1];
      return b[field];
    };

    const fields = (kind, id, mod, list) => el('div', { class: 'nl-tfields' }, ...list.map(([f, label]) => {
      const cur = current(kind, id, mod, f);
      const base = baseVal(kind, id, mod, f);
      const inp = el('input', {
        class: 'inp num', type: 'number', step: 'any',
        value: cur == null ? base : cur,
        title: 'как в таблице: ' + base,
        onchange: (e) => {
          const v = +e.target.value;
          setTuning(kind, id, mod, f, (!isFinite(v) || Math.abs(v - base) < 1e-9) ? null : v);
        },
      });
      return el('label', { class: 'nl-tf' }, el('span', {}, label), inp,
        cur == null ? null : el('button', { class: 'btn ghost xs', title: 'вернуть табличное значение', onclick: () => setTuning(kind, id, mod, f, null) }, '↺'));
    }));

    const hullSel = el('select', { class: 'inp', onchange: (e) => { this.ttx.hull = e.target.value; this.render(); } },
      ...HULLS.map(h => el('option', { value: h, selected: h === this.ttx.hull }, NAMES[h] || h)));
    const hullModSel = el('select', { class: 'inp', onchange: (e) => { this.ttx.hullMod = +e.target.value; this.render(); } },
      ...MOD_NAMES.map((n, i) => el('option', { value: i, selected: i === this.ttx.hullMod }, n)));
    const turSel = el('select', { class: 'inp', onchange: (e) => { this.ttx.turret = e.target.value; this.render(); } },
      ...TURRETS.map(t => el('option', { value: t, selected: t === this.ttx.turret }, NAMES[t] || t)));
    const turModSel = el('select', { class: 'inp', onchange: (e) => { this.ttx.turretMod = +e.target.value; this.render(); } },
      ...MOD_NAMES.map((n, i) => el('option', { value: i, selected: i === this.ttx.turretMod }, n)));

    return el('section', { class: 'nl-sec' }, el('h3', {}, 'ТТХ: конкретные значения'),
      el('p', { class: 'nl-hint nl-hint-tight' }, 'Правьте числа прямо здесь. Пусто/равно табличному — значит «как в 2011». Считает хост, значения уходят всем.'),
      el('div', { class: 'nl-ttx' },
        el('div', { class: 'nl-col' }, el('div', { class: 'nl-sub' }, 'Корпус'), el('div', { class: 'nl-pick' }, hullSel, hullModSel),
          fields('hull', this.ttx.hull, this.ttx.hullMod, HULL_FIELDS)),
        el('div', { class: 'nl-col' }, el('div', { class: 'nl-sub' }, 'Пушка'), el('div', { class: 'nl-pick' }, turSel, turModSel),
          fields('turret', this.ttx.turret, this.ttx.turretMod, TURRET_FIELDS)),
        el('div', { class: 'nl-col nl-col-reset' },
          el('button', { class: 'btn ghost sm', onclick: () => { if (isHost) { net.setLobby({ tuning: { hull: {}, turret: {} } }); this.render(); } } }, 'Сбросить все правки'))));
  }

  mapOptions() {
    const man = this.app && this.app.man;
    if (!man) return [{ id: net.lobby.mapId, name: 'Загрузка…' }];
    const seen = new Map();
    for (const m of man.maps.filter(x => x.ok)) if (!seen.has(m.name)) seen.set(m.name, m);
    const out = [...seen.values()].map(m => ({ id: m.id, name: m.name }));
    out.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return out;
  }
}

function hullOrTurretBase(kind, id, mod) { return kind === 'hull' ? hullStats(id, mod) : turretStats(id, mod); }
