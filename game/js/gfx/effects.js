// GPU particle/sprite batches. Sources: original 2011 sprite strips (orig/fx/..., frames in a row) and the
// built-in effect pack (assets/fx/pack.json, grid atlases made by tools/build_content.py from content/manifest/fx.json).
// Use 'pack:<id>' paths for pack effects; FX.pick(id, fallback) returns the fallback path when the pack lacks the id.
import * as THREE from 'three';
import { getTexture, getImage } from '../core/assets.js';
import { rand } from '../core/util.js';
import { RailFX } from './railFX.js';

const _n = new THREE.Vector3(), UPV = new THREE.Vector3(0, 1, 0), ZAXIS = new THREE.Vector3(0, 0, 1);

const VS = `
attribute vec3 iPos; attribute vec2 iSize; attribute float iFrame; attribute float iRot; attribute vec4 iColor; attribute vec3 iAxis;
uniform float uFrames; uniform vec2 uGrid; uniform float uAxisVAspect;
varying vec2 vUv; varying vec4 vColor;
void main() {
  vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp;
  if (dot(iAxis, iAxis) > 1e-8) {
    vec3 toCam = cameraPosition - (iPos + iAxis * 0.5);
    // Plane's +X follows the axis; +Y must make the front normal face the eye.
    vec3 side = cross(toCam, iAxis);
    float sl = length(side);
    if (sl < 1e-5) {
      vec3 axis = normalize(iAxis);
      side = camU - axis * dot(camU, axis);
      if (dot(side, side) < 1e-8) side = camR - axis * dot(camR, axis);
      sl = length(side);
    }
    side /= max(sl, 1e-6);
    wp = iPos + iAxis * (position.x + 0.5) + side * position.y * iSize.y;
  } else {
    float c = cos(iRot), s = sin(iRot);
    vec2 p = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * iSize;
    wp = iPos + camR * p.x + camU * p.y;
  }
  vec2 spriteUv = uv;
  // Only Isida shafts run along texture V; repeat at the texture's own aspect.
  if (dot(iAxis, iAxis) > 1e-8 && uAxisVAspect > 0.0) {
    float tiles = max(1.0, length(iAxis) * uAxisVAspect / max(iSize.y, 0.001));
    spriteUv = vec2(uv.y, (1.0 - uv.x) * tiles);
  }
  float f = floor(iFrame + 0.001);
  float col = mod(f, uGrid.x), row = floor(f / uGrid.x);
  vUv = vec2((spriteUv.x + col) / uGrid.x, (spriteUv.y + (uGrid.y - 1.0 - row)) / uGrid.y);
  vColor = iColor;
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  gl_Position = projectionMatrix * mv;
}`;
const FS = `
uniform sampler2D map; uniform float uSoft;
varying vec2 vUv; varying vec4 vColor;
void main() {
  vec4 t = texture2D(map, vUv);
  vec4 c = t * vColor;
  if (c.a < 0.004) discard;
  gl_FragColor = c;
}`;

class Batch {
  constructor(scene, tex, frames, additive, max = 512) {
    this.max = max; this.frames = frames; this.list = [];
    const g = new THREE.InstancedBufferGeometry();
    const pl = new THREE.PlaneGeometry(1, 1);
    g.index = pl.index; g.attributes.position = pl.attributes.position; g.attributes.uv = pl.attributes.uv;
    const mk = (n) => new THREE.InstancedBufferAttribute(new Float32Array(max * n), n).setUsage(THREE.DynamicDrawUsage);
    this.aPos = mk(3); this.aSize = mk(2); this.aFrame = mk(1); this.aRot = mk(1); this.aColor = mk(4); this.aAxis = mk(3);
    g.setAttribute('iPos', this.aPos); g.setAttribute('iSize', this.aSize); g.setAttribute('iFrame', this.aFrame);
    g.setAttribute('iRot', this.aRot); g.setAttribute('iColor', this.aColor); g.setAttribute('iAxis', this.aAxis);
    g.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, uFrames: { value: frames }, uGrid: { value: new THREE.Vector2(frames, 1) }, uAxisVAspect: { value: 0 }, uSoft: { value: 0 } }, vertexShader: VS, fragmentShader: FS,
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = additive ? 20 : 10;
    scene.add(this.mesh);
    this.geo = g;
  }
  setFrames(n, cols = n, rows = 1) { this.frames = n; this.mat.uniforms.uFrames.value = n; this.mat.uniforms.uGrid.value.set(cols, rows); }
  add(p) { if (this.list.length < this.max) this.list.push(p); else p.t = p.life; return p; }
  update(dt) {
    const L = this.list; let n = 0;
    if (!L.length && !this.geo.instanceCount) return;
    for (let i = 0; i < L.length; i++) {
      const p = L[i];
      p.t += dt;
      if (p.t >= p.life) continue;
      if (p.update) p.update(p, dt);
      if (p.vel) { p.pos.addScaledVector(p.vel, dt); if (p.grav) p.vel.y -= p.grav * dt; if (p.drag) p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt)); }
      const k = p.t / p.life;
      const s = p.size * (1 + (p.grow || 0) * k);
      this.aPos.setXYZ(n, p.pos.x, p.pos.y, p.pos.z);
      this.aSize.setXY(n, s * (p.aspect || this.aspect || 1), s);
      this.aFrame.setX(n, p.frame != null ? p.frame : Math.min(this.frames - 1, Math.floor(k * this.frames * (p.loops || 1)) % this.frames));
      this.aRot.setX(n, (p.rot || 0) + (p.spin || 0) * p.t);
      const a = p.fade === false ? 1 : (p.fadeIn ? Math.min(1, k / p.fadeIn) : 1) * (k > (p.fadeStart ?? 0.6) ? 1 - (k - (p.fadeStart ?? 0.6)) / (1 - (p.fadeStart ?? 0.6)) : 1);
      const c = p.color || [1, 1, 1];
      this.aColor.setXYZW(n, c[0], c[1], c[2], (p.alpha ?? 1) * a);
      if (p.axis) this.aAxis.setXYZ(n, p.axis.x, p.axis.y, p.axis.z); else this.aAxis.setXYZ(n, 0, 0, 0);
      L[n] = p; n++;
    }
    L.length = n;
    this.geo.instanceCount = n;
    for (const a of [this.aPos, this.aSize, this.aFrame, this.aRot, this.aColor, this.aAxis]) {
      a.clearUpdateRanges(); if (n) { a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    }
  }
  clear() { this.list.length = 0; this.geo.instanceCount = 0; }
  dispose(scene) { scene.remove(this.mesh); this.geo.dispose(); if (this.ownsTexture) this.mat.uniforms.map.value.dispose(); this.mat.dispose(); }
}

// procedural textures for effects that have no original sprite (railgun, isida, smoke, sparks)
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const PROC = {
  glow: () => canvasTex(64, 64, (x, w, h) => { const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.65)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, w, h); }),
  smoke: () => canvasTex(128, 128, (x) => {
    for (let i = 0; i < 26; i++) { const r = 14 + Math.random() * 26, cx = 64 + (Math.random() - 0.5) * 50, cy = 64 + (Math.random() - 0.5) * 50; const g = x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); }
  }),
  beam: () => canvasTex(16, 64, (x, w, h) => { const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, w, h); }),
  spark: () => canvasTex(32, 8, (x, w, h) => { const g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.7, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0.2)'); x.fillStyle = g; x.fillRect(0, 2, w, 4); }),
  ring: () => canvasTex(64, 64, (x) => { x.strokeStyle = 'rgba(255,255,255,1)'; x.lineWidth = 5; x.beginPath(); x.arc(32, 32, 26, 0, 7); x.stroke(); }),
  // small jagged fragment (debris of a hit / destroyed tank)
  chunk: () => canvasTex(32, 32, (x) => { x.fillStyle = '#fff'; x.beginPath(); x.moveTo(6, 4); x.lineTo(27, 9); x.lineTo(24, 27); x.lineTo(9, 24); x.lineTo(3, 14); x.closePath(); x.fill(); }),
  scorch: () => canvasTex(64, 64, (x) => { const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(10,8,6,0.9)'); g.addColorStop(0.6, 'rgba(20,16,12,0.5)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); }),
};

// built-in effect pack (one fetch per session)
let packP = null, PACK = {};
export function loadFxPack() {
  if (!packP) packP = fetch('assets/fx/pack.json', { cache: 'no-store' }).then(r => (r.ok ? r.json() : { fx: {} })).then(j => { PACK = j.fx || {}; return PACK; }).catch(() => PACK);
  return packP;
}
export function fxPack() { return PACK; }
const _imgs = new Map();
function loadRaw(url) {
  if (!_imgs.has(url)) _imgs.set(url, new Promise((res, rej) => { const im = new Image(); im.decoding = 'async'; im.onload = () => res(im); im.onerror = () => rej(new Error('fx ' + url)); im.src = url; }));
  return _imgs.get(url);
}

export class FX {
  constructor(scene, manifest, quality) {
    this.scene = scene; this.man = manifest; this.quality = quality;
    this.batches = new Map();
    this.lights = [];
    this.decals = [];
    this.lit = quality !== 'classic';
    if (this.lit) this.ensureLights();
    this.extra = [];
    this.flames = new Map();
    this.rail = new RailFX(this); this.scene.userData.railFX = this;
    this.density = 1; this.decalsOn = true;
    this.packReady = loadFxPack();
  }
  // 'pack:<id>' when the built-in pack has it, else the fallback (an orig/ path or proc:)
  pick(id, fallback) { return PACK[id] ? 'pack:' + id : fallback; }
  has(id) { return !!PACK[id]; }
  info(id) { return PACK[id] || null; }
  ensureLights() {
    if (this.lights.length) return;
    for (let i = 0; i < 12; i++) { const l = new THREE.PointLight(0xffaa66, 0, 12, 2); l.userData = { t: 0, life: 0, i0: 0 }; this.scene.add(l); this.lights.push(l); }
  }
  // T-059: gLit can be toggled in battle; create/zero the pool without rebuilding the battle.
  setLit(lit) {
    this.lit = !!lit;
    if (this.lit) { this.ensureLights(); return; }
    for (const l of this.lights) { l.intensity = 0; l.userData.t = l.userData.life; l.userData.owner = null; l.userData.fresh = false; }
  }
  configure(g) {
    this.dynLights = !!g.gDynLights; this.density = { low: 0.45, medium: 0.75, high: 1 }[g.gFx] ?? 1; this.decalsOn = g.gDecals !== false;
    if (!this.dynLights) for (const l of this.lights) {
      l.intensity = 0; l.userData.t = l.userData.life; l.userData.owner = null; l.userData.fresh = false;
    }
  }
  // original sprite strip: path relative to orig/
  async preload(paths, normalBlendPaths = []) {
    await this.packReady;
    // Blend mode is part of the batch key. Warm the actual variant in place,
    // not an unused additive duplicate of an alpha-blended sheet.
    await Promise.all(paths.filter(Boolean).map(p => this.sheet(p, !normalBlendPaths.includes(p)).ready));
  }
  sheet(path, additive = true) {
    const key = path + (additive ? '+' : '');
    let b = this.batches.get(key);
    if (b) return b;
    let tex, ready;
    if (path.startsWith('proc:')) { tex = PROC[path.slice(5)](); ready = Promise.resolve(); b = new Batch(this.scene, tex, 1, additive); }
    else if (path.startsWith('pack:')) {
      const id = path.slice(5), e = PACK[id];
      const vertical = /^isida\/(?:heal|damage)_shaft(?:\/m[0-3])?$/.test(id);
      tex = new THREE.Texture(); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      tex.wrapS = e && e.wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = vertical && e?.wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      b = new Batch(this.scene, tex, 1, additive);
      if (e) { b.setFrames(e.frames, e.cols, e.rows); b.aspect = e.aspect; b.fps = e.fps; }
      if (vertical && e?.wrap) b.mat.uniforms.uAxisVAspect.value = e.aspect || 1;
      ready = e ? loadRaw('assets/fx/' + e.file).then(im => { tex.image = im; tex.needsUpdate = true; }).catch(err => console.warn(err.message)) : Promise.resolve();
    }
    else {
      tex = getTexture(path, { repeat: false });
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      b = new Batch(this.scene, tex, 1, additive);
      // These originals are whole images, including the wide Smoky muzzle and
      // Ricochet trail. Imported frame counts / width-to-height guesses split them.
      const single = /^fx\/(?:(?:smoky|thunder|shaft|twins|ricochet)\/m[0-3]\/shot|ricochet\/m[0-3]\/fade)\.png$/.test(path);
      ready = getImage(path).then(im => {
        const frames = single ? 1 : Math.max(1, Math.round(im.width / im.height));
        b.setFrames(frames); b.aspect = im.width / (frames * im.height);
      }).catch(() => {});
    }
    b.ready = ready;
    b.ownsTexture = path.startsWith('proc:') || path.startsWith('pack:');
    this.batches.set(key, b);
    return b;
  }
  fx(weapon, mod, name) { return 'fx/' + weapon + '/m' + mod + '/' + name + '.png'; }
  spawn(path, p, additive = true) {
    // «Эффекты: низкие/средние» thin out the secondary particles (smoke, sparks, fragments)
    if (this.density < 1 && (path === 'proc:smoke' || path === 'proc:spark' || path === 'proc:chunk') && Math.random() > this.density) return p;
    const b = this.sheet(path, additive);
    p.t = 0; p.pos = p.pos.clone(); if (p.vel) p.vel = p.vel.clone(); if (p.axis) p.axis = p.axis.clone();
    b.add(p);
    if (p.lightGroup && this.lit && p.t < p.life) {
      let group = this.flames.get(p.lightGroup);
      if (!group) { group = { particles: [], owners: [{}, {}], color: null }; this.flames.set(p.lightGroup, group); }
      if (!group.color && p.lightColor != null) group.color = new THREE.Color(p.lightColor);
      group.particles.push(p);
    }
    return p;
  }
  // short light burst; with owner the same light is reused every call (continuous sources: flamethrower, isida)
  flash(pos, color = 0xffaa55, intensity = 30, life = 0.12, dist = 14, owner = null) {
    if (!this.lit || this.dynLights === false || !this.lights.length) return;
    let l = owner ? this.lights.find(x => x.userData.owner === owner && x.userData.t < x.userData.life) : null;
    if (!l) l = this.lights.find(x => x.userData.t >= x.userData.life) || this.lights.reduce((a, b) => (a.userData.t / a.userData.life > b.userData.t / b.userData.life ? a : b));
    l.position.copy(pos); l.color.set(color); l.distance = dist; l.userData.t = 0; l.userData.life = life; l.userData.i0 = intensity; l.intensity = intensity; l.userData.owner = owner; l.userData.fresh = true;
    return l;
  }
  releaseLight(owner) {
    if (!owner) return;
    for (const l of this.lights) if (l.userData.owner === owner) {
      l.intensity = 0; l.userData.t = l.userData.life; l.userData.owner = null; l.userData.fresh = false;
    }
  }
  // v4: a material like the scorch decals' (shader warm-up)
  decalMaterial() { const tex = this._scorchTex || (this._scorchTex = PROC.scorch()); return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, opacity: 0.85 }); }
  markTex(id) {
    if (!id || !PACK[id]) return this._scorchTex || (this._scorchTex = PROC.scorch());
    this._marks = this._marks || {};
    if (!this._marks[id]) { const t = new THREE.Texture(); t.colorSpace = THREE.SRGBColorSpace; loadRaw('assets/fx/' + PACK[id].file).then(im => { t.image = im; t.needsUpdate = true; }).catch(() => {}); this._marks[id] = t; }
    return this._marks[id];
  }
  // scorch mark on a surface; meshes are pooled (no allocations / shader churn per shot)
  scorch(pos, normal, size = 2, mark = null) {
    if (this.decalsOn === false || !pos || !normal || normal.lengthSq() < 1e-8) return;
    normal = normal.clone().normalize();
    if (!this._decalGeo) this._decalGeo = new THREE.PlaneGeometry(1, 1);
    let d = this.decals.length >= 40 ? this.decals.shift() : (this._decalPool && this._decalPool.pop());
    if (!d) {
      const m = new THREE.Mesh(this._decalGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, opacity: 0.85 }));
      m.userData.noAO = true; m.castShadow = m.receiveShadow = false; m.matrixAutoUpdate = false;
      d = { m, t: 0, life: 18 }; this.scene.add(m);
    }
    const m = d.m, tex = this.markTex(mark);
    if (m.material.map !== tex) { m.material.map = tex; m.material.needsUpdate = true; }
    m.material.opacity = mark ? 0.95 : 0.85;
    m.visible = true; m.scale.set(size, size, 1);
    m.position.copy(pos).addScaledVector(normal, 0.03);
    // The pooled decal has matrixAutoUpdate=false; lookAt() would use its stale
    // matrixWorld and could tilt the decal off the surface. Build the orientation
    // directly from the surface normal (plane's +Z), then spin around that normal.
    m.quaternion.setFromUnitVectors(ZAXIS, normal);
    m.rotateZ(Math.random() * 6.28);
    m.updateMatrix();
    d.t = 0; d.base = m.material.opacity; this.decals.push(d);
  }
  // a shell / beam lands on a tank: hot metal sparks, a white-hot core and dark fragments (k = damage / max HP)
  tankHit(point, dir, k = 0.2) {
    const n = _n.copy(dir || UPV).negate(); if (n.lengthSq() < 1e-6) n.copy(UPV); n.normalize();
    const big = Math.min(1, k * 3);
    const cnt = Math.round(8 + big * 14);
    for (let i = 0; i < cnt; i++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().addScaledVector(n, 1.2).normalize().multiplyScalar(rand(6, 17));
      this.spawn('proc:spark', { pos: point, vel: v, size: 0.06, axis: v.clone().multiplyScalar(0.035), grav: 16, life: rand(0.18, 0.5), color: [3.2, 2.3, 1.2], update: (p) => p.axis.copy(p.vel).multiplyScalar(0.035) });
    }
    this.spawn('proc:glow', { pos: point.clone().addScaledVector(n, 0.15), size: 1.1 + big * 2.2, life: 0.11, color: [2.4, 2.0, 1.4] });
    const deb = Math.round(3 + big * 7);
    for (let i = 0; i < deb; i++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(-0.2, 1), rand(-1, 1)).normalize().multiplyScalar(rand(3, 8)).addScaledVector(n, 2.5);
      this.spawn('proc:chunk', { pos: point, vel: v, size: rand(0.07, 0.16), grav: 18, rot: rand(0, 6.3), spin: rand(-14, 14), life: rand(0.5, 1.0), color: [0.2, 0.19, 0.17], alpha: 1, fadeStart: 0.75 }, false);
    }
  }
  // gun smoke drifting from the muzzle (cannons / Shaft)
  muzzleSmoke(pos, dir, k = 1) {
    const n = Math.round(3 + k * 3);
    for (let i = 0; i < n; i++) {
      const v = dir.clone().multiplyScalar(rand(1.2, 4.5) * k).add(new THREE.Vector3(rand(-0.4, 0.4), rand(0.3, 1.0), rand(-0.4, 0.4)));
      this.spawn('proc:smoke', { pos: pos.clone().addScaledVector(dir, rand(0.2, 1.1)), vel: v, size: rand(0.55, 0.95) * k, grow: 2.4, life: rand(0.8, 1.5), rot: rand(0, 6), spin: rand(-0.6, 0.6), color: [0.55, 0.53, 0.5], alpha: 0.32, drag: 2.4, fadeStart: 0.1 }, false);
    }
  }
  // generic explosion (tank destroyed)
  bigExplosion(pos, ground = null) {
    if (PACK['tank/explosion']) {
      this.spawn('pack:tank/explosion', { pos: pos.clone().add(new THREE.Vector3(0, 1.4, 0)), size: 10, life: 32 / 30, fade: false, rot: rand(0, 6.28) });
      this.spawn('pack:tank/explosion', { pos: pos.clone().add(new THREE.Vector3(rand(-0.8, 0.8), 2.2, rand(-0.8, 0.8))), size: 7, life: 1.2, fadeStart: 0.8, rot: rand(0, 6.28) });
      if (PACK['tank/shockwave']) this.spawn('pack:tank/shockwave', { pos: pos.clone().add(new THREE.Vector3(0, 0.6, 0)), size: 12, grow: 0.5, life: 16 / 30, fade: false });
      if (PACK['tank/smoke']) for (let i = 0; i < 10; i++) this.spawn('pack:tank/smoke', { pos: pos.clone().add(new THREE.Vector3(rand(-1.2, 1.2), rand(0.8, 2), rand(-1.2, 1.2))), vel: new THREE.Vector3(rand(-1, 1), rand(1.2, 3), rand(-1, 1)), size: rand(3, 4.5), grow: 0.9, life: rand(1.6, 2.6), rot: rand(0, 6), spin: rand(-0.4, 0.4), color: [0.5, 0.48, 0.45], alpha: 0.85, drag: 0.9, fadeStart: 0.4 }, false);
    } else {
      this.spawn('fx/thunder/m0/explosion.png', { pos: pos.clone().add(new THREE.Vector3(0, 1, 0)), size: 9, life: 1.1, fadeStart: 0.75 });
      this.spawn('fx/smoky/m0/explosion.png', { pos: pos.clone().add(new THREE.Vector3(0.6, 1.6, 0.4)), size: 6, life: 0.8 });
    }
    for (let i = 0; i < 14; i++) {
      this.spawn('proc:smoke', { pos: pos.clone().add(new THREE.Vector3(rand(-1, 1), rand(0.5, 1.5), rand(-1, 1))), vel: new THREE.Vector3(rand(-1.5, 1.5), rand(1.5, 4), rand(-1.5, 1.5)), size: rand(2.5, 4), grow: 1.5, life: rand(2, 3.5), rot: rand(0, 6), spin: rand(-0.5, 0.5), color: [0.12, 0.11, 0.1], alpha: 0.8, drag: 0.8, fadeStart: 0.3 }, false);
    }
    for (let i = 0; i < 18; i++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(0.4, 1.4), rand(-1, 1)).normalize().multiplyScalar(rand(8, 18));
      this.spawn('proc:spark', { pos: pos.clone().add(new THREE.Vector3(0, 1, 0)), vel: v, size: 0.12, axis: v.clone().multiplyScalar(0.05), grav: 14, life: rand(0.5, 1.0), color: [3, 1.6, 0.6], update: (p) => p.axis.copy(p.vel).multiplyScalar(0.05) });
    }
    for (let i = 0; i < 16; i++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(0.5, 1.6), rand(-1, 1)).normalize().multiplyScalar(rand(5, 13));
      this.spawn('proc:chunk', { pos: pos.clone().add(new THREE.Vector3(0, 0.8, 0)), vel: v, size: rand(0.12, 0.34), grav: 16, rot: rand(0, 6.3), spin: rand(-10, 10), life: rand(1.0, 1.8), color: [0.12, 0.11, 0.1], alpha: 1, fadeStart: 0.8 }, false);
    }
    this.flash(pos.clone().add(new THREE.Vector3(0, 2, 0)), 0xff8833, 160, 0.7, 34);
    // Only a real static surface gets a decal; a tank in the air must not leave a floating mark.
    if (this.decalsOn !== false && ground && ground.point && ground.normal && ground.normal.lengthSq() > 1e-8) {
      this.scorch(ground.point, ground.normal, 3.8, PACK['smoky/mark'] ? 'smoky/mark' : null);
    }
  }
  // track dust behind a moving tank (pack 'dust'); k = 0..1 by speed
  dust(pos, k = 1, color = [0.62, 0.56, 0.47]) {
    if (!PACK.dust || this.density < 0.5 && Math.random() > this.density) return;
    this.spawn('pack:dust', { pos, vel: new THREE.Vector3(rand(-0.4, 0.4), rand(0.3, 0.9), rand(-0.4, 0.4)), size: rand(0.7, 1.1) * (0.6 + k * 0.6), grow: 1.6, life: rand(0.7, 1.2), rot: rand(0, 6), spin: rand(-0.6, 0.6), color, alpha: 0.32 * k, drag: 1.5, fadeStart: 0.2 }, false);
  }
  update(dt) {
    this.rail.update(dt);
    for (const b of this.batches.values()) b.update(dt);
    // Two centroids per flame stream share the existing twelve-light pool. No light
    // per particle, and the stream continues illuminating after the trigger is released.
    for (const [key, group] of this.flames) {
      group.particles = group.particles.filter(p => p.t < p.life);
      if (!group.particles.length) { this.flames.delete(key); continue; }
      for (let band = 0; band < 2; band++) {
        const center = new THREE.Vector3(); let weight = 0;
        for (const p of group.particles) {
          const age = p.t / p.life; if ((age < .45 ? 0 : 1) !== band) continue;
          const w = Math.min(1, (1 - age) / .4); center.addScaledVector(p.pos, w); weight += w;
        }
        if (weight > .01) {
          const color = group.color ? group.color.clone().multiplyScalar(band ? 1.12 : 1) : new THREE.Color(band ? 0xffa044 : 0xff7424);
          this.flash(center.divideScalar(weight), color,
            (band ? 130 : 160) * Math.min(1, weight / 8), .12, 12, group.owners[band]);
        }
      }
    }
    for (const l of this.lights) {
      const u = l.userData; if (!this.lit || this.dynLights === false || u.t >= u.life) { l.intensity = 0; u.owner = null; continue; }
      if (u.fresh) { u.fresh = false; continue; }
      u.t += dt; const k = Math.max(0, 1 - u.t / u.life);
      // v7: continuous sources (owner) hold full power until refreshed; bursts fade with an ease-out (brighter peak)
      l.intensity = u.i0 * (u.owner ? Math.min(1, k * 2.5) : k * k * (3 - 2 * k));
      if (u.t >= u.life) u.owner = null;
    }
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i]; d.t += dt;
      if (d.t > d.life) { d.m.visible = false; this.decals.splice(i, 1); (this._decalPool || (this._decalPool = [])).push(d); }
      else if (d.t > d.life - 3) d.m.material.opacity = (d.base || 0.85) * (d.life - d.t) / 3;
    }
    for (let i = this.extra.length - 1; i >= 0; i--) { const e = this.extra[i]; if (e.update(dt) === false) { e.dispose && e.dispose(); this.extra.splice(i, 1); } }
  }
  clear() {
    this.rail.clear();
    for (const b of this.batches.values()) b.clear();
    this.flames.clear(); for (const e of this.extra) e.dispose?.(); this.extra.length = 0;
    for (const l of this.lights) { l.intensity = 0; l.userData.t = l.userData.life; l.userData.owner = null; }
    // Decals used to survive round restarts and pile up; hide them and return them to the pool.
    for (const d of this.decals) { d.m.visible = false; (this._decalPool || (this._decalPool = [])).push(d); }
    this.decals.length = 0;
  }
  dispose() {
    this.clear();
    if (this.scene.userData.railFX === this) delete this.scene.userData.railFX;
    for (const b of this.batches.values()) b.dispose(this.scene);
    for (const l of this.lights) this.scene.remove(l);
    for (const d of [...this.decals, ...(this._decalPool || [])]) { this.scene.remove(d.m); d.m.material.dispose(); }
    this.decals.length = 0; this._decalPool = [];
    this.batches.clear();
    this._decalGeo?.dispose(); this._scorchTex?.dispose();
    for (const texture of Object.values(this._marks || {})) texture.dispose();
  }
}
