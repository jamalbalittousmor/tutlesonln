// Versioned, DOM-free contracts. docs/specs/multiplayer-v2.md
import { HULLS, TURRETS, hull, turret } from '../data/stats.js';

export class Events {
  constructor() { this.listeners = new Map(); }
  on(type, fn) { const set = this.listeners.get(type) || new Set(); set.add(fn); this.listeners.set(type, set); return () => set.delete(fn); }
  emit(type, ...args) { for (const fn of [...(this.listeners.get(type) || [])]) fn(...args); }
}
export const VERSION = 3;
export const INPUT_HZ = 30, SNAP_HZ = 15, STEP = 1 / 60;
export const SUPPLIES = ['medkit', 'da', 'dd', 'nitro', 'mine'];
export const emptyInput = () => ({ throttle: 0, steer: 0, turret: 0, fire: false, center: false, turretTo: null, gunPitch: null, aimPitch: null, manualAim: true, autoAim: 'orig' });
export const clone = value => JSON.parse(JSON.stringify(value));
export const record = v => !!v && typeof v === 'object' && !Array.isArray(v);
export const finite = (v, a, b) => typeof v === 'number' && Number.isFinite(v) && v >= a && v <= b;
export const bounded = (v, a, b, fallback) => finite(v, a, b) ? v : fallback;
const one = (v, list, fallback) => list.includes(v) ? v : fallback;
export const cleanText = (s, limit = 200) => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit);
export const validId = v => typeof v === 'string' && /^[a-zA-Z0-9:_-]{1,100}$/.test(v);
export const DEFAULT_LOADOUT = Object.freeze({ hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3, paint: 'colormap', skin: null });
export const DEFAULT_LOBBY = Object.freeze({
  mapId: 'summer_2042', mode: 'TDM', timeLimit: 15, scoreLimit: 0, bots: 3, botLevel: 'easy', botTier: 'mixed',
  supplies: 'all', ff: false, sky: 'auto', theme: null,
  tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' },
  noReload: false, oneShot: false, god: false, hullsOff: [], turretsOff: [],
  tuning: { hull: {}, turret: {} }, multipliers: { hull: {}, turret: {} }, transport: 'trystero',
  maxPlayers: 8, mines: true,
});

export function cleanLoadout(v, lobby = DEFAULT_LOBBY, paints = []) {
  if (!record(v) || !HULLS.includes(v.hull) || !TURRETS.includes(v.turret) ||
    !Number.isInteger(v.hullMod) || !Number.isInteger(v.turretMod) || v.hullMod < 0 || v.hullMod > 3 || v.turretMod < 0 || v.turretMod > 3 ||
    lobby.hullsOff.includes(v.hull) || lobby.turretsOff.includes(v.turret)) return null;
  return { hull: v.hull, hullMod: v.hullMod, turret: v.turret, turretMod: v.turretMod,
    paint: paints.includes(v.paint) ? v.paint : (paints.includes('colormap') ? 'colormap' : paints[0] || 'colormap'), skin: null };
}
export function allowedLoadout(v, lobby, paints) {
  return cleanLoadout(v, lobby, paints) || cleanLoadout({ ...DEFAULT_LOADOUT,
    hull: HULLS.find(h => !lobby.hullsOff.includes(h)), turret: TURRETS.find(t => !lobby.turretsOff.includes(t)) }, lobby, paints);
}
// Only numeric data already present in that weapon's contract may be overridden.
export function statFields(kind, id, mod) {
  const src = kind === 'hull' ? hull(id, mod) : turret(id, mod);
  return Object.entries(src).filter(([key, val]) => !['id', 'mod', 'skin'].includes(key) &&
    (typeof val === 'number' || Array.isArray(val) && val.every(x => typeof x === 'number')));
}
function cleanTuning(v, multipliers = false) {
  const out = { hull: {}, turret: {} };
  for (const [kind, ids] of [['hull', HULLS], ['turret', TURRETS]]) {
    if (!record(v?.[kind])) continue;
    if (multipliers) {
      const keys = new Set(ids.flatMap(id => statFields(kind, id, 3).map(([k]) => k)));
      for (const key of keys) if (finite(v[kind][key], 0.05, 20)) out[kind][key] = v[kind][key];
    } else for (const id of ids) for (let mod = 0; mod < 4; mod++) {
      const over = v[kind][id]?.[mod]; if (!record(over)) continue;
      const row = {};
      for (const [field, base] of statFields(kind, id, mod)) {
        const value = over[field]; const min = ['mass', 'hp', 'reload', 'fuel', 'tankReload', 'fullCharge', 'charge', 'shots', 'speed', 'rot'].includes(field) ? 0.02 : 0;
        if (Array.isArray(base)) { if (Array.isArray(value) && value.length === base.length && value.every(x => finite(x, field === 'aimRange' ? -90 : 0, 10000))) row[field] = value.slice(); }
        else if (finite(value, min, field === 'mass' ? 50000 : 10000)) row[field] = value;
      }
      if (Object.keys(row).length) { (out[kind][id] ||= {})[mod] = row; }
    }
  }
  return out;
}
export function cleanLobby(value, maps = []) {
  const v = record(value) ? value : {}, d = DEFAULT_LOBBY;
  const map = maps.find(x => x.id === v.mapId && x.ok !== false);
  if (maps.length && !map) throw new Error('Выберите доступную карту');
  const mode = one(v.mode, ['DM', 'TDM', 'CTF'], d.mode);
  if (map && !map.modes.includes(mode)) throw new Error('Эта карта не поддерживает выбранный режим');
  const hullsOff = HULLS.filter(x => Array.isArray(v.hullsOff) && v.hullsOff.includes(x)), turretsOff = TURRETS.filter(x => Array.isArray(v.turretsOff) && v.turretsOff.includes(x));
  if (hullsOff.length === HULLS.length || turretsOff.length === TURRETS.length) throw new Error('Оставьте хотя бы один корпус и одну пушку');
  const tod = { ...d.tod };
  for (const [key, range] of Object.entries({ elev: [-90, 90], az: [-360, 360], sun: [0, 4], amb: [0, 4], fog: [0, 4], tint: [-1, 1] })) tod[key] = bounded(v.tod?.[key], ...range, tod[key]);
  tod.preset = one(v.tod?.preset, ['map', 'morning', 'day', 'evening', 'sunset', 'night', 'overcast', 'custom'], 'map');
  tod.sky = one(v.tod?.sky, ['auto', 'proc'], 'auto');
  return { mapId: map?.id || cleanText(v.mapId, 100) || d.mapId, mode,
    timeLimit: bounded(v.timeLimit, 0, 120, d.timeLimit), scoreLimit: Math.floor(bounded(v.scoreLimit, 0, 1000, 0)),
    bots: Math.floor(bounded(v.bots, 0, 31, d.bots)), botLevel: one(v.botLevel, ['easy', 'normal', 'hard'], 'easy'),
    botTier: one(v.botTier, ['mine', 'mixed', '0', '1', '2', '3'], 'mixed'), supplies: one(v.supplies, ['all', 'boxes', 'none'], 'all'),
    ff: v.ff === true, sky: one(v.sky, ['auto', 'proc', ...Array.from({ length: 8 }, (_, i) => 'sky' + i)], 'auto'),
    theme: v.theme === 'space' ? 'space' : null, tod, noReload: v.noReload === true, oneShot: v.oneShot === true, god: v.god === true,
    hullsOff, turretsOff, maxPlayers: Math.floor(bounded(v.maxPlayers, 2, 32, d.maxPlayers)), mines: v.mines !== false,
    tuning: cleanTuning(v.tuning), multipliers: cleanTuning(v.multipliers, true), transport: one(v.transport, ['trystero', 'peerjs', 'local'], 'trystero') };
}

// Never accept arbitrary battle configuration or player properties from the wire.
export function matchConfig(lobby, count = 1) {
  const l = lobby;
  return { mapId: l.mapId, mode: l.mode, timeLimit: l.timeLimit, scoreLimit: l.scoreLimit, bots: 0,
    maxPlayers: Math.max(8, count + l.bots), botLevel: l.botLevel, supplies: l.supplies, ff: l.ff,
    sky: l.sky === 'auto' ? null : l.sky, theme: l.theme, tod: clone(l.tod), net: { lobby: clone(l) } };
}
export function cleanRoom(data, maps, paints, hostId) {
  try {
    if (!record(data) || data.hostId !== hostId || !validId(hostId) || !Array.isArray(data.players) || !data.players.length || data.players.length > 32) return null;
    const ids = new Set();
    const card = (p, bot = false) => {
      if (!record(p) || !(bot ? p.peerId === null && validId(p.netId) : validId(p.peerId)) ||
        typeof p.name !== 'string' || p.name.length > 28 || ![null, 'red', 'blue'].includes(p.team)) throw Error('card');
      const lo = cleanLoadout(p.loadout, DEFAULT_LOBBY, paints);
      if (!lo) throw Error('loadout');
      const id = bot ? p.netId : p.peerId;
      return { peerId: p.peerId, netId: id, name: cleanText(p.name, 28), team: p.team, loadout: lo,
        rank: Math.floor(bounded(p.rank, 0, 26, 0)), admin: p.peerId === hostId,
        inGame: p.inGame === true, loaded: p.loaded === true, connected: p.connected !== false,
        rtt: finite(p.rtt, 0, 12000) ? p.rtt : null };
    };
    const players = data.players.map(p => { const c = card(p); if (ids.has(c.peerId)) throw Error('duplicate'); ids.add(c.peerId); return c; });
    if (!ids.has(hostId)) return null;
    const lobby = cleanLobby(data.lobby, maps);
    let match = null;
    if (data.match != null) {
      const m = data.match;
      if (!record(m) || !validId(m.id) || typeof m.running !== 'boolean' || !record(m.score) ||
        !['red', 'blue'].every(k => finite(m.score[k], -1e6, 1e9)) || !(m.timeLeft === null || finite(m.timeLeft, 0, 7200)) ||
        !Array.isArray(m.players) || m.players.length > 32 || !Array.isArray(m.bots) || m.bots.length > 31) return null;
      const seen = new Set(), roster = m.players.map(p => {
        const c = card(p); if (!ids.has(c.peerId) || seen.has(c.peerId)) throw Error('roster'); seen.add(c.peerId); return c;
      });
      const bots = m.bots.map(p => { const c = card(p, true); if (ids.has(c.netId) || seen.has(c.netId)) throw Error('bot'); seen.add(c.netId); return c; });
      const rules = cleanLobby(m.cfg?.net?.lobby, maps);
      match = { id: m.id, running: m.running, ready: m.ready === true, score: { red: m.score.red, blue: m.score.blue },
        timeLeft: m.timeLeft, players: roster, bots, cfg: matchConfig(rules, players.length) };
    }
    return { lobby, players, match, joinLocked: data.joinLocked === true };
  } catch { return null; }
}

export function validEvent(e) {
  if (!record(e)) return false;
  const vector = v => Array.isArray(v) && v.length === 3 && v.every(n => finite(n, -1e6, 1e6));
  const weapon = v => TURRETS.includes(v) || ['mine', 'fall', 'self'].includes(v);
  switch (e.kind) {
    case 'impact': return vector(e.p) && vector(e.n) && weapon(e.weapon) && Number.isInteger(e.mod) && finite(e.mod, 0, 3) &&
      (e.tank === undefined || typeof e.tank === 'boolean') && (e.bounce === undefined || typeof e.bounce === 'boolean') &&
      (e.projectileId === undefined || validId(e.projectileId));
    case 'shot': {
      const tagged = ['fxV', 'generation', 'shotSeq', 'tick'].some(key => Object.hasOwn(e, key));
      return validId(e.id) && vector(e.p) && vector(e.d) && weapon(e.weapon) &&
        (e.mod === undefined || (Number.isInteger(e.mod) && finite(e.mod, 0, 3))) &&
        (!['railgun', 'shaft'].includes(e.weapon) || vector(e.end)) &&
        (!tagged || e.fxV === 1 && (finite(e.generation, 0, 1e9) || validId(e.generation)) &&
          Number.isSafeInteger(e.shotSeq) && e.shotSeq >= 0 && Number.isSafeInteger(e.tick) && e.tick >= 0 && vector(e.end));
    }
    case 'damage': return validId(e.id) && (e.src == null || validId(e.src)) && finite(e.d, 0, 1e6) && weapon(e.wid) && (e.p == null || vector(e.p));
    case 'kill': return validId(e.id) && (e.src == null || validId(e.src)) && weapon(e.wid);
    case 'flag': return ['take', 'lose', 'return', 'capture'].includes(e.action) && ['red', 'blue'].includes(e.team) && (e.id == null || validId(e.id));
    case 'pickup': return validId(e.id) && ['medkit', 'armorup', 'damageup', 'nitro', 'crystal', 'crystal_100'].includes(e.bonus) &&
      (e.boxId === undefined || validId(e.boxId)) && (e.p === undefined || vector(e.p));
    default: return false;
  }
}
export function tunedStats(base, kind, id, mod, lobby) {
  const over = lobby?.tuning?.[kind]?.[id]?.[mod] || {}, mul = lobby?.multipliers?.[kind] || {}, out = { ...base };
  for (const [key, val] of Object.entries(base)) {
    const value = over[key] ?? val, factor = mul[key] ?? 1;
    if (typeof val === 'number') out[key] = key === 'mod' ? val : value * factor;
    else if (Array.isArray(val) && val.every(x => typeof x === 'number')) out[key] = value.map(x => x * factor);
  }
  if (out.dmg) out.dmg.sort((a, b) => a - b);
  if (out.aimDmg) out.aimDmg.sort((a, b) => a - b);
  return out;
}
export function cleanInput(v) {
  if (!record(v) || !Number.isSafeInteger(v.seq) || v.seq < 1 || !record(v.input)) return null;
  const i = v.input;
  if (!['throttle', 'steer', 'turret'].every(k => finite(i[k], -1, 1)) || typeof i.fire !== 'boolean') return null;
  if (!['turretTo', 'gunPitch', 'aimPitch'].every(k => i[k] == null || finite(i[k], k === 'turretTo' ? -Math.PI : -1.6, k === 'turretTo' ? Math.PI : 1.6))) return null;
  return { seq: v.seq, input: { throttle: i.throttle, steer: i.steer, turret: i.turret, fire: i.fire,
    center: i.center === true, turretTo: i.turretTo ?? null, gunPitch: i.gunPitch ?? null, aimPitch: i.aimPitch ?? null,
    manualAim: i.manualAim === true, autoAim: i.autoAim === 'off' ? 'off' : 'orig' } };
}
const LIMITS = { hello: 3000, welcome: 60000, room: 60000, input: 1500, request: 4000, decision: 60000, snapshot: 100000, event: 12000, chat: 1800, ping: 600, pong: 600, bye: 600, closed: 1000, kick: 1000 };
export function packet(type, data = {}) { return { v: VERSION, type, data }; }
export function validPacket(m) {
  if (!record(m) || m.v !== VERSION || typeof m.type !== 'string' || !Object.hasOwn(LIMITS, m.type) || !record(m.data)) return false;
  try { return new TextEncoder().encode(JSON.stringify(m)).length <= LIMITS[m.type]; } catch { return false; }
}
export class RateLimit {
  constructor(rate, burst = rate) { this.rate = rate; this.burst = burst; this.tokens = burst; this.last = 0; }
  allow(now) { this.tokens = Math.min(this.burst, this.tokens + Math.max(0, now - this.last) * this.rate / 1000); this.last = now; if (this.tokens < 1) return false; this.tokens--; return true; }
}
