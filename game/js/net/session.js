// Room lifecycle and authority, independent of the renderer. See multiplayer-v2.md.
import { Events, VERSION, clone, record, cleanText, validId, DEFAULT_LOBBY, DEFAULT_LOADOUT,
  cleanLobby, cleanLoadout, allowedLoadout, cleanInput, emptyInput, packet, validPacket, RateLimit } from './protocol.js';
import { createTransport, makeCode, parseCode } from './transport.js';
import { HULLS, TURRETS } from '../data/stats.js';
import { validSnapshot } from './snapshot.js';
export { DEFAULT_LOBBY } from './protocol.js';

export class NetSession extends Events {
  constructor({ transportFactory = createTransport, clock = () => performance.now(), timers = true } = {}) {
    super(); this.factory = transportFactory; this.clock = clock; this.timers = timers;
    this.maps = []; this.paints = []; this.connectionOptions = {};
    this.identity = { name: 'Танкист', loadout: { ...DEFAULT_LOADOUT }, rank: 12, manualAim: true, autoAim: 'orig' };
    this.generation = 0; this.pending = new Map(); this._reset();
  }
  _reset() {
    this.state = 'idle'; this.role = null; this.selfId = ''; this.hostId = ''; this.code = ''; this.transportKind = 'trystero';
    this.players = new Map(); this.lobby = clone(DEFAULT_LOBBY); this.match = null; this.transport = null;
    this.error = ''; this.myRtt = null; this.chatLog = []; this.seq = 0; this.snapshotSeq = 0;
    this.remoteInputs = new Map(); this.rates = new Map(); this.seen = new Map(); this.banned = new Set();
    this.localJoined = false; this.entering = false; this.lastHostSeen = 0; this.pings = new Map(); this.summaryAt = 0;
    this.activeSnapshot = null; this._jobs = new Map();
    this._matchNo = 0; this._requestNo = 0; this._pingNo = 0; this.admissionNo = 0;
  }
  get isHost() { return this.role === 'host'; }
  get hostPeer() { return this.hostId; }
  get me() { return this.players.get(this.selfId) || { peerId: this.selfId, ...this.identity }; }
  get started() { return !!this.match; }
  configure({ maps = this.maps, paints = this.paints } = {}) { this.maps = maps.filter(x => x.ok !== false); this.paints = paints.map(x => typeof x === 'string' ? x : x.id); }
  setIdentity(value) { this.identity = { ...this.identity, ...value }; }
  setConnectionOptions(value) { if (this.state === 'idle') this.connectionOptions = clone(value); }
  _change() { this.emit('change'); }
  async _connect(kind, code, hosting) {
    this.leave(); const generation = ++this.generation; this.abort = new AbortController();
    this.role = hosting ? 'host' : 'client'; this.state = 'connecting'; this.transportKind = kind; this.code = code; this._change();
    const tr = this.transport = this.factory(kind, this.connectionOptions);
    this.trOffs = [tr.on('message', (id, m) => { if (generation === this.generation) this._receive(id, m); }),
      tr.on('peerLeave', id => { if (generation === this.generation) this._peerLeft(id); }),
      tr.on('peerJoin', id => { if (!hosting && generation === this.generation) this._hello(id); }),
      tr.on('error', e => { if (generation === this.generation) this.emit('notice', e.message || String(e)); })];
    let timer;
    try {
      await Promise.race([tr.open({ code, hosting, signal: this.abort.signal }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Подключение не установлено за 20 секунд. Проверьте код и выбранный способ связи.')), 20000); })]);
      if (generation !== this.generation) throw new Error('Подключение отменено');
      this.selfId = tr.selfId; this.hostId = hosting ? this.selfId : tr.hostId;
      this.lastHostSeen = this.clock();
      if (hosting) {
        const patch = this._hostPatch || {}; this._hostPatch = null;
        let l = { ...clone(DEFAULT_LOBBY), ...patch, transport: kind };
        if (this.maps.length && !this.maps.some(m => m.id === l.mapId)) l.mapId = this.maps[0].id;
        const map = this.maps.find(m => m.id === l.mapId);
        if (map && !map.modes.includes(l.mode)) l.mode = map.modes[0];
        this.lobby = cleanLobby(l, this.maps); this.players.set(this.selfId, this._card(this.selfId, this.identity.name, true));
        this.state = 'lobby'; this._change();
      } else {
        await new Promise((resolve, reject) => {
          this._welcome = { resolve, reject }; this._hello(this.hostId);
          this._helloTimer = setInterval(() => this._hello(this.hostId), 1000);
          this._welcomeTimer = setTimeout(() => reject(new Error('Хост не подтвердил вход. Проверьте код, версию игры и доступность хоста.')), 20000);
          this.abort.signal.addEventListener('abort', () => reject(new Error('Подключение отменено')), { once: true });
        });
      }
      if (this.timers) this._heartbeat = setInterval(() => this.heartbeat(), 1000);
      return code;
    } catch (e) {
      if (generation === this.generation) { this.leave(); this.error = e.message; this._change(); }
      throw e;
    } finally { clearTimeout(timer); }
  }
  host(name, patch = {}) { this.setIdentity({ name: cleanText(name || this.identity.name, 20) }); this._hostPatch = patch; const kind = patch.transport || 'trystero'; return this._connect(kind, makeCode(kind), true); }
  join(code, name) { const parsed = parseCode(code); this.setIdentity({ name: cleanText(name || this.identity.name, 20) }); return this._connect(parsed.kind, parsed.code, false); }
  _card(peerId, name, admin = false) { return { peerId, name: cleanText(name, 20) || 'Танкист', admin, team: null,
    loadout: allowedLoadout(this.identity.loadout, this.lobby, this.paints), rank: this.identity.rank | 0, inGame: false, loaded: false, rtt: null }; }
  _hello(id) { if (id && this.role === 'client' && this.state === 'connecting') this._send(id, 'hello', { ...this.identity, name: cleanText(this.identity.name, 20) }); }
  _send(id, type, data = {}, volatile = false) { return !!this.transport?.send(id, packet(type, data), { volatile }); }
  _all(type, data, volatile = false) { for (const id of this.players.keys()) if (id !== this.selfId) this._send(id, type, data, volatile); }
  _room() { return { hostId: this.hostId, lobby: this.lobby, players: [...this.players.values()], match: this.match }; }
  publishRoom() { if (!this.isHost) return; this._all('room', this._room()); this._change(); }
  _applyRoom(data) {
    if (!validId(data.hostId) || !Array.isArray(data.players) || data.players.length > 64 || !data.players.every(p => record(p) && validId(p.peerId) && typeof p.name === 'string')) return false;
    let lobby; try { lobby = cleanLobby(data.lobby, this.maps); } catch { return false; }
    const previous = this.match?.id;
    this.lobby = lobby; this.players = new Map(data.players.map(p => [p.peerId, clone(p)])); this.match = data.match ? clone(data.match) : null;
    if (previous && previous !== this.match?.id) { this.localJoined = false; this.entering = false; this.snapshotSeq = 0; this.activeSnapshot = null; this.emit('matchChanged'); }
    this._change(); return true;
  }
  uniqueName(want) {
    const base = cleanText(want, 20) || 'Танкист', used = new Set([...this.players.values()].map(p => p.name.toLocaleLowerCase()));
    if (!used.has(base.toLocaleLowerCase())) return base;
    for (let n = 1; n < 100; n++) {
      const suffix = ' (' + n + ')', name = base.slice(0, 20 - suffix.length).trimEnd() + suffix;
      if (!used.has(name.toLocaleLowerCase())) return name;
    }
    return base.slice(0, 12) + ' (' + Math.floor(Math.random() * 900 + 100) + ')';
  }
  _rate(peer, group, rate, burst) { const key = peer + ':' + group; let r = this.rates.get(key); if (!r) this.rates.set(key, r = new RateLimit(rate, burst)); return r.allow(this.clock()); }
  _receive(peer, m) {
    if (!validId(peer)) return;
    if (m?.type === 'hello' && m.v !== VERSION && this.isHost) { this._send(peer, 'kick', { reason: 'Версии игры различаются. Обновите страницу у всех участников.' }); return; }
    if (!validPacket(m)) return;
    if (!this._rate(peer, 'all', 90, 140)) return;
    const { type, data } = m;
    if (this.isHost) {
      if (this.banned.has(peer)) return;
      if (type === 'hello') {
        if (!this._rate(peer, 'hello', 1, 4)) return;
        if (!this.players.has(peer)) {
          if (this.players.size >= 64) { this._send(peer, 'kick', { reason: 'В комнате уже 64 участника' }); return; }
          const card = this._card(peer, this.uniqueName(data.name));
          card.loadout = allowedLoadout(data.loadout, this.lobby, this.paints); card.rank = Math.max(0, Math.min(26, data.rank | 0));
          this.players.set(peer, card);
        }
        this.seen.set(peer, this.clock()); this._send(peer, 'welcome', this._room()); this.publishRoom(); return;
      }
      if (!this.players.has(peer)) return;
    } else {
      if (peer !== (this.hostId || this.transport?.hostId)) return;
      if (type === 'welcome') {
        if (this.state !== 'connecting' || !this._applyRoom(data) || !this.players.has(this.selfId)) return;
        this.hostId = peer; this.state = 'lobby'; clearInterval(this._helloTimer); clearTimeout(this._welcomeTimer);
        this._welcome?.resolve(); this._welcome = null; this._change();
      } else if (type === 'room') {
        if (this.state !== 'lobby' || !this._applyRoom(data)) return;
      } else if (type === 'kick' || type === 'closed') {
        const reason = cleanText(data.reason) || 'Комната закрыта'; this._welcome?.reject(new Error(reason));
        this.leave(); this.error = reason; this.emit('closed', reason); this._change(); return;
      } else if (!this.players.has(this.selfId)) return;
      this.lastHostSeen = this.clock();
    }
    this.seen.set(peer, this.clock());
    switch (type) {
      case 'ping': if (Number.isSafeInteger(data.id)) this._send(peer, 'pong', { id: data.id }); break;
      case 'pong': {
        const key = peer + ':' + data.id, at = this.pings.get(key); if (at == null) break;
        this.pings.delete(key); const rtt = Math.round(this.clock() - at);
        if (rtt >= 0 && rtt < 12000) { const p = this.players.get(peer); if (p) p.rtt = rtt; if (!this.isHost) this.myRtt = rtt; this._change(); } break;
      }
      case 'bye': if (this.isHost) this._peerLeft(peer); break;
      case 'closed': case 'kick': if (!this.isHost) { const reason = cleanText(data.reason) || 'Комната закрыта'; this.leave(); this.error = reason; this.emit('closed', reason); this._change(); } break;
      case 'input': {
        if (!this.isHost || !this.players.get(peer)?.loaded || data.matchId !== this.match?.id || !this._rate(peer, 'input', 40, 12)) break;
        const frame = cleanInput(data); if (!frame || frame.seq <= (this.remoteInputs.get(peer)?.seq || 0)) break;
        this.remoteInputs.set(peer, { ...frame, at: this.clock() }); break;
      }
      case 'request': {
        if (!this.isHost || !Number.isSafeInteger(data.id) || !this._rate(peer, 'request', 8, 12)) break;
        const key = peer + ':' + data.id;
        if (this._jobs.has(key)) { this._jobs.get(key).then(res => this._send(peer, 'decision', { id: data.id, ...res })); break; }
        const job = this._action(peer, data.kind, data.payload).catch(e => ({ ok: false, reason: e.message || 'Запрос отклонён' })); this._jobs.set(key, job);
        if (this._jobs.size > 256) this._jobs.delete(this._jobs.keys().next().value);
        job.then(res => this._send(peer, 'decision', { id: data.id, ...res })); break;
      }
      case 'decision': {
        if (this.isHost) break; const p = this.pending.get(data.id); if (!p) break;
        clearTimeout(p.timer); this.pending.delete(data.id); p.resolve(data); break;
      }
      case 'snapshot': if (!this.isHost && this.localJoined && data.matchId === this.match?.id && validSnapshot(data) && data.seq > this.snapshotSeq) {
        this.snapshotSeq = data.seq; this.activeSnapshot = data; this.emit('snapshot', data);
      } break;
      case 'event': if (!this.isHost && this.localJoined && data.matchId === this.match?.id) this.emit('event', data.event); break;
      case 'chat': {
        if (this.isHost) { if (this._rate(peer, 'chat', 1.5, 4)) this._chat(peer, data.text, data.team === true); }
        else this._chatReceived(data); break;
      }
    }
  }
  setLobby(patch) {
    if (!this.isHost) return false;
    // The current match keeps an immutable copy. New settings apply at the next start.
    this.lobby = cleanLobby({ ...this.lobby, ...patch }, this.maps);
    for (const p of this.players.values()) p.loadout = allowedLoadout(p.loadout, this.lobby, this.paints);
    this.publishRoom(); return true;
  }
  startMatch() {
    if (!this.isHost || this.entering) return false;
    if (this.localJoined) { this.emit('matchChanged'); this.localJoined = false; }
    for (const p of this.players.values()) { p.inGame = false; p.loaded = false; }
    const l = cleanLobby(this.lobby, this.maps), bots = [];
    for (let i = 0; i < l.bots; i++) {
      const mod = l.botTier === 'mine' ? this.me.loadout.hullMod : l.botTier === 'mixed' ? i % 4 : Number(l.botTier);
      bots.push({ peerId: null, netId: 'bot:' + i, name: 'Бот ' + (i + 1), team: null, rank: mod * 6,
        loadout: allowedLoadout({ hull: HULLS[i % HULLS.length], turret: TURRETS[i % TURRETS.length], hullMod: mod, turretMod: mod, paint: 'colormap' }, l, this.paints) });
    }
    if (l.mode !== 'DM') for (let i = 0; i < bots.length; i++) bots[i].team = i % 2 ? 'blue' : 'red';
    this.match = { id: this.code + ':' + (++this._matchNo), running: true, score: { red: 0, blue: 0 }, timeLeft: l.timeLimit ? l.timeLimit * 60 : null,
      players: [], bots, cfg: { mapId: l.mapId, mode: l.mode, timeLimit: l.timeLimit, scoreLimit: l.scoreLimit, bots: 0,
        maxPlayers: Math.max(8, this.players.size + bots.length), botLevel: l.botLevel, supplies: l.supplies, ff: l.ff,
        sky: l.sky === 'auto' ? null : l.sky, theme: l.theme, tod: l.tod, net: { lobby: clone(l) } } };
    this.remoteInputs.clear(); this.snapshotSeq = 0; this.publishRoom(); return true;
  }
  _teamFor() { const active = [...(this.match?.players || []), ...(this.match?.bots || [])]; return active.filter(p => p.team === 'red').length <= active.filter(p => p.team === 'blue').length ? 'red' : 'blue'; }
  async _action(peer, kind, payload) {
    const p = this.players.get(peer); if (!p) return { ok: false, reason: 'Игрок не в комнате' };
    if (kind === 'enter') {
      if (!this.match) return { ok: false, reason: 'Хост ещё не начал бой' };
      if (!p.inGame) {
        p.inGame = true; p.loaded = false; p.team = this.match.cfg.mode === 'DM' ? null : (p.team || this._teamFor());
        p.loadout = allowedLoadout(p.loadout, this.match.cfg.net.lobby, this.paints);
        const card = { ...clone(p), netId: peer };
        this.match.players.push(card);
        try { if (peer !== this.selfId) await this.onEnterPlayer?.(card); }
        catch (e) { p.inGame = false; this.match.players = this.match.players.filter(x => x.peerId !== peer); throw e; }
      }
      this.publishRoom(); return { ok: true, match: clone(this.match) };
    }
    if (kind === 'exit') {
      if (p.inGame) { p.inGame = false; p.loaded = false; this.remoteInputs.delete(peer); this.match.players = this.match.players.filter(x => x.peerId !== peer); this.emit('playerLeft', peer); this.publishRoom(); }
      return { ok: true };
    }
    if (kind === 'loaded') { if (payload?.matchId !== this.match?.id || !p.inGame) return { ok: false }; p.loaded = true; this.publishRoom(); return { ok: true }; }
    if (kind === 'team' && !p.inGame) { p.team = payload === 'red' || payload === 'blue' ? payload : null; this.publishRoom(); return { ok: true }; }
    if (kind === 'loadout') {
      const lo = cleanLoadout(payload, p.inGame ? this.match.cfg.net.lobby : this.lobby, this.paints);
      if (!lo) return { ok: false, reason: 'Эта техника запрещена правилами комнаты' };
      if (p.inGame) {
        if (!this.onRequest) return { ok: false, reason: 'Бой ещё загружается' };
        const res = await this.onRequest(peer, kind, lo); if (!res?.ok) return res || { ok: false };
      }
      p.loadout = lo; this.publishRoom(); return { ok: true, reason: p.inGame ? 'Техника изменится при возрождении' : '' };
    }
    if (p.inGame && p.loaded && ['supply', 'dropFlag', 'selfDestruct'].includes(kind)) {
      if (kind === 'supply' && !['medkit', 'da', 'dd', 'nitro', 'mine'].includes(payload)) return { ok: false };
      return await this.onRequest?.(peer, kind, payload) || { ok: false, reason: 'Бой не готов' };
    }
    return { ok: false, reason: 'Действие недоступно' };
  }
  request(kind, payload = null) {
    if (this.state !== 'lobby') return Promise.resolve({ ok: false, reason: 'Нет соединения' });
    if (this.isHost) return this._action(this.selfId, kind, payload).catch(e => ({ ok: false, reason: e.message }));
    const id = ++this._requestNo || (this._requestNo = 1);
    return new Promise(resolve => { const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, reason: 'Хост не ответил на запрос' }); }, 15000);
      this.pending.set(id, { resolve, timer }); this._send(this.hostId, 'request', { id, kind, payload }); });
  }
  async enterMatch() {
    if (this.entering || this.localJoined) return;
    const admission = ++this.admissionNo;
    this.entering = true; this._change();
    const res = await this.request('enter');
    if (admission !== this.admissionNo || this.state !== 'lobby') return;
    if (!res.ok) { this.entering = false; this.emit('notice', res.reason || 'Не удалось войти'); this._change(); return; }
    this.match = res.match; this.snapshotSeq = 0; this.activeSnapshot = null;
    this.localJoined = true; this.emit('enter', clone(res.match));
  }
  async markLoaded(id) {
    if (id !== this.match?.id) return;
    const admission = this.admissionNo; this.entering = false;
    const res = await this.request('loaded', { matchId: id });
    if (admission === this.admissionNo && res.ok) { this.localJoined = true; this._change(); }
  }
  exitMatch() { ++this.admissionNo; this.localJoined = false; this.entering = false; this.activeSnapshot = null; return this.request('exit'); }
  setTeam(team) { return this.request('team', team); }
  setLoadout(lo) { return this.request('loadout', lo); }
  kick(peer) { if (!this.isHost || peer === this.selfId) return; this.banned.add(peer); this._send(peer, 'kick', { reason: 'Хост исключил вас из комнаты' }); this._peerLeft(peer); setTimeout(() => this.transport?.closePeer(peer), 100); }
  _peerLeft(peer) {
    if (this.isHost) { if (!this.players.has(peer)) return; this.players.delete(peer); this.remoteInputs.delete(peer); this.seen.delete(peer);
      if (this.match) this.match.players = this.match.players.filter(x => x.peerId !== peer); this.emit('playerLeft', peer); this.publishRoom();
    } else if (peer === this.hostId && this.state === 'lobby') { const reason = 'Связь с хостом потеряна. Бой остановлен.'; this.leave(); this.error = reason; this.emit('closed', reason); this._change(); }
  }
  chat(text, team = false) { if (this.state !== 'lobby') return; if (this.isHost) this._chat(this.selfId, text, team); else this._send(this.hostId, 'chat', { text: cleanText(text), team }); }
  _chat(peer, text, team) {
    const from = this.players.get(peer); text = cleanText(text); if (!from || !text) return;
    const message = { peerId: peer, from: from.name, text, team: !!(team && from.team), teamId: from.team };
    for (const p of this.players.values()) if (p.peerId !== this.selfId && (!message.team || p.team === from.team)) this._send(p.peerId, 'chat', message);
    if (!message.team || this.me.team === from.team) this._chatReceived(message);
  }
  _chatReceived(m) { if (typeof m.text !== 'string' || typeof m.from !== 'string') return; const c = { peerId: m.peerId, from: cleanText(m.from, 28), text: cleanText(m.text), team: m.team === true }; this.chatLog.push(c); if (this.chatLog.length > 80) this.chatLog.shift(); this.emit('chat', c); }
  sendInput(input) {
    if (this.isHost || !this.localJoined) return; const frame = cleanInput({ seq: ++this.seq, input }); if (frame) this._send(this.hostId, 'input', { matchId: this.match.id, ...frame }, true);
  }
  inputFor(peer) { const rec = this.remoteInputs.get(peer); return rec && this.clock() - rec.at < 500 ? rec : { seq: rec?.seq || 0, input: emptyInput() }; }
  sendSnapshot(data) { if (!this.isHost || !this.match) return; this._all('snapshot', { ...data, matchId: this.match.id }, true); }
  sendEvent(event) { if (this.isHost && this.match) this._all('event', { matchId: this.match.id, event }); }
  updateSummary(score, timeLeft) { if (!this.isHost || !this.match) return; this.match.score = { ...score }; this.match.timeLeft = timeLeft; if (this.clock() - this.summaryAt > 1500) { this.summaryAt = this.clock(); this.publishRoom(); } }
  heartbeat() {
    if (this.state !== 'lobby') return; const now = this.clock();
    for (const [key, at] of this.pings) if (now - at > 12000) this.pings.delete(key);
    const ids = this.isHost ? [...this.players.keys()].filter(id => id !== this.selfId) : [this.hostId];
    for (const id of ids) { const seq = ++this._pingNo || (this._pingNo = 1); this.pings.set(id + ':' + seq, now); this._send(id, 'ping', { id: seq });
      const last = this.isHost ? this.seen.get(id) ?? now : this.lastHostSeen;
      if (now - last > 12000) this._peerLeft(id);
    }
  }
  pingOf(peer) { if (peer === this.hostId) return this.isHost ? 0 : this.myRtt; if (peer === this.selfId && !this.isHost) return this.myRtt; return this.players.get(peer)?.rtt ?? null; }
  inviteUrl(base = globalThis.location?.href || 'https://example.invalid/game/') { const u = new URL(base); u.search = ''; u.hash = ''; u.searchParams.set('room', this.code); return u.href; }
  leave() {
    if (this.transport) { if (this.isHost) this._all('closed', { reason: 'Хост закрыл комнату' }); else this._send(this.hostId, 'bye'); }
    ++this.generation; this.abort?.abort(); clearInterval(this._heartbeat); clearInterval(this._helloTimer); clearTimeout(this._welcomeTimer);
    this._welcome?.reject(new Error('Подключение отменено')); this._welcome = null;
    for (const { resolve, timer } of this.pending.values()) { clearTimeout(timer); resolve({ ok: false, reason: 'Соединение закрыто' }); } this.pending.clear();
    for (const off of this.trOffs || []) off(); this.trOffs = []; this.transport?.leave();
    this.onRequest = null; this.onEnterPlayer = null; this._reset(); this._change();
  }
}
export const net = new NetSession();
