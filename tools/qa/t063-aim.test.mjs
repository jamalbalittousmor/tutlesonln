// Run: node --test --test-concurrency=1 tools/qa/t063-aim.test.mjs tools/qa/aim-stability.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, fixture } from './t063-aim.mjs';
const T = await import('../../game/lib/three/three.module.js');
const { barrelAngles, projectGunDirection } = await import('../../game/js/game/aiming.js');
const { settings } = await import('../../game/js/core/settings.js');
const { input } = await import('../../game/js/core/input.js');
const v = (...a) => new T.Vector3(...a), up = v(0, 1, 0), deg = 180 / Math.PI;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const hy = q => { const f = v(0, 0, -1).applyQuaternion(q); return Math.atan2(-f.x, -f.z); };

test('long muzzle at minimum depth: exact requested geometry intersects the target on tilted hulls', () => {
  let maxMiss = 0, legacyMiss = 0;
  for (const euler of [[0, 0, 0], [.2, .4, .3], [-.3, 2.9, -.4], [.3, -3.1, .2]]) {
    const q = new T.Quaternion().setFromEuler(new T.Euler(...euler, 'YXZ'));
    for (const localMuzzle of [v(0, 0, -8), v(.4, .2, -8), v(-.5, -.1, -3)]) {
      for (const targetLocal of [v(0, 1, -10), v(5, 1, -12), v(-4, -.5, -11), v(.1, .2, 15)]) {
        const pivot = v(10, 2, -7), target = targetLocal.clone().applyQuaternion(q).add(pivot);
        const muzzle = localMuzzle.clone().applyAxisAngle(up, 1.2).applyQuaternion(q).add(pivot);
        const saved = [target.clone(), muzzle.clone(), q.clone(), pivot.clone(), localMuzzle.clone()];
        const solved = barrelAngles(target, muzzle, q, pivot, localMuzzle);
        for (const phase of [-2.1, 0, 2.8]) {
          const otherMuzzle = localMuzzle.clone().applyAxisAngle(up, phase).applyQuaternion(q).add(pivot);
          assert.deepEqual(barrelAngles(target, otherMuzzle, q, pivot, localMuzzle), solved,
            'a constant target cannot feed the current turret phase back into its request');
        }
        for (const exact of [false, true]) {
          const a = exact ? barrelAngles(target, muzzle, q, pivot, localMuzzle) : barrelAngles(target, muzzle, q);
          const localYaw = wrap(a.yaw - hy(q));
          const origin = localMuzzle.clone().applyAxisAngle(up, localYaw).applyQuaternion(q).add(pivot);
          const direction = v(0, Math.sin(a.pitch), -Math.cos(a.pitch)).applyAxisAngle(up, localYaw).applyQuaternion(q);
          const delta = target.clone().sub(origin), miss = delta.clone().cross(direction).length();
          if (exact) { maxMiss = Math.max(maxMiss, miss); assert.ok(delta.dot(direction) > 0); }
          else legacyMiss = Math.max(legacyMiss, miss);
        }
        assert.deepEqual([target, muzzle, q, pivot, localMuzzle], saved, 'solver must not mutate any input');
      }
    }
  }
  assert.ok(maxMiss < 1e-8, `exact miss ${maxMiss}m`);
  assert.ok(legacyMiss > 1, 'negative control must detect a physical miss in legacy point-origin angles');
});

test('30/60/144: real fixed edge exposes legacy cycle; exact helper removes it without changing camera hit', () => {
  for (const hz of [30, 60, 144]) {
    const old = simulate('edge-rest', hz), fixed = simulate('edge-rest', hz, 'production');
    assert.ok(old.summary.actualYaw.span >= 1.49);
    assert.ok(old.summary.actualYaw.reversals >= 58);
    assert.ok(old.summary.stableX.span > 13);
    assert.equal(old.summary.ownerChanges, 0);
    assert.ok(old.rows.every(r => v(...r.hit).distanceTo(v(...old.rows[0].hit)) < 1e-5),
      'constant real edge: Rapier float noise stays below 10 micrometres');
    assert.ok(fixed.summary.actualYaw.span < 1e-6); assert.equal(fixed.summary.actualYaw.reversals, 0);
    assert.ok(fixed.summary.stableX.span < 1e-6);
    assert.deepEqual(fixed.rows.map(r => r.hit), old.rows.map(r => r.hit));
    assert.deepEqual(fixed.rows.map(r => r.hitOwner), old.rows.map(r => r.hitOwner));
    assert.ok(fixed.rows.every(r => r.hitOwner === 'near' && !r.blocked));
    assert.ok(fixed.rows.every(r => r.lineMiss < 1e-5 && r.along > 0), 'constant reachable steering point lies on actual barrel ray');
    for (const scene of ['oblique-far', 'open-drive']) {
      const control = simulate(scene, hz);
      assert.ok(control.summary.actualYaw.span < 1e-6); assert.equal(control.summary.actualYaw.reversals, 0);
    }
  }
});

test('30/60/144: drive across real edge preserves near/far transition; blocked obstacle remains exact', () => {
  for (const hz of [30, 60, 144]) {
    const old = simulate('edge-drive', hz), fixed = simulate('edge-drive', hz, 'production');
    assert.equal(old.summary.ownerChanges, 1); assert.equal(fixed.summary.ownerChanges, 1);
    assert.deepEqual(fixed.rows.map(r => r.hit), old.rows.map(r => r.hit));
    assert.ok(fixed.summary.stableX.span < 1, 'bounded remaining temporal parallax, not a claim of zero moving jitter');
    assert.ok(old.summary.stableX.span > 15);
    if (hz === 144) assert.ok(fixed.summary.heldYawFrames > 100, 'negative control detects turret fixed-tick holds');
    const blocked = simulate('blocked-rest', hz, 'candidate');
    assert.equal(blocked.summary.blockedFrames, hz * 2);
    assert.ok(blocked.rows.every(r => /\bblock\b/.test(r.markerClass)));
    assert.ok(blocked.summary.stableX.span < 1e-6);
    const target = simulate('target-drive', hz, 'candidate');
    assert.ok(target.summary.ownerChanges >= 4, 'real moving collider enters and exits the camera ray');
    assert.ok(target.summary.targetFrames > 0 && target.summary.targetFrames < hz * 2);
    assert.ok(target.rows.every(r => r.target === /\block\b/.test(r.markerClass)), 'current predicted owner sets HUD colour');
  }
});

test('production barrelDir and HUD direction agree with independent homogeneous projection on tilted hull', () => {
  const saved = { ...settings.v }, rig = fixture('tilt-rest'), { t, b, hud } = rig;
  try {
    t.gunPitch = .12; t.turretYaw = .4; t.update(0, 1);
    b.updateCamera(0, 1); b.updateAim(); hud.updateAim(0, false);
    const fwd = v(0, 0, -1).applyAxisAngle(up, t.turretYaw).applyQuaternion(t.root.quaternion);
    const right = v(1, 0, 0).applyAxisAngle(up, t.turretYaw).applyQuaternion(t.root.quaternion);
    const direction = fwd.clone().applyAxisAngle(right, t.gunPitch);
    assert.ok(direction.distanceTo(t.weapon.barrelDir(t.turretDir())) < 1e-12);
    const clip = new T.Vector4(...direction.toArray(), 0).applyMatrix4(b.cam.matrixWorldInverse).applyMatrix4(b.cam.projectionMatrix);
    const screen = hud.directionToScreen(direction);
    assert.ok(Math.abs(screen.x - (clip.x / clip.w * .5 + .5) * 1280) < 1e-9);
    assert.ok(Math.abs(screen.y - (-clip.y / clip.w * .5 + .5) * 720) < 1e-9);
    const before = projectGunDirection(direction, b.cam);
    b.cam.position.add(v(20, 5, -8)); b.cam.updateMatrixWorld(true);
    assert.ok(projectGunDirection(direction, b.cam).distanceTo(before) < 1e-12);
    b.cam.fov = 40; b.cam.updateProjectionMatrix();
    assert.ok(projectGunDirection(direction, b.cam).distanceTo(before) > .01, 'new FOV responds immediately');
  } finally { rig.dispose(); Object.assign(settings.v, saved); }
});

test('physical/render pose mismatch is observable; mixing them biases a tilted solution', () => {
  const rig = fixture('tilt-drive'), { t, b } = rig;
  try {
    for (let i = 0; i < 90; i++) rig.tick();
    t.update(0, .2); b.updateCamera(0, .2); b.updateAim();
    const physicalPivot = t.hullPart.mount.clone().applyQuaternion(t.curQuat).add(t.curPos);
    const renderPivot = t.turretPivot.getWorldPosition(v());
    const pure = barrelAngles(b.aimSteering, t.worldMuzzle(), t.curQuat, physicalPivot, t.turretPart.muzzles[0]);
    const mixed = barrelAngles(b.aimSteering, t.worldMuzzle(), t.curQuat, renderPivot, t.turretPart.muzzles[0]);
    assert.ok(t.curQuat.angleTo(t.root.quaternion) * deg > .1);
    assert.ok(Math.abs(wrap(pure.yaw - mixed.yaw)) > 1e-5 || Math.abs(pure.pitch - mixed.pitch) > 1e-5);
  } finally { rig.dispose(); }
});

test('RMB freezes existing request after exact callsite; no solver override on lock, keyboard or Shaft', () => {
  const rig = fixture('long-near'), { t, b } = rig;
  try {
    t.gunPitch = .1; input.mouse.locked = true;
    for (const buttons of [2, 6]) {
      input.mouse.buttons = buttons; b.readPlayerInput(1 / 60);
      assert.equal(t.input.turretTo, null); assert.equal(t.input.gunPitch, .1);
      assert.equal(b.turretLocked, true); assert.equal(b.tcam.focusAim, buttons === 6);
    }
    input.mouse.buttons = 0; settings.v.cMode = 'keyboard'; b.readPlayerInput(1 / 60);
    assert.equal(t.input.turretTo, null); assert.equal(t.input.gunPitch, null);
    settings.v.cMode = 'mouse'; t.weapon.scoping = true; b.readPlayerInput(1 / 60);
    assert.equal(t.input.turretTo, null); assert.equal(t.input.gunPitch, null);
  } finally { rig.dispose(); input.clear(); input.mouse.locked = false; }
});
