// Экран «Сеть»: создать лобби или войти по коду. Здесь же состав, права хоста и настройки боя.
// Ничего не считает: состояние берёт из net (session.js), действия отдаёт ему же.
import { el, clamp } from '../core/util.js';
import { net, DEFAULT_LOBBY } from '../net/session.js';
import { profile } from '../core/profile.js';
import { TRANSPORTS } from '../net/transport.js';
import { HULLS, TURRETS, NAMES } from '../data/stats.js';

const MODES = [['DM', 'Каждый за себя'], ['TDM', 'Командный бой'], ['CTF', 'Захват флага']];
const LEVELS = [['easy', 'Лёгкие'], ['normal', 'Средние'], ['hard', 'Сложные']];
const TIERS = [['any', 'Любая'], ['mine', 'Как у меня'], ['low', 'Слабые'], ['mixed', 'Разные']];
const MULTS_HULL = [['hp', 'Прочность'], ['speed', 'Скорость'], ['turn', 'Поворот'], ['mass', 'Масса']];
const MULTS_TURRET = [['reload', 'Перезарядка'], ['dmg', 'Урон'], ['rot', 'Скорость башни'], ['dps', 'DPS']];

export class NetLobby {
  constructor(app, root) {
    this.app = app;
    this.root = el('div', { id: 'netlobby', class: 'screen hidden' });
    root.append(this.root);
    this.maps = null;
    const q = new URLSearchParams(location.search).get('room');
    this.pendingRoom = q ? q.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) : null;
    net.on('lobby', () => this.render());
    net.on('peer', () => this.render());
    net.on('peerLeft', () => this.render());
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

  // ---------------------------------------------------------------- отрисовка
  render() {
    const joined = !!net.role;
    if (!joined) return this.renderEntry();
    return this.renderLobby();
  }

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
        const hint = tr.value === 'local'
          ? ' Нужны окна ОДНОГО браузера.'
          : ' Если вы в одном браузере, выберите «Локально».';
        this.status('Ошибка сети: ' + m + hint, true);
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

    this.root.replaceChildren(
      el('div', { class: 'nl-wrap' },
        el('div', { class: 'card nl-card' },
          el('h2', {}, 'Сетевая игра'),
          el('p', { class: 'nl-p' }, 'Хост создаёт лобби и раздаёт код или ссылку. Бой считает хост, остальные присылают только управление — подделать позицию или урон нельзя, а вот скорость реакции зависит от пинга.'),
          el('div', { class: 'nl-row' }, el('label', {}, 'Позывной'), nick),
          el('div', { class: 'nl-row' }, el('label', {}, 'Технология'), tr),
          hint,
          el('div', { class: 'nl-btns' }, create),
          el('div', { class: 'nl-sep' }, 'или'),
          el('div', { class: 'nl-row' }, el('label', {}, 'Код лобби'), code),
          el('div', { class: 'nl-btns' }, join),
          this.msg)));
  }

  renderLobby() {
    const isHost = net.isHost;
    const players = [...net.players.values()].sort((a, b) => (b.admin ? 1 : 0) - (a.admin ? 1 : 0));
    const code = net.code;
    const link = location.origin + location.pathname + '?room=' + code;

    const roster = el('div', { class: 'nl-roster' }, ...players.map((p) => el('div', { class: 'nl-pl' + (p.admin ? ' host' : '') },
      el('span', { class: 'nm' }, (p.admin ? '★ ' : '') + p.name),
      el('span', { class: 'tg' }, p.ready || p.admin ? 'готов' : 'не готов'),
      el('span', { class: 'rt' }, p.rtt ? p.rtt + ' мс' : ''),
      isHost && !p.admin ? el('button', { class: 'btn ghost sm', onclick: () => net.kick(p.peerId) }, 'Кикнуть') : null)));

    const copyCode = el('button', { class: 'btn sm', onclick: async () => {
      try { await navigator.clipboard.writeText(code); this.status('Код ' + code + ' скопирован'); }
      catch (e) { this.status('Код: ' + code); }
    } }, 'Копировать код');
    const copy = el('button', { class: 'btn sm', onclick: async () => {
      try { await navigator.clipboard.writeText(link); this.status('Ссылка скопирована — по ней сразу входят в лобби'); }
      catch (e) { this.status('Ссылка: ' + link); }
    } }, 'Скопировать ссылку');

    const leave = el('button', { class: 'btn ghost sm', onclick: () => { net.leave(); this.render(); } }, 'Выйти из лобби');

    // настройки: хост правит, клиент видит
    const set = (patch) => { if (isHost) net.setLobby(patch); };
    const mapSel = el('select', { class: 'inp', onchange: (e) => set({ mapId: e.target.value }) },
      ...this.mapOptions().map(o => el('option', { value: o.id, selected: o.id === net.lobby.mapId }, o.name)));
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
    const chk = (key, label) => el('label', { class: 'nl-chk' },
      el('input', { type: 'checkbox', checked: !!net.lobby[key], onchange: (e) => set({ [key]: e.target.checked }) }), label);

    const poolBox = (key, list, names) => el('div', { class: 'nl-pool' }, ...list.map((id) => el('label', { class: 'nl-chk' },
      el('input', {
        type: 'checkbox', checked: !(net.lobby[key] || []).includes(id),
        onchange: (e) => {
          const off = new Set(net.lobby[key] || []);
          if (e.target.checked) off.delete(id); else off.add(id);
          set({ [key]: [...off] });
        },
      }), names[id] || id)));

    const tuningRow = (kind, id, fields) => el('div', { class: 'nl-trow' },
      el('span', { class: 'nm' }, NAMES[id] || id),
      ...fields.map(([k, label]) => {
        const cur = ((net.lobby.tuning || {})[kind] || {})[id] || {};
        return el('label', { class: 'nl-tf', title: label + ' ×' },
          el('input', {
            class: 'inp num', type: 'number', min: 0.1, max: 10, step: 0.1, value: cur[k] == null ? 1 : cur[k],
            onchange: (e) => {
              const t = JSON.parse(JSON.stringify(net.lobby.tuning || { hull: {}, turret: {} }));
              t[kind] = t[kind] || {}; t[kind][id] = t[kind][id] || {};
              const v = clamp(+e.target.value || 1, 0.1, 10);
              if (Math.abs(v - 1) < 0.001) delete t[kind][id][k]; else t[kind][id][k] = v;
              if (!Object.keys(t[kind][id] || {}).length) delete t[kind][id];
              set({ tuning: t });
            },
          }));
      }));

    const settings = el('div', { class: 'nl-set' + (isHost ? '' : ' ro') },
      el('div', { class: 'nl-grid' },
        el('label', {}, 'Карта', mapSel),
        el('label', {}, 'Режим', modeSel),
        el('label', {}, 'Минут', num('timeLimit', 0, 60)),
        el('label', {}, 'Ботов', num('bots', 0, 20)),
        el('label', {}, 'Сложность ботов', lvl),
        el('label', {}, 'Техника ботов', tier)),
      el('div', { class: 'nl-flags' },
        chk('noReload', 'Без перезарядки (админ)'),
        chk('oneShot', 'Убийство с одного выстрела (админ)'),
        chk('god', 'Бессмертие игроков (админ)'),
        chk('ff', 'Урон по своим')),
      el('details', { class: 'nl-det' }, el('summary', {}, 'Пул вооружения'),
        el('div', { class: 'nl-sub' }, 'Корпуса'), poolBox('hullsOff', HULLS, NAMES),
        el('div', { class: 'nl-sub' }, 'Пушки'), poolBox('turretsOff', TURRETS, NAMES)),
      el('details', { class: 'nl-det' }, el('summary', {}, 'ТТХ: множители (×)'),
        el('p', { class: 'nl-hint' }, 'Точечно по каждому корпусу и пушке. 1 = как в 2011. Считает хост, значения расходятся всем участникам.'),
        el('div', { class: 'nl-sub' }, 'Корпуса'),
        ...HULLS.map(id => tuningRow('hull', id, MULTS_HULL)),
        el('div', { class: 'nl-sub' }, 'Пушки (М3)'),
        ...TURRETS.map(id => tuningRow('turret', id, MULTS_TURRET))));

    const startBtn = isHost
      ? el('button', { class: 'btn primary', onclick: () => this.app.startNetBattleFromLobby() }, 'Начать бой')
      : el('button', { class: 'btn primary', onclick: () => { net.setReady(!net.me.ready); this.render(); } }, net.me.ready ? 'Не готов' : 'Готов');

    this.msg = this.msg || el('div', { class: 'nl-msg' });
    this.root.replaceChildren(el('div', { class: 'nl-wrap' },
      el('div', { class: 'card nl-card' },
        el('div', { class: 'nl-head' },
          el('h2', {}, 'Лобби ', el('code', {}, code)),
          el('div', { class: 'nl-hb' }, copy, leave)),
        net.isHost
          ? el('p', { class: 'nl-p' }, 'Код: ' + code + '. Игроки входят по нему. Бой стартуете вы — остальные ждут в этом лобби.')
          : el('p', { class: 'nl-p' }, 'Ждите старта: бой начнёт хост. Пока он не нажал «Начать бой», можно посмотреть настройки.'),
        roster,
        settings,
        el('div', { class: 'nl-btns' }, startBtn),
        this.msg,
        this.chatBox())));
  }

  chatBox() {
    if (this.chatEl) return this.chatEl;
    const input = el('input', { class: 'inp', placeholder: 'Сообщение…', maxlength: 200 });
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
