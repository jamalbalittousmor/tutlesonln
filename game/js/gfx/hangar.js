// Garage 3D view: the player's tank on a turntable in front of an original 2011 hangar (Buildings v1 «Hangar 1»),
// concrete apron, containers and crates from the original prop libraries, standard sky. The tank turns, the camera stays.
import * as THREE from 'three';
import { getManifest, getTexture, getJSON } from '../core/assets.js';
import { loadTankPart, loadPropMesh } from './models.js';
import { composeSkin, tankMaterial } from './tankskin.js';
import { makeSky, SkyBox } from './sky.js';
import { propMaterial, repairPropNormals } from './mapbuild.js';
import { toMatrix, damp, clamp } from '../core/util.js';

// repeated copy of a cached texture (the cached instance is shared with the maps and must keep its own repeat)
function texRep(path, rx, ry) {
  const base = getTexture(path); const t = base.clone();
  t.userData = { own: true }; // freed with the garage scene
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.anisotropy = 8;
  let disposed = false;
  t.addEventListener('dispose', () => { disposed = true; });
  if (base.image) t.needsUpdate = true; else base.userData.ready.then(() => { if (!disposed) t.needsUpdate = true; });
  return t;
}

// Props/ground own their geometry and materials; only cloned ground textures are owned.
// makeSky returns uncached textures too, even before a SkyBox has taken ownership.
function disposeObject(group, sky = false) {
  group.traverse(o => {
    if (o.geometry && !o.userData.sharedGeo) o.geometry.dispose();
    if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (m.map && (sky || m.map.userData.own)) m.map.dispose();
      m.dispose();
    }
    if (o.isLight && o.shadow) o.shadow.dispose();
  });
  group.clear();
}

export function paintFileOf(man, id) {
  const p = man.paints.find(x => x.id === id) || man.holidayPaints.find(x => x.id === id) || man.paints[0];
  return p.file;
}
export function partMetaOf(man, L) {
  const hm = man.hulls.find(h => h.id === L.hull).mods[L.hullMod | 0];
  const special = L.skin ? man.specialTurrets.find(s => s.id === L.skin) : null;
  const tm = special || man.turrets.find(t => t.id === L.turret).mods[L.turretMod | 0];
  return { hm, tm };
}

// hull + turret meshes for a loadout {hull, hullMod, turret, turretMod, paint, skin}; geometry/skins are cached & shared
export async function buildTankModel(man, L, quality, parts = { hull: true, turret: true }) {
  return tankModel(man, L, quality, parts, () => true);
}
async function tankModel(man, L, quality, parts, current) {
  const { hm, tm } = partMetaOf(man, L);
  const paint = paintFileOf(man, L.paint || 'colormap');
  const g = new THREE.Group();
  const res = { group: g, hull: null, turret: null, hp: null, tp: null };
  const jobs = [];
  let hull, turret, mount;
  // Load only shared assets in parallel. A failed/cancelled sibling must never leave
  // an orphan material behind (Promise.all can reject before the other job finishes).
  if (parts.hull) jobs.push(Promise.all([loadTankPart(hm.model, 'hull'), composeSkin(hm.lightmap, hm.details, paint)]).then(v => { hull = v; }));
  if (parts.turret) jobs.push(Promise.all([loadTankPart(tm.model, 'turret'), composeSkin(tm.lightmap, tm.details, paint)]).then(v => { turret = v; }));
  if (parts.turret && !parts.hull) jobs.push(loadTankPart(hm.model, 'hull').then(hp => { mount = hp.mount; }));
  try { await Promise.all(jobs); }
  catch (e) { if (!current()) return null; throw e; }
  if (!current()) return null;
  try {
    if (hull) { res.hp = hull[0]; res.hull = new THREE.Mesh(res.hp.geometry, tankMaterial(hull[1], quality)); }
    if (turret) { res.tp = turret[0]; res.turret = new THREE.Mesh(res.tp.geometry, tankMaterial(turret[1], quality)); }
    if (mount) res.hpMount = mount;
  } catch (e) { disposeModel(res); throw e; }
  for (const m of [res.hull, res.turret]) if (m) { m.castShadow = true; m.receiveShadow = true; g.add(m); }
  if (res.turret && res.hp) res.turret.position.copy(res.hp.mount);
  return res;
}
export function disposeModel(res) {
  if (!res) return;
  for (const m of [res.hull, res.turret]) if (m) m.material.dispose(); // geometry + skin textures are cached
}

let libs = null;
async function propObject(libName, group, name, quality, current) {
  libs = libs || await getJSON('lib/libs.json');
  if (!current()) return null;
  const lib = libs[libName]; if (!lib) throw new Error('lib ' + libName);
  const t = lib.groups[group] && lib.groups[group][name]; if (!t || !t.mesh) throw new Error('prop ' + name);
  const parts = await loadPropMesh(lib.dir, t.mesh, t.mats);
  if (!current()) return null;
  const M = toMatrix(0, 0, 0, 0, 0, 0, new THREE.Matrix4());
  const g = new THREE.Group();
  try {
    for (const p of parts) {
      const geo = new THREE.BufferGeometry();
      // Attach immediately so the error path also owns partially built props.
      const mesh = new THREE.Mesh(geo, []); g.add(mesh);
      geo.setAttribute('position', new THREE.BufferAttribute(p.pos.slice(), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(p.nrm.slice(), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(p.uv.slice(), 2));
      repairPropNormals(geo.attributes.position.array, geo.attributes.normal.array);
      geo.applyMatrix4(M);
      const transparent = p.transparency > 0.05;
      const mat = propMaterial(p.tex, p.color, quality, {specularLevel:p.specularLevel, openShadow:p.openShadow, transparent, opacity:1-p.transparency});
      mesh.material = mat; mesh.castShadow = !transparent; mesh.receiveShadow = true;
    }
  } catch (e) { disposeObject(g); throw e; }
  return g;
}

// static composition (metres, game axes: -Z = away from the camera)
const LAYOUT = [
  // [lib, group, prop, x, y, z, yawDeg] — a corner of a 2011 base: concrete fence, sheds, container, crates, towers
  ['Elements v1', 'Walls', 'Wall 2', -32.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', -27.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', -22.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 2', -17.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', -12.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', -7.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 2', -2.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', 2.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', 7.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 2', 12.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', 17.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', 22.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 2', 27.5, 0, -12, 0],
  ['Elements v1', 'Walls', 'Wall 1', 32.5, 0, -12, 0],
  ['Buildings v1', 'Unbroken houses', 'Hangar 1', -13.5, 0, -5, 68],
  ['Buildings v1', 'Unbroken houses', 'Container', 14.5, 0, -6.5, -18],
  ['Elements v1', 'Stuffs', 'Billboard', 10.5, 0, -12.9, 0],
  ['Elements v1', 'Stuffs', 'Chest01', 14, 0, 4, 30],
  ['Elements v1', 'Stuffs', 'Blocks', -13, 0, 9, 75],
  ['Buildings v1', 'Unbroken houses', 'Watch Tower', 21, 0, -19, 0],
  ['Buildings v1', 'Unbroken houses', 'Steel tower', -24, 0, -26, 0],
];

export class Hangar {
  // draws with the app's single WebGL renderer (one context for the whole game: some drivers and software
  // rasterizers reset the GPU when a page keeps two WebGL contexts busy); input comes from the host element
  constructor(R, host) {
    this.R = R; this.r = R.r; this.host = host;
    this.skyBox = null; this.safeSky = false;
    this.scene = new THREE.Scene();
    this.cam = new THREE.PerspectiveCamera(34, 16 / 9, 0.2, 6000);
    this.turn = new THREE.Group(); this.scene.add(this.turn); // turntable
    this.yaw = -0.75; this.yawVel = 0; this.auto = true; this.drag = null; this.zoom = 1;
    this.model = null; this.modelKey = ''; this.loading = null;
    this.ready = false; this.quality = 'high'; this.disposed = false;
    this._initGeneration = 0; this._tankGeneration = 0;
    this.layout = LAYOUT;
    this.bindInput();
  }
  bindInput() {
    const c = this.host; this._ls = [];
    const on = (type, fn, opt) => { c.addEventListener(type, fn, opt); this._ls.push([type, fn, opt]); };
    on('pointerdown', (e) => { if (e.button !== 0 || !this.ready) return; this.drag = { x: e.clientX, t: performance.now() }; this.auto = false; try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } c.style.cursor = 'grabbing'; });
    on('pointermove', (e) => {
      if (!this.drag) return;
      const dx = e.clientX - this.drag.x; this.drag.x = e.clientX;
      const now = performance.now(); const dt = Math.max(1, now - this.drag.t) / 1000; this.drag.t = now;
      this.yaw += dx * 0.01; this.yawVel = clamp(dx * 0.01 / dt, -6, 6);
    });
    const up = () => { if (!this.drag) return; this.drag = null; c.style.cursor = 'grab'; this.autoAt = performance.now() + 6000; };
    on('pointerup', up); on('pointercancel', up);
    on('wheel', (e) => { e.preventDefault(); this.zoom = clamp(this.zoom * (e.deltaY > 0 ? 1.08 : 0.93), 0.7, 1.45); }, { passive: false });
    on('dblclick', () => { this.zoom = 1; this.auto = true; });
    c.style.cursor = 'grab';
  }
  // after a GPU reset three.js re-uploads textures and geometry by itself; the environment map is re-captured here.
  // Some software rasterizers keep losing the context while the sky is drawn: after a second loss within 30 s
  // the garage runs without the sky (plain horizon colour) instead of looping
  contextRestored() {
    if (this.disposed) return;
    try {
      if (!this.safeSky && this.R.recentLosses() >= 2) {
        this.safeSky = true;
        if (this.skyBox) { this.skyBox.setVisible(false); this.scene.environment = null; }
        console.warn('Гараж: небо отключено после сбоя видеодрайвера');
      } else if (this.skyBox && !this.safeSky) this.skyBox.bakeEnv();
    } catch (e) { console.warn(e); }
  }
  async init(quality) {
    if (this.disposed) return;
    const generation = ++this._initGeneration;
    const current = () => !this.disposed && generation === this._initGeneration;
    ++this._tankGeneration;
    this.ready = false; this.modelKey = '';
    if (generation > 1) { clearScene(this); this.scene.add(this.turn); }
    this.quality = quality;
    const lit = quality !== 'classic';
    this.scene.userData.exposure = lit ? 1.18 : 1; // applied by Renderer.render for this scene
    const shadows = lit && this.r.shadowMap.enabled;
    const man = getManifest();
    const scene = this.scene;
    // sky (standard sky of the 2011 maps)
    const skyMeta = man.skies.find(s => s.id === 'sky0') || man.skies[0];
    let info = null;
    try {
      info = await makeSky(skyMeta.file);
      if (!current()) { disposeObject(info.group, true); return; }
      if (this.skyBox) this.skyBox.dispose();
      this.skyBox = new SkyBox(this.r, info, { env: lit && !this.safeSky });
      this.skyBox.attach(scene, { envIntensity: 0.8, show: !this.safeSky });
    } catch (e) {
      if (!current()) return;
      if (this.skyBox) { this.skyBox.dispose(); this.skyBox = null; }
      else if (info) disposeObject(info.group, true);
      scene.environment = null;
      console.warn('garage sky', e); scene.background = new THREE.Color(0x9fb8c8);
    }
    // light
    const sd = info ? info.sunAzimuthDir.clone() : new THREE.Vector3(0.5, 0, 0.8);
    sd.y = 0; sd.normalize();
    // keep the sun in front-left of the camera so the tank is lit from the viewer's side
    const sun = this.sun = new THREE.DirectionalLight(0xfff4e2, lit ? 2.4 : 1.5);
    sun.position.set(-14, 22, 16); sun.target.position.set(0, 0, -2);
    if (shadows) {
      const ms = Math.min(2048, this.R.q.shadows || 2048);
      sun.castShadow = true; sun.shadow.mapSize.set(ms, ms);
      Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 17, bottom: -17, near: 1, far: 80 });
      sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
    }
    scene.add(sun, sun.target);
    const hz = info ? info.horizon : new THREE.Color(0xb0c0d0), gr = info ? info.ground : new THREE.Color(0x605a50);
    scene.add(new THREE.HemisphereLight(hz, gr, lit ? 0.45 : 1.3));
    if (!lit) scene.add(new THREE.AmbientLight(0xffffff, 0.2));
    // ground: grass field + concrete apron
    const mkGround = (file, w, d, rep, y, x = 0, z = 0) => {
      const tex = texRep(file, w / rep, d / rep);
      const mat = lit ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 }) : new THREE.MeshLambertMaterial({ map: tex });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); m.receiveShadow = true;
      scene.add(m); return m;
    };
    mkGround('lib/landscape/grass.jpg', 1200, 1200, 5, -0.02);
    mkGround('lib/landscape/concrete_1.jpg', 64, 40, 4, 0, 0, 4);
    // turntable platform
    const plat = new THREE.Group();
    const ptex = texRep('lib/landscape/concrete_4.jpg', 2, 2);
    const pm = lit ? new THREE.MeshStandardMaterial({ map: ptex, color: 0xb4b8ae, roughness: 0.75, metalness: 0.2 }) : new THREE.MeshLambertMaterial({ map: ptex, color: 0x9a9f96 });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.85, 0.12, 64), pm); disc.position.y = 0.06; disc.receiveShadow = true; disc.castShadow = true;
    const ringM = lit ? new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.5, metalness: 0.6 }) : new THREE.MeshLambertMaterial({ color: 0xc9a227 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.78, 0.05, 6, 96), ringM); ring.rotation.x = Math.PI / 2; ring.position.y = 0.12;
    plat.add(disc, ring); this.turn.add(plat); this.platform = plat;
    // props
    await Promise.all(this.layout.map(async ([lib, grp, name, x, y, z, yaw]) => {
      try {
        const o = await propObject(lib, grp, name, quality, current);
        if (!current()) { if (o) disposeObject(o); return; }
        o.position.set(x, y, z); o.rotation.y = yaw * Math.PI / 180;
        scene.add(o);
        o.userData.prop = name;
      } catch (e) { if (current()) console.warn('garage prop', name, e.message); }
    }));
    if (!current()) return;
    this.ready = true;
  }
  // show a loadout on the turntable (keeps the old model until the new one is ready)
  async setTank(man, L) {
    if (this.disposed) return;
    const key = [L.hull, L.hullMod, L.skin || L.turret, L.turretMod, L.paint].join('|');
    if (key === this.modelKey) return;
    this.modelKey = key;
    const generation = ++this._tankGeneration;
    const current = () => !this.disposed && generation === this._tankGeneration;
    let res;
    try { res = await tankModel(man, L, this.quality, { hull: true, turret: true }, current); }
    catch (e) { if (!current()) return; this.modelKey = ''; throw e; }
    if (!current()) { disposeModel(res); return; }
    const g = res.group;
    // stand on the platform, centred
    const bb = res.hp.bbox; const cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
    g.position.set(-cx, 0.12 - bb.min.y, -cz);
    if (this.model) { this.turn.remove(this.model.group); disposeModel(this.model); }
    this.model = res; this.turn.add(g);
    this.tankH = (bb.max.y - bb.min.y) + (res.tp ? res.tp.bbox.max.y - res.tp.bbox.min.y : 0);
    this.tankL = Math.max(bb.max.z - bb.min.z, bb.max.x - bb.min.x);
  }
  resize() {
    const cv = this.R.canvas, w = cv.clientWidth | 0, h = cv.clientHeight | 0;
    if (!w || !h) return false;
    if (w !== this._w || h !== this._h) { this._w = w; this._h = h; this.cam.aspect = w / h; this.cam.updateProjectionMatrix(); }
    return true;
  }
  frame(dt) {
    if (!this.ready || this.disposed || !this.resize()) return;
    if (this.auto) this.yaw += dt * 0.32;
    else if (!this.drag) { this.yaw += this.yawVel * dt; this.yawVel = damp(this.yawVel, 0, 3, dt); if (this.autoAt && performance.now() > this.autoAt) { this.auto = true; this.autoAt = 0; } }
    this.turn.rotation.y = this.yaw;
    // camera: fixed composition, distance fits the tank length into the view
    const D = (this.tankL || 7) * 1.15, tv = Math.tan(this.cam.fov * Math.PI / 360), th = tv * this.cam.aspect;
    // the tank sits between the side panels of the hangar screen: fit it into ~44% of the width
    const d = Math.max(D / (2 * 0.44 * th), 3.0 / (2 * 0.4 * tv)) * this.zoom;
    const tgt = new THREE.Vector3(0, 1.45, -0.6);
    this.cam.position.set(tgt.x + d * 0.17, tgt.y + d * 0.19, tgt.z + d * 0.967);
    this.cam.lookAt(tgt);
    if (this.camOverride) { const o = this.camOverride; this.cam.position.set(o[0], o[1], o[2]); this.cam.lookAt(o[3], o[4], o[5]); }
    if (this.skyBox) this.skyBox.follow(this.cam);
    this.R.render(this.scene, this.cam);
  }
  // frees the garage scene (the renderer is shared and stays); cached tank/prop textures stay in the asset cache
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.ready = false;
    ++this._initGeneration; ++this._tankGeneration;
    for (const [type, fn, opt] of this._ls || []) this.host.removeEventListener(type, fn, opt);
    this._ls = [];
    clearScene(this);
  }
}

function clearScene(h) {
  h.R?.releaseScene?.(h.scene);
  if (h.model) { h.turn.remove(h.model.group); disposeModel(h.model); h.model = null; }
  if (h.skyBox) { h.skyBox.dispose(); h.skyBox = null; }
  h.scene.environment = null;
  disposeObject(h.scene);
  h.turn.clear(); h.platform = null; h.sun = null;
}
