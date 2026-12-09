// Camera response consumes completed physics samples and renders their envelope.
// Includes isolated numeric checks, the real Battle hook and Hornet/Rapier traces.
import assert from 'node:assert/strict';
import test from 'node:test';
import { THREE as T, Physics, chassis } from './gameModules.mjs';
import { CameraMotion } from '../../game/js/game/cameraMotion.js';
globalThis.window = { addEventListener() {}, performance: globalThis.performance };
globalThis.document = { addEventListener() {} };
const { Battle } = await import('../../game/js/game/battle.js');
const { TankCamera } = await import('../../game/js/game/camera.js');
const { applyPhysicsTuning } = await import('../../game/js/game/tank.js');
const { settings } = await import('../../game/js/core/settings.js');
await applyPhysicsTuning();

const STEP = 1 / 60;
const source = motion => [motion.lastSpeed, motion.lastVertical, motion.sourceFov, motion.sourceOffset,
  motion.velocity, motion.sampleCount, motion.previousResponse.fov, motion.previousResponse.offset,
  motion.currentResponse.fov, motion.currentResponse.offset];

function valuesAt(tick) {
  let speed = tick < 120 ? 0 : Math.min(10, (tick - 120) * 5 * STEP);
  // A one-tick speed impulse and two adjacent vertical/contact changes exercise
  // samples which can fall between callbacks on 30/144 Hz render schedules.
  if (tick === 337) speed = 1;
  const vertical = tick === 241 ? -2 : 0;
  return { speed, vertical, maxSpeed: 10, grounded: tick >= 180 && tick < 500 ? 1 : 0,
    active: true, aim: tick >= 390 && tick < 450 ? 1 : 0, fovStrength: 1,
    rideStrength: 0.65, nitro: tick >= 300 && tick < 420 ? 1 : 0 };
}

function runAtRenderRate(hz, samples) {
  const motion = new CameraMotion(), dt = 1 / hz, rendered = [], trace = [];
  let acc = 0, tick = 0;
  for (let frame = 1; frame <= samples.length * hz / 60; frame++) {
    acc += dt;
    while (acc + 1e-12 >= STEP && tick < samples.length) {
      motion.sample(STEP, samples[tick++]);
      trace.push(source(motion));
      acc = Math.max(0, acc - STEP);
    }
    motion.render(dt, acc / STEP);
    if ((frame * 6) % hz === 0) rendered.push([motion.fov, motion.offset]); // common interval: 1/6 s
  }
  assert.equal(tick, samples.length, `${hz} Hz render consumed every fixed sample`);
  return { trace, rendered };
}

function compareCadences(samples) {
  const runs = [30, 60, 144].map(hz => runAtRenderRate(hz, samples));
  const [reference, ...others] = runs;
  for (const run of others) {
    assert.equal(JSON.stringify(run.trace), JSON.stringify(reference.trace), 'entire source response trace');
    assert.equal(run.rendered.length, reference.rendered.length);
    for (const [i, row] of run.rendered.entries()) for (const [j, value] of row.entries())
      assert.ok(Math.abs(value - reference.rendered[i][j]) < 1e-12, 'interpolated FOV/ride at the same time');
  }
  const legacy = new CameraMotion();
  for (const [i, sample] of samples.entries()) {
    legacy.step(STEP, sample);
    assert.deepEqual(reference.trace[i].slice(0, 5), [legacy.lastSpeed, legacy.lastVertical, legacy.fov, legacy.offset, legacy.velocity]);
  }
}

test('every source response is byte-identical at 30/60/144 Hz and time-aligned FOV/ride interpolate equally', () => {
  compareCadences(Array.from({ length: 660 }, (_, i) => valuesAt(i + 1)));
});

test('odd/even one-tick speed and ride impulses survive independently of render phase', () => {
  for (const pulseTick of [337, 338]) {
    const motion = new CameraMotion();
    for (let tick = 1; tick <= pulseTick + 3; tick++) {
      const v = { speed: tick === pulseTick ? 3 : 0, vertical: tick === pulseTick ? -2 : 0, grounded: 1 };
      motion.sample(STEP, v);
      // Include zero, one and multiple fixed ticks between render calls.
      if (tick % 2 === 0) motion.render(1 / 144, 0.5);
    }
    assert.ok(motion.currentResponse.fov > 0, `FOV impulse at physics tick ${pulseTick}`);
    assert.notEqual(motion.currentResponse.offset, 0, `ride impulse at physics tick ${pulseTick}`);
  }
});

test('render interpolation is exact and never feeds its presentation value back into physics state', () => {
  const motion = new CameraMotion();
  motion.sample(STEP, { speed: 0, vertical: 0 });
  motion.sample(STEP, { speed: 5, vertical: -1, grounded: 1 });
  const before = source(motion), from = { ...motion.previousResponse }, to = { ...motion.currentResponse };
  for (const alpha of [0, .25, .5, .75, 1]) {
    motion.render(1 / 144, alpha);
    assert.equal(motion.fov, from.fov + (to.fov - from.fov) * alpha);
    assert.equal(motion.offset, from.offset + (to.offset - from.offset) * alpha);
    assert.deepEqual(source(motion), before, 'render output must not change source integrator or samples');
  }
});

test('snapshot rebase prevents a correction spike while retaining the current response envelope', () => {
  const motion = new CameraMotion();
  for (let tick = 1; tick <= 180; tick++) motion.sample(STEP, { speed: Math.min(10, tick / 60 * 5), vertical: 0, maxSpeed: 10 });
  const envelope = motion.sourceFov;
  motion.rebase(9, 2);
  motion.sample(STEP, { speed: 9, vertical: 2, maxSpeed: 10 });
  assert.ok(motion.sourceFov > 0 && motion.sourceFov < envelope, 'rebase retains and smoothly evolves the FOV envelope');
  assert.equal(motion.sourceOffset, 0, 'vertical snapshot discontinuity is not treated as a fresh derivative');
  const count = motion.sampleCount;
  motion.rebase(11, -1);
  assert.equal(motion.sampleCount, count, 'rebase is not an extra physics sample');
});

test('zero-step renders and invalid samples do not advance physics response', () => {
  const motion = new CameraMotion(); motion.sample(STEP, { speed: 2, vertical: 0 });
  const before = source(motion); motion.render(0, .75); motion.render(1 / 144, .25);
  assert.deepEqual(source(motion), before);
  motion.sample(0, { speed: 9, vertical: 3 });
  motion.sample(NaN, { speed: 9, vertical: 3 });
  assert.deepEqual(source(motion), before);
});

test('the production Battle.step samples once after physics/postStep and before expiring entry-tick nitro', () => {
  const b = Object.create(Battle.prototype), cam = new T.PerspectiveCamera();
  const tc = new TankCamera(b, cam), velocity = { x: 0, y: 0, z: 0 }, order = [];
  const t = { alive: true, hs: { speed: 10 }, grounded: 0, effects: { nitro: STEP }, input: { steer: 0 },
    body: { linvel: () => velocity }, weapon: null,
    physicsStep() { velocity.z = -5; order.push('physics'); }, postStep() { this.grounded = 1; order.push('postStep'); },
    ageSupplyEffects(dt) { order.push('age'); this.effects.nitro = Math.max(0, this.effects.nitro - dt); } };
  Object.assign(b, { tcam: tc, player: t, tanks: [t], bots: [], state: 'play', cfg: { net: false }, netTick: 0, time: 0, disposed: false,
    netSync: null, projectiles: { step() { order.push('projectiles'); } }, physics: { step() { order.push('world'); } },
    stepStatus() { order.push('status'); } });
  const sample = tc.samplePhysics.bind(tc); tc.samplePhysics = (tank, dt) => { order.push('camera'); return sample(tank, dt); };
  const speedFov = settings.v.cSpeedFov, nitroFov = settings.v.cNitroFov;
  try {
    settings.v.cSpeedFov = 0; settings.v.cNitroFov = .5;
    Battle.prototype.step.call(b, STEP);
    assert.deepEqual(order, ['physics', 'projectiles', 'world', 'postStep', 'status', 'camera', 'age']);
    assert.equal(tc.motion.sampleCount, 1);
    assert.equal(tc.motion.lastSpeed, 5);
    assert.equal(t.effects.nitro, 0);
    const expected = tc.motion.tuning.nitroFov * .5 * (1 - Math.exp(-tc.motion.tuning.fovResponse * STEP));
    assert.equal(tc.motion.currentResponse.fov, expected, 'only nitro contributes for this complete entry tick');
    Battle.prototype.step.call(b, STEP);
    assert.equal(tc.motion.sampleCount, 2, 'exactly one camera source sample per production world step');
    assert.ok(tc.motion.currentResponse.fov < expected, 'subsequent expired tick starts decay');
  } finally { settings.v.cSpeedFov = speedFov; settings.v.cNitroFov = nitroFov; }
});

test('the real Hornet drop/drive trace retains every response at 30/60/144 Hz without touching the world', async () => {
  const traces = [];
  for (const enabled of [false, true]) {
    const ph = new Physics(10), trace = [], samples = [];
    try {
      ph.addMap({ tris: new Float32Array(), boxes: [{ center: new T.Vector3(0, -1, 0), half: new T.Vector3(500, 1, 500), quat: new T.Quaternion() }] });
      const tank = await chassis(ph, 'hornet', 3, new T.Vector3(0, 6, 0));
      const tc = new TankCamera({}, new T.PerspectiveCamera());
      for (let tick = 0; tick < 480; tick++) {
        tank.input.throttle = tick < 120 ? 0 : 1;
        tank.input.steer = tick < 240 ? 0 : tick < 360 ? .7 : -.7;
        tank.physicsStep(STEP); ph.step(STEP); tank.postStep();
        const v = tank.body.linvel(), p = tank.body.translation(), q = tank.body.rotation();
        samples.push({ speed: Math.hypot(v.x, v.z), vertical: v.y, grounded: tank.grounded, maxSpeed: tank.hs.speed,
          active: true, aim: 0, fovStrength: 1, rideStrength: .65, nitro: 0 });
        if (enabled) { tc.samplePhysics(tank, STEP); tc.motion.render(1 / 144, (tick % 7) / 7); }
        trace.push([p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z]);
      }
      if (enabled) {
        compareCadences(samples);
        const reference = new CameraMotion();
        for (const sample of samples) reference.step(STEP, sample);
        assert.equal(tc.motion.sampleCount, 480);
        assert.equal(tc.motion.sourceFov, reference.fov);
        assert.equal(tc.motion.sourceOffset, reference.offset);
      }
      traces.push(JSON.stringify(trace));
    } finally { ph.dispose(); }
  }
  assert.equal(traces[0], traces[1], 'camera presentation cannot alter the actual chassis/world trace');
});

test('pausing a guest retains the last presented interpolation phase without taking a sample', () => {
  const presented = [];
  const b = { state: 'play', paused: true, frameNo: 0, acc: 0, cameraAlpha: .375, netClient: true,
    handleKeys() {}, updateCamera(dt, alpha) { presented.push([dt, alpha]); } };
  Battle.prototype.frame.call(b, STEP);
  assert.deepEqual(presented, [[0, .375]]);
});

test('a dead guest returns to base projection despite receiving no further physics samples', () => {
  const tc = new TankCamera({}, new T.PerspectiveCamera(90));
  tc.targetPose = (_tank, pos, look) => { pos.set(0, 2, 7); look.set(0, 1, 0); };
  const tank = { alive: true, hs: { speed: 10 }, grounded: 1, body: { linvel: () => ({ x: 0, y: 0, z: -10 }) } };
  for (let i = 0; i < 180; i++) { tc.samplePhysics(tank, STEP); tc.update(STEP, tank); }
  assert.ok(tc.cam.fov > tc.fovBase + 7, 'nonzero movement lens before death');
  const before = source(tc.motion);
  tc.mode = 'dead'; tank.alive = false;
  for (let i = 0; i < 60; i++) tc.update(STEP, tank);
  assert.deepEqual(source(tc.motion), before, 'no dead guest prediction to advance the envelope');
  assert.ok(Math.abs(tc.cam.fov - tc.fovBase) <= .011, `death projection ${tc.cam.fov}° vs base ${tc.fovBase}°`);
});

test('5 m/s² acceleration-only FOV has the same source amplitude at every render cadence', t => {
  const metrics = [];
  for (const hz of [30, 60, 144]) {
    const legacy = new CameraMotion({ speedFov: 0 }), sampled = new CameraMotion({ speedFov: 0 });
    let acc = 0, tick = 0;
    for (let frame = 1; frame <= 2 * hz; frame++) {
      acc += 1 / hz;
      while (acc + 1e-12 >= STEP) { tick++; sampled.sample(STEP, { speed: tick * STEP * 5 }); acc = Math.max(0, acc - STEP); }
      legacy.step(1 / hz, { speed: tick * STEP * 5 }); sampled.render(1 / hz, acc / STEP);
    }
    metrics.push({ hz, beforeDeg: legacy.fov, sourceAfterDeg: sampled.sourceFov, visibleAfterDeg: sampled.fov });
  }
  assert.equal(metrics[0].sourceAfterDeg, metrics[1].sourceAfterDeg);
  assert.equal(metrics[1].sourceAfterDeg, metrics[2].sourceAfterDeg);
  assert.ok(metrics[2].beforeDeg < metrics[1].beforeDeg * .6);
  t.diagnostic(JSON.stringify({ experiment: 'constant 5 m/s² sampled at 60 Hz for 2s; accel-only FOV', metrics }));
});
