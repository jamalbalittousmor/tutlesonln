// Bots: perception (line of sight), target choice, nav-graph path following, weapon-specific engagement
// (stream/beam range, railgun charge timing, Shaft sniping), CTF roles, supplies and bonus boxes.
import * as THREE from 'three';
import { clamp, rand, pick, wrapAngle, DEG } from '../core/util.js';

export const LEVELS = {
  easy: { react: 0.9, aimErr: 5 * DEG, fireTol: 7 * DEG, gain: 0.6, supplies: 0.15, scope: 0.25, charge: [0.15, 0.45], lead: 0.4, view: 70, think: 0.35 },
  normal: { react: 0.5, aimErr: 2.4 * DEG, fireTol: 4 * DEG, gain: 0.85, supplies: 0.5, scope: 0.6, charge: [0.3, 0.75], lead: 0.8, view: 100, think: 0.25 },
  hard: { react: 0.25, aimErr: 1.0 * DEG, fireTol: 2.5 * DEG, gain: 1, supplies: 1, scope: 0.9, charge: [0.5, 1.0], lead: 1, view: 150, think: 0.18 },
};
const PREF = {
  smoky: { dist: 26, max: 95 }, firebird: { dist: 8, max: 17 }, twins: { dist: 20, max: 55 }, railgun: { dist: 45, max: 220 },
  isida: { dist: 5.5, max: 9.5 }, thunder: { dist: 32, max: 120 }, freeze: { dist: 8, max: 17 }, ricochet: { dist: 24, max: 70 }, shaft: { dist: 55, max: 260 },
};
export const BOT_NAMES = ['Vovan_2000', 'DeD_MoPo3', 'Snaiper_RU', 'Bratok', 'Sanya_Pro', 'KoT_B_CanoGax', 'Tankist_86', 'Pyro_Max', 'Kolyan', 'Zloy_Ded', 'Dimon4ik', 'Mr_Railgun', 'Sergey_K', 'Lexa_Tank',
  'X_Hunter_X', 'Volk', 'Krasav4ik', 'Malish_007', 'BigBoss', 'Medved', 'Stalker_UA', 'Pelmen', 'Kirpich', 'Shustrik', 'NinjaTank', 'Gromila', 'Tanker_BY', 'Iceman', 'FireStarter', 'Vasyok', 'Kombat', 'Lom', 'Gagarin',
  'Mamont_Boss', 'Twins_Master', 'Raketa', 'Pushkin', 'Babai', 'Kapitan_Vrungel', 'ZveR', 'Barsik', 'Kuzya', 'Shtirlic', 'Garik', 'Partizan', 'Dyadya_Fedor', 'Tolik_Tank', 'Vityok', 'Bulldozer', 'Morozko',
  'Hornet_Pilot', 'Viking_77', 'Zhuk', 'Kefir', 'Prapor', 'Chuck_N', 'Sibiryak', 'Ural_Tank', 'Kosmonavt', 'Bars'];

const _v = new THREE.Vector3(), _w = new THREE.Vector3();
const _wo = new THREE.Vector3(), _wd = new THREE.Vector3();
const yawOf = (v) => Math.atan2(-v.x, -v.z);

export class Bot {
  constructor(battle, tank, levelName) {
    this.b = battle; this.t = tank; this.L = LEVELS[levelName] || LEVELS.normal;
    this.thinkT = Math.random() * 0.3; this.target = null; this.seen = new Map();
    this.path = []; this.pi = 0; this.goal = null; this.goalKind = ''; this.repathT = 0;
    this.stuckT = 0; this.unstickT = 0; this.unstickSteer = 1; this.whT = 0; this.wh = 0; this.whFront = 9; this.flipT = 0;
    this.wobble = rand(0, 100); this.role = 'hunt';
    this.fireHold = false; this.scopeWant = false; this.chargeTarget = 0.5; this.reactT = 0;
    this.lastHp = 1; this.hurtT = 0; this.supT = rand(1, 3); this.chatT = rand(20, 60);
    this.pref = PREF[tank.ts.id] || PREF.smoky;
    this.chkT = 0; this.wantMove = 0; this.chkPos = new THREE.Vector3();
  }
  reset() { this.target = null; this.path = []; this.pi = 0; this.goal = null; this.stuckT = 0; this.unstickT = 0; this.fireHold = false; this.scopeWant = false; this.seen.clear(); this.chkT = 0; this.wantMove = 0; this.chkPos.copy(this.t.root.position); }
  unstick() {
    const b = this.b, p = this.t.root.position;
    // v4: remember where we got stuck; the second time at the same spot — make it expensive for path finding and pick another goal
    const spots = this.stuckSpots || (this.stuckSpots = []);
    while (spots.length && b.time - spots[0].time > 20) spots.shift();
    const again = spots.filter(s => s.pos.distanceTo(p) < 5).length;
    spots.push({ pos: p.clone(), time: b.time });
    this.unstickT = again ? rand(1.1, 1.6) : rand(0.7, 1.2);
    this.unstickSteer = again ? -(this.unstickSteer || 1) : (Math.random() < 0.5 ? -1 : 1);
    if (again && b.nav && b.nav.penalize) { b.nav.penalize(p, 4.5, 2.5); if (this.goalKind === 'wander' || this.goalKind === 'box' || again > 1) { this.goal = null; this.goalKind = ''; this.thinkT = 0; } }
    this.repathT = 0.6; this.chkT = 0; this.wantMove = 0;
  }

  // ------------------------------------------------------------------ perception / decisions (~4–5 Hz)
  think() {
    const b = this.b, t = this.t;
    const eye = t.turretPivot.getWorldPosition(_v).clone(); eye.y += 0.5;
    const enemies = [];
    for (const o of b.tanks) {
      if (o === t || !o.alive || !b.canDamage(t, o)) continue;
      const c = o.centerWorld(_w);
      const d = c.distanceTo(eye);
      if (d > this.L.view) continue;
      const vis = b.physics.visible(eye, c);
      if (vis) this.seen.set(o, { pos: c.clone(), time: b.time });
      enemies.push({ o, d, vis });
    }
    // keep target with hysteresis
    let best = null, bs = Infinity;
    for (const e of enemies) {
      if (!e.vis) continue;
      let s = e.d;
      if (e.o === this.target) s -= 15;
      if (e.o.flag) s -= 30; // flag carriers first
      if (e.o.hp / e.o.maxHp < 0.35) s -= 8;
      if (e.o.ghost > 0) s += 40;
      if (s < bs) { bs = s; best = e.o; }
    }
    if (best !== this.target) { this.reactT = this.L.react * rand(0.7, 1.3); }
    this.target = best;
    // hurt detection
    if (t.hp < this.lastHp - 0.5) this.hurtT = 2.5;
    this.lastHp = t.hp;
    this.decideGoal();
  }
  decideGoal() {
    const b = this.b, t = this.t; const pos = t.root.position;
    let goal = null, kind = '';
    const hpFrac = t.hp / t.maxHp;
    if (b.mode === 'CTF' && b.flags) {
      const my = b.flags.flagOf(t.team), enemy = b.flags.flagOf(t.team === 'red' ? 'blue' : 'red');
      if (enemy.carrier === t) { goal = my.base; kind = 'home'; }
      else if (my.state === 'dropped' && (this.role === 'defend' || pos.distanceTo(my.pos) < 40)) { goal = my.pos; kind = 'return'; }
      else if (my.state === 'carried' && my.carrier && (this.role !== 'attack' || pos.distanceTo(my.carrier.root.position) < 30)) { goal = my.carrier.root.position; kind = 'chase'; }
      else if (this.role === 'attack') {
        if (enemy.state === 'carried' && enemy.carrier !== t) { goal = enemy.carrier.root.position; kind = 'escort'; }
        else { goal = enemy.pos; kind = 'flag'; }
      } else if (this.role === 'defend') {
        if (this.target && this.target.root.position.distanceTo(my.base) < 35) { goal = this.engagePoint(); kind = 'fight'; }
        else if (!this.goal || this.goalKind !== 'guard' || pos.distanceTo(this.goal) < 4) { const id = b.nav.nodeNear(my.base, 14); goal = id >= 0 ? b.nav.pos(id) : my.base; kind = 'guard'; }
        else { goal = this.goal; kind = 'guard'; }
      }
    }
    if (!goal) {
      // medkit when hurt
      if (hpFrac < 0.4) { const box = this.nearBox(['medkit'], 45); if (box) { goal = box.pos; kind = 'box'; } }
      if (!goal && this.target) { goal = this.engagePoint(); kind = 'fight'; }
      if (!goal) { const box = this.nearBox(null, 30); if (box) { goal = box.pos; kind = 'box'; } }
      if (!goal) {
        // last known enemy position, else wander
        let recent = null; for (const [o, s] of this.seen) if (o.alive && b.time - s.time < 6 && (!recent || s.time > recent.time)) recent = s;
        if (recent && Math.random() < 0.7) { goal = recent.pos; kind = 'hunt'; }
        else if (this.goal && this.goalKind === 'wander' && pos.distanceTo(this.goal) > 5 && this.path.length) { goal = this.goal; kind = 'wander'; }
        else {
          const regs = b.map.bonusRegions; let p = null;
          if (regs.length && Math.random() < 0.45) { const r = pick(regs); p = r.box.getCenter(new THREE.Vector3()); }
          const id = p ? b.nav.nearest(p) : b.nav.randomNode();
          goal = id >= 0 ? b.nav.pos(id) : pos.clone(); kind = 'wander';
        }
      }
    }
    const changed = !this.goal || this.goal.distanceTo(goal) > (kind === 'fight' || kind === 'chase' || kind === 'escort' ? 6 : 3) || kind !== this.goalKind;
    this.goal = goal.clone(); this.goalKind = kind;
    if (changed || this.repathT <= 0 || this.pi >= this.path.length) this.repath();
  }
  engagePoint() {
    const t = this.t, o = this.target; const tp = o.root.position, p = t.root.position;
    const d = tp.distanceTo(p); const want = this.pref.dist;
    if (Math.abs(d - want) < 6 && this.goalKind === 'fight' && this.goal) return this.goal; // hold position
    const dir = _v.subVectors(p, tp).setY(0); if (dir.lengthSq() < 0.01) dir.set(1, 0, 0); dir.normalize();
    // offset sideways a little so bots don't line up
    const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(rand(-8, 8));
    return tp.clone().addScaledVector(dir, Math.min(want, d)).add(side);
  }
  nearBox(types, maxD) {
    const b = this.b, p = this.t.root.position; let best = null, bd = maxD;
    for (const x of b.bonuses.boxes) { if (!x.landed && x.pos.y - x.ground > 3) continue; if (types && !types.includes(x.type)) continue; const d = x.pos.distanceTo(p); if (d < bd) { bd = d; best = x; } }
    return best;
  }
  repath() {
    const b = this.b, nav = b.nav; this.repathT = rand(2.5, 4);
    if (!nav || !nav.ready) { this.path = [this.goal.clone()]; this.pi = 0; return; }
    const a = nav.nearest(this.t.root.position), z = nav.nearest(this.goal);
    const ids = nav.path(a, z);
    if (!ids) { this.path = [this.goal.clone()]; this.pi = 0; return; }
    this.path = nav.smooth(ids, b.physics); this.pi = Math.min(1, this.path.length - 1);
    if (this.goalKind !== 'wander' && this.goalKind !== 'guard') this.path.push(this.goal.clone());
  }

  whiskers(fwd) {
    const t = this.t, ph = this.b.physics, p = t.root.position;
    const hw = t.halfSize.x * 0.85, hl = t.halfSize.z * 0.8, len = 1.6 + Math.min(8, t.velocity.length()) * 0.35;
    const rx = -fwd.z, rz = fwd.x; let out = 0;
    _wo.set(p.x + fwd.x * hl, p.y + 0.6, p.z + fwd.z * hl); _wd.set(fwd.x, 0, fwd.z).normalize();
    const hf = ph.cast(_wo, _wd, 2.5, { staticOnly: true, solid: false });
    this.whFront = hf && hf.normal.y < 0.6 ? hf.dist - t.halfSize.z * 0.2 : 9;
    for (const sd of [-1, 1]) { // -1 = left corner, +1 = right corner
      _wo.set(p.x + fwd.x * hl + rx * hw * sd, p.y + 0.6, p.z + fwd.z * hl + rz * hw * sd);
      // slightly splayed outwards (~12°)
      _wd.set(fwd.x + rx * sd * 0.2, 0, fwd.z + rz * sd * 0.2).normalize();
      const h = ph.cast(_wo, _wd, len, { staticOnly: true, solid: false });
      if (h && h.normal.y < 0.6) out += sd * (1 - h.dist / len) * 1.6; // left hit → +sd(-1) → steer right (negative)
    }
    return out;
  }

  // ------------------------------------------------------------------ per physics step
  step(dt) {
    const b = this.b, t = this.t, inp = t.input;
    if (!t.alive) { inp.throttle = inp.steer = inp.turret = 0; inp.fire = false; return; }
    this.thinkT -= dt; this.repathT -= dt; this.reactT -= dt; this.hurtT -= dt; this.supT -= dt; this.chatT -= dt;
    if (this.thinkT <= 0) { this.thinkT = this.L.think * rand(0.8, 1.2); this.think(); }
    const pos = t.root.position; const fwd = t.forward(_v); const hullYaw = yawOf(fwd);
    // v4: lying on the side / roof for 4 s → self-destruct (what a player would do)
    const upY = _w.set(0, 1, 0).applyQuaternion(t.root.quaternion).y;
    if (upY < 0.35 && t.velocity.length() < 1.5) { this.flipT += dt; if (this.flipT > 4 && !t.selfDestructAt) { this.flipT = 0; b.selfDestruct(t); } } else this.flipT = 0;
    const w = t.weapon; const scoping = w && w.scoping;
    // ---- movement
    let throttle = 0, steer = 0;
    if (this.unstickT > 0) { this.unstickT -= dt; throttle = -1; steer = this.unstickSteer; }
    else if (this.path.length && this.pi < this.path.length) {
      let wp = this.path[this.pi];
      const dx = wp.x - pos.x, dz = wp.z - pos.z; const dist = Math.hypot(dx, dz);
      const last = this.pi === this.path.length - 1;
      if (dist < (last ? 3 : 2.4)) { this.pi++; }
      else if (!last && dist < 7) {
        // already past this waypoint along the next segment: don't circle back to it
        const nx = this.path[this.pi + 1]; const sx = nx.x - wp.x, sz = nx.z - wp.z; const sl = Math.hypot(sx, sz) || 1;
        if (((pos.x - wp.x) * sx + (pos.z - wp.z) * sz) / sl > 0.5) this.pi++;
      }
      const want = Math.atan2(-dx, -dz); const err = wrapAngle(want - hullYaw);
      steer = clamp(err * 2.2, -1, 1);
      throttle = Math.abs(err) > 1.25 ? 0.0 : Math.abs(err) > 0.6 ? 0.45 : 1;
      if (last && this.goalKind === 'fight' && dist < 3) throttle = 0;
      // stationary snipers (before the stuck detector: a sniper creeping on purpose is not stuck)
      if (this.target && (t.ts.id === 'railgun' || t.ts.id === 'shaft') && this.goalKind === 'fight') {
        const d = this.target.root.position.distanceTo(pos);
        if (d < this.pref.max * 0.8 && d > 15) { if (this.snipeT === undefined || this.snipeT <= 0) { this.snipeT = 0.5; this.snipe = Math.random() < 0.9; } this.snipeT -= dt; if (this.snipe) throttle *= 0.15; }
      }
      // v4: whiskers from the front corners — steer away from a wall corner before the hull catches on it
      if (throttle > 0.3) {
        this.whT -= dt;
        if (this.whT <= 0) { this.whT = 0.1; this.wh = this.whiskers(fwd); }
        if (this.wh) { steer = clamp(steer + this.wh, -1, 1); if (Math.abs(this.wh) > 0.8) throttle = Math.min(throttle, 0.6); }
        // nose against a wall while the path wants to turn: turn on the spot instead of grinding into it
        if (this.whFront < 0.9 && Math.abs(err) > 0.35) throttle = 0;
      }
      // stuck?
      const sp = t.velocity.length();
      const yr = t.body ? Math.abs(t.body.angvel().y) : 0; // turning on the spot / pivoting is progress too
      if (throttle > 0.4 && sp < 0.35 && yr < 0.35 && t.grounded > 0.3) { this.stuckT += dt; if (this.stuckT > 1.3) { this.stuckT = 0; this.unstick(); } }
      else this.stuckT = Math.max(0, this.stuckT - dt * 0.5);
      // progress watchdog: sliding along a wall or orbiting a waypoint also counts as stuck
      if (throttle > 0.4) this.wantMove += dt;
      this.chkT += dt;
      if (this.chkT > 3) {
        if (this.wantMove > 2.2 && pos.distanceTo(this.chkPos) < 2.5 && !(this.goalKind === 'fight' && last)) this.unstick();
        this.chkT = 0; this.wantMove = 0; this.chkPos.copy(pos);
      }
    }
    inp.throttle = throttle; inp.steer = steer;
    // ---- turret & fire
    let wantYaw = null, aimDist = 0, aligned = false, tgtPitch = 0;
    const tgt = this.target && this.target.alive ? this.target : null;
    const muzzle = t.worldMuzzle(0, _w).clone();
    if (tgt && this.reactT <= 0) {
      const c = tgt.centerWorld(new THREE.Vector3());
      aimDist = c.distanceTo(muzzle);
      const sp = t.ts.speed;
      if (sp) { const lead = aimDist / sp * this.L.lead; c.addScaledVector(tgt.velocity, lead); }
      const d = c.clone().sub(muzzle);
      this.wobble += dt * 0.7;
      wantYaw = yawOf(d) + Math.sin(this.wobble * 1.7) * this.L.aimErr + Math.sin(this.wobble * 0.63 + 1) * this.L.aimErr * 0.5;
      tgtPitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    }
    const turretWorld = hullYaw + t.turretYaw;
    const rot = t.ts.rot * DEG * (scoping ? 0.45 : 1);
    if (wantYaw != null) {
      const err = wrapAngle(wantYaw - turretWorld);
      inp.turret = clamp(err / Math.max(0.02, rot * 0.18), -1, 1) * this.L.gain;
      const tol = Math.max(this.L.fireTol, Math.atan2(tgt.radius * 0.6, Math.max(1, aimDist)));
      aligned = Math.abs(err) < tol;
      inp.center = false;
    } else {
      // look where we drive
      inp.turret = 0; inp.center = true;
    }
    let fire = false;
    const id = t.ts.id;
    if (tgt && aligned && aimDist < this.pref.max) {
      const los = b.physics.visible(muzzle, tgt.centerWorld(new THREE.Vector3()));
      if (los) {
        if (id === 'thunder' && aimDist < 7 && t.hp / t.maxHp < 0.6) fire = false;
        else if (id === 'firebird' || id === 'freeze') fire = aimDist < 18;
        else if (id === 'isida') fire = aimDist < 9.5;
        else fire = true;
      }
    }
    // isida heals allies when no enemy
    if (id === 'isida' && !tgt && b.teamMode) {
      for (const o of b.tanks) if (o !== t && o.alive && b.isAlly(t, o) && o.hp < o.maxHp * 0.9 && o.root.position.distanceTo(pos) < 9) {
        const d = o.centerWorld(new THREE.Vector3()).sub(muzzle); const err = wrapAngle(yawOf(d) - turretWorld);
        inp.turret = clamp(err / Math.max(0.02, rot * 0.18), -1, 1); inp.center = false; fire = Math.abs(err) < 0.3; break;
      }
    }
    // Shaft: scope for long shots
    if (id === 'shaft') {
      if (scoping) {
        inp.throttle = 0; inp.steer = 0;
        if (tgt) {
          const dirS = w.scopeDir(new THREE.Vector3()); const c = tgt.centerWorld(new THREE.Vector3());
          const d = c.sub(muzzle).normalize();
          inp.aimPitch = clamp((tgtPitch - w.aimPitch) * 12, -1, 1);
          const ang = Math.acos(clamp(dirS.dot(d), -1, 1));
          const losOk = b.physics.visible(muzzle, tgt.centerWorld(new THREE.Vector3()));
          fire = !((w.charge >= this.chargeTarget && ang < 0.012 && losOk) || (this.hurtT > 0 && w.charge > 0.15) || (!losOk && w.charge > 0.25));
        } else fire = w.charge < 0.25; // lost target: release soon
      } else if (fire) {
        const far = aimDist > 38 && this.hurtT <= 0 && Math.random() < this.L.scope;
        if (far) { this.scopeWant = true; this.chargeTarget = rand(this.L.charge[0], this.L.charge[1]); }
        // tap: press for one step only (arcade); hold: keep pressed to enter scope
        if (!this.scopeWant) { fire = !this.prevFire; }
      }
      if (!scoping && !fire) this.scopeWant = false;
      if (this.scopeWant && w.state === 'press') fire = true;
    }
    this.prevFire = fire;
    inp.fire = fire;
    // ---- supplies
    if (this.supT <= 0 && b.cfg.supplies === 'all') {
      this.supT = rand(0.8, 1.6);
      if (Math.random() < this.L.supplies) this.useSupplies(tgt, aimDist);
    }
    // ---- flag drop never; chat
    if (this.chatT <= 0) { this.chatT = rand(50, 140); if (Math.random() < 0.25) b.botChat(t, pick(['го', '+', 'лол', ')))', 'кто на флаг?', 'прикройте', 'ну вот...', 'давай-давай', 'ахах', 'норм карта', 'гг', 'упс'])); }
  }
  useSupplies(tgt, d) {
    const b = this.b, t = this.t, B = b.bonuses;
    const hp = t.hp / t.maxHp;
    if (hp < 0.35) B.useSupply(t, 'medkit');
    if (tgt && d < this.pref.max) { if (t.effects.dd <= 0) B.useSupply(t, 'dd'); if (hp < 0.7 && t.effects.da <= 0) B.useSupply(t, 'da'); }
    if ((t.flag || (!tgt && this.path.length - this.pi > 4)) && t.effects.nitro <= 0) B.useSupply(t, 'nitro');
    if (t.rankIdx >= 9 && (this.hurtT > 0 || (this.role === 'defend' && Math.random() < 0.1)) && Math.random() < 0.3) B.useSupply(t, 'mine');
  }
}
