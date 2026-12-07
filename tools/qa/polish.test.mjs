// Run with: node --test tools/qa/polish.test.mjs
// T-058 regressions: isolated storage, numeric camera/aiming and query-only meshes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { CameraMotion } from '../../game/js/game/cameraMotion.js';
import { validEvent } from '../../game/js/net/protocol.js';

// Use the import map without loading Tank, textures, the manifest or a browser.
register('./game-loader.mjs', { parentURL: import.meta.url });
const THREE = await import('../../game/lib/three/three.module.js');
const [{ Physics, initPhysics }, { steeringPoint, barrelAngles }, { SHOT_QUERY_MAT }] = await Promise.all([
  import('../../game/js/game/physics.js'), import('../../game/js/game/aiming.js'), import('../../game/js/game/tank.js'),
]);
await initPhysics();

// Stored keys are enumerable own properties, as in Web Storage. Prototype methods
// and length are not keys; this also catches migrations that skip keys while deleting.
class MemoryStorage {
  constructor(values = {}) { for (const [key, value] of Object.entries(values)) this.setItem(key, value); }
  get length() { return Object.keys(this).length; }
  key(index) { return Object.keys(this)[index] ?? null; }
  getItem(key) { return Object.hasOwn(this, key) ? this[key] : null; }
  setItem(key, value) { Object.defineProperty(this, key, { value: String(value), enumerable: true, configurable: true, writable: true }); }
  removeItem(key) { delete this[key]; }
  clear() { for (const key of Object.keys(this)) this.removeItem(key); }
}

async function withStorage(local, session, run) {
  const originals = new Map();
  for (const [key, value] of [['localStorage', local], ['sessionStorage', session]]) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  try { return await run(); }
  finally {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

const { DATA_VERSION, resetOldGameData } = await withStorage(new MemoryStorage(), new MemoryStorage(),
  () => import('../../game/js/core/storageVersion.js'));
let settingsImport = 0;
const reloadSettings = () => import(`../../game/js/core/settings.js?polish=${++settingsImport}`);
const storedValues = storage => Object.fromEntries(Object.keys(storage).map(key => [key, storage.getItem(key)]));
const pick = (settings, keys) => Object.fromEntries(keys.map(key => [key, settings.get(key)]));
const colours = { gTone: 'aces', gExposure: 1.3, gSaturation: 0.8, gContrast: 1.1, gVignette: 0.2 };
const dt = 1 / 60;
const up = new THREE.Vector3(0, 1, 0);

test('impact events accept an optional boolean tank flag and retain payload validation', () => {
  const impact = { kind: 'impact', p: [1, 2, 3], n: [0, 1, 0], weapon: 'smoky', mod: 0 };
  assert.equal(validEvent(impact), true, 'legacy events without tank remain valid');
  for (const tank of [true, false]) {
    assert.equal(validEvent({ ...impact, tank }), true);
    for (const invalid of [{ p: [1, 2] }, { n: [0, NaN, 0] }, { weapon: 'unknown' }, { mod: 4 }, { mod: 0.5 }]) {
      assert.equal(validEvent({ ...impact, tank, ...invalid }), false);
    }
  }
  for (const tank of [0, 1, 'true', 'false', null]) assert.equal(validEvent({ ...impact, tank }), false);
});

test('impact events accept an optional boolean bounce flag and retain payload validation', () => {
  const impact = { kind: 'impact', p: [1, 2, 3], n: [0, 1, 0], weapon: 'ricochet', mod: 3, tank: false };
  assert.equal(validEvent(impact), true, 'legacy events without bounce remain valid');
  for (const bounce of [true, false]) {
    assert.equal(validEvent({ ...impact, bounce }), true);
    for (const invalid of [{ p: [1, 2] }, { n: [0, NaN, 0] }, { weapon: 'unknown' }, { mod: 4 }, { mod: 0.5 }, { tank: 1 }]) {
      assert.equal(validEvent({ ...impact, bounce, ...invalid }), false);
    }
  }
  for (const bounce of [0, 1, 'true', 'false', null]) assert.equal(validEvent({ ...impact, bounce }), false);
});

test('remote ricochet bounces use the small effect and sound while ordinary impacts retain their path', async t => {
  // Input registers browser listeners on import; this test exercises only effect().
  const globals = new Map(['window', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals.keys()) Object.defineProperty(globalThis, key, { value: new EventTarget(), configurable: true });
  t.after(() => {
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const [{ BattleSync }, { audio }] = await Promise.all([
    import('../../game/js/net/battleNet.js'), import('../../game/js/core/audio.js'),
  ]);
  const sounds = [], effects = [], impacts = [], tankHits = [];
  t.mock.method(audio, 'play', (...args) => sounds.push(args));
  const sync = Object.create(BattleSync.prototype);
  sync.b = { tanks: [], fx: { spawn: (...args) => effects.push(args), tankHit: (...args) => tankHits.push(args) },
    impact: (...args) => impacts.push(args) };
  const event = { kind: 'impact', p: [1, 2, 3], n: [0, 1, 0], weapon: 'ricochet', mod: 2, tank: false };
  sync.effect({ ...event, bounce: true });
  assert.equal(effects.length, 1);
  const [texture, options] = effects[0];
  assert.equal(texture, 'fx/ricochet/m2/explosion.png');
  assert.deepEqual({ ...options, pos: options.pos.toArray() }, { pos: [1, 2.2, 3], size: 1.1, life: 0.25, fade: false });
  assert.deepEqual(sounds.map(([name, options]) => [name, { ...options, pos: options.pos.toArray() }]),
    [['bounce', { pos: [1, 2, 3], vol: 0.6 }]]);
  assert.equal(impacts.length, 0, 'a bounce must not trigger the full impact');
  assert.equal(tankHits.length, 0);
  sync.effect({ ...event, bounce: false });
  sync.effect({ ...event, tank: true });
  assert.equal(impacts.length, 2, 'false and missing bounce must keep ordinary impacts');
  assert.equal(tankHits.length, 1, 'legacy tank hits must retain their sparks');
  assert.deepEqual(impacts.map(args => [args[2], args[3], args[4]]),
    [['ricochet', { fxMod: 2 }, false], ['ricochet', { fxMod: 2 }, true]]);
  assert.equal(effects.length, 1);
  assert.equal(sounds.length, 1);
});

test('all four graphics presets apply distinct quality while colour stays independent', { concurrency: false }, async t => {
  const expected = {
    classic: { gLit: false, gShadows: 0, gAO: 'off', gMSAA: 2, gScale: 1 },
    medium: { gLit: true, gShadows: 1024, gAO: 'off', gMSAA: 2, gScale: 1 },
    high: { gLit: true, gShadows: 2048, gAO: 'gtao', gMSAA: 4, gScale: 1 },
    ultra: { gLit: true, gShadows: 2048, gAO: 'gtao', gMSAA: 8, gScale: 1.25 },
  };
  for (const [name, quality] of Object.entries(expected)) await t.test(name, async () => {
    const local = new MemoryStorage({ 'tanki2011.dataVersion': DATA_VERSION });
    await withStorage(local, new MemoryStorage(), async () => {
      const { settings, GFX_PRESETS, QUALITY_KEYS } = await reloadSettings();
      assert.deepEqual(Object.keys(GFX_PRESETS).sort(), Object.keys(expected).sort());
      for (const [key, value] of Object.entries(colours)) settings.setGfx(key, value);
      settings.applyPreset(name);
      assert.equal(settings.get('gPreset'), name);
      assert.deepEqual(pick(settings, Object.keys(quality)), quality);
      assert.deepEqual(pick(settings, Object.keys(colours)), colours, `${name} overwrote colour preferences`);
      const before = pick(settings, QUALITY_KEYS);
      for (const [key, value] of Object.entries({ ...colours, gTone: 'neutral', gExposure: 0.9 })) settings.setGfx(key, value);
      assert.equal(settings.get('gPreset'), name, 'editing colour must not select custom quality');
      assert.deepEqual(pick(settings, QUALITY_KEYS), before, 'editing colour must not change quality');
    });
  });
});

test('manual custom quality survives preset changes, colour edits and actual settings module reloads', { concurrency: false }, async () => {
  const local = new MemoryStorage({ 'tanki2011.dataVersion': DATA_VERSION });
  await withStorage(local, new MemoryStorage(), async () => {
    const { settings, QUALITY_KEYS } = await reloadSettings();
    settings.applyPreset('medium');
    for (const [key, value] of Object.entries({ gMSAA: 0, gScale: 0.9, gBloom: true, gShadowDist: 45 })) settings.setGfx(key, value);
    assert.equal(settings.get('gPreset'), 'custom');
    const manual = pick(settings, QUALITY_KEYS);
    for (const name of ['classic', 'high', 'medium', 'ultra']) settings.applyPreset(name);
    assert.notDeepEqual(pick(settings, QUALITY_KEYS), manual, 'a named preset must actually replace the active quality');
    for (const [key, value] of Object.entries(colours)) settings.setGfx(key, value);
    assert.deepEqual(JSON.parse(local.getItem('tanki2011.settings.v3')).customQuality, manual);

    const reloaded = (await reloadSettings()).settings;
    assert.notStrictEqual(reloaded, settings);
    assert.equal(reloaded.get('gPreset'), 'ultra');
    assert.equal(reloaded.get('gMSAA'), 8);
    assert.deepEqual(pick(reloaded, Object.keys(colours)), colours);
    reloaded.applyPreset('custom');
    assert.deepEqual(pick(reloaded, QUALITY_KEYS), manual, 'custom must restore the last manual set after reload');
    assert.deepEqual(pick(reloaded, Object.keys(colours)), colours, 'custom must not restore old colours');

    const customReload = (await reloadSettings()).settings;
    assert.equal(customReload.get('gPreset'), 'custom');
    assert.deepEqual(pick(customReload, QUALITY_KEYS), manual);
    assert.deepEqual(pick(customReload, Object.keys(colours)), colours);
  });
});

test('data migration runs once and removes only tanki2011.* from local and session storage', async t => {
  for (const version of [null, 'before-t058']) await t.test(version ?? 'missing version', () => {
    const keepLocal = { 'other.auth': 'keep token', tanki2011: 'no dot', 'tanki2011extra.settings': 'keep prefix neighbour' };
    const keepSession = { 'other.draft': 'keep draft', 'app.tanki2011.resume': 'keep nested name' };
    const local = new MemoryStorage({ 'tanki2011.profile.v2': 'old profile', ...keepLocal,
      'tanki2011.settings.v3': 'old settings', 'tanki2011.future-key': 'unknown old game data' });
    if (version !== null) local.setItem('tanki2011.dataVersion', version);
    const session = new MemoryStorage({ 'tanki2011.resume.v1': 'old resume', ...keepSession, 'tanki2011.cache': 'old cache' });
    assert.equal(resetOldGameData(local, session), true);
    assert.deepEqual(storedValues(local), { ...keepLocal, 'tanki2011.dataVersion': DATA_VERSION });
    assert.deepEqual(storedValues(session), { ...keepSession, 'tanki2011.dataVersion': DATA_VERSION });

    local.setItem('tanki2011.settings.v3', 'new settings');
    session.setItem('tanki2011.resume.v1', 'new resume');
    const afterFirstReset = [storedValues(local), storedValues(session)];
    assert.equal(resetOldGameData(local, session), false);
    assert.deepEqual([storedValues(local), storedValues(session)], afterFirstReset, 'a reload must preserve new game data');

    // A second tab has its own sessionStorage and the shared version is already
    // current: its stale resume data must still be removed exactly once.
    const ownSession = new MemoryStorage({ 'tanki2011.resume.v1': 'other tab' });
    const sharedLocal = new MemoryStorage({ 'tanki2011.dataVersion': DATA_VERSION });
    assert.equal(resetOldGameData(sharedLocal, ownSession), true);
    assert.deepEqual(storedValues(ownSession), { 'tanki2011.dataVersion': DATA_VERSION });
  });
});

test('partial reset keeps the manual quality set and an unknown preset becomes custom', { concurrency: false }, async () => {
  const local = new MemoryStorage({ 'tanki2011.dataVersion': DATA_VERSION });
  await withStorage(local, new MemoryStorage(), async () => {
    const { settings, QUALITY_KEYS } = await reloadSettings();
    settings.applyPreset('medium');
    settings.setGfx('gMSAA', 0);
    const manual = pick(settings, QUALITY_KEYS);
    settings.reset(['volume']);
    assert.deepEqual(pick(settings, QUALITY_KEYS), manual, 'sound reset overwrote the manual quality set');
    settings.applyPreset('ultra'); settings.applyPreset('custom');
    assert.deepEqual(pick(settings, QUALITY_KEYS), manual, 'custom must still restore the manual set');

    local.setItem('tanki2011.settings.v3', JSON.stringify({ gLit: false, gMSAA: 0, gShadows: 0 }));
    const odd = (await reloadSettings()).settings;
    assert.equal(odd.get('gPreset'), 'custom', 'an unknown/missing preset must not claim to be high');
    assert.equal(odd.get('gLit'), false, 'unknown preset must keep the saved quality values');
  });
});

test('a camera recoil is visible, settles within a second and leaves the idle camera unchanged', () => {
  const idle = new CameraMotion(), recoil = new CameraMotion();
  recoil.impulse(0.4);
  let peak = 0;
  for (let frame = 0; frame < 120; frame++) {
    idle.step(dt, { grounded: 1 }); recoil.step(dt, { grounded: 1 });
    peak = Math.max(peak, recoil.kick);
    assert.ok(Number.isFinite(recoil.kick) && recoil.kick >= 0 && recoil.kick <= 0.14);
    assert.deepEqual([idle.fov, idle.offset, idle.kick], [0, 0, 0], 'idle must have no motion of its own');
    assert.deepEqual([recoil.fov, recoil.offset], [idle.fov, idle.offset], 'recoil must not disturb FOV or suspension response');
    if (frame === 59) {
      assert.ok(peak > 0.03, `the impulse produced no meaningful response: ${peak}`);
      assert.ok(recoil.kick < peak * 0.001, `recoil did not decay within one second: ${recoil.kick}, peak ${peak}`);
    }
  }
  assert.ok(recoil.kick < 1e-6 && Math.abs(recoil.kickVelocity) < 1e-5, 'recoil must settle without residual drift');
});

test('stacked camera recoils stay within 0.14 m and still decay after the last impulse', () => {
  const camera = new CameraMotion();
  let peak = 0;
  for (let frame = 0; frame < 120; frame++) {
    camera.impulse(100);
    camera.step(dt, { grounded: 1 });
    peak = Math.max(peak, camera.kick);
    assert.ok(Number.isFinite(camera.kick) && camera.kick >= 0 && camera.kick <= 0.14, `unbounded stacked recoil: ${camera.kick}`);
  }
  assert.ok(peak >= 0.13, 'the stress case must exercise the recoil limit');
  for (let frame = 0; frame < 120; frame++) camera.step(dt, { grounded: 1 });
  assert.ok(camera.kick < 1e-6 && Math.abs(camera.kickVelocity) < 1e-5, 'stacked recoil must settle after firing stops');
  assert.deepEqual([camera.fov, camera.offset], [0, 0]);
});

test('a nearby wall cannot send the barrel into the sky while the turret is still turning', () => {
  const origin = new THREE.Vector3(0, 2.5, 8), direction = new THREE.Vector3(0, 0, -1);
  const pivot = new THREE.Vector3(0, 2, 0), wall = new THREE.Vector3(0, 2.5, -0.25), reach = 3;
  const originalWall = wall.clone();
  const target = steeringPoint(origin, direction, wall, pivot, reach);
  assert.ok(target.z < -reach, 'near cover must not place the steering target behind the forward muzzle');
  assert.ok(target.clone().sub(origin).cross(direction).length() < 1e-10, 'steering must stay on the view ray');
  assert.ok(wall.distanceTo(originalWall) < 1e-10, 'the visible wall hit must remain available to the reticle');
  for (const turretYaw of [0, Math.PI / 2, -Math.PI / 2, Math.PI * 0.75, -Math.PI * 0.75, Math.PI]) {
    const forward = new THREE.Vector3(-Math.sin(turretYaw), 0, -Math.cos(turretYaw));
    const muzzle = pivot.clone().addScaledVector(forward, reach);
    const delta = target.clone().sub(muzzle).normalize();
    if (Math.abs(turretYaw) > Math.PI / 2) assert.ok(delta.dot(forward) < 0, 'fixture must exercise a target behind the current barrel');
    const angles = barrelAngles(target, muzzle, new THREE.Quaternion());
    assert.ok(Number.isFinite(angles.yaw) && Number.isFinite(angles.pitch));
    assert.ok(angles.pitch > 0 && angles.pitch < Math.PI / 6, `turret yaw ${turretYaw}: skyward pitch ${angles.pitch}`);
    const aimed = new THREE.Vector3(-Math.sin(angles.yaw) * Math.cos(angles.pitch), Math.sin(angles.pitch), -Math.cos(angles.yaw) * Math.cos(angles.pitch));
    assert.ok(aimed.distanceTo(delta) < 1e-10, 'requested barrel angles must converge on the steering target');
  }
});

test('steering keeps distant hits on the view ray and barrel pitch respects hull tilt', () => {
  const origin = new THREE.Vector3(1, 3, 8), direction = new THREE.Vector3(0.2, -0.1, -1).normalize();
  const pivot = new THREE.Vector3(0, 2, 0), farHit = origin.clone().addScaledVector(direction, 100);
  assert.ok(steeringPoint(origin, direction, farHit, pivot, 3).distanceTo(farHit) < 1e-10);
  const noHit = steeringPoint(origin, direction, null, pivot, 3).sub(origin);
  assert.ok(noHit.length() > 100 && noHit.clone().normalize().distanceTo(direction) < 1e-10);

  const hullRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.25, 0.4, 0));
  const muzzle = new THREE.Vector3(-2, 4, 3);
  const target = new THREE.Vector3(0, 0, -10).applyQuaternion(hullRotation).add(muzzle);
  const angles = barrelAngles(target, muzzle, hullRotation);
  assert.ok(Math.abs(angles.pitch) < 1e-10, 'a target level with the tilted hull needs zero local gun pitch');
  const horizontal = target.clone().sub(muzzle).setY(0).normalize();
  assert.ok(new THREE.Vector3(-Math.sin(angles.yaw), 0, -Math.cos(angles.yaw)).distanceTo(horizontal) < 1e-10);
});

function physicsFixture(t) {
  const physics = new Physics(0);
  t.after(() => {
    for (const tank of physics.shotTargets) { tank.shotMesh.geometry.dispose(); tank.shotMesh.material.dispose(); }
    physics.dispose();
  });
  return physics;
}

function tankFixture(physics, { id = 'target', z = -8, geometry = new THREE.BoxGeometry(2, 1, 2), alive = true, ghost = 0 } = {}) {
  const tank = { id, alive, ghost, curPos: new THREE.Vector3(0, 0, z), curQuat: new THREE.Quaternion(),
    turretYaw: 0, hullPart: { mount: new THREE.Vector3(0, 2, 0) }, shotMesh: new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()) };
  tank.shotMesh.matrixAutoUpdate = false;
  const half = new THREE.Vector3(1, 0.5, 1.5);
  const shape = { half, mass: 1000, comY: 0.5,
    boxes: [{ half, center: new THREE.Vector3(0, 0.5, 0), quat: new THREE.Quaternion() }] };
  Object.assign(tank, physics.createTankBody(tank, tank.curPos, tank.curQuat, shape));
  if (ghost) physics.setTankGhost(tank.colliders, true);
  if (!alive) physics.setTankWreck(tank.colliders);
  return tank;
}

function wallFixture(physics, z) {
  physics.addMap({ tris: new Float32Array(), boxes: [{ half: new THREE.Vector3(2, 3, 0.25),
    center: new THREE.Vector3(0, 2, z), quat: new THREE.Quaternion() }] });
}

test('the turret query material sees an exit surface from inside a point-blank turret', () => {
  assert.equal(SHOT_QUERY_MAT.side, THREE.DoubleSide);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), SHOT_QUERY_MAT);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0));
  const hit = ray.intersectObject(mesh, false)[0];
  assert.ok(hit && Math.abs(hit.distance - 1) < 1e-6, 'a shot starting inside must find the exit face');
});

test('shot rays hit the visible turret above the chassis and follow turret yaw, hull rotation and mount', t => {
  const physics = physicsFixture(t), tank = tankFixture(physics, { geometry: new THREE.BoxGeometry(1, 1, 4) });
  const origin = new THREE.Vector3(0, 2, 0), direction = new THREE.Vector3(0, 0, -1);
  physics.step(dt);
  assert.equal(physics.cast(origin, direction, 20), null, 'a chassis query must miss above the hull');
  let hit = physics.cast(origin, direction, 20, { shot: true });
  assert.strictEqual(hit?.owner?.tank, tank);
  assert.ok(Math.abs(hit.dist - 6) < 1e-6);
  assert.ok(hit.point.distanceTo(new THREE.Vector3(0, 2, -6)) < 1e-6);
  assert.ok(hit.normal.distanceTo(new THREE.Vector3(0, 0, 1)) < 1e-6);
  tank.turretYaw = Math.PI / 2;
  hit = physics.cast(origin, direction, 20, { shot: true });
  assert.strictEqual(hit?.owner?.tank, tank);
  assert.ok(Math.abs(hit.dist - 7.5) < 1e-6, 'the narrow side must rotate into the shot ray');

  tank.curQuat.setFromAxisAngle(up, Math.PI / 2);
  tank.body.setRotation(tank.curQuat, true);
  tank.hullPart.mount.set(1, 2, 0);
  tank.turretYaw = -Math.PI / 2;
  physics.step(dt);
  hit = physics.cast(origin, direction, 20, { shot: true });
  assert.strictEqual(hit?.owner?.tank, tank);
  assert.ok(Math.abs(hit.dist - 7) < 1e-6, 'hull rotation must rotate the offset turret mount');
  assert.equal(physics.cast(origin, direction, 6.9, { shot: true }), null, 'turret queries must respect shot range');
  assert.equal(physics.cast(origin, direction, 20, { shot: true, staticOnly: true }), null);
});

test('shot queries use visible mesh triangles instead of filling an empty part of the turret bounds', t => {
  const physics = physicsFixture(t);
  const tank = tankFixture(physics, { geometry: new THREE.TorusGeometry(1, 0.2, 8, 24) });
  const direction = new THREE.Vector3(0, 0, -1);
  physics.step(dt);
  assert.equal(physics.cast(new THREE.Vector3(0, 2, 0), direction, 20, { shot: true }), null, 'the open centre of the mesh must remain a miss');
  assert.strictEqual(physics.cast(new THREE.Vector3(1, 2, 0), direction, 20, { shot: true })?.owner?.tank, tank, 'the surrounding visible geometry must still be hittable');
});

test('shots exclude their own tank, ghosts and wrecks, and a nearer wall blocks the live turret', t => {
  const physics = physicsFixture(t);
  const self = tankFixture(physics, { id: 'self', z: -2 });
  tankFixture(physics, { id: 'ghost', z: -6, ghost: 3 });
  tankFixture(physics, { id: 'wreck', z: -10, alive: false });
  const live = tankFixture(physics, { id: 'live', z: -14 });
  const direction = new THREE.Vector3(0, 0, -1), options = { shot: true, exclude: self.body };
  physics.step(dt);
  for (const y of [0.5, 2]) {
    const origin = new THREE.Vector3(0, y, 0);
    assert.strictEqual(physics.cast(origin, direction, 30, options)?.owner?.tank, live, `wrong target at height ${y}`);
    assert.deepEqual(physics.castAll(origin, direction, 30, options).map(hit => hit.owner?.tank?.id), ['live']);
  }
  wallFixture(physics, -12);
  const hit = physics.cast(new THREE.Vector3(0, 2, 0), direction, 30, options);
  assert.equal(hit?.owner?.kind, 'static', 'the visible turret must not be hittable through a nearer wall');
  assert.ok(Math.abs(hit.dist - 11.75) < 1e-5);
});

test('penetrating castAll includes turret hits in distance order together with the blocking wall', t => {
  const physics = physicsFixture(t);
  tankFixture(physics, { id: 'front', z: -8 });
  tankFixture(physics, { id: 'back', z: -16 });
  wallFixture(physics, -12);
  const origin = new THREE.Vector3(0, 2, 0), direction = new THREE.Vector3(0, 0, -1);
  assert.deepEqual(physics.castAll(origin, direction, 30).map(hit => hit.owner?.kind), ['static'], 'the ray passes above both chassis');
  const hits = physics.castAll(origin, direction, 30, { shot: true });
  assert.deepEqual(hits.map(hit => hit.owner?.tank?.id ?? hit.owner?.kind), ['front', 'static', 'back']);
  for (const [index, distance] of [7, 11.75, 15].entries()) assert.ok(Math.abs(hits[index].dist - distance) < 1e-5);
  assert.deepEqual(physics.castAll(origin, direction, 10, { shot: true }).map(hit => hit.owner?.tank?.id), ['front']);
});
