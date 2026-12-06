// Pure snapshot and prediction bookkeeping: no scene, no browser.
import { finite, record, validId, SUPPLIES } from './protocol.js';
import { HULLS, TURRETS } from '../data/stats.js';
export const num = (v, digits = 3) => Number.isFinite(v) ? +v.toFixed(digits) : 0;
export const xyz = v => [num(v.x), num(v.y), num(v.z)];
export const xyzw = v => [...xyz(v), num(v.w, 5)];

const vector = (v, n, min = -1e6, max = 1e6) => Array.isArray(v) && v.length === n && v.every(x => finite(x, min, max));
const quat = v => vector(v, 4, -1.001, 1.001) && Math.abs(Math.hypot(...v) - 1) < 0.15;
const team = v => v === null || v === 'red' || v === 'blue';
const loadout = v => record(v) && HULLS.includes(v.hull) && TURRETS.includes(v.turret) &&
  Number.isInteger(v.hullMod) && v.hullMod >= 0 && v.hullMod <= 3 && Number.isInteger(v.turretMod) && v.turretMod >= 0 && v.turretMod <= 3 &&
  typeof v.paint === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v.paint) && v.skin === null;
const controls = v => record(v) && ['throttle', 'steer', 'turret'].every(k => finite(v[k], -1, 1)) && typeof v.fire === 'boolean' &&
  (v.center === undefined || typeof v.center === 'boolean') && (v.turretTo === undefined || v.turretTo === null || finite(v.turretTo, -Math.PI, Math.PI)) &&
  (v.gunPitch === undefined || v.gunPitch === null || finite(v.gunPitch, -1.6, 1.6)) &&
  (v.aimPitch === undefined || v.aimPitch === null || finite(v.aimPitch, -1.6, 1.6)) &&
  (v.manualAim === undefined || typeof v.manualAim === 'boolean') && (v.autoAim === undefined || v.autoAim === 'orig' || v.autoAim === 'off');
const counters = v => record(v) && ['kills', 'deaths', 'score', 'flags', 'returns', 'damage'].every(k => finite(v[k], 0, 1e9));
const weapon = v => record(v) && finite(v.reload, 0, 1e6) && (v.ammo === undefined || finite(v.ammo, 0, 1e6)) &&
  (v.fuel === undefined || finite(v.fuel, 0, 1e6)) && (v.charge === undefined || finite(v.charge, -1, 1e6)) &&
  (v.active === undefined || typeof v.active === 'boolean') && (v.state === undefined || ['idle', 'press', 'scope'].includes(v.state)) &&
  ['pressT', 'scopeT', 'reach'].every(k => v[k] === undefined || finite(v[k], 0, 1e6)) &&
  (v.aimPitch === undefined || finite(v.aimPitch, -Math.PI, Math.PI)) && (v.healMode === undefined || typeof v.healMode === 'boolean') &&
  (v.target === undefined || v.target === null || validId(v.target));

export function validSnapshot(s) {
  if (!record(s) || !Number.isSafeInteger(s.seq) || !finite(s.time, 0, 1e9) || !Array.isArray(s.tanks) || s.tanks.length > 96) return false;
  if (s.seq < 1 || !Number.isSafeInteger(s.tick) || s.tick < 0 || !finite(s.roundStart, 0, 1e9) ||
    !Number.isSafeInteger(s.roundNo) || s.roundNo < 1 || !finite(s.restartAt, 0, 1e9) ||
    !['loading', 'play', 'end'].includes(s.state) || typeof s.paused !== 'boolean' ||
    !(s.timeLeft === null || finite(s.timeLeft, -1, 1e9)) || !record(s.score) ||
    !finite(s.score.red, -1e6, 1e9) || !finite(s.score.blue, -1e6, 1e9)) return false;
  const ids = new Set();
  if (!s.tanks.every(t => {
    if (!record(t) || !validId(t.id) || ids.has(t.id)) return false; ids.add(t.id);
    return record(t.card) && t.card.netId === t.id && (t.card.peerId === null || validId(t.card.peerId)) &&
      typeof t.card.name === 'string' && t.card.name.length <= 64 && team(t.card.team) &&
      Number.isInteger(t.card.rank) && t.card.rank >= 0 && t.card.rank <= 100 && loadout(t.card.loadout) &&
      vector(t.p, 3) && quat(t.q) && vector(t.v, 3) && vector(t.av, 3) &&
      finite(t.ty, -1000, 1000) && finite(t.gp, -10, 10) && finite(t.hp, 0, 1e6) && finite(t.maxHp, 1, 1e6) &&
      typeof t.alive === 'boolean' && finite(t.ghost, 0, 10) && typeof t.visible === 'boolean' &&
      finite(t.spawnTime, 0, 1e9) && finite(t.deadTime, 0, 1e9) && finite(t.respawnAt, 0, 1e9) && finite(t.selfDestructAt, 0, 1e9) &&
      counters(t.stats) && record(t.effects) && ['dd', 'da', 'nitro'].every(k => finite(t.effects[k], 0, 3600)) &&
      record(t.supplyCd) && Object.entries(t.supplyCd).every(([key, value]) => SUPPLIES.includes(key) && finite(value, 0, 1e9)) &&
      finite(t.freeze, 0, 1) && finite(t.burn, 0, 1) && weapon(t.w) && controls(t.input) &&
      Number.isSafeInteger(t.ack) && t.ack >= 0;
  })) return false;
  const bonusIds = new Set(), bonusTypes = ['medkit', 'armorup', 'damageup', 'nitro', 'crystal', 'crystal_100'];
  if (s.bonuses !== undefined && (!Array.isArray(s.bonuses) || s.bonuses.length > 256 ||
    !s.bonuses.every(b => record(b) && validId(b.id) && !bonusIds.has(b.id) && (bonusIds.add(b.id), true) &&
      bonusTypes.includes(b.type) && vector(b.p, 3) && typeof b.landed === 'boolean'))) return false;
  const mineIds = new Set();
  if (s.mines !== undefined && (!Array.isArray(s.mines) || s.mines.length > 256 ||
    !s.mines.every(m => record(m) && validId(m.id) && !mineIds.has(m.id) && (mineIds.add(m.id), true) &&
      validId(m.owner) && team(m.team) && vector(m.p, 3) && quat(m.q) && finite(m.t, 0, 1e9) && finite(m.armT, 0, 1e9)))) return false;
  if (s.flags !== undefined && (!Array.isArray(s.flags) || s.flags.length > 4 ||
    !s.flags.every(f => record(f) && ['red', 'blue'].includes(f.team) && ['base', 'carried', 'dropped'].includes(f.state) &&
      vector(f.p, 3) && (f.carrier === null || validId(f.carrier))))) return false;
  const projectileIds = new Set();
  if (s.projectiles !== undefined && (!Array.isArray(s.projectiles) || s.projectiles.length > 256 ||
    !s.projectiles.every(p => record(p) && validId(p.id) && !projectileIds.has(p.id) && (projectileIds.add(p.id), true) &&
      vector(p.p, 3) && vector(p.d, 3) && finite(p.speed, 0, 1e5) && typeof p.weapon === 'string' && p.weapon.length <= 32 &&
      Number.isInteger(p.mod) && p.mod >= 0 && p.mod <= 3))) return false;
  return true;
}

export class InputHistory {
  constructor() { this.frames = []; }
  add(seq, input, dt) { this.frames.push({ seq, input: { ...input }, dt }); if (this.frames.length > 120) this.frames.shift(); }
  acknowledge(seq) { this.frames = this.frames.filter(f => f.seq > seq); return this.frames; }
  clear() { this.frames.length = 0; }
}

export class SnapshotBuffer {
  constructor() { this.samples = []; }
  push(snapshot, at) { this.samples.push({ snapshot, at }); if (this.samples.length > 20) this.samples.shift(); }
  pair(now, delay = 100) {
    if (!this.samples.length) return null;
    const target = now - delay;
    while (this.samples.length > 2 && this.samples[1].at < target) this.samples.shift();
    const a = this.samples[0], b = this.samples[1] || a;
    return { a: a.snapshot, b: b.snapshot, alpha: a === b ? 1 : Math.max(0, Math.min(1, (target - a.at) / Math.max(1, b.at - a.at))) };
  }
}
