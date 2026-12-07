// T-060: real aim helpers, weapon prediction and HUD methods; no WebGL or OS input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./game-loader.mjs', { parentURL: import.meta.url });
const THREE = await import('../../game/lib/three/three.module.js');
const { steeringPoint, stableSteeringPoint, barrelAngles, projectGunDirection } = await import('../../game/js/game/aiming.js');
globalThis.window = new EventTarget();
globalThis.document = new EventTarget();
const [{ Hud }, { createWeapon }, { settings }, { input }, { Battle }] = await Promise.all([
  import('../../game/js/ui/hud.js'), import('../../game/js/game/weapons.js'), import('../../game/js/core/settings.js'),
  import('../../game/js/core/input.js'), import('../../game/js/game/battle.js'),
]);

const C = new THREE.Vector3(0, 2.5, 8), V = new THREE.Vector3(0, 0, -1);
const P = new THREE.Vector3(0, 2, 0), M = new THREE.Vector3(0, 2, -3);
const wall = new THREE.Vector3(0, 2.5, -.25), far = C.clone().addScaledVector(V, 100);
const identity = new THREE.Quaternion(), hzValues = [30, 60, 144];
const pitch = point => barrelAngles(point, M, identity).pitch;
const degrees = angle => angle * 180 / Math.PI;
function evolve(hit, previous, seconds, hz) {
  let result, remaining = seconds;
  while (remaining > 1e-12) {
    const dt = Math.min(1 / hz, remaining);
    result = stableSteeringPoint(C, V, hit, P, 3, previous, dt);
    previous = result.state; remaining -= dt;
  }
  return result;
}

test('wall to distant tank releases convergence continuously and finishes exactly at 30/60/144 fps', async t => {
  const rawNear = steeringPoint(C, V, wall, P, 3), rawFar = steeringPoint(C, V, far, P, 3);
  const legacyJump = pitch(rawNear) - pitch(rawFar);
  assert.ok(degrees(legacyJump) > 13, 'fixture must expose the real steering jump');
  for (const hz of hzValues) await t.test(String(hz), () => {
    const initial = stableSteeringPoint(C, V, wall, P, 3, null, 0);
    const original = structuredClone(initial.state), originalWall = wall.clone(), originalFar = far.clone();
    Object.freeze(initial.state);
    const held = stableSteeringPoint(C, V, far, P, 3, initial.state, 0);
    assert.ok(held.point.distanceTo(rawNear) < 1e-10, 'a new hit must not teleport depth at zero elapsed time');
    const first = evolve(far, initial.state, 1 / hz, hz);
    assert.ok(pitch(first.point) < pitch(rawNear) && pitch(first.point) > pitch(rawFar));
    assert.ok(pitch(rawNear) - pitch(first.point) < legacyJump * .5, 'first frame must not consume the old depth discontinuity');
    let previous = initial.state, last = pitch(rawNear), result;
    for (let frame = 0; frame < Math.ceil(hz * .6); frame++) {
      result = stableSteeringPoint(C, V, far, P, 3, previous, 1 / hz); previous = result.state;
      const current = pitch(result.point);
      assert.ok(current <= last + 1e-12 && current >= pitch(rawFar) - 1e-12, 'release must not overshoot');
      assert.ok(result.point.clone().sub(C).cross(V).length() < 1e-10, 'convergence must stay on the current view ray');
      last = current;
    }
    assert.ok(result.point.distanceTo(rawFar) < 1e-10, 'retained depth must end exactly on the real distant target');
    assert.equal(result.state.velocity, 0);
    assert.deepEqual(initial.state, original, 'the caller owns the immutable previous state');
    assert.ok(wall.equals(originalWall) && far.equals(originalFar), 'actual hits must never be filtered or mutated');
  });
});

test('inverse-depth response agrees at equal times across frame rates; clear sky also settles', () => {
  const initial = stableSteeringPoint(C, V, wall, P, 3, null, 0);
  for (const seconds of [.1, .2]) {
    const samples = hzValues.map(hz => evolve(far, initial.state, seconds, hz));
    for (const sample of samples) assert.ok(sample.point.distanceTo(samples[0].point) < 1e-9);
  }
  const rawClear = steeringPoint(C, V, null, P, 3);
  for (const hz of hzValues) {
    const result = evolve(null, initial.state, .8, hz);
    assert.ok(result.point.distanceTo(rawClear) < 1e-9);
    const back = evolve(wall, result.state, .8, hz);
    assert.ok(back.point.distanceTo(initial.point) < 1e-9, 'new near cover must remain safe');
  }
});

test('depth stays relative to the pivot, respects the muzzle guard and follows new view direction immediately', () => {
  const initial = stableSteeringPoint(C, V, wall, P, 3, null, 0);
  for (const along of [-4, 0, 4]) {
    const moved = C.clone().addScaledVector(V, along);
    const result = stableSteeringPoint(moved, V, far, P, 3, initial.state, 1 / 60);
    const baseline = stableSteeringPoint(C, V, far, P, 3, initial.state, 1 / 60);
    assert.ok(result.point.distanceTo(baseline.point) < 1e-10);
  }
  const rotated = new THREE.Vector3(.5, -.1, -1).normalize();
  const currentHit = C.clone().addScaledVector(rotated, 50);
  const result = stableSteeringPoint(C, rotated, currentHit, P, 3, initial.state, 0);
  assert.ok(result.point.clone().sub(C).cross(rotated).length() < 1e-10, 'mouse direction must not inherit a smoothed yaw');
  for (const reach of [1, 3, 8]) {
    const guarded = stableSteeringPoint(C, V, wall, P, reach, initial.state, 1 / 60);
    const forwardDepth = guarded.point.clone().sub(P).dot(V);
    assert.ok(forwardDepth >= Math.max(4, reach + 2) - 1e-10);
  }
  const invalid = stableSteeringPoint(C, V, far, P, 3, { inverseDepth: NaN, velocity: Infinity }, 1 / 60);
  assert.ok(invalid.point.distanceTo(steeringPoint(C, V, far, P, 3)) < 1e-10);
});

function camera() {
  const cam = new THREE.PerspectiveCamera(90, 16 / 9, .45, 2600);
  cam.position.copy(C); cam.lookAt(C.clone().add(V)); cam.updateMatrixWorld(true);
  return cam;
}
test('vanishing point uses rotation and projection, never collision depth or camera position', () => {
  const cam = camera(), barrel = new THREE.Vector3(.1, .05, -1).normalize();
  const ndc = projectGunDirection(barrel, cam), original = barrel.clone();
  for (const translation of [new THREE.Vector3(100, 20, -50), new THREE.Vector3(-8, 0, 4)]) {
    cam.position.copy(translation); cam.updateMatrixWorld(true);
    assert.ok(projectGunDirection(barrel, cam).distanceTo(ndc) < 1e-12);
  }
  cam.fov = 60; cam.updateProjectionMatrix();
  const zoomed = projectGunDirection(barrel, cam);
  assert.ok(Math.abs(zoomed.x) > Math.abs(ndc.x) && Math.abs(zoomed.y) > Math.abs(ndc.y));
  assert.ok(barrel.equals(original));
  assert.equal(projectGunDirection(new THREE.Vector3(0, 0, 1), cam), null, 'behind-camera direction is not a fabricated hit');
  assert.equal(projectGunDirection(new THREE.Vector3(), cam), null);
  assert.equal(projectGunDirection(new THREE.Vector3(NaN, 0, -1), cam), null);
});

test('view and barrel pass the yaw wrap without a marker jump or a long turret turn', () => {
  let previousNdc, previousYaw, state;
  for (const yaw of [179.9, 180, -179.9].map(x => x * Math.PI / 180)) {
    const direction = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const cam = camera(); cam.lookAt(C.clone().add(direction)); cam.updateMatrixWorld(true);
    const ndc = projectGunDirection(direction, cam);
    assert.ok(ndc.length() < 1e-12);
    const result = stableSteeringPoint(C, direction, C.clone().addScaledVector(direction, 100), P, 3, state, 1 / 60);
    state = result.state;
    const request = barrelAngles(result.point, P, identity).yaw;
    if (previousNdc) {
      assert.ok(ndc.distanceTo(previousNdc) < 1e-12);
      assert.ok(Math.abs(Math.atan2(Math.sin(request - previousYaw), Math.cos(request - previousYaw))) < .002);
    }
    previousNdc = ndc; previousYaw = request;
  }
});

function element() {
  const classes = new Set();
  return {
    style: {}, textContent: '', title: '', attributes: {},
    set className(value) { classes.clear(); for (const cls of value.split(/\s+/)) if (cls) classes.add(cls); },
    get className() { return [...classes].join(' '); },
    classList: {
      toggle(cls, on) { if (on ?? !classes.has(cls)) classes.add(cls); else classes.delete(cls); },
      remove(cls) { classes.delete(cls); }, contains(cls) { return classes.has(cls); },
    },
    setAttribute(key, value) { this.attributes[key] = value; },
  };
}
function hudFixture() {
  const rect = { left: 10, top: 20, width: 1280, height: 720 };
  const t = { alive: true, body: {}, isPlayer: true, gunPitch: .1, curQuat: identity, input: {},
    ts: { id: 'smoky', kind: 'shot', maxDist: 250 },
    worldMuzzle: () => M.clone(), turretPivot: { getWorldPosition: out => out.copy(P) },
    turretDir: (out = new THREE.Vector3()) => out.copy(V),
    turretRight: (out = new THREE.Vector3()) => out.set(1, 0, 0),
  };
  const b = { player: t, cam: camera(), cfg: {}, state: 'play', tcam: { mode: 'follow', mouseStyle: true },
    physics: { cast() { throw Error('HUD must not raycast'); } }, canDamage: (p, target) => target.team !== 'ally' };
  t.weapon = createWeapon(t, b); t.weapon.predict = () => { throw Error('HUD must not predict'); };
  const hud = Object.assign(Object.create(Hud.prototype), { b, hitT: 0,
    app: { R: { canvas: { getBoundingClientRect: () => rect } } },
    root: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    crossEl: element(), markEl: element(), markRl: element(), snipeEl: element(), snipeZ: element(), hitEl: element(),
  });
  return { hud, b, t };
}

test('real HUD keeps stable circle fixed while unsmoothed blocked/target status changes', () => {
  settings.setMany({ pGunMarker: 'stable', pBarrelMark: false, pCrosshair: false });
  const { hud, b, t } = hudFixture();
  b.gunMarker = { point: C.clone().addScaledVector(V, -2), blocked: true, tank: null };
  const obstruction = b.gunMarker.point.clone();
  hud.updateAim(1 / 60, false);
  const at = hud.markEl.style.transform;
  assert.equal(hud.markEl.classList.contains('hidden'), false, 'blocked point behind the eye cannot hide a visible barrel direction');
  assert.equal(hud.markEl.classList.contains('block'), true);
  assert.equal(hud.markEl.classList.contains('ready'), true);
  assert.ok(b.gunMarker.point.equals(obstruction));
  b.gunMarker.point.copy(wall); hud.updateAim(1 / 60, false);
  assert.equal(hud.markEl.style.transform, at, 'a wall behind the muzzle cannot reverse the real barrel direction');
  b.gunMarker = { point: far.clone().setX(4), tank: { team: 'enemy' } };
  const actualHit = b.gunMarker.point.clone();
  hud.updateAim(1 / 30, false);
  assert.equal(hud.markEl.style.transform, at);
  assert.equal(hud.markEl.classList.contains('lock'), true);
  assert.equal(hud.markEl.classList.contains('block'), false);
  assert.equal(hud.markEl.classList.contains('ready'), true, 'status changes must retain the ready reload ring');
  assert.ok(b.gunMarker.point.equals(actualHit), 'the stable circle must not replace the actual point');
  b.gunMarker.tank = { team: 'ally' }; hud.updateAim(1 / 144, false);
  assert.equal(hud.markEl.style.transform, at); assert.equal(hud.markEl.classList.contains('ally'), true);
  b.gunMarker = null; hud.updateAim(1 / 60, false);
  assert.equal(hud.markEl.style.transform, at, 'a barrel direction exists before a collision sample');
  t.gunPitch = .2; hud.updateAim(1 / 60, false);
  assert.notEqual(hud.markEl.style.transform, at, 'manual elevation must come from actual weapon.barrelDir');
  const beforeCameraTurn = hud.markEl.style.transform;
  b.cam.rotation.y = .1; // no renderer/matrix update between input and this HUD tick
  hud.updateAim(1 / 60, false);
  assert.notEqual(hud.markEl.style.transform, beforeCameraTurn, 'HUD must project the current camera rotation');
});

test('geometry HUD projects the real point immediately; both modes keep the keyboard circle and Shaft overlay', () => {
  const { hud, b } = hudFixture();
  settings.setMany({ pGunMarker: 'geometry', pBarrelMark: false });
  b.gunMarker = { point: new THREE.Vector3(0, 2, -4), blocked: true };
  hud.updateAim(1 / 60, false); const nearTransform = hud.markEl.style.transform;
  b.gunMarker.point.set(0, 2, -100); hud.updateAim(1 / 60, false);
  const sp = hud.toScreen(b.gunMarker.point, 0);
  assert.equal(hud.markEl.style.transform, `translate(${sp.x.toFixed(1)}px,${sp.y.toFixed(1)}px)`);
  assert.notEqual(hud.markEl.style.transform, nearTransform, 'geometry must not screen-lerp the actual hit');
  b.tcam.mouseStyle = false;
  for (const mode of ['stable', 'geometry']) {
    settings.set('pGunMarker', mode); hud.updateAim(1 / 60, false);
    assert.equal(hud.markEl.classList.contains('hidden'), false);
    assert.equal(hud.markEl.classList.contains('kb'), true);
  }
  hud.scopeEl = element(); hud.scopeEl.className = 'scope';
  hud.updateAim(1 / 60, true);
  assert.equal(hud.scopeEl.className, 'scope', 'the existing Shaft scope overlay is untouched');
});

test('RMB input still overrides convergence and freezes hull-relative yaw/pitch; MMB stays independent', () => {
  const { b, t } = hudFixture();
  Object.setPrototypeOf(b, Battle.prototype);
  Object.assign(b.tcam, { oYaw: 0, oPitch: 0, sniper: false });
  b.orbitInput = () => {}; b.aimPoint = far.clone(); b.aimSteering = far.clone();
  b.updateAimTarget = () => {}; t.turretYaw = .3;
  input.clear(); input.enabled = true; input.mouse.locked = true;
  try {
    for (const buttons of [2, 6]) {
      const e = new Event('mousedown', { cancelable: true }); Object.assign(e, { buttons }); window.dispatchEvent(e);
      b.readPlayerInput(1 / 60);
      assert.equal(b.turretLocked, true); assert.equal(t.input.turretTo, null);
      assert.equal(t.input.gunPitch, t.gunPitch); assert.equal(t.input.turret, 0); assert.equal(t.turretYaw, .3);
      assert.equal(b.tcam.focusAim, buttons === 6);
    }
  } finally { input.clear(); input.mouse.locked = false; }
});

test('predict removes only HUD distance metadata and retains physical ray distances/ranges', () => {
  for (const kind of ['shot', 'stream', 'beam', 'blocked']) {
    const { t, b } = hudFixture(), calls = [], point = new THREE.Vector3(0, 2, -10);
    const hit = { point, dist: 7, owner: { kind: 'static' } };
    t.ts = { id: 'smoky', kind: kind === 'blocked' ? 'shot' : kind, maxDist: kind === 'stream' ? undefined : kind === 'beam' ? 10 : 250, range: [15, 20, 0] };
    b.physics.cast = (origin, dir, max, options) => { calls.push({ max, options }); return options.staticOnly ? (kind === 'blocked' ? hit : null) : hit; };
    const weapon = createWeapon(t, b), prediction = weapon.predict();
    assert.equal(Object.hasOwn(prediction, 'dist'), false);
    assert.ok(prediction.point.equals(point)); assert.notStrictEqual(prediction.point, point);
    assert.equal(hit.dist, 7, 'collision distance is still part of the physics API');
    if (kind === 'blocked') assert.equal(prediction.blocked, true);
    else assert.equal(calls.at(-1).max, kind === 'stream' ? 20 : kind === 'beam' ? 10 : 250);
  }
});
