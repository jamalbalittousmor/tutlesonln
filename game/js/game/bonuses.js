// Parachute bonus boxes (original 'bonus' library drop.3ds + textures), gold box, supplies (keys 1–5) and mines.
import * as THREE from 'three';
import { loadPropMesh } from '../gfx/models.js';
import { getTexture } from '../core/assets.js';
import { toMatrix, rand, pick, clamp } from '../core/util.js';
import { audio } from '../core/audio.js';
import { BONUS_TIME, SUPPLY_TIME, SUPPLY_COOLDOWN } from '../data/stats.js';

// map bonus types -> texture variant in the library group
const TEX = { medkit: 'medkit', armorup: 'da', damageup: 'dd', nitro: 'ds', crystal: '1kr', crystal_100: '100kr' };
const NY12 = { medkit: 'medkit_newyear12', armorup: 'da_newyear12', damageup: 'dd_newyear12', nitro: 'ds_newyear12', crystal: '1kr_newyear12', crystal_100: '100kr_newyear12' };
const WEIGHTS = { medkit: 0.26, armorup: 0.25, damageup: 0.25, nitro: 0.24 }; // v3: no crystal boxes
export const BONUS_NAMES = { medkit: 'Аптечка', armorup: 'Двойная защита', damageup: 'Двойной урон', nitro: 'Ускорение', crystal: 'Кристалл', crystal_100: 'Золотой ящик' };
export const PICKUP_CUE_SECONDS = 1/3; // Compact opaque acknowledgement, not a gameplay timer.

let boxGeo = null; let boxSize = 1;
export async function loadBox() {
  if (boxGeo) return boxGeo;
  const parts = await loadPropMesh('bonus', 'drop.3ds', { Material: 'material.jpg' });
  const M = toMatrix(0, 0, 0, 0, 0, 0);
  const all = [];
  for (const p of parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p.pos.slice(), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(p.nrm.slice(), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(p.uv.slice(), 2));
    g.applyMatrix4(M);
    all.push(g);
  }
  const g = all[0];
  g.computeBoundingBox();
  const bb = g.boundingBox; const c = new THREE.Vector3(); bb.getCenter(c);
  g.translate(-c.x, -bb.min.y, -c.z);
  g.computeBoundingBox(); boxSize = bb.max.y - bb.min.y;
  boxGeo = g; return g;
}

function parachuteTex() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const x = c.getContext('2d');
  for (let i = 0; i < 8; i++) { x.fillStyle = i % 2 ? '#f4f4f0' : '#dcdcd6'; x.fillRect(i * 32, 0, 32, 64); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; return t;
}
let chuteGeo = null, chuteMat = null, lineMat = null;
// v4: also used by the battle's shader warm-up
export function parachuteMaterials(lit) { ensureChute(lit); return [chuteMat, lineMat]; }
function ensureChute(lit) {
  if (!chuteGeo) {
    const pts = []; for (let i = 0; i <= 12; i++) { const a = i / 12 * Math.PI * 0.5; pts.push(new THREE.Vector2(Math.sin(a) * 1.0, Math.cos(a) * 0.62)); }
    chuteGeo = new THREE.LatheGeometry(pts, 16);
    const p = new THREE.MeshLambertMaterial({ map: parachuteTex(), side: THREE.DoubleSide });
    chuteMat = lit ? p : new THREE.MeshBasicMaterial({ map: p.map, side: THREE.DoubleSide });
    lineMat = new THREE.LineBasicMaterial({ color: 0xd0d0c8, transparent: true, opacity: 0.8 });
  }
}
function makeParachute(boxW, lit) {
  ensureChute(lit);
  const g = new THREE.Group();
  const dome = new THREE.Mesh(chuteGeo, chuteMat); dome.scale.set(boxW * 1.25, boxW * 1.1, boxW * 1.25); dome.position.y = boxW * 2.6; dome.castShadow = true;
  g.add(dome);
  const v = [];
  for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; v.push(Math.cos(a) * boxW * 1.2, boxW * 2.6, Math.sin(a) * boxW * 1.2, Math.cos(a) * boxW * 0.35, boxW * 1.0, Math.sin(a) * boxW * 0.35); }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.add(new THREE.LineSegments(lg, lineMat));
  return g;
}

export class Bonuses {
  constructor(battle) {
    this.b = battle; this.boxes = []; this.mines = [];
    this.timer = 4; this.goldTimer = -1; this.goldAnnounced = false;
    this.ny = /нов(ым|ый) год/i.test(battle.meta.name) || battle.theme === 'ny';
    this.mats = new Map(); this.pickupCues = new Set();
    const pl = Math.max(2, battle.cfg.maxPlayers || 8);
    this.interval = clamp(15 / Math.sqrt(pl / 4), 5, 14) * 1.6; // no crystal boxes any more: fewer, useful drops
  }
  async init() {
    await loadBox();
    this.boxW = boxSize;
    const lit = this.b.quality !== 'classic';
    this.tex = new Map(); this.lit = lit;
    for (const k of Object.keys(TEX)) {
      const tex = getTexture('lib/bonus/' + (this.ny ? NY12[k] : TEX[k]) + '.jpg');
      this.tex.set(k, tex);
      this.mats.set(k, lit ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.1 }) : new THREE.MeshBasicMaterial({ map: tex }));
    }
    await Promise.all([...this.mats.values()].map(m => m.map.userData.ready));
    // mines
    this.mineGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.14, 18);
    this.mineMat = lit ? new THREE.MeshStandardMaterial({ color: 0x3a3d36, roughness: 0.5, metalness: 0.6 }) : new THREE.MeshLambertMaterial({ color: 0x3a3d36 });
    this.lampGeo = new THREE.SphereGeometry(0.09, 10, 6);
  }
  allowed() { return this.b.cfg.supplies !== 'none'; }
  regionsFor(type) { return this.b.map.bonusRegions.filter(r => r.types.includes(type)); }
  update(dt) {
    const b = this.b;
    if (b.state !== 'play') return;
    // drop director
    this.timer -= dt;
    if (this.timer <= 0 && this.allowed()) {
      this.timer = this.interval * rand(0.7, 1.3);
      let tries = 6;
      while (tries-- > 0) {
        let type = this.weighted();
        const regs = this.regionsFor(type).filter(r => !this.boxes.some(x => x.region === r));
        if (regs.length) { this.drop(type, pick(regs)); break; }
      }
    }
    // gold box (as in the original): a siren announces it, ~9 s later it falls somewhere on the map
    if (this.allowed() && b.cfg.gold !== false && b.map.bonusRegions.length) {
      if (this.goldTimer < 0) this.goldTimer = rand(75, 150);
      this.goldTimer -= dt;
      if (!this.goldAnnounced && this.goldTimer <= 9) {
        this.goldAnnounced = true;
        audio.play('goldDrop', { ui: true, vol: 0.75, vary: 0 });
        b.emit('center', { text: 'Скоро будет сброшен золотой ящик', color: '#ffd84a', dur: 4 });
      }
      if (this.goldTimer <= 0) {
        const own = this.regionsFor('crystal_100'), all = own.length ? own : b.map.bonusRegions;
        const free = all.filter(r => !this.boxes.some(x => x.region === r));
        if (free.length) this.drop('crystal_100', pick(free));
        this.goldTimer = rand(150, 260); this.goldAnnounced = false;
      }
    }
    for (let i = this.boxes.length - 1; i >= 0; i--) {
      const x = this.boxes[i];
      x.t += dt;
      if (!x.landed) {
        x.pos.y -= x.speed * dt;
        if (x.pos.y <= x.ground) { x.pos.y = x.ground; x.landed = true; x.landT = 0; }
        const sway = Math.sin(x.t * 1.3 + x.phase) * 0.06;
        x.group.rotation.set(sway, x.t * 0.4, Math.cos(x.t * 1.1 + x.phase) * 0.06);
      } else {
        x.landT += dt;
        x.group.rotation.x *= 0.9; x.group.rotation.z *= 0.9;
        // parachute collapses and fades
        if (x.chute) {
          const k = Math.min(1, x.landT / 1.2);
          x.chute.position.y = -k * this.boxW * 1.8; x.chute.scale.set(1 + k * 0.4, 1 - k * 0.8, 1 + k * 0.4);
          x.chute.position.x = k * this.boxW * 1.5;
          if (k >= 1) { x.group.remove(x.chute); x.chute = null; }
        }
      }
      x.group.position.copy(x.pos);
      // pickup
      for (const t of b.tanks) {
        if (!t.alive || t.ghost > 0) continue;
        const dx = t.root.position.x - x.pos.x, dz = t.root.position.z - x.pos.z;
        const dy = x.pos.y - t.root.position.y;
        if (dx * dx + dz * dz < (t.radius * 0.75 + this.boxW * 0.6) ** 2 && dy < t.height + 0.3 && dy > -1.5) { this.pickup(t, x); break; }
      }
      if (x.taken || x.t > 120) { b.scene.remove(x.group); this.boxes.splice(i, 1); }
    }
    this.updateMines(dt);
  }
  weighted() { let r = Math.random(), acc = 0; for (const [k, w] of Object.entries(WEIGHTS)) { acc += w; if (r <= acc) return k; } return 'medkit'; }
  drop(type, region) {
    const b = this.b, bx = region.box;
    const x = rand(bx.min.x, bx.max.x), z = rand(bx.min.z, bx.max.z);
    const top = Math.max(bx.max.y, bx.min.y) + 2;
    const h = b.physics.cast(new THREE.Vector3(x, top + 3, z), new THREE.Vector3(0, -1, 0), 60, { staticOnly: true });
    const ground = h ? h.point.y : bx.min.y;
    const g = new THREE.Group();
    const box = new THREE.Mesh(boxGeo, this.mats.get(type)); box.castShadow = true; box.receiveShadow = true;
    g.add(box);
    const chute = makeParachute(this.boxW, b.quality !== 'classic'); g.add(chute);
    const pos = new THREE.Vector3(x, ground + 16, z);
    g.position.copy(pos); b.scene.add(g);
    this.boxes.push({ type, region, pos, ground, group: g, box, chute, speed: 2.6, t: 0, landed: false, phase: rand(0, 6), taken: false });
  }
  // сеть: клиент строит те же ящики, что у хоста (позиция известна, рандома нет)
  addAt(type, pos) {
    const b = this.b;
    const g = new THREE.Group();
    const box = new THREE.Mesh(boxGeo, this.mats.get(type) || this.mats.get('medkit'));
    box.castShadow = true; box.receiveShadow = true;
    g.add(box); g.position.copy(pos); b.scene.add(g);
    const x = { type, region: null, pos: pos.clone(), ground: pos.y, group: g, box, chute: null, speed: 0, t: 0, landed: true, landT: 99, phase: 0, taken: false };
    this.boxes.push(x);
    return x;
  }
  clearRemote() { for (const x of this.boxes) this.b.scene.remove(x.group); this.boxes.length = 0; }
  pickup(t, x) {
    const b = this.b; if (x.taken) return; x.taken = true;
    const type = x.type;
    if (type === 'medkit') { t.heal(t.maxHp); t.temp = 0; }
    else if (type === 'armorup') t.effects.da += BONUS_TIME;
    else if (type === 'damageup') t.effects.dd += BONUS_TIME;
    else if (type === 'nitro') t.effects.nitro += BONUS_TIME;
    else if (type === 'crystal_100') {
      // offline "gold": full repair + all three boosts + score
      t.heal(t.maxHp); t.temp = 0; t.effects.da += BONUS_TIME; t.effects.dd += BONUS_TIME; t.effects.nitro += BONUS_TIME;
      b.addScore(t, 50);
      b.emit('center', { text: (t.isPlayer ? 'Вы подобрали' : t.name + ' подобрал(а)') + ' золотой ящик', color: '#ffd84a', dur: 3 });
      t.golds = (t.golds || 0) + 1;
    }
    t.boxes = (t.boxes || 0) + 1;
    audio.play(audio.has('pickup') || type !== 'medkit' ? 'pickup' : 'medkit', { pos: x.pos, vol: t.isPlayer ? 0.95 : 0.55, vary: 0.02 });
    this.pickupVisual(type, x.pos, t);
    b.emit('pickup', t, type, x);
  }
  pickupVisual(type, pos, collector) {
    const material = this.mats.get(type); if (!material) return;
    // Same geometry, material and shadow-receiving variant as the landed box.
    // Shrink the sign away; never clone/fade/dispose its shared GPU material.
    const mesh = new THREE.Mesh(boxGeo, material);
    mesh.userData.pickupType = type; mesh.receiveShadow = true;
    mesh.position.copy(pos);
    const startY = mesh.position.y = Math.max(pos.y, collector ? collector.root.position.y + collector.height : pos.y);
    let time = 0; this.pickupCues.add(mesh); this.b.scene.add(mesh);
    this.b.fx.extra.push({ update: dt => {
      time += dt; if (time+1e-9 >= PICKUP_CUE_SECONDS) return false;
      const u = time/PICKUP_CUE_SECONDS;
      mesh.position.y = startY + this.boxW * u * (2-u);
      mesh.scale.setScalar(1-u*u*(3-2*u)); return true;
    }, dispose: () => { mesh.removeFromParent(); this.pickupCues.delete(mesh); } });
  }
  // ---------------------------------------------------------------- supplies (garage items, keys 1–5)
  useSupply(t, id) {
    const b = this.b;
    if (!t.alive || b.cfg.supplies !== 'all' || b.state !== 'play') return false;
    if (id === 'mine' && b.cfg.net?.lobby.mines === false) return false;
    const cdUntil = t.supplyCd[id] || 0;
    if (b.time < cdUntil) return false;
    const snd = audio.has('pickup') ? 'pickup' : (id === 'medkit' ? 'medkit' : 'supply');
    if (id === 'medkit') { t.heal(t.maxHp); t.temp = 0; audio.play(snd, { pos: t.root.position, vol: 0.85, rate: 0.94, vary: 0 }); }
    else if (id === 'da' || id === 'dd' || id === 'nitro') { t.effects[id] += SUPPLY_TIME; audio.play(snd, { pos: t.root.position, vol: 0.8, rate: 0.9, vary: 0 }); }
    else if (id === 'mine') { if (!this.placeMine(t)) return false; }
    t.supplyCd[id] = b.time + (id === 'mine' ? 30 : SUPPLY_COOLDOWN);
    b.emit('supply', t, id);
    return true;
  }
  placeMine(t) {
    const b = this.b;
    const back = t.forward(new THREE.Vector3()).multiplyScalar(-(t.halfSize.z + 0.9));
    const p = t.root.position.clone().add(back); p.y += 1.5;
    const h = b.physics.cast(p, new THREE.Vector3(0, -1, 0), 4, { staticOnly: true });
    if (!h) return false;
    const g = new THREE.Group();
    const m = new THREE.Mesh(this.mineGeo, this.mineMat); m.position.y = 0.07; m.castShadow = true; g.add(m);
    const col = b.teamMode ? (t.team === 'red' ? 0xff3322 : 0x3388ff) : (t.isPlayer ? 0xffcc22 : 0xff3322);
    const lamp = new THREE.Mesh(this.lampGeo, new THREE.MeshBasicMaterial({ color: col })); lamp.position.y = 0.17; g.add(lamp);
    g.position.copy(h.point);
    const n = h.normal; g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
    b.scene.add(g);
    const mine = { owner: t, team: t.team, pos: h.point.clone(), normal: h.normal.clone(), group: g, mesh: m, lamp, armT: 1.2, t: 0 };
    this.mines.push(mine);
    const mine4 = this.mines.filter(x => x.owner === t); if (mine4.length > 4) this.removeMine(mine4[0]);
    audio.play('mineSet', { pos: h.point, vol: 0.8 });
    return true;
  }
  removeMine(m, exploded = false) {
    const i = this.mines.indexOf(m); if (i >= 0) this.mines.splice(i, 1); this.b.scene.remove(m.group);
    if (!exploded && i >= 0 && this.b.state === 'play') audio.play('mineOff', { pos: m.pos, vol: 0.7 });
  }
  removeMinesOf(t) { for (const m of this.mines.slice()) if (m.owner === t) this.removeMine(m); }
  updateMines(dt) {
    const b = this.b;
    for (const m of this.mines.slice()) {
      m.t += dt;
      m.lamp.visible = Math.sin(m.t * 6) > -0.2;
      if (m.t < m.armT) continue;
      for (const t of b.tanks) {
        if (!t.alive || t.ghost > 0 || t === m.owner || !b.canDamage(m.owner, t)) continue;
        const dx = t.root.position.x - m.pos.x, dz = t.root.position.z - m.pos.z, dy = t.root.position.y - m.pos.y;
        if (dx * dx + dz * dz < (t.radius * 0.55 + 0.5) ** 2 && Math.abs(dy) < 1.6) {
          b.damage(t, 100, m.owner, 'mine', { point: m.pos, dir: new THREE.Vector3(0, 1, 0), impulse: 4.5 });
          if (b.fx.has('mine/main')) b.fx.spawn('pack:mine/main', { pos: m.pos.clone().add(new THREE.Vector3(0, 1.6, 0)), size: 6.5, life: 25 / 30, fade: false });
          else b.fx.spawn('fx/thunder/m0/explosion.png', { pos: m.pos.clone().add(new THREE.Vector3(0, 1.2, 0)), size: 5, life: 0.8, fade: false });
          b.fx.scorch(m.pos.clone(), (m.normal || new THREE.Vector3(0, 1, 0)).clone(), 3, b.fx.has('smoky/mark') ? 'smoky/mark' : null);
          b.fx.flash(m.pos, 0xff8844, 102, 0.3, 23);
          audio.play('mineBoom', { pos: m.pos, vol: 1 });
          this.removeMine(m, true);
          break;
        }
      }
    }
  }
  // T-059: gLit/gTexUp changes are applied without rebuilding the battle.
  refreshMaterials(lit) {
    if (!this.tex) return;
    this.lit = lit;
    for (const [k, tex] of this.tex) {
      const old = this.mats.get(k);
      this.mats.set(k, lit ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.1 }) : new THREE.MeshBasicMaterial({ map: tex }));
      old?.dispose?.();
    }
    const oldMine = this.mineMat;
    this.mineMat = lit ? new THREE.MeshStandardMaterial({ color: 0x3a3d36, roughness: 0.5, metalness: 0.6 }) : new THREE.MeshLambertMaterial({ color: 0x3a3d36 });
    oldMine?.dispose?.();
    for (const x of this.boxes) if (x.box) x.box.material = this.mats.get(x.type) || this.mats.get('medkit');
    for (const cue of this.pickupCues) cue.material = this.mats.get(cue.userData.pickupType);
    for (const m of this.mines) if (m.mesh) m.mesh.material = this.mineMat;
  }
  clear() { for (const x of this.boxes) this.b.scene.remove(x.group); this.boxes.length = 0; for (const m of this.mines) this.b.scene.remove(m.group); this.mines.length = 0; this.goldTimer = -1; }
}
