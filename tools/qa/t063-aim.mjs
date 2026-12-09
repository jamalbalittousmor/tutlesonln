// T-063: production aim/Tank/camera/weapon/HUD, kinematic chassis, real Rapier edges.
// No browser, sound, persisted settings or native input. See docs/plans/T-063/aim.md.
const browser = typeof window !== 'undefined' && !!window.__app;
if (!browser) {
  const { register } = await import('node:module');
  register('./game-loader.mjs', { parentURL: import.meta.url });
  globalThis.window = new EventTarget(); globalThis.document = new EventTarget();
  // wasm-bindgen selects window.performance when a window stub is present.
  window.performance = globalThis.performance;
}
const base = browser ? '/js/' : '../../game/js/';
const T = await import(browser ? 'three' : '../../game/lib/three/three.module.js');
const [{ Tank }, { Battle }, { TankCamera }, { createWeapon }, { Hud }, { settings }, { input }, aim, physicsModule] = await Promise.all([
  'game/tank.js', 'game/battle.js', 'game/camera.js', 'game/weapons.js', 'ui/hud.js',
  'core/settings.js', 'core/input.js', 'game/aiming.js', 'game/physics.js',
].map(p => import(base + p)));
const { Physics, initPhysics, RAPIER, G_TANK, groups } = physicsModule;
await initPhysics();
const v = (...p) => new T.Vector3(...p), step = 1 / 60, deg = 180 / Math.PI;
const UP = v(0, 1, 0), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const hullYaw = q => { const f = v(0, 0, -1).applyQuaternion(q); return Math.atan2(-f.x, -f.z); };
export function metric(values, epsilon = 1e-7) {
  if (!values.length) return null;
  let last = 0, reversals = 0, maxStep = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1]; maxStep = Math.max(maxStep, Math.abs(d));
    const s = Math.abs(d) > epsilon ? Math.sign(d) : 0;
    if (s && last && s !== last) reversals++;
    if (s) last = s;
  }
  return { n: values.length, span: Math.max(...values) - Math.min(...values), reversals, maxStep };
}
export function element() {
  const classes = new Set();
  return { style: {}, setAttribute() {},
    set className(s) { classes.clear(); s.split(/\s+/).forEach(c => classes.add(c)); },
    get className() { return [...classes].join(' '); },
     classList: { toggle(c, on) { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
       remove(c) { classes.delete(c); }, contains(c) { return classes.has(c); } } };
}
export const scenes = {
  'oblique-near': { length: 3, depth: 5 },
  'long-near': { length: 8, depth: 10 },
  'oblique-far': { length: 8, depth: 100 },
  'edge-rest': { length: 8, depth: 10, edge: .03 },
  'edge-drive': { length: 8, depth: 10, edge: 3, drive: true },
  'target-drive': { length: 8, depth: 10, movingTarget: true },
  'open-drive': { length: 8, empty: true, drive: true },
  'tilt-rest': { length: 8, depth: 10, tilt: true },
  'tilt-drive': { length: 8, depth: 100, tilt: true, drive: true, rotate: true },
  'blocked-rest': { length: 8, depth: 1 },
};
export function fixture(scene) {
  const cfg = scenes[scene];
  if (!cfg) throw Error('Unknown scene: ' + scene);
  Object.assign(settings.v, { cMode: 'mouse', pGunMarker: 'stable', pCrosshair: true,
    fov: 70, cCamDist: 9, cRideMotion: 0, cSpeedFov: 0, cNitroFov: 0 });
  input.clear(); input.enabled = true; input.mouse.locked = false;
  const cam = new T.PerspectiveCamera(70, 16 / 9, .45, 2600);
  const b = Object.assign(Object.create(Battle.prototype), { cam, cfg: {}, state: 'play', gravity: 10, cameraAlpha: 0,
    stats: { hull: () => ({ mass: 1000, speed: 10, turn: 90 }), turret: () => ({ id: 'smoky', kind: 'shot', rot: 90, maxDist: 250 }) },
    canDamage: () => true, isAlly: () => false });
  const viewYaw = 25 / deg, direction = v(-Math.sin(viewYaw), 0, -Math.cos(viewYaw));
  const right = v(Math.cos(viewYaw), 0, -Math.sin(viewYaw));
  const rotationAt = time => cfg.tilt ? new T.Quaternion().setFromEuler(new T.Euler(
    12 / deg, (15 + (cfg.rotate ? 20 * Math.sin(time * 2) : 0)) / deg, 18 / deg, 'YXZ')) : new T.Quaternion();
  let position = v(), time = 0, rotation = rotationAt(0), steps = 0;
  const root = new T.Group(), pivot = new T.Group(); pivot.position.y = 2.5; root.add(pivot);
  const t = Object.assign(Object.create(Tank.prototype), { battle: b, root, turretPivot: pivot,
    loadout: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3 }, id: 'cpu', isPlayer: true,
    alive: true, input: { throttle: 0, steer: 0, turret: 0 }, turretYaw: viewYaw - hullYaw(rotation) + .08, turretVel: 0, gunPitch: 0,
    velocity: v(), suspension: { left: [{ origin: v(), length: 1 }], right: [{ origin: v(), length: 1 }] },
    contacts: [], chassis: { drive: 0 }, freeze: 0, effects: {}, stopPoints: [], hullMat: {},
    prevPos: v(), curPos: v(), prevQuat: rotation.clone(), curQuat: rotation.clone(),
    turretPart: { muzzles: [cfg.muzzle?v(...cfg.muzzle):v(0, 0, -cfg.length)] },
    hullPart: { mount: pivot.position.clone(), bbox: { min: v() } }, radius: 2.5, ghost: 0, activeTime: 0,
    updateContactShadow() {}, body: { translation: () => position, rotation: () => rotation,
      linvel: () => right.clone().multiplyScalar(cfg.drive ? 1 : 0), angvel: () => v(), applyImpulse() {}, applyImpulseAtPoint() {} } });
  b.player = t; b.tanks = [t]; b.tcam = new TankCamera(b, cam); b.tcam.oYaw = viewYaw; b.tcam.oPitch = 0;
  const ph = new Physics(0), planeRotation = new T.Quaternion().setFromAxisAngle(UP, viewYaw);
  const boxes = [], names = new Map();
  const box = (depth, edge = 20) => ({ half: v(20, 10, .1),
    center: direction.clone().multiplyScalar(depth + .1).addScaledVector(right, edge - 20).setY(3), quat: planeRotation });
  if (!cfg.empty) {
    if (!cfg.movingTarget) boxes.push(box(cfg.depth, cfg.edge ?? 20));
    if (cfg.depth < 100) boxes.push(box(100));
    ph.addMap({ tris: new Float32Array(), boxes });
    let i = 0;
    for (const [handle] of ph.owners) names.set(handle, i++ === 0 && !cfg.movingTarget ? 'near' : 'far');
  }
  const target = { alive: true, team: 'enemy', id: 'moving-target' };
  let targetBody;
  if (cfg.movingTarget) {
    const at = direction.clone().multiplyScalar(cfg.depth + .1).setY(3);
    targetBody = ph.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(at.x, at.y, at.z).setRotation(planeRotation));
    const collider = ph.world.createCollider(RAPIER.ColliderDesc.cuboid(.6, 10, .1)
      .setCollisionGroups(groups(G_TANK, 0xffff)), targetBody);
    ph.owners.set(collider.handle, { kind: 'tank', tank: target }); names.set(collider.handle, 'tank');
    ph.step(step);
  }
  let cameraHit = null, lastShot = null;
  const owner = h => h ? names.get(h.collider?.handle) || (h.owner?.tank ? 'tank' : 'static') : 'miss';
  b.physics = {
    cast(origin, dir, max, options = {}) {
      // The chassis is deliberately kinematic; scene raycasts use real Rapier boxes.
      const hit = ph.cast(origin, dir, max, { ...options, exclude: undefined });
      if (max === 1500 && options.shot) cameraHit = hit;
      else if (options.shot || options.staticOnly && hit) lastShot = hit;
      return hit;
    }, castSupport: () => null, gravityPositionFraction: .5,
  };
  t.weapon = createWeapon(t, b);
  const rect = { left: 0, top: 0, width: 1280, height: 720 };
  const hud = Object.assign(Object.create(Hud.prototype), { b, hitT: 0, app: { R: { canvas: { getBoundingClientRect: () => rect } } },
    root: { getBoundingClientRect: () => rect }, crossEl: element(), markEl: element(), markRl: element(),
    snipeEl: element(), snipeZ: element(), hitEl: element() });
  t.update(0, 1); b.updateCamera(0, 1);
  return { b, t, hud, cfg, owner, get cameraHit() { return cameraHit; }, get lastShot() { return lastShot; },
    get steps() { return steps; }, dispose() { ph.dispose(); },
    tick() {
      t.physicsStep(step); time = ++steps * step;
      position = right.clone().multiplyScalar(cfg.drive ? time : 0); rotation = rotationAt(time);
      if (targetBody) {
        const at = direction.clone().multiplyScalar(cfg.depth + .1).addScaledVector(right, 1.3 * Math.sin(time * 4)).setY(3);
        targetBody.setNextKinematicTranslation(at);
      }
      ph.step(step); t.postStep();
    },
  };
}
function solve(t, target, mode) {
  const q = mode === 'mixed' ? t.curQuat : mode === 'render' ? t.root.quaternion : t.curQuat;
  const pivot = mode === 'render' || mode === 'mixed' ? t.turretPivot.getWorldPosition(v()) :
    t.hullPart.mount.clone().applyQuaternion(q).add(t.curPos);
  return aim.barrelAngles(target, t.worldMuzzle(), q, pivot, t.turretPart.muzzles[0]);
}
export function simulate(scene, hz, mode = 'baseline') {
  if (typeof mode === 'boolean') mode = mode ? 'candidate' : 'baseline';
  const rig = fixture(scene), { b, t, hud, tick } = rig; let acc = 0; const rows = [];
  try {
  for (let f = 0; f < hz * 4; f++) {
    const dt = 1 / hz;
    b.readPlayerInput(dt);
    // Keep a real negative control after the production integration. 'production'
    // uses the actual Battle result unchanged rather than overriding the input.
    if (mode !== 'production' && t.input.turretTo != null) {
      const angles = mode==='baseline'?aim.barrelAngles(b.aimSteering,t.worldMuzzle(),t.curQuat):solve(t, b.aimSteering, mode);
      t.input.turretTo = angles.yaw; t.input.gunPitch = T.MathUtils.clamp(angles.pitch, -10 / deg, 20 / deg);
    }
    const requestYaw = t.input.turretTo * deg, requestPitch = t.input.gunPitch * deg;
    const inputHit = b.aimPoint.toArray(), inputSteering = b.aimSteering.toArray();
    const physicalBefore = t.curPos.toArray(), quaternionBefore = t.curQuat.toArray();
    const beforeSteps = rig.steps;
    acc += dt; while (acc + 1e-12 >= step) { tick(); acc = Math.max(0, acc - step); }
    const alpha = acc / step; t.update(dt, alpha); b.updateCamera(dt, alpha); b.updateAim(); hud.updateAim(dt, false);
    const direction = t.weapon.barrelDir(t.turretDir());
    const stable = hud.directionToScreen(direction), geometry = hud.toScreen(b.gunMarker.point, 0), cross = hud.toScreen(b.aimPoint, 0);
    const delta = b.aimSteering.clone().sub(t.worldMuzzle()), along = delta.dot(direction);
    const exact = solve(t, b.aimSteering, 'candidate');
    if (f >= hz * 2) rows.push({ time: (f + 1) / hz, alpha, steps: rig.steps - beforeSteps,
      physicalBefore, quaternionBefore, physical: t.curPos.toArray(), render: t.root.position.toArray(),
      physicalQuaternion: t.curQuat.toArray(), renderQuaternion: t.root.quaternion.toArray(),
      camera: b.cam.position.toArray(), inputHit, inputSteering, hit: b.aimPoint.toArray(),
      hitOwner: rig.owner(rig.cameraHit), hitDepth: rig.cameraHit?.dist ?? null,
      steering: b.aimSteering.toArray(), requestYaw, requestPitch, actualYaw: t.turretYaw * deg,
      actualYawError: wrap(t.turretYaw - wrap(exact.yaw - hullYaw(t.curQuat))) * deg,
      pitch: t.gunPitch * deg, pitchError: (t.gunPitch - T.MathUtils.clamp(exact.pitch, -10 / deg, 20 / deg)) * deg,
      poseMixDegrees: t.curQuat.angleTo(t.root.quaternion) * deg,
      muzzle: t.worldMuzzle().toArray(), barrel: direction.toArray(), along,
      lineMiss: delta.clone().cross(direction).length(), point: b.gunMarker.point.toArray(),
      predictOwner: b.gunMarker.blocked ? 'blocked' : rig.owner(rig.lastShot),
      blocked: !!b.gunMarker.blocked, target: !!b.gunMarker.tank, stable, geometry, cross,
      dom: hud.markEl.style.transform, crossDom: hud.crossEl.style.transform, markerClass: hud.markEl.className });
  }
  } finally { rig.dispose(); }
  const summary = {};
  for (const key of ['requestYaw', 'requestPitch', 'actualYaw', 'pitch', 'actualYawError', 'pitchError', 'poseMixDegrees', 'lineMiss']) {
    const values = rows.map(r => r[key]); summary[key] = { ...metric(values), maxAbs: Math.max(...values.map(Math.abs)) };
  }
  for (const key of ['stable', 'geometry', 'cross']) for (const axis of ['x', 'y']) {
    const values = rows.filter(r => r[key]).map(r => r[key][axis]);
    summary[key + axis.toUpperCase()] = values.length ? metric(values, 1e-4) : null;
  }
  summary.hitChanges = rows.slice(1).filter((r, i) => r.hit.some((x, j) => Math.abs(x - rows[i].hit[j]) > 1e-7)).length;
  summary.ownerChanges = rows.slice(1).filter((r, i) => r.hitOwner !== rows[i].hitOwner).length;
  summary.predictOwnerChanges = rows.slice(1).filter((r, i) => r.predictOwner !== rows[i].predictOwner).length;
  summary.blockedFrames = rows.filter(r => r.blocked).length;
  summary.targetFrames = rows.filter(r => r.target).length;
  summary.heldYawFrames = rows.slice(1).filter((r, i) => r.steps === 0 && r.actualYaw === rows[i].actualYaw).length;
  return { scene, hz, mode, config: scenes[scene], summary, rows };
}
export function runCPU() {
  const saved = { ...settings.v };
  try {
    return { contract: 'docs/plans/T-063/aim.md', kind: 'production methods, kinematic chassis, real Rapier finite box edges; not map/GPU',
      fixedStep: step, viewport: [1280, 720], warmSeconds: 2, measureSeconds: 2, exactHelper: aim.barrelAngles.length >= 5,
      cases: Object.keys(scenes).flatMap(scene => [30, 60, 144].flatMap(hz =>
        ['baseline', 'production', ...(scene === 'tilt-drive' ? ['mixed', 'render'] : [])].map(mode => simulate(scene, hz, mode)))) };
  } finally { Object.assign(settings.v, saved); input.clear(); input.mouse.locked = false; }
}
export async function start() {
  if (!browser) throw Error('start requires the approved headless localhost runner');
  return (await import('/__qa/light-study.mjs')).start();
}
export async function run() {
  if(browser){const t=window.__app.battle.player,m=t.turretPart.muzzles[0];scenes['stock-near']={length:-m.z,depth:Math.max(4,m.length()+2),edge:.03,muzzle:m.toArray(),source:t.turretMeta.model};}
  const cpu = runCPU();
  if (!browser) return cpu;
  const app = window.__app, b = app.battle, p = b.player, live = [], images = {};
  input.clear(); input.enabled = true; input.mouse.locked = false; b.bonuses.timer = 1e6;
  for (const hz of [30, 60, 144]) for (const driving of [false, true]) {
    p.spawn(v(-17.5, 9, -17.5), 0); p.activate(); b.acc = 0; b.tcam.mode = 'follow'; b.tcam.snap(p);
    for (let f = 0; f < hz * 4; f++) {
      if (driving) input.down.add('KeyW'); else input.down.delete('KeyW');
      b.frame(1 / hz); app.hud.update(1 / hz); input.endFrame();
      if (f >= hz * 2) live.push({ hz, driving, f, alpha: b.cameraAlpha, pos: p.curPos.toArray(), render: p.root.position.toArray(),
        camera: b.cam.position.toArray(), yaw: p.turretYaw * deg, pitch: p.gunPitch * deg,
        request: p.input.turretTo, hit: b.aimPoint?.toArray(), steering: b.aimSteering?.toArray(),
        point: b.gunMarker?.point?.toArray(), blocked: !!b.gunMarker?.blocked,
        marker: app.hud.markEl.style.transform, cross: app.hud.crossEl.style.transform });
    }
    app.R.render(b.scene, b.cam); images[`${hz}-${driving ? 'drive' : 'rest'}`] = app.canvas.toDataURL('image/png').split(',')[1];
  }
  input.clear();
  return { cpu:{...cpu,cases:cpu.cases.map(({rows,...rest})=>rest)}, live, images, limitation: 'Controlled Rapier edge and kinematic chassis; ordinary 2042 smoke is a separate scene. Node CLI can export every sample.' };
}
if (!browser && process.argv[1]?.replaceAll('\\', '/').endsWith('/t063-aim.mjs')) {
  const { writeFile, mkdir, readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { execFileSync } = await import('node:child_process');
  const output = process.argv[2] || 'docs/plans/T-063/evidence/aim/cpu.json';
  await mkdir(output.slice(0, output.lastIndexOf('/')), { recursive: true });
  const files = ['tools/qa/t063-aim.mjs', 'game/js/game/aiming.js', 'game/js/game/battle.js', 'game/js/game/tank.js',
    'game/js/game/camera.js', 'game/js/game/weapons.js', 'game/js/game/physics.js', 'game/js/ui/hud.js'];
  const hashes = Object.fromEntries(await Promise.all(files.map(async f => [f, createHash('sha256').update(await readFile(f)).digest('hex')])));
  const result = runCPU();
  result.provenance = { node: process.version, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), hashes };
  await writeFile(output, JSON.stringify(result),{flag:'wx'});
  console.table(result.cases.map(({ scene, hz, mode, summary: s }) => ({ scene, hz, mode,
    yawSpan: +s.actualYaw.span.toFixed(6), reversals: s.actualYaw.reversals, stableX: +s.stableX?.span.toFixed(5),
    pitchError: +s.pitchError.maxAbs.toFixed(5), hitOwners: s.ownerChanges, blocked: s.blockedFrames })));
  console.log(output);
}
