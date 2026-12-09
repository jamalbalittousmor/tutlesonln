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

test('full focus suppresses the entire speed/acceleration/nitro FOV target at 30/60/144 Hz', () => {
  for (const hz of [30, 60, 144]) {
    const motion = new CameraMotion();
    for (let i = 0; i < 4 * hz; i++) {
      motion.step(1 / hz, { speed: i / hz * 5, maxSpeed: 10, nitro: 1, aim: 1, grounded: 1 });
      assert.equal(motion.fov, 0, 'established focus has no FOV excitation, even during acceleration');
    }
  }
});

test('entering focus decays smoothly and releasing restores the same optional nitro FOV envelope', () => {
  const results = [];
  for (const hz of [30, 60, 144]) {
    const motion = new CameraMotion(), dt = 1 / hz;
    const sample = { speed: 13, maxSpeed: 10, nitro: 0.5, grounded: 1, rideStrength: 0 };
    for (let i = 0; i < 4 * hz; i++) motion.step(dt, sample);
    const warm = motion.fov; assert.ok(warm > 9.49 && warm <= 9.5);
    motion.step(dt, { ...sample, aim: 1 });
    assert.ok(motion.fov > 0 && motion.fov < warm, 'no instantaneous lens snap');
    assert.ok(Math.abs(motion.fov - warm * Math.exp(-3 * dt)) < 1e-12);
    for (let i = 1; i < 4 * hz; i++) motion.step(dt, { ...sample, aim: 1 });
    const focused = motion.fov; assert.ok(focused < 0.00006, 'no residual 1.5 degree nitro plateau');
    motion.step(dt, sample); assert.ok(motion.fov > focused && motion.fov < 9.5);
    for (let i = 1; i < 4 * hz; i++) motion.step(dt, sample);
    results.push({ warm, focused, released: motion.fov });
    assert.ok(motion.fov > 9.49 && motion.fov < 9.5);
  }
  for (const phase of ['warm', 'focused', 'released']) for (const row of results) assert.ok(Math.abs(row[phase] - results[0][phase]) < 1e-10);
});

test('partial focus scales the whole FOV while aim-zero and default nitro-zero keep their established response', () => {
  for (const hz of [30, 60, 144]) for (const nitro of [0, 0.5, 1]) {
    const normal = new CameraMotion(), focused = new CameraMotion();
    for (let i = 0; i < 4 * hz; i++) {
      const sample = { speed: i / hz * 5, maxSpeed: 10, nitro, fovStrength: 0.7, grounded: 1 };
      normal.step(1 / hz, sample); focused.step(1 / hz, { ...sample, aim: 0.4 });
      assert.ok(Math.abs(focused.fov - normal.fov * 0.6) < 1e-10);
    }
    const steady = new CameraMotion();
    for (let i = 0; i < 4 * hz; i++) steady.step(1 / hz, { speed: 10, maxSpeed: 10, nitro });
    const expected = (8 + 3 * nitro) * (1 - Math.exp(-3 * 4));
    assert.ok(Math.abs(steady.fov - expected) < 1e-10);
  }
});

test('out-of-range focus is clamped, invalid focus is ignored, and inactive cameras decay without nitro excitation', () => {
  for (const [aim, expected] of [[-10, 0], [10, 1], [-Infinity, 0], [Infinity, 1]]) {
    const actual = new CameraMotion(), reference = new CameraMotion();
    for (let i = 0; i < 180; i++) {
      const sample = { speed: i / 20, vertical: Math.sin(i / 30), maxSpeed: 10, nitro: 0.5, grounded: 1 };
      actual.step(1 / 60, { ...sample, aim }); reference.step(1 / 60, { ...sample, aim: expected });
    }
    assert.deepEqual(actual, reference);
  }
  for (const hz of [30, 60, 144]) {
    const motion = new CameraMotion(); motion.step(1 / hz, { speed: 10, nitro: 1 });
    const before = { ...motion };
    motion.step(1 / hz, { speed: 11, aim: NaN }); assert.deepEqual({ ...motion }, before);
    const previous = motion.fov;
    for (let i = 0; i < hz; i++) motion.step(1 / hz, { speed: 13, nitro: 1, active: false });
    assert.ok(Math.abs(motion.fov - previous * Math.exp(-3)) < 1e-12);
  }
});

test('the focus fix preserves the existing nitro-to-ride multiplier', () => {
  for (const aim of [0, 0.5, 1]) {
    const off = new CameraMotion(), on = new CameraMotion();
    const sample = { speed: 5, vertical: 0, grounded: 1, aim };
    off.step(1 / 60, sample); on.step(1 / 60, sample);
    off.step(1 / 60, { ...sample, vertical: 0.1, nitro: 0 });
    on.step(1 / 60, { ...sample, vertical: 0.1, nitro: 1 });
    assert.ok(Math.abs(off.offset) > 0); assert.ok(Math.abs(on.offset / off.offset - 1.45) < 1e-10);
  }
});
