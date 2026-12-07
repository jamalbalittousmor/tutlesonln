// Run only with: node --test tools/qa/network.test.mjs
// Synthetic acceptance tests for docs/specs/multiplayer-v2.md. No browser or game loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import * as protocol from '../../game/js/net/protocol.js';
import * as snapshot from '../../game/js/net/snapshot.js';
import { NetSession, DEFAULT_LOBBY, net } from '../../game/js/net/session.js';
import { makeCode, parseCode } from '../../game/js/net/transport.js';
import { HULLS, TURRETS, hull, turret } from '../../game/js/data/stats.js';
import { ResumeStore, RESUME_MS } from '../../game/js/net/resume.js';
import { ruleDifferences, RoomPresets } from '../../game/js/net/roomRules.js';
import { CameraMotion } from '../../game/js/game/cameraMotion.js';

const { Events, packet, emptyInput } = protocol;
const MAPS = [
  { id: 'summer_2042', ok: true, modes: ['DM', 'TDM', 'CTF'] },
  { id: 'arena_dm', ok: true, modes: ['DM'] },
  { id: 'unavailable', ok: false, modes: ['TDM'] },
];
const PAINTS = ['colormap', 'red', 'blue'];
const copy = value => structuredClone(value);

async function drain(turns = 40) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function observe(promise) {
  const result = { settled: false, rejected: false, value: undefined };
  Promise.resolve(promise).then(value => {
    Object.assign(result, { settled: true, value });
  }, error => {
    Object.assign(result, { settled: true, rejected: true, value: error });
  });
  return result;
}

async function settle(promise, label = 'operation') {
  const result = observe(promise);
  await drain(100);
  assert.equal(result.settled, true, `${label} did not settle after microtask deliveries`);
  if (result.rejected) throw result.value;
  return result.value;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// NetSession's clock is injected. Its deadline timers are replaced only inside a
// serial session test, and always restored in finally; there are no real sleeps.
class VirtualClock {
  constructor() { this.now = 10_000; this.nextId = 0; this.jobs = new Map(); }
  install() {
    this.originals = {};
    const schedule = (fn, ms, interval, args) => {
      assert.equal(typeof fn, 'function');
      const id = ++this.nextId, delay = Math.max(interval ? 1 : 0, Number(ms) || 0);
      this.jobs.set(id, { id, at: this.now + delay, interval: interval ? delay : 0, fn, args });
      return id;
    };
    const replacements = {
      setTimeout: (fn, ms, ...args) => schedule(fn, ms, false, args),
      setInterval: (fn, ms, ...args) => schedule(fn, ms, true, args),
      clearTimeout: id => this.jobs.delete(id),
      clearInterval: id => this.jobs.delete(id),
    };
    for (const [name, fn] of Object.entries(replacements)) {
      this.originals[name] = globalThis[name]; globalThis[name] = fn;
    }
  }
  async advance(ms) {
    const target = this.now + ms;
    assert.ok(Number.isFinite(ms) && ms >= 0);
    await drain();
    let callbacks = 0;
    while (true) {
      const next = [...this.jobs.values()].filter(job => job.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      assert.ok(++callbacks < 10_000, 'virtual timers must not spin indefinitely');
      this.now = next.at;
      if (next.interval) next.at += next.interval;
      else this.jobs.delete(next.id);
      next.fn(...next.args);
      await drain();
    }
    this.now = target;
    await drain();
  }
  restore() {
    this.jobs.clear();
    for (const [name, fn] of Object.entries(this.originals)) globalThis[name] = fn;
  }
}

// A star network, not a shared in-process Session. Normal sends enforce routes;
// inject() deliberately bypasses routing to test the receiver's own authority checks.
class FakeNetwork {
  constructor(clock) {
    this.clock = clock; this.nextId = 0; this.rooms = new Map(); this.transports = [];
    this.plans = []; this.sent = []; this.held = []; this.hold = null; this.drop = null;
    this.factory = (kind, options) => {
      const tr = new FakeTransport(this, kind, options, this.plans.shift() || {});
      this.transports.push(tr); return tr;
    };
  }
  planOpen(plan) { this.plans.push(plan); }
  attach(tr) {
    if (tr.hosting) {
      if (this.rooms.has(tr.code)) throw new Error('Synthetic room already exists');
      tr.hostId = tr.selfId;
      this.rooms.set(tr.code, { host: tr, members: new Map([[tr.selfId, tr]]) });
    } else {
      const room = this.rooms.get(tr.code);
      if (!room?.host.active) throw new Error('Synthetic host not found');
      tr.hostId = room.host.selfId; room.members.set(tr.selfId, tr);
      tr.peers.set(room.host.selfId, room.host); room.host.peers.set(tr.selfId, tr);
      queueMicrotask(() => {
        if (tr.active && room.host.active) {
          room.host.emit('peerJoin', tr.selfId); tr.emit('peerJoin', room.host.selfId);
        }
      });
    }
  }
  send(from, peer, message, options) {
    const target = from.peers.get(peer);
    if (!from.active || !target?.active || (!from.hosting && peer !== from.hostId)) return false;
    const record = { from: from.selfId, to: peer, message: copy(message), options: copy(options), at: this.clock.now };
    this.sent.push(record);
    if (this.drop?.(record)) return true;
    const delivery = { record, target };
    if (this.hold?.(record)) this.held.push(delivery);
    else this.deliver(delivery);
    return true;
  }
  deliver({ record, target }) {
    queueMicrotask(() => { if (target.active) target.emit('message', record.from, copy(record.message)); });
  }
  releaseHeld(predicate = () => true) {
    const pending = this.held; this.held = [];
    for (const delivery of pending) {
      if (predicate(delivery.record)) this.deliver(delivery);
      else this.held.push(delivery);
    }
  }
  inject(target, peer, message) {
    const cloned = copy(message);
    queueMicrotask(() => { if (target.active) target.emit('message', peer, cloned); });
  }
  unlink(a, b) {
    if (!a.peers.delete(b.selfId)) return;
    b.peers.delete(a.selfId);
    queueMicrotask(() => {
      if (a.active) a.emit('peerLeave', b.selfId);
      if (b.active) b.emit('peerLeave', a.selfId);
    });
  }
  detach(tr) {
    for (const peer of [...tr.peers.values()]) this.unlink(tr, peer);
    const room = this.rooms.get(tr.code);
    room?.members.delete(tr.selfId);
    if (room?.host === tr) this.rooms.delete(tr.code);
  }
}

class FakeTransport extends Events {
  constructor(network, kind, options, plan) {
    super(); Object.assign(this, { network, kind, options, plan });
    this.selfId = ''; this.hostId = ''; this.peers = new Map(); this.active = false; this.left = false;
  }
  open({ code, hosting, signal }) {
    Object.assign(this, { code, hosting, signal, active: true, selfId: `peer:${++this.network.nextId}` });
    this.hostId = hosting ? this.selfId : this.network.rooms.get(code)?.host.selfId || '';
    const promise = new Promise((resolve, reject) => {
      this.operation = { resolve, reject, done: false };
      this.abort = () => { if (!this.plan.ignoreAbort) this.failOpen(new Error('Synthetic open aborted')); };
      signal?.addEventListener('abort', this.abort, { once: true });
      if (signal?.aborted) this.abort();
      if (!this.plan.held) queueMicrotask(() => this.completeOpen());
    });
    return promise;
  }
  completeOpen() {
    if (this.operation.done) return;
    if (this.plan.error) { this.failOpen(this.plan.error); return; }
    // ignoreAbort permits an intentionally late provider completion. It never
    // reattaches a disposed transport, so a retry remains a separate connection.
    try { if (this.active) this.network.attach(this); }
    catch (error) { this.failOpen(error); return; }
    this.operation.done = true; this.signal?.removeEventListener('abort', this.abort);
    this.operation.resolve(this.code);
  }
  failOpen(error) {
    if (this.operation.done) return;
    this.operation.done = true; this.signal?.removeEventListener('abort', this.abort);
    this.operation.reject(error);
  }
  send(peer, message, options = {}) { return this.network.send(this, peer, message, options); }
  getPeers() { return [...this.peers.keys()]; }
  closePeer(peer) { const target = this.peers.get(peer); if (target) this.network.unlink(this, target); }
  leave() {
    if (this.operation && !this.operation.done && !this.plan.ignoreAbort) this.failOpen(new Error('Synthetic transport left'));
    this.signal?.removeEventListener('abort', this.abort);
    this.active = false; this.left = true; this.network.detach(this);
  }
}

class Harness {
  constructor() { this.clock = new VirtualClock(); this.network = new FakeNetwork(this.clock); this.sessions = []; }
  session(name = 'Player', storage) {
    const s = new NetSession({ transportFactory: this.network.factory, clock: () => this.clock.now, timers: false, storage });
    s.configure({ maps: MAPS, paints: PAINTS });
    s.setIdentity({ name, loadout: copy(protocol.DEFAULT_LOADOUT), rank: 12, manualAim: true, autoAim: 'off' });
    this.sessions.push(s); return s;
  }
  async host(patch = {}, name = 'Host') {
    const host = this.session(name);
    await settle(host.host(name, { transport: 'local', bots: 0, ...patch }), 'host'); return host;
  }
  async join(host, name = 'Guest') {
    const guest = this.session(name);
    await settle(guest.join(host.code, name), 'join'); return guest;
  }
  async raw(host) {
    const tr = this.network.factory(host.transportKind, {});
    await settle(tr.open({ code: host.code, hosting: false, signal: new AbortController().signal }), 'raw open');
    return tr;
  }
  async ready(session) {
    // The UI offers entry only after the new room summary arrives.
    await drain();
    await settle(session.enterMatch(), 'enterMatch');
    await settle(session.markLoaded(session.match.id), 'markLoaded');
    assert.equal(session.localJoined, true);
  }
  async close() {
    try {
      for (const session of [...this.sessions].reverse()) session.leave();
      for (const tr of this.network.transports) tr.leave();
      await drain();
    } finally { this.clock.restore(); }
  }
}

function sessionTest(name, fn) {
  test(name, { concurrency: false }, async t => {
    const lab = new Harness(); lab.clock.install();
    try { await fn(lab, t); }
    finally { await lab.close(); }
  });
}

function fullSnapshot(seq = 1, peerId = 'peer:guest') {
  return {
    seq, tick: seq * 4, time: 12.5, roundStart: 0, roundNo: 1, restartAt: 0,
    state: 'play', paused: false, timeLeft: 887.5, score: { red: 2, blue: 1 },
    tanks: [{
      id: peerId,
      card: { netId: peerId, peerId, name: 'Guest', team: 'red', rank: 12, loadout: copy(protocol.DEFAULT_LOADOUT) },
      p: [1, 2, 3], q: [0, 0, 0, 1], v: [4, 0, 0], av: [0, 0.1, 0], ty: 0.2, gp: 0.1,
      hp: 100, maxHp: 150, alive: true, ghost: 0, visible: true,
      spawnTime: 1, deadTime: 0, respawnAt: 0, selfDestructAt: 0,
      stats: { kills: 1, deaths: 0, score: 2, flags: 0, returns: 0, damage: 50 },
      effects: { dd: 5, da: 0, nitro: 0 }, supplyCd: { medkit: 65 }, freeze: 0.2, burn: 1,
      w: { reload: 0.3, ammo: 5, active: false, state: 'idle', target: null }, input: emptyInput(), ack: 3,
    }],
    bonuses: [{ id: 'box:7', type: 'medkit', p: [0, 1, 2], landed: true }],
    mines: [{ id: 'mine:9', owner: peerId, team: 'red', p: [3, 0, 4], q: [0, 0, 0, 1], t: 2, armT: 1 }],
    flags: [{ team: 'red', state: 'carried', p: [1, 2, 3], carrier: peerId }],
  };
}

function numericFields(base) {
  return Object.entries(base).filter(([key, value]) => !['id', 'mod', 'kind'].includes(key) &&
    (typeof value === 'number' || Array.isArray(value) && value.every(x => typeof x === 'number')));
}

function freezeTree(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeTree(item);
    Object.freeze(value);
  }
  return value;
}

test('session, protocol and snapshot import without DOM, THREE, profile or renderer dependencies', async () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(typeof window, 'undefined');
  assert.ok(net instanceof NetSession);
  assert.equal(net.state, 'idle');
  assert.strictEqual(DEFAULT_LOBBY, protocol.DEFAULT_LOBBY);
  const visited = new Set();
  const root = new URL('../../game/js/', import.meta.url);
  const browserDependency = /(?:three|battleNet|controller|\/ui\/|\/game\/js\/game\/|\/core\/(?:profile|input|audio|settings))/i;
  async function pureWalk(url) {
    if (visited.has(url.href)) return;
    visited.add(url.href);
    for (const [, specifier] of (await readFile(url, 'utf8')).matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
      assert.ok(specifier.startsWith('.'), `non-local dependency ${specifier}`);
      const dependency = new URL(specifier, url);
      assert.doesNotMatch(dependency.pathname, browserDependency);
      await pureWalk(dependency);
    }
  }
  await pureWalk(new URL('net/session.js', root));
  await pureWalk(new URL('net/protocol.js', root));
  await pureWalk(new URL('net/snapshot.js', root));
  assert.ok(visited.size >= 5, 'the full static dependency graph was checked');
});

test('versioned packets reject malformed, unknown, oversized and non-JSON envelopes', () => {
   assert.equal(protocol.VERSION, 3);
  assert.equal(protocol.INPUT_HZ, 30); assert.equal(protocol.SNAP_HZ, 15); assert.equal(protocol.STEP, 1 / 60);
  assert.equal(protocol.validPacket(packet('chat', { text: 'hello' })), true);
  const circular = {}; circular.self = circular;
  for (const value of [null, [], {}, { ...packet('chat'), v: 1 }, packet('admin'), packet('__proto__'),
    { ...packet('chat'), data: [] }, { ...packet('chat'), data: null }, { ...packet('chat'), type: { toString: null } }, packet('chat', circular),
    packet('chat', { n: 1n }), packet('chat', { text: 'x'.repeat(1801) }), packet('input', { padding: 'x'.repeat(1501) })]) {
    assert.equal(protocol.validPacket(value), false, 'invalid envelope must be discarded');
  }
  assert.equal(protocol.validPacket(packet('chat', { text: 'x'.repeat(1000) })), true);
  assert.equal(protocol.validPacket(packet('chat', { text: 'я'.repeat(1000) })), false, 'limit counts UTF-8 bytes');
  assert.equal(protocol.cleanText({ toString: null }), '');
});

test('room codes preserve transport and invitations contain one canonical code', () => {
  for (const [kind, prefix] of [['peerjs', 'P'], ['trystero', 'N'], ['local', 'L']]) {
    const codes = new Set();
    for (let i = 0; i < 32; i++) {
      const code = makeCode(kind); codes.add(code);
      assert.match(code, new RegExp(`^${prefix}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$`));
      assert.deepEqual(parseCode(code.toLowerCase()), { kind, code });
    }
    assert.equal(codes.size, 32);
  }
  assert.deepEqual(parseCode(' n — abcdefgh '), { kind: 'trystero', code: 'N-ABCDEFGH' });
  for (const code of ['', 'ABCDEFGH', 'X-ABCDEFGH', 'P-ABCDEFG0', 'L-ABCDEFGI', 'P-ABCDEFGH9', null, 123]) {
    assert.throws(() => parseCode(code));
  }
  assert.throws(() => makeCode('unknown'));
  const s = new NetSession({ timers: false });
  try {
    s.code = 'L-ABCDEFGH';
    const url = new URL(s.inviteUrl('https://example.invalid/game/index.html?old=1#old'));
    assert.equal(url.pathname, '/game/index.html');
    assert.deepEqual([...url.searchParams], [['room', s.code]]); assert.equal(url.hash, '');
  } finally { s.leave(); }
});

test('input sanitization retains controls and discards client-supplied privileges and identities', () => {
  const input = { ...emptyInput(), throttle: 1, steer: -1, turret: 0.5, fire: true, center: true,
    turretTo: Math.PI, gunPitch: -1.6, aimPitch: 1.6, admin: true, god: true, peerId: 'victim' };
  const actual = protocol.cleanInput({ seq: 7, input, peerId: 'victim', admin: true });
  assert.deepEqual(actual, { seq: 7, input: { ...emptyInput(), throttle: 1, steer: -1, turret: 0.5,
    fire: true, center: true, turretTo: Math.PI, gunPitch: -1.6, aimPitch: 1.6 } });
  input.throttle = -1; assert.equal(actual.input.throttle, 1, 'sanitized controls are a copy');
  assert.notStrictEqual(emptyInput(), emptyInput());
  const invalid = [null, [], { seq: 1 }, { seq: 0, input: emptyInput() }, { seq: -1, input: emptyInput() },
    { seq: 1.5, input: emptyInput() }, { seq: Number.MAX_SAFE_INTEGER + 1, input: emptyInput() }];
  for (const [key, values] of Object.entries({ throttle: [NaN, Infinity, '1', 1.01], steer: [-1.01], turret: [null],
    fire: [1, 'true'], turretTo: [Math.PI + 0.01], gunPitch: [Infinity, -1.61], aimPitch: [1.61] })) {
    for (const value of values) invalid.push({ seq: 1, input: { ...emptyInput(), [key]: value } });
  }
  for (const value of invalid) assert.equal(protocol.cleanInput(value), null);
  const safe = protocol.cleanInput({ seq: 1, input: { ...emptyInput(), manualAim: 'yes', autoAim: 'god', center: 1 } });
  assert.equal(safe.input.manualAim, false); assert.equal(safe.input.autoAim, 'orig'); assert.equal(safe.input.center, false);
});

test('token buckets cap bursts, refill with virtual time and isolate independent buckets', () => {
  const rate = new protocol.RateLimit(2, 3), other = new protocol.RateLimit(2, 3);
  assert.deepEqual(Array.from({ length: 5 }, () => rate.allow(0)), [true, true, true, false, false]);
  assert.equal(other.allow(0), true);
  assert.equal(rate.allow(499), false); assert.equal(rate.allow(500), true); assert.equal(rate.allow(500), false);
  assert.deepEqual(Array.from({ length: 5 }, () => rate.allow(100_000)), [true, true, true, false, false]);
});

test('lobby validation enforces maps, modes, finite limits, allowed equipment and safe copies', () => {
  const source = { ...copy(DEFAULT_LOBBY), timeLimit: NaN, scoreLimit: Infinity, bots: -1,
    noReload: 'true', god: 1, oneShot: true, hullsOff: ['wasp', 'unknown'], turretsOff: ['smoky'],
    tod: { preset: 'custom', elev: Infinity, az: 12, sun: -1, fog: 2, tint: 0.5 } };
  const cleaned = protocol.cleanLobby(source, MAPS);
  assert.equal(cleaned.timeLimit, DEFAULT_LOBBY.timeLimit); assert.equal(cleaned.scoreLimit, 0);
  assert.equal(cleaned.bots, DEFAULT_LOBBY.bots); assert.equal(cleaned.noReload, false); assert.equal(cleaned.god, false);
  assert.equal(cleaned.oneShot, true); assert.deepEqual(cleaned.hullsOff, ['wasp']);
  assert.equal(cleaned.tod.az, 12); assert.equal(cleaned.tod.sun, DEFAULT_LOBBY.tod.sun);
  cleaned.tod.az = 99; cleaned.hullsOff.push('hunter');
  assert.equal(source.tod.az, 12); assert.deepEqual(source.hullsOff, ['wasp', 'unknown']);
  for (const patch of [{ mapId: 'unknown' }, { mapId: 'unavailable' }, { mapId: 'arena_dm', mode: 'CTF' },
    { hullsOff: HULLS }, { turretsOff: TURRETS }]) {
    assert.throws(() => protocol.cleanLobby({ ...copy(DEFAULT_LOBBY), ...patch }, MAPS));
  }
  const banned = protocol.cleanLobby({ ...copy(DEFAULT_LOBBY), hullsOff: ['viking'], turretsOff: ['thunder'] }, MAPS);
  assert.equal(protocol.cleanLoadout(protocol.DEFAULT_LOADOUT, banned, PAINTS), null);
  const fallback = protocol.allowedLoadout(protocol.DEFAULT_LOADOUT, banned, PAINTS);
  assert.ok(fallback && !banned.hullsOff.includes(fallback.hull) && !banned.turretsOff.includes(fallback.turret));
  assert.equal(protocol.cleanLoadout({ ...protocol.DEFAULT_LOADOUT, hullMod: 4 }, DEFAULT_LOBBY, PAINTS), null);
  assert.equal(protocol.cleanLoadout({ ...protocol.DEFAULT_LOADOUT, paint: 'unknown', skin: 'admin' }, DEFAULT_LOBBY, PAINTS).paint, 'colormap');
  assert.equal(protocol.cleanLoadout(protocol.DEFAULT_LOADOUT, DEFAULT_LOBBY, PAINTS).skin, null);
});

test('all hull/turret M0-M3 numeric stat fields support immutable overrides times multipliers', () => {
  let checkedFields = 0, checkedArrays = 0;
  const mismatches = [];
  const compare = (label, actual, expected) => {
    if (!isDeepStrictEqual(actual, expected)) mismatches.push(`${label}: expected ${JSON.stringify(expected)}, actual ${JSON.stringify(actual)}`);
  };
  for (const [kind, ids, get] of [['hull', HULLS, hull], ['turret', TURRETS, turret]]) {
    for (const id of ids) for (let mod = 0; mod < 4; mod++) {
      const original = copy(get(id, mod)), base = freezeTree(copy(original)), fields = numericFields(base);
      const label = `${kind}:${id}:M${mod}`;
      assert.deepEqual(protocol.statFields(kind, id, mod), fields, label + ' field discovery');
      const row = {}, factors = {};
      for (const [index, [field, value]] of fields.entries()) {
        row[field] = Array.isArray(value) ? value.map((_, i) => field === 'aimRange' ? [-12, 24][i] : 6 + i * 3) : 2 + index;
        factors[field] = 0.5 + index * 0.1;
      }
      row.id = 'forged'; row.mod = 99; row.kind = 10; row.unknown = 10;
      const cfg = freezeTree(protocol.cleanLobby({ ...copy(DEFAULT_LOBBY),
        tuning: { [kind]: { [id]: { [mod]: row } } }, multipliers: { [kind]: factors } }, MAPS));
      const before = copy(cfg), actual = protocol.tunedStats(base, kind, id, mod, cfg);
      for (const [field, value] of fields) {
        const absolute = cfg.tuning[kind][id][mod][field];
        assert.notEqual(absolute, undefined, `${label}.${field} must be tunable`);
        let expected = Array.isArray(value) ? absolute.map(x => x * factors[field]) : absolute * factors[field];
        if (['dmg', 'aimDmg'].includes(field)) expected = expected.sort((a, b) => a - b);
        compare(`${label}.${field}: absolute × multiplier`, actual[field], expected);
        const multiplied = protocol.tunedStats(base, kind, id, mod, { multipliers: { [kind]: factors } });
        let passport = Array.isArray(value) ? value.map(x => x * factors[field]) : value * factors[field];
        if (['dmg', 'aimDmg'].includes(field)) passport.sort((a, b) => a - b);
        compare(`${label}.${field}: passport × multiplier`, multiplied[field], passport);
        checkedFields++; if (Array.isArray(value)) { checkedArrays++; assert.notStrictEqual(actual[field], value); }
      }
      assert.equal(actual.id, base.id); assert.equal(actual.mod, base.mod); assert.equal(actual.kind, base.kind);
      assert.equal(actual.unknown, undefined); assert.deepEqual(base, original); assert.deepEqual(get(id, mod), original);
      assert.deepEqual(cfg, before, `${label}: configuration must not be mutated`);
    }
  }
  assert.ok(checkedFields > 500); assert.ok(checkedArrays > 50);
  assert.deepEqual(mismatches, [], `Stat formula mismatches (${checkedFields} fields checked): ${mismatches.join('; ')}`);
});

test('tuning rejects unknown and unsafe fields, keeps signed aim angles and owns its arrays', () => {
  const source = { ...copy(DEFAULT_LOBBY), tuning: {
    hull: { viking: { 3: { hp: Infinity, speed: -1, mass: 0, id: 2, mod: 2, unknown: 1 } } },
    turret: { shaft: { 3: { dmg: [5], aimDmg: [5, NaN], aimRange: [-20, 30], kind: 2 } },
      thunder: { 3: { dmg: [40, 20], splash: [1, 2, 0.5] } } },
  }, multipliers: { hull: { hp: 0, speed: 21, mass: 2, mod: 2, unknown: 2 }, turret: { dmg: 2, aimRange: 0.5, kind: 2 } } };
  const cfg = protocol.cleanLobby(source, MAPS);
  assert.deepEqual(cfg.tuning.hull, {});
  assert.deepEqual(cfg.tuning.turret.shaft[3], { aimRange: [-20, 30] });
  assert.deepEqual(cfg.multipliers.hull, { mass: 2 }); assert.deepEqual(cfg.multipliers.turret, { dmg: 2, aimRange: 0.5 });
  const result = protocol.tunedStats(freezeTree(copy(turret('thunder', 3))), 'turret', 'thunder', 3, cfg);
  assert.deepEqual(result.dmg, [40, 80]);
  result.dmg[0] = -1; cfg.tuning.turret.thunder[3].splash[0] = 9;
  assert.deepEqual(source.tuning.turret.thunder[3].dmg, [40, 20]);
  assert.deepEqual(source.tuning.turret.thunder[3].splash, [1, 2, 0.5]);
});

test('snapshot coordinates are finite rounded JSON values and full replicated state is accepted', () => {
  assert.equal(snapshot.num(Infinity), 0); assert.equal(snapshot.num(NaN), 0); assert.equal(snapshot.num(1.23456), 1.235);
  assert.deepEqual(snapshot.xyz({ x: 1.23456, y: -2.34567, z: Infinity }), [1.235, -2.346, 0]);
  assert.deepEqual(snapshot.xyzw({ x: 0, y: 0, z: 0, w: 0.1234567 }), [0, 0, 0, 0.12346]);
  const state = fullSnapshot();
  assert.equal(snapshot.validSnapshot(state), true);
  const roundtrip = JSON.parse(JSON.stringify(state)); assert.deepEqual(roundtrip, state);
  assert.equal(snapshot.validSnapshot(roundtrip), true);
  const unlimited = fullSnapshot(); unlimited.timeLeft = null; unlimited.tanks[0].alive = false; unlimited.tanks[0].hp = 0;
  assert.equal(snapshot.validSnapshot(unlimited), true, 'unlimited time and a dead tank are legitimate');
});

test('snapshot schema rejects invalid geometry, duplicate IDs and unbounded collections', () => {
  const mutations = [
    s => { s.seq = 1.5; }, s => { s.time = Infinity; }, s => { s.tanks = null; },
    s => { s.tanks.push(copy(s.tanks[0])); }, s => { s.tanks[0].id = 0; },
    s => { s.tanks[0].p = [0, 1]; }, s => { s.tanks[0].p[0] = NaN; },
    s => { s.tanks[0].v[1] = 1e7; }, s => { s.tanks[0].av = [0, 0, '1']; },
    s => { s.tanks[0].q[3] = 2; }, s => { s.tanks[0].ty = Infinity; }, s => { s.tanks[0].hp = -1; },
    s => { s.tanks = Array.from({ length: 97 }, (_, i) => ({ ...copy(s.tanks[0]), id: `bot:${i}` })); },
  ];
  for (const [index, mutate] of mutations.entries()) {
    const s = fullSnapshot(); mutate(s); assert.equal(snapshot.validSnapshot(s), false, `invalid geometry case ${index}`);
  }
});

test('snapshot schema validates replicated combat, ack, card, CTF, mine and supply fields', () => {
  const cases = {
    'seq.negative': s => { s.seq = -1; },
    'tank.maxHp': s => { s.tanks[0].maxHp = Infinity; },
    'tank.alive': s => { s.tanks[0].alive = 'yes'; },
    'tank.visible': s => { s.tanks[0].visible = {}; },
    'tank.gp': s => { s.tanks[0].gp = NaN; },
    'tank.ack': s => { s.tanks[0].ack = -1; },
    'tank.card': s => { delete s.tanks[0].card; },
    'tank.card.netId': s => { s.tanks[0].card.netId = 'different:entity'; },
    'tank.card.loadout': s => { s.tanks[0].card.loadout = null; },
    'tank.effects': s => { s.tanks[0].effects.dd = Infinity; },
    'tank.supplyCd': s => { s.tanks[0].supplyCd.medkit = NaN; },
    'tank.stats': s => { s.tanks[0].stats.score = NaN; },
    'tank.weapon': s => { s.tanks[0].w.reload = Infinity; },
    'tank.input': s => { s.tanks[0].input.throttle = 100; },
    'tank.respawnAt': s => { s.tanks[0].respawnAt = Infinity; },
    'tank.selfDestructAt': s => { s.tanks[0].selfDestructAt = 'now'; },
    'tank.freeze': s => { s.tanks[0].freeze = NaN; },
    'tank.burn': s => { s.tanks[0].burn = Infinity; },
    'world.score': s => { s.score.red = Infinity; },
    'world.timeLeft': s => { s.timeLeft = 'forever'; },
    'world.paused': s => { s.paused = 'false'; },
    'world.roundNo': s => { s.roundNo = 1.5; },
    'world.flags.position': s => { s.flags[0].p[0] = NaN; },
    'world.flags.carrier': s => { s.flags[0].carrier = 7; },
    'world.mines.owner': s => { s.mines[0].owner = {}; },
    'world.mines.duplicateId': s => { s.mines.push(copy(s.mines[0])); },
    'world.bonuses.position': s => { s.bonuses[0].p = [0, 1]; },
    'world.bonuses.duplicateId': s => { s.bonuses.push(copy(s.bonuses[0])); },
  };
  const accepted = [];
  for (const [label, mutate] of Object.entries(cases)) {
    const s = fullSnapshot(); mutate(s); if (snapshot.validSnapshot(s)) accepted.push(label);
  }
  assert.deepEqual(accepted, [], `Unsafe snapshot fields accepted: ${accepted.join(', ')}`);
});

test('input history copies controls, acknowledges every substep for a seq and caps replay at 120', () => {
  const history = new snapshot.InputHistory(), input = { ...emptyInput(), throttle: 1 };
  history.add(1, input, 1 / 60); history.add(1, input, 1 / 60); history.add(2, input, 1 / 60);
  input.throttle = -1; assert.equal(history.frames[0].input.throttle, 1);
  assert.deepEqual(history.acknowledge(1).map(f => f.seq), [2]);
  assert.equal(history.frames[0].dt, 1 / 60);
  for (let seq = 3; seq <= 200; seq++) history.add(seq, input, 1 / 60);
  assert.equal(history.frames.length, 120); assert.equal(history.frames[0].seq, 81);
  assert.deepEqual(history.acknowledge(199).map(f => f.seq), [200]);
  assert.deepEqual(history.acknowledge(198).map(f => f.seq), [200]);
  history.clear(); assert.deepEqual(history.frames, []);
});

test('snapshot buffer brackets 100 ms behind arrival, clamps interpolation and retains at most 20 samples', () => {
  const buffer = new snapshot.SnapshotBuffer(); assert.equal(buffer.pair(0), null);
  const a = fullSnapshot(1), b = fullSnapshot(2), c = fullSnapshot(3);
  buffer.push(a, 1000); assert.deepEqual(buffer.pair(1050), { a, b: a, alpha: 1 });
  buffer.push(b, 1100); buffer.push(c, 1200);
  assert.deepEqual(buffer.pair(1150), { a, b, alpha: 0.5 });
  assert.equal(buffer.pair(900).alpha, 0);
  assert.deepEqual(buffer.pair(1350), { a: b, b: c, alpha: 1 });
  assert.equal(buffer.pair(1300, 150).alpha, 0.5);
  for (let seq = 4; seq <= 50; seq++) buffer.push(fullSnapshot(seq), 900 + seq * 100);
  assert.equal(buffer.samples.length, 20); assert.equal(buffer.samples[0].snapshot.seq, 31);
  const duplicateTime = new snapshot.SnapshotBuffer(); duplicateTime.push(a, 0); duplicateTime.push(b, 0);
  assert.ok(Number.isFinite(duplicateTime.pair(100).alpha));
});

sessionTest('fake transports clone at send, deliver asynchronously and expose only star routes', async lab => {
  const host = await lab.host(), a = await lab.join(host, 'A'), b = await lab.join(host, 'B');
  assert.deepEqual(new Set(host.transport.getPeers()), new Set([a.selfId, b.selfId]));
  assert.deepEqual(a.transport.getPeers(), [host.selfId]);
  assert.equal(a.transport.send(b.selfId, packet('chat', { text: 'cross-client' })), false);
  let received;
  const off = a.transport.on('message', (peer, message) => { if (message.type === 'probe') received = { peer, message }; });
  const message = { type: 'probe', data: { nested: 1 } };
  assert.equal(host.transport.send(a.selfId, message), true);
  message.data.nested = 9; assert.equal(received, undefined); await drain();
  assert.deepEqual(received, { peer: host.selfId, message: { type: 'probe', data: { nested: 1 } } }); off();
});

sessionTest('host stays connecting until registration and reaches a lobby without entering 3D', async lab => {
  lab.network.planOpen({ held: true });
  const host = lab.session('Host'), changes = [], enters = [];
  host.on('change', () => changes.push(host.state)); host.on('enter', match => enters.push(match));
  const opening = host.host('Host', { transport: 'local', bots: 0 }), result = observe(opening);
  assert.equal(host.state, 'connecting'); assert.equal(host.role, 'host'); assert.equal(host.players.size, 0);
  await drain(); assert.equal(result.settled, false);
  host.transport.completeOpen(); await settle(opening);
  assert.equal(host.state, 'lobby'); assert.equal(host.selfId, host.hostId); assert.equal(host.me.admin, true);
  assert.equal(host.players.size, 1); assert.equal(host.match, null); assert.deepEqual(enters, []);
  assert.ok(changes.includes('connecting') && changes.includes('lobby'));
  assert.equal(lab.clock.jobs.size, 0, 'timers:false must not install a heartbeat');
});

sessionTest('join waits for host WELCOME and rejects a forged WELCOME during connection', async lab => {
  const host = await lab.host(), attacker = await lab.join(host, 'Attacker');
  lab.network.hold = record => record.message.type === 'welcome';
  const guest = lab.session('Guest'), entering = [];
  guest.on('enter', match => entering.push(match));
  const joining = guest.join(host.code, 'Guest'), status = observe(joining);
  await drain(); assert.equal(guest.state, 'connecting'); assert.equal(status.settled, false);
  lab.network.inject(guest.transport, attacker.selfId, packet('welcome', {
    hostId: attacker.selfId, lobby: copy(DEFAULT_LOBBY), players: [{ peerId: guest.selfId, name: 'Forged', admin: true }], match: null,
  }));
  await drain(); assert.equal(guest.state, 'connecting'); assert.equal(guest.players.size, 0);
  lab.network.hold = null; lab.network.releaseHeld(); await settle(joining);
  assert.equal(guest.state, 'lobby'); assert.equal(guest.hostId, host.selfId); assert.equal(guest.me.admin, false);
  assert.equal(guest.players.size, 3); assert.deepEqual(entering, []); assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('host assigns unique case-insensitive names and derives identity and privileges from transport', async lab => {
  const host = await lab.host({}, 'Pilot'), a = await lab.join(host, 'pilot'), b = await lab.join(host, ' PILOT\0 ');
  assert.equal(new Set([...host.players.values()].map(p => p.name.toLowerCase())).size, 3);
  assert.equal(a.selfId, a.me.peerId); assert.equal(b.selfId, b.me.peerId);
  const raw = await lab.raw(host);
  raw.send(host.selfId, packet('hello', { name: 'Pilot', peerId: host.selfId, admin: true, loaded: true, inGame: true,
    rank: 999, team: 'red', loadout: { ...protocol.DEFAULT_LOADOUT, paint: 'forged' } }));
  await drain();
  const p = host.players.get(raw.selfId);
  assert.equal(p.peerId, raw.selfId); assert.equal(p.admin, false); assert.equal(p.loaded, false);
  assert.equal(p.inGame, false); assert.equal(p.team, null); assert.equal(p.rank, 26); assert.equal(p.loadout.paint, 'colormap');
  assert.equal(host.players.get(host.selfId).admin, true);
  assert.equal(new Set([...host.players.values()].map(p => p.name.toLowerCase())).size, 4);
});

sessionTest('duplicate maximum-length names remain unique after the host truncates player cards', async lab => {
  const name = 'A'.repeat(20), host = await lab.host({}, name);
  const a = await lab.join(host, name), b = await lab.join(host, name.toLowerCase());
  const names = [...host.players.values()].map(p => p.name.toLowerCase());
  assert.equal(new Set(names).size, 3, `host assigned duplicate names: ${JSON.stringify(names)}`);
  assert.equal(a.me.name, host.players.get(a.selfId).name); assert.equal(b.me.name, host.players.get(b.selfId).name);
});

sessionTest('configured transport selection and copied connection options reach the injected factory', async lab => {
  for (const [kind, prefix] of [['peerjs', 'P'], ['trystero', 'N'], ['local', 'L']]) {
    const host = lab.session('Host'), options = { peer: { host: 'example.invalid', port: 443 }, iceServers: [] };
    host.setConnectionOptions(options); options.peer.port = 1;
    await settle(host.host('Host', { transport: kind, bots: 0 }));
    const guest = await lab.join(host);
    assert.equal(host.transport.kind, kind); assert.equal(guest.transport.kind, kind);
    assert.equal(host.transportKind, kind); assert.equal(guest.transportKind, kind);
    assert.equal(host.code[0], prefix); assert.equal(guest.code, host.code);
    assert.equal(host.transport.options.peer.port, 443);
    host.setConnectionOptions({ peer: { port: 2 } }); assert.equal(host.connectionOptions.peer.port, 443);
    guest.leave(); host.leave(); await drain();
  }
});

sessionTest('rejoining repeatedly creates a fresh transport and clears old room, input and chat state', async lab => {
  const host = await lab.host(), guest = lab.session('Repeat'), ids = new Set(), transports = new Set();
  for (let cycle = 0; cycle < 3; cycle++) {
    await settle(guest.join(host.code, 'Repeat'));
    ids.add(guest.selfId); transports.add(guest.transport);
    assert.equal(guest.players.size, 2); assert.equal(guest.me.name, 'Repeat'); assert.equal(guest.match, null);
    assert.equal(guest.pending.size, 0); assert.equal(guest.remoteInputs.size, 0); assert.deepEqual(guest.chatLog, []);
    host.chat('cycle ' + cycle); await drain(); assert.equal(guest.chatLog.length, 1);
    const oldId = guest.selfId, oldTransport = guest.transport;
    guest.leave(); await drain();
    assert.equal(guest.state, 'idle'); assert.equal(guest.role, null); assert.equal(guest.players.size, 0);
    assert.equal(guest.selfId, ''); assert.equal(guest.code, ''); assert.equal(oldTransport.left, true);
    assert.equal(host.players.has(oldId), false);
  }
  assert.equal(ids.size, 3); assert.equal(transports.size, 3); assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('leave aborts an open and a later provider completion cannot replace a fresh session', async lab => {
  const s = lab.session(); lab.network.planOpen({ held: true, ignoreAbort: true });
  const oldOpen = s.host('Old', { transport: 'local' }), oldStatus = observe(oldOpen), old = s.transport;
  s.leave(); assert.equal(old.signal.aborted, true); assert.equal(old.left, true); assert.equal(s.state, 'idle');
  await settle(s.host('Fresh', { transport: 'local', bots: 0 }));
  const current = { code: s.code, peerId: s.selfId, transport: s.transport };
  old.completeOpen(); await drain();
  assert.equal(oldStatus.settled, true); assert.equal(oldStatus.rejected, true); assert.match(oldStatus.value.message, /отмен/);
  assert.equal(s.state, 'lobby'); assert.equal(s.code, current.code); assert.equal(s.selfId, current.peerId);
  assert.strictEqual(s.transport, current.transport); assert.equal(s.error, '');
  assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('cancelling an ordinary pending host or join open settles promptly and releases all deadlines', async lab => {
  const room = await lab.host();
  for (const hosting of [true, false]) {
    const s = lab.session(); lab.network.planOpen({ held: true });
    const status = observe(hosting ? s.host('Pending', { transport: 'local' }) : s.join(room.code, 'Pending'));
    const tr = s.transport; assert.equal(s.state, 'connecting'); s.leave(); await drain();
    assert.equal(status.settled, true); assert.equal(status.rejected, true); assert.equal(s.state, 'idle');
    assert.equal(tr.signal.aborted, true); assert.equal(tr.left, true); assert.equal(s.players.size, 0);
    assert.equal(s.error, ''); assert.equal(lab.clock.jobs.size, 0);
  }
});

sessionTest('transport errors are reported and a failed connection can be retried without reload', async lab => {
  const s = lab.session(); lab.network.planOpen({ error: new Error('Synthetic provider unavailable') });
  const failure = observe(s.host('Host', { transport: 'local' })); await drain();
  assert.equal(failure.rejected, true); assert.equal(failure.value.message, 'Synthetic provider unavailable');
  assert.equal(s.error, failure.value.message); assert.equal(s.state, 'idle');
  assert.equal(lab.network.transports[0].left, true); assert.equal(lab.clock.jobs.size, 0);
  await settle(s.host('Retry', { transport: 'local', bots: 0 }));
  assert.equal(s.error, ''); assert.equal(s.state, 'lobby'); assert.equal(s.me.name, 'Retry');
});

sessionTest('cancel while waiting for WELCOME clears retry/deadline timers and ignores delayed room data', async lab => {
  const host = await lab.host(); lab.network.hold = record => record.message.type === 'welcome';
  const guest = lab.session(), joining = observe(guest.join(host.code, 'Guest'));
  await drain(); assert.equal(guest.state, 'connecting'); guest.leave(); await drain();
  assert.equal(joining.settled, true); assert.equal(joining.rejected, true);
  assert.equal(guest.state, 'idle'); assert.equal(guest.players.size, 0); assert.equal(lab.clock.jobs.size, 0);
  lab.network.hold = null; lab.network.releaseHeld(); await lab.clock.advance(25_000);
  assert.equal(guest.state, 'idle'); assert.equal(guest.error, ''); assert.equal(host.players.size, 1);
});

sessionTest('open timeout runs at 20 seconds of controlled time, disposes transport and permits retry', async lab => {
  const s = lab.session(); lab.network.planOpen({ held: true });
  const status = observe(s.host('Host', { transport: 'local' })), tr = s.transport;
  await lab.clock.advance(19_999); assert.equal(status.settled, false); assert.equal(s.state, 'connecting');
  await lab.clock.advance(1); assert.equal(status.rejected, true); assert.match(status.value.message, /20/);
  assert.equal(s.state, 'idle'); assert.equal(tr.left, true); assert.equal(tr.signal.aborted, true);
  assert.equal(s.error, status.value.message); assert.equal(lab.clock.jobs.size, 0);
  await settle(s.host('Retry', { transport: 'local', bots: 0 })); assert.equal(s.state, 'lobby');
});

sessionTest('WELCOME timeout runs without real waiting and closes its hello interval', async lab => {
  const host = await lab.host(); lab.network.drop = record => ['welcome', 'room'].includes(record.message.type);
  const guest = lab.session(), status = observe(guest.join(host.code, 'Guest'));
  await drain(); await lab.clock.advance(19_999); assert.equal(status.settled, false);
  await lab.clock.advance(1); assert.equal(status.rejected, true); assert.match(status.value.message, /Хост.*вход/);
  assert.equal(guest.state, 'idle'); assert.equal(lab.clock.jobs.size, 0); assert.equal(host.players.size, 1);
});

sessionTest('joining and receiving START room summaries never enter a battle before an explicit click', async lab => {
  const host = await lab.host({ bots: 2 }), guest = await lab.join(host), hostEnters = [], guestEnters = [];
  host.on('enter', value => hostEnters.push(value)); guest.on('enter', value => guestEnters.push(value));
  await settle(guest.enterMatch()); assert.equal(guest.entering, false); assert.equal(guestEnters.length, 0);
  assert.equal(guest.startMatch(), false); assert.equal(host.startMatch(), true); await drain();
  assert.equal(hostEnters.length, 0); assert.equal(guestEnters.length, 0); assert.equal(guest.localJoined, false);
  assert.equal(guest.match.id, host.match.id); assert.equal(guest.match.running, true);
  assert.equal(host.match.bots.length, 2); assert.equal(new Set(host.match.bots.map(p => p.netId)).size, 2);
  const entering = guest.enterMatch(); await settle(Promise.all([entering, guest.enterMatch(), guest.enterMatch()]));
  assert.equal(guestEnters.length, 1); assert.equal(guest.entering, true);
  assert.equal(host.players.get(guest.selfId).loaded, false, 'enter is not a loaded acknowledgement');
  assert.equal(guestEnters[0].id, host.match.id); assert.equal(guestEnters[0].cfg.mapId, host.lobby.mapId);
  assert.equal(guestEnters[0].players.find(p => p.peerId === guest.selfId).netId, guest.selfId);
  host.publishRoom(); host.publishRoom(); await drain(); assert.equal(guestEnters.length, 1);
  await settle(guest.markLoaded(guest.match.id)); await settle(guest.enterMatch());
  assert.equal(guestEnters.length, 1); assert.equal(guest.entering, false); assert.equal(guest.localJoined, true);
});

sessionTest('late join receives current map, rules, score and clock but waits for enterMatch', async lab => {
  const host = await lab.host({ mode: 'CTF', bots: 1, supplies: 'boxes', scoreLimit: 5 });
  host.startMatch(); host.updateSummary({ red: 3, blue: 2 }, 123);
  const late = lab.session('Late'), events = []; late.on('enter', value => events.push(value));
  await settle(late.join(host.code, 'Late'));
  assert.deepEqual(late.match.score, { red: 3, blue: 2 }); assert.equal(late.match.timeLeft, 123);
  assert.equal(late.match.cfg.mode, 'CTF'); assert.equal(late.match.cfg.supplies, 'boxes');
  assert.equal(late.match.cfg.scoreLimit, 5); assert.equal(late.me.inGame, false); assert.deepEqual(events, []);
  let added = 0; host.onEnterPlayer = async card => { added++; assert.equal(card.netId, late.selfId); };
  await settle(late.enterMatch()); await settle(late.enterMatch());
  assert.equal(added, 1); assert.equal(events.length, 1); assert.equal(host.match.players.length, 1);
});

sessionTest('start is blocked during host loading and an authorized new round resets participation without auto-enter', async lab => {
  const host = await lab.host(), guest = await lab.join(host), events = [];
  host.on('enter', value => events.push(value)); host.startMatch(); const id = host.match.id;
  const loading = host.enterMatch(); assert.equal(host.startMatch(), false); await settle(loading);
  assert.equal(host.startMatch(), false); assert.equal(events.length, 1); assert.equal(host.match.id, id);
  await settle(host.markLoaded(id));
  host.publishRoom(); await drain(); assert.equal(guest.match.id, id);
  assert.equal(host.startMatch(), true); await drain(); assert.notEqual(host.match.id, id);
  assert.equal(host.localJoined, false); assert.equal(host.players.get(host.selfId).inGame, false);
  assert.equal(host.players.get(host.selfId).loaded, false); assert.equal(guest.match.id, host.match.id);
  assert.equal(host.selfId, host.hostId); assert.equal(events.length, 1);
});

sessionTest('peer/net IDs survive roster removal, re-entry and a new match independently of array positions', async lab => {
  const host = await lab.host({ bots: 1 }), a = await lab.join(host, 'A'), b = await lab.join(host, 'B');
  host.startMatch(); await lab.ready(a); await lab.ready(b);
  const aid = a.selfId, bid = b.selfId, hostId = host.selfId;
  assert.deepEqual(host.match.players.map(p => p.netId), [aid, bid]);
  await settle(a.exitMatch()); assert.deepEqual(host.match.players.map(p => p.netId), [bid]);
  assert.equal(host.players.get(aid).inGame, false); assert.equal(host.players.get(aid).loaded, false);
  await lab.ready(a); assert.deepEqual(host.match.players.map(p => p.netId), [bid, aid]);
  assert.equal(a.selfId, aid); assert.equal(b.selfId, bid);
  a.leave(); await drain(); assert.deepEqual(host.match.players.map(p => p.netId), [bid]);
  assert.equal(host.players.has(aid), false); assert.equal(host.selfId, hostId);
  await settle(b.exitMatch()); host.startMatch(); await lab.ready(b);
  assert.equal(host.match.players[0].netId, bid); assert.equal(typeof host.match.bots[0].netId, 'string');
});

sessionTest('active match configuration is immutable while lobby settings apply on the next start', async lab => {
  const host = await lab.host({ tuning: { hull: { viking: { 3: { hp: 80 } } } }, multipliers: { turret: { dmg: 2 } } });
  const guest = await lab.join(host); host.startMatch(); await drain(); const oldCfg = copy(host.match.cfg);
  host.setLobby({ noReload: true, god: true, timeLimit: 10, tod: { preset: 'night', az: 40 },
    tuning: { hull: { viking: { 3: { hp: 100 } } } }, multipliers: { turret: { dmg: 3 } } });
  await drain(); assert.deepEqual(host.match.cfg, oldCfg); assert.deepEqual(guest.match.cfg, oldCfg);
  assert.equal(host.lobby.noReload, true); assert.equal(guest.lobby.god, true);
  host.startMatch(); await drain();
  assert.equal(host.match.cfg.net.lobby.tuning.hull.viking[3].hp, 100);
  assert.equal(guest.match.cfg.net.lobby.multipliers.turret.dmg, 3); assert.equal(host.match.cfg.net.lobby.god, true);
});

sessionTest('clients reject forged room/snapshot/event/kick/closed/decision packets from another peer', async lab => {
  const host = await lab.host(), victim = await lab.join(host, 'Victim'), attacker = await lab.join(host, 'Attacker');
  host.startMatch(); await lab.ready(victim); const before = copy(victim._room()), events = [], closed = [];
  victim.on('snapshot', value => events.push(value)); victim.on('event', value => events.push(value));
  victim.on('closed', value => closed.push(value));
  lab.network.drop = record => record.message.type === 'decision';
  const pending = victim.request('team', 'red'), pendingStatus = observe(pending); await drain();
  const requestId = [...victim.pending.keys()][0];
  for (const [type, data] of [
    ['room', { ...before, hostId: attacker.selfId, lobby: { ...before.lobby, god: true } }],
    ['snapshot', { ...fullSnapshot(100), matchId: victim.match.id }],
    ['event', { matchId: victim.match.id, event: { kind: 'kill', id: victim.selfId } }],
    ['kick', { reason: 'Forged kick' }], ['closed', { reason: 'Forged close' }],
    ['decision', { id: requestId, ok: true }],
  ]) {
    assert.equal(attacker.transport.send(victim.selfId, packet(type, data)), false, 'star transport forbids client-client sends');
    lab.network.inject(victim.transport, attacker.selfId, packet(type, data));
  }
  await drain(); assert.deepEqual(victim._room(), before); assert.equal(victim.state, 'lobby');
  assert.deepEqual(events, []); assert.deepEqual(closed, []); assert.equal(pendingStatus.settled, false);
  victim.leave(); const result = await settle(pending); assert.equal(result.ok, false);
});

sessionTest('host rejects forged administrative packets from guests and unknown peers', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await drain();
  const before = copy(host._room());
  for (const type of ['room', 'welcome', 'snapshot', 'event', 'kick', 'closed', 'decision']) {
    const data = type === 'room' || type === 'welcome' ? { ...before, lobby: { ...before.lobby, god: true } } : { reason: 'forged', seq: 100, ok: true };
    guest.transport.send(host.selfId, packet(type, data));
    lab.network.inject(host.transport, 'unknown:peer', packet(type, data));
  }
  await drain(); assert.deepEqual(host._room(), before); assert.equal(host.state, 'lobby');
  assert.equal(guest.setLobby({ god: true }), false); guest.kick(host.selfId); await drain();
  assert.equal(host.players.has(host.selfId), true); assert.equal(host.lobby.god, false);
});

sessionTest('input requires room membership, current match and completed loading, and never creates entities', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await drain();
  const send = (seq, matchId = host.match.id) => guest.transport.send(host.selfId,
    packet('input', { seq, matchId, input: { ...emptyInput(), throttle: 1 } }));
  guest.sendInput(emptyInput()); send(1); await drain(); assert.equal(host.remoteInputs.size, 0);
  await settle(guest.enterMatch()); send(2); await drain(); assert.equal(host.remoteInputs.size, 0);
  await settle(guest.markLoaded('wrong:match')); assert.equal(host.players.get(guest.selfId).loaded, false);
  await settle(guest.markLoaded(host.match.id)); send(3, 'old:match'); await drain(); assert.equal(host.remoteInputs.size, 0);
  const count = host.match.players.length;
  lab.network.inject(host.transport, 'unknown:peer', packet('input', { seq: 99, matchId: host.match.id, input: emptyInput() }));
  send(4); await drain(); assert.equal(host.remoteInputs.size, 1); assert.equal(host.inputFor(guest.selfId).seq, 4);
  assert.equal(host.players.has('unknown:peer'), false); assert.equal(host.match.players.length, count);
  await settle(guest.exitMatch()); send(5); await drain(); assert.equal(host.remoteInputs.has(guest.selfId), false);
});

sessionTest('host accepts increasing sanitized seq only and neutralizes controls at the 500 ms age boundary', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  const send = (seq, throttle, extra = {}) => guest.transport.send(host.selfId,
    packet('input', { matchId: host.match.id, seq, input: { ...emptyInput(), throttle }, ...extra }));
  send(7, 1, { peerId: host.selfId, admin: true }); await drain();
  const accepted = copy(host.remoteInputs.get(guest.selfId));
  assert.equal(accepted.seq, 7); assert.equal(accepted.input.throttle, 1); assert.equal(accepted.input.admin, undefined);
  send(7, -1); send(6, -1); send(8, NaN); send(9, Infinity); send(10, '1'); await drain();
  assert.deepEqual(host.remoteInputs.get(guest.selfId), accepted); assert.equal(host.remoteInputs.has(host.selfId), false);
  await lab.clock.advance(499); assert.equal(host.inputFor(guest.selfId).input.throttle, 1);
  await lab.clock.advance(1); assert.deepEqual(host.inputFor(guest.selfId), { seq: 7, input: emptyInput() });
  send(11, -1); await drain(); assert.equal(host.inputFor(guest.selfId).seq, 11);
  assert.equal(host.inputFor(guest.selfId).input.throttle, -1);
});

sessionTest('input floods are bounded per peer and recover at the documented rate without poisoning seq', async lab => {
  const host = await lab.host(), a = await lab.join(host, 'A'), b = await lab.join(host, 'B');
  host.startMatch(); await lab.ready(a); await lab.ready(b);
  for (let seq = 1; seq <= 100; seq++) a.transport.send(host.selfId, packet('input', { seq, matchId: host.match.id, input: emptyInput() }));
  b.sendInput({ ...emptyInput(), throttle: 1 }); await drain();
  assert.equal(host.inputFor(a.selfId).seq, 12, 'only the input burst is accepted');
  assert.equal(host.inputFor(b.selfId).seq, 1, 'one flooding peer cannot exhaust another peer');
  await lab.clock.advance(25);
  a.transport.send(host.selfId, packet('input', { seq: 101, matchId: host.match.id, input: emptyInput() })); await drain();
  assert.equal(host.inputFor(a.selfId).seq, 101, '40/s defensive input budget refills one token in 25 ms');
});

sessionTest('snapshot delivery preserves complete schema and ack, rejects stale seq and wrong match, and is volatile', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  const received = []; guest.on('snapshot', value => received.push(value));
  const controls = { ...emptyInput(), throttle: 1, fire: true }; guest.sendInput(controls); await drain();
  const seq = guest.seq, state = fullSnapshot(2, guest.selfId); state.tanks[0].ack = seq;
  host.sendSnapshot(state); state.tanks[0].effects.dd = 999; await drain();
  host.sendSnapshot(fullSnapshot(1, guest.selfId)); host.sendSnapshot(fullSnapshot(2, guest.selfId));
  host.transport.send(guest.selfId, packet('snapshot', { ...fullSnapshot(3), matchId: 'old:match' })); await drain();
  assert.equal(received.length, 1); assert.equal(guest.snapshotSeq, 2);
  assert.equal(received[0].tanks[0].ack, seq); assert.equal(received[0].tanks[0].effects.dd, 5);
  assert.equal(received[0].mines[0].owner, guest.selfId); assert.equal(received[0].flags[0].carrier, guest.selfId);
  assert.equal(snapshot.validSnapshot(received[0]), true); assert.equal(guest.seq, seq);
  assert.deepEqual(controls, { ...emptyInput(), throttle: 1, fire: true });
  const sent = lab.network.sent.filter(record => record.message.type === 'snapshot');
  assert.equal(sent[0].options.volatile, true);
  const inputs = lab.network.sent.filter(record => record.message.type === 'input'); assert.equal(inputs[0].options.volatile, true);
});

sessionTest('snapshots and combat events stay inactive in the lobby and resume after explicit entry', async lab => {
  const host = await lab.host(), guest = await lab.join(host), snapshots = [], events = [];
  host.startMatch(); await drain();
  guest.on('snapshot', value => snapshots.push(value)); guest.on('event', value => events.push(value));
  host.sendSnapshot(fullSnapshot(1)); host.sendEvent({ kind: 'kill', id: guest.selfId, wid: 'self' }); await drain();
  assert.equal(guest.activeSnapshot, null); assert.equal(guest.snapshotSeq, 0);
  assert.deepEqual(snapshots, []); assert.deepEqual(events, []);
  await lab.ready(guest); host.sendSnapshot(fullSnapshot(2)); host.sendEvent({ kind: 'kill', id: guest.selfId, wid: 'self' }); await drain();
  assert.equal(snapshots.length, 1); assert.equal(events.length, 1);
  await settle(guest.exitMatch()); host.sendSnapshot(fullSnapshot(3)); host.sendEvent({ kind: 'kill', id: guest.selfId, wid: 'self' }); await drain();
  assert.equal(snapshots.length, 1); assert.equal(events.length, 1); assert.equal(guest.activeSnapshot, null);
});

sessionTest('a malformed host snapshot cannot poison the seq cursor and suppress later valid state', async lab => {
  const host = await lab.host(), guest = await lab.join(host), received = [];
  host.startMatch(); await lab.ready(guest); guest.on('snapshot', value => received.push(value));
  const malformed = fullSnapshot(500); malformed.tanks[0].p = [0, 1];
  host.sendSnapshot(malformed); await drain();
  assert.equal(guest.snapshotSeq, 0, 'validate the snapshot before advancing the stale-message cursor');
  assert.equal(guest.activeSnapshot, null); assert.equal(received.length, 0);
  host.sendSnapshot(fullSnapshot(2)); await drain(); assert.equal(guest.snapshotSeq, 2); assert.equal(received.length, 1);
});

sessionTest('requests operate on sender-owned entity and cannot request unknown administrative actions', async lab => {
  const host = await lab.host(), a = await lab.join(host, 'A'), b = await lab.join(host, 'B');
  host.startMatch(); await lab.ready(a); await lab.ready(b); const calls = [];
  host.onRequest = async (peer, kind, payload) => { calls.push({ peer, kind, payload }); return { ok: true }; };
  assert.equal((await settle(a.request('selfDestruct', { peerId: b.selfId, netId: b.selfId, admin: true }))).ok, true);
  assert.equal(calls[0].peer, a.selfId); assert.equal(calls[0].kind, 'selfDestruct');
  assert.equal(host.players.get(b.selfId).inGame, true);
  const before = copy(host._room());
  for (const kind of ['kick', 'setLobby', 'start', 'god', 'spawn', 'admin']) {
    assert.equal((await settle(a.request(kind, { peerId: b.selfId, god: true }))).ok, false, kind);
  }
  assert.equal(calls.length, 1); assert.deepEqual(host._room(), before);
  const raw = await lab.raw(host);
  raw.send(host.selfId, packet('request', { id: 1, kind: 'enter', payload: { peerId: host.selfId, admin: true } }));
  await drain(); assert.equal(host.players.has(raw.selfId), false); assert.deepEqual(host._room(), before);
});

sessionTest('host supply callback owns cooldown time, validates supply names and propagates denial or failure', async lab => {
  const host = await lab.host(), guest = await lab.join(host), calls = [], nextAt = new Map();
  host.startMatch();
  host.onRequest = async (peer, kind, payload) => {
    calls.push({ peer, kind, payload, at: lab.clock.now });
    if (kind === 'dropFlag') throw new Error('Synthetic callback failure');
    const key = peer + ':' + payload;
    if ((nextAt.get(key) || 0) > lab.clock.now) return { ok: false, reason: 'Host cooldown' };
    nextAt.set(key, lab.clock.now + 75_000); return { ok: true };
  };
  assert.equal((await settle(guest.request('supply', 'medkit'))).ok, false); assert.equal(calls.length, 0);
  await lab.ready(guest);
  for (const bad of ['unknown', { supply: 'medkit', peerId: host.selfId }, null, 1]) {
    assert.equal((await settle(guest.request('supply', bad))).ok, false);
  }
  assert.equal(calls.length, 0);
  assert.equal((await settle(guest.request('supply', 'medkit'))).ok, true);
  const denial = await settle(guest.request('supply', 'medkit')); assert.deepEqual({ ok: denial.ok, reason: denial.reason }, { ok: false, reason: 'Host cooldown' });
  assert.equal(calls[0].peer, guest.selfId); assert.equal(calls[0].at, 10_000);
  await lab.clock.advance(75_000); assert.equal((await settle(guest.request('supply', 'medkit'))).ok, true);
  const failure = await settle(guest.request('dropFlag')); assert.equal(failure.ok, false); assert.equal(failure.reason, 'Synthetic callback failure');
  assert.equal((await settle(guest.request('selfDestruct'))).ok, true);
});

sessionTest('the local host uses the same supply callback and owned peer ID as remote players', async lab => {
  const host = await lab.host(), calls = [];
  host.startMatch(); await lab.ready(host);
  host.onRequest = async (peer, kind, payload) => { calls.push({ peer, kind, payload }); return { ok: true }; };
  for (const supply of ['medkit', 'da', 'dd', 'nitro', 'mine']) {
    assert.equal((await settle(host.request('supply', supply))).ok, true);
  }
  assert.deepEqual(calls.map(call => call.payload), ['medkit', 'da', 'dd', 'nitro', 'mine']);
  assert.ok(calls.every(call => call.peer === host.selfId && call.kind === 'supply'));
  assert.equal((await settle(host.request('supply', { supply: 'medkit', peerId: 'victim' }))).ok, false);
  assert.equal(calls.length, 5);
});

sessionTest('duplicate in-flight and completed request IDs invoke a host intent exactly once', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  const gate = deferred(); let calls = 0;
  host.onRequest = async () => { calls++; return gate.promise; };
  try {
    const pending = guest.request('supply', 'mine'); await drain();
    const sent = lab.network.sent.findLast(record => record.from === guest.selfId && record.message.type === 'request');
    guest.transport.send(host.selfId, sent.message); await drain(); assert.equal(calls, 1);
    gate.resolve({ ok: true, reason: 'one mine' }); const result = await settle(pending);
    assert.equal(result.ok, true); assert.equal(result.reason, 'one mine'); assert.equal(guest.pending.size, 0);
    guest.transport.send(host.selfId, sent.message); await drain(); assert.equal(calls, 1);
  } finally { gate.resolve({ ok: false }); await drain(); }
});

sessionTest('matching request IDs from different peers never share a result or entity', async lab => {
  const host = await lab.host(), a = await lab.join(host, 'A'), b = await lab.join(host, 'B'), calls = [];
  host.startMatch(); await lab.ready(a); await lab.ready(b);
  host.onRequest = async (peer, kind, payload) => { calls.push({ peer, kind, payload }); return { ok: true, reason: peer }; };
  const results = await settle(Promise.all([a.request('supply', 'medkit'), b.request('supply', 'nitro')]));
  assert.equal(results[0].reason, a.selfId); assert.equal(results[1].reason, b.selfId);
  assert.deepEqual(calls, [{ peer: a.selfId, kind: 'supply', payload: 'medkit' }, { peer: b.selfId, kind: 'supply', payload: 'nitro' }]);
  assert.equal(a.pending.size, 0); assert.equal(b.pending.size, 0);
});

sessionTest('request floods are bounded while new requests recover after virtual refill', async lab => {
  const host = await lab.host(), guest = await lab.join(host);
  for (let id = 1000; id < 1040; id++) guest.transport.send(host.selfId,
    packet('request', { id, kind: 'team', payload: 'red', matchId: null }));
  await drain();
  const decisions = () => lab.network.sent.filter(record => record.from === host.selfId && record.message.type === 'decision');
  assert.equal(decisions().length, 12);
  await lab.clock.advance(125);
  guest.transport.send(host.selfId, packet('request', { id: 1040, kind: 'team', payload: 'blue', matchId: null })); await drain();
  assert.equal(decisions().length, 13); assert.equal(host.players.get(guest.selfId).team, 'blue');
});

sessionTest('loadout intent validates equipment and calls the host before changing an in-game player', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  const original = copy(host.players.get(guest.selfId).loadout), next = { ...original, hull: 'wasp', turret: 'smoky' }, calls = [];
  host.onRequest = async (peer, kind, payload) => { calls.push({ peer, kind, payload }); return { ok: false, reason: 'denied by host' }; };
  const denied = await settle(guest.setLoadout(next)); assert.equal(denied.ok, false);
  assert.deepEqual(host.players.get(guest.selfId).loadout, original); assert.equal(calls[0].peer, guest.selfId);
  assert.equal(calls[0].kind, 'loadout'); assert.deepEqual(calls[0].payload, next);
  host.onRequest = async () => ({ ok: true });
  const accepted = await settle(guest.setLoadout(next)); assert.equal(accepted.ok, true); assert.match(accepted.reason, /возрожд/);
  assert.deepEqual(host.players.get(guest.selfId).loadout, next);
  assert.equal((await settle(guest.setLoadout({ ...next, hull: 'forged' }))).ok, false);
});

sessionTest('public and team chat route through host, authenticate sender and keep text inert', async lab => {
  const host = await lab.host(), red = await lab.join(host, 'Red'), blue = await lab.join(host, 'Blue'), spectator = await lab.join(host, 'Spectator');
  await settle(host.setTeam('red')); await settle(red.setTeam('red')); await settle(blue.setTeam('blue'));
  red.chat('red only', true); await drain();
  assert.equal(host.chatLog.at(-1).text, 'red only'); assert.equal(red.chatLog.at(-1).team, true);
  assert.equal(blue.chatLog.length, 0); assert.equal(spectator.chatLog.length, 0);
  red.transport.send(host.selfId, packet('chat', { text: '\0  <b>hello</b>\n ', from: 'Forged admin', peerId: host.selfId, team: false }));
  await drain();
  for (const session of [host, red, blue, spectator]) {
    assert.deepEqual(session.chatLog.at(-1), { peerId: red.selfId, from: 'Red', text: '<b>hello</b>', team: false });
  }
  spectator.chat('no team becomes public', true); await drain();
  assert.equal(blue.chatLog.at(-1).text, 'no team becomes public'); assert.equal(blue.chatLog.at(-1).team, false);
});

sessionTest('chat flood budget refills, oversized packets are dropped and logs retain only 80 messages', async lab => {
  const host = await lab.host(), guest = await lab.join(host);
  for (let i = 0; i < 20; i++) guest.chat('burst ' + i);
  guest.transport.send(host.selfId, packet('chat', { text: 'x'.repeat(2000) })); await drain();
  assert.equal(host.chatLog.length, 4); assert.equal(guest.chatLog.length, 4);
  await lab.clock.advance(2000); guest.chat('refilled'); await drain(); assert.equal(host.chatLog.length, 5);
  for (let i = 0; i < 90; i++) { host.chat('host ' + i); await drain(); }
  assert.equal(host.chatLog.length, 80); assert.equal(guest.chatLog.length, 80);
  assert.equal(host.chatLog[0].text, 'host 10'); assert.equal(guest.chatLog.at(-1).text, 'host 89');
});

sessionTest('leaving settles pending requests as cancelled and clears their 15 second timers', async lab => {
  const host = await lab.host(), guest = await lab.join(host);
  lab.network.drop = record => record.message.type === 'decision';
  const pending = guest.request('team', 'red'), status = observe(pending); await drain();
  assert.equal(status.settled, false); assert.equal(guest.pending.size, 1);
  guest.leave(); const result = await settle(pending);
  assert.equal(result.ok, false); assert.match(result.reason, /закрыт/); assert.equal(guest.pending.size, 0);
  assert.equal(lab.clock.jobs.size, 0); await lab.clock.advance(20_000); assert.equal(guest.state, 'idle');
});

sessionTest('request timeout resolves on the exact controlled deadline and late decisions have no effect', async lab => {
  const host = await lab.host(), guest = await lab.join(host);
  lab.network.hold = record => record.message.type === 'decision';
  const pending = guest.request('team', 'red'), status = observe(pending); await drain();
  await lab.clock.advance(14_999); assert.equal(status.settled, false);
  await lab.clock.advance(1); assert.equal(status.settled, true); assert.equal(status.value.ok, false);
  assert.match(status.value.reason, /Хост.*запрос/); assert.equal(guest.pending.size, 0); assert.equal(lab.clock.jobs.size, 0);
  lab.network.hold = null; lab.network.releaseHeld(); await drain();
  assert.equal(status.value.ok, false); assert.equal(guest.pending.size, 0); assert.equal(guest.state, 'lobby');
});

sessionTest('host shutdown closes the room with a reason and resolves pending guest requests', async lab => {
  const host = await lab.host(), guest = await lab.join(host), reasons = [];
  guest.on('closed', reason => reasons.push(reason));
  lab.network.drop = record => record.message.type === 'decision';
  const pending = guest.request('team', 'red'); await drain(); host.leave(); await drain();
  assert.equal((await settle(pending)).ok, false); assert.equal(guest.state, 'idle');
  assert.equal(reasons.length, 1); assert.match(reasons[0], /Хост.*закрыл/); assert.equal(guest.error, reasons[0]);
  assert.equal(guest.players.size, 0); assert.equal(guest.pending.size, 0); assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('only a real host kick removes the player, cancels pending work and blocks same-peer hello', async lab => {
  const host = await lab.host(), guest = await lab.join(host), reasons = [];
  host.startMatch(); await lab.ready(guest); const peer = guest.selfId;
  guest.on('closed', reason => reasons.push(reason));
  lab.network.drop = record => record.message.type === 'decision';
  const pending = guest.request('supply', 'mine'); await drain(); host.kick(peer); await drain();
  assert.equal((await settle(pending)).ok, false); assert.equal(guest.state, 'idle');
  assert.equal(reasons.length, 1); assert.match(reasons[0], /исключил/);
  assert.equal(host.players.has(peer), false); assert.equal(host.match.players.some(p => p.netId === peer), false);
  lab.network.inject(host.transport, peer, packet('hello', { name: 'Back', admin: true, loadout: protocol.DEFAULT_LOADOUT }));
  await lab.clock.advance(100); assert.equal(host.players.has(peer), false);
  assert.equal(host.players.has(host.selfId), true); assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('heartbeat measures RTT and reserves silent players after 12 seconds, then expires their seat', async lab => {
  const host = await lab.host(), guest = await lab.join(host);
  lab.network.hold = record => record.message.type === 'pong';
  host.heartbeat(); await drain(); await lab.clock.advance(37); lab.network.hold = null; lab.network.releaseHeld(); await drain();
  assert.equal(host.pingOf(guest.selfId), 37); assert.equal(host.pingOf(host.selfId), 0);
  guest.transport.send(host.selfId, packet('pong', { id: 99999 })); await drain(); assert.equal(host.pingOf(guest.selfId), 37);
  const lastSeen = lab.clock.now;
  lab.network.drop = record => ['ping', 'pong'].includes(record.message.type);
  await lab.clock.advance(11_999); host.heartbeat(); await drain(); assert.equal(host.players.has(guest.selfId), true);
  const id = guest.selfId;
  await lab.clock.advance(2); host.heartbeat(); await drain(); assert.equal(host.players.get(id).connected, false);
  assert.ok(lab.clock.now - lastSeen > 12_000); assert.equal(host.remoteInputs.has(id), false);
  await lab.clock.advance(RESUME_MS); host.heartbeat(); await drain(); assert.equal(host.players.has(id), false);
});

sessionTest('client heartbeat timeout stops its match, emits a reason and cancels pending requests', async lab => {
  const host = await lab.host(), guest = await lab.join(host), closed = [];
  host.startMatch(); await lab.ready(guest); guest.on('closed', reason => closed.push(reason));
  lab.network.drop = () => true;
  const pending = guest.request('supply', 'mine'); await drain();
  await lab.clock.advance(11_999); guest.heartbeat(); await drain(); assert.equal(guest.state, 'lobby');
  await lab.clock.advance(2); guest.heartbeat(); await drain(); assert.equal(guest.state, 'idle');
  assert.equal(guest.match, null); assert.equal(guest.localJoined, false); assert.equal(closed.length, 1);
  assert.match(closed[0], /хостом.*потерян/); assert.equal((await settle(pending)).ok, false);
  assert.equal(lab.clock.jobs.size, 0);
});

sessionTest('failed asynchronous admission rolls back the roster and can be retried', async lab => {
  const host = await lab.host(), guest = await lab.join(host), events = [], notices = [];
  host.startMatch(); await drain(); guest.on('enter', value => events.push(value)); guest.on('notice', text => notices.push(text));
  host.onEnterPlayer = async () => { throw new Error('Synthetic build failed'); };
  await settle(guest.enterMatch());
  assert.equal(guest.entering, false); assert.equal(host.players.get(guest.selfId).inGame, false);
  assert.equal(host.match.players.length, 0); assert.equal(events.length, 0); assert.equal(notices.at(-1), 'Synthetic build failed');
  host.onEnterPlayer = async () => {}; await lab.ready(guest); assert.equal(events.length, 1);
});

sessionTest('disconnect during pending guest admission cannot leave a ghost entity or enter a departed room', async lab => {
  const host = await lab.host(), guest = await lab.join(host), gate = deferred(), events = [];
  host.startMatch(); await drain(); host.onEnterPlayer = () => gate.promise; guest.on('enter', value => events.push(value));
  try {
    const entering = guest.enterMatch(); await drain(); const peer = guest.selfId;
    guest.leave(); await settle(entering); gate.resolve(); await drain();
    assert.equal(guest.state, 'idle'); assert.equal(guest.match, null); assert.equal(events.length, 0);
    assert.equal(host.players.has(peer), false); assert.equal(host.match.players.some(p => p.netId === peer), false);
    assert.equal(lab.clock.jobs.size, 0);
  } finally { gate.resolve(); await drain(); }
});

sessionTest('leave during a pending local host enter cannot resurrect a match or emit enter', async lab => {
  const host = await lab.host(), events = []; host.startMatch(); host.on('enter', value => events.push(value));
  const entering = host.enterMatch(); host.leave(); await settle(entering);
  assert.equal(host.state, 'idle'); assert.equal(host.match, null, 'leave must invalidate the pending enter result');
  assert.equal(host.localJoined, false); assert.equal(events.length, 0);
});

sessionTest('exit while admission is pending invalidates its eventual enter result', async lab => {
  const host = await lab.host(), guest = await lab.join(host), gate = deferred(), events = [];
  host.startMatch(); await drain(); host.onEnterPlayer = () => gate.promise; guest.on('enter', value => events.push(value));
  try {
    const entering = guest.enterMatch(); await drain();
    await settle(guest.exitMatch()); gate.resolve(); await settle(entering);
    assert.equal(guest.localJoined, false); assert.equal(guest.entering, false);
    assert.equal(host.players.get(guest.selfId).inGame, false); assert.equal(host.match.players.length, 0);
    assert.equal(events.length, 0, 'a cancelled admission must not launch the renderer after exit');
  } finally { gate.resolve(); await drain(); }
});

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

test('tab reload retains connection privacy and server settings without exposing them in invites', () => {
  const storage = new MemoryStorage(), before = new NetSession({ timers: false, storage });
  before.setConnectionOptions({ relayOnly: true, peer: { host: 'peer.example.invalid', secure: true },
    iceServers: [{ urls: 'turn:turn.example.invalid:3478', username: 'test', credential: 'fixture' }] });
  const after = new NetSession({ timers: false, storage }); after.code = 'N-ABCDEFGH';
  assert.deepEqual(after.connectionOptions, before.connectionOptions);
  assert.equal(after.inviteUrl().includes('fixture'), false);
  assert.equal(JSON.stringify(after._room()).includes('credential'), false);
  before.leave(); after.leave();
});

sessionTest('host can leave a battle, retain the room, and move everybody through two maps', async lab => {
  const host = await lab.host(), guest = await lab.join(host), code = host.code;
  host.startMatch(); await lab.ready(host); await lab.ready(guest);
  const first = host.match.id;
  await settle(host.exitMatch()); await drain();
  assert.equal(host.code, code); assert.equal(host.state, 'lobby'); assert.equal(host.match.id, first);
  assert.equal(guest.localJoined, true); assert.equal(host.me.inGame, false);
  host.setLobby({ mapId: 'arena_dm', mode: 'DM', turretsOff: ['thunder'] });
  assert.equal(host.match.cfg.mapId, 'summer_2042'); assert.equal(guest.me.loadout.turret, 'thunder');
  assert.equal(guest.finishMatch(), false); host.finishMatch(); await drain();
  assert.equal(guest.match, null); assert.equal(guest.localJoined, false); assert.equal(guest.state, 'lobby');
  assert.equal(host.players.size, 2); assert.equal(host.code, code);
  host.startMatch(); await lab.ready(host); await lab.ready(guest);
  assert.notEqual(host.match.id, first); assert.equal(guest.match.cfg.mapId, 'arena_dm');
  assert.notEqual(guest.me.loadout.turret, 'thunder'); assert.equal(guest.code, code);
});

sessionTest('tab reload resumes a stable player and existing tank without resetting combat or team', async lab => {
  const storage = new MemoryStorage(), host = await lab.host(), guest = lab.session('Pilot', storage);
  await settle(guest.join(host.code, 'Pilot')); await settle(guest.setTeam('blue'));
  host.startMatch();
  const tanks = new Map(), gone = []; let builds = 0;
  host.onEnterPlayer = async card => { builds++; tanks.set(card.peerId, { hp: 37, reload: 2, score: 9, supplyCd: 99 }); };
  host.on('playerLeft', id => { tanks.delete(id); gone.push(id); });
  await lab.ready(guest); guest.sendInput({ ...emptyInput(), throttle: 1, fire: true }); await drain();
  const id = guest.selfId, before = tanks.get(id), token = guest.resumeCredential;
  assert.ok(token.length === 64); assert.equal(JSON.stringify(host._room()).includes(token), false);
  const outsider = await lab.join(host, 'Other');
  assert.equal(JSON.stringify(outsider._room()).includes(token), false);
  guest.suspend(); await drain();
  assert.equal(host.players.get(id).connected, false); assert.deepEqual(host.inputFor(id).input, emptyInput());
  assert.strictEqual(tanks.get(id), before); assert.deepEqual(gone, []);
  host.setJoinLocked(true);
  const reloaded = lab.session('Other name', storage); await settle(reloaded.join(host.code)); await drain();
  assert.equal(reloaded.selfId, id); assert.notEqual(reloaded.transport.selfId, id);
  assert.equal(reloaded.me.name, 'Pilot'); assert.equal(reloaded.me.team, 'blue');
  assert.equal(reloaded.localJoined, true); await settle(reloaded.markLoaded(reloaded.match.id));
  assert.equal(builds, 1); assert.strictEqual(tanks.get(id), before); assert.deepEqual(before, { hp: 37, reload: 2, score: 9, supplyCd: 99 });
  reloaded.sendInput({ ...emptyInput(), throttle: -1 }); await drain();
  assert.equal(host.inputFor(id).seq, 1); assert.equal(host.inputFor(id).input.throttle, -1);
  assert.equal(host.match.players.filter(p => p.peerId === id).length, 1);
});

sessionTest('resume proof cannot be replaced by a nickname, forged ID or another room host', async lab => {
  const storage = new MemoryStorage(), host = await lab.host(), guest = lab.session('Pilot', storage);
  await settle(guest.join(host.code)); const id = guest.selfId, token = guest.resumeCredential;
  guest.suspend(); await drain();
  const impostor = await lab.join(host, 'Pilot'); assert.notEqual(impostor.selfId, id);
  assert.equal(impostor.me.name, 'Pilot (1)');
  const raw = await lab.raw(host); raw.send(host.selfId, packet('hello', { name: 'Pilot', peerId: id, resumeToken: 'a'.repeat(64) })); await drain();
  assert.equal(host.players.has(raw.selfId), false); assert.equal(host.players.get(id).connected, false);
  const otherHost = await lab.host();
  const poisoned = new ResumeStore(storage).read(); poisoned.code = otherHost.code; new ResumeStore(storage).write(poisoned);
  const reconnect = lab.session('Pilot', storage); await settle(reconnect.join(otherHost.code));
  const hello = lab.network.sent.findLast(r => r.from === reconnect.transport.selfId && r.message.type === 'hello');
  assert.equal(hello.message.data.resumeToken, undefined); assert.equal(JSON.stringify(otherHost._room()).includes(token), false);
});

sessionTest('expired and kicked resume capabilities are revoked and explicit leave clears tab storage', async lab => {
  const storage = new MemoryStorage(), host = await lab.host(), guest = lab.session('Pilot', storage);
  await settle(guest.join(host.code)); const id = guest.selfId; guest.suspend(); await drain();
  await lab.clock.advance(RESUME_MS); host.heartbeat(); await drain(); assert.equal(host.players.has(id), false);
  const reload = lab.session('Pilot', storage); await assert.rejects(settle(reload.join(host.code)), /истекло/);
  assert.equal(new ResumeStore(storage).read(), null);
  await settle(reload.join(host.code)); const saved = new ResumeStore(storage).read(); host.kick(reload.selfId); await drain();
  new ResumeStore(storage).write(saved); const kicked = lab.session('Pilot', storage);
  await assert.rejects(settle(kicked.join(host.code)), /истекло/);
  await settle(kicked.join(host.code)); kicked.leave(); await drain(); assert.equal(new ResumeStore(storage).read(), null);
});

sessionTest('room capacity and closed admission are host-owned and do not disconnect members', async lab => {
  const host = await lab.host({ maxPlayers: 2 }), guest = await lab.join(host);
  const extra = lab.session(); await assert.rejects(settle(extra.join(host.code)), /свободных мест/);
  assert.equal(guest.setJoinLocked(false), false); host.setJoinLocked(true); await drain();
  assert.equal(guest.joinLocked, true); assert.equal(guest.state, 'lobby');
  guest.leave(); await drain(); await assert.rejects(settle(extra.join(host.code)), /закрыл вход/);
  host.setJoinLocked(false); await settle(extra.join(host.code)); assert.equal(host.players.size, 2);
});

sessionTest('requests from an old round cannot affect a replacement battle', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  let calls = 0; host.onRequest = async () => { calls++; return { ok: true }; };
  lab.network.hold = r => r.message.type === 'request'; const pending = guest.request('supply', 'mine'); await drain();
  host.finishMatch(); host.startMatch(); await drain(); lab.network.hold = null; lab.network.releaseHeld(); await drain();
  assert.equal((await settle(pending)).ok, false); assert.equal(calls, 0); assert.equal(guest.localJoined, false);
});

sessionTest('ending a round during asset admission cancels both sides without resurrecting it', async lab => {
  const host = await lab.host(), guest = await lab.join(host), gate = deferred(); host.startMatch();
  await drain(); host.onEnterPlayer = () => gate.promise; const entering = guest.enterMatch(); await drain();
  host.finishMatch(); await drain(); gate.resolve(); await settle(entering);
  assert.equal(host.match, null); assert.equal(guest.match, null); assert.equal(guest.entering, false);
});

sessionTest('malformed host room and effects are rejected before touching client state', async lab => {
  const host = await lab.host(), guest = await lab.join(host); host.startMatch(); await lab.ready(guest);
  const before = copy(guest._room()), events = []; guest.on('event', e => events.push(e));
  for (const mutate of [r => r.players.push(r.players[0]), r => r.match.players[0].loadout = null,
    r => r.match.cfg.net.lobby.mapId = 'missing', r => r.hostId = guest.selfId, r => r.match.bots = [null]]) {
    const room = copy(host._room()); mutate(room); host._send(guest.selfId, 'room', room); await drain(); assert.deepEqual(guest._room(), before);
  }
  for (const e of [{ kind: 'shot', id: guest.selfId, p: [1, 2] }, { kind: 'impact', p: [1, 2, 3], n: [0, 1, 0], weapon: '../bad', mod: 0 },
    { kind: 'damage', id: guest.selfId, d: Infinity, wid: 'smoky' }, { kind: 'admin' }]) host.sendEvent(e);
  await drain(); assert.deepEqual(events, []);
  host.sendEvent({ kind: 'kill', id: guest.selfId, wid: 'self' }); await drain(); assert.equal(events.length, 1);
});

test('presets survive storage, validate unavailable maps and describe effective rule differences', () => {
  const storage = new MemoryStorage(), presets = new RoomPresets(storage, MAPS);
  const rules = protocol.cleanLobby({ ...copy(DEFAULT_LOBBY), mines: false, turretsOff: ['railgun'], tuning: { hull: { viking: { 3: { hp: 180 } } } } }, MAPS);
  presets.save('Дуэль', rules); rules.bots = 17;
  assert.equal(presets.list()[0].rules.bots, 3);
  const labels = ruleDifferences(presets.list()[0].rules);
  assert.ok(labels.includes('Без мин')); assert.ok(labels.some(s => s.includes('180') && s.includes('150')));
  presets.remove('Дуэль'); assert.deepEqual(presets.list(), []);
  assert.throws(() => presets.save('bad', { ...rules, mapId: 'gone' }));
});

test('camera has no idle bob, bounds its response, suppresses motion while aiming and settles after bumps', () => {
  const camera = new CameraMotion();
  for (let i = 0; i < 120; i++) camera.step(1 / 60, { grounded: 1 });
  assert.equal(camera.offset, 0); assert.equal(camera.fov, 0);
  // Sustained acceleration, including overspeed, must saturate both FOV contributions.
  for (let i = 0; i < 120; i++) {
    camera.step(1 / 60, { speed: 10 + i / 6, maxSpeed: 10, grounded: 1 });
    assert.ok(camera.fov >= 0 && camera.fov <= 10, `FOV exceeds the acceleration limit: ${camera.fov}`);
  }
  assert.ok(camera.fov > 9.9, 'acceleration should allow a boost above the steady 8 degree limit');
  let peakOffset = 0;
  for (let i = 0; i < 120; i++) {
    camera.step(1 / 60, { speed: 10, maxSpeed: 10, vertical: i % 2 ? 2 : -2, grounded: 1 });
    peakOffset = Math.max(peakOffset, Math.abs(camera.offset));
    assert.ok(camera.fov >= 0 && camera.fov <= 10, `FOV exceeds the acceleration limit: ${camera.fov}`);
    assert.ok(Math.abs(camera.offset) <= .065);
  }
  assert.ok(camera.fov > 7.9 && camera.fov <= 8.01, 'steady speed should approach the current 8 degree FOV boost');
  assert.ok(peakOffset > .001, 'the bump fixture must produce motion before testing decay');
  const movingFov = camera.fov;
  for (let i = 0; i < 240; i++) camera.step(1 / 60, { speed: 10, grounded: 1, aim: 1 });
  assert.ok(camera.fov < .001 && camera.fov < movingFov * .001, 'aiming must decay an existing FOV boost');
  assert.ok(Math.abs(camera.offset) < .00001 && Math.abs(camera.offset) < peakOffset * .001, 'suspension motion must decay after the bumps stop');
  camera.step(1, { speed: 1000, vertical: 1000, grounded: 1 }); assert.equal(camera.fov, 0); assert.equal(camera.offset, 0);
});
