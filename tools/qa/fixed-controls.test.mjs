// Fixed controls through the real Battle frame/step, Tank chassis and network adapter.
// No browser/renderer/native input; Rapier's web-time needs window.performance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { THREE as T, Physics, chassis, stats } from './gameModules.mjs';

globalThis.window = { addEventListener() {}, performance: globalThis.performance };
globalThis.document = { addEventListener() {} };
const { Battle } = await import('../../game/js/game/battle.js');
const { Tank, applyPhysicsTuning } = await import('../../game/js/game/tank.js');
const { input } = await import('../../game/js/core/input.js');
const { settings } = await import('../../game/js/core/settings.js');
const { BattleSync, makeSnapshot } = await import('../../game/js/net/battleNet.js');
const { Events, emptyInput } = await import('../../game/js/net/protocol.js');
const { validSnapshot } = await import('../../game/js/net/snapshot.js');
const { SteeringFilter, setSteeringTarget, advanceLocalSteering, resetLocalSteering } = await import('../../game/js/game/steering.js');
await applyPhysicsTuning();
const STEP = 1 / 60, near = (a, b, label = '') => assert.ok(Math.abs(a - b) < 1e-10, `${label}: ${a} != ${b}`);
const idle = () => {};

async function fixture() {
  const physics = new Physics(10);
  physics.addMap({ tris: new Float32Array(), boxes: [{ center: new T.Vector3(0, -1, 0), half: new T.Vector3(500, 1, 500), quat: new T.Quaternion() }] });
  const b = new Battle({}, { timeLimit: 0, bots: 0 }), t = await chassis(physics, 'hornet', 3);
  Object.assign(b, { physics, gravity: 10, stats, state: 'play', killY: -1000, netTick: 0,
    tcam: { mouseStyle: false, sniper: false, mode: 'follow', free: { pos: new T.Vector3(), yaw: 0, pitch: 0 }, startSwoop: idle, snap: idle },
    cam: new T.PerspectiveCamera(), tanks: [t], player: t, bots: [], scene: new T.Scene(),
    projectiles: { list: [], step: idle, clear: idle },
    bonuses: { boxes: [], mines: [], update: idle, clear: idle, removeMinesOf: idle },
    fx: { update: idle, clear: idle, bigExplosion: idle, tankHit: idle, rail: { stopCharge: idle } }, outlines: { update: idle },
    // Keep production input, frame scheduling, simulation, status, spawn and death.
    updateCamera: idle, updateAim: idle, updateScreenFx: idle, updateAudio: idle, feed: idle, checkLimits: idle, centerMessage: idle });
  t.battle = b; t.isPlayer = true; t.netId = 'tank:local'; t.ghost = 0; t.spawnTime = 0;
  Object.assign(t.loadout, { paint: 'colormap', skin: null });
  t.hp = t.maxHp = t.hs.hp; t.input = emptyInput();
  t.hullMat = new T.MeshBasicMaterial(); t.turretMat = new T.MeshBasicMaterial(); t.turretMesh = new T.Group();
  t.root.add(t.turretPivot); t.turretPart = { muzzles: [new T.Vector3(0, 1, -2)] };
  t.weapon = { id: 'smoky', reload: 0, scoping: false, reset: idle, step: idle, frame: idle };
  b.scene.add(t.root);
  input.clear(); input.enabled = true;
  return { b, t, physics, dispose() { t.hullMat.dispose(); t.turretMat.dispose(); physics.dispose(); input.clear(); input.enabled = true; } };
}
function frame(b, dt) { b.frame(dt); input.endFrame(); }
function keyboard(steer = 1, throttle = 1) {
  input.down.clear(); if (steer) input.down.add(steer > 0 ? 'KeyA' : 'KeyD');
  if (throttle) input.down.add(throttle > 0 ? 'KeyW' : 'KeyS');
}
function sample(t) {
  const p = t.body.translation(), q = t.body.rotation(), v = t.body.linvel(), w = t.body.angvel();
  return { steer: t.input.steer, p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: [v.x, v.y, v.z], w: [w.x, w.y, w.z],
    effects: { ...t.effects }, grounded: t.grounded };
}
function guest(f) {
  const session = Object.assign(new Events(), { isHost: false, localJoined: true, selfId: 'local', seq: 0, sent: [],
    sendInput(command) { this.seq++; this.sent.push({ seq: this.seq, input: { ...command } }); } });
  const sync = new BattleSync(f.b, session); sync.latest = { tick: 0 };
  return { sync, session };
}

test('the fixed filter keeps the previous linear rise, release, sign reset and instant option', () => {
  const filter = new SteeringFilter(); filter.setTarget(1, .5);
  near(filter.advance(STEP), STEP / .17, 'first applied tick');
  near(filter.advance(STEP), 2 * STEP / .17, 'second applied tick');
  for (let i = 0; i < 20; i++) filter.advance(STEP);
  assert.equal(filter.value, 1); filter.setTarget(0, .5); near(filter.advance(STEP), 1 - STEP / .1, 'release');
  filter.setTarget(-1, .5); near(filter.advance(STEP), -STEP / .17, 'opposite sign starts from zero');
  filter.setTarget(1, 0); assert.equal(filter.advance(STEP), 1); filter.setTarget(0, 0); assert.equal(filter.advance(STEP), 0);
  filter.reset(); assert.equal(filter.target, 0); assert.equal(filter.value, 0);
});

test('real render input samples a target once; zero-step frames cannot advance the filter', async () => {
  const f = await fixture(), saved = settings.v.cSteerSmooth;
  try {
    settings.v.cSteerSmooth = .5; keyboard();
    frame(f.b, STEP / 4); assert.equal(f.b.steering.target, 1); assert.equal(f.t.input.steer, 0);
    frame(f.b, STEP / 4); assert.equal(f.t.input.steer, 0);
    frame(f.b, STEP / 2); near(f.t.input.steer, STEP / .17); assert.equal(f.b.netTick, 1);
    frame(f.b, 2 * STEP); near(f.t.input.steer, 3 * STEP / .17); assert.equal(f.b.netTick, 3);
  } finally { settings.v.cSteerSmooth = saved; f.dispose(); }
});

test('targets assigned to physical ticks give byte-identical steer and Rapier chassis traces at 30/60/144Hz', async () => {
  for (const smoothing of [.5, 0]) {
    const traces = [];
    for (const hz of [30, 60, 144]) {
      const f = await fixture(), trace = [], saved = settings.v.cSteerSmooth;
      try {
        settings.v.cSteerSmooth = smoothing; f.t.effects.nitro = .02;
        const step = f.b.step.bind(f.b);
        f.b.step = h => {
          const tick = f.b.netTick, target = tick < 90 ? 0 : tick < 180 ? 1 : tick < 270 ? -1 : 0;
          setSteeringTarget(f.b, target, smoothing); f.t.input.throttle = tick < 60 ? 0 : 1;
          step(h); trace.push(sample(f.t));
        };
        for (let count = 0; trace.length < 360 && count < 2000; count++) frame(f.b, 1 / hz);
        assert.equal(trace.length, 360); traces.push(Buffer.from(JSON.stringify(trace)));
      } finally { settings.v.cSteerSmooth = saved; f.dispose(); }
    }
    assert.ok(traces[0].equals(traces[1]), '30 vs 60Hz applied commands, body pose/velocity and effects');
    assert.ok(traces[1].equals(traces[2]), '60 vs 144Hz applied commands, body pose/velocity and effects');
  }
});

test('frame arrival phase remains a distinct latency from the fixed steering response', async () => {
  const rows = [], saved = settings.v.cSteerSmooth;
  try {
    settings.v.cSteerSmooth = .5;
    for (const hz of [30, 60, 144]) {
      const f = await fixture(), applied = [];
      try {
        const step = f.b.step.bind(f.b); f.b.step = h => { step(h); applied.push(f.t.input.steer); };
        for (let i = 1; i <= hz / 5; i++) { keyboard(i / hz >= .02 ? 1 : 0, 0); frame(f.b, 1 / hz); }
        const first = applied.findIndex(v => v > 0); near(applied[first], STEP / .17, 'first response independent of arrival');
        rows.push(first + 1);
      } finally { f.dispose(); }
    }
    assert.deepEqual(rows, [1, 2, 1], 'the first frame samples the held event; render delivery latency is not removed');
  } finally { settings.v.cSteerSmooth = saved; }
});

test('11 seconds deliver exactly 660 local and predicted ticks at 144Hz without negative residual or catch-up burst', async () => {
  for (const predicted of [false, true]) {
    const f = await fixture(); let sync, ticks = 0;
    try {
      if (predicted) ({ sync } = guest(f));
      const physical = f.t.physicsStep.bind(f.t); f.t.physicsStep = h => { ticks++; physical(h); };
      for (let i = 0; i < 11 * 144; i++) frame(f.b, 1 / 144);
      assert.equal(ticks, 660); assert.ok((sync || f.b).acc >= 0); assert.ok((sync || f.b).acc < STEP);
      const before = ticks; frame(f.b, 0); assert.equal(ticks, before);
      frame(f.b, 1); assert.equal(ticks - before, 6, 'dt clamp and six-tick bound stay intact');
    } finally { sync?.dispose(); f.dispose(); }
  }
});

test('mouse and wheel/edge sampling stays once per render even with six simulation ticks', async () => {
  const f = await fixture(), saved = settings.v.cSteerSmooth;
  try {
    settings.v.cSteerSmooth = .5; f.b.tcam.mouseStyle = true;
    let orbit = 0, aim = 0;
    f.b.orbitInput = () => orbit++; f.b.updateAimTarget = () => aim++;
    input.mouse.locked = true; input.mouse.dx = 12; input.mouse.wheel = 1; keyboard();
    frame(f.b, .1); assert.equal(f.b.netTick, 6); assert.equal(orbit, 1); assert.equal(aim, 1);
    assert.equal(input.mouse.dx, 0); assert.equal(input.mouse.wheel, 0);
    near(f.t.input.steer, 6 * STEP / .17);
  } finally { input.mouse.locked = false; settings.v.cSteerSmooth = saved; f.dispose(); }
});

test('pause, disabled/free/chat controls and control modes reset the local target and applied state', async () => {
  const f = await fixture(), saved = settings.v.cSteerSmooth;
  const charge = () => { keyboard(); frame(f.b, STEP); assert.ok(f.t.input.steer > 0); };
  try {
    settings.v.cSteerSmooth = .5;
    for (const reason of ['paused', 'uiPaused', 'disabled', 'chat', 'free', 'dead']) {
      charge();
      if (reason === 'disabled') input.enabled = false;
      else if (reason === 'chat') f.b.chatOpen = true;
      else if (reason === 'free') f.b.tcam.mode = 'free';
      else if (reason === 'dead') f.t.alive = false;
      else f.b[reason] = true;
      frame(f.b, STEP / 4); assert.equal(f.b.steering.value, 0, reason); assert.equal(f.b.steering.target, 0, reason); assert.equal(f.t.input.steer, 0);
      f.b.paused = f.b.uiPaused = f.b.chatOpen = false; f.b.tcam.mode = 'follow'; f.t.alive = true; input.enabled = true;
      f.b.acc = 0;
    }
    charge(); f.b.setPaused(true); assert.equal(f.b.steering.value, 0); f.b.setPaused(false);
    f.b.acc = 0; charge(); f.t.weapon.scoping = true; frame(f.b, STEP);
    assert.equal(f.b.steering.value, 0, 'scope mode locks hull target');
    f.t.weapon.scoping = false; frame(f.b, STEP); near(f.t.input.steer, STEP / .17, 'scope exit starts fresh');
    const previous = f.b.player;
    f.b.player = { alive: true, input: emptyInput() }; setSteeringTarget(f.b, 1, .5, 'new-loadout');
    near(advanceLocalSteering(f.b, STEP), STEP / .17, 'new player object starts fresh'); f.b.player = previous;
    resetLocalSteering(f.b); assert.equal(f.b.steering.target, 0);
  } finally { settings.v.cSteerSmooth = saved; f.dispose(); }
});

test('dd/da/nitro .01/.02s apply for entire entry ticks and expire after all game updates at every render rate', async () => {
  for (const duration of [.01, .02]) {
    const traces = [];
    for (const hz of [30, 60, 144]) {
      const f = await fixture(), entry = [], damage = [], end = [];
      try {
        Object.assign(f.t.effects, { dd: duration, da: duration, nitro: duration });
        const other = { alive: true, ghost: 0, hp: 1000, maxHp: 1000, effects: { da: duration }, stats: { damage: 0 },
          ageSupplyEffects: Tank.prototype.ageSupplyEffects, input: emptyInput(), postStep: idle, update: idle, curPos: new T.Vector3(), freeze: 0, temp: 0 };
        f.b.tanks.push(other); f.b.canDamage = () => true;
        const physical = f.t.physicsStep.bind(f.t); f.t.physicsStep = h => { entry.push({ ...f.t.effects }); physical(h); };
        f.t.weapon.step = () => { damage.push(f.b.damage(other, 10, f.t, 'smoky', { dot: true })); };
        const step = f.b.step.bind(f.b); f.b.step = h => { step(h); end.push({ ...f.t.effects }); };
        keyboard(0, 1);
        for (let i = 0; f.b.netTick < 6 && i < 100; i++) frame(f.b, 1 / hz);
        assert.equal(entry.filter(e => e.nitro > 0).length, duration === .01 ? 1 : 2);
        assert.equal(entry.filter(e => e.dd > 0).length, duration === .01 ? 1 : 2);
        assert.equal(entry.filter(e => e.da > 0).length, duration === .01 ? 1 : 2);
        assert.deepEqual(damage, [10, 10, 10, 10, 10, 10], 'dd and target da apply together throughout each boundary tick');
        assert.ok(end.every(e => Object.values(e).every(v => Number.isFinite(v) && v >= 0)));
        traces.push(JSON.stringify({ entry, end, body: sample(f.t) }));
        const ownWorld = Object.assign(Object.create(Battle.prototype), f.b, { tanks: [f.t] });
        assert.ok(validSnapshot(makeSnapshot(ownWorld, {}, 1)), 'timer producer snapshot stays valid');
      } finally { f.dispose(); }
    }
    assert.equal(traces[0], traces[1]); assert.equal(traces[1], traces[2]);
  }
});

test('damage modifiers retain their full boundary tick independently and no-step/paused renders spend no supplies', async () => {
  const f = await fixture();
  try {
    const victim = { alive: true, ghost: 0, hp: 1000, maxHp: 1000, effects: { da: 0 }, stats: {} };
    f.b.canDamage = () => true; f.t.effects.dd = .01; f.t.effects.da = .02; f.t.effects.nitro = .01;
    frame(f.b, STEP / 4); assert.deepEqual(f.t.effects, { dd: .01, da: .02, nitro: .01 });
    f.b.paused = true; frame(f.b, .1); assert.deepEqual(f.t.effects, { dd: .01, da: .02, nitro: .01 });
    f.b.paused = false; const hits = [];
    f.t.weapon.step = () => hits.push(f.b.damage(victim, 10, f.t, 'smoky', { dot: true }));
    frame(f.b, 2 * STEP); assert.deepEqual(hits, [20, 10]); assert.deepEqual(f.t.effects, { dd: 0, da: 0, nitro: 0 });
    victim.effects.da = .01; near(f.b.damage(victim, 10, null, 'smoky', { dot: true }), 5, 'armor formula remains one half');
    f.t.effects.nitro = 30; for (let i = 0; i < 1799; i++) f.t.ageSupplyEffects(STEP);
    assert.ok(f.t.effects.nitro > 0 && f.t.effects.nitro <= STEP + 1e-9, 'duration is not shortened');
    f.t.ageSupplyEffects(STEP); assert.equal(f.t.effects.nitro, 0, 'no extra tick from floating point residue after 30s');
  } finally { f.dispose(); }
});

test('death and real Tank.spawn clear boosts and local steering without adding dependencies to physicsStep', async () => {
  const f = await fixture();
  try {
    keyboard(); frame(f.b, STEP); f.t.effects = { dd: 5, da: 5, nitro: 5 };
    f.b.kill(f.t, null, 'self'); assert.deepEqual(f.t.effects, { dd: 0, da: 0, nitro: 0 });
    assert.equal(f.b.steering.value, 0); assert.equal(f.b.steering.target, 0);
    f.t.effects = { dd: 5, da: 5, nitro: 5 }; setSteeringTarget(f.b, 1, .5); f.b.steering.value = 1;
    f.t.spawn(new T.Vector3(0, 1, 0), 0);
    assert.deepEqual(f.t.effects, { dd: 0, da: 0, nitro: 0 }); assert.equal(f.b.steering.value, 0); assert.equal(f.t.input.steer, 0);
    f.t.battle = { physics: f.physics, stats, gravity: 10 };
    assert.doesNotThrow(() => { f.t.physicsStep(STEP); f.physics.step(STEP); f.t.postStep(); }, 'standalone chassis requires no app/filter');
  } finally { f.dispose(); }
});

test('guest filters before send/history, replays applied commands unchanged and never ages replicated supplies', async () => {
  const f = await fixture(), { sync, session } = guest(f), applied = [], saved = settings.v.cSteerSmooth;
  try {
    settings.v.cSteerSmooth = .5; Object.assign(f.t.effects, { dd: .01, da: .02, nitro: .01 }); keyboard();
    const physical = f.t.physicsStep.bind(f.t);
    f.t.physicsStep = h => { applied.push(f.t.input.steer); physical(h); };
    frame(f.b, 2 * STEP);
    assert.equal(applied.length, 2); near(applied[0], STEP / .17); near(applied[1], 2 * STEP / .17);
    assert.deepEqual(sync.history.frames.map(f => f.input.steer), applied);
    for (const sent of session.sent) assert.ok(applied.includes(sent.input.steer), 'wire carries applied steer');
    assert.deepEqual(f.t.effects, { dd: .01, da: .02, nitro: .01 });
    const snapshot = makeSnapshot(f.b, session, 1), state = snapshot.tanks[0]; assert.ok(validSnapshot(snapshot));
    state.ack = 0; f.t.netSpawnTime = state.spawnTime; const beforeReplay = [...applied], value = f.b.steering.value;
    sync.applyTank(f.t, state);
    assert.deepEqual(applied.slice(beforeReplay.length), beforeReplay, 'replay consumes stored applied commands');
    assert.equal(f.b.steering.value, value, 'replay never advances the filter');
    assert.deepEqual(f.t.effects, state.effects, 'replay does not age timers');
    frame(f.b, STEP); near(applied.at(-1), 3 * STEP / .17, 'next prediction advances once after replay');
    state.alive = false; state.effects = { dd: 0, da: 0, nitro: 0 }; sync.applyTank(f.t, state);
    assert.equal(f.b.steering.value, 0); assert.equal(f.b.steering.target, 0); assert.deepEqual(f.t.effects, state.effects);
  } finally { sync.dispose(); settings.v.cSteerSmooth = saved; f.dispose(); }
});

test('guest without an authoritative sample sends neutral steering and starts filtering only with local prediction', async () => {
  const f = await fixture(), { sync, session } = guest(f);
  try {
    sync.latest = null; keyboard(); frame(f.b, 2 * STEP);
    assert.equal(f.b.steering.value, 0); assert.equal(sync.history.frames.length, 0);
    assert.ok(session.sent.length > 0); assert.ok(session.sent.every(frame => frame.input.steer === 0));
    sync.latest = { tick: 1 }; frame(f.b, STEP);
    near(f.t.input.steer, STEP / .17); assert.equal(sync.history.frames.length, 1);
  } finally { sync.dispose(); f.dispose(); }
});

test('guest applied steering and predicted chassis agree across 30/60/144Hz with one stored command per physics tick', async () => {
  const traces = [], saved = settings.v.cSteerSmooth;
  try {
    settings.v.cSteerSmooth = .5;
    for (const hz of [30, 60, 144]) {
      const f = await fixture(), { sync } = guest(f), trace = [];
      try {
        f.t.effects.nitro = .02; keyboard();
        const post = f.t.postStep.bind(f.t);
        f.t.postStep = () => { post(); trace.push(sample(f.t)); };
        for (let i = 0; trace.length < 120 && i < 1000; i++) frame(f.b, 1 / hz);
        assert.equal(trace.length, 120); assert.equal(sync.history.frames.length, 120);
        assert.deepEqual(sync.history.frames.map(f => f.input.steer), trace.map(s => s.steer));
        assert.ok(trace.every(s => s.effects.nitro === .02)); traces.push(Buffer.from(JSON.stringify(trace)));
      } finally { sync.dispose(); f.dispose(); }
    }
    assert.ok(traces[0].equals(traces[1])); assert.ok(traces[1].equals(traces[2]));
  } finally { settings.v.cSteerSmooth = saved; }
});

test('host remote applied commands bypass the local filter, while its own supplies age once per tick', async () => {
  const f = await fixture();
  try {
    const remote = { isPlayer: false, netPeer: 'remote', alive: true, body: {}, input: emptyInput(), effects: { dd: .02, da: .01, nitro: .01 },
      physicsStep() { this.applied = this.input.steer; }, postStep: idle, ageSupplyEffects: Tank.prototype.ageSupplyEffects,
      temp: 0, curPos: new T.Vector3(), freeze: 0 };
    f.b.tanks.push(remote); const command = { ...emptyInput(), steer: -.73, throttle: 1 };
    f.b.netSync = { host: true, b: f.b, session: { inputFor: () => ({ input: command, seq: 5 }) }, beforeStep: BattleSync.prototype.beforeStep };
    keyboard(); f.b.readPlayerInput(STEP); f.b.step(STEP);
    assert.equal(remote.applied, -.73); assert.equal(remote.netAppliedSeq, 5); near(f.t.input.steer, STEP / .17);
    assert.deepEqual(remote.effects, { dd: .02 - STEP, da: 0, nitro: 0 });
  } finally { f.dispose(); }
});
