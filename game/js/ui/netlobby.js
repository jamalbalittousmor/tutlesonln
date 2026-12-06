// Сетевой экран: постоянные формы, точечные обновления и явный вход в бой.
import { el, fmtTime } from '../core/util.js';
import { net, DEFAULT_LOBBY } from '../net/session.js';
import { TRANSPORTS, parseCode } from '../net/transport.js';
import { ruleDifferences, RoomPresets } from '../net/roomRules.js';
import { ORIG } from '../core/assets.js';
import { confirmBox } from './windows.js';
import { HULLS, TURRETS, NAMES, RANKS, hull as hullStats, turret as turretStats } from '../data/stats.js';
import { TOD_LIST, todPreset } from '../gfx/tod.js';

const MODES = [['DM', 'Каждый за себя'], ['TDM', 'Командный бой'], ['CTF', 'Захват флага']];
const TIERS = [['mine', 'Как у меня'], ['mixed', 'Разная'], [0, 'М0'], [1, 'М1'], [2, 'М2'], [3, 'М3']];
const MODS = [0, 1, 2, 3].map(n => [n, 'М' + n]);
const SKIES = [['auto', 'Как на карте'], ['proc', 'По времени суток'], ...Array.from({ length: 8 }, (_, i) => ['sky' + i, 'Небо ' + (i + 1)])];
const FIELD_NAMES = {
  rank: 'Звание', price: 'Цена', hp: 'Прочность', speed: 'Скорость, м/с', turn: 'Поворот корпуса, °/с', mass: 'Масса, кг',
  rot: 'Поворот башни, °/с', dmg: 'Урон', aimDmg: 'Урон в прицеле', reload: 'Перезарядка, с', dps: 'Урон в секунду',
  fuel: 'Запас огня, с', heal: 'Лечение в секунду', freeze: 'Заморозка', shots: 'Зарядов', tankReload: 'Зарядка бака, с',
  fullCharge: 'Полный заряд, с', charge: 'Задержка выстрела, с', range: 'Дальность / спад урона', maxDist: 'Дальность, м',
  impulse: 'Импульс', recoil: 'Отдача', aimUp: 'Доводка вверх, °', aimDown: 'Доводка вниз, °', aimRange: 'Углы прицела, °',
  cone: 'Конус, °', radius: 'Радиус снаряда, м', bounces: 'Рикошетов', penetration: 'Пробитие', splash: 'Взрыв / спад урона',
};
const ARRAY_LABELS = {
  dmg: ['Минимум', 'Максимум'], aimDmg: ['Минимум', 'Максимум'], aimRange: ['Нижний угол', 'Верхний угол'],
  range: ['Полный урон, м', 'Спад до, м', 'Доля урона'], splash: ['Полный урон, м', 'Спад до, м', 'Доля урона'],
};
const errorText = e => String(e?.message || e || 'Не удалось выполнить действие.');
const text = (node, value) => { const s = String(value ?? ''); if (node.textContent !== s) node.textContent = s; };
const show = (node, visible) => node.classList.toggle('hidden', !visible);
const numeric = v => typeof v === 'number' && Number.isFinite(v);
const numericFields = stats => Object.entries(stats).filter(([key, v]) =>
  !['id', 'mod', 'kind'].includes(key) && (numeric(v) || (Array.isArray(v) && v.length && v.every(numeric))));
const clone = value => JSON.parse(JSON.stringify(value));
const checkResult = result => {
  if (result === false || result?.ok === false) throw new Error(result?.reason || 'Хост отклонил изменение.');
  return result;
};

function select(options, onchange, attrs = {}) {
  const node = el('select', { class: 'inp', ...attrs, onchange }, ...options.map(([value, label]) => el('option', { value }, label)));
  return node;
}
function field(label, control, hint) {
  return el('label', { class: 'net-field' }, el('span', {}, label), control, hint ? el('small', {}, hint) : null);
}
function button(label, fn, cls = '') { return el('button', { type: 'button', class: 'btn ' + cls, onclick: fn }, label); }
function syncValue(node, value) {
  if (document.activeElement === node) return;
  const s = String(value ?? ''); if (node.value !== s) node.value = s;
}

export class NetLobby {
  constructor(app, root) {
    this.app = app;
    this.bindings = [];
    this.playerRows = new Map();
    this.editors = [];
    this.chatShown = [];
    this.chatFollow = true;
    this.chatScrollTop = 0;
    this.tab = 'people';
    this.tabScroll = {};
    this.connectionAttempt = 0;
    this.connectionBusy = false;
    this.actionBusy = false;
    this.loadoutDirty = false;
    this.roomKey = '';
    this.rulesSource = 'next';
    this.lastError = '';
    this.root = el('div', { id: 'netlobby', class: 'screen hidden', 'aria-label': 'Сетевая игра' });
    this.message = el('p', { class: 'net-message hidden', role: 'status', 'aria-live': 'polite' });
    this.entry = this.buildEntry();
    this.connecting = this.buildConnecting();
    this.room = this.buildRoom();
    this.root.append(el('div', { class: 'net-wrap' }, this.message, this.entry, this.connecting, this.room));
    this.root.addEventListener('keydown', e => {
      if (e.target.matches('input, select, textarea') && e.key !== 'Escape') e.stopPropagation();
    });
    root.append(this.root);
    this.unsub = [
      net.on('change', () => this.render()),
      net.on('chat', () => this.syncChat()),
      net.on('notice', message => this.status(errorText(message))),
    ];
    this.render();
    const invitation = new URL(location.href).searchParams.get('room') || net.resumeStore.read()?.code;
    if (invitation) {
      this.codeInput.value = invitation.trim().toUpperCase();
      // App finishes constructing its screens before we open the network tab.
      queueMicrotask(() => {
        this.app.goNet();
        if (net.state === 'idle') this.connect('join');
      });
    }
  }

  show() {
    if (!this.nickDirty && net.state === 'idle') syncValue(this.nick, this.app.profile.name);
    this.root.classList.remove('hidden'); this.render(); this.restoreChatScroll();
  }
  hide() { this.root.classList.add('hidden'); }
  update() {}
  destroy() { this.unsub.forEach(off => off()); this.root.remove(); }

  status(message = '', bad = false) {
    text(this.message, message);
    this.message.classList.toggle('bad', bad);
    show(this.message, !!message);
  }

  buildEntry() {
    this.nick = el('input', { class: 'inp', maxlength: 20, value: this.app.profile.name, autocomplete: 'nickname', placeholder: 'Позывной' });
    this.nick.addEventListener('input', () => { this.nickDirty = true; });
    this.transport = select(TRANSPORTS.map(t => [t.id, t.label]), () => this.updateTransportHint());
    this.transport.value = DEFAULT_LOBBY.transport;
    this.transportHint = el('p', { class: 'net-hint' });
    this.updateTransportHint();
    this.codeInput = el('input', {
      class: 'inp net-code-input', maxlength: 2048, placeholder: 'Код или ссылка друга', autocomplete: 'off',
      autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Полный код лобби',
      onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.connect('join'); } },
    });
    this.createButton = button('Создать лобби', () => this.connect('host'), 'primary');
    this.joinButton = button('Войти по коду', () => this.connect('join'));
    const configured = net.connectionOptions || {};
    this.peerHost = el('input', { class: 'inp', value: configured.peer?.host || '', placeholder: 'Стандартный сервер', autocomplete: 'off', spellcheck: 'false' });
    this.peerPort = el('input', { class: 'inp', value: configured.peer?.port ?? '', type: 'number', min: 1, max: 65535, step: 1, placeholder: 'Авто' });
    this.peerPath = el('input', { class: 'inp', value: configured.peer?.path || '', placeholder: '/', autocomplete: 'off', spellcheck: 'false' });
    this.peerSecure = el('input', { type: 'checkbox', checked: configured.peer?.secure !== false });
    this.relayOnly = el('input', { type: 'checkbox', checked: configured.relayOnly === true });
    this.iceServers = el('textarea', {
      class: 'inp net-json', rows: 3, maxlength: 8192, spellcheck: 'false',
      placeholder: '[{"urls":"stun:example.org:3478"},{"urls":"turn:example.org:3478","username":"имя","credential":"пароль"}]',
    });
    if (configured.iceServers !== undefined) this.iceServers.value = JSON.stringify(configured.iceServers, null, 2);
    const advanced = el('details', { class: 'net-details' }, el('summary', {}, 'Настройки подключения'),
      field('Способ связи при создании комнаты', this.transport), this.transportHint,
      el('p', { class: 'net-hint' }, 'Пустые поля используют стандартные настройки транспорта. Свой PeerServer нужен только для PeerJS; ICE-серверы задают STUN/TURN для соединения через интернет. Настройки своего PeerServer нужны всем участникам; в приглашение они не входят.'),
      el('div', { class: 'net-grid' }, field('PeerServer: адрес без https://', this.peerHost), field('Порт', this.peerPort),
        field('Путь', this.peerPath), el('label', { class: 'net-check' }, this.peerSecure, 'Защищённое соединение (TLS)')),
      field('ICE-серверы (массив JSON)', this.iceServers, 'urls — строка или массив адресов stun:/turn:. Для TURN можно добавить username и credential.'),
      el('label', { class: 'net-check' }, this.relayOnly, 'Скрывать мой IP от игроков: только через TURN'),
      el('p', { class: 'net-hint' }, 'Для этого нужен свой рабочий TURN. Параметры действуют только в этой вкладке и не передаются с приглашением. При прямом P2P участники соединения могут узнать IP друг друга.'));
    return el('section', { class: 'card net-card net-entry' },
      el('span', { class: 'net-eyebrow' }, 'Вечер с друзьями'), el('h2', {}, 'Одна комната. Сколько угодно боёв.'),
      el('p', { class: 'net-lead' }, 'Соберитесь по одной ссылке, выберите технику и играйте. Карты меняются, приглашение остаётся.'),
      field('Как вас увидят друзья', this.nick),
      el('div', { class: 'net-entry-actions' }, this.createButton, el('span', { class: 'net-hint' }, 'или'),
        field('Полный код лобби', this.codeInput), this.joinButton),
      el('p', { class: 'net-hint' }, 'Гость выбирает момент входа в бой. Хост управляет картами и правилами.'),
      advanced);
  }

  updateTransportHint() {
    if (this.transportHint) text(this.transportHint, TRANSPORTS.find(t => t.id === this.transport.value)?.hint || '');
  }

  connectionOptions() {
    const peer = { secure: this.peerSecure.checked };
    const host = this.peerHost.value.trim(), path = this.peerPath.value.trim(), port = this.peerPort.value.trim();
    if (host) {
      if (/[\s/?#]/.test(host)) throw new Error('Укажите адрес PeerServer без протокола, пути и пробелов.');
      peer.host = host;
    }
    if (path) {
      if (!path.startsWith('/')) throw new Error('Путь PeerServer должен начинаться с /.');
      peer.path = path;
    }
    if (port) {
      const n = Number(port);
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Порт должен быть целым числом от 1 до 65535.');
      peer.port = n;
    }
    const options = { peer };
    if (this.iceServers.value.trim()) {
      let servers;
      try { servers = JSON.parse(this.iceServers.value); } catch { throw new Error('В поле ICE-серверов нужен корректный массив JSON.'); }
      if (!Array.isArray(servers) || servers.length > 16) throw new Error('Укажите массив не более чем из 16 ICE-серверов.');
      options.iceServers = servers.map(server => {
        const urls = typeof server?.urls === 'string' ? [server.urls] : server?.urls;
        if (!Array.isArray(urls) || !urls.length || urls.length > 8 || !urls.every(url => typeof url === 'string' && /^(stun|stuns|turn|turns):\S+$/i.test(url))) {
          throw new Error('У каждого ICE-сервера нужны адреса urls с протоколом stun:, stuns:, turn: или turns:.');
        }
        const clean = { urls: server.urls };
        for (const key of ['username', 'credential']) if (server[key] != null) {
          if (typeof server[key] !== 'string') throw new Error('username и credential должны быть строками.');
          clean[key] = server[key];
        }
        return clean;
      });
    }
    options.relayOnly = this.relayOnly.checked;
    if (options.relayOnly && !options.iceServers?.some(s => [].concat(s.urls).some(url => /^turns?:/i.test(url)))) throw Error('Для скрытия IP добавьте TURN-сервер в настройки подключения.');
    return options;
  }

  async connect(kind) {
    if (net.state !== 'idle' || this.connectionBusy) return;
    let code = this.codeInput.value.trim();
    if (kind === 'join') try {
      if (/^https?:/i.test(code)) code = new URL(code).searchParams.get('room');
      code = parseCode(code).code;
    } catch (e) { this.status(errorText(e), true); return; }
    const name = this.nick.value.trim() || 'Танкист';
    let options;
    try { options = this.connectionOptions(); } catch (e) { this.status(errorText(e), true); return; }
    const attempt = ++this.connectionAttempt;
    this.connectKind = kind;
    this.connectionBusy = true;
    this.status();
    this.render();
    try {
      await net.setConnectionOptions(options);
      if (attempt !== this.connectionAttempt) return;
      if (kind === 'host') await net.host(name, { transport: this.transport.value });
      else await net.join(code, name);
      if (net.state === 'lobby') { const url = new URL(location.href);
        if (net.isHost) url.searchParams.delete('room'); else url.searchParams.set('room', net.code);
        history.replaceState(history.state, '', url); }
      if (attempt === this.connectionAttempt) this.status();
    } catch (e) {
      if (attempt === this.connectionAttempt) this.status(errorText(e), true);
    } finally {
      if (attempt === this.connectionAttempt) { this.connectionBusy = false; this.render(); }
    }
  }

  buildConnecting() {
    this.connectTitle = el('h2');
    this.connectDescription = el('p', { class: 'net-lead' });
    return el('section', { class: 'card net-card net-entry hidden', 'aria-busy': 'true' },
      this.connectTitle, this.connectDescription,
      el('p', { class: 'net-hint' }, 'Ожидаем подтверждение подключения, не более 20 секунд. После ошибки можно повторить попытку.'),
      button('Отменить подключение', () => this.leave(true), 'ghost'));
  }

  async leave(cancel = false) {
    if (!cancel && net.isHost && net.state === 'lobby') {
      confirmBox('Закрыть комнату для всех?', 'Все участники будут отключены. Это приглашение перестанет работать.', 'Закрыть комнату', () => this.leave(true)); return;
    }
    ++this.connectionAttempt;
    this.connectionBusy = false;
    try {
      await net.leave();
      const url = new URL(location.href);
      url.searchParams.delete('room');
      history.replaceState(history.state, '', url);
      this.status(cancel ? 'Подключение отменено.' : 'Вы вышли из лобби.');
    } catch (e) { this.status(errorText(e), true); }
    this.render();
  }

  async command(fn, success) {
    try { checkResult(await fn()); if (success) this.status(success); return true; }
    catch (e) { this.status(errorText(e), true); return false; }
    finally { this.render(); }
  }

  buildRoom() {
    this.roomCode = el('code', { class: 'net-code' });
    this.roomTransport = el('span', { class: 'net-badge' });
    this.matchSummary = el('p', { class: 'net-match-summary' });
    this.matchScore = el('p', { class: 'net-score' });
    this.actionHint = el('p', { class: 'net-hint' });
    this.matchAction = button('Начать бой', () => this.matchCommand(), 'primary');
    this.newRound = button('Завершить бой и сменить карту', () => this.matchCommand(true), 'ghost');
    this.leaveButton = button('Покинуть комнату', () => this.leave(), 'ghost sm');
    this.exitBattleButton = button('Покинуть бой', () => this.app.network.exit(), 'ghost');
    this.roomRole = el('span', { class: 'net-eyebrow' });
    this.mapImage = el('img', { class: 'net-map-image', alt: '', draggable: 'false' });
    this.ruleChips = el('div', { class: 'net-rule-chips' });
    this.ruleDetails = el('details', { class: 'net-specials' }, el('summary', {}, 'Все отличия правил'), this.ruleChips);
    this.ruleTeaser = el('p', { class: 'net-hint' });
    this.nextSummary = el('p', { class: 'net-next-summary' });
    this.source = select([['next', 'Настройки следующего раунда'], ['current', 'Правила текущего раунда']], () => {
      this.rulesSource = this.source.value;
      this.render();
    }, { 'aria-label': 'Какие правила показывать' });
    this.sourceLabel = field('Правила и ТТХ', this.source);
    this.rulesHint = el('p', { class: 'net-hint' });
    const panels = { people: this.buildPeople(), rules: this.buildRules(), stats: this.buildStats() };
    this.quickSetup = this.buildQuickSetup(); panels.people.prepend(this.quickSetup);
    this.panels = panels;
    this.tabs = new Map();
    const nav = el('div', { class: 'net-tabs', role: 'tablist', 'aria-label': 'Разделы лобби' });
    for (const [id, label] of [['people', 'Комната'], ['rules', 'Правила боя'], ['stats', 'Редактор ТТХ']]) {
      const b = button(label, () => this.setTab(id));
      b.id = 'net-tab-' + id;
      b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', 'net-panel-' + id);
      panels[id].id = 'net-panel-' + id;
      panels[id].setAttribute('role', 'tabpanel'); panels[id].setAttribute('aria-labelledby', b.id);
      this.tabs.set(id, b); nav.append(b);
    }
    nav.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const ids = [...this.tabs.keys()], i = ids.indexOf(this.tab);
      const id = e.key === 'Home' ? ids[0] : e.key === 'End' ? ids.at(-1) : ids[(i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      this.setTab(id); this.tabs.get(id).focus();
    });
    this.setTab('people', false);
    return el('section', { class: 'net-room hidden' },
      el('header', { class: 'card net-card net-room-head' },
        el('div', { class: 'net-heading' }, el('h2', {}, 'Комната ', this.roomCode), this.roomRole,
          el('div', { class: 'net-room-tools' }, button('Код', () => this.copy(false), 'ghost sm'),
            button('Пригласить друзей', () => this.copy(true), 'primary sm'), this.leaveButton)),
        el('div', { class: 'net-match-row' }, this.mapImage, el('div', { class: 'net-match-info' }, this.matchSummary, this.matchScore, this.actionHint),
          el('div', { class: 'net-actions net-primary-actions' }, this.matchAction, this.exitBattleButton, this.newRound)),
        this.ruleTeaser, this.ruleDetails, this.nextSummary),
      nav,
      el('div', { class: 'net-rule-source hidden' }, this.sourceLabel, this.rulesHint),
      panels.people, panels.rules, panels.stats,
      el('footer', { class: 'net-room-footer' }, this.roomTransport, el('span', {}, 'Комната живёт, пока хост держит вкладку открытой.')));
  }

  setTab(id, restore = true) {
    if (restore) this.tabScroll[this.tab] = this.root.scrollTop;
    this.tab = id;
    for (const [key, panel] of Object.entries(this.panels)) show(panel, key === id);
    for (const [key, b] of this.tabs) {
      b.classList.toggle('on', key === id); b.setAttribute('aria-selected', String(key === id)); b.tabIndex = key === id ? 0 : -1;
    }
    if (this.room) show(this.sourceLabel.parentElement, id !== 'people');
    if (restore) { this.render(); this.root.scrollTop = this.tabScroll[id] || 0; this.restoreChatScroll(); }
  }

  async copy(invitation) {
    const value = invitation ? net.inviteUrl(location.href) : net.code;
    try { await navigator.clipboard.writeText(value); this.status(invitation ? 'Ссылка-приглашение скопирована. Она открывает лобби.' : 'Полный код скопирован.'); }
    catch {
      const fallback = el('input', { class: 'inp net-copy', readonly: true, value, 'aria-label': invitation ? 'Ссылка-приглашение' : 'Код лобби' });
      this.message.replaceChildren(el('span', {}, 'Скопируйте вручную: '), fallback);
      this.message.classList.remove('bad', 'hidden'); fallback.focus(); fallback.select();
    }
  }

  async matchCommand(next = false) {
    if (this.actionBusy || this.app.loadingBattle) return;
    if (!next && this.app.battle && net.localJoined && net.match?.running) {
      if (this.app.network?.resume) this.app.network.resume();
      else { this.app.setMode('battle'); this.app.focusGame(); }
      return;
    }
    if ((next || !net.match?.running) && (!net.isHost || this.rulesProblem(net.lobby))) return;
    this.actionBusy = true; this.status(); this.render();
    try {
      if (next) { checkResult(net.finishMatch()); this.status('Все вернулись в комнату. Выберите карту и начните следующий бой.'); return; }
      // App owns the enter event and automatically enters after the host's startMatch.
      checkResult(await (!net.match?.running ? net.startMatch() : net.enterMatch()));
    } catch (e) { this.status(errorText(e), true); }
    finally { this.actionBusy = false; this.render(); }
  }

  buildQuickSetup() {
    const update = patch => this.command(() => net.setLobby(patch));
    this.quickMap = select(this.maps.map(m => [m.id, m.name || m.id]), () => {
      const map = this.maps.find(m => m.id === this.quickMap.value);
      update({ mapId: map.id, mode: map.modes.includes(net.lobby.mode) ? net.lobby.mode : map.modes[0] });
    });
    this.quickMode = select(MODES, () => update({ mode: this.quickMode.value }));
    this.quickBots = el('input', { class: 'inp', type: 'number', min: 0, max: 31, step: 1,
      onchange: () => { if (this.quickBots.value !== '' && this.quickBots.validity.valid) update({ bots: this.quickBots.valueAsNumber }); else this.quickBots.reportValidity(); } });
    this.joinLock = el('input', { type: 'checkbox', onchange: () => this.command(() => net.setJoinLocked(this.joinLock.checked)) });
    this.quickTitle = el('h3');
    let storage; try { storage = localStorage; } catch { storage = null; }
    this.presets = new RoomPresets(storage, this.maps);
    this.presetSelect = select([], () => {
      const preset = this.presets.list().find(p => p.name === this.presetSelect.value);
      if (preset) update({ ...preset.rules, transport: net.transportKind });
    }, { 'aria-label': 'Сохранённый набор правил' });
    this.presetName = el('input', { class: 'inp', maxlength: 40, placeholder: 'Например, «Дуэль на рельсах»', 'aria-label': 'Название набора' });
    const refresh = () => this.presetSelect.replaceChildren(el('option', { value: '' }, 'Выбрать сохранённый набор…'),
      ...this.presets.list().map(p => el('option', { value: p.name }, p.name)));
    refresh();
    return el('section', { class: 'card net-card net-quick' }, this.quickTitle,
      el('div', { class: 'net-quick-grid' }, field('Карта', this.quickMap), field('Режим', this.quickMode), field('Боты', this.quickBots)),
      el('div', { class: 'net-quick-footer' }, el('label', { class: 'net-check' }, this.joinLock, 'Закрыть вход новым игрокам'),
        button('Все настройки боя →', () => this.setTab('rules'), 'ghost sm')),
      el('details', { class: 'net-details' }, el('summary', {}, 'Мои наборы правил'),
        el('p', { class: 'net-hint' }, 'Карта, боты и правила сохраняются в этом браузере. Во время боя выбранный набор действует со следующего раунда.'),
        el('div', { class: 'net-grid' }, field('Сохранённые', this.presetSelect), field('Имя набора', this.presetName)),
        el('div', { class: 'net-actions' },
          button('Сохранить набор', () => this.command(() => { const name = this.presets.save(this.presetName.value, net.lobby); refresh(); this.presetSelect.value = name; }, 'Набор сохранён в этом браузере.')),
          button('Удалить выбранный', () => this.command(() => { this.presets.remove(this.presetSelect.value); refresh(); }), 'ghost'))));
  }

  buildPeople() {
    this.roster = el('div', { class: 'net-roster', role: 'list', 'aria-label': 'Участники лобби' });
    this.rosterGroups = new Map();
    this.rosterCount = el('span', { class: 'net-badge' });
    this.team = select([['', 'Автоматически'], ['red', 'Красные'], ['blue', 'Синие']], () => this.command(() => net.setTeam(this.team.value || null)));
    this.teamHint = el('p', { class: 'net-hint' });
    this.loadoutControls = {};
    const choose = (key, options, label) => {
      const node = select(options, () => { this.loadoutDirty = true; this.refreshLoadout(); });
      this.loadoutControls[key] = node; return field(label, node);
    };
    this.paints = [...new Map([...(this.app.man.paints || []), ...(this.app.man.holidayPaints || [])].map(p => [p.id, p])).values()];
    this.paintOptions = this.paints.map(p => [p.id, p.name || p.id]);
    this.loadoutNote = el('p', { class: 'net-hint' });
    this.loadoutApply = button('Сохранить технику', () => this.saveLoadout());
    this.loadoutReset = button('Отменить правки', () => { this.loadoutDirty = false; this.refreshLoadout(); }, 'ghost');
    this.chatLog = el('div', { class: 'net-chat-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', tabindex: 0, 'aria-label': 'История чата' });
    this.chatLog.addEventListener('scroll', () => {
      if (!this.chatLog.getClientRects().length) return;
      this.chatFollow = this.chatLog.scrollHeight - this.chatLog.clientHeight - this.chatLog.scrollTop < 24;
      this.chatScrollTop = this.chatLog.scrollTop;
    });
    this.chatInput = el('input', {
      class: 'inp', maxlength: 200, placeholder: 'Сообщение…', 'aria-label': 'Сообщение в чат',
      onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); this.sendChat(); } },
    });
    this.teamChat = el('input', { type: 'checkbox' });
    this.chatSend = button('Отправить', () => this.sendChat());
    return el('div', { class: 'net-people net-panel' },
      el('section', { class: 'card net-card' }, el('h3', {}, 'Участники ', this.rosterCount), this.roster,
        field('Моя команда', this.team), this.teamHint),
      el('section', { class: 'card net-card' }, el('h3', {}, 'Моя техника'),
        el('div', { class: 'net-grid' }, choose('hull', HULLS.map(id => [id, NAMES[id]]), 'Корпус'), choose('hullMod', MODS, 'Модификация корпуса'),
          choose('turret', TURRETS.map(id => [id, NAMES[id]]), 'Пушка'), choose('turretMod', MODS, 'Модификация пушки'),
          choose('paint', this.paintOptions, 'Краска')),
        this.loadoutNote, el('div', { class: 'net-actions' }, this.loadoutApply, this.loadoutReset)),
      el('section', { class: 'card net-card net-chat' }, el('h3', {}, 'Чат лобби'), this.chatLog,
        el('div', { class: 'net-chat-compose' }, this.chatInput, this.chatSend),
        el('label', { class: 'net-check' }, this.teamChat, 'Только моей команде')));
  }

  refreshRoster() {
    const teamMode = (net.match?.running ? net.match.cfg.mode : net.lobby.mode) !== 'DM';
    const players = [...net.players.values()].sort((a, b) => Number(b.peerId === net.hostId) - Number(a.peerId === net.hostId));
    const groups = teamMode ? [['red', 'Красная команда'], ['blue', 'Синяя команда'], ['', 'Выбирают команду']] : [['', 'Каждый за себя']];
    for (const [key, group] of this.rosterGroups) if (!groups.some(([id]) => id === key)) { group.root.remove(); this.rosterGroups.delete(key); }
    for (const [key, label] of groups) {
      if (!this.rosterGroups.has(key)) {
        const title = el('h4'), list = el('div', { class: 'net-squad-list' }), root = el('section', { class: 'net-squad', 'data-team': key }, title, list);
        this.rosterGroups.set(key, { root, title, list }); this.roster.append(root);
      }
      const group = this.rosterGroups.get(key), count = players.filter(p => (teamMode ? p.team || '' : '') === key).length;
      text(group.title, label + ' · ' + count); show(group.root, count > 0 || key !== '');
    }
    const ids = new Set(players.map(p => p.peerId));
    for (const [id, row] of this.playerRows) if (!ids.has(id)) { row.root.remove(); this.playerRows.delete(id); }
    players.forEach(p => {
      let row = this.playerRows.get(p.peerId);
      if (!row) {
        row = { name: el('b'), badge: el('span', { class: 'net-player-state' }), loadout: el('span', { class: 'net-player-loadout' }),
          team: el('span', { class: 'net-team' }), ping: el('span', { class: 'net-ping' }) };
        row.kick = button('Исключить', () => this.command(() => net.kick(p.peerId)), 'ghost sm');
        row.root = el('div', { class: 'net-player', role: 'listitem' },
          el('div', { class: 'net-player-info' }, el('div', { class: 'net-player-name' }, row.name, row.badge), row.loadout), row.team, row.ping, row.kick);
        this.playerRows.set(p.peerId, row);
      }
      const isHost = p.peerId === net.hostId, me = p.peerId === net.selfId;
      row.root.classList.toggle('net-host', isHost);
      text(row.name, p.name); row.name.title = RANKS[p.rank]?.name || '';
      text(row.badge, [isHost ? 'Хост' : '', me ? 'Вы' : '', p.connected === false ? 'Переподключается · место сохранено' : p.inGame ? (p.loaded ? 'В бою' : 'Загружает карту') : 'В лобби'].filter(Boolean).join(' · '));
      row.root.classList.toggle('net-disconnected', p.connected === false);
      const lo = p.loadout || {}, paint = this.paints.find(item => item.id === lo.paint);
      text(row.loadout, lo.hull && lo.turret ? `${NAMES[lo.hull] || lo.hull} М${lo.hullMod} · ${NAMES[lo.turret] || lo.turret} М${lo.turretMod} · ${paint?.name || lo.paint || 'Без краски'}` : 'Техника не выбрана');
      text(row.team, p.team === 'red' ? 'Красные' : p.team === 'blue' ? 'Синие' : 'Без команды');
      row.team.dataset.team = p.team || '';
      const rtt = net.pingOf(p.peerId);
      text(row.ping, p.connected === false ? 'Нет связи' : numeric(rtt) && rtt >= 0 ? Math.round(rtt) + ' мс' : '… мс');
      show(row.kick, net.isHost && !isHost && !me);
      const group = this.rosterGroups.get(teamMode ? p.team || '' : '');
      if (row.root.parentElement !== group.list) group.list.append(row.root);
    });
    text(this.rosterCount, players.length + ' / ' + net.lobby.maxPlayers);
    const self = net.players.get(net.selfId);
    syncValue(this.team, self?.team || ''); this.team.disabled = !self || !teamMode || self.inGame;
    text(this.teamHint, teamMode ? self?.inGame ? 'Для смены команды нужно сначала выйти из боя.' : 'Команда указана в составе лобби.' : 'В режиме «Каждый за себя» команды не используются.');
    this.teamChat.disabled = !teamMode || !self?.team;
    if (this.teamChat.disabled) this.teamChat.checked = false;
  }

  refreshLoadout() {
    const self = net.players.get(net.selfId), lo = self?.loadout;
    const rules = self?.inGame && net.match ? this.roundRules() : net.lobby;
    for (const [key, control] of Object.entries(this.loadoutControls)) {
      if (!this.loadoutDirty && lo) syncValue(control, lo[key]);
      const off = key === 'hull' ? rules.hullsOff : key === 'turret' ? rules.turretsOff : [];
      for (const option of control.options) option.disabled = (off || []).includes(option.value);
      control.disabled = !lo || this.loadoutBusy;
    }
    const problem = this.loadoutProblem(rules);
    this.loadoutApply.disabled = !lo || this.loadoutBusy || !this.loadoutDirty || !!problem;
    this.loadoutReset.disabled = this.loadoutBusy || !this.loadoutDirty;
    text(this.loadoutApply, this.loadoutBusy ? 'Ждём подтверждение…' : 'Сохранить технику');
    text(this.loadoutNote, problem || (self?.inGame ? 'Смена техники применяется при респавне. У живого танка начнётся обычное самоуничтожение.' : net.match?.running ? 'Техника сохраняется в лобби. При входе в текущий бой действует его пул техники.' : 'Эта техника будет выбрана для входа в бой. Пул задаёт хост.'));
    this.loadoutNote.classList.toggle('bad', !!problem);
  }

  loadoutProblem(rules) {
    const c = this.loadoutControls;
    if (!HULLS.includes(c.hull.value) || (rules.hullsOff || []).includes(c.hull.value)) return 'Выберите разрешённый корпус.';
    if (!TURRETS.includes(c.turret.value) || (rules.turretsOff || []).includes(c.turret.value)) return 'Выберите разрешённую пушку.';
    if (!this.paintOptions.some(([id]) => id === c.paint.value)) return 'Выберите доступную краску.';
    return '';
  }

  async saveLoadout() {
    if (this.loadoutApply.disabled) return;
    const c = this.loadoutControls;
    const clean = { hull: c.hull.value, hullMod: Number(c.hullMod.value), turret: c.turret.value, turretMod: Number(c.turretMod.value), paint: c.paint.value, skin: null };
    this.loadoutBusy = true; this.refreshLoadout();
    const ok = await this.command(() => net.setLoadout(clean), net.players.get(net.selfId)?.inGame ? 'Техника принята. Она применится при респавне.' : 'Техника сохранена.');
    this.loadoutBusy = false; if (ok) this.loadoutDirty = false; this.refreshLoadout();
  }

  syncChat() {
    const messages = (net.chatLog || []).slice(-80);
    if (messages.length === this.chatShown.length && messages.every((m, i) => m === this.chatShown[i])) return;
    let overlap = Math.min(messages.length, this.chatShown.length);
    while (overlap && !this.chatShown.slice(-overlap).every((m, i) => m === messages[i])) --overlap;
    const visible = !!this.chatLog.getClientRects().length;
    const oldTop = visible ? this.chatLog.scrollTop : this.chatScrollTop;
    const follow = visible ? this.chatLog.scrollHeight - this.chatLog.clientHeight - oldTop < 24 : this.chatFollow;
    let removedHeight = 0;
    for (let i = 0; i < this.chatShown.length - overlap; i++) {
      removedHeight += this.chatLog.firstElementChild?.offsetHeight || 0;
      this.chatLog.firstElementChild?.remove();
    }
    for (const m of messages.slice(overlap)) this.chatLog.append(el('div', { class: 'net-chat-line' + (m.peerId === net.selfId ? ' self' : '') },
      el('b', {}, (m.team ? '[Команда] ' : '') + (m.from || 'Танкист') + ': '), String(m.text || '')));
    this.chatShown = messages;
    this.chatFollow = follow;
    this.chatScrollTop = Math.max(0, oldTop - removedHeight);
    this.restoreChatScroll();
  }

  restoreChatScroll() {
    if (this.tab === 'people' && this.chatLog.getClientRects().length) {
      this.chatLog.scrollTop = this.chatFollow ? this.chatLog.scrollHeight : this.chatScrollTop;
    }
  }

  async sendChat() {
    const value = this.chatInput.value.trim();
    if (!value || this.chatBusy || net.state !== 'lobby') return;
    this.chatBusy = true; this.chatSend.disabled = true;
    const ok = await this.command(() => net.chat(value, this.teamChat.checked));
    if (ok && this.chatInput.value.trim() === value) this.chatInput.value = '';
    this.chatBusy = false; this.chatSend.disabled = false;
  }

  roundRules() { return net.match?.cfg?.net?.lobby || net.match?.cfg || net.lobby || DEFAULT_LOBBY; }
  shownRules() { return this.rulesSource === 'current' && net.match ? this.roundRules() : (net.lobby || DEFAULT_LOBBY); }
  editable() { return net.state === 'lobby' && net.isHost && !(this.rulesSource === 'current' && net.match); }

  bind(node, read, write, type = 'value') {
    const binding = { node, read, type };
    node.addEventListener('change', () => {
      if (!this.editable()) return;
      if (node.type === 'number' && (node.value === '' || !node.validity.valid || !Number.isFinite(node.valueAsNumber))) {
        node.reportValidity(); this.status('Введите конечное число в указанном диапазоне.', true); return;
      }
      write(type === 'checked' ? node.checked : node.value);
    });
    this.bindings.push(binding);
    return node;
  }

  setRules(patch) { if (this.editable()) return this.command(() => net.setLobby(patch)); }
  ruleSelect(key, options, label, convert = v => v) {
    const node = this.bind(select(options), rules => rules[key] ?? DEFAULT_LOBBY[key], value => this.setRules({ [key]: convert(value) }));
    return field(label, node);
  }
  ruleNumber(key, label, min, max) {
    const node = this.bind(el('input', { class: 'inp', type: 'number', min, max, step: 1 }), rules => rules[key] ?? DEFAULT_LOBBY[key], value => this.setRules({ [key]: Number(value) }));
    return field(label, node);
  }
  ruleCheck(key, label) {
    const node = this.bind(el('input', { type: 'checkbox' }), rules => !!rules[key], value => this.setRules({ [key]: value }), 'checked');
    return el('label', { class: 'net-check' }, node, label);
  }

  mapOptions() {
    const ids = new Set();
    return (this.app.man.maps || []).filter(m => {
      if (!m.ok || !m.id || !Array.isArray(m.modes) || !m.modes.some(mode => MODES.some(([id]) => mode === id)) || ids.has(m.id)) return false;
      ids.add(m.id); return true;
    }).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id, 'ru') || a.id.localeCompare(b.id));
  }

  rulesProblem(rules) {
    const map = this.maps.find(m => m.id === rules?.mapId);
    if (!map) return 'Карта недоступна. Хосту нужно явно выбрать карту в правилах боя.';
    if (!map.modes.includes(rules.mode)) return 'Выбранный режим недоступен на этой карте.';
    if (HULLS.every(id => (rules.hullsOff || []).includes(id))) return 'В пуле должен остаться хотя бы один корпус.';
    if (TURRETS.every(id => (rules.turretsOff || []).includes(id))) return 'В пуле должна остаться хотя бы одна пушка.';
    return '';
  }

  buildRules() {
    this.maps = this.mapOptions();
    const countNames = new Map();
    for (const m of this.maps) countNames.set(m.name, (countNames.get(m.name) || 0) + 1);
    this.mapSelect = this.bind(select(this.maps.map(m => [m.id, (m.name || m.id) + (countNames.get(m.name) > 1 ? ' · ' + m.id : '')])), rules => rules.mapId, id => {
      const map = this.maps.find(m => m.id === id), patch = { mapId: id };
      if (map && !map.modes.includes(net.lobby.mode)) patch.mode = map.modes.find(mode => MODES.some(([id]) => id === mode));
      this.setRules(patch);
    });
    this.missingMap = el('option', { value: '', disabled: true });
    this.mapSelect.prepend(this.missingMap);
    this.modeSelect = this.bind(select(MODES), rules => rules.mode, value => this.setRules({ mode: value }));
    this.mapHint = el('p', { class: 'net-hint' });
    const tod = select([...TOD_LIST, ['custom', 'Свои параметры']]);
    this.bind(tod, rules => rules.tod?.preset || 'map', value => this.setRules({ tod: value === 'custom' ? { ...net.lobby.tod, preset: 'custom' } : todPreset(value) }));
    const lightFields = [
      ['elev', 'Высота светила, °', 2, 88, 0.5], ['az', 'Поворот светила, °', -180, 180, 1],
      ['sun', 'Прямой свет ×', 0, 2.5, 0.05], ['amb', 'Рассеянный свет ×', 0, 2.5, 0.05],
      ['fog', 'Дымка ×', 0, 3, 0.05], ['tint', 'Оттенок: холодный − / тёплый +', -1, 1, 0.05],
    ].map(([key, label, min, max, step]) => {
      const node = this.bind(el('input', { class: 'inp', type: 'number', min, max, step }),
        rules => (rules.tod?.[key] ?? todPreset(rules.tod?.preset)[key]), value => this.setRules({ tod: { ...todPreset(net.lobby.tod?.preset), ...net.lobby.tod, [key]: Number(value) } }));
      return field(label, node);
    });
    const todSky = this.bind(select(SKIES.slice(0, 2)), rules => rules.tod?.sky || todPreset(rules.tod?.preset).sky,
      value => this.setRules({ tod: { ...todPreset(net.lobby.tod?.preset), ...net.lobby.tod, sky: value } }));
    const pool = (key, list) => el('div', { class: 'net-pool' }, ...list.map(id => {
      const node = this.bind(el('input', { type: 'checkbox' }), rules => !(rules[key] || []).includes(id), value => {
        const off = new Set(net.lobby[key] || []);
        if (value) off.delete(id); else off.add(id);
        if (list.every(item => off.has(item))) { node.checked = true; this.status('Оставьте хотя бы один доступный вариант техники.', true); return; }
        this.setRules({ [key]: [...off] });
      }, 'checked');
      return el('label', { class: 'net-check' }, node, NAMES[id] || id);
    }));
    return el('div', { class: 'net-panel net-rule-cards' },
      el('section', { class: 'card net-card' }, el('h3', {}, 'Условия боя'),
        el('div', { class: 'net-grid' }, field('Карта', this.mapSelect), field('Режим', this.modeSelect),
          this.ruleNumber('timeLimit', 'Минут (0 — без ограничения)', 0, 120), this.ruleNumber('scoreLimit', 'Лимит счёта (0 — без ограничения)', 0, 1000),
          this.ruleNumber('bots', 'Ботов', 0, 31), this.ruleSelect('botLevel', [['easy', 'Лёгкие'], ['normal', 'Средние'], ['hard', 'Сложные']], 'Сложность ботов'),
          this.ruleSelect('botTier', TIERS, 'Техника ботов'),
          this.ruleSelect('supplies', [['all', 'Припасы и ящики'], ['boxes', 'Только ящики'], ['none', 'Без припасов и ящиков']], 'Припасы')),
         this.mapHint, this.ruleNumber('maxPlayers', 'Мест в комнате (включая хоста)', 2, 32),
         this.ruleCheck('ff', 'Огонь по своим'), this.ruleCheck('mines', 'Разрешить мины')),
      el('section', { class: 'card net-card' }, el('h3', {}, 'Окружение'),
        el('div', { class: 'net-grid' }, field('Время суток', tod), this.ruleSelect('sky', SKIES, 'Небо боя'),
          this.ruleSelect('theme', [['', 'Обычная'], ['space', 'Космос: низкая гравитация']], 'Тема', value => value || null)),
        el('details', { class: 'net-details' }, el('summary', {}, 'Тонкая настройка освещения'),
          el('div', { class: 'net-grid' }, ...lightFields, field('Небо пресета времени суток', todSky)),
          el('p', { class: 'net-hint' }, '«Небо боя» задаёт общий выбор. Небо пресета используется освещением; выбор времени суток восстанавливает его паспортные параметры.'))),
      el('section', { class: 'card net-card' }, el('h3', {}, 'Особые правила хоста'),
        el('p', { class: 'net-hint' }, 'Эти три эффекта действуют на всех людей, но не на ботов.'),
        el('div', { class: 'net-checks' }, this.ruleCheck('noReload', 'Без перезарядки'), this.ruleCheck('oneShot', 'Убийство с одного выстрела'), this.ruleCheck('god', 'Бессмертие игроков'))),
      el('section', { class: 'card net-card' }, el('h3', {}, 'Пул техники'),
        el('h4', {}, 'Разрешённые корпуса'), pool('hullsOff', HULLS), el('h4', {}, 'Разрешённые пушки'), pool('turretsOff', TURRETS)));
  }

  buildStats() {
    const makeEditor = (kind, list, title) => {
      const editor = { kind, id: list[0], mod: 3, rows: [] };
      editor.pick = select(list.map(id => [id, NAMES[id] || id]), () => { editor.id = editor.pick.value; this.buildStatRows(editor); this.refreshStats(); });
      editor.pick.value = editor.id;
      editor.modPick = select(MODS, () => { editor.mod = Number(editor.modPick.value); this.buildStatRows(editor); this.refreshStats(); });
      editor.modPick.value = '3';
      editor.fields = el('div', { class: 'net-stat-fields' });
      editor.reset = button('Сбросить абсолютные правки', () => {
        const tuning = clone(net.lobby.tuning || {});
        if (tuning[kind]?.[editor.id]) delete tuning[kind][editor.id][editor.mod];
        this.setRules({ tuning });
      }, 'ghost sm');
      const card = el('section', { class: 'card net-card' }, el('h3', {}, title),
        el('div', { class: 'net-grid' }, field('Техника', editor.pick), field('Модификация', editor.modPick)),
        el('p', { class: 'net-hint' }, 'Множитель относится ко всем ' + (kind === 'hull' ? 'корпусам' : 'пушкам') + ' с таким полем. Итог показан с учётом абсолютной правки.'),
        editor.fields, editor.reset);
      this.editors.push(editor); this.buildStatRows(editor); return card;
    };
    this.resetStats = button('Сбросить все ТТХ и множители', () => this.setRules({ tuning: { hull: {}, turret: {} }, multipliers: { hull: {}, turret: {} } }), 'ghost');
    return el('div', { class: 'net-panel' },
      el('p', { class: 'net-hint' }, 'Итог = (абсолютное значение или паспортное) × множитель. Пустое абсолютное поле возвращает паспортное значение; пустой множитель означает ×1. Правки применяются со следующего раунда.'),
      el('div', { class: 'net-stat-editors' }, makeEditor('hull', HULLS, 'Характеристики корпуса'), makeEditor('turret', TURRETS, 'Характеристики пушки')),
      el('div', { class: 'net-actions' }, this.resetStats));
  }

  buildStatRows(editor) {
    const base = editor.kind === 'hull' ? hullStats(editor.id, editor.mod) : turretStats(editor.id, editor.mod);
    editor.rows = [];
    const fragment = document.createDocumentFragment();
    for (const [key, value] of numericFields(base)) {
      const row = { key, base: value, inputs: [] };
      const values = Array.isArray(value) ? value : [value];
      const controls = values.map((v, index) => {
        const label = Array.isArray(value) ? (ARRAY_LABELS[key]?.[index] || 'Элемент ' + (index + 1)) : 'Абсолютное значение';
        const min = Array.isArray(value) ? (key === 'aimRange' ? -90 : 0) : ['mass', 'hp', 'reload', 'fuel', 'tankReload', 'fullCharge', 'charge', 'shots', 'speed', 'rot'].includes(key) ? 0.02 : 0;
        const input = el('input', { class: 'inp', type: 'number', min, max: key === 'mass' ? 50000 : 10000, step: 'any', placeholder: v, 'aria-label': (FIELD_NAMES[key] || key) + ': ' + label });
        input.addEventListener('change', () => {
          if (!this.editable()) return;
          if (input.value !== '' && (!input.validity.valid || !Number.isFinite(input.valueAsNumber))) { input.reportValidity(); return; }
          this.setAbsolute(editor, row, index, input.value === '' ? null : input.valueAsNumber);
        });
        row.inputs.push(input); return field(label, input);
      });
      row.multiplier = el('input', { class: 'inp', type: 'number', min: 0.05, max: 20, step: 'any', placeholder: '1', title: 'От 0,05 до 20', 'aria-label': (FIELD_NAMES[key] || key) + ': множитель' });
      row.multiplier.addEventListener('change', () => {
        if (!this.editable()) return;
        const node = row.multiplier;
        if (node.value !== '' && (!node.validity.valid || !Number.isFinite(node.valueAsNumber))) { node.reportValidity(); return; }
        const multipliers = clone(net.lobby.multipliers || {});
        multipliers[editor.kind] ||= {};
        if (node.value === '' || node.valueAsNumber === 1) delete multipliers[editor.kind][key];
        else multipliers[editor.kind][key] = node.valueAsNumber;
        this.setRules({ multipliers });
      });
      row.result = el('output', { class: 'net-stat-result' });
      fragment.append(el('div', { class: 'net-stat-row' },
        el('div', { class: 'net-stat-title' }, el('b', {}, FIELD_NAMES[key] || key), el('small', {}, key + ' · паспорт: ' + values.join(' / '))),
        el('div', { class: 'net-stat-inputs' }, ...controls, field('Множитель ×', row.multiplier)),
        row.result));
      editor.rows.push(row);
    }
    // Only an explicit choice of another tank/mod rebuilds this editor, never a ping/change.
    editor.fields.replaceChildren(fragment);
  }

  setAbsolute(editor, row, index, value) {
    const tuning = clone(net.lobby.tuning || {}), { kind, id, mod } = editor;
    tuning[kind] ||= {}; tuning[kind][id] ||= {}; tuning[kind][id][mod] ||= {};
    const target = tuning[kind][id][mod];
    if (Array.isArray(row.base)) {
      const values = Array.isArray(target[row.key]) ? target[row.key].slice() : row.base.slice();
      values[index] = value ?? row.base[index];
      if (values.every((v, i) => v === row.base[i])) delete target[row.key]; else target[row.key] = values;
    } else if (value == null || value === row.base) delete target[row.key];
    else target[row.key] = value;
    if (!Object.keys(target).length) delete tuning[kind][id][mod];
    if (!Object.keys(tuning[kind][id]).length) delete tuning[kind][id];
    this.setRules({ tuning });
  }

  refreshStats() {
    const rules = this.shownRules(), edit = this.editable();
    for (const editor of this.editors) {
      const absolute = rules.tuning?.[editor.kind]?.[editor.id]?.[editor.mod] || {};
      const multipliers = rules.multipliers?.[editor.kind] || {};
      for (const row of editor.rows) {
        const override = absolute[row.key], multi = numeric(multipliers[row.key]) ? multipliers[row.key] : 1;
        row.inputs.forEach((node, index) => {
          const value = Array.isArray(row.base) ? override?.[index] : override;
          syncValue(node, value ?? ''); node.disabled = !edit;
        });
        syncValue(row.multiplier, multipliers[row.key] ?? ''); row.multiplier.disabled = !edit;
        const values = Array.isArray(row.base) ? (Array.isArray(override) ? override : row.base) : [override ?? row.base];
        text(row.result, 'Итог: ' + values.map(v => {
          const n = v * multi; return Number.isFinite(n) ? Number(n.toPrecision(7)) : 'вне диапазона';
        }).join(' / '));
      }
      editor.reset.disabled = !edit || !Object.keys(absolute).length;
    }
    this.resetStats.disabled = !edit;
  }

  render() {
    const state = this.connectionBusy && net.state === 'idle' ? 'connecting' : net.state;
    this.root.dataset.state = state;
    show(this.entry, state === 'idle'); show(this.connecting, state === 'connecting'); show(this.room, state === 'lobby');
    this.createButton.disabled = this.joinButton.disabled = state !== 'idle';
    const error = net.error ? errorText(net.error) : '';
    if (error && error !== this.lastError) this.status(error, true);
    this.lastError = error;
    if (state === 'connecting') {
      const host = net.role === 'host' || (this.connectionBusy && this.connectKind === 'host');
      text(this.connectTitle, host ? 'Создаём лобби…' : 'Подключаемся к лобби…');
      text(this.connectDescription, host ? 'Регистрируем комнату и готовим приглашение.' : 'Полный код: ' + (net.code || this.codeInput.value.trim().toUpperCase()));
    }
    if (state !== 'lobby') return;
    const roomKey = net.hostId + ':' + net.code;
    if (roomKey !== this.roomKey) {
      this.roomKey = roomKey; this.loadoutDirty = false;
      this.rulesSource = net.isHost || !net.match ? 'next' : 'current';
      this.lastMatchId = net.match?.id;
    }
    if (net.match?.id !== this.lastMatchId) {
      this.lastMatchId = net.match?.id;
      if (!net.isHost && net.match) this.rulesSource = 'current';
    }
    if (!net.match) this.rulesSource = 'next';
    text(this.roomCode, net.code);
    text(this.roomRole, net.isHost ? 'Вы управляете комнатой' : 'В гостях у ' + (net.players.get(net.hostId)?.name || 'друга'));
    text(this.leaveButton, net.isHost ? 'Закрыть комнату' : 'Покинуть комнату');
    text(this.roomTransport, TRANSPORTS.find(t => t.id === net.transportKind)?.label || net.transportKind);
    show(this.quickSetup, net.isHost);
    text(this.quickTitle, net.match ? 'Следующий бой' : 'Подготовка боя');
    syncValue(this.quickMap, net.lobby.mapId); syncValue(this.quickMode, net.lobby.mode); syncValue(this.quickBots, net.lobby.bots);
    const nextMap = this.maps.find(m => m.id === net.lobby.mapId);
    for (const option of this.quickMode.options) option.disabled = !nextMap?.modes.includes(option.value);
    this.joinLock.checked = net.joinLocked;
    const match = net.match, cfg = match?.cfg || net.lobby, map = this.maps.find(m => m.id === cfg.mapId);
    text(this.matchSummary, `${match ? (match.running ? 'Бой идёт' : 'Раунд завершён') : 'До старта'} · ${map?.name || cfg.mapId} · ${MODES.find(([id]) => id === cfg.mode)?.[1] || cfg.mode}`);
    if (this.mapImage.dataset.map !== map?.id) {
      this.mapImage.dataset.map = map?.id || ''; if (map?.preview) this.mapImage.src = ORIG + map.preview;
      show(this.mapImage, !!map?.preview);
    }
    const changes = ruleDifferences(match ? this.roundRules() : net.lobby), signature = changes.join('|');
    if (signature !== this.ruleSignature) { this.ruleSignature = signature;
      this.ruleChips.replaceChildren(...changes.map(label => el('span', { class: 'net-rule-chip' }, label))); }
    text(this.ruleTeaser, changes.length ? changes.slice(0, 3).join(' · ') + (changes.length > 3 ? ` · ещё ${changes.length - 3}` : '') : 'Обычные правила · вся техника доступна');
    show(this.ruleDetails, changes.length > 3);
    const pending = match && JSON.stringify(net.lobby) !== JSON.stringify(this.roundRules());
    text(this.nextSummary, pending ? `Со следующего раунда: ${nextMap?.name || net.lobby.mapId} · ${net.lobby.mode} · ботов: ${net.lobby.bots}. ${ruleDifferences(net.lobby).slice(0, 3).join(' · ')}` : '');
    show(this.nextSummary, !!pending);
    text(this.matchScore, match ? `Счёт: ${match.score?.red ?? 0} : ${match.score?.blue ?? 0} · ${cfg.timeLimit ? 'Осталось ' + fmtTime(match.timeLeft || 0) : 'Без таймера'}` : 'Хост начинает раунд; гости входят в бой отдельной кнопкой.');
    const problem = this.rulesProblem(net.lobby);
    const inBattle = !!this.app.battle && net.localJoined;
    text(this.matchAction, this.app.loadingBattle || this.actionBusy || net.entering ? 'Загружаем карту…' : inBattle && match?.running ? 'Вернуться в бой' : match?.running ? 'Войти в бой' : net.isHost ? (match ? 'Начать новый раунд' : 'Начать бой') : 'Хост настраивает бой');
    this.matchAction.disabled = this.actionBusy || this.app.loadingBattle || net.entering || (!match?.running && (!net.isHost || !!problem));
    show(this.exitBattleButton, inBattle && !!match?.running);
    show(this.newRound, net.isHost && !!match);
    this.newRound.disabled = this.actionBusy || this.app.loadingBattle || !!problem;
    text(this.actionHint, !match?.running ? problem || (net.isHost ? 'Друзья смогут войти, когда будут готовы.' : 'Выберите технику. Кнопка станет доступна после старта.') : inBattle ? 'Бой продолжается. Ваш танк остаётся на карте.' : net.isHost ? 'Вы обслуживаете бой из лобби. Можно войти снова.' : 'Можно войти сейчас — ждать нового раунда не нужно.');
    const rules = this.shownRules(), edit = this.editable();
    this.source.options[1].disabled = !match;
    syncValue(this.source, this.rulesSource);
    show(this.sourceLabel.parentElement, this.tab !== 'people');
    text(this.rulesHint, this.rulesSource === 'current' && match ? 'Это правила уже запущенного раунда.' : net.isHost ? 'Изменения применятся при следующем старте раунда.' : 'Настройки следующего раунда. Изменять их может только хост.');
    const knownMap = this.maps.find(m => m.id === rules.mapId);
    this.missingMap.value = knownMap ? '' : String(rules.mapId || '');
    text(this.missingMap, knownMap ? 'Выберите карту' : 'Недоступная карта: ' + (rules.mapId || 'не выбрана'));
    this.missingMap.hidden = !!knownMap;
    for (const option of this.modeSelect.options) option.disabled = !knownMap?.modes.includes(option.value);
    for (const { node, read, type } of this.bindings) {
      const value = read(rules);
      if (type === 'checked') node.checked = !!value; else syncValue(node, value);
      node.disabled = !edit;
    }
    text(this.mapHint, this.rulesProblem(rules) || 'Доступные режимы: ' + knownMap.modes.join(', '));
    this.mapHint.classList.toggle('bad', !!this.rulesProblem(rules));
    this.refreshRoster(); this.refreshLoadout(); this.refreshStats(); this.syncChat();
  }
}
