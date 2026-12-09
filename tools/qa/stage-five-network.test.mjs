// Real Battle/Tank/Rapier and BattleSync CPU contract. Actual BroadcastChannel
// LocalTransport is exercised separately by audit-baseline --focus stage5net.
import assert from 'node:assert/strict';
import test from 'node:test';
import { THREE as T, Physics, chassis, stats } from './gameModules.mjs';

globalThis.window = { addEventListener() {}, performance: globalThis.performance };
globalThis.document = { addEventListener() {} };
const { Battle } = await import('../../game/js/game/battle.js');
const { applyPhysicsTuning } = await import('../../game/js/game/tank.js');
const { input } = await import('../../game/js/core/input.js');
const { BattleSync, makeSnapshot } = await import('../../game/js/net/battleNet.js');
const { Events, STEP, emptyInput } = await import('../../game/js/net/protocol.js');
const { validSnapshot } = await import('../../game/js/net/snapshot.js');
const { setSteeringTarget } = await import('../../game/js/game/steering.js');
await applyPhysicsTuning();
const idle = () => {};

async function fixture(host) {
  const physics = new Physics(10);
  physics.addMap({ tris: new Float32Array(), boxes: [{ center: new T.Vector3(0, -1, 0), half: new T.Vector3(500, 1, 500), quat: new T.Quaternion() }] });
  const b = new Battle({}, { timeLimit: 0, bots: 0 }), t = await chassis(physics, 'hornet', 3);
  const camera = { samples: 0, rebases: 0, resets: 0 };
  Object.assign(b, { physics, gravity: 10, stats, state: 'play', killY: -1000, netTick: 0, time: 0, roundStart: 0, roundNo: 1, restartAt: 0,
    tcam: { mode: 'follow', samplePhysics() { camera.samples++; }, rebasePhysics() { camera.rebases++; }, resetPhysicsResponse() { camera.resets++; }, snap: idle },
    tanks: [t], player: t, bots: [], scene: new T.Scene(), projectiles: { list: [], step: idle },
    bonuses: { boxes: [], mines: [], removeMinesOf: idle }, fx: { rail: { stopCharge: idle } }, updateAudio: idle });
  t.battle = b; t.isPlayer = !host; t.netId = 'tank:guest'; t.netPeer = 'guest'; t.ghost = 0; t.spawnTime = 0;
  Object.assign(t.loadout, { paint: 'colormap', skin: null });
  t.hp = t.maxHp = t.hs.hp; t.input = emptyInput(); t.turretMesh = new T.Group();t.hullMat=new T.MeshBasicMaterial();t.turretMat=new T.MeshBasicMaterial();
  t.curPos.set(0,.3,0);t.prevPos.copy(t.curPos);t.curQuat.identity();t.prevQuat.identity();t.netSpawnTime=0;
  t.weapon = { id: 'smoky', reload: 0, step: idle, frame: idle };
  const sent = [], session = Object.assign(new Events(), { isHost: host, selfId: host ? 'host' : 'guest', localJoined: true,
    seq: 0, remote: { seq: 0, input: emptyInput() },
    sendInput(command) { sent.push({ seq: ++this.seq, input: { ...command } }); },
    inputFor() { return this.remote; } });
  const sync = new BattleSync(b, session);
  return { b, t, camera, sync, session, sent, dispose() { sync.dispose();t.hullMat.dispose();t.turretMat.dispose(); physics.dispose(); input.clear(); } };
}

test('guest history/send/replay and host application retain the applied command with one filter advance per prediction', async () => {
  const guest = await fixture(false), host = await fixture(true), applied = [], replay = [];
  try {
    const initial = makeSnapshot(host.b, host.session, 1); assert.ok(validSnapshot(initial));
    guest.sync.receive(initial);
    setSteeringTarget(guest.b, .8, .5);
    let advances = 0, replaying = false;
    const filter = guest.b.steering, advance = filter.advance.bind(filter);
    filter.advance = dt => { advances++; return advance(dt); };
    const physical = guest.t.physicsStep.bind(guest.t);
    guest.t.physicsStep = dt => { (replaying ? replay : applied).push({ steer: guest.t.input.steer, effects: { ...guest.t.effects } }); physical(dt); };
    guest.sync.clientFrame(STEP / 4); assert.equal(advances, 0);
    guest.sync.clientFrame(3 * STEP / 4); guest.sync.clientFrame(2 * STEP);
    assert.equal(advances, 3); assert.equal(applied.length, 3);
    assert.equal(guest.camera.samples, 3, 'predicted guest step samples camera once per physics tick');
    assert.deepEqual(guest.sync.history.frames.map(f => f.input.steer), applied.map(f => f.steer));
    assert.ok(guest.sent.length > 0);
    assert.ok(guest.sent.every(f => applied.some(row => row.steer === f.input.steer)));
    const beforeValue = filter.value;
    const samplesBeforeReplay = guest.camera.samples;
    replaying = true; guest.sync.receive(makeSnapshot(host.b, host.session, 2)); replaying = false;
    assert.deepEqual(replay.map(f => f.steer), applied.map(f => f.steer));
    assert.equal(advances, 3); assert.equal(filter.value, beforeValue);
    assert.equal(guest.camera.samples, samplesBeforeReplay, 'snapshot replay must not resample the camera response');
    host.session.remote = guest.sent.at(-1);
    const remoteApplied = [], hostPhysical = host.t.physicsStep.bind(host.t);
    host.t.physicsStep = dt => { remoteApplied.push(host.t.input.steer); hostPhysical(dt); };
    host.b.step(STEP);
    assert.deepEqual(remoteApplied, [guest.sent.at(-1).input.steer]);
    assert.equal(host.t.netAppliedSeq, guest.sent.at(-1).seq);
    assert.equal(host.camera.samples, 1, 'authoritative Battle.step samples exactly once for this tick');
    guest.sync.receive(makeSnapshot(host.b, host.session, 3));
    assert.ok(guest.sync.history.frames.every(f => f.seq > host.t.netAppliedSeq));
    assert.equal(advances, 3, 'snapshot correction/replay never filters again');
  } finally { guest.dispose(); host.dispose(); }
});

test('remaining dd/da/nitro snapshot restores local prediction and expires only on host entry ticks', async () => {
  for (const duration of [.01, .02]) {
    const guest = await fixture(false), host = await fixture(true), entries = [];
    try {
      Object.assign(host.t.effects, { dd: duration, da: duration, nitro: duration });
      guest.sync.receive(makeSnapshot(host.b, host.session, 1));
      setSteeringTarget(guest.b, 1, .5); guest.sync.clientFrame(2 * STEP);
      assert.equal(guest.camera.samples, 2);
      assert.deepEqual(guest.t.effects, host.t.effects, 'prediction leaves all authoritative timers unchanged');
      guest.t.effects.nitro = 99;
      const samplesBeforeReplay = guest.camera.samples;
      guest.sync.receive(makeSnapshot(host.b, host.session, 2));
      assert.equal(guest.camera.samples, samplesBeforeReplay, 'snapshot correction/replay cannot add source samples');
      assert.deepEqual(guest.t.effects, { dd: duration, da: duration, nitro: duration }, 'local snapshot restores remaining supplies through replay');
      const physical = host.t.physicsStep.bind(host.t);
      host.t.physicsStep = dt => { entries.push({ ...host.t.effects }); physical(dt); };
      host.b.step(STEP); host.b.step(STEP); host.b.step(STEP);
      assert.equal(host.camera.samples, 3, 'three authoritative ticks produce three camera source samples');
      assert.equal(entries.filter(e => e.nitro > 0).length, duration === .01 ? 1 : 2);
      assert.equal(entries.filter(e => e.dd > 0).length, duration === .01 ? 1 : 2);
      assert.equal(entries.filter(e => e.da > 0).length, duration === .01 ? 1 : 2);
      assert.deepEqual(host.t.effects, { dd: 0, da: 0, nitro: 0 });
      const end = makeSnapshot(host.b, host.session, 3); assert.ok(validSnapshot(end)); guest.sync.receive(end);
      assert.deepEqual(guest.t.effects, { dd: 0, da: 0, nitro: 0 });
      guest.sync.clientFrame(STEP / 4); assert.deepEqual(guest.t.effects, { dd: 0, da: 0, nitro: 0 });
    } finally { guest.dispose(); host.dispose(); }
  }
});
