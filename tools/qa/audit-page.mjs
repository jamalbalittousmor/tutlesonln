// T-061 browser diagnostics. Imported only by audit-baseline.mjs at /__qa/.
// Production modules are read unchanged. Fixtures and instrumentation live in this page.
import * as T from 'three';
import { Battle } from '/js/game/battle.js';
import { Tank } from '/js/game/tank.js';
import * as BonusModule from '/js/game/bonuses.js';
import { Physics } from '/js/game/physics.js';
import { NavGrid } from '/js/game/nav.js';
import { buildMapCollision } from '/js/gfx/mapbuild.js';
import { createWeapon } from '/js/game/weapons.js';
import { composeSkin } from '/js/gfx/tankskin.js';
import { input } from '/js/core/input.js';
import { makeSnapshot } from '/js/net/battleNet.js';
import { validSnapshot } from '/js/net/snapshot.js';

const app = window.__app;
const STEP = 1 / 60;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = { spans: [], casts: 0, navCasts: 0, inNav: false, pixels: new Map(), pickup: null };
const originals = [];
function instrument(proto, key, asynchronous = false) {
  const original = proto[key];
  originals.push(() => { proto[key] = original; });
  proto[key] = asynchronous ? async function (...args) {
    const start = performance.now();
    if (key === 'build' && proto === NavGrid.prototype) state.inNav = true;
    try { return await original.apply(this, args); }
    finally {
      state.spans.push({ name: `${proto.constructor.name}.${key}`, ms: performance.now() - start });
      if (proto === NavGrid.prototype) state.inNav = false;
    }
  } : function (...args) {
    const start = performance.now();
    try { return original.apply(this, args); }
    finally { state.spans.push({ name: `${proto.constructor.name}.${key}`, ms: performance.now() - start }); }
  };
}
for (const [proto, method, async] of [
  [Physics.prototype, 'addMap', false], [NavGrid.prototype, 'build', true],
  [Battle.prototype, 'setupSky', true], [Battle.prototype, 'warmShaders', true],
  [Tank.prototype, 'build', true],
]) instrument(proto, method, async);
const nativeCast = Physics.prototype.cast;
Physics.prototype.cast = function (...args) { state.casts++; if (state.inNav) state.navCasts++; return nativeCast.apply(this, args); };
originals.push(() => { Physics.prototype.cast = nativeCast; });

export const baseGraphics = {
  gPreset: 'custom', gLit: true, gScale: 1, gMSAA: 0, gPostAA: 'off', gAniso: 1,
  gMipBias: 0, gTexUp: 0, gShadows: 0, gShadowDist: 60, gShadowSoft: 'soft', gShadowFar: false,
  gAO: 'off', gAOStrength: .5, gContactShadows: false, gContactStrength: .65,
  gGI: 'off', gGIStrength: .35, gBloom: false, gBloomStrength: .2, gSharpen: 0,
  gVignette: 0, gSaturation: 1, gContrast: 1, gEnv: false, gFog: 'off',
  gDynLights: true, gTankStyle: 'modern', gPBR: 'full', gDetail: 0, gFx: 'low',
  gDecals: true, gSky: true, gTone: 'off', gExposure: 1,
};
export function graphics(overrides = {}) {
  app.settings.setMany({ ...baseGraphics, ...overrides });
  app.R.speedFx = app.R.nitroFx = 0;
  // Render-only fixtures must position newly enabled shadow lights like Battle.frame.
  if (app.battle?.tcam) app.battle.updateCamera(0);
}
export function setSeed(seed = 6201) {
  window.__qaSeed = seed >>> 0;
}
function sceneTextures() {
  const textures = new Set();
  app.battle.scene.traverse(o => {
    for (const m of [].concat(o.material || [])) {
      for (const value of Object.values(m)) if (value?.isTexture) textures.add(value);
      for (const u of Object.values(m.uniforms || {})) if (u?.value?.isTexture) textures.add(u.value);
    }
  });
  return [...textures];
}
function memory() {
  const r = app.R.r;
  return { ...r.info.memory, programs: r.info.programs.length,
    jsHeapUsed: performance.memory?.usedJSHeapSize ?? null };
}
function canvasPixels() {
  const gl = app.R.r.getContext(), w = app.canvas.width, h = app.canvas.height;
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}
export async function load(mapId, bots = 0, classic = false) {
  if (app.battle) app.leaveBattle(true, true, true);
  setSeed();
  graphics(classic ? { gLit: false, gTankStyle: 'classic', gDynLights: false } : {});
  state.spans = []; state.casts = state.navCasts = 0;
  const started = performance.now();
  await app.startBattle({ mapId, mode: 'DM', bots, maxPlayers: bots + 1, timeLimit: 0, gold: false,
    botLevel: 'easy', botTier: '3',
    playerLoadout: { hull: 'hornet', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
    tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
  const playAt = performance.now();
  const b = app.battle;
  if (!b || b.state !== 'play') throw Error('Battle did not reach play');
  const tex = sceneTextures(), notReady = tex.filter(t => !t.image).length;
  await Promise.all(tex.map(t => t.userData.ready).filter(Boolean));
  await b.fx.preload([]);
  const resourceAt = performance.now();
  input.clear(); input.enabled = false; b.uiPaused = false; b.bonuses.timer = 1e6;
  b.tcam.snap(b.player); app.R.render(b.scene, b.cam); app.R.r.getContext().finish();
  const firstAt = performance.now();
  const result = { mapId, bots, classic, appLoadMs: playAt - started, assetsAfterPlayMs: resourceAt - playAt,
    firstReadyRenderMs: firstAt - resourceAt, readyMs: firstAt - started,
    internalLoadTimes: b.loadTimes, warmMs: b.warmMs, spans: [...state.spans],
    casts: state.casts, navCasts: state.navCasts, nav: { n: b.nav?.n ?? 0, kept: b.nav?.kept.length ?? 0, ms: b.nav?.buildMs ?? 0 },
    textureCount: tex.length, texturesWithoutImageAtPlay: notReady, missingTextures: tex.filter(t => t.userData.missing).length,
    colliders: b.physics.world.colliders.len(), memory: memory() };
  return result;
}

export async function collisionProfile() {
  const data = await (await fetch('/orig/maps/summer_2042.json')).json();
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now(), c = buildMapCollision(data);
    samples.push({ ms: performance.now() - start, ...c.counts, triangles: c.tris.length / 9 });
    await delay(20);
  }
  return { map: 'summer_2042', samples, note: 'Full collision builder, not isolated mergeFloorBoxes; first sample includes JIT effects.' };
}
export function camera(position, target, fov = 55) {
  const b = app.battle;
  b.tcam.mode = 'fixed'; b.cam.fov = fov;
  b.cam.position.fromArray(position); b.cam.lookAt(new T.Vector3().fromArray(target));
  const e = new T.Euler().setFromQuaternion(b.cam.quaternion, 'YXZ');
  b.tcam.free.pos.copy(b.cam.position); b.tcam.free.yaw = e.y; b.tcam.free.pitch = e.x;
  b.cam.updateProjectionMatrix(); b.cam.updateMatrixWorld(true);
  b.tcam.focus.fromArray(target); b.skyBox?.follow(b.cam);
  b.updateCamera(0); b.cam.updateMatrixWorld(true);
}
export function bridgePose() {
  const b = app.battle, p = b.player;
  p.spawn(new T.Vector3(-17.5, 9, -17.5), 0); p.activate();
  input.clear(); input.enabled = false; b.uiPaused = false; b.bonuses.timer = 1e6;
  for (let i = 0; i < 90; i++) { b.step(STEP); }
  p.update(0, 1);
  camera([-10, 15, -7], [-17.5, 11, -17.5]);
  app.hud.root.style.visibility = 'hidden'; b.scene.updateMatrixWorld(true);
  return { tank: p.loadout, position: p.curPos.toArray(), camera: b.cam.position.toArray(), fov: b.cam.fov };
}
export function renderMetrics() {
  const r = app.R.r, b = app.battle, old = r.info.autoReset;
  r.info.autoReset = false; r.info.reset(); app.R.frameNo = 16;
  try { app.R.render(b.scene, b.cam); }
  finally { r.info.autoReset = old; }
  const targets = [], seen = new Set();
  const add = (rt, name) => {
    if (!rt?.isWebGLRenderTarget || seen.has(rt)) return; seen.add(rt);
    targets.push({ name, width: rt.width, height: rt.height, samples: rt.samples,
      type: rt.texture.type, depth: rt.depthBuffer, hasDepthTexture: !!rt.depthTexture });
  };
  if (app.R.composer) {
    add(app.R.composer.renderTarget1, 'composer.1'); add(app.R.composer.renderTarget2, 'composer.2');
    for (const p of app.R.composer.passes) for (const [key, value] of Object.entries(p)) {
      add(value, `${p.constructor.name}.${key}`);
      if (Array.isArray(value)) value.forEach((v, i) => add(v, `${p.constructor.name}.${key}.${i}`));
    }
  }
  return { calls: r.info.render.calls, triangles: r.info.render.triangles, memory: memory(), targets,
    passes: app.R.composer?.passes.map(p => ({ name: p.constructor.name, enabled: p.enabled })) || [],
    size: [app.canvas.width, app.canvas.height], graphics: app.R.g,
    position: b.player.curPos.toArray(), camera: b.cam.position.toArray(), fov: b.cam.fov };
}
export function capture(name) {
  const metrics = renderMetrics();
  const pixels = canvasPixels(); state.pixels.set(name, pixels);
  return { metrics, png: app.canvas.toDataURL('image/png').split(',')[1] };
}
export function compare(a, b) {
  const A = state.pixels.get(a), B = state.pixels.get(b);
  if (!A || A.length !== B?.length) throw Error('Incomparable frames');
  let sum = 0, max = 0, changed = 0, luma = 0;
  for (let i = 0; i < A.length; i += 4) {
    const d = [B[i] - A[i], B[i + 1] - A[i + 1], B[i + 2] - A[i + 2]];
    const m = Math.max(...d.map(Math.abs)); max = Math.max(max, m); if (m > 1) changed++;
    sum += d.reduce((s, n) => s + Math.abs(n), 0); luma += d[0] * .2126 + d[1] * .7152 + d[2] * .0722;
  }
  return { meanAbs: sum / (A.length * .75), maxAbs: max, changedPixels: changed, lumaDelta: luma / (A.length / 4) };
}
export async function renderSample() {
  const r = app.R.r, gl = r.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  gl.finish(); const q = ext ? gl.createQuery() : null;
  if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
  const start = performance.now(); app.R.render(app.battle.scene, app.battle.cam);
  const submitted = performance.now();
  if (q) gl.endQuery(ext.TIME_ELAPSED_EXT);
  gl.finish(); const finished = performance.now();
  let gpuMs = null, disjoint = false;
  if (q) {
    for (let i = 0; i < 20 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); i++) await delay(5);
    disjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT);
    if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) gpuMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
    gl.deleteQuery(q);
  }
  return { submitMs: submitted - start, completedMs: finished - start, gpuMs, disjoint };
}

export function pickupStart(style) {
  graphics({ gLit: style !== 'classic', gTankStyle: style === 'classic' ? 'classic' : 'modern',
    gDynLights: style !== 'classic', gMSAA: style === 'classic' ? 0 : 2,
    gGI: style === 'gi' ? 'ssgi' : 'off' });
  bridgePose();
  pickupWatch();
  placePickup('armorup');
  advance(1);
  return pickupState();
}
// Used with independent pages too: the guest watches the effect from a real network event.
export function pickupWatch() {
  const b = app.battle;
  pickupEnd();
  const events = [];
  const off = b.on('pickup', (tank, type) => events.push({ tick: b.netTick, type, player: tank === b.player }));
  state.pickup = { before: new Set(b.scene.children), mesh: null, box: null, events, off, elapsed: 0 };
}
export function placePickup(type) {
  const b = app.battle, p = b.player;
  b.bonuses.clear(); b.fx.clear(); b.bonuses.timer = 1e6;
  const region = b.map.bonusRegions.find(r => r.types.includes(type));
  if (!region) throw Error('No pickup region for ' + type);
  b.bonuses.drop(type, region);
  const box = b.bonuses.boxes.at(-1);
  box.pos.copy(p.root.position); box.pos.y += .1; box.ground = box.pos.y; box.landed = true; box.landT = 0;
  box.group.position.copy(box.pos);
  state.pickup.box = box;
  return box.pos.toArray();
}
export function advance(frames) {
  for (let i = 0; i < frames; i++) { app.battle.frame(STEP); input.endFrame(); }
  if (state.pickup) state.pickup.elapsed += frames * STEP;
  return state.pickup ? pickupState() : null;
}
export async function advanceNetwork(frames) {
  for(let left=frames;left>0;left-=4) {
    advance(Math.min(left,4));
    // A real channel flushes between snapshots. One synchronous multi-second loop
    // deliberately hits the transport's volatile backpressure and drops later samples.
    await delay(0);
  }
}
export function pickupState() {
  const p = state.pickup, { box, elapsed, events } = p;
  const meshes = app.battle.scene.children.filter(o => !p.before.has(o) && o.isMesh && (o.userData.pickupType || (o.userData.noAO && o.renderOrder === 5)));
  const mesh = p.mesh ||= meshes[0];
  return { elapsed, events, taken: box?.taken, originalRemoved: box ? !box.group.parent : undefined,
    extra: app.battle.fx.extra.length, meshes: meshes.length, meshExists: !!mesh, attached: !!mesh?.parent,
    pos: mesh?.position.toArray(), opacity: mesh?.material.opacity, rotation: mesh?.rotation.y,
    textureReady: !!mesh?.material.map?.image, textureMissing: !!mesh?.material.map?.userData.missing };
}
export function pickupPeakFrame() { return BonusModule.PICKUP_CUE_SECONDS ? 6 : 66; }
export function pickupVisibility() {
  pickupState(); const { mesh } = state.pickup;
  if (!mesh?.parent) return { attached: false, changedPixels: 0 };
  renderMetrics(); const visible = canvasPixels();
  mesh.visible = false; renderMetrics(); const hidden = canvasPixels(); mesh.visible = true;
  let changed = 0, max = 0;
  for (let i = 0; i < visible.length; i += 4) {
    const d = Math.max(Math.abs(visible[i] - hidden[i]), Math.abs(visible[i + 1] - hidden[i + 1]), Math.abs(visible[i + 2] - hidden[i + 2]));
    if (d > 2) changed++; max = Math.max(max, d);
  }
  return { attached: true, changedPixels: changed, maxAbs: max, comparison: 'same actual frame with only the animated mesh hidden' };
}
export function pickupEnd() { state.pickup?.off(); state.pickup = null; }
export function navState() {
  const b = app.battle;
  return { bots: b.bots.length, replicas: b.tanks.filter(t => !t.isPlayer && !t.netPeer).length,
    nav: !!b.nav, navReady: !!b.nav?.ready, navCalls: state.spans.filter(x => x.name === 'NavGrid.build').length,
    navCasts: state.navCasts, timeToPlayMs: b.loadTimes.total };
}

export function pickupShaderControl() {
  const m = state.pickup?.mesh?.material;
  if (!m) throw Error('No actual pickup material');
  if (state.pickup.mesh.userData.pickupType) return { intervention:'none: shared opaque material, old clone-specific define control is not applicable' };
  const originalDefines = { ...m.defines };
  const shader = { fragmentShader: 'void main() {}', uniforms: {} };
  m.onBeforeCompile(shader, app.R.r);
  // Diagnostic intervention on ONE temporary material, never on production files/prototypes.
  const replacement = { ...m.defines }; delete replacement.NO_SSAO;
  m.defines = replacement; m.needsUpdate = true;
  return { intervention: 'remove material.defines.NO_SSAO from the live pickup clone only; keep hook define',
    originalDefines, hookFragmentPrefix: shader.fragmentShader, nextDefines: replacement,
    timeUnchanged: state.pickup.elapsed, positionUnchanged: state.pickup.mesh.position.toArray() };
}

export async function shadowFixture() {
  // The existing T-060 physical layout, reduced to one diagnostic pair. Not the user's exact location.
  const b = app.battle, p = b.player;
  const visual = src => {
    const c = src.isMesh ? new T.Mesh(src.geometry, src.material) : new T.Group();
    c.position.copy(src.position); c.quaternion.copy(src.quaternion); c.scale.copy(src.scale);
    c.visible = src.visible; c.castShadow = src.castShadow; c.receiveShadow = src.receiveShadow;
    for (const child of src.children) if (!child.isLight) c.add(visual(child));
    return c;
  };
  const scene = new T.Scene(); scene.background = new T.Color(0x080a0d);
  const tank = visual(p.root); tank.position.set(0, 0, 0); tank.quaternion.identity();
  tank.updateMatrixWorld(true); tank.position.y -= new T.Box3().setFromObject(tank).min.y;
  const floor = new T.Mesh(new T.PlaneGeometry(32, 32), new T.MeshStandardMaterial({ color: 0x999999, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  const wall = new T.Mesh(new T.BoxGeometry(24, 8, .3), new T.MeshStandardMaterial({ color: 0x999999, roughness: 1 }));
  wall.position.set(0, 4, -4); wall.castShadow = wall.receiveShadow = true;
  const hemi = new T.HemisphereLight(0xffffff, 0xffffff, .4);
  const sun = new T.DirectionalLight(0xffffff, 2.4); sun.position.set(-6, 12, -12); sun.target.position.set(0, 0, 0);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: .1, far: 60 });
  sun.shadow.bias = -.00004; sun.shadow.normalBias = .008; sun.shadow.camera.updateProjectionMatrix();
  scene.add(floor, wall, tank, hemi, sun, sun.target);
  const cam = new T.PerspectiveCamera(55, 800 / 450, .1, 80); cam.position.set(7, 5.2, 9); cam.lookAt(0, .6, 0);
  state.fixture = { scene, camera: cam, tank, floor, wall, sun };
  const saved = { scene: b.scene, cam: b.cam };
  const frames = [];
  try {
    graphics({ gShadows: 1024, gContactShadows: false, gMSAA: 2 });
    b.scene = scene; b.cam = cam;
    for (const enabled of [false, true]) {
      app.R.configure({ ...app.R.g, gContactShadows: enabled });
      frames.push({ name: enabled ? 'shadow-contact-on' : 'shadow-contact-off', ...capture(enabled ? 'shadow-contact-on' : 'shadow-contact-off') });
    }
    const A = state.pixels.get('shadow-contact-off'), B = state.pixels.get('shadow-contact-on');
    const bounds = new T.Box3().setFromObject(tank), ray = new T.Raycaster(), uv = new T.Vector2();
    let count = 0, delta = 0, changed = 0;
    cam.updateMatrixWorld(true);
    for (let y = 1; y < 450; y += 2) for (let x = 1; x < 800; x += 2) {
      uv.set((x + .5) / 800 * 2 - 1, 1 - (y + .5) / 450 * 2); ray.setFromCamera(uv, cam);
      const hit = ray.intersectObjects([floor, wall, tank], true)[0];
      if (!hit || hit.object !== floor) continue;
      const dx = Math.max(bounds.min.x - hit.point.x, 0, hit.point.x - bounds.max.x);
      const dz = Math.max(bounds.min.z - hit.point.z, 0, hit.point.z - bounds.max.z);
      if (Math.hypot(dx, dz) >= .5 || hit.point.z <= -2.5) continue;
      const i = ((449 - y) * 800 + x) * 4;
      const d = .2126 * (B[i] - A[i]) + .7152 * (B[i + 1] - A[i + 1]) + .0722 * (B[i + 2] - A[i + 2]);
      delta += d; count++; if (d < -.5) changed++;
    }
    return { frames, roi: { sampledFloorPixels: count, meanLumaDelta: delta / Math.max(1, count), darkenedSamples: changed },
      conditions: { tank: p.loadout, camera: cam.position.toArray(), fov: cam.fov, hemi: .4, sun: 2.4, strength: .65, roi: 'visible floor within .5m of tank bounds, z > -2.5' } };
  } finally {
    app.R.releaseScene(scene); b.scene = saved.scene; b.cam = saved.cam;
    floor.geometry.dispose(); floor.material.dispose(); wall.geometry.dispose(); wall.material.dispose(); sun.shadow.dispose();
    delete state.fixture;
  }
}

export async function skinComparison() {
  const p = app.battle.player;
  graphics({ gTankStyle: 'modern', gLit: true }); await p.refreshSkin();
  const modern = p.hullTex;
  app.settings.setGfx('gTankStyle', 'classic');
  await p.skinReady;
  const liveClassic = p.hullTex;
  const freshClassic = await composeSkin(p.hullMeta.lightmap, p.hullMeta.details, p.paintFile);
  const a = liveClassic.image.getContext('2d').getImageData(0, 0, liveClassic.image.width, liveClassic.image.height).data;
  const c = freshClassic.image.getContext('2d').getImageData(0, 0, freshClassic.image.width, freshClassic.image.height).data;
  let changed = 0, sum = 0;
  for (let i = 0; i < a.length; i += 4) { let different = false; for (let k = 0; k < 3; k++) { const d = Math.abs(a[i + k] - c[i + k]); sum += d; different ||= d > 0; } if (different) changed++; }
  const result = { liveRetainedModernTexture: liveClassic === modern, freshClassicIsDifferent: freshClassic !== liveClassic,
    changedPixels: changed, pixels: a.length / 4, meanRGBAbs: sum / (a.length * .75) };
  graphics(); await p.refreshSkin();
  return result;
}
export async function equip(turret, mod = 3) {
  const b = app.battle, old = b.player, t = new Tank(b, { isPlayer: true, name: 'QA',
    loadout: { ...old.loadout, turret, turretMod: mod, skin: null } });
  await t.build(b.man, b.quality); t.rankIdx = 12; t.netId = 'qa:player';
  t.paintName = 'Зелёная'; t.weapon = createWeapon(t, b); await b.fx.preload(t.weapon.fxFiles());
  old.weapon.dispose(); b.physics.removeBody(old.body, old.colliders); b.scene.remove(old.root, old.contactShadow);
  old.hullMat.dispose(); old.turretMat.dispose(); old.contactShadow?.geometry.dispose(); old.contactShadow?.material.dispose();
  b.player = t; b.tanks = [t]; b.bots = []; b.scene.add(t.root);
  b.netBoxNo = b.netMineNo = b.netProjectileNo = 0;
  bridgePose(); b.fx.clear(); b.bonuses.clear(); b.projectiles.clear();
  const target = new T.Vector3(-17.5, 11, -24), center = t.centerWorld();
  const candidates = [[-25, 20, -7], [-10, 22, -12], [-17.5, 26, -8]].map(a => new T.Vector3(...a));
  const eye = candidates.find(c => b.physics.visible(center, c) && b.physics.visible(target, c));
  if (!eye) throw Error('No unobstructed weapon camera');
  camera(eye.toArray(), target.toArray());
}
function key(type, code) { document.body.dispatchEvent(new KeyboardEvent(type, { code, key: code === 'Space' ? ' ' : code, bubbles: true, cancelable: true })); }
export function beginShot() {
  input.clear(); input.enabled = true; app.settings.set('cMode', 'keyboard');
  key('keydown', 'Space'); app.battle.frame(STEP); input.endFrame(); key('keyup', 'Space');
  return shotState();
}
export function shotState() {
  const b = app.battle, w = b.player.weapon;
  const snapshot = makeSnapshot(b, {}, 1);
  return { reload: w.reload, charge: w.charge, validSnapshot: validSnapshot(snapshot),
    cameraSeesTankCenter: b.physics.visible(b.cam.position, b.player.centerWorld()),
    projectiles: b.projectiles.list.map(p => ({ pos: p.pos.toArray(), dist: p.dist, light: p.light || null })),
    lights: b.fx.lights.filter(l => l.intensity > 0).map(l => ({ intensity: l.intensity, pos: l.position.toArray(), projectileOwner: b.projectiles.list.includes(l.userData.owner) })),
    particles: [...b.fx.batches.entries()].map(([id, v]) => ({ id, n: v.list.length })).filter(x => x.n) };
}
export async function snapshotSequence(frames = 150) {
  const b = app.battle, observations = []; let invalid = 0, minReload = 0;
  for (let i = 0; i < frames; i++) {
    b.frame(STEP); input.endFrame();
    const s = makeSnapshot(b, {}, i + 1), valid = validSnapshot(s), reload = b.player.weapon.reload;
    if (!valid) invalid++; minReload = Math.min(minReload, reload);
    if (!valid && observations.length < 4 || i === frames - 1) observations.push({ frame: i + 1, reload, valid });
    if (i % 30 === 29) await delay(20);
  }
  return { turret: b.player.loadout.turret, frames, invalid, minReload, observations };
}
export async function cpuFrames(frames = 240) {
  const b = app.battle, samples = [];
  input.clear(); input.enabled = false;
  for (let i = 0; i < 30; i++) b.frame(STEP);
  const startCasts = state.casts;
  for (let i = 0; i < frames; i++) {
    const start = performance.now(); b.frame(STEP); input.endFrame(); samples.push(performance.now() - start);
    if (i % 30 === 29) await delay(25);
  }
  return { frames, tanks: b.tanks.length, samples, casts: state.casts - startCasts, memory: memory(), note: 'Battle.frame without rendering; fixed dt, idle player, seeded bots; includes diagnostic cast counter.' };
}
export function cleanup() { for (const restore of originals.reverse()) restore(); if (app.battle) app.leaveBattle(true, true, true); }
export function info() {
  const gl = app.R.r.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
  return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    version: gl.getParameter(gl.VERSION), maxSamples: app.R.maxSamples,
    timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    harnessLocked: Object.getOwnPropertyDescriptor(Element.prototype, 'requestPointerLock').writable === false,
    fullscreenBlocked: Object.getOwnPropertyDescriptor(Element.prototype, 'requestFullscreen').writable === false,
    manual: app.manual, audioVolume: app.settings.get('volume'), memory: memory() };
}

export function lightDirections() {
  const b = app.battle;
  const direction = light => light.position.clone().sub(light.target.position).normalize().toArray();
  return { intended: b.sunDir.toArray(), sun: direction(b.sun), far: direction(b.sunFar),
    shadows: app.R.g.gShadows, sunIntensity: b.sun.intensity, farIntensity: b.sunFar.intensity };
}
