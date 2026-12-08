// The nine 2011 turrets. Hitscan / projectile / stream / beam / sniper mechanics, vertical auto-aim,
// damage falloff by the 2012 wiki tables, original sprite effects from the archive (fx/<weapon>/m<N>/...).
import * as THREE from 'three';
import { clamp, rand, lerp, DEG, wrapAngle } from '../core/util.js';
import { falloff } from '../data/stats.js';
import { audio } from '../core/audio.js';
import { settings } from '../core/settings.js';
const UPV = new THREE.Vector3(0, 1, 0);

const UP = new THREE.Vector3(0, 1, 0);
// T-059: light follows the actual flame colour; M3 Firebird is the blue/cyan one.
const FLAME_LIGHT = [0xff7424, 0xff8a2a, 0xffb04a, 0x6fc8ff];
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const randIn = (r) => rand(r[0], r[1]);

// ------------------------------------------------------------------ aiming helpers
// Auto-aim of the original ("автодоводка"): the gun has no vertical aiming of its own; at the moment of the shot a fan of
// rays is cast in the barrel's own vertical plane (the barrel direction rotated around the barrel's local X axis, so a
// tilted hull tilts the fan too), from -aimDown to +aimUp degrees. Any visible part of a valid target counts; the ray
// closest to the barrel axis wins. Only the PROJECTILE is steered — the turret, the camera and the HUD never move.
// Used by bots and by the player in the keyboard (2011) control mode; the WoT mode has no assistance at all.
const FAN_STEP = 0.5 * DEG;
const _ax = new THREE.Vector3(), _fd = new THREE.Vector3(), _ax2 = new THREE.Vector3();
export function autoAim(w, origin, fwd, maxDist, upDeg, downDeg, wantAlly = false) {
  const b = w.b, me = w.t;
  const up = Math.max(0, upDeg || 0) * DEG, down = Math.max(0, downDeg || 0) * DEG;
  if (up <= 0 && down <= 0) return null;
  const right = me.turretRight(_ax);
  // 0, +step, -step, +2·step, … (alternating, closest to the barrel axis first)
  const maxA = Math.max(up, down);
  for (let i = 0; i * FAN_STEP <= maxA + 1e-6; i++) {
    for (const sgn of i ? [1, -1] : [1]) {
      const a = sgn * i * FAN_STEP;
      if (a > up + 1e-6 || -a > down + 1e-6) continue;
      _fd.copy(fwd); if (a) _fd.applyAxisAngle(right, a);
      const h = b.physics.cast(origin, _fd, maxDist, { exclude: me.body, shot: true });
      const t = h && h.owner && h.owner.tank;
      if (!t || t === me || !t.alive || t.ghost > 0) continue;
      if (wantAlly ? !b.isAlly(me, t) : !b.canDamage(me, t)) continue;
      return { t, dir: _fd.clone(), hit: h, angle: a };
    }
  }
  return null;
}

// origin for shots: if the muzzle is inside a wall, fire from the turret pivot
function safeOrigin(t, muzzle, physics) {
  const piv = t.turretPivot.getWorldPosition(_d);
  piv.y += 0.15;
  const d = new THREE.Vector3().subVectors(muzzle, piv); const L = d.length();
  if (L < 1e-3) return { origin: muzzle.clone(), blocked: null };
  d.divideScalar(L);
  const h = physics.cast(piv, d, L, { staticOnly: true });
  return h ? { origin: piv.clone(), blocked: h } : { origin: muzzle.clone(), blocked: null };
}

class Weapon {
  constructor(tank, battle) {
    this.t = tank; this.b = battle; this.s = tank.ts; this.id = this.s.id;
    this.fxMod = this.s.skin ? 3 : this.s.mod;
    this.reload = 0; this.prevFire = false;
  }
  fx(name) { return 'fx/' + this.fxDir + '/m' + this.fxMod + '/' + name + '.png'; }
  get fxDir() { return this.id; }
  reset() { this.reload = 0; this.prevFire = false; this.stopLoops && this.stopLoops(); }
  // Returns whether this tick entered with a running timer (Rail still waits one tick).
  coolDown(dt) {
    if (!(this.reload > 0)) return false;
    this.reload = Math.max(0, this.reload - dt);
    return true;
  }
  // original sprite strips this weapon uses (preloaded before the battle starts)
  fxFiles() { return [...(this.fxNames || []).map(n => this.fx(n)), ...(this.packFx ? this.packFx().map(id => this.b.fx.has(id) ? 'pack:' + id : null) : [])]; }
  // pack effect id with this weapon's modification (m0…m3) when the pack has it
  pfx(id) { const m = id + '/m' + Math.min(3, this.fxMod | 0); return this.b.fx.has(m) ? m : (this.b.fx.has(id) ? id : null); }
  locksMovement() { return false; }
  energy() { return this.s.reload ? clamp(1 - this.reload / this.s.reload, 0, 1) : 1; }
  step(dt, fire) { }
  frame(dt) { }
  dispose() { this.stopLoops && this.stopLoops(); }
  muzzleFlash(name, muzzle, dir, len, width, life = 0.09) {
    this.b.fx.spawn(this.fx(name), { pos: muzzle, axis: dir.clone().multiplyScalar(len), size: width, life, fade: false, frame: 0 });
  }
  // WoT control mode for the player: the shot goes exactly along the barrel plus the gun's own elevation, no assistance
  get manualAim() { return this.b.cfg.net && this.t.netPeer ? this.t.input.manualAim : this.t.isPlayer && this.b.tcam && this.b.tcam.mouseStyle; }
  barrelDir(fwd) {
    const p = this.manualAim ? (this.t.gunPitch || 0) : 0;
    return p ? fwd.clone().applyAxisAngle(this.t.turretRight(_ax2), p) : fwd.clone();
  }
  // direction of a shot fired right now: the original vertical auto-aim (bots, keyboard mode unless switched off)
  aimDir(origin, fwd, maxDist, wantAlly) {
    const s = this.s, t = this.t;
    this.lock = null;
    if (this.manualAim) return this.barrelDir(fwd);
    const assist = this.b.cfg.net && t.netPeer ? t.input.autoAim : t.isPlayer ? (settings.get('pAutoAim') || 'orig') : 'orig';
    if (assist !== 'off') {
      const a = autoAim(this, origin, fwd, maxDist, s.aimUp || 0, s.aimDown || 0, wantAlly);
      if (a) { this.lock = a.t; return a.dir; }
    }
    return fwd.clone();
  }
  // gun marker for the HUD: where the barrel points (never the auto-aimed point — the auto-aim only steers the shell)
  predict() {
    const t = this.t, s = this.s, b = this.b;
    const muzzle = t.worldMuzzle(0); const fwd = t.turretDir();
    if (!(s.maxDist > 0) || s.kind === 'stream' || s.kind === 'beam') {
      const R = s.kind === 'beam' ? (s.maxDist || 10) : (s.range ? s.range[1] : 20);
      const d = this.barrelDir(fwd);
      const h = b.physics.cast(muzzle, d, R, { exclude: t.body, shot: true });
      const tk = h && h.owner && h.owner.tank;
      return { point: h ? h.point.clone() : muzzle.clone().addScaledVector(d, R), tank: tk && tk !== t && tk.alive ? tk : null, short: true };
    }
    const { origin, blocked } = safeOrigin(t, muzzle, b.physics);
    if (blocked) return { point: blocked.point.clone(), tank: null, blocked: true };
    const dir = this.barrelDir(fwd);
    const h = b.physics.cast(origin, dir, s.maxDist, { exclude: t.body, shot: true });
    const tk = h && h.owner && h.owner.tank;
    return { point: h ? h.point.clone() : origin.clone().addScaledVector(dir, Math.min(s.maxDist, 300)), tank: tk && tk !== t && tk.alive ? tk : null };
  }
  // «Отладка → без перезарядки» (player only): reload capped at 0.12 s, magazine / fuel kept full
  noReload() {
    if (this.reload > 0.12) this.reload = 0.12;
    if (this.ammo !== undefined) this.ammo = this.s.shots;
    if (this.fuel !== undefined) this.fuel = 1;
  }
  recoil(dir, k) {
    const body = this.t.body; if (!body) return;
    const m = this.t.worldMuzzle(0, _a);
    this.t.applyRecoil(dir, k, m); // v9: tank.js applyRecoil (PHYS tuning)
    // a small camera jolt for the player's own heavy shots
    if (this.t.isPlayer) this.b.tcam.addShake(Math.min(0.7, 0.12 + k * 0.11));
  }
  impactFx(point, normal, kind, onTank = false) { this.b.impact(point, normal, kind, this, onTank); }
  networkShot(muzzle, dir, end = null) {
    if (this.b.netSync?.host) this.b.emit('netEffect', { kind: 'shot', id: this.t.netId, weapon: this.id, mod: this.fxMod,
      p: muzzle.toArray(), d: dir.toArray(), end: (end || muzzle.clone().addScaledVector(dir, 120)).toArray() });
  }
}

// ------------------------------------------------------------------ Smoky / Thunder (hitscan shells)
class Cannon extends Weapon {
  constructor(t, b) { super(t, b); this.thunder = this.id === 'thunder'; this.fxNames = ['shot', 'explosion']; }
  get fxDir() { return this.thunder ? 'thunder' : 'smoky'; }
  step(dt, fire) {
    if (this.reload > 0) this.reload -= dt;
    if (fire && this.reload <= 0 && this.t.alive) { this.shoot(); this.reload += this.s.reload; if (this.reload < 0) this.reload = this.s.reload; }
    if (this.reload < 0) this.reload = 0;
  }
  shoot() {
    const t = this.t, b = this.b, s = this.s;
    const muzzle = t.worldMuzzle(0); const fwd = t.turretDir();
    const { origin, blocked } = safeOrigin(t, muzzle, b.physics);
    const dir = blocked ? fwd.clone() : this.aimDir(origin, fwd, s.maxDist);
    const hit = blocked ? { dist: 0.5, point: blocked.point, normal: blocked.normal, owner: { kind: 'static' } } : b.physics.cast(origin, dir, s.maxDist, { exclude: t.body, shot: true });
    this.muzzleFlash('shot', muzzle, dir, this.thunder ? 2.6 : 2.0, this.thunder ? 1.5 : 0.75, 0.09);
    b.fx.flash(muzzle, 0xffc070, this.thunder ? 220 : 140, this.thunder ? .19 : .15, 12);
    b.fx.muzzleSmoke(muzzle, dir, this.thunder ? 1.4 : 1);
    b.fx.spawn('proc:glow', { pos: muzzle.clone().addScaledVector(dir, 0.4), size: this.thunder ? 2.6 : 1.8, life: 0.07, color: [2.2, 1.6, 0.9] });
    audio.play(this.thunder ? 'thunder' : 'smoky', { pos: muzzle, vol: t.isPlayer ? 0.9 : (settings.get('bgShots') ? 0.8 : 0) });
    this.recoil(dir, s.recoil);
    this.networkShot(muzzle, dir, hit?.point);
    if (!hit) return;
    const base = randIn(s.dmg) * falloff(s.range, hit.dist);
    const target = hit.owner && hit.owner.tank;
    if (target) b.damage(target, base, t, this.id, { point: hit.point, dir, impulse: s.impulse });
    this.impactFx(hit.point, hit.normal, this.thunder ? 'thunder' : 'smoky', !!target);
    if (this.thunder) b.splash(hit.point, base, s.splash, t, this.id, target, s.impulse * 0.8);
  }
}

// ------------------------------------------------------------------ Railgun
class Railgun extends Weapon {
  constructor(t, b) { super(t, b); this.charge = -1; this.chargeFx = null; this.snd = null; }
  packFx() { return ['rail/beam', 'rail/charge1', 'rail/charge2', 'rail/charge3'].map(id => this.pfx(id)).filter(Boolean); }
  reset() { super.reset(); this.charge = -1; this.stopLoops(); }
  stopLoops() { if (this.snd) { this.snd.stop(0.04); this.snd = null; } }
  get reloadAfterShot() { return Math.max(0, this.s.reload - this.s.charge); }
  energy() {
    if (this.charge >= 0) return 0;
    const duration = this.reloadAfterShot;
    return duration > 0 ? clamp(1 - this.reload / duration, 0, 1) : 1;
  }
  step(dt, fire) {
    const s = this.s;
    if (this.charge >= 0) {
      this.charge += dt;
      if (!this.t.alive) { this.charge = -1; this.stopLoops(); return; }
      if (this.charge >= s.charge) { this.charge = -1; this.shoot(); this.reload = this.reloadAfterShot; this.snd = null; }
      return;
    }
    if (this.coolDown(dt)) return;
    if (fire && this.t.alive) {
      this.charge = 0;
      const vol = settings.get('bgShots') || this.t.isPlayer ? 1 : 0;
      if (audio.has('rail')) {
        const at = audio.at.rail ?? 0.95;
        this.snd = audio.play('rail', { pos: this.t.worldMuzzle(0), vol, vary: 0, offset: Math.max(0, at - s.charge), delay: Math.max(0, s.charge - at) });
      } else audio.play('railCharge', { pos: this.t.worldMuzzle(0), vol: 0.8 * vol, vary: 0 });
      // charging glow + converging sparks
      const self = this;
      this.b.fx.spawn('proc:glow', { pos: this.t.worldMuzzle(0), size: 0.3, grow: 4, life: s.charge, color: [0.6, 0.8, 1.6], alpha: 0.9, fadeStart: 0.95, update: (p) => { self.t.worldMuzzle(0, p.pos); } });
      for (let k = 1; k <= 3; k++) { const id = this.pfx('rail/charge' + k); if (id) this.b.fx.spawn('pack:' + id, { pos: this.t.worldMuzzle(0), size: 1.1 + k * 0.35, life: s.charge, rot: k * 2.1, spin: (k & 1 ? 1 : -1) * 3, alpha: 0.85, fadeIn: 0.3, fadeStart: 0.97, update: (p) => { self.t.worldMuzzle(0, p.pos); } }); }
      for (let i = 0; i < 14; i++) {
        const delay = Math.random() * 0.8;
        this.b.fx.spawn('proc:glow', { pos: this.t.worldMuzzle(0), size: 0.12, life: s.charge, color: [0.6, 0.85, 1.6], alpha: 0, fade: false, update: (p) => {
          const k = (p.t - delay) / (s.charge - delay);
          if (k < 0) { p.alpha = 0; return; }
          const m = self.t.worldMuzzle(0, _a);
          const r = (1 - k) * 1.6; const ang = i * 2.4 + k * 6;
          p.pos.set(m.x + Math.cos(ang) * r, m.y + Math.sin(ang) * r * 0.6, m.z + Math.sin(ang) * r); p.alpha = k;
        } });
      }
    }
  }
  energyText() { return null; }
  shoot() {
    const t = this.t, b = this.b, s = this.s;
    const muzzle = t.worldMuzzle(0); const fwd = t.turretDir();
    const { origin, blocked } = safeOrigin(t, muzzle, b.physics);
    const dir = blocked ? fwd.clone() : this.aimDir(origin, fwd, s.maxDist);
    let end = null; const victims = [];
    if (blocked) end = blocked.point.clone();
    else {
      const hits = b.physics.castAll(origin, dir, s.maxDist, { exclude: t.body, shot: true });
      for (const h of hits) {
        if (h.owner && h.owner.tank) { if (!victims.find(v => v.t === h.owner.tank)) victims.push({ t: h.owner.tank, h }); continue; }
        end = h.point; this.impactFx(h.point, h.normal, 'rail'); break;
      }
    }
    if (!end) end = origin.clone().addScaledVector(dir, s.maxDist);
    const base = randIn(s.dmg); let k = 1;
    for (const v of victims) {
      if (b.canDamage(t, v.t)) { b.damage(v.t, base * k, t, 'railgun', { point: v.h.point, dir, impulse: s.impulse * k }); k *= s.penetration; }
      else if (b.isAlly(t, v.t)) { /* passes through allies */ }
    }
    this.recoil(dir, s.recoil);
    this.networkShot(muzzle, dir, end);
    if (!audio.has('rail')) audio.play('railShot', { pos: muzzle, vol: settings.get('bgShots') || t.isPlayer ? 1 : 0 });
    b.fx.flash(muzzle, 0x99ccff, 30, 0.15, 14);
    // beam + spiral trail
    const len = muzzle.distanceTo(end);
    const beamId = this.pfx('rail/beam');
    if (beamId) {
      b.fx.spawn('pack:' + beamId, { pos: muzzle, axis: _c.subVectors(end, muzzle), size: 0.9, life: 0.8, frame: 0, color: [1.2, 1.2, 1.3], fadeStart: 0.15 });
      b.fx.spawn('proc:beam', { pos: muzzle, axis: _c.subVectors(end, muzzle), size: 0.18, life: 0.45, color: [1.6, 1.8, 2.4], fadeStart: 0.2 });
    } else {
      b.fx.spawn('proc:beam', { pos: muzzle, axis: _c.subVectors(end, muzzle), size: 0.75, life: 0.9, color: [0.45, 0.7, 1.5], fadeStart: 0.12 });
      b.fx.spawn('proc:beam', { pos: muzzle, axis: _c.subVectors(end, muzzle), size: 0.22, life: 0.6, color: [1.8, 1.9, 2.3], fadeStart: 0.25 });
    }
    const n = Math.min(260, Math.floor(len / 0.28));
    const side = new THREE.Vector3().crossVectors(dir, UP); if (side.lengthSq() < 1e-4) side.set(1, 0, 0); side.normalize();
    const up2 = new THREE.Vector3().crossVectors(side, dir).normalize();
    for (let i = 0; i < n; i++) {
      const f = i / n; const ang = i * 0.55; const r = 0.22;
      const p = muzzle.clone().lerp(end, f).addScaledVector(side, Math.cos(ang) * r).addScaledVector(up2, Math.sin(ang) * r);
      const v = side.clone().multiplyScalar(Math.cos(ang) * 0.4).addScaledVector(up2, Math.sin(ang) * 0.4);
      b.fx.spawn('proc:glow', { pos: p, vel: v, size: 0.3, grow: 1.6, life: 0.8 + f * 0.6, color: [0.45, 0.7, 1.5], alpha: 0.9, fadeStart: 0.25 });
    }
    b.fx.spawn('proc:glow', { pos: muzzle, size: 1.6, life: 0.2, color: [0.8, 0.9, 1.6] });
  }
}

// ------------------------------------------------------------------ projectiles: Twins / Ricochet
export class Projectiles {
  constructor(b) { this.b = b; this.list = []; }
  add(p) { this.list.push(p); return p; }
  step(dt) {
    const b = this.b;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      let remain = p.speed * dt; let guard = 0;
      while (remain > 1e-4 && !p.dead && guard++ < 4) {
        const seg = Math.min(remain, p.maxDist - p.dist);
        if (seg <= 1e-4) { p.dead = true; p.onExpire && p.onExpire(p); break; }
        const h = b.physics.cast(p.pos, p.dir, seg + p.radius * 0.5, { exclude: p.ownerBody, shot: true });
        if (h) {
          const tank = h.owner && h.owner.tank;
          if (tank) { if (tank.alive) { p.pos.copy(h.point); p.dead = true; p.onHit(p, h, tank); break; } }
          else if (p.bounces != null && p.bounce < p.bounces) {
            p.pos.copy(h.point).addScaledVector(h.normal, 0.05);
            p.dir.reflect(h.normal).normalize();
            p.bounce++; p.dist += h.dist; remain -= h.dist;
            p.ownerBody = null; // after the first bounce it may come back
            p.onBounce && p.onBounce(p, h);
            continue;
          } else { p.pos.copy(h.point); p.dead = true; p.onHit(p, h, null); break; }
        }
        p.pos.addScaledVector(p.dir, seg); p.dist += seg; remain -= seg;
        if (p.dist >= p.maxDist) { p.dead = true; p.onExpire && p.onExpire(p); }
      }
      if (p.light && !p.dead) b.fx.flash(p.pos, p.light.color, p.light.intensity, 0.1, p.light.dist, p);
      if (p.dead) { if (p.vis) for (const v of p.vis) v.life = v.t; this.list.splice(i, 1); }
    }
  }
  clear() { for (const p of this.list) if (p.vis) for (const v of p.vis) v.life = v.t; this.list.length = 0; }
}

class Twins extends Weapon {
  constructor(t, b) { super(t, b); this.k = 0; this.fxNames = ['charge', 'shot', 'explosion', 'fade']; }
  step(dt, fire) {
    if (this.reload > 0) this.reload -= dt;
    if (fire && this.reload <= 0 && this.t.alive) { this.shoot(); this.reload += this.s.reload; if (this.reload < 0) this.reload = this.s.reload; }
    if (this.reload < 0) this.reload = 0;
  }
  shoot() {
    const t = this.t, b = this.b, s = this.s, self = this;
    const mi = this.k++ % Math.max(1, t.turretPart.muzzles.length);
    const muzzle = t.worldMuzzle(mi); const fwd = t.turretDir();
    const { origin } = safeOrigin(t, muzzle, b.physics);
    const dir = this.aimDir(origin, fwd, s.maxDist);
    b.fx.spawn(this.fx('charge'), { pos: muzzle.clone().addScaledVector(dir, 0.3), size: 1.3, life: 0.16, fade: false });
    audio.play('twins', { pos: muzzle, vol: settings.get('bgShots') || t.isPlayer ? 0.7 : 0 });
    b.fx.flash(muzzle, 0x88aaff, 14, 0.07, 9, this); // v9: plasma muzzle light
    this.recoil(dir, s.recoil);
    this.networkShot(muzzle, dir);
    const p = { pos: origin.clone(), dir: dir.clone(), speed: s.speed, dist: 0, maxDist: s.range[1], radius: s.radius, ownerBody: t.body, owner: t };
    const vis = b.fx.spawn(this.fx('shot'), { pos: p.pos, size: 0.95, life: 99, fade: false, frame: 0, update: (q) => q.pos.copy(p.pos) });
    p.vis = [vis];
    p.onHit = (p, h, tank) => {
      if (b.netSync?.host) b.emit('netEffect', { kind: 'impact', p: h.point.toArray(), n: h.normal.toArray(), weapon: 'twins', mod: self.fxMod, tank: !!tank });
      if (tank) b.damage(tank, randIn(s.dmg) * falloff(s.range, p.dist), t, 'twins', { point: h.point, dir: p.dir, impulse: s.impulse });
      b.fx.spawn(self.fx('explosion'), { pos: h.point.clone().addScaledVector(h.normal, 0.3), size: 2.6, life: 0.4, fade: false });
      b.fx.flash(h.point, 0x88aaff, 10, 0.12, 8);
      audio.play('twinsHit', { pos: h.point, vol: 0.8 });
    };
    p.onExpire = (p) => { b.fx.spawn(self.fx('fade'), { pos: p.pos, size: 1.2, life: 0.3, fade: false }); };
    b.projectiles.add(p);
  }
}

class Ricochet extends Weapon {
  constructor(t, b) { super(t, b); this.ammo = this.s.shots; this.fxNames = ['charge', 'shot', 'explosion', 'fade']; }
  reset() { super.reset(); this.ammo = this.s.shots; }
  energy() { return clamp(this.ammo / this.s.shots, 0, 1); }
  step(dt, fire) {
    const s = this.s;
    this.ammo = Math.min(s.shots, this.ammo + dt * s.shots / s.tankReload);
    this.coolDown(dt);
    if (fire && this.reload <= 0 && this.t.alive) {
      if (this.ammo >= 1) { this.ammo -= 1; this.shoot(); this.reload = s.reload; }
      else if (!this.prevFire && this.t.isPlayer) audio.play('dry', { ui: true });
    }
    this.prevFire = fire;
  }
  shoot() {
    const t = this.t, b = this.b, s = this.s, self = this;
    const muzzle = t.worldMuzzle(0); const fwd = t.turretDir();
    const { origin } = safeOrigin(t, muzzle, b.physics);
    const dir = this.aimDir(origin, fwd, s.maxDist);
    b.fx.spawn(this.fx('charge'), { pos: muzzle.clone().addScaledVector(dir, 0.35), size: 1.6, life: 0.18, fade: false });
    b.fx.flash(muzzle, 0xffaa44, 10, 0.08, 8);
    audio.play('ricochet', { pos: muzzle, vol: settings.get('bgShots') || t.isPlayer ? 0.8 : 0 });
    this.recoil(dir, s.recoil);
    this.networkShot(muzzle, dir);
    const p = { pos: origin.clone(), dir: dir.clone(), speed: s.speed, dist: 0, maxDist: s.range[1], radius: s.radius, ownerBody: t.body, owner: t, bounces: s.bounces, bounce: 0,
      light: { color: 0xffaa44, intensity: 7, dist: 6 } };
    const vis = b.fx.spawn(this.fx('shot'), { pos: p.pos, size: 1.0, life: 99, fade: false, frame: 0, update: (q) => q.pos.copy(p.pos) });
    const trail = b.fx.spawn(this.fx('fade'), { pos: p.pos, axis: p.dir.clone().multiplyScalar(-2.4), size: 0.5, life: 99, fade: false, frame: 0, update: (q) => { q.pos.copy(p.pos); q.axis.copy(p.dir).multiplyScalar(-Math.min(2.4, p.dist + 0.01)); } });
    p.vis = [vis, trail];
    p.onBounce = (p, h) => {
      if (b.netSync?.host) b.emit('netEffect', { kind: 'impact', p: h.point.toArray(), n: h.normal.toArray(), weapon: 'ricochet', mod: self.fxMod, tank: false, bounce: true });
      b.fx.spawn(self.fx('explosion'), { pos: h.point.clone().addScaledVector(h.normal, 0.2), size: 1.1, life: 0.25, fade: false });
      audio.play('bounce', { pos: h.point, vol: 0.6 });
    };
    p.onHit = (p, h, tank) => {
      if (b.netSync?.host) b.emit('netEffect', { kind: 'impact', p: h.point.toArray(), n: h.normal.toArray(), weapon: 'ricochet', mod: self.fxMod, tank: !!tank });
      if (tank && (tank !== t || p.bounce > 0)) {
        if (tank !== t) b.damage(tank, randIn(s.dmg) * falloff(s.range, p.dist), t, 'ricochet', { point: h.point, dir: p.dir, impulse: s.impulse });
      }
      b.fx.spawn(self.fx('explosion'), { pos: h.point.clone().addScaledVector(h.normal, 0.3), size: 2.6, life: 0.45, fade: false });
      b.fx.flash(h.point, 0xffaa55, 12, 0.12, 9);
      audio.play('ricochetHit', { pos: h.point, vol: 0.8 });
    };
    p.onExpire = (p) => { b.fx.spawn(self.fx('explosion'), { pos: p.pos, size: 1.2, life: 0.3, fade: false }); };
    b.projectiles.add(p);
  }
}

// ------------------------------------------------------------------ Firebird / Freeze (streams)
class Stream extends Weapon {
  constructor(t, b) {
    super(t, b); this.fuel = 1; this.active = false; this.tick = 0; this.emit = 0; this.loopSnd = null; this.reach = 20; this.reachT = 0;
    this.cold = !!this.s.cold; this.fxNames = ['fireball'];
  }
  packFx() { return this.cold ? [] : ['flame/muzzle']; }
  get fxDir() { return this.cold ? 'freeze' : 'firebird'; }
  reset() { super.reset(); this.fuel = 1; this.active = false; }
  energy() { return this.fuel; }
  stopLoops() { if (this.loopSnd) { this.loopSnd.stop(0.08); this.loopSnd = null; } }
  step(dt, fire) {
    const s = this.s;
    const want = fire && this.t.alive && (this.active ? this.fuel > 0 : this.fuel > 0.08);
    this.active = want;
    if (want) this.fuel = Math.max(0, this.fuel - dt / s.fuel);
    else this.fuel = Math.min(1, this.fuel + dt / s.reload);
    if (!want) { this.stopLoops(); return; }
    if (!this.loopSnd) this.loopSnd = audio.loop(this.cold ? 'frost' : 'flame', { pos: this.t.worldMuzzle(0), vol: this.t.isPlayer ? 0.7 : 0.6, fromStart: true });
    this.tick += dt;
    if (this.tick >= 0.1) { this.applyTick(this.tick); this.tick = 0; }
  }
  applyTick(dt) {
    const t = this.t, b = this.b, s = this.s;
    const muzzle = t.worldMuzzle(0); const fwd = this.barrelDir(t.turretDir());
    const { origin, blocked } = safeOrigin(t, muzzle, b.physics);
    // how far the stream reaches (walls stop it)
    const wall = blocked ? blocked : b.physics.cast(origin, fwd, s.range[1], { staticOnly: true });
    this.reach = wall ? Math.max(0.5, wall.dist) : s.range[1];
    for (const o of b.tanks) {
      if (o === t || !o.alive || o.ghost > 0 || !b.canDamage(t, o)) continue;
      const c = o.centerWorld(_b); const to = _c.subVectors(c, origin); const d = to.length();
      if (d > s.range[1] + o.radius) continue;
      const along = to.dot(fwd);
      if (along < 0 || along > this.reach + o.radius) continue;
      const ang = Math.acos(clamp(along / Math.max(d, 1e-3), -1, 1));
      const tol = s.cone * DEG + Math.atan2(o.radius * 0.8, Math.max(d, 1));
      if (ang > tol) continue;
      if (!b.physics.visible(origin, c) && !b.physics.visible(origin, _a.copy(c).setY(c.y + o.halfSize.y))) continue;
      const k = falloff(s.range, Math.max(0, d - o.radius * 0.5));
      if (k <= 0) continue;
      b.damage(o, s.dps * dt * k, t, this.id, { dot: true, point: c, dir: fwd, impulse: 0 });
      if (this.cold) { o.temp = Math.max(-1, o.temp - dt / s.freeze * 1.4); o.tempSrc = t; o.tempHold = 0.2; }
      else { o.temp = Math.min(1, o.temp + dt * 0.6); o.tempSrc = t; o.tempHold = 0.2; o.burnDps = s.dps * 0.4; }
    }
  }
  frame(dt) {
    if (!this.active) return;
    const t = this.t, b = this.b;
    this.emit += dt * 46;
    const muzzle = t.worldMuzzle(0); const fwd = this.barrelDir(t.turretDir());
    const speed = this.cold ? 17 : 19;
    const tv = t.velocity;
    while (this.emit >= 1) {
      this.emit -= 1;
      const spread = new THREE.Vector3(rand(-1, 1), rand(-0.6, 0.6), rand(-1, 1)).multiplyScalar(0.16);
      const v = fwd.clone().add(spread).normalize().multiplyScalar(speed * rand(0.85, 1.1)).add(tv);
      const life = Math.max(0.12, Math.min(this.reach, 20) / speed) * rand(0.85, 1.05);
      b.fx.spawn(this.fx('fireball'), { pos: muzzle.clone().addScaledVector(fwd, 0.2), vel: v, size: 0.55,
        grow: this.cold ? 5.5 : 6.5, life, rot: rand(0, 6.3), spin: rand(-2, 2), fadeStart: 0.55,
        alpha: this.cold ? 0.8 : 1, lightGroup: this.cold ? null : this,
        lightColor: this.cold ? 0x88ccff : FLAME_LIGHT[Math.min(3, this.fxMod | 0)] });
    }
    // muzzle tongue (pack) and a steady flickering light that travels with the jet
    this._mz = (this._mz || 0) - dt;
    if (this._mz <= 0 && !this.cold && b.fx.has('flame/muzzle')) { this._mz = 0.08; b.fx.spawn('pack:flame/muzzle', { pos: muzzle.clone().addScaledVector(fwd, 0.5), axis: fwd.clone().multiplyScalar(1.6), size: 0.7, life: 0.1, fade: false }); }
    const now = performance.now(), fl = 0.82 + 0.12 * Math.sin(now * 0.031) * Math.sin(now * 0.017) + rand(-0.1, 0.1);
    const reach = Math.min(this.reach, 20);
    if (this.cold) b.fx.flash(_a.copy(muzzle).addScaledVector(fwd, reach * 0.35), 0x88ccff, 18 * fl, 0.1, 10, this);
    if (this.loopSnd) this.loopSnd.setPos(muzzle);
  }
}

// ------------------------------------------------------------------ Isida (lock-on beam, damages enemies / heals allies)
class Isida extends Weapon {
  constructor(t, b) { super(t, b); this.fuel = 1; this.active = false; this.target = null; this.tick = 0; this.loopSnd = null; this.healMode = false; this.spray = 0; }
  packFx() { return ['damage_shaft', 'heal_shaft', 'damage_start', 'heal_start', 'damage_end', 'heal_end', 'idle_spark'].map(name => this.pfx('isida/' + name)).filter(Boolean); }
  reset() { super.reset(); this.fuel = 1; this.active = false; this.target = null; }
  energy() { return this.fuel; }
  stopLoops() { if (this.loopSnd) { this.loopSnd.stop(0.08); this.loopSnd = null; } }
  findTarget(origin, fwd) {
    const b = this.b, t = this.t, s = this.s; let best = null, bs = Infinity;
    for (const o of b.tanks) {
      if (o === t || !o.alive || o.ghost > 0) continue;
      const enemy = b.canDamage(t, o), ally = b.isAlly(t, o);
      if (!enemy && !ally) continue;
      const c = o.centerWorld(_b); const to = _c.subVectors(c, origin); const d = to.length();
      if (d > s.maxDist + o.radius * 0.6) continue;
      const ang = Math.acos(clamp(to.dot(fwd) / Math.max(d, 1e-3), -1, 1));
      if (ang > s.cone * DEG + Math.atan2(o.radius * 0.7, Math.max(d, 1))) continue;
      if (!b.physics.visible(origin, c)) continue;
      const sc = ang * 10 + d * 0.1 + (enemy ? 0 : (o.hp >= o.maxHp ? 50 : 2));
      if (sc < bs) { bs = sc; best = o; }
    }
    return best;
  }
  step(dt, fire) {
    const s = this.s, t = this.t, b = this.b;
    const want = fire && t.alive && (this.active ? this.fuel > 0 : this.fuel > 0.08);
    this.active = want;
    if (!want) { this.fuel = Math.min(1, this.fuel + dt / s.reload); this.target = null; this.stopLoops(); return; }
    this.fuel = Math.max(0, this.fuel - dt / s.fuel);
    const muzzle = t.worldMuzzle(0), fwd = t.turretDir();
    const { origin } = safeOrigin(t, muzzle, b.physics);
    // keep lock while in range / visible / within a wide angle
    if (this.target) {
      const o = this.target; const c = o.centerWorld(_b); const to = _c.subVectors(c, origin); const d = to.length();
      const ang = Math.acos(clamp(to.dot(fwd) / Math.max(d, 1e-3), -1, 1));
      if (!o.alive || o.ghost > 0 || d > s.maxDist * 1.15 + o.radius || ang > 40 * DEG || !b.physics.visible(origin, c)) this.target = null;
    }
    if (!this.target) this.target = this.findTarget(origin, fwd);
    this.healMode = this.target ? b.isAlly(t, this.target) : false;
    if (!this.loopSnd) this.loopSnd = audio.loop('isida', { pos: muzzle, vol: 0.5 });
    if (this.loopSnd) { this.loopSnd.setRate(this.healMode ? 1.06 : 1); this.loopSnd.setPos(muzzle); }
    this.tick += dt;
    if (this.tick >= 0.1) {
      const k = this.tick; this.tick = 0;
      const o = this.target;
      if (o) {
        if (this.healMode) b.healBy(o, s.heal * k, t);
        else b.damage(o, s.dps * k, t, 'isida', { dot: true, point: o.centerWorld(new THREE.Vector3()), dir: fwd, impulse: 0 });
      }
    }
  }
  frame(dt) {
    if (!this.active) return;
    const b = this.b, t = this.t;
    const m = t.worldMuzzle(0), fwd = t.turretDir();
    const col = this.target ? (this.healMode ? [0.35, 1.3, 0.7] : [1.4, 0.55, 0.2]) : [0.9, 0.9, 0.4];
    const mode = this.healMode ? 'heal' : 'damage';
    // The pack calls its muzzle/spark burst "start" and the target contact "end".
    const sparkId = this.pfx('isida/' + (this.target ? mode + '_start' : 'idle_spark'));
    const sparkPath = sparkId ? 'pack:' + sparkId : 'proc:glow';
    const sparkColor = sparkId ? [1, 1, 1] : col;
    this.fxTime = (this.fxTime || 0) + dt;
    this.spray += dt * 60;
    if (this.target) {
      const end = this.target.centerWorld(new THREE.Vector3());
      const shaftId = this.pfx('isida/' + mode + '_shaft'), endId = this.pfx('isida/' + mode + '_end');
      const phase = id => { const info = b.fx.info(id); return Math.floor(this.fxTime * (info.fps || 30)) % info.frames; };
      // Short overlapping parts keep the same total opacity at high frame rates.
      const life = Math.max(0.08, dt * 2), weight = dt / life;
      if (shaftId) b.fx.spawn('pack:' + shaftId, { pos: m, axis: new THREE.Vector3().subVectors(end, m), size: 0.3, life, frame: 0, alpha: 0.8 * weight, fade: false });
      if (sparkId) b.fx.spawn(sparkPath, { pos: m, size: 0.7, life, frame: phase(sparkId), alpha: 0.8 * weight, fade: false });
      while (this.spray >= 1) {
        this.spray -= 1;
        const ph = Math.random();
        const self = this; const off = rand(0, 6.28), sp = rand(0.6, 1.0);
        b.fx.spawn(sparkPath, { pos: m.clone(), size: rand(0.25, 0.45), life: 0.35, color: sparkColor, alpha: 0.9, fadeStart: 0.6, update: (p) => {
          const k = Math.min(1, (p.t / p.life) * sp + ph * 0.0);
          const a = self.t.worldMuzzle(0, _a); const e = self.target ? self.target.centerWorld(_d) : end;
          p.pos.lerpVectors(a, e, k);
          const w = Math.sin(k * Math.PI) * 0.35;
          p.pos.x += Math.cos(off + k * 9) * w; p.pos.y += Math.sin(off + k * 9) * w * 0.7; p.pos.z += Math.sin(off * 1.3 + k * 9) * w;
        } });
      }
      b.fx.spawn(endId ? 'pack:' + endId : 'proc:glow', { pos: end, size: 1.4, life: endId ? life : 0.08, color: endId ? [1, 1, 1] : col, alpha: endId ? 0.5 * weight : 0.5, ...(endId ? { frame: phase(endId), fade: false } : {}) });
    } else {
      while (this.spray >= 1) {
        this.spray -= 1;
        const v = fwd.clone().add(new THREE.Vector3(rand(-0.3, 0.3), rand(-0.2, 0.2), rand(-0.3, 0.3))).normalize().multiplyScalar(rand(4, 7));
        b.fx.spawn(sparkPath, { pos: m.clone(), vel: v, size: 0.3, grow: 1, life: 0.35, color: sparkColor, alpha: 0.7 });
      }
    }
  }
}

// ------------------------------------------------------------------ Shaft (arcade shot on tap, sniper scope on hold)
class Shaft extends Weapon {
  constructor(t, b) { super(t, b); this.state = 'idle'; this.pressT = 0; this.charge = 0; this.aimPitch = 0; this.scopeT = 0; this.laser = null; this.dot = null; this.hum = null; this.zoomSnd = null; this.laserEnd = new THREE.Vector3(); this.fxNames = ['shot', 'explosion']; }
  packFx() { return ['shaft/trail', 'shaft/muzzle'].map(id => this.pfx(id)).filter(Boolean); }
  // sniper eye: on top of the turret, a little behind the muzzle (camera + aim ray origin)
  eyePos(out = new THREE.Vector3()) {
    const m = this.t.worldMuzzle(0, _d);
    this.t.turretPivot.getWorldPosition(out).lerp(m, 0.6);
    return out.addScaledVector(UP, 0.3);
  }
  reset() { super.reset(); this.exitScope(); }
  locksMovement() { return this.state === 'scope'; }
  energy() { return this.state === 'scope' ? this.charge : clamp(1 - this.reload / this.s.reload, 0, 1); }
  get scoping() { return this.state === 'scope'; }
  zoom() { const e = Math.min(1, this.scopeT / 0.35); return lerp(1, 1.7, e) + 3.3 * Math.pow(this.charge, 0.7); }
  scopeDir(out = new THREE.Vector3()) {
    const yaw = this.t.aimYaw();
    out.set(-Math.sin(yaw) * Math.cos(this.aimPitch), Math.sin(this.aimPitch), -Math.cos(yaw) * Math.cos(this.aimPitch));
    return out;
  }
  stopLoops() { if (this.hum) { this.hum.stop(0.06); this.hum = null; } if (this.zoomSnd) { this.zoomSnd.stop(0.06); this.zoomSnd = null; } }
  exitScope() {
    this.state = 'idle'; this.charge = 0; this.scopeT = 0;
    this.stopLoops();
    if (this.laser) { this.laser.life = this.laser.t; this.laser = null; }
    if (this.dot) { this.dot.life = this.dot.t; this.dot = null; }
    if (this.t.isPlayer) this.b.emit('scope', false);
  }
  step(dt, fire) {
    const s = this.s, t = this.t;
    if (!t.alive) { if (this.state !== 'idle') this.exitScope(); return; }
    if (this.reload > 0) this.reload = Math.max(0, this.reload - dt);
    const edge = fire && !this.prevFire; this.prevFire = fire;
    if (this.state === 'idle') {
      if (edge && this.reload <= 0) { this.state = 'press'; this.pressT = 0; }
      return;
    }
    if (this.state === 'press') {
      this.pressT += dt;
      if (!fire) { this.state = 'idle'; this.shoot(false); this.reload = s.reload; return; }
      if (this.pressT >= 0.22) {
        this.state = 'scope'; this.charge = 0; this.scopeT = 0;
        const fwd = t.turretDir(); this.aimPitch = Math.asin(clamp(fwd.y, -1, 1));
        const sv = settings.get('bgShots') || t.isPlayer ? 1 : 0;
        this.zoomSnd = audio.play('shaftZoom', { pos: t.worldMuzzle(0), vol: (t.isPlayer ? 0.75 : 0.3) * sv, vary: 0 });
        this.hum = audio.loop('shaftAim', { pos: t.worldMuzzle(0), vol: (t.isPlayer ? 0.3 : 0.12) * sv, fromStart: true });
        if (t.isPlayer) this.b.emit('scope', true);
      }
      return;
    }
    // scope
    this.scopeT += dt;
    this.charge = Math.min(1, this.charge + dt / s.fullCharge);
    const inp = t.input;
    // vertical aim with forward/back keys, horizontal with left/right (turret rotation handled by the tank at reduced speed)
    const pv = (inp.aimPitch != null ? inp.aimPitch : inp.throttle);
    this.aimPitch = clamp(this.aimPitch + pv * dt * 14 * DEG, s.aimRange[0] * DEG, s.aimRange[1] * DEG);
    if (this.hum && !audio.has('shaftAim')) this.hum.setRate(1 + this.charge * 1.5);   // synthesised fallback only
    if (!fire) { this.shoot(true); this.reload = s.reload; this.exitScope(); }
  }
  shoot(aimed) {
    const t = this.t, b = this.b, s = this.s;
    const muzzle = t.worldMuzzle(0);
    let dir;
    const { origin, blocked } = safeOrigin(t, muzzle, b.physics);
    if (aimed) dir = this.scopeDir(new THREE.Vector3());
    else { const fwd = t.turretDir(); dir = blocked ? fwd : this.aimDir(origin, fwd, s.maxDist); }
    // aimed: the shell flies from the muzzle to the point under the reticle (what you see is what you hit)
    const from = origin;
    if (aimed && !blocked) {
      const eye = this.eyePos(new THREE.Vector3());
      const eh = b.physics.cast(eye, dir, s.maxDist, { exclude: t.body, shot: true });
      const P = eh ? eh.point : eye.clone().addScaledVector(dir, s.maxDist);
      const d2 = new THREE.Vector3().subVectors(P, from); if (d2.lengthSq() > 0.25) dir = d2.normalize();
    }
    const hit = blocked ? { dist: 0.5, point: blocked.point, normal: blocked.normal, owner: { kind: 'static' } } : b.physics.cast(from, dir, s.maxDist + 2, { exclude: t.body, shot: true });
    const dmg = aimed ? lerp(s.aimDmg[0], s.aimDmg[1], this.charge) : randIn(s.dmg);
    const end = hit ? hit.point : from.clone().addScaledVector(dir, s.maxDist);
    if (hit && hit.owner && hit.owner.tank) b.damage(hit.owner.tank, dmg, t, 'shaft', { point: hit.point, dir, impulse: s.impulse * (aimed ? 0.6 + this.charge : 0.6), aimed });
    if (hit) { this.impactFx(hit.point, hit.normal, 'shaft', !!hit.owner?.tank); }
    b.fx.spawn(this.fx('shot'), { pos: muzzle.clone().addScaledVector(dir, 0.4), size: 1.6, life: 0.12, fade: false, frame: 0 });
    const trId = this.pfx('shaft/trail');
    if (trId) b.fx.spawn('pack:' + trId, { pos: muzzle, axis: new THREE.Vector3().subVectors(end, muzzle), size: aimed ? 0.55 : 0.35, life: 0.45, frame: 0, color: [1.3, 1.1, 1], fadeStart: 0.1 });
    else b.fx.spawn('proc:beam', { pos: muzzle, axis: new THREE.Vector3().subVectors(end, muzzle), size: aimed ? 0.22 : 0.12, life: 0.3, color: [1.6, 0.5, 0.25], fadeStart: 0.1 });
    if (b.fx.has('shaft/muzzle')) b.fx.spawn('pack:shaft/muzzle', { pos: muzzle.clone().addScaledVector(dir, 0.6), axis: dir.clone().multiplyScalar(aimed ? 2.6 : 1.8), size: 1.1, life: 0.12, fade: false });
    b.fx.flash(muzzle, 0xff5533, 25, 0.12, 12);
    b.fx.muzzleSmoke(muzzle, dir, aimed ? 1.2 : 0.8);
    audio.play('shaftShot', { pos: muzzle, vol: (settings.get('bgShots') || t.isPlayer ? 1 : 0) * (aimed ? 1 : 0.85), rate: aimed ? 0.97 : 1.03 });
    this.recoil(dir, s.recoil * (aimed ? 1.5 : 1));
    this.networkShot(muzzle, dir, end);
  }
  frame(dt) {
    if (this.state !== 'scope') return;
    const b = this.b, t = this.t;
    const muzzle = t.worldMuzzle(0); const dir = this.scopeDir(_c);
    const eye = this.eyePos(new THREE.Vector3());
    const h = b.physics.cast(eye, dir, this.s.maxDist, { exclude: t.body, shot: true });
    const end = h ? h.point : eye.clone().addScaledVector(dir, this.s.maxDist);
    this.laserEnd.copy(end);
    if (this.hum) this.hum.setPos(muzzle);
    if (!settings.get('shaftLaser') && !t.isPlayer) { /* bots always show their laser like in the original */ }
    const showLaser = t.isPlayer ? settings.get('shaftLaser') : true;
    if (!showLaser) return;
    if (!this.laser || this.laser.t >= this.laser.life) {
      this.laser = b.fx.spawn('proc:beam', { pos: muzzle, axis: new THREE.Vector3(), size: 0.07, life: 1e9, color: [2.2, 0.35, 0.15], fade: false, alpha: 0.9 });
      this.dot = b.fx.spawn('proc:glow', { pos: end, size: 0.55, life: 1e9, color: [2.2, 0.3, 0.15], fade: false });
    }
    this.laser.pos.copy(muzzle); this.laser.axis.subVectors(end, muzzle);
    this.laser.alpha = t.isPlayer ? 0.35 : 0.9;
    this.dot.pos.copy(end).addScaledVector(dir, -0.05);
  }
}

export function createWeapon(tank, battle) {
  const id = tank.ts.id;
  switch (id) {
    case 'smoky': case 'thunder': return new Cannon(tank, battle);
    case 'railgun': return new Railgun(tank, battle);
    case 'twins': return new Twins(tank, battle);
    case 'ricochet': return new Ricochet(tank, battle);
    case 'firebird': case 'freeze': return new Stream(tank, battle);
    case 'isida': return new Isida(tank, battle);
    case 'shaft': return new Shaft(tank, battle);
    default: return new Cannon(tank, battle);
  }
}
