// Лобби и протокол. Всё, что не является чистой передачей байтов, живёт здесь:
// роли (host/client), состав, права админа, дедупликация ников, heartbeat, snapshot-контракт.
// Транспорт подключается через ITransport и о технологии ничего не знает.
import { Emitter } from '../core/util.js';
import { createTransport, makeCode, normalizeCode } from './transport.js';
import { profile } from '../core/profile.js';

export const PROTO = 1;

export const MSG = {
  HELLO: 'hello',       // клиент → хост: хочу войти (ник, версия протокола)
  WELCOME: 'welcome',   // хост → клиент: принят (id, выданный ник, лобби, старт уже идёт?)
  CARD: 'card',         // каждый → всем: карточка игрока {name, ready, admin, team, loadout}
  LOBBY: 'lobby',       // хост → всем: настройки лобби
  START: 'start',       // хост → всем: старт боя + полный cfg
  INPUT: 'input',       // клиент → хост: кадр управления
  SNAP: 'snap',         // хост → всем: снапшот мира
  EVENT: 'evt',         // хост → всем: события (смерть, выстрел) для эффектов и фида
  REQ: 'req',           // клиент → хост: просьба (сменить технику, готовность)
  DEC: 'dec',           // хост → всем: решение по просьбе
  KICK: 'kick',         // хост → клиент: вылет
  CHAT: 'chat',         // любой → всем
  PING: 'ping', PONG: 'pong',
  BYE: 'bye',
};

// Ограничения размера: одно сообщение действия в trystero — 16 КБ, поэтому снапшот режем квантованием.
export const LIMIT = { input: 240, card: 800, lobby: 6000, start: 14000, snap: 15000, req: 900, chat: 400 };

export const DEFAULT_LOBBY = {
  mapId: 'summer_2042',
  mode: 'TDM',
  timeLimit: 15,
  scoreLimit: 0,
  bots: 3,
  botLevel: 'easy',
  botTier: 'mixed',
  supplies: 'all',
  ff: false,
  sky: 'auto',
  // админские флаги: включать может только хост
  noReload: false,
  oneShot: false,
  god: false,
  // пул вооружения: пусто = всё разрешено
  hullsOff: [], turretsOff: [],
  // множители ТТХ: { hull: {id: {hp:1.5}}, turret: {id: {reload:0.5}} }
  tuning: { hull: {}, turret: {} },
  transport: 'trystero-nostr',
};

const now = () => Date.now();

export class NetSession extends Emitter {
  constructor() {
    super();
    this.role = null;           // 'host' | 'client'
    this.state = 'idle';        // idle | connecting | lobby | battle
    this.code = '';
    this.transport = null;
    this.me = { peerId: '', name: 'Танкист', ready: false };
    this.players = new Map();   // peerId → {peerId, name, ready, admin, team, loadout, rtt, lastSeen}
    this.lobby = { ...DEFAULT_LOBBY };
    this.started = false;
    this.cfg = null;            // полный конфиг боя (приходит с START)
    this.battle = null;
    this.seq = 0;
    this.lastInputSent = 0;
    this.hostLastSeen = 0;
    this.remoteInputs = new Map(); // peerId → {frame, t, seq, at}
    this._inputViolations = new Map();
    this.snap = null;              // последний снапшот (для применения в бою)
    this.audio = null;
    this._hb = null;
    this._snapT = 0;
    this._inT = 0;
    this._errors = 0;
  }

  get isHost() { return this.role === 'host'; }
  _setState(s) { if (this.state === s) return; this.state = s; this.emit('state', s); }
  get myName() { return this.me.name; }

  // ------------------------------------------------------------------ вход
  async host(name, lobbyPatch = {}) {
    this.role = 'host';
    this.me.name = String(name || 'Танкист').slice(0, 20);
    this.me.loadout = profile.loadout(); this.me.rank = profile.rank;
    this.code = makeCode(6);
    this.transport = createTransport(lobbyPatch.transport || DEFAULT_LOBBY.transport);
    this.lobby = { ...DEFAULT_LOBBY, ...lobbyPatch };
    this._wire();
    this._setState('connecting');
    try {
      await Promise.race([
        this.transport.createRoom(this.code),
        new Promise((_, rej) => setTimeout(() => rej(new Error('релеи не ответили за 15 с — попробуйте «Локально» или ещё раз')), 15000)),
      ]);
    } catch (e) {
      try { this.transport.leave(); } catch (e2) { /* ignore */ }
      this.transport = null; this.role = null; this._setState('idle');
      throw e;
    }
    this.players.set(this.transport.selfId, { peerId: this.transport.selfId, name: this.me.name, ready: true, admin: true, team: null, loadout: this.me.loadout, rank: this.me.rank | 0, lastSeen: now(), rtt: 0 });
    this.me.peerId = this.transport.selfId;
    this._startHeartbeat();
    this._setState('lobby');
    this.emit('lobby');
    return this.code;
  }

  async join(code, name, transportKind) {
    this.role = 'client';
    this.me.name = String(name || 'Танкист').slice(0, 20);
    this.code = normalizeCode(code);
    this.transport = createTransport(transportKind || this.lobby.transport);
    this._wire();
    this._setState('connecting');
    await this.transport.joinRoom(this.code);
    // если хост не ответил за 45 с — говорим прямо, а не висим вечно
    setTimeout(() => { if (this.role === 'client' && this.state === 'connecting') { this.connectError = 'хост не ответил за 45 с'; this.emit('state', 'connecting'); } }, 45000);
    this.me.peerId = this.transport.selfId;
    this._startHeartbeat();
    // стучимся, пока не позовут: хост мог ещё не подняться
    this._hello();
    // стучимся, пока не позовут: карточка хоста в списке — ещё не приглашение, поэтому условие — отсутствие WELCOME
    this._helloRetry = setInterval(() => { if (!this.hostPeer) this._hello(); }, 2000);
    setTimeout(() => { if (this._helloRetry) { clearInterval(this._helloRetry); this._helloRetry = null; } }, 120000);
    return this.code;
  }

  leave() {
    try { this.transport && this.transport.broadcast({ t: MSG.BYE, v: PROTO }); } catch (e) { /* ignore */ }
    clearInterval(this._hb); this._hb = null;
    if (this._helloRetry) { clearInterval(this._helloRetry); this._helloRetry = null; }
    try { this.transport && this.transport.leave(); } catch (e) { /* ignore */ }
    this.transport = null;
    this.players.clear();
    this.role = null; this.started = false; this.battle = null; this.snap = null;
    this._setState('idle');
    this.emit('lobby');
  }

  _wire() {
    const tr = this.transport;
    tr.onMessage((peerId, data) => this._onMessage(peerId, data));
    tr.onPeerJoin((peerId) => this._onPeerJoin(peerId));
    tr.onPeerLeave((peerId) => this._onPeerLeave(peerId));
  }

  _send(peerId, t, payload) {
    const m = { t, v: PROTO, ...payload };
    const size = JSON.stringify(m).length;
    if (size > 15000) { console.warn('[net] сообщение слишком большое, отброшено:', t, size); return; }
    try { peerId ? this.transport.send(peerId, m) : this.transport.broadcast(m); } catch (e) { /* пир мог отвалиться */ }
  }

  // ------------------------------------------------------------------ ники
  // Хост выдаёт уникальные имена: второй «Вася» становится «Вася (1)», третий — «Вася (2)».
  uniqueName(want, ignorePeer) {
    const base = String(want || 'Танкист').trim().slice(0, 20) || 'Танкист';
    const used = new Set([...this.players.values()].filter(p => p.peerId !== ignorePeer).map(p => p.name.toLowerCase()));
    if (!used.has(base.toLowerCase())) return base;
    for (let i = 1; i < 100; i++) {
      const cand = `${base} (${i})`;
      if (!used.has(cand.toLowerCase())) return cand;
    }
    return base + ' (' + Math.floor(Math.random() * 900 + 100) + ')';
  }

  // ------------------------------------------------------------------ хост-действия
  setLobby(patch) {
    if (!this.isHost) return false;
    this.lobby = { ...this.lobby, ...patch };
    this._send(null, MSG.LOBBY, { lobby: this.lobby });
    this.emit('lobby');
    return true;
  }

  kick(peerId, reason = 'исключён хостом') {
    if (!this.isHost) return false;
    this._send(peerId, MSG.KICK, { reason });
    this.emit('kicked', peerId, reason);
    setTimeout(() => this._dropPeer(peerId), 120);
    return true;
  }

  start(cfg) {
    if (!this.isHost) return false;
    const players = [...this.players.values()].map(p => ({
      peerId: p.peerId, name: p.name, team: p.team, ready: !!p.ready, loadout: p.loadout || profile.loadout(), rank: p.rank | 0,
    }));
    this.cfg = { ...cfg, net: { proto: PROTO, host: this.me.peerId, players, bots: Array.isArray(cfg.netBots) ? cfg.netBots : [], lobby: this.lobby } };
    this.started = true;
    this._send(null, MSG.START, { cfg: this.cfg });
    this.emit('start', this.cfg);
    return true;
  }

  // ------------------------------------------------------------------ клиент-действия
  setReady(v) { // v1.1: готовность убрана как лишний шаг; оставлено для совместимости
    return;
    if (this.isHost) return;
    this.me.ready = !!v;
    this._send(null, MSG.CARD, { name: this.me.name, ready: this.me.ready });
    this.emit('lobby');
  }

  request(kind, payload) {
    if (this.isHost) return;
    this._send(null, MSG.REQ, { kind, payload });
  }

  chat(text) {
    const s = String(text || '').slice(0, 200);
    if (!s) return;
    this._send(null, MSG.CHAT, { from: this.me.name, text: s });
    this.emit('chat', { from: this.me.name, text: s, self: true });
  }

  // ------------------------------------------------------------------ приём сообщений
  _onMessage(peerId, m) {
    if (!m || typeof m !== 'object') return;
    if (m.v && m.v !== PROTO) { this.emit('incompatible', peerId, m.v); return; }
    const p = this.players.get(peerId);
    if (p) p.lastSeen = now();

    switch (m.t) {
      case MSG.HELLO: {
        if (!this.isHost) return;
        // повторный стук от уже принятого игрока: отвечаем только свежим состоянием, но НЕ заводим
        // его заново — иначе клиент получает WELCOME со cfg на каждый HELLO и пересоздаёт бой (был баг: 8 стартов подряд)
        if (this.players.has(peerId)) {
          this._send(peerId, MSG.CARD, { peerId, name: this.players.get(peerId).name, ready: !!this.players.get(peerId).ready, admin: false });
          return;
        }
        const name = this.uniqueName(m.name, peerId);
        const card = { peerId, name, ready: false, admin: false, team: null, loadout: m.loadout || null, rank: m.rank | 0, lastSeen: now(), rtt: 0 };
        this.players.set(peerId, card);
        this._send(peerId, MSG.WELCOME, {
          name, host: this.me.name, hostId: this.me.peerId, peerId,
          lobby: this.lobby,
          started: this.started,
          cfg: this.started ? this.cfg : null,
          players: [...this.players.values()].map(x => ({ peerId: x.peerId, name: x.name, ready: x.ready, admin: x.admin, team: x.team })),
        });
        this._send(null, MSG.CARD, { peerId, name, ready: false, admin: false });
        this.emit('peer', peerId, name);
        this.emit('lobby');
        return;
      }
      case MSG.WELCOME: {
        if (this.isHost) return;
        if (this._helloRetry) { clearInterval(this._helloRetry); this._helloRetry = null; }
        this.me.name = m.name || this.me.name;
        this.hostPeer = m.hostId || m.host; // peerId хоста (раньше здесь было имя — ввод гостя терялся)
        this.hostName = m.host;
        if (this._helloRetry) { clearInterval(this._helloRetry); this._helloRetry = null; }
        this.lobby = { ...DEFAULT_LOBBY, ...(m.lobby || {}) };
        this.players.set(peerId, { peerId, name: m.host, ready: true, admin: true, team: null, lastSeen: now(), rtt: 0 });
        for (const x of m.players || []) if (!this.players.has(x.peerId)) this.players.set(x.peerId, { ...x, lastSeen: now(), rtt: 0 });
        this.hostLastSeen = now();
        this.connectError = null;
        this._setState('lobby');
        this.emit('joined', this.me.name);
        this.emit('lobby');
        if (m.started && m.cfg && !this.started) { this.cfg = m.cfg; this.started = true; this.emit('start', m.cfg); }
        return;
      }
      case MSG.CARD: {
        if (!p) { this.players.set(peerId, { peerId, name: m.name, ready: !!m.ready, admin: !!m.admin, team: m.team || null, lastSeen: now(), rtt: 0 }); }
        else { p.name = m.name || p.name; p.ready = !!m.ready; p.admin = !!m.admin; if (m.team !== undefined) p.team = m.team; }
        this.emit('lobby');
        return;
      }
      case MSG.LOBBY: {
        if (this.isHost) return;
        this.lobby = { ...this.lobby, ...(m.lobby || {}) };
        this.emit('lobby');
        return;
      }
      case MSG.START: {
        if (this.isHost || this.started) return; // идемпотентно: второй START не пересоздаёт бой
        this.cfg = m.cfg; this.started = true;
        this._setState('battle');
        this.emit('start', m.cfg);
        return;
      }
      case MSG.INPUT: {
        if (!this.isHost) return;
        // Валидация на хосте. Не античит, но отсекает мусор и «турбо-палец»: кадры идут не чаще 40 Гц,
        // seq строго растёт, числа конечные и в разумных пределах. Нарушения считаем, спам отбрасываем.
        const f = m.f;
        const okFrame = Array.isArray(f) && f.length >= 5
          && Number.isFinite(f[0]) && Number.isFinite(f[1]) && Number.isFinite(f[2]) && Number.isFinite(f[3])
          && (f[5] == null || Number.isFinite(f[5])) && (f[6] == null || Number.isFinite(f[6]));
        const rec = this.remoteInputs.get(peerId);
        const prevSeq = rec ? rec.seq : -1, prevAt = rec ? rec.at : 0;
        const tNow = now();
        if (!okFrame || f[0] <= prevSeq || (tNow - prevAt) < 20) {
          this._inputViolations.set(peerId, (this._inputViolations.get(peerId) || 0) + 1);
          return;
        }
        const clamp1 = (v) => Math.max(-1, Math.min(1, v));
        this.remoteInputs.set(peerId, {
          seq: f[0], at: tNow, t: tNow,
          frame: [f[0], clamp1(f[1]), clamp1(f[2]), clamp1(f[3]), !!f[4],
            f[5] == null ? null : Math.atan2(Math.sin(f[5]), Math.cos(f[5])),
            f[6] == null ? null : Math.max(-1.6, Math.min(1.6, f[6])), !!f[7]],
        });
        return;
      }
      case MSG.SNAP: {
        if (this.isHost) return;
        this.hostLastSeen = now();
        this.snap = m;
        this.emit('snapshot', m);
        return;
      }
      case MSG.EVENT: {
        if (this.isHost) return;
        if (this.clientEvent) this.clientEvent(m.e);
        this.emit('event', m.e);
        return;
      }
      case MSG.REQ: {
        if (!this.isHost) return;
        this.emit('request', peerId, m.kind, m.payload);
        return;
      }
      case MSG.DEC: {
        if (this.isHost) return;
        this.emit('decision', m.kind, m.ok, m.reason);
        return;
      }
      case MSG.KICK: {
        this.emit('kick', m.reason || 'исключён');
        return;
      }
      case MSG.CHAT: {
        this.emit('chat', { from: m.from, text: m.text });
        return;
      }
      case MSG.PING: { this._send(peerId, MSG.PONG, { t0: m.t0 }); return; }
      case MSG.PONG: {
        const rtt = now() - (m.t0 || now());
        this.myRtt = rtt;
        if (p) p.rtt = rtt; else if (peerId === this.hostPeer) this.players.set(peerId, { ...(this.players.get(peerId) || { peerId, name: this.hostName || 'хост', admin: true }), rtt });
        return;
      }
      case MSG.BYE: { this._dropPeer(peerId); return; }
      default: return;
    }
  }

  _hello(peerId) { this._send(peerId || null, MSG.HELLO, { name: this.me.name, proto: PROTO, loadout: profile.loadout(), rank: profile.rank }); }

  _onPeerJoin(peerId) {
    // Хост представляется; клиент сразу стучится именно этому пиру — ждать таймера незачем.
    if (this.isHost) { this._send(peerId, MSG.CARD, { peerId: this.me.peerId, name: this.me.name, ready: true, admin: true }); return; }
    if (this.hostPeer) return; // уже вошли — повторный стук не нужен
    this._hello(peerId);
  }

  _onPeerLeave(peerId) { this._dropPeer(peerId); }

  _dropPeer(peerId) {
    const p = this.players.get(peerId);
    if (!p) return;
    this.players.delete(peerId);
    this.remoteInputs.delete(peerId);
    this.emit('peerLeft', peerId, p.name);
    this.emit('lobby');
  }

  // ------------------------------------------------------------------ heartbeat
  // Не полагаемся на onPeerLeave библиотеки: свой пинг раз в секунду и таймаут 5 с.
  _startHeartbeat() {
    this._hb = setInterval(() => {
      if (this.isHost) this._send(null, MSG.PING, { t0: now() });
      else if (this.hostPeer) this._send(this.hostPeer, MSG.PING, { t0: now() });
      const t = now();
      for (const [peerId, p] of [...this.players]) {
        if (peerId === this.transport.selfId) continue;
        if (t - (p.lastSeen || 0) > 5000) this._dropPeer(peerId);
      }
      if (!this.isHost && this.hostPeer && t - (this.hostLastSeen || t) > 7000) {
        // хост молчит: не рвём сразу, но говорим UI честно
        this.emit('hostLost');
        this.hostLastSeen = t;
      }
    }, 1000);
  }

  // ------------------------------------------------------------------ бой
  attachBattle(battle) {
    this.battle = battle;
    battle.netSession = this;
    battle.netClient = !this.isHost;
    battle.netIds = battle.netIds || new Map();
    this.emit('battle', battle);
  }

  // хост: снапшот мира всем клиентам (собирает battleNet)
  // Повторная выдача конфига конкретному пиру (опоздавший после старта)
  resendStart(peerId, cfg) { if (cfg) this._send(peerId, MSG.START, { cfg }); }
  sendSnapshot(snap) { this._send(null, MSG.SNAP, snap); }
  // хост: событие для эффектов/фида (смерть, старт, конец)
  sendEvent(e) { this._send(null, MSG.EVENT, { e }); }
  // клиент: собрать и отправить свой инпут (30 Гц)
  pumpClientInput(t, dtMs) {
    const tNow = now();
    if (tNow - this._inT < 33) return;
    this._inT = tNow;
    const i = t.input;
    this._send(this.hostPeer, MSG.INPUT, {
      f: [++this.seq, +i.throttle.toFixed(2), +i.steer.toFixed(2), +i.turret.toFixed(2), i.fire ? 1 : 0,
        i.turretTo == null ? null : +i.turretTo.toFixed(3), i.gunPitch == null ? null : +i.gunPitch.toFixed(3), i.center ? 1 : 0],
    });
  }

  // хост: разложить пришедшие инпуты по танкам и потушить замолчавших
  applyRemoteInputs(battle) {
    const t = now();
    for (const [peerId, rec] of this.remoteInputs) {
      const tank = battle.playerByPeer(peerId);
      if (!tank) continue;
      if (t - rec.t > 900) { tank.input.throttle = 0; tank.input.steer = 0; tank.input.turret = 0; tank.input.fire = false; continue; }
      const f = rec.frame || [];
      tank.input.throttle = f[1] || 0;
      tank.input.steer = f[2] || 0;
      tank.input.turret = f[3] || 0;
      tank.input.fire = !!f[4];
      tank.input.turretTo = f[5] == null ? null : f[5];
      tank.input.gunPitch = f[6] == null ? null : f[6];
      if (f[7]) tank.input.center = true;
    }
  }
}

// Один экземпляр на вкладку: лобби — это состояние приложения, а не экрана.
export const net = new NetSession();
