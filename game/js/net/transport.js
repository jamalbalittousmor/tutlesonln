// Транспортный слой мультиплеера.
//
// Правило: игровая логика (лобби, хост-авторитет, синхронизация) общается ТОЛЬКО с этим интерфейсом.
// Конкретная технология — сменный адаптер: trystero-nostr (настоящий P2P через публичные релеи),
// trystero-bt (BitTorrent-трекеры как сигналинг) и local (BroadcastChannel — тот же браузер, для тестов).
// Интерфейс намеренно маленький: создать/войти в комнату, отправка, приём, состав пиров.

// Контракт. Адаптеры наследуются от него, но игра типы не проверяет — важно только наличие методов.
export class ITransport {
  /** Хост создаёт комнату. Возвращает код, который раздаём игрокам. */
  async createRoom(code) { throw new Error('not implemented'); }
  /** Клиент входит в комнату по коду. */
  async joinRoom(code) { throw new Error('not implemented'); }
  /** Личное сообщение конкретному пиру. */
  send(peerId, data) { throw new Error('not implemented'); }
  /** Всем пирам комнаты. */
  broadcast(data) { throw new Error('not implemented'); }
  /** Сообщение от пира. */
  onMessage(cb) { throw new Error('not implemented'); }
  onPeerJoin(cb) { throw new Error('not implemented'); }
  onPeerLeave(cb) { throw new Error('not implemented'); }
  /** Живой состав комнаты на текущий момент. */
  getPeers() { throw new Error('not implemented'); }
  /** Мой идентификатор в комнате. */
  get selfId() { throw new Error('not implemented'); }
  /** Выйти и закрыть каналы. */
  leave() { throw new Error('not implemented'); }
}

const RELAYS = [
  'wss://relay.damus.io', 'wss://nos.lol', 'wss://nostr.mom', 'wss://relay.primal.net', 'wss://relay.snort.social',
];
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // без похожих 0/o/1/l/i — код диктуют голосом
export function makeCode(len = 6) {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}
export function normalizeCode(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
}

// ------------------------------------------------------------------ local (BroadcastChannel)
// Тот же браузер, разные вкладки/окна. Нужен для стенда: два клиента без интернета и без WebRTC.
// Реальная польза для игрока: проверить лобби на одной машине и расшарить экран другу в дискорде.
export class LocalTransport extends ITransport {
  constructor() {
    super();
    this.kind = 'local';
    this.me = 'l' + Math.random().toString(36).slice(2, 8);
    this.room = null;
    this.ch = null;
    this.peers = new Set();
    this.msgCb = null; this.joinCb = null; this.leaveCb = null;
    this.lastSeen = new Map();
    this.hb = null;
  }
  get selfId() { return this.me; }
  _open(code) {
    this.room = code;
    this.ch = new BroadcastChannel('to2011-' + code);
    this.ch.onmessage = (e) => this._onPacket(e.data);
    this.hb = setInterval(() => {
      this._post({ t: 'hb', from: this.me });
      const now = Date.now();
      for (const [id, t] of [...this.lastSeen]) {
        if (now - t > 4000) { this.lastSeen.delete(id); this.peers.delete(id); this.leaveCb && this.leaveCb(id); }
      }
    }, 1000);
    this._post({ t: 'hb', from: this.me });
  }
  _post(pkt) { if (this.ch) { pkt.room = this.room; this.ch.postMessage(pkt); } }
  _onPacket(pkt) {
    if (!pkt || pkt.from === this.me) return;
    if (pkt.to && pkt.to !== this.me) return;
    if (pkt.t === 'hb' || pkt.t === 'msg') {
      const known = this.peers.has(pkt.from);
      this.lastSeen.set(pkt.from, Date.now());
      if (!known) { this.peers.add(pkt.from); this.joinCb && this.joinCb(pkt.from); if (pkt.t === 'hb') this._post({ t: 'hb', from: this.me }); }
      if (pkt.t === 'msg' && this.msgCb) this.msgCb(pkt.from, pkt.data);
    } else if (pkt.t === 'bye') {
      this.lastSeen.delete(pkt.from); this.peers.delete(pkt.from); this.leaveCb && this.leaveCb(pkt.from);
    }
  }
  async createRoom(code) { this._open(code); return code; }
  async joinRoom(code) { this._open(code); return code; }
  send(peerId, data) { this._post({ t: 'msg', from: this.me, to: peerId, data }); }
  broadcast(data) { this._post({ t: 'msg', from: this.me, data }); }
  onMessage(cb) { this.msgCb = cb; }
  onPeerJoin(cb) { this.joinCb = cb; }
  onPeerLeave(cb) { this.leaveCb = cb; }
  getPeers() { return [...this.peers]; }
  leave() {
    this._post({ t: 'bye', from: this.me });
    clearInterval(this.hb); this.hb = null;
    if (this.ch) { try { this.ch.close(); } catch (e) { /* ignore */ } }
    this.ch = null; this.peers.clear(); this.lastSeen.clear();
  }
}

// ------------------------------------------------------------------ trystero (настоящий WebRTC)
// Один адаптер на все стратегии trystero: разница только в том, какой модуль отдаёт joinRoom
// (nostr — публичные релеи, bt — BitTorrent-трекеры). Сам игровой трафик во всех случаях идёт
// напрямую между браузерами по DataChannel, релей нужен только для рукопожатия.
export class TrysteroTransport extends ITransport {
  constructor(strategy = 'nostr', appId = 'to2011-demo.example') {
    super();
    this.kind = 'trystero-' + strategy;
    this.strategy = strategy; // пока только nostr: остальные стратегии не вендорены
    this.appId = appId;
    this.room = null;
    this.action = null;
    this.me = null;
    this.msgCb = null; this.joinCb = null; this.leaveCb = null;
  }
  get selfId() { return this.me; }
  async _load() {
    return import('../../lib/trystero/nostr/index.mjs');
  }
  async _open(code) {
    const mod = await this._load();
    this.me = mod.selfId || 'self';
    // Свой список релеев. ВАЖНО: в этой версии trystero он читается из relayConfig.urls
    // (старый ключ relayUrls молча игнорируется — из-за этого играли дефолтные мёртвые релеи).
    this.room = mod.joinRoom({ appId: this.appId + ':' + this.strategy, relayConfig: { urls: RELAYS, warnOnRelayFailure: false } }, code);
    // API trystero 0.26: makeAction отдаёт объект действия, а не пару функций
    const act = this.room.makeAction('m');
    this.action = act;
    act.onMessage = (data, meta) => { if (globalThis.__netDebug) console.log('[net] recv', data && data.t); if (this.msgCb) this.msgCb(meta && meta.peerId, data); };
    // В этой версии trystero onPeerJoin/onPeerLeave — свойства-сеттеры, а не методы: присваиваем.
    this._relayStatus = mod.getRelaySockets ? () => { try { const s = mod.getRelaySockets(); return Object.keys(s || {}).filter((u) => s[u] && s[u].readyState === 1).length; } catch (e) { return 0; } } : null;
    this.room.onPeerJoin = (id) => { if (this.joinCb) this.joinCb(id); };
    this.room.onPeerLeave = (id) => { if (this.leaveCb) this.leaveCb(id); };
  }
  async createRoom(code) { await this._open(code); return code; }
  async joinRoom(code) { await this._open(code); return code; }
  send(peerId, data) { if (this.action) this.action.send(data, { target: peerId }).catch(() => { /* пир мог отвалиться */ }); }
  broadcast(data) { if (this.action) this.action.send(data).catch(() => { /* нет активных пиров */ }); }
  onMessage(cb) { this.msgCb = cb; }
  onPeerJoin(cb) { this.joinCb = cb; }
  onPeerLeave(cb) { this.leaveCb = cb; }
  getPeers() { try { return Object.keys(this.room ? this.room.getPeers() : {}); } catch (e) { return []; } }
  get relaysOpen() { return this._relayStatus ? this._relayStatus() : -1; }
  leave() { try { this.room && this.room.leave(); } catch (e) { /* ignore */ } this.room = null; this.action = null; }
}

export const TRANSPORTS = [
  { id: 'trystero-nostr', label: 'Через интернет · Trystero (Nostr)', hint: 'Друзья в разных сетях: рукопожатие через публичные Nostr-релеи, дальше прямой WebRTC' },
  { id: 'local', label: 'Локально · вкладки одного браузера', hint: 'Только окна/вкладки ОДНОГО браузера на этой машине. Два разных браузера так не соединятся' },
];

export function createTransport(id) {
  if (id === 'local') return new LocalTransport();
  return new TrysteroTransport('nostr');
}
