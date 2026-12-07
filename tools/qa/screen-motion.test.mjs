import test from 'node:test';
import assert from 'node:assert/strict';
import { ScreenMotion } from '../../game/js/game/screenMotion.js';
import { CameraMotion, CAMERA_DEFAULTS } from '../../game/js/game/cameraMotion.js';

const cruising = { speed: 10, maxSpeed: 10, speedStrength: 0.2, nitroStrength: 0.35 };
test('speed presentation has the same time response at 30/60/144 Hz', () => {
  const values = [30, 60, 144].map(rate => {
    const motion = new ScreenMotion();
    for (let i = 0; i < rate; i++) motion.step(1 / rate, cruising);
    return motion;
  });
  for (const motion of values) {
    assert.ok(Math.abs(motion.speed - values[0].speed) < 1e-10);
    assert.ok(Math.abs(motion.nitro - values[0].nitro) < 1e-10);
  }
});
test('nitro starts gently and decays after acceleration ends', () => {
  const motion = new ScreenMotion(); motion.step(1 / 60, cruising);
  assert.ok(motion.nitro > 0 && motion.nitro < 0.03);
  for (let i = 0; i < 120; i++) motion.step(1 / 60, cruising);
  const full = motion.nitro;
  for (let i = 0; i < 36; i++) motion.step(1 / 60, { ...cruising, nitroStrength: 0 });
  assert.ok(motion.nitro > 0 && motion.nitro < full * 0.4);
  for (let i = 0; i < 360; i++) motion.step(1 / 60, { ...cruising, nitroStrength: 0 });
  assert.equal(motion.nitro, 0);
});
test('standing still cannot produce a nitro cue', () => {
  const motion = new ScreenMotion();
  for (let i = 0; i < 120; i++) motion.step(1 / 60, { ...cruising, speed: 0 });
  assert.equal(motion.speed, 0); assert.equal(motion.nitro, 0);
});
test('scope, death and inactive camera immediately suppress the cue', () => {
  for (const suppress of [{ aim: 1 }, { active: false }]) {
    const motion = new ScreenMotion();
    for (let i = 0; i < 60; i++) motion.step(1 / 60, cruising);
    motion.step(1 / 60, { ...cruising, ...suppress });
    assert.equal(motion.speed, 0); assert.equal(motion.nitro, 0);
  }
});
test('invalid input cannot inject NaN into presentation state', () => {
  const motion = new ScreenMotion(); motion.step(1 / 60, cruising);
  const before = { speed: motion.speed, nitro: motion.nitro };
  motion.step(NaN, cruising); motion.step(1 / 60, { ...cruising, speed: Infinity });
  assert.deepEqual({ speed: motion.speed, nitro: motion.nitro }, before);
});
test('new nitro FOV is optional and bounded to three degrees', () => {
  assert.equal(CAMERA_DEFAULTS.nitroFov, 3);
  const off = new CameraMotion(), on = new CameraMotion();
  const input = { speed: 0, vertical: 0, active: true, grounded: 1, fovStrength: 0, rideStrength: 0 };
  for (let i = 0; i < 600; i++) { off.step(1 / 60, { ...input, nitro: 0 }); on.step(1 / 60, { ...input, nitro: 1 }); }
  assert.equal(off.fov, 0); assert.ok(on.fov > 2.99 && on.fov <= 3);
  assert.equal(on.offset, 0); assert.equal(on.kick, 0);
});
