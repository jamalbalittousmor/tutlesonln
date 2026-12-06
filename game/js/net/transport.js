// Multiplayer v2 transports. This module has no game, profile, or rendering dependencies.
// All adapters expose a logical star: clients can address only the discovered host.

const APP_ID = 'to2011-demo-v2';
const WIRE = 'to2011-transport-v2';
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // No I, L, O, 0, or 1.
const PREFIXES = { peerjs: 'P', trystero: 'N', local: 'L' };
const KINDS = { P: 'peerjs', N: 'trystero', L: 'local' };
const MAX_BYTES = 128 * 1024;
const HIGH_WATER = 64 * 1024;
const MAX_QUEUE = 64;
const MAX_PEERS = 64;
const OPEN_TIMEOUT = 20_000;
const PEER_TIMEOUT = 12_000;
const PEER_FRAME_BYTES = 16 * 1024;
const PEER_FRAME_HEADER = 16;
const PEER_FRAME_MAGIC = 0x544f3200; // TO2 + NUL; transport framing, never a game packet.
const RELAYS = Object.freeze([
  'wss://relay.damus.io', 'wss://nos.lol', 'wss://nostr.mom',
  'wss://relay.primal.net', 'wss://relay.snort.social',
]);
const RELAY_QUORUM = 2;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const TRANSPORTS = Object.freeze([
  { id: 'trystero', label: 'Через интернет · Trystero (Nostr)', hint: 'По умолчанию: сигнализация через публичные Nostr-релеи, игровой трафик — напрямую по WebRTC' },
  { id: 'peerjs', label: 'Через интернет · PeerJS', hint: 'Альтернатива через PeerServer; публичный сервер может быть недоступен — укажите свой в настройках' },
  { id: 'local', label: 'Локально · вкладки одного origin', hint: 'BroadcastChannel: вкладки одного origin и раздела хранения браузера, только на этой машине' },
]);

function transportError(kind, code, message, extra = {}) {
  return Object.assign(new Error(message), { name: 'TransportError', transport: kind, code, ...extra });
}

function aborted(kind) {
  return Object.assign(new Error('Подключение отменено.'), { name: 'AbortError', transport: kind, code: 'aborted' });
}

function randomId(length = 20) {
  if (!globalThis.crypto?.getRandomValues) throw new Error('Для кодов комнаты нужен crypto.getRandomValues (HTTPS или localhost).');
  const limit = 256 - (256 % ALPHABET.length);
  const bytes = new Uint8Array(Math.max(32, length * 2));
  let result = '';
  while (result.length < length) {
    globalThis.crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte < limit) result += ALPHABET[byte % ALPHABET.length];
      if (result.length === length) break;
    }
  }
  return result;
}

export function makeCode(kind = 'trystero') {
  if (!Object.hasOwn(PREFIXES, kind)) throw new Error('Неизвестный транспорт комнаты.');
  return PREFIXES[kind] + '-' + randomId(8);
}

export function parseCode(input) {
  if (typeof input !== 'string') throw new Error('Введите код комнаты вида P-ABCDEFGH, N-ABCDEFGH или L-ABCDEFGH.');
  const value = input.trim().toUpperCase().replace(/[‐‑‒–—−]/g, '-').replace(/\s+/g, '');
  const match = new RegExp('^([PNL])-?([' + ALPHABET + ']{8})$').exec(value);
  if (!match) throw new Error('Некорректный код комнаты: нужен префикс P-, N- или L- и 8 символов без I/L/O/0/1.');
  return { kind: KINDS[match[1]], code: match[1] + '-' + match[2] };
}

export function normalizeCode(input) { return parseCode(input).code; }

function jsonPacket(value) {
  const text = JSON.stringify(value);
  if (typeof text !== 'string' || text.length > MAX_BYTES) throw new Error('invalid-json');
  const bytes = encoder.encode(text).byteLength;
  if (bytes > MAX_BYTES) throw new Error('message-too-large');
  return { text, bytes };
}

function readJson(text) {
  if (typeof text !== 'string' || text.length > MAX_BYTES || encoder.encode(text).byteLength > MAX_BYTES) throw new Error('invalid-json');
  return JSON.parse(text);
}

function controlPacket(type, fields = {}) { return jsonPacket({ transport: WIRE, type, ...fields }); }
function validId(id) { return typeof id === 'string' && id.length > 0 && id.length <= 128; }
function ignore() {}
const closingRTC = new WeakSet();

function closeRTC(pc) {
  if (!pc || closingRTC.has(pc)) return;
  closingRTC.add(pc);
  try {
    pc.close();
    // Native close() need not fire connectionstatechange. Let the pinned vendor release
    // its handshake, ICE, transfer, and shared-peer timers immediately as well.
    pc.dispatchEvent(new Event('connectionstatechange'));
  } finally { closingRTC.delete(pc); }
}

function listen(target, event, fn, cleanups) {
  target.on(event, fn);
  cleanups.push(() => {
    if (typeof target.off === 'function') target.off(event, fn);
    else target.removeListener?.(event, fn);
  });
}

function listenDOM(target, event, fn, cleanups) {
  target.addEventListener(event, fn);
  cleanups.push(() => target.removeEventListener(event, fn));
}

function cleanAll(cleanups) {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { cleanup(); } catch { /* Continue disposing the remaining owned resources. */ }
  }
}

// Also exported for callers that previously used the adapter classes directly.
export class ITransport {
  constructor(kind, options = {}) {
    this.kind = kind;
    this.options = options;
    this.selfId = null;
    this.hostId = null;
    this.code = null;
    this.hosting = false;
    this._active = false;
    this._opened = false;
    this._operation = null;
    this._routes = new Map();
    this._listeners = new Map();
    this._timers = new Set();
    this._disposed = Promise.resolve();
  }

  on(event, fn) {
    if (!['message', 'peerJoin', 'peerLeave', 'error'].includes(event) || typeof fn !== 'function') throw new TypeError('Неизвестное событие транспорта или обработчик.');
    let handlers = this._listeners.get(event);
    if (!handlers) this._listeners.set(event, handlers = new Set());
    handlers.add(fn);
    return () => handlers.delete(fn);
  }

  onMessage(fn) { return this.on('message', fn); }
  onPeerJoin(fn) { return this.on('peerJoin', fn); }
  onPeerLeave(fn) { return this.on('peerLeave', fn); }

  _emit(event, ...args) {
    for (const fn of [...(this._listeners.get(event) || [])]) {
      try { fn(...args); } catch {
        if (event !== 'error') this._emit('error', transportError(this.kind, 'listener-error', 'Ошибка обработчика события транспорта.'));
      }
    }
  }

  _after(fn, ms) {
    const timer = setTimeout(() => { this._timers.delete(timer); fn(); }, ms);
    this._timers.add(timer);
    return timer;
  }

  _cancelTimer(timer) {
    if (timer == null) return;
    clearTimeout(timer);
    this._timers.delete(timer);
  }

  _current(operation) { return this._active && this._operation === operation; }

  open({ code, hosting = false, signal } = {}) {
    if (this._active) return Promise.reject(transportError(this.kind, 'already-open', 'Транспорт уже подключён; сначала вызовите leave().'));
    let parsed;
    try {
      parsed = parseCode(code);
      if (parsed.kind !== this.kind) throw transportError(this.kind, 'wrong-transport', 'Префикс кода не соответствует выбранному транспорту.');
      if (signal?.aborted) throw aborted(this.kind);
      if (this.options.iceServers !== undefined && !Array.isArray(this.options.iceServers)) throw transportError(this.kind, 'invalid-options', 'iceServers должен быть массивом RTCIceServer.');
      if (this.options.relayOnly && this.kind !== 'local' && !this.options.iceServers?.some(s => [].concat(s.urls || []).some(url => /^turns?:/i.test(url)))) throw transportError(this.kind, 'invalid-options', 'Для скрытия IP нужен настроенный TURN-сервер.');
    } catch (error) { return Promise.reject(error); }
    this._active = true;
    this._opened = false;
    this.hosting = Boolean(hosting);
    this.code = parsed.code;
    this.selfId = null;
    this.hostId = null;
    const previousDisposal = this._disposed;
    return new Promise((resolve, reject) => {
      const operation = { resolve, reject, signal, done: false, timer: null, abort: null };
      this._operation = operation;
      const requested = this.options.timeoutMs;
      const timeout = Number.isFinite(requested) && requested > 0 ? Math.min(OPEN_TIMEOUT, requested) : OPEN_TIMEOUT;
      operation.timer = this._after(() => {
        if (this._current(operation)) this._fail(this._timeoutError());
      }, timeout);
      if (signal) {
        operation.abort = () => { if (this._current(operation)) this._shutdown(aborted(this.kind)); };
        signal.addEventListener('abort', operation.abort, { once: true });
        if (signal.aborted) { operation.abort(); return; }
      }
      Promise.resolve(previousDisposal).then(() => {
        if (this._current(operation)) return this._start(operation);
      }).catch((error) => {
        if (this._current(operation)) this._fail(error?.transport === this.kind ? error : transportError(this.kind, 'open-failed', 'Не удалось открыть транспорт. Проверьте поддержку браузера и настройки подключения.'));
      });
    });
  }

  createRoom(code, { signal } = {}) { return this.open({ code, hosting: true, signal }); }
  joinRoom(code, { signal } = {}) { return this.open({ code, hosting: false, signal }); }

  _timeoutError() {
    return transportError(this.kind, 'timeout', 'За 20 секунд подключиться не удалось. Проверьте код, доступность хоста и сеть; WebRTC за NAT может требовать TURN.');
  }

  _settle(error) {
    const operation = this._operation;
    if (!operation || operation.done) return;
    operation.done = true;
    this._cancelTimer(operation.timer);
    operation.signal?.removeEventListener('abort', operation.abort);
    if (error) operation.reject(error);
    else operation.resolve(this.code);
  }

  _ready(operation) {
    if (!this._current(operation)) return;
    this._opened = true;
    this._settle();
  }

  _fail(error) {
    if (!this._active) return;
    error.fatal = true;
    const peers = this.getPeers();
    this._shutdown(error);
    this._emit('error', error);
    if (!this._active) for (const id of peers) this._emit('peerLeave', id);
  }

  _shutdown(reason = aborted(this.kind)) {
    if (!this._active) return this._disposed;
    this._active = false;
    this._opened = false;
    this._settle(reason);
    this._operation = null;
    for (const timer of this._timers) clearTimeout(timer);
    this._timers.clear();
    // Dispose the underlying adapter before dropping routes, so it can send its goodbye.
    let disposal;
    try { disposal = this._dispose(); } catch { /* Still drop every route below. */ }
    for (const route of [...this._routes.values()]) this._dropRoute(route, false);
    this.selfId = null;
    this.hostId = null;
    this.code = null;
    this._disposed = Promise.resolve(disposal).catch(ignore);
    return this._disposed;
  }

  leave() { return this._shutdown(); }
  getPeers() { return [...this._routes.values()].filter((route) => route.ready).map((route) => route.id); }

  _newRoute(id, { write, buffered = () => 0, isOpen = () => true, dispose = ignore, overhead = 0 }) {
    if (!this._active || !validId(id) || id === this.selfId || this._routes.has(id) || this._routes.size >= MAX_PEERS) return null;
    const route = { id, write, buffered, isOpen, dispose, overhead, ready: false, queue: [], queuedBytes: 0, inFlight: 0, busy: false, timer: null, cleanups: [] };
    this._routes.set(id, route);
    return route;
  }

  _activateRoute(route) {
    if (this._active && this._routes.get(route.id) === route && !route.ready) {
      route.ready = true;
      this._emit('peerJoin', route.id);
    }
  }

  _dropRoute(route, notify = true) {
    if (this._routes.get(route.id) !== route) return;
    this._routes.delete(route.id);
    this._cancelTimer(route.timer);
    route.queue.length = 0;
    route.queuedBytes = 0;
    cleanAll(route.cleanups);
    try { route.dispose(); } catch { /* The peer may already have closed. */ }
    if (notify && route.ready) this._emit('peerLeave', route.id);
  }

  _routeLost(route, error) {
    if (this._routes.get(route.id) !== route) return;
    const lostHost = !this.hosting && route.id === this.hostId;
    if (error) { error.peerId = route.id; error.fatal = lostHost; }
    this._dropRoute(route, this._active);
    if (this._active && lostHost) this._fail(error || transportError(this.kind, 'host-left', 'Соединение с хостом закрыто. Создайте комнату заново; миграция хоста не поддерживается.'));
    else if (this._active && error) this._emit('error', error);
  }

  _invalid(route) {
    this._routeLost(route, transportError(this.kind, 'invalid-message', 'Пир отключён: получены некорректные данные или JSON больше 128 КБ.'));
  }

  _encodeData(data) { return jsonPacket(data); }

  send(peerId, data, { volatile = false } = {}) {
    const route = this._routes.get(peerId);
    if (!this._active || !route?.ready || (!this.hosting && peerId !== this.hostId)) return false;
    let packet;
    try { packet = this._encodeData(data, route); } catch { return false; }
    return this._enqueue(route, packet, volatile);
  }

  broadcast(data, options = {}) {
    let accepted = true;
    for (const id of this.getPeers()) if (!this.send(id, data, options)) accepted = false;
    return accepted;
  }

  _enqueue(route, packet, volatile = false) {
    if (!this._active || this._routes.get(route.id) !== route || !route.isOpen()) return false;
    const buffered = Math.max(0, Number(route.buffered()) || 0);
    const cost = packet.bytes + route.overhead;
    // One budget includes native DataChannel bytes, the active write, and our reliable queue.
    if (cost + buffered + route.inFlight + route.queuedBytes > MAX_BYTES || route.queue.length + Number(route.busy) >= MAX_QUEUE) return false;
    if (volatile && (route.busy || route.queue.length || buffered >= HIGH_WATER)) return false;
    route.queue.push({ ...packet, cost });
    route.queuedBytes += cost;
    this._flush(route);
    return this._routes.get(route.id) === route;
  }

  _flush(route) {
    if (!this._active || this._routes.get(route.id) !== route || route.busy) return;
    this._cancelTimer(route.timer);
    route.timer = null;
    while (route.queue.length) {
      if (!route.isOpen()) { this._routeLost(route); return; }
      const packet = route.queue[0];
      const buffered = Math.max(0, Number(route.buffered()) || 0);
      if (buffered >= HIGH_WATER || buffered + packet.cost > MAX_BYTES) {
        route.timer = this._after(() => this._flush(route), 50);
        return;
      }
      route.queue.shift();
      route.queuedBytes -= packet.cost;
      route.busy = true;
      route.inFlight = packet.cost;
      let result;
      try { result = route.write(packet); } catch { this._sendFailed(route); return; }
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).then(() => {
          route.busy = false;
          route.inFlight = 0;
          this._flush(route);
        }, () => this._sendFailed(route));
        return;
      }
      route.busy = false;
      route.inFlight = 0;
      if (result === false) { this._sendFailed(route); return; }
    }
  }

  _sendFailed(route) {
    this._routeLost(route, transportError(this.kind, 'send-failed', 'Канал передачи данных закрыт или перестал принимать сообщения.'));
  }

  _message(route, data) {
    if (this._active && route.ready && this._routes.get(route.id) === route && (this.hosting || route.id === this.hostId)) this._emit('message', route.id, data);
  }

  closePeer(id) {
    const route = this._routes.get(id);
    if (route) this._routeLost(route);
  }

  _dispose() {}
  async _start() { throw new Error('not implemented'); }
}

let localPeerConstructor = null;

// Each pending load owns its script/listeners. Only a successfully loaded local copy is cached.
function loadPeerJS(signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(aborted('peerjs')); return; }
    if (localPeerConstructor) { resolve(localPeerConstructor); return; }
    if (typeof document === 'undefined') { reject(transportError('peerjs', 'unsupported', 'PeerJS нужен браузер с WebRTC.')); return; }
    const script = document.createElement('script');
    script.src = new URL('../../lib/peerjs/peerjs.min.js', import.meta.url).href;
    script.async = true;
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      script.removeEventListener('load', onLoad);
      script.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
      script.remove();
      const Peer = globalThis.peerjs?.Peer || globalThis.Peer;
      if (error) reject(error);
      else if (typeof Peer === 'function') { localPeerConstructor = Peer; resolve(Peer); }
      else reject(transportError('peerjs', 'library-load', 'Локальная библиотека PeerJS не предоставила Peer.'));
    };
    const onLoad = () => finish();
    const onError = () => finish(transportError('peerjs', 'library-load', 'Не удалось загрузить game/lib/peerjs/peerjs.min.js. Проверьте локальные файлы сайта.'));
    const onAbort = () => finish(aborted('peerjs'));
    script.addEventListener('load', onLoad);
    script.addEventListener('error', onError);
    signal.addEventListener('abort', onAbort, { once: true });
    try { (document.head || document.documentElement).appendChild(script); } catch { onError(); }
  });
}

export class PeerJSTransport extends ITransport {
  constructor(options = {}) {
    super('peerjs', options);
    this._peer = null;
    this._peerCleanups = [];
    this._loader = null;
  }

  _peerError(error) {
    const type = typeof error?.type === 'string' ? error.type : 'unknown';
    const messages = {
      'unavailable-id': 'Этот код уже занят хостом. Создайте комнату с другим кодом.',
      'peer-unavailable': 'Хост не найден. Проверьте код и убедитесь, что хост уже открыл комнату.',
      'browser-incompatible': 'В этом браузере недоступен WebRTC DataChannel.',
      'invalid-id': 'PeerServer отклонил идентификатор комнаты.',
      'invalid-key': 'PeerServer отклонил ключ. Проверьте options.peer для собственного сервера.',
      'network': 'Потеряно соединение с PeerServer. Проверьте интернет и доступность сервера сигнализации.',
      'socket-error': 'Не удалось подключиться к PeerServer. Проверьте сеть, HTTPS и options.peer.',
      'socket-closed': 'PeerServer закрыл соединение. Подключитесь повторно.',
      'server-error': 'Ошибка PeerServer. Попробуйте повторить подключение или задайте свой сервер.',
      'webrtc': 'Не удалось установить WebRTC. Для этой пары сетей может понадобиться TURN в iceServers.',
      'ssl-unavailable': 'PeerServer недоступен по HTTPS. Проверьте secure и порт собственного сервера.',
      'disconnected': 'Соединение с PeerServer закрыто. Подключитесь повторно.',
    };
    // Never include provider messages, options, URLs, keys, tokens, or ICE credentials.
    const knownType = Object.hasOwn(messages, type) ? type : 'unknown';
    return transportError(this.kind, 'peerjs-' + knownType, messages[knownType] || 'Ошибка PeerJS. Проверьте PeerServer, WebRTC и настройки ICE.', { peerType: knownType });
  }

  _encodeData(data, route) {
    const packet = jsonPacket(data);
    const source = encoder.encode(packet.text);
    if (source.byteLength <= PEER_FRAME_BYTES) return { ...packet, frames: [source] };
    // Keep every SCTP message below 16 KB even when the remote maximum is 64 KB.
    // Fragments are contiguous on this ordered reliable channel; at most one is assembled.
    const size = PEER_FRAME_BYTES - PEER_FRAME_HEADER;
    const count = Math.ceil(source.byteLength / size);
    const sequence = route.sequence = ((route.sequence || 0) + 1) >>> 0;
    const frames = [];
    for (let index = 0; index < count; index++) {
      const part = source.subarray(index * size, (index + 1) * size);
      const frame = new Uint8Array(PEER_FRAME_HEADER + part.byteLength);
      const header = new DataView(frame.buffer);
      header.setUint32(0, PEER_FRAME_MAGIC);
      header.setUint32(4, sequence);
      header.setUint16(8, index);
      header.setUint16(10, count);
      header.setUint32(12, source.byteLength);
      frame.set(part, PEER_FRAME_HEADER);
      frames.push(frame);
    }
    return { ...packet, bytes: source.byteLength + frames.length * PEER_FRAME_HEADER, frames };
  }

  async _start(operation) {
    const loader = new AbortController();
    this._loader = loader;
    const Peer = await loadPeerJS(loader.signal);
    if (!this._current(operation)) return;
    const hostId = APP_ID + '-host-' + this.code;
    this.selfId = this.hosting ? hostId : APP_ID + '-guest-' + randomId();
    this.hostId = this.hosting ? this.selfId : hostId;
    const peerOptions = { debug: 0, logFunction: ignore };
    const custom = this.options.peer;
    if (custom != null && (typeof custom !== 'object' || Array.isArray(custom))) throw transportError(this.kind, 'invalid-options', 'options.peer должен содержать настройки PeerServer.');
    for (const key of ['host', 'port', 'path', 'secure', 'key', 'token', 'pingInterval', 'referrerPolicy']) {
      if (custom?.[key] !== undefined) peerOptions[key] = custom[key];
    }
    if (custom?.config && typeof custom.config === 'object') peerOptions.config = { ...custom.config };
    if (this.options.iceServers !== undefined) peerOptions.config = { ...peerOptions.config, iceServers: this.options.iceServers };
    if (this.options.relayOnly) peerOptions.config = { ...peerOptions.config, iceTransportPolicy: 'relay' };
    const peer = new Peer(this.selfId, peerOptions);
    this._peer = peer;
    const current = () => this._current(operation) && this._peer === peer;
    listen(peer, 'error', (error) => { if (current()) this._fail(this._peerError(error)); }, this._peerCleanups);
    listen(peer, 'disconnected', () => { if (current()) this._fail(this._peerError({ type: 'disconnected' })); }, this._peerCleanups);
    listen(peer, 'close', () => { if (current()) this._fail(transportError(this.kind, 'peerjs-closed', 'PeerJS закрыл соединение. Подключитесь повторно.')); }, this._peerCleanups);
    listen(peer, 'call', (call) => { try { call.close(); } catch { /* No media is ever requested or answered. */ } }, this._peerCleanups);
    listen(peer, 'connection', (connection) => {
      if (!current() || !this.hosting) { connection.close(); return; }
      this._attachConnection(connection, operation);
    }, this._peerCleanups);
    listen(peer, 'open', (id) => {
      if (!current()) return;
      if (id !== this.selfId) { this._fail(transportError(this.kind, 'peerjs-identity', 'PeerServer вернул неожиданный идентификатор.')); return; }
      if (this.hosting) this._ready(operation);
      else {
        try {
          const connection = peer.connect(hostId, { reliable: true, serialization: 'json', label: WIRE, metadata: { transport: WIRE, code: this.code } });
          if (!connection) this._fail(this._peerError({ type: 'webrtc' }));
          else this._attachConnection(connection, operation);
        } catch { this._fail(this._peerError({ type: 'webrtc' })); }
      }
    }, this._peerCleanups);
  }

  _attachConnection(connection, operation) {
    const id = connection.peer;
    if (!this._current(operation) || !validId(id) || this._routes.has(id) || id === this.selfId || connection.serialization !== 'json' || !connection.reliable || connection.label !== WIRE ||
      (this.hosting && (connection.metadata?.transport !== WIRE || connection.metadata?.code !== this.code)) || (!this.hosting && id !== this.hostId)) {
      connection.close();
      return;
    }
    const route = this._newRoute(id, {
      buffered: () => connection.dataChannel?.bufferedAmount || 0,
      isOpen: () => Boolean(connection.open && connection.dataChannel?.readyState === 'open'),
      // PeerJS 1.5.5's JSON send rejects >= ~16 KB and its internal queue is unbounded.
      // Use its JSON DataChannel directly, with our byte budget and reliable queue instead.
      write: (packet) => {
        for (const frame of packet.frames) connection.dataChannel.send(frame);
        return true;
      },
      dispose: () => { try { connection.close(); } finally { connection.removeAllListeners?.(); } },
    });
    if (!route) { connection.close(); return; }
    let openingTimer = this._after(() => {
      if (this._routes.get(id) === route && !route.ready) this._routeLost(route, transportError(this.kind, 'peerjs-data-timeout', 'WebRTC DataChannel не открылся за 12 секунд. Проверьте сеть и настройки TURN.'));
    }, PEER_TIMEOUT);
    route.cleanups.push(() => this._cancelTimer(openingTimer));
    const onOpen = () => {
      if (!this._current(operation) || this._routes.get(id) !== route || route.ready) return;
      this._cancelTimer(openingTimer);
      openingTimer = null;
      const channel = connection.dataChannel;
      if (!channel || channel.readyState !== 'open') { this._sendFailed(route); return; }
      channel.bufferedAmountLowThreshold = 32 * 1024;
      listenDOM(channel, 'bufferedamountlow', () => this._flush(route), route.cleanups);
      listenDOM(channel, 'error', () => this._sendFailed(route), route.cleanups);
      this._activateRoute(route); // Register and announce the route before any message callback.
      if (!this.hosting) this._ready(operation);
    };
    listen(connection, 'open', onOpen, route.cleanups);
    listen(connection, 'close', () => this._routeLost(route), route.cleanups);
    listen(connection, 'error', () => this._routeLost(route, this._peerError({ type: 'webrtc' })), route.cleanups);
    listen(connection, 'data', (data) => {
      if (connection.open && !route.ready) onOpen();
      try { this._message(route, readJson(jsonPacket(data).text)); } catch { this._invalid(route); }
    }, route.cleanups);
    // The pinned JSON serializer installs an anonymous listener calling this method.
    // Guard the raw bytes before decoding/parsing; malformed JSON must never escape its listener.
    const originalDescriptor = Object.getOwnPropertyDescriptor(connection, '_handleDataMessage');
    let incoming = null;
    let fragmentTimer = null;
    route.cleanups.push(() => { incoming = null; this._cancelTimer(fragmentTimer); });
    const guardedMessage = ({ data }) => {
      if (!this._current(operation) || this._routes.get(id) !== route) return;
      if (connection.open && !route.ready) onOpen();
      if (!route.ready) return;
      try {
        let text;
        if (typeof data === 'string') {
          if (incoming) throw new Error('incomplete-fragment');
          text = data;
        }
        else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
          if (data.byteLength > MAX_BYTES) throw new Error('message-too-large');
          const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          if (bytes.byteLength >= PEER_FRAME_HEADER && header.getUint32(0) === PEER_FRAME_MAGIC) {
            const sequence = header.getUint32(4);
            const index = header.getUint16(8);
            const count = header.getUint16(10);
            const length = header.getUint32(12);
            const size = PEER_FRAME_BYTES - PEER_FRAME_HEADER;
            if (bytes.byteLength > PEER_FRAME_BYTES || length <= PEER_FRAME_BYTES || length > MAX_BYTES || count !== Math.ceil(length / size) || index >= count ||
              bytes.byteLength - PEER_FRAME_HEADER !== Math.min(size, length - index * size)) throw new Error('invalid-fragment');
            if (index === 0) {
              if (incoming) throw new Error('duplicate-fragment');
              incoming = { sequence, length, next: 0, bytes: new Uint8Array(length) };
              fragmentTimer = this._after(() => this._invalid(route), PEER_TIMEOUT);
            }
            if (!incoming || incoming.sequence !== sequence || incoming.length !== length || incoming.next !== index) throw new Error('invalid-fragment-order');
            incoming.bytes.set(bytes.subarray(PEER_FRAME_HEADER), index * size);
            incoming.next++;
            if (incoming.next !== count) return;
            this._cancelTimer(fragmentTimer);
            fragmentTimer = null;
            text = decoder.decode(incoming.bytes);
            incoming = null;
          } else {
            if (incoming) throw new Error('incomplete-fragment');
            text = decoder.decode(bytes);
          }
        } else throw new Error('invalid-json');
        this._message(route, readJson(text));
      } catch { this._invalid(route); }
    };
    connection._handleDataMessage = guardedMessage;
    route.cleanups.push(() => {
      if (connection._handleDataMessage !== guardedMessage) return;
      if (originalDescriptor) Object.defineProperty(connection, '_handleDataMessage', originalDescriptor);
      else delete connection._handleDataMessage;
    });
    if (connection.open) onOpen();
  }

  _dispose() {
    this._loader?.abort();
    this._loader = null;
    cleanAll(this._peerCleanups);
    const peer = this._peer;
    this._peer = null;
    for (const route of [...this._routes.values()]) this._dropRoute(route, false);
    if (peer) {
      try { peer.disconnect(); } finally {
        try { peer.destroy(); } finally { peer.removeAllListeners?.(); }
      }
    }
  }
}

export class LocalTransport extends ITransport {
  constructor(options = {}) {
    super('local', options);
    this._channel = null;
    this._channelCleanups = [];
    this._instance = null;
    this._hostInstance = null;
    this._seen = new Map();
    this._blocked = new Set();
  }

  _timeoutError() { return transportError(this.kind, 'room-not-found', 'Локальный хост не найден за 20 секунд. Откройте комнату во вкладке того же origin и раздела хранения браузера.'); }

  async _start(operation) {
    if (typeof globalThis.BroadcastChannel !== 'function' || typeof globalThis.structuredClone !== 'function') throw transportError(this.kind, 'unsupported', 'Для локальных вкладок нужны BroadcastChannel и structuredClone.');
    this._instance = randomId();
    const expectedHost = APP_ID + '-local-' + this.code;
    this.selfId = this.hosting ? expectedHost : APP_ID + '-local-guest-' + this._instance;
    this.hostId = this.hosting ? this.selfId : null;
    this._hostInstance = null;
    this._seen.clear();
    this._blocked.clear();
    const channel = new BroadcastChannel(APP_ID + '-' + this.code);
    this._channel = channel;
    listenDOM(channel, 'message', ({ data }) => {
      if (!this._current(operation) || this._channel !== channel) return;
      try { this._receive(globalThis.structuredClone(data), operation, expectedHost); } catch {
        // Unrelated or malformed same-origin broadcasts do not create routes.
      }
    }, this._channelCleanups);
    listenDOM(channel, 'messageerror', () => {
      if (this._current(operation)) this._emit('error', transportError(this.kind, 'clone-failed', 'BroadcastChannel не смог прочитать сообщение.'));
    }, this._channelCleanups);
    if (this.hosting) {
      this._post('claim');
      this._after(() => {
        if (!this._current(operation)) return;
        this._ready(operation);
        this._post('host');
      }, 350);
    } else this._post('find');
    const pulse = () => {
      if (!this._current(operation)) return;
      const now = Date.now();
      for (const [id, seen] of this._seen) {
        if (now - seen > PEER_TIMEOUT) {
          const route = this._routes.get(id);
          this._seen.delete(id);
          if (route) this._routeLost(route);
        }
      }
      if (!this._current(operation)) return;
      if (this.hosting) { if (this._opened) this._post('host'); }
      else if (this._opened) this._post('ping', this.hostId, { targetInstance: this._hostInstance });
      else if (this.hostId) this._post('join', this.hostId, { targetInstance: this._hostInstance });
      else this._post('find');
      this._after(pulse, this._opened ? 1000 : 500);
    };
    this._after(pulse, 500);
  }

  _post(type, to = null, fields = {}) {
    if (!this._channel) return false;
    const packet = { transport: WIRE, code: this.code, from: this.selfId, instance: this._instance, type, to, ...fields };
    try { this._channel.postMessage(globalThis.structuredClone(packet)); return true; } catch { return false; }
  }

  _localRoute(id, instance) {
    const existing = this._routes.get(id);
    if (existing) return existing.instance === instance ? existing : null;
    const route = this._newRoute(id, {
      isOpen: () => Boolean(this._channel),
      write: (packet) => {
        if (!this._post('data', id, { targetInstance: instance, json: packet.text })) return false;
        // Bound synchronous bursts even though BroadcastChannel exposes no bufferedAmount.
        return Promise.resolve();
      },
    });
    if (route) {
      route.instance = instance;
      route.dispose = () => this._seen.delete(id);
    }
    return route;
  }

  _receive(packet, operation, expectedHost) {
    if (!packet || typeof packet !== 'object' || packet.transport !== WIRE || packet.code !== this.code || !validId(packet.from) ||
      typeof packet.instance !== 'string' || !new RegExp('^[' + ALPHABET + ']{20}$').test(packet.instance) || packet.instance === this._instance ||
      (packet.to && packet.to !== this.selfId) || (packet.targetInstance && packet.targetInstance !== this._instance)) return;
    const { from, instance, type } = packet;
    if (this.hosting) {
      if (from === this.selfId && ['claim', 'host'].includes(type)) {
        if (type === 'claim' && (this._opened || this._instance < instance)) this._post('occupied', from, { targetInstance: instance });
        else this._fail(transportError(this.kind, 'room-in-use', 'В этом origin уже есть хост с таким кодом. Создайте комнату с другим кодом.'));
        return;
      }
      if (type === 'occupied' && from === this.selfId) {
        if (!this._opened) this._fail(transportError(this.kind, 'room-in-use', 'В этом origin уже есть хост с таким кодом.'));
        return;
      }
      if (!this._opened || from !== APP_ID + '-local-guest-' + instance || this._blocked.has(from)) return;
      if (type === 'find') { this._post('host', from, { targetInstance: instance }); return; }
      if (type === 'join') {
        const route = this._localRoute(from, instance);
        if (!route) return;
        this._seen.set(from, Date.now());
        this._post('ready', from, { targetInstance: instance, hostId: this.selfId });
        this._activateRoute(route);
        return;
      }
    } else {
      if (from !== expectedHost) return;
      if (type === 'host') {
        if (this._hostInstance && this._hostInstance !== instance) { this._fail(transportError(this.kind, 'room-in-use', 'Обнаружены два локальных хоста с одинаковым кодом.')); return; }
        this.hostId = from;
        this._hostInstance = instance;
        if (!this._opened) this._post('join', from, { targetInstance: instance });
        return;
      }
      if (from !== this.hostId || instance !== this._hostInstance) return;
      if (type === 'ready' && packet.hostId === from) {
        const route = this._localRoute(from, instance);
        if (!route) return;
        this._seen.set(from, Date.now());
        this._activateRoute(route);
        this._ready(operation);
        return;
      }
    }
    const route = this._routes.get(from);
    if (!route?.ready || route.instance !== instance) return;
    this._seen.set(from, Date.now());
    if (type === 'data') {
      try { this._message(route, readJson(packet.json)); } catch { this._invalid(route); }
    } else if (type === 'ping' && this.hosting) this._post('pong', from, { targetInstance: instance });
    else if (type === 'bye' || type === 'kick') this._routeLost(route, type === 'kick' ? transportError(this.kind, 'kicked', 'Хост отключил вас от комнаты.') : undefined);
  }

  closePeer(id) {
    const route = this._routes.get(id);
    if (!route) return;
    this._post(this.hosting ? 'kick' : 'bye', id, { targetInstance: route.instance });
    if (this.hosting) this._blocked.add(id);
    this._routeLost(route);
  }

  _dispose() {
    for (const route of this._routes.values()) this._post('bye', route.id, { targetInstance: route.instance });
    cleanAll(this._channelCleanups);
    this._channel?.close();
    this._channel = null;
    this._seen.clear();
    this._blocked.clear();
    this._hostInstance = null;
  }
}

// Trystero has a module-wide selfId, room registry, relay clients, and reconnect state.
// Reserve room ownership within this JS realm; do not share one Room between adapters.
const nostrRooms = new Set();
let nostrUsers = 0;
let nostrAcquiring = Promise.resolve();

async function acquireNostr(mod) {
  const acquisition = nostrAcquiring.then(async () => {
    if (nostrUsers === 0) {
      mod.resumeRelayReconnection?.();
      // Release the vendor's finally/then chain, including init() of suspended clients,
      // before installing the next reconnection lock. No reconnect timeout is scheduled.
      for (let step = 0; step < 8; step++) await Promise.resolve();
      mod.pauseRelayReconnection?.();
    }
    nostrUsers++;
  });
  nostrAcquiring = acquisition.catch(ignore);
  await acquisition;
}

function releaseNostr(mod) {
  const release = nostrAcquiring.then(() => {
    nostrUsers = Math.max(0, nostrUsers - 1);
    if (nostrUsers) return;
    // Put the vendored clients behind their shared reconnection lock synchronously.
    // Merely closing a socket races its async close event with a new open() attempt.
    mod.pauseRelayReconnection?.();
    for (const socket of Object.values(mod.getRelaySockets?.() || {})) {
      const onClose = socket.onclose;
      socket.onclose = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      try { onClose?.call(socket, new Event('close')); } catch { /* Still close the old socket. */ }
      try { socket.close(); } catch { /* It may already be closed. */ }
    }
  });
  nostrAcquiring = release.catch(ignore);
  return release;
}

export class TrysteroTransport extends ITransport {
  constructor(options = {}) {
    super('trystero', options);
    this._module = null;
    this._room = null;
    this._action = null;
    this._native = new Map();
    this._relayWatches = new Map();
    this._roles = new Map();
    this._ignoredHandshakes = new Set();
    this._blocked = new Set();
    this._pendingFrames = [];
    this._pendingBytes = 0;
    this._relayReady = false;
    this._relayWarned = false;
    this._reservedCode = null;
    this._acquired = false;
  }

  get relaysOpen() {
    return [...this._relayWatches.values()].filter((watch) => watch.socket.readyState === 1).length;
  }

  get relaysReady() {
    return [...this._relayWatches.values()].filter((watch) => watch.socket.readyState === 1 && watch.subscribed && watch.published && !watch.failed).length;
  }

  _timeoutError() {
    if (!this._relayReady) return this._relayError();
    return transportError(this.kind, 'host-not-found', 'Хост Nostr-комнаты не найден за 20 секунд. Проверьте код, публичные релеи и ICE/TURN; открытый релей сам по себе не гарантирует WebRTC.');
  }

  _relayError() {
    return transportError(this.kind, 'relay-unavailable', 'Nostr-сигнализация недоступна: нужны подтверждённые подписка и публикация минимум на 2 из 5 релеев. Проверьте интернет или выберите PeerJS.', { relaysOpen: this.relaysOpen, relaysReady: this.relaysReady });
  }

  async _start(operation) {
    const mod = await import('../../lib/trystero/nostr/index.mjs');
    if (!this._current(operation)) return;
    if (!validId(mod.selfId) || typeof mod.joinRoom !== 'function' || typeof globalThis.RTCPeerConnection !== 'function') throw transportError(this.kind, 'unsupported', 'Trystero нужен браузер с WebRTC и локальный Nostr-модуль.');
    if (nostrRooms.has(this.code)) throw transportError(this.kind, 'room-in-use', 'Эта Nostr-комната уже открыта другим транспортом в той же вкладке.');
    const code = this.code;
    nostrRooms.add(code);
    this._reservedCode = code;
    this._module = mod;
    await acquireNostr(mod);
    if (!this._current(operation)) { await releaseNostr(mod); return; }
    this._acquired = true;
    this.selfId = mod.selfId;
    this.hostId = this.hosting ? this.selfId : null;
    this._relayReady = false;
    this._relayWarned = false;
    const NativePeer = globalThis.RTCPeerConnection;
    const owner = this;
    function CapturedPeer(config) {
      const pc = new NativePeer({ ...config, ...(owner.options.relayOnly ? { iceTransportPolicy: 'relay' } : {}) });
      owner._capturePeer(pc, operation);
      return pc;
    }
    const config = {
      appId: APP_ID + ':' + code,
      password: code,
      relayConfig: { urls: [...RELAYS], redundancy: RELAYS.length, warnOnRelayFailure: false, manualReconnection: true },
      maxReceiveBytes: MAX_BYTES,
      rtcPolyfill: CapturedPeer,
      ...(this.options.iceServers === undefined ? {} : { rtcConfig: { iceServers: this.options.iceServers } }),
    };
    const room = mod.joinRoom(config, code, {
      handshakeTimeoutMs: PEER_TIMEOUT,
      onPeerHandshake: async (id, send, receive) => {
        if (!this._current(operation) || this._blocked.has(id)) throw new Error('transport closed');
        await send({ transport: WIRE, token: code, hosting: this.hosting });
        const response = await receive();
        const hello = response?.data;
        if (!this._current(operation) || !hello || hello.transport !== WIRE || hello.token !== code || typeof hello.hosting !== 'boolean') throw new Error('incompatible transport');
        if (hello.hosting === this.hosting) {
          this._ignoredHandshakes.add(id);
          if (this.hosting) this._fail(transportError(this.kind, 'room-in-use', 'В Nostr-комнате обнаружен другой хост. Создайте комнату с новым кодом.'));
          throw new Error('star topology');
        }
        this._roles.set(id, hello.hosting ? 'host' : 'guest');
      },
      onJoinError: ({ peerId } = {}) => {
        if (!this._current(operation) || this._ignoredHandshakes.delete(peerId)) return;
        this._roles.delete(peerId);
        const route = this._routes.get(peerId);
        if (route) this._routeLost(route, transportError(this.kind, 'handshake-failed', 'Не удалось подтвердить транспортное приветствие Nostr-пира.'));
      },
    });
    this._room = room;
    this._action = room.makeAction('to-v2');
    this._action.onReceive = ({ byteLength, peerId }) => this._current(operation) && byteLength <= MAX_BYTES && !this._blocked.has(peerId);
    this._action.onMessage = (text, meta) => {
      if (this._current(operation)) this._receiveFrame(meta?.peerId, text, operation);
    };
    room.onPeerLeave = (id) => {
      this._roles.delete(id);
      const route = this._routes.get(id);
      if (route) this._routeLost(route);
    };
    room.onPeerJoin = (id) => this._rawJoin(id, operation);
    // No local media is requested. Reject unsolicited remote tracks as well.
    room.onPeerTrack = (track, _stream, id) => { track?.stop(); this.closePeer(id); };
    const relayDeadline = Date.now() + 12_000;
    const checkRelays = () => {
      if (!this._current(operation)) return;
      this._watchRelays(operation);
      const attached = new Set(Object.values(this._room.getPeers()));
      for (const state of this._native.values()) {
        if (!attached.has(state.pc) && Date.now() - state.createdAt > PEER_TIMEOUT) closeRTC(state.pc);
      }
      if (!this._relayReady && this.relaysReady >= RELAY_QUORUM) {
        this._relayReady = true;
        if (this.hosting) this._ready(operation);
        for (const route of this._routes.values()) this._introduce(route);
        const pending = this._pendingFrames.splice(0);
        this._pendingBytes = 0;
        for (const frame of pending) {
          if (!this._current(operation)) return;
          this._receiveFrame(frame.id, frame.text, operation);
        }
      } else if (!this._relayReady && Date.now() >= relayDeadline) { this._fail(this._relayError()); return; }
      if (this._relayReady && this.relaysReady < RELAY_QUORUM && !this._relayWarned) {
        this._relayWarned = true;
        this._emit('error', transportError(this.kind, 'relay-lost', 'Nostr-сигнализация потеряла кворум релеев. Новые подключения могут быть недоступны; действующие WebRTC-каналы продолжают работать.', { fatal: false }));
      }
      if (this.relaysReady >= RELAY_QUORUM) this._relayWarned = false;
      if (this._current(operation)) this._after(checkRelays, 200);
    };
    checkRelays();
  }

  _capturePeer(pc, operation) {
    const state = { pc, channels: new Set(), cleanups: [], createdAt: Date.now() };
    this._native.set(pc, state);
    const capture = (channel) => {
      if (!this._current(operation)) { channel.close(); closeRTC(pc); return; }
      if (state.channels.has(channel)) return;
      state.channels.add(channel);
      const send = channel.send;
      const ownSend = Object.getOwnPropertyDescriptor(channel, 'send');
      const boundedSend = function (data) {
        const bytes = typeof data === 'string' ? encoder.encode(data).byteLength : data?.byteLength ?? data?.size;
        if (!Number.isFinite(bytes) || bytes + this.bufferedAmount > MAX_BYTES) throw new Error('transport buffer limit');
        return send.call(this, data);
      };
      channel.send = boundedSend;
      state.cleanups.push(() => {
        if (channel.send !== boundedSend) return;
        if (ownSend) Object.defineProperty(channel, 'send', ownSend);
        else delete channel.send;
      });
    };
    const create = pc.createDataChannel;
    const ownDescriptor = Object.getOwnPropertyDescriptor(pc, 'createDataChannel');
    const wrapped = function (...args) { const channel = create.apply(this, args); capture(channel); return channel; };
    pc.createDataChannel = wrapped;
    state.cleanups.push(() => {
      if (pc.createDataChannel !== wrapped) return;
      if (ownDescriptor) Object.defineProperty(pc, 'createDataChannel', ownDescriptor);
      else delete pc.createDataChannel;
    });
    listenDOM(pc, 'datachannel', ({ channel }) => capture(channel), state.cleanups);
    listenDOM(pc, 'track', ({ track }) => { track?.stop(); closeRTC(pc); }, state.cleanups);
    listenDOM(pc, 'connectionstatechange', () => {
      if (pc.connectionState !== 'closed') return;
      for (const route of this._routes.values()) {
        if (route.pc === pc) { this._routeLost(route); break; }
      }
      cleanAll(state.cleanups);
      this._native.delete(pc);
    }, state.cleanups);
  }

  _watchRelays(operation) {
    const sockets = this._module?.getRelaySockets?.() || {};
    for (const url of RELAYS) {
      const socket = sockets[url] || sockets[url + '/'];
      const previous = this._relayWatches.get(url);
      if (!socket || previous?.socket === socket) continue;
      if (previous) cleanAll(previous.cleanups);
      const watch = { socket, subscribed: false, published: false, failed: false, cleanups: [] };
      this._relayWatches.set(url, watch);
      listenDOM(socket, 'message', ({ data }) => {
        if (!this._current(operation) || typeof data !== 'string' || data.length > MAX_BYTES) return;
        let message;
        try { message = JSON.parse(data); } catch { return; }
        if (!Array.isArray(message)) return;
        if (message[0] === 'EOSE') watch.subscribed = true;
        else if (message[0] === 'OK' && (message[2] === true || (typeof message[3] === 'string' && message[3].startsWith('duplicate:')))) {
          watch.published = true;
          watch.failed = false;
        }
        else if ((message[0] === 'OK' && message[2] === false) || message[0] === 'CLOSED') {
          watch.failed = true;
          watch.published = false;
        }
      }, watch.cleanups);
      listenDOM(socket, 'close', () => { watch.subscribed = false; watch.published = false; }, watch.cleanups);
    }
  }

  _rawJoin(id, operation) {
    if (!this._current(operation) || !validId(id) || id === this.selfId || this._blocked.has(id) || this._routes.has(id)) return;
    const pc = this._room.getPeers()[id];
    if (!pc) return;
    if (this._roles.get(id) !== (this.hosting ? 'guest' : 'host')) { closeRTC(pc); return; }
    const state = this._native.get(pc);
    const channel = () => [...(state?.channels || [])].find((candidate) => candidate.readyState === 'open');
    const controller = new AbortController();
    const route = this._newRoute(id, {
      overhead: 1024,
      buffered: () => Math.max(0, ...[...(state?.channels || [])].map((candidate) => candidate.bufferedAmount || 0)),
      isOpen: () => Boolean(this._room && pc.connectionState !== 'closed' && pc.connectionState !== 'failed' && (channel() || !state)),
      write: (packet) => this._action.send(packet.text, { target: id, signal: controller.signal }),
      dispose: () => { controller.abort(); this._roles.delete(id); closeRTC(pc); },
    });
    if (!route) { closeRTC(pc); return; }
    route.pc = pc;
    const onClosed = () => {
      if (pc.connectionState === 'closed' || pc.connectionState === 'failed') this._routeLost(route);
    };
    listenDOM(pc, 'connectionstatechange', onClosed, route.cleanups);
    for (const candidate of state?.channels || []) listenDOM(candidate, 'bufferedamountlow', () => this._flush(route), route.cleanups);
    const discoveryTimer = this._after(() => {
      if (this._routes.get(id) === route && !route.ready) this._routeLost(route);
    }, PEER_TIMEOUT);
    route.cleanups.push(() => this._cancelTimer(discoveryTimer));
    if (this._relayReady) this._introduce(route);
  }

  _encodeData(data) {
    const packet = jsonPacket(data);
    const text = '{"transport":"' + WIRE + '","type":"data","data":' + packet.text + '}';
    const bytes = packet.bytes + text.length - packet.text.length;
    if (bytes > MAX_BYTES) throw new Error('message-too-large');
    return { text, bytes };
  }

  _control(route, type, fields = {}) {
    return this._enqueue(route, controlPacket(type, { token: this.code, ...fields }));
  }

  _introduce(route) {
    if (this.hosting) this._control(route, 'hello', { hostId: this.selfId });
    else this._control(route, 'probe');
  }

  _receiveFrame(id, text, operation) {
    const route = this._routes.get(id);
    if (!route || !this._current(operation) || this._blocked.has(id)) return;
    let frame;
    try { frame = readJson(text); } catch { this._invalid(route); return; }
    if (!frame || typeof frame !== 'object' || frame.transport !== WIRE) { this._invalid(route); return; }
    if (!this._relayReady) {
      const bytes = encoder.encode(text).byteLength;
      if (this._pendingFrames.length >= MAX_QUEUE || this._pendingBytes + bytes > MAX_BYTES) { this._invalid(route); return; }
      this._pendingFrames.push({ id, text });
      this._pendingBytes += bytes;
      return;
    }
    if (frame.type === 'data') {
      if (!Object.hasOwn(frame, 'data')) { this._invalid(route); return; }
      this._message(route, frame.data);
      return;
    }
    if (frame.token !== this.code) { this._invalid(route); return; }
    if (this.hosting) {
      if (frame.type === 'probe') this._control(route, 'hello', { hostId: this.selfId });
      else if (frame.type === 'join' && frame.hostId === this.selfId && this._roles.get(id) === 'guest') {
        if (!this._control(route, 'ready', { hostId: this.selfId })) { this._sendFailed(route); return; }
        this._activateRoute(route);
      } else if (frame.type === 'hello') this._fail(transportError(this.kind, 'room-in-use', 'В Nostr-комнате обнаружен другой хост.'));
      else if (frame.type === 'bye') this._routeLost(route);
    } else {
      if (frame.type === 'hello' && frame.hostId === id && this._roles.get(id) === 'host') {
        if (this.hostId && this.hostId !== id) { this._fail(transportError(this.kind, 'room-in-use', 'В Nostr-комнате обнаружены два хоста.')); return; }
        // Only the sender's actual Trystero ID can become hostId, after the room-secret handshake.
        // This authenticates room membership, not an identity beyond possession of the code.
        this.hostId = id;
        if (!this._control(route, 'join', { hostId: id })) this._sendFailed(route);
      } else if (id === this.hostId && frame.hostId === id && frame.type === 'ready') {
        this._activateRoute(route);
        this._ready(operation);
      } else if (id === this.hostId && (frame.type === 'bye' || frame.type === 'kick')) {
        this._routeLost(route, frame.type === 'kick' ? transportError(this.kind, 'kicked', 'Хост отключил вас от комнаты.') : undefined);
      }
    }
  }

  closePeer(id) {
    const route = this._routes.get(id);
    if (!route) return;
    if (this.hosting) this._blocked.add(id);
    this._control(route, this.hosting ? 'kick' : 'bye', { hostId: this.hostId });
    this._routeLost(route);
  }

  _dispose() {
    const room = this._room;
    const action = this._action;
    const mod = this._module;
    this._room = null;
    this._action = null;
    if (action) { action.onMessage = null; action.onReceive = null; }
    if (room) { room.onPeerJoin = null; room.onPeerLeave = null; room.onPeerTrack = null; }
    for (const state of this._native.values()) {
      cleanAll(state.cleanups);
      for (const channel of state.channels) { try { channel.close(); } catch { /* Already closed. */ } }
      try { closeRTC(state.pc); } catch { /* Already closed. */ }
    }
    this._native.clear();
    for (const watch of this._relayWatches.values()) cleanAll(watch.cleanups);
    this._relayWatches.clear();
    this._roles.clear();
    this._ignoredHandshakes.clear();
    this._blocked.clear();
    this._pendingFrames.length = 0;
    this._pendingBytes = 0;
    this._relayReady = false;
    if (this._reservedCode) nostrRooms.delete(this._reservedCode);
    this._reservedCode = null;
    const acquired = this._acquired;
    this._acquired = false;
    this._module = null;
    let leaving;
    try { leaving = room?.leave(); } catch { /* Release the shared relays even if leave throws. */ }
    return Promise.resolve(leaving).finally(() => acquired && mod ? releaseNostr(mod) : undefined);
  }
}

export function createTransport(kind, options = {}) {
  if (kind === 'peerjs') return new PeerJSTransport(options);
  if (kind === 'trystero') return new TrysteroTransport(options);
  if (kind === 'local') return new LocalTransport(options);
  throw new Error('Неизвестный транспорт: используйте peerjs, trystero или local.');
}
