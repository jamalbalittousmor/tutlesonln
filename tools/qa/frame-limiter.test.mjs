// Real App constructor/accessors/loop evaluated in a VM, with only its services
// stubbed. No browser, second RAF driver, filesystem writes or wall-clock waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { FrameLimiter } from '../../game/js/core/frameLimiter.js';

const main = readFileSync(new URL('../../game/js/main.js', import.meta.url), 'utf8');
const begin = main.indexOf('class App {'), end = main.indexOf('\nconst app = new App();');
assert.ok(begin >= 0 && end > begin, 'App source boundaries');
const script = new vm.Script(main.slice(begin, end) + '\nApp;', { filename: 'game/js/main.js' });
const near = (actual, expected, label = '') => assert.ok(Math.abs(actual - expected) < 1e-8, `${label}: ${actual} != ${expected}`);

function fixture(limit = 0) {
  const pending = [], updates = [], renders = [], hud = [], network = [], errors = [];
  let cap = limit, currentTime, started = false, ended = 0, accumulator = 0, steps = 0;
  const canvas = { parentNode: {}, nextSibling: null };
  const input = { endFrame() { ended++; } };
  const context = vm.createContext({ FrameLimiter, profile: {}, settings: { get: () => cap },
    document: { hidden: false, getElementById: id => id === 'view' ? canvas : {} },
    window: {}, net: { isHost: false }, input, setUiRoot() {}, anyWindowOpen: () => false,
    requestAnimationFrame: callback => pending.push(callback), console: { error: error => errors.push(error) } });
  const App = script.runInContext(context), app = new App();
  const battle = { cfg: { net: false }, scene: {}, cam: {}, frame(...args) {
    assert.equal(args.length, 1, 'simulation receives dt only');
    const [dt] = args; assert.ok(Number.isFinite(dt) && dt >= 0 && dt <= 0.1);
    updates.push({ now: currentTime, dt }); accumulator += dt;
    // A fixed-step consumer catches replacement of real dt with ideal cap periods.
    while (accumulator >= 1 / 60 - 1e-12) { steps++; accumulator -= 1 / 60; }
  } };
  Object.assign(app, { mode: 'battle', battle,
    R: { render(scene, camera) { assert.strictEqual(scene, battle.scene); assert.strictEqual(camera, battle.cam); renders.push(currentTime); } },
    hud: { chatOpen: false, update: dt => hud.push(dt) },
    network: { frame: now => network.push(now) } });
  return { app, updates, renders, hud, network, errors, pending,
    set limit(value) { cap = value; }, get ended() { return ended; }, get steps() { return steps; },
    deliver(now) {
      currentTime = now;
      const before = updates.length;
      if (started) { assert.equal(pending.length, 1); pending.shift()(now); }
      else { started = true; app.loop(now); }
      assert.equal(pending.length, 1, 'one scheduled callback, including skipped/invalid/manual frames');
      assert.ok(updates.length - before <= 1, 'at most one game update per delivered callback');
      assert.equal(errors.length, 0, 'no caught game-loop errors');
      return updates.length > before;
    },
  };
}

function timestamps(hz, duration = 120, jitter = 'none', offset = 1e6) {
  const result = []; let seed = 1234567;
  for (let i = 0; i <= hz * duration; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = jitter === 'sine' ? 1.2 * Math.sin(i * 1.7) : jitter === 'random' ? (seed / 2 ** 32 * 2 - 1) * 0.65 : 0;
    result.push(offset + i * 1000 / hz + noise);
  }
  return result;
}

test('production App.loop meets min(source,cap) within one callback on long uniform and jittered streams', () => {
  for (const source of [60, 120, 144, 165]) for (const cap of [0, 30, 60, 120, 144, 240]) {
    for (const jitter of ['none', 'sine', 'random']) {
      const f = fixture(cap), times = timestamps(source, 120, jitter), label = `${source}Hz -> ${cap}, ${jitter}`;
      for (const time of times) f.deliver(time);
      const expected = Math.min(source, cap || source) * (times.at(-1) - times[0]) / 1000 + 1;
      assert.ok(Math.abs(f.updates.length - expected) <= 1 + 1e-6, `${label}: ${f.updates.length} vs ${expected}`);
      if (cap === 0 || cap > source) assert.equal(f.updates.length, times.length, label + ' takes every source callback');
      assert.equal(f.updates[0].dt, 0, 'first timestamp is not simulation elapsed time');
      near(f.updates.slice(1).reduce((sum, row) => sum + row.dt, 0), (f.renders.at(-1) - f.renders[0]) / 1000, label);
      near(f.steps / 60, Math.floor((f.renders.at(-1) - f.renders[0]) * 60 / 1000 + 1e-6) / 60, label + ' fixed-step consumer');
      assert.equal(f.ended, f.updates.length); assert.equal(f.hud.length, f.updates.length); assert.equal(f.network.length, f.updates.length);
      assert.equal(f.app.last, f.renders.at(-1), label + ' actual last timestamp');
    }
  }
});

test('144->60 uses both two/three-source-frame intervals and 144->120 uses one/two, with actual dt', () => {
  for (const [cap, expectedCounts, allowedGaps] of [[60, 6001, [2, 3]], [120, 12001, [1, 2]]]) {
    const f = fixture(cap), sourcePeriod = 1000 / 144;
    for (const time of timestamps(144, 100, 'none', 0)) f.deliver(time);
    assert.equal(f.updates.length, expectedCounts);
    const gaps = new Set();
    for (let i = 1; i < f.updates.length; i++) {
      const row = f.updates[i], delta = row.now - f.updates[i - 1].now, slots = Math.round(delta / sourcePeriod);
      assert.ok(allowedGaps.includes(slots)); near(delta, slots * sourcePeriod);
      near(row.dt, delta / 1000); gaps.add(slots);
    }
    assert.deepEqual([...gaps].sort(), allowedGaps); assert.equal(f.steps, 6000);
  }
});

test('early acceptance carries its phase error instead of increasing the long-run cap', () => {
  const gate = new FrameLimiter();
  assert.equal(gate.accept(0, 60), true);
  assert.equal(gate.accept(15.2, 60), true); near(gate.deadline, 1000 / 30);
  assert.equal(gate.accept(16.7, 60), false);
  assert.equal(gate.accept(31.9, 60), true); near(gate.deadline, 50);
  assert.equal(gate.accept(33.4, 60), false);
  const f = fixture(60);
  for (let i = 0; i <= 7200; i++) f.deliver(i * 1000 / 60 - (i ? 1.4 : 0));
  assert.equal(f.updates.length, 7201);
  assert.ok(f.app.frameLimiter.deadline > f.app.last);
});

test('future deadlines inside the early allowance are not discarded after a late source callback', () => {
  const gate = new FrameLimiter();
  assert.equal(gate.accept(0, 144), true);
  // Late for slot 1, but slot 2 has not happened yet. Adding the early allowance
  // to the skip calculation would lose slot 2 and reduce 165->144 jittered cadence.
  assert.equal(gate.accept(12.8, 144), true); near(gate.deadline, 2000 / 144);
  assert.equal(gate.accept(18.1, 144), true); near(gate.deadline, 3000 / 144);
});

test('cap changes reset phase immediately while simulation dt still measures actual elapsed time', () => {
  const f = fixture(30);
  assert.equal(f.deliver(1000), true); assert.equal(f.deliver(1010), false); assert.equal(f.app.last, 1000);
  f.limit = 120; assert.equal(f.deliver(1011), true); near(f.updates.at(-1).dt, 0.011);
  near(f.app.frameLimiter.deadline, 1011 + 1000 / 120);
  assert.equal(f.deliver(1012), false); assert.equal(f.app.last, 1011);
  f.limit = 0; assert.equal(f.deliver(1013), true); assert.equal(f.deliver(1014), true);
  f.limit = 60; assert.equal(f.deliver(1015), true); assert.equal(f.deliver(1016), false);
  near(f.updates.at(-1).dt, 0.001); assert.equal(f.app.last, 1015);
});

test('single dropped callbacks with source headroom preserve cap, long gaps skip slots without a burst', () => {
  const f = fixture(60), times = timestamps(165, 120).filter((_, i) => i % 71 !== 70);
  for (const time of times) f.deliver(time);
  const expected = 60 * (times.at(-1) - times[0]) / 1000 + 1;
  assert.ok(Math.abs(f.updates.length - expected) <= 1);
  const p = fixture(60);
  for (const now of [0, 16.667, 33.334, 5033.334]) assert.equal(p.deliver(now), true);
  near(p.updates.at(-1).dt, 0.1, 'existing dt clamp after a five-second gap');
  assert.equal(p.app.last, 5033.334);
  for (const now of [5033.334, 5033.4, 5034, 5035, 5040]) assert.equal(p.deliver(now), false);
  assert.equal(p.updates.length, 4); assert.equal(p.deliver(5050), true);
  near(p.updates.at(-1).dt, (5050 - 5033.334) / 1000);
});

test('invalid, duplicate and backwards timestamps neither run the game nor poison its next dt/cap', () => {
  const f = fixture(60);
  for (const now of [NaN, Infinity, -Infinity, -1]) assert.equal(f.deliver(now), false);
  assert.equal(f.app.last, null); assert.equal(f.deliver(0), true);
  assert.equal(f.deliver(10), false);
  f.limit = 30;
  for (const now of [NaN, 10, 9, 0]) assert.equal(f.deliver(now), false);
  assert.equal(f.app.last, 0); assert.equal(f.app.frameLimiter.limit, 60);
  assert.equal(f.deliver(11), true); near(f.updates.at(-1).dt, 0.011);
  assert.equal(f.app.frameLimiter.limit, 30); near(f.app.frameLimiter.deadline, 11 + 1000 / 30);
});

test('first RAF timestamps, including large time origins, start at dt zero', () => {
  for (const origin of [0, 0.125, 1e9]) {
    const f = fixture(60); assert.equal(f.deliver(origin), true);
    assert.equal(f.app.last, origin); assert.equal(f.updates[0].dt, 0);
    assert.equal(f.deliver(origin + 1000 / 60), true); near(f.updates[1].dt, 1 / 60);
    assert.deepEqual(f.network, [origin, origin + 1000 / 60], 'network wall clock remains RAF time');
  }
});

test('manual entry/exit rebases cadence and elapsed time, including transitions between RAF callbacks', () => {
  const f = fixture(30); f.deliver(0); f.deliver(1000 / 30);
  const last = f.app.last, count = f.updates.length;
  f.app.manual = true;
  for (const now of [40, 50, 10000, NaN]) assert.equal(f.deliver(now), false);
  assert.equal(f.app.last, last); assert.equal(f.ended, count);
  f.limit = 120; f.app.manual = false;
  assert.equal(f.deliver(NaN), false); assert.equal(f.deliver(10001), true);
  assert.equal(f.updates.at(-1).dt, 0); near(f.app.frameLimiter.deadline, 10001 + 1000 / 120);
  assert.equal(f.deliver(10002), false); assert.equal(f.deliver(10001 + 1000 / 120), true);
  near(f.updates.at(-1).dt, 1 / 120);
  f.app.manual = true; f.app.manual = false; // no intervening scheduled callback
  assert.equal(f.deliver(10010), true); assert.equal(f.updates.at(-1).dt, 0);
  const deadline = f.app.frameLimiter.deadline;
  f.app.manual = false; assert.equal(f.deliver(10011), false, 'idempotent assignment must not reset cadence');
  near(f.app.frameLimiter.deadline, deadline);
  const boot = fixture(60); boot.app.manual = true; boot.deliver(1e6);
  assert.equal(boot.app.last, null); boot.app.manual = false; boot.deliver(1e6 + 1);
  assert.equal(boot.updates[0].dt, 0);
});

test('phase reset retains the same RAF clock guard and expired frames are never queued', () => {
  const gate = new FrameLimiter(); gate.accept(100, 30); gate.reset();
  assert.equal(gate.accept(100, 60), false); assert.equal(gate.accept(99, 60), false);
  assert.equal(gate.accept(101, 60), true); near(gate.deadline, 101 + 1000 / 60);
  assert.equal(gate.accept(10000, 60), true);
  assert.ok(gate.deadline > 10000); assert.ok(gate.deadline <= 10000 + 1000 / 60 + 1e-7);
  assert.equal(gate.accept(10000.01, 60), false);
});
