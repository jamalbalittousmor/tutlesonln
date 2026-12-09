// Tank entity: original hull/turret models + skins, raycast-suspension physics on a Rapier body.
import * as THREE from 'three';
import { loadTankPart } from '../gfx/models.js';
import { composeSkin, tankMaterial } from '../gfx/tankskin.js';
import { tuneMaterial } from '../gfx/texquality.js';
import { clamp, approach, wrapAngle, DEG, lerp } from '../core/util.js';
import { RAPIER } from './physics.js';
import { loadTuning } from '../core/content.js';
import { resetLocalSteering } from './steering.js';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _pv = new THREE.Vector3(), _pw = new THREE.Vector3(), _pd = new THREE.Vector3(), _pf = new THREE.Vector3(), _pr = new THREE.Vector3(), _pp = new THREE.Vector3();
const _pe = new THREE.Vector3(), _pq = new THREE.Vector3(), _pl = new THREE.Vector3(), _pt = new THREE.Vector3();
const DOWN = new THREE.Vector3(0, -1, 0), Z_AXIS = new THREE.Vector3(0, 0, 1);
const ghostOpacity = time => 0.45 + 0.2 * Math.sin(time * 12);
let contactTex = null;
// Three's visible-light count is part of its shader program key. Hiding a wreck
// must not remove the player's (already extinguished) spot from every material
// for 1.2 s. Park the same zero-power light; reparent without transforming its
// local coordinates, so its original mount is exact on the next spawn.
export function setModelVisible(t, visible) {
  if (t.root.visible === visible) return;
  t.root.visible = visible;
  if (!t.headlight) return;
  t.setHeadlights(false);
  (visible ? t.root : t.battle.scene).add(t.headlight, t.headlight.target);
}
function contactShadowTexture() {
  if (contactTex) return contactTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 4, 32, 32, 31);
  g.addColorStop(0, 'rgba(0,0,0,0.62)'); g.addColorStop(0.45, 'rgba(0,0,0,0.36)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  contactTex = new THREE.CanvasTexture(c); contactTex.colorSpace = THREE.SRGBColorSpace; return contactTex;
}
// chassis profiles from TanksTestingTool config.xml (2010): Wasp has its own, all other hulls share one (here tuned a bit:
// in-place drive 1 → 1.5, inner-track drag 1 → 0.6, lateral grip on the move 2 → 1.2 — the TTT generic profile made heavy
// hulls turn very sluggishly); drive = ½·Двигатель per ray (N)
export const CHASSIS = {
  wasp: { drive: 1000, f1: 0.05, f2: 2, f3: 2, t1: 1.9, t2: 0.05, turnFr: 1, inner: 0.39, outer: 1.17, dynIn: 0.5, dynOut: 0.05, turnFrMove: 1, limIn: 0.39, limOut: 1.17, small: 0.5 },
  base: { drive: 1000, f1: 0.05, f2: 2, f3: 2, t1: 1.5, t2: 0.05, turnFr: 0.8, inner: 1, outer: 1, dynIn: 0.6, dynOut: 0.05, turnFrMove: 1.2, limIn: 0.3, limOut: 1, small: 0.5 },
};
const UP = new THREE.Vector3(0, 1, 0);
// Query-only material: a shot can start inside a nearby turret (point-blank),
// so the ray must see its exit surface from both sides. Never rendered.
export const SHOT_QUERY_MAT = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
// v9: physics tuning (content/tuning/physics.json → game/assets/tuning/physics.json). 1 = the 2011 values.
export const PHYS = { recoilScale: 1, recoilLift: 1, hitImpulseScale: 1, hitImpulseLift: 1, kickRecover: 6, maxAngularKick: 4, chassis: {} };
const CHASSIS0 = JSON.parse(JSON.stringify(CHASSIS));
export async function applyPhysicsTuning() {
  const t = await loadTuning('physics', PHYS);
  Object.assign(PHYS, t);
  for (const k of Object.keys(CHASSIS0)) CHASSIS[k] = { ...CHASSIS0[k], ...((t.chassis && t.chassis[k]) || {}) };
  return PHYS;
}
let _id = 1;

// Clip an oriented helper against the suspension clearance plane in hull space.
// Cropping its unrotated Y half-size left tilted front/rear boxes below that plane.
function chassisBox(b, clearance = .3) {
  const corners = Array.from({ length: 8 }, (_, i) => new THREE.Vector3(
    (i & 1 ? 1 : -1) * b.half.x, (i & 2 ? 1 : -1) * b.half.y,
    (i & 4 ? 1 : -1) * b.half.z).applyQuaternion(b.quat).add(b.center));
  if (corners.every(p => p.y >= clearance)) return b;
  const points = corners.filter(p => p.y >= clearance);
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    const j = i ^ bit; if (j <= i) continue;
    const a = corners[i], c = corners[j];
    if ((a.y < clearance) !== (c.y < clearance)) points.push(a.clone().lerp(c, (clearance - a.y) / (c.y - a.y)));
  }
  if (points.length < 4) return null;
  return { ...b, vertices: new Float32Array(points.flatMap(p => p.toArray())) };
}

// Inverse effective mass of a normal impulse at a point, including body rotation.
function pointInvMass(body, point, normal) {
  if (!body || !body.isDynamic()) return 0;
  const com = body.worldCom(), inertia = body.effectiveWorldInvInertia();
  const x = point.x - com.x, y = point.y - com.y, z = point.z - com.z;
  const a = y * normal.z - z * normal.y, b = z * normal.x - x * normal.z, c = x * normal.y - y * normal.x;
  return body.invMass() + a * (inertia.m11 * a + inertia.m12 * b + inertia.m13 * c) +
    b * (inertia.m21 * a + inertia.m22 * b + inertia.m23 * c) + c * (inertia.m31 * a + inertia.m32 * b + inertia.m33 * c);
}

export class Tank {
  constructor(battle, opts) {
    this.battle = battle;
    this.id = _id++;
    this.name = opts.name || 'Танк';
    this.team = opts.team || null; // 'red' | 'blue' | null (DM)
    this.isPlayer = !!opts.isPlayer;
    this.bot = null;
    this.loadout = { ...opts.loadout };
    this.root = new THREE.Group(); this.root.name = 'tank:' + this.name;
    this.turretPivot = new THREE.Group();
    this.barrel = new THREE.Group(); // pitch pivot for aiming helpers (shaft)
    this.input = { throttle: 0, steer: 0, turret: 0, center: false, fire: false, pitch: 0 };
    this.alive = false; this.ghost = 0; this.hp = 1; this.maxHp = 1;
    this.effects = { dd: 0, da: 0, nitro: 0 };
    this.freeze = 0; this.burn = 0; this.burnSrc = null;
    this.temp = 0; this.tempSrc = null; this.tempHold = 0; this.burnDps = 0; // >0 burning (Firebird), <0 frozen (Freeze)
    this.kick = 0; this.supplyCd = {}; this.flagLock = 0; this.lastDamageTime = -99;
    this.turretYaw = 0; this.turretVel = 0; this.pitch = 0; this.gunPitch = 0;
    this.stats = { kills: 0, deaths: 0, score: 0, flags: 0, returns: 0, damage: 0 };
    this.flag = null;
    this.deadTime = 0; this.respawnAt = 0;
    this.prevPos = new THREE.Vector3(); this.curPos = new THREE.Vector3();
    this.prevQuat = new THREE.Quaternion(); this.curQuat = new THREE.Quaternion();
    this.grounded = 0; this.contacts = [];
    this.lastHitBy = null; this.lastHitTime = -99;
    this.selfDestructAt = 0;
    this.speedFactor = 1;
    this.velocity = new THREE.Vector3();
    this.activeTime = 0;
  }

  get pos() { return this.root.position; }

  async build(man, quality) {
    const L = this.loadout;
    const hm = man.hulls.find(h => h.id === L.hull).mods[L.hullMod];
    const special = L.skin ? man.specialTurrets.find(s => s.id === L.skin) : null;
    const tm = special || man.turrets.find(t => t.id === L.turret).mods[L.turretMod];
    this.hullMeta = hm; this.turretMeta = tm;
    const [hp, tp] = await Promise.all([loadTankPart(hm.model, 'hull'), loadTankPart(tm.model, 'turret')]);
    const paint = (man.paints.find(p => p.id === L.paint) || man.holidayPaints.find(p => p.id === L.paint) || man.paints[0]).file;
    const [hs, ts] = await Promise.all([composeSkin(hm.lightmap, hm.details, paint), composeSkin(tm.lightmap, tm.details, paint)]);
    this.hullPart = hp; this.turretPart = tp;
    this.hullTex = hs; this.turretTex = ts; this.paintFile = paint;
    this.hullMat = tuneMaterial(tankMaterial(hs, quality)); this.turretMat = tuneMaterial(tankMaterial(ts, quality));
    this.hullMesh = new THREE.Mesh(hp.geometry, this.hullMat);
    this.turretMesh = new THREE.Mesh(tp.geometry, this.turretMat);
    // Query-only mesh: turret hits do not alter chassis collisions or mass.
    this.shotMesh = new THREE.Mesh(tp.geometry, SHOT_QUERY_MAT); this.shotMesh.matrixAutoUpdate = false;
    for (const m of [this.hullMesh, this.turretMesh]) { m.castShadow = true; m.receiveShadow = true; m.userData.tank = this; }
    this.turretPivot.position.copy(hp.mount);
    this.turretPivot.add(this.turretMesh);
    this.turretPivot.add(this.barrel);
    this.root.add(this.hullMesh, this.turretPivot);
    // T-062: one local warm spot; its shadow budget follows graphics settings.
    this.headlights = false;
    this.headlight = null;
    if (this.isPlayer) {
      this.headlight = new THREE.SpotLight(0xffe0b0, 0, 45, 0.55, 0.5, 1.3);
      this.headlight.castShadow = false;
      const hb = hp.bbox;
      this.headlight.position.set(0, hb.min.y + (hb.max.y - hb.min.y) * 0.52, hb.min.z + 0.25);
      this.headlight.target.position.set(0, hb.min.y + (hb.max.y - hb.min.y) * 0.32, hb.min.z - 30);
      this.root.add(this.headlight, this.headlight.target);
    }
    this.prepareChassis(hp);
    this.height = hp.bbox.max.y + (tp.bbox.max.y - tp.bbox.min.y);
    // T-059: a soft contact patch under the hull. It keeps the tank attached to the
    // ground inside a large shadow, where the sun shadow map alone has no contrast.
    const mat = new THREE.MeshBasicMaterial({ map: contactShadowTexture(), transparent: true, opacity: 0.34,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // Per-tank geometry: Battle.dispose() disposes scene geometries; a shared module-level
    // plane would be disposed after the first battle and reused by the next one.
    this.contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    this.contactShadow.name = 'contact:' + this.name; this.contactShadow.visible = false;
    this.contactShadow.userData.noAO = true; this.contactShadow.renderOrder = 2;
    this.contactShadow.castShadow = this.contactShadow.receiveShadow = false;
    this.contactShadow.frustumCulled = false;
    this.battle.scene.add(this.contactShadow);
    this.contactT = 0;
  }

  // T-059: live material swap for gLit/gTankStyle/gPBR and a fresh skin for gTexUp.
  refreshMaterials() {
    const hm = this.hullMat, tm = this.turretMat;
    this.hullMat = tuneMaterial(tankMaterial(this.hullTex, this.battle.quality));
    this.turretMat = tuneMaterial(tankMaterial(this.turretTex, this.battle.quality));
    this.hullMesh.material = this.hullMat; this.turretMesh.material = this.turretMat;
    hm?.dispose?.(); tm?.dispose?.();
    if (!this.alive) this.setBurnt(true);
  }
  refreshSkin() {
    const gen = this._skinGen = (this._skinGen || 0) + 1;
    return this.skinReady = (async () => { try {
      const [hs, ts] = await Promise.all([
        composeSkin(this.hullMeta.lightmap, this.hullMeta.details, this.paintFile),
        composeSkin(this.turretMeta.lightmap, this.turretMeta.details, this.paintFile),
      ]);
      if (gen !== this._skinGen || this.battle.disposed) return;
      this.hullTex = hs; this.turretTex = ts; this.refreshMaterials();
    } catch (e) { console.warn('tank skin refresh', e); } })();
  }
  setHeadlights(on) {
    this.headlights = !!on;
    this.refreshHeadlightPolicy();
  }
  refreshHeadlightPolicy() {
    const light = this.headlight;
    if (!light) return;
    const gfx = this.battle.app?.R?.g || {};
    const allowed = this.headlights && this.alive && this.root.visible && this.battle.app.settings.get('pHeadlights') !== false &&
      this.battle.quality !== 'classic' && gfx.gLit !== false && gfx.gDynLights !== false && (gfx.gShadows | 0) >= 512;
    light.intensity = allowed ? 34 : 0;
    light.castShadow = allowed;
    if (allowed) {
      const shadow = light.shadow;
      if (shadow.mapSize.x !== 512 || shadow.mapSize.y !== 512) {
        shadow.mapSize.set(512, 512);
        if (shadow.map) { shadow.map.dispose(); shadow.map = null; }
      }
      shadow.camera.near = 0.1; shadow.camera.far = 45;
      shadow.bias = -0.0001; shadow.normalBias = 0.02;
      shadow.radius = 1;
      shadow.camera.updateProjectionMatrix();
    }
  }
  updateContactShadow(dt) {
    const m = this.contactShadow;
    if (!m) return;
    if (this.battle.quality === 'classic' || !this.alive || !this.root.visible ||
        this.battle.app?.R?.g?.gContactShadows === true) { m.visible = false; this.contactT = 0; return; }
    this.contactT -= dt; if (this.contactT > 0) return;
    this.contactT = 0.08;
    _v.copy(this.root.position); _v.y += 1.2;
    const hit = this.battle.physics.cast(_v, DOWN, 12, { staticOnly: true, exclude: this.body });
    if (!hit || hit.normal.y < 0.2) { m.visible = false; return; }
    m.visible = true;
    m.position.copy(hit.point).addScaledVector(hit.normal, 0.035);
    m.quaternion.setFromUnitVectors(Z_AXIS, hit.normal);
    const r = (this.radius || 2.5) * 1.15;
    m.scale.set(r * 2, r * 2, 1);
  }

  // Shared by the game and the numeric chassis bench; uses the original model helpers.
  prepareChassis(hp) {
    this.hullPart = hp;
    // physics shape from the hull's collision boxes (BoxXX helpers), lifted so the suspension carries the hull
    const boxes = (hp.boxes.length ? hp.boxes : [hp.body].filter(Boolean)).map(b => chassisBox(b)).filter(Boolean);
    const bb = hp.bbox;
    this.halfSize = new THREE.Vector3((bb.max.x - bb.min.x) / 2, (bb.max.y - bb.min.y) / 2, (bb.max.z - bb.min.z) / 2);
    this.shape = { boxes, half: this.halfSize, mass: this.hs.mass, comY: 0.45 };
    this.radius = Math.hypot(this.halfSize.x, this.halfSize.z);
    this.chassis = CHASSIS[this.loadout.hull] || CHASSIS.base;
    // Keep the original stiffness/damping (.35 m nominal compression), but derive
    // each ray's neutral length from the model's visual support plane. Static ray
    // loads must also balance around the local COM (X=Z=0), not the mean helper
    // position: imported tracks are not necessarily centred or symmetric.
    this.suspension = Object.fromEntries(['left', 'right'].map(side => [side,
      hp.suspension[side].map(s => ({ ...s, origin: s.origin.clone() }))]));
    const springs = [...this.suspension.left, ...this.suspension.right], count = springs.length;
    const mx = springs.reduce((v, s) => v + s.origin.x, 0) / count;
    const mz = springs.reduce((v, s) => v + s.origin.z, 0) / count;
    let xx = 0, xz = 0, zz = 0;
    for (const s of springs) {
      const x = s.origin.x - mx, z = s.origin.z - mz;
      xx += x * x / count; xz += x * z / count; zz += z * z / count;
    }
    const det = xx * zz - xz * xz;
    const ax = det > 1e-8 ? (-mx * zz + mz * xz) / det : 0;
    const az = det > 1e-8 ? (-mz * xx + mx * xz) / det : 0;
    for (const s of springs) {
      s.staticWeight = 1 + ax * (s.origin.x - mx) + az * (s.origin.z - mz);
      s.neutralLength = s.origin.y - bb.min.y + .35 * s.staticWeight;
    }
    // Full-compression stops act at real low track vertices, not at the raised
    // collision helpers. The 5 cm strip is the T-060 visual error budget.
    const vertices = hp.geometry.attributes.position, seen = new Set();
    const width = Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x));
    this.stopPoints = [];
    for (let i = 0; i < vertices.count; i++) {
      const p = new THREE.Vector3().fromBufferAttribute(vertices, i);
      if (p.y > bb.min.y + .05 || Math.abs(p.x) < width * .55) continue;
      const key = p.toArray().join(',');
      if (!seen.has(key)) { seen.add(key); this.stopPoints.push(p); }
    }
    this.stopLift = Math.max(...springs.map(s => s.origin.y - bb.min.y));
    // rank of every suspension ray from the front of its track (the original indexes spL0..4 / spR0..4 front to back)
    for (const side of [this.suspension.left, this.suspension.right]) {
      const order = side.map((s, i) => [s.origin.z, i]).sort((a, b) => a[0] - b[0]);
      order.forEach(([, i], r) => { side[i].rank = r; });
    }
  }

  get hs() { return this.battle.stats.hull(this.loadout.hull, this.loadout.hullMod); }
  get ts() { return this.battle.stats.turret(this.loadout.skin || this.loadout.turret, this.loadout.turretMod); }

  spawn(pos, yaw) {
    if (this.battle.player === this) resetLocalSteering(this.battle);
    const ph = this.battle.physics;
    if (this.body) { ph.removeBody(this.body, this.colliders); this.body = null; }
    _q.setFromAxisAngle(UP, yaw);
    const p = pos.clone(); p.y += 0.3;
    const { body, colliders } = ph.createTankBody(this, p, _q, this.shape);
    this.body = body; this.colliders = colliders;
    this.maxHp = this.hs.hp; this.hp = this.maxHp;
    this.alive = true; this.ghost = 3.0; ph.setTankGhost(colliders, true);
    this.effects.dd = this.effects.da = this.effects.nitro = 0;
    this.freeze = 0; this.burn = 0; this.temp = 0; this.tempHold = 0; this.tempSrc = null; this.kick = 0; this.turretYaw = 0; this.turretVel = 0; this.pitch = 0; this.gunPitch = 0;
    this.prevPos.copy(p); this.curPos.copy(p); this.prevQuat.copy(_q); this.curQuat.copy(_q);
    this.root.position.copy(p); this.root.quaternion.copy(_q);
    this.turretPivot.rotation.set(0, 0, 0);
    this.turretPivot.position.copy(this.hullPart.mount);
    this.setBurnt(false);
    // The spawn is protected from its very first visible frame, including the
    // loading-screen render. Do not compile a new transparent variant at play.
    this.setOpacity(ghostOpacity(this.battle.time));
    setModelVisible(this, true);
    this.setHeadlights(false);
    this.selfDestructAt = 0;
    this.activeTime = 0;
    this.spawnTime = this.battle.time;
    this.weapon && this.weapon.reset();
  }

  canActivate() {
    for (const o of this.battle.tanks) {
      if (o === this || !o.alive || !o.body || o.ghost > 0) continue;
      if (o.curPos.distanceTo(this.curPos) < (o.radius + this.radius) * 0.7) return false;
    }
    return true;
  }
  activate() {
    if (this.ghost > 0) { this.ghost = 0; this.battle.physics.setTankGhost(this.colliders, false); this.setOpacity(1); }
  }

  setOpacity(a) {
    for (const m of [this.hullMat, this.turretMat]) {
      const t = a < 0.999;
      if (m.transparent !== t) { m.transparent = t; m.depthWrite = !t; m.needsUpdate = true; }
      m.opacity = a;
    }
  }
  setBurnt(b) {
    const c = b ? 0.18 : 1;
    this.hullMat.color.setScalar(c); this.turretMat.color.setScalar(c);
    if (this.hullMat.emissive) { this.hullMat.emissive.setScalar(0); this.turretMat.emissive.setScalar(0); }
  }

  // ---------------------------------------------------------------- physics (fixed step)
  // Chassis = port of the 2010 Alternativa track model (TanksTestingTool, decompiled): 5 suspension rays per track; every
  // ray in contact pushes the hull with a spring force N and, in the contact plane, with Coulomb friction (lateral μ3·N,
  // longitudinal μ1/μ2·N, linear below 0.5 m/s) and the track's drive force. Turning = the tracks pull in opposite
  // directions (in place) or the inner track is held back (on the move); a drive force is cut to 10 % above the speed /
  // yaw-rate limit. On slopes below 45° the tangential part of gravity is cancelled (tanks do not slide down).
  physicsStep(dt) {
    if (!this.body) return;
    const b = this.body, ph = this.battle.physics;
    const t = b.translation(), r = b.rotation();
    const pos = _v.set(t.x, t.y, t.z); const q = _q.set(r.x, r.y, r.z, r.w);
    const up = _v2.set(0, 1, 0).applyQuaternion(q);
    const hs = this.hs; const mass = hs.mass;
    const S = this.suspension;
    const lv = b.linvel(), av = b.angvel();
    const vel = _pv.set(lv.x, lv.y, lv.z), angv = _pw.set(av.x, av.y, av.z);
    this.velocity.copy(vel);
    const down = _pd.copy(up).negate();
    const fwdB = _pf.set(0, 0, -1).applyQuaternion(q);
    const rays = S.left.length + S.right.length;
    const restC = 0.35;
    const g = this.battle.gravity; // magnitude (m/s²)
    const k = mass * g / (rays * restC) * 1.0;
    const cd = 2 * 0.55 * Math.sqrt(k * mass / rays);
    // ---- driver input → per-track drive factors (the original works with -1/0/1; analog bot input scales them)
    const inp = this.input;
    let throttle = this.alive ? clamp(inp.throttle, -1, 1) : 0, steer = this.alive ? clamp(inp.steer, -1, 1) : 0;
    if (this.weapon && this.weapon.locksMovement && this.weapon.locksMovement()) { throttle = 0; steer = 0; }
    if (Math.abs(throttle) < 0.02) throttle = 0;
    if (Math.abs(steer) < 0.02) steer = 0;
    const P = this.chassis;
    const slow = 1 - 0.65 * this.freeze;
    const nitro = this.effects.nitro > 0;
    const vmax = hs.speed * (nitro ? 1.3 : 1) * slow;
    const yawCap = hs.turn * DEG * 0.91 * slow * (nitro ? 1.1 : 1) * Math.max(0.25, Math.abs(steer));
    const F0 = P.drive * (g / 10) * (nitro ? 1.25 : 1) * (0.55 + 0.45 * slow);
    const wn = angv.dot(up); // yaw rate (+ = to the left)
    let nL = 0, nR = 0;
    // Average upward-facing support normals; used for slope holding and body-side grip.
    const support = new THREE.Vector3(); let supportCount = 0, staticSupport = 0;
    this.contacts.length = 0;
    const doSide = (list, side) => {
      const n = list.length, half = 0.5 * (n - 1);
      // the side we turn towards is the inner track (steer > 0 = left)
      const inner = (steer > 0 && side === 0) || (steer < 0 && side === 1);
      for (let i = 0; i < n; i++) {
        const s = list[i];
        const o = s.origin.clone().applyQuaternion(q).add(pos);
        const L = s.length;
        const hit = ph.castSupport(o, down, L, s.origin.y - this.hullPart.bbox.min.y, b);
        this.contacts.push({ o, hit, L, neutralLength: s.neutralLength });
        if (!hit) { s._c = 0; continue; }
        // castSupport returns a measured top normal, including recovered hits.
        // Unknown/zero normals and side/underside faces are never support.
        if (hit.normal.lengthSq() < 1e-8 || hit.normal.dot(up) <= .2 || hit.normal.y <= 0) { s._c = 0; continue; }
        if (side === 0) nL++; else nR++;
        const c = s.neutralLength - hit.dist; s._c = c;
        // velocity of the contact point
        const rel = _pr.subVectors(hit.point, pos);
        const pv = _pp.crossVectors(angv, rel).add(vel);
        const vUp = _pe.crossVectors(angv, _pq.subVectors(o, pos)).add(vel).dot(up);
        let N = k * c - cd * vUp;
        if (N < 0) N = 0;
        N = Math.min(N, mass * 60 / rays);
        const nrm = hit.normal;
        if (nrm.y > 0.45) { support.add(nrm); supportCount++; if (hit.owner?.kind === 'static') staticSupport++; }
        // contact frame: lateral (right) and track direction (forward) in the ground plane
        const lat = _pl.crossVectors(fwdB, nrm); const ll = lat.lengthSq();
        if (ll < 1e-8) lat.set(1, 0, 0).applyQuaternion(q); else lat.multiplyScalar(1 / Math.sqrt(ll));
        const trk = _pt.crossVectors(nrm, lat);
        const vf = pv.dot(trk), vl = pv.dot(lat), vm = pv.length();
        // per-ray coefficients (original "profile" logic)
        const iF = s.rank, iB = n - 1 - s.rank;
        let drive = 0, mu3 = P.f3, mu1 = P.f1, lim = 1;
        if (throttle === 0) {
          if (steer !== 0) {
            drive = (inner ? -1 : 1) * P.t1 * Math.abs(steer);
            mu3 = P.turnFr * (iF <= half ? iF / half : iB / half);
            mu1 = P.t2;
          }
        } else if (steer === 0) {
          drive = Math.sign(throttle);
        } else {
          const st = Math.abs(steer);
          drive = Math.sign(throttle) * lerp(1, inner ? P.inner : P.outer, st);
          mu1 = inner ? lerp(P.f1, P.dynIn, st) : lerp(P.f1, P.dynOut, st);
          lim = inner ? lerp(1, P.limIn, st) : lerp(1, P.limOut, st);
          const lead = throttle > 0 ? iF : iB;
          mu3 = lerp(P.f3, P.turnFrMove * (lead <= half ? lead / half : 1), st);
        }
        drive *= F0;
        if (throttle !== 0) drive *= Math.abs(throttle);
        // limits: speed along the track (on the move) or yaw rate (in place) — above them only 10 % of the force remains
        if (throttle === 0 && steer !== 0) {
          if ((steer > 0 && wn > yawCap) || (steer < 0 && wn < -yawCap)) drive *= 0.1;
        } else if (throttle !== 0) {
          const vl2 = lim * vmax * Math.abs(throttle);
          const over = drive > 0 ? vf - vl2 : -vf - vl2 * (hs.speedBack || 1);
          if (over > 0) drive *= Math.max(0, 0.1 - over / (0.04 * vmax + 0.05) * 0.1);
        }
        // The measured support normal carries the load. Applying it along hull
        // up added an unintended tangential brake/drive whenever the hull pitched
        // relative to its floor, including the geometry-balanced preload case.
        let fx = nrm.x * N, fy = nrm.y * N, fz = nrm.z * N;
        if (vm > 0.001) {
          const VS = P.small;
          let f = mu3 * N * vl / vm; if (vl > -VS && vl < VS) f *= Math.abs(vl) / VS;
          fx -= f * lat.x; fy -= f * lat.y; fz -= f * lat.z;
          const mu = ((vf <= 0 && drive >= 0) || (vf >= 0 && drive <= 0)) ? P.f2 : mu1;
          f = mu * N * vf / vm; if (vf > -VS && vf < VS) f *= Math.abs(vf) / VS;
          fx -= f * trk.x; fy -= f * trk.y; fz -= f * trk.z;
        }
        if (N > 0) { fx += drive * trk.x; fy += drive * trk.y; fz += drive * trk.z; }
        b.applyImpulseAtPoint({ x: fx * dt, y: fy * dt, z: fz * dt }, { x: o.x, y: o.y, z: o.z }, true);
      }
    };
    doSide(S.left, 0); doSide(S.right, 1);
    const contacts = nL + nR;
    this.grounded = contacts / rays;
    this.restNormal = null;
    // Hold on the actual supporting plane rather than assuming the hull has already aligned to it.
    // Only apply while enough rays touch a driveable surface; never hold on a wall or in mid-air.
    if (supportCount >= Math.ceil(rays / 2) && support.lengthSq() > 1e-6) {
      support.normalize();
      if (support.y > Math.SQRT1_2) {
        b.applyImpulse({ x: -g * support.x * support.y * mass * dt,
          y: g * (1 - support.y * support.y) * mass * dt,
          z: -g * support.z * support.y * mass * dt }, true);
      }
      // Suppress sideways drift of the body, without directly damping yaw. The per-ray
      // track friction still governs turning; this limited impulse is only lateral grip.
      const side = new THREE.Vector3().crossVectors(fwdB, support);
      if (side.lengthSq() > 1e-6) {
        side.normalize();
        const sideways = vel.dot(side);
        const dv = Math.min(Math.abs(sideways), Math.min(Math.abs(sideways) * 3.2, 5 * g / 10) * dt * this.grounded);
        b.applyImpulse({ x: -Math.sign(sideways) * side.x * dv * mass,
          y: -Math.sign(sideways) * side.y * dv * mass,
          z: -Math.sign(sideways) * side.z * dv * mass }, true);
      }
      // Static friction is resolved after integration, so gravity and the contact
      // solver cannot reintroduce drift in the same step. Never pin the position.
      if (!throttle && !steer && staticSupport >= Math.ceil(rays * .8) && support.y > Math.SQRT1_2) this.restNormal = support;
      if (this.restNormal && angv.lengthSq() < .05*.05 && vel.lengthSq() < .08*.08) {
        const after=b.linvel(), normalSpeed=after.x*support.x+after.y*support.y+after.z*support.z;
        const tangent=new THREE.Vector3(after.x-support.x*normalSpeed,after.y-support.y*normalSpeed,after.z-support.z*normalSpeed);
        // Counter the gravity contribution to position over Rapier's substeps;
        // postStep resolves the remaining velocity. No change to drive forces.
        const gravityStep=g*dt*ph.gravityPositionFraction;
        tangent.y-=gravityStep; tangent.addScaledVector(support,gravityStep*support.y);
        b.applyImpulse(tangent.multiplyScalar(-mass),true);
      }
    }
    this.limitSuspension(dt, pos, q, up);
    // ---------- turret: constant angular speed, no acceleration (as in the original)
    const ts = this.ts;
    const rot = ts.rot * DEG * (1 - 0.5 * this.freeze) * (this.weapon && this.weapon.scoping ? 0.45 : 1);
    let tIn = this.alive ? clamp(inp.turret, -1, 1) : 0;
    if (inp.turretTo != null && this.alive && Math.abs(tIn) < 0.01 && !inp.center) {
      // mouse control: turn towards a world-space yaw at full speed, stop exactly on it
      const hy = Math.atan2(-fwdB.x, -fwdB.z);
      const d = wrapAngle(inp.turretTo - hy - this.turretYaw);
      const st = rot * dt;
      this.turretVel = clamp(d, -st, st) / dt;
    } else {
      if (inp.center && Math.abs(tIn) < 0.01) {
        const d = wrapAngle(-this.turretYaw);
        tIn = Math.abs(d) < 1e-4 ? 0 : clamp(d / (rot * dt), -1, 1);
        if (tIn === 0) inp.center = false;
      }
      this.turretVel = tIn * rot;
    }
    this.turretYaw = wrapAngle(this.turretYaw + this.turretVel * dt);
    // gun elevation (mouse control only; the 2011 guns had none — the auto-aim did the job)
    const pt = inp.gunPitch != null && this.alive ? inp.gunPitch : 0;
    this.gunPitch = approach(this.gunPitch || 0, pt, 40 * DEG * dt);
    // physics state history for interpolation
    this.prevPos.copy(this.curPos); this.prevQuat.copy(this.curQuat);
    this.curPos.set(t.x, t.y, t.z); this.curQuat.set(r.x, r.y, r.z, r.w);
  }

  // Unilateral full-compression constraint. Normal impulses are applied before
  // integration, after the ordinary springs/drive. No position or render offset
  // is changed. Each candidate vertex is queried on the actual support, so a
  // neighbouring platform cannot extend its plane over a gap or cliff.
  limitSuspension(dt, pos, quat, up) {
    this.stopImpulse = 0;
    if (up.y <= Math.SQRT1_2) return; // no floor constraint when sideways/inverted
    const body = this.body, ph = this.battle.physics, stops = [];
    const gravityStep = this.battle.gravity * dt * ph.gravityPositionFraction;
    for (const local of this.stopPoints) {
      const point = local.clone().applyQuaternion(quat).add(pos);
      const velocity = body.velocityAtPoint(point);
      // A plane is only a cheap activation test; never use extrapolated support
      // for the constraint itself. Include all spring impulses already applied.
      const threatened = this.contacts.some(c => {
        if (!c.hit || c.hit.normal.y <= Math.SQRT1_2 || c.hit.normal.dot(up) <= Math.SQRT1_2) return false;
        const n = c.hit.normal, p = c.hit.point;
        const gap = (point.x - p.x) * n.x + (point.y - p.y) * n.y + (point.z - p.z) * n.z;
        return gap + dt * (velocity.x * n.x + velocity.y * n.y + velocity.z * n.z - gravityStep * n.y) < 0;
      });
      if (!threatened) continue;
      const hit = ph.castSupport(point, up.clone().negate(), .35, this.stopLift, body);
      if (!hit || hit.normal.y <= Math.SQRT1_2 || hit.normal.dot(up) <= Math.SQRT1_2) continue;
      const other = hit.collider.parent();
      const inv = pointInvMass(body, point, hit.normal) + pointInvMass(other, hit.point, hit.normal);
      if (inv <= 0) continue;
      const gap = Math.max(0, hit.dist * hit.normal.dot(up));
      // A dynamic support receives the opposite impulse and shares gravity;
      // static floors need the measured Rapier gravity-position correction.
      const target = -gap / dt + (other?.isDynamic() ? 0 : gravityStep * hit.normal.y);
      stops.push({ point, hit, other, inv, target });
    }
    // One deterministic sweep per possible track vertex resolves the three
    // coupled translation/pitch/roll degrees of freedom; Rapier settings stay put.
    for (let sweep = 0; sweep < this.stopPoints.length; sweep++) for (const s of stops) {
      const n = s.hit.normal, v = body.velocityAtPoint(s.point), w = s.other?.velocityAtPoint(s.hit.point);
      const normalSpeed = (v.x - (w?.x || 0)) * n.x + (v.y - (w?.y || 0)) * n.y + (v.z - (w?.z || 0)) * n.z;
      const impulse = Math.max(0, (s.target - normalSpeed) / s.inv);
      if (!impulse) continue;
      const push = { x: n.x * impulse, y: n.y * impulse, z: n.z * impulse };
      body.applyImpulseAtPoint(push, s.point, true);
      if (s.other?.isDynamic()) s.other.applyImpulseAtPoint({ x: -push.x, y: -push.y, z: -push.z }, s.hit.point, true);
      this.stopImpulse += impulse;
    }
  }

  // after world.step: refresh current state for interpolation
  postStep() {
    if (!this.body) return;
    const n = this.restNormal;
    if (n) {
      const v = this.body.linvel(), w = this.body.angvel(), along = v.x*n.x + v.y*n.y + v.z*n.z;
      const tangent = new THREE.Vector3(v.x-n.x*along, v.y-n.y*along, v.z-n.z*along);
      if (tangent.lengthSq() < .08*.08 && Math.abs(along) < .1 && Math.hypot(w.x,w.y,w.z) < .05) {
        this.body.setLinvel({ x:n.x*along, y:n.y*along, z:n.z*along }, true);
      }
    }
    const t = this.body.translation(), r = this.body.rotation();
    this.curPos.set(t.x, t.y, t.z); this.curQuat.set(r.x, r.y, r.z, r.w);
  }

  // ---------------------------------------------------------------- per frame
  update(dt, alpha) {
    if (!this.body) return;
    this.root.position.lerpVectors(this.prevPos, this.curPos, alpha);
    this.root.quaternion.slerpQuaternions(this.prevQuat, this.curQuat, alpha);
    this.updateContactShadow(dt);
    this.turretPivot.rotation.y = this.turretYaw;
    if (this.kick > 0) { this.kick = Math.max(0, this.kick - dt * PHYS.kickRecover); this.turretMesh.position.z = this.kick * this.kick * 0.14; }
    if (this.ghost > 0 && this.alive) {
      // spawn protection: translucent and non-colliding until the player moves/fires or 3 s pass;
      // stays translucent while still overlapping another tank (avoids physics pops)
      const left = this.ghost - dt;
      const moved = Math.abs(this.input.throttle) > 0.01 || Math.abs(this.input.steer) > 0.01 || this.input.fire;
      const want = left <= 0 || (moved && this.battle.time - this.spawnTime > 0.4);
      if (want && this.canActivate()) this.activate();
      else { this.ghost = want ? 0.05 : left; this.setOpacity(ghostOpacity(this.battle.time)); }
    }
    if (this.alive) this.activeTime += dt;
    // visual effects: hit flash (white-hot blink when a shell lands), freeze tint, burn glow
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 7);
    if (this.hullMat.emissive && this.alive) {
      const fr = this.freeze, br = this.burn > 0 ? 0.25 + 0.15 * Math.sin(this.battle.time * 25) : 0, hf = (this.hitFlash || 0) * 0.4;
      this.hullMat.emissive.setRGB(br * 1.0 + fr * 0.15 + hf, br * 0.35 + fr * 0.45 + hf * 0.8, fr * 0.75 + hf * 0.6);
      this.turretMat.emissive.copy(this.hullMat.emissive);
    }
  }

  ageSupplyEffects(dt) {
    for (const key of ['dd', 'da', 'nitro']) if (this.effects[key] > 0) {
      const remaining = this.effects[key] - dt;
      // Repeated subtraction of 1/60 must not grant a bonus tick at e.g. 30s.
      this.effects[key] = remaining > dt * 1e-9 ? remaining : 0;
    }
  }

  // v9 physics: shot recoil and hit impulse go through one place (scaled by PHYS). dir = shot / hit direction.
  _impulse(dir, s, lift, at) {
    const b = this.body; if (!b || !s) return;
    const y = dir.y * (dir.y < 0 ? 1 : lift); // pushing down keeps full strength, lifting is softened (no flips from one hit)
    if (at) b.applyImpulseAtPoint({ x: dir.x * s, y: y * s, z: dir.z * s }, { x: at.x, y: at.y, z: at.z }, true);
    else b.applyImpulse({ x: dir.x * s, y: y * s, z: dir.z * s }, true);
    const w = b.angvel(), m = PHYS.maxAngularKick, l = Math.hypot(w.x, w.y, w.z);
    if (m > 0 && l > m) b.setAngvel({ x: w.x * m / l, y: w.y * m / l, z: w.z * m / l }, true);
  }
  applyRecoil(dir, k, at) {
    const s = -k * 1000 * (this.hs.mass / 1000) * PHYS.recoilScale;
    this._impulse(dir, s, PHYS.recoilLift, at); this.kick = 1;
    // выстрел = отдача; одно место, чтобы сеть могла разослать вспышку и звук всем
    // Shot presentation is emitted by the weapon, with its actual origin and trajectory.
  }
  applyHitImpulse(dir, k, at) { this._impulse(dir, k * PHYS.hitImpulseScale, PHYS.hitImpulseLift, at); }
  worldMuzzle(i = 0, out = new THREE.Vector3()) {
    const m = this.turretPart.muzzles[i % this.turretPart.muzzles.length];
    this.turretPivot.updateWorldMatrix(true, false);
    return out.copy(m).applyMatrix4(this.turretPivot.matrixWorld);
  }
  turretDir(out = new THREE.Vector3()) {
    this.turretPivot.updateWorldMatrix(true, false);
    return out.set(0, 0, -1).transformDirection(this.turretPivot.matrixWorld);
  }
  // barrel's local X axis in world space (the auto-aim fan rotates around it)
  turretRight(out = new THREE.Vector3()) {
    this.turretPivot.updateWorldMatrix(true, false);
    return out.set(1, 0, 0).transformDirection(this.turretPivot.matrixWorld);
  }
  // horizontal aim direction (turret yaw in world, flattened)
  aimYaw() {
    const d = this.turretDir(_v3); return Math.atan2(-d.x, -d.z);
  }
  centerWorld(out = new THREE.Vector3()) {
    return out.set(0, this.halfSize.y, 0).applyQuaternion(this.root.quaternion).add(this.root.position);
  }
  forward(out = new THREE.Vector3()) { return out.set(0, 0, -1).applyQuaternion(this.root.quaternion); }

  heal(amount) {
    if (!this.alive) return 0;
    const h = Math.min(this.maxHp - this.hp, amount); this.hp += h; return h;
  }
}
