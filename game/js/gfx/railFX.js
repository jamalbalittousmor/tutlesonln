import * as THREE from 'three';
import { RAIL_BEAM_RGB, RAIL_CHARGE_RGB, TWINS_RGB, fxMod } from './fxProfiles.js';

const smooth = u => u * u * (3 - 2 * u);
const unit = u => Math.max(0, Math.min(1, u));
const CHARGE_TAIL = .06;
export const railEnvelope = age => smooth(unit(1 - age / .8));
// Tuple encoding distinguishes string/number generations and IDs containing ':'.
export const railShotKey = e => JSON.stringify([e.id, e.generation, e.tick, e.shotSeq]);
const generationKey = (id, generation) => JSON.stringify([id, generation]);
const generationOf = t => Number.isFinite(t.spawnTime) ? t.spawnTime : 0;
const chargeKey = w => JSON.stringify([generationOf(w.t), w.fxChargeTick ?? null]);

// Presentation state belongs to this battle's FX. No physics, input or RNG.
export class RailFX {
  constructor(fx) {
    this.fx = fx; this.charges = new Map(); this.tails = new Set(); this.stopped = new WeakMap();
    this.seen = new Set(); this.order = []; this.shotTicks = new Map();
    this.segments = Array.from({length: 8}, () => ({start: new THREE.Vector3(), end: new THREE.Vector3(),
      color: new THREE.Color(), age: 1, life: .8, key: '', radius: 4.2, intensity: 1.25}));
    this.serial = 0;
  }
  color(rgb) { return new THREE.Color().setRGB(...rgb); }
  charge(weapon, dt) {
    const {t, charge: phase, s, fxMod: mod} = weapon;
    if (!t.alive || t.left || phase < 0 || !(s.charge > 0)) {
      this.stopCharge(weapon);
      if (phase < 0) this.stopped.delete(weapon);
      return;
    }
    const key = chargeKey(weapon), id = t.netId || weapon.fxId, generation = generationOf(t);
    const shotTick = this.shotTicks.get(generationKey(id, generation));
    if (Number.isFinite(weapon.fxChargeTick) && shotTick !== undefined && weapon.fxChargeTick <= shotTick) {
      this.stopCharge(weapon, true); return;
    }
    if (this.stopped.get(weapon) === key) return;
    let q = this.charges.get(weapon);
    if (q && (q.key !== key || q.mod !== fxMod(mod) || q.duration !== s.charge)) {
      this.stopCharge(weapon); q = null;
    }
    if (!q) {
      q = {weapon, key, id, generation, mod: fxMod(mod), age: phase, duration: s.charge, owner: {},
        pos: t.worldMuzzle(0), color: this.color(RAIL_CHARGE_RGB[fxMod(mod)]), particles: [], intensity: 0};
      const add = (path, size, alpha, color) => {
        const p = this.fx.spawn(path, {pos: q.pos, size, life: 1e9, frame: 0, color, alpha: 0, fade: false});
        q.particles.push({p, size, alpha, frames: this.fx.sheet(path).frames});
      };
      add('proc:glow', .5, .58, RAIL_CHARGE_RGB[q.mod]);
      for (let layer = 1; layer <= 3; layer++) {
        const id = `rail/charge${layer}/m${q.mod}`;
        if (this.fx.has(id)) add('pack:' + id, .78 + layer * .18, .62, [1, 1, 1]);
      }
      this.charges.set(weapon, q);
    }
    // Guest charge samples arrive at 15 Hz. Never rewind an already shown phase.
    q.age = Math.max(q.age, phase);
    if (q.age >= q.duration) { this.stopCharge(weapon); return; }
    const u = unit(q.age / q.duration), strength = smooth(u) * (1 + .1 * Math.sin(2 * Math.PI * 2.2 * q.age));
    // worldMuzzle already follows the interpolated tank in both frame paths.
    t.worldMuzzle(0, q.pos);
    for (const [i, part] of q.particles.entries()) {
      const {p, size, alpha, frames} = part;
      p.pos.copy(q.pos); p.size = size * (.6 + .6 * smooth(u)); p.alpha = alpha * strength;
      p.frame = Math.min(frames - 1, Math.floor(u * frames)); p.rot = i * 1.1 + q.age * (i & 1 ? -.8 : .8);
    }
    q.intensity = 2.6 * strength;
    this.fx.flash(q.pos, q.color, q.intensity, .09, 6, q.owner);
    q.age += Math.max(0, dt);
  }
  killCharge(q) {
    for (const {p} of q.particles) { p.life = p.t; p.alpha = 0; }
    this.fx.releaseLight(q.owner);
  }
  stopCharge(weapon, immediate = false) {
    const q = this.charges.get(weapon);
    if (q) {
      this.charges.delete(weapon); this.stopped.set(weapon, q.key);
      if (immediate) this.killCharge(q);
      else {
        q.tail = 0;
        for (const part of q.particles) part.tailAlpha = part.p.alpha;
        this.tails.add(q);
      }
    }
    if (immediate) for (const tail of this.tails) if (tail.weapon === weapon) {
      this.killCharge(tail); this.tails.delete(tail);
    }
  }
  shot(event, age = 0) {
    const tagged = event.fxV === 1;
    const key = tagged ? railShotKey(event) : `legacy:${++this.serial}`;
    if (tagged && this.seen.has(key)) return false;
    if (tagged) {
      this.seen.add(key);this.order.push(key);
      if (this.order.length > 1024) this.seen.delete(this.order.shift());
      const source = generationKey(event.id, event.generation);
      this.shotTicks.set(source, Math.max(this.shotTicks.get(source) ?? -1, event.tick));
      if (this.shotTicks.size > 256) this.shotTicks.delete(this.shotTicks.keys().next().value);
    }
    // An expired shot still cancels its charge; it must not resurrect on an old sample.
    for (const [w, q] of this.charges) if (q.id === event.id && (!tagged || q.generation === event.generation) &&
      (!tagged || !Number.isFinite(w.fxChargeTick) || w.fxChargeTick <= event.tick)) this.stopCharge(w, true);
    for (const q of this.tails) if (q.id === event.id && (!tagged || q.generation === event.generation) &&
      (!tagged || !Number.isFinite(q.weapon.fxChargeTick) || q.weapon.fxChargeTick <= event.tick)) {
      this.killCharge(q); this.tails.delete(q);
    }
    if (!(age >= 0 && age < .8)) return false;
    const mod = fxMod(event.mod), start = new THREE.Vector3().fromArray(event.p), end = new THREE.Vector3().fromArray(event.end);
    const axis = end.clone().sub(start), rgb = RAIL_BEAM_RGB[mod], color = this.color(rgb);
    const id = `rail/beam/m${mod}`, packed = this.fx.has(id);
    const strip = this.fx.spawn(packed ? 'pack:' + id : 'proc:beam', {pos: start, axis, size: packed ? .9 : .75,
      life: .8, frame: 0, color: packed ? [1,1,1] : rgb, alpha: .92, fadeStart: .08});strip.t = age;
    if (age < .42) {
      const core = this.fx.spawn('proc:beam', {pos: start, axis, size: .16, life: .42,
        color: rgb.map(x => x * 1.45), alpha: .82, fadeStart: .12});core.t = age;
    }
    if (age < .16) {
      const scale = smooth(1 - age / .16);
      const light = this.fx.flash(start, color, 34, .16, 12);
      if (light) { light.userData.t = age; light.userData.fresh = false; light.intensity = 34 * scale; }
      const burst = this.fx.spawn('proc:glow', {pos: start, size: 1.15, life: .16,
        color: rgb.map(x => x * 1.8), alpha: .92, fadeStart: .1});burst.t = age;
    }
    const slot = this.segments.find(s => s.age >= s.life) || this.segments.reduce((a,b) => a.age >= b.age ? a : b);
    slot.start.copy(start);slot.end.copy(end);slot.color.copy(color);slot.age=age;slot.key=key;
    return true;
  }
  twinsLight(pos, mod, owner, intensity = 4, life = .09, radius = 4.5) {
    return this.fx.flash(pos, this.color(TWINS_RGB[fxMod(mod)]), intensity, life, radius, owner);
  }
  update(dt) {
    for (const [w] of this.charges) if (!w.t.alive || w.t.left || w.charge < 0 || w.t.weapon && w.t.weapon !== w) this.stopCharge(w);
    for (const q of this.tails) {
      q.tail += dt;
      if (q.tail >= CHARGE_TAIL) { this.killCharge(q); this.tails.delete(q); continue; }
      const weight = smooth(1 - q.tail / CHARGE_TAIL);
      for (const part of q.particles) part.p.alpha = part.tailAlpha * weight;
      this.fx.flash(q.pos, q.color, q.intensity * weight, CHARGE_TAIL - q.tail, 6, q.owner);
    }
    for (const s of this.segments) s.age = Math.min(s.life, s.age + dt);
  }
  clear() {
    for (const w of this.charges.keys()) this.stopCharge(w, true);
    for (const q of this.tails) this.killCharge(q);
    this.tails.clear(); this.stopped = new WeakMap();
    for (const s of this.segments) s.age=s.life;
    this.seen.clear();this.order.length=0;this.shotTicks.clear();
  }
}
