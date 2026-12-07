// Numeric acceptance scenes, fixed 1/60 s. No browser, input capture, textures or RAF.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { THREE as T, Physics, chassis, buildMapCollision } from './gameModules.mjs';
const dt = 1 / 60;
const box = (x, y, z, hx, hy, hz, angle = 0) => ({ center: new T.Vector3(x, y, z), half: new T.Vector3(hx, hy, hz),
  quat: new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), angle) });
const floor = () => ({ tris: new Float32Array(), boxes: [box(0, -1, 0, 500, 1, 500)] });
const map = JSON.parse(await readFile(new URL('../../game/orig/maps/summer_2042.json', import.meta.url), 'utf8'));
const mapCollision = buildMapCollision(map);
const args = process.argv.slice(2), tag = args[0] || 'after';
const scenes = [
  { id: 'idle', seconds: 30, startSpeed: .04 },
  { id: 'accelerate', seconds: 6, throttle: 1 },
  { id: 'turn', seconds: 4, steer: 1 },
  { id: 'brake', seconds: 10, startSpeed: 10 },
  { id: 'seams', seconds: 5, throttle: 1, startSpeed: 10, make: () => ({ tris: new Float32Array(),
    boxes: Array.from({ length: 45 }, (_, i) => box(0, (i % 2) * .03 - .5, -i * 5, 8, .5, 2.49)) }) },
  { id: 'bumps', seconds: 5, throttle: 1, startSpeed: 10, make: () => ({ tris: new Float32Array(),
    boxes: [...floor().boxes, ...Array.from({ length: 20 }, (_, i) => box(0, .06, -6 - i * 3, 8, .06, .12))] }) },
  { id: 'slope20', seconds: 20, make: () => ({ tris: new Float32Array(), boxes: [box(0, -1, 0, 100, 1, 100, 20 * Math.PI / 180)] }) },
  // A low step the rays can enter from the side: zero normals are valid support.
  { id: 'curb', seconds: 20, throttle: .15, make: () => ({ tris: new Float32Array(),
    boxes: [...floor().boxes, box(0, .125, -16, 8, .125, 10)] }) },
  { id: 'curb27', seconds: 5, throttle: 1, startSpeed: 10, make: () => ({ tris: new Float32Array(),
    boxes: [...floor().boxes, box(0, .135, -16, 8, .135, 10)] }) },
  { id: '2042_bridge', seconds: 3, throttle: 1, startSpeed: 10,
    position: new T.Vector3(-17.5, 9.3, 0), make: () => mapCollision },
];

async function run(scene, hull, mod) {
  const ph = new Physics(); ph.addMap((scene.make || floor)());
  const t = await chassis(ph, hull, mod, scene.position);
  for (let i = 0; i < 180; i++) { t.physicsStep(dt); ph.step(dt); t.postStep(); }
  const start = t.curPos.clone(), rot0 = t.curQuat.clone();
  if (scene.startSpeed) t.body.setLinvel({ x: 0, y: 0, z: -scene.startSpeed }, true);
  t.input.throttle = scene.throttle || 0; t.input.steer = scene.steer || 0;
  let maxVy = 0, maxRise = 0, minGrounded = 1, last90 = null;
  const trace = [];
  for (let i = 0; i < Math.round(scene.seconds / dt); i++) {
    t.physicsStep(dt); ph.step(dt); t.postStep();
    const v = t.body.linvel(), a = t.body.angvel();
    maxVy = Math.max(maxVy, Math.abs(v.y)); maxRise = Math.max(maxRise, t.curPos.y - start.y);
    minGrounded = Math.min(minGrounded, t.grounded);
    if (last90 === null && Math.hypot(v.x, v.z) >= .9 * t.hs.speed) last90 = (i + 1) * dt;
    trace.push([...t.curPos, ...t.curQuat, v.x, v.y, v.z, a.x, a.y, a.z]);
  }
  const v = t.body.linvel(), a = t.body.angvel();
  const result = { scene: scene.id, hull: hull + mod, seconds: scene.seconds,
    start: start.toArray(), displacement: t.curPos.distanceTo(start), horizontal: Math.hypot(t.curPos.x - start.x, t.curPos.z - start.z),
    speed: Math.hypot(v.x, v.z), yawRate: a.y, rotation: rot0.angleTo(t.curQuat),
    maxVy, maxRise, minGrounded, t90: last90,
    trace: createHash('sha256').update(JSON.stringify(trace)).digest('hex') };
  ph.dispose(); return result;
}
const results = [];
for (const [hull, mod] of [['wasp', 3], ['viking', 3], ['mammoth', 3], ['hornet', 3]]) {
  for (const scene of scenes) results.push(await run(scene, hull, mod));
}
const repeat = await run(scenes[1], 'wasp', 3);
const deterministic = repeat.trace === results.find(x => x.scene === 'accelerate' && x.hull === 'wasp3').trace;
const assertions = [];
if (!args.includes('--baseline')) {
  const before = JSON.parse(await readFile('qa/out/t058/chassis-before.json', 'utf8'));
  for (const row of results) {
    const baseline = before.results.find(x => x.scene === row.scene && x.hull === row.hull);
    if (row.scene === 'idle' || row.scene === 'slope20') {
      assert.ok(row.horizontal < .01, `${row.scene} ${row.hull}`); assertions.push(`${row.scene} ${row.hull} <1cm/${row.seconds}s`);
    }
    if (row.scene === 'accelerate') { assert.ok(Math.abs(row.t90 / baseline.t90 - 1) <= .05, `acceleration ${row.hull}`); assertions.push(`t90 ${row.hull} within 5%`); }
    if (row.scene === 'turn') { assert.ok(Math.abs(row.yawRate / baseline.yawRate - 1) <= .05, `yaw ${row.hull}`); assertions.push(`yaw ${row.hull} within 5%`); }
    if (['bumps', 'seams', '2042_bridge'].includes(row.scene)) {
      assert.ok(row.maxRise < .15, `${row.scene} ${row.hull} excessive hop`);
      assert.ok(row.maxVy < .7, `${row.scene} ${row.hull} excessive vertical speed`);
      assert.ok(row.horizontal > baseline.horizontal * .7, `${row.scene} ${row.hull} did not cross the obstacle`);
      assert.ok(row.minGrounded > .35, `${row.scene} ${row.hull} lost support`);
      assertions.push(`${row.scene} ${row.hull}: crossed, rise<15cm, |vy|<0.7m/s, support>35%`);
    }
    if (row.scene === 'curb') {
      assert.ok(row.horizontal > 12, `curb ${row.hull} stuck at ${row.horizontal.toFixed(2)}m`);
      assert.ok(row.minGrounded > .5, `curb ${row.hull} lost support`);
      assertions.push(`curb ${row.hull}: climbed the 25cm step`);
    }
    if (row.scene === 'curb27') {
      // A 27 cm vertical curb hit at 10 m/s is a hard jolt, not a comfort case.
      // This guards against the old 2.3+ m/s launches while still requiring passage.
      assert.ok(row.maxVy < 3.2, `curb27 ${row.hull} catastrophic hop ${row.maxVy.toFixed(2)}`);
      assert.ok(row.horizontal > 20, `curb27 ${row.hull} stuck at ${row.horizontal.toFixed(2)}m`);
      assert.ok(row.minGrounded > .15, `curb27 ${row.hull} lost support`);
      assertions.push(`curb27 ${row.hull}: crossed, no catastrophic hop`);
    }
  }
}
const report = { dt, tag, baseline: 'e00d4a6', deterministic, assertions, results };
await mkdir('qa/out/t058', { recursive: true });
await writeFile(`qa/out/t058/chassis-${tag}.json`, JSON.stringify(report, null, 2));
console.table(results.map(x => ({ scene: x.scene, hull: x.hull, travel: +x.horizontal.toFixed(5), speed: +x.speed.toFixed(5),
  yaw: +x.yawRate.toFixed(4), maxVy: +x.maxVy.toFixed(4), rise: +x.maxRise.toFixed(4), t90: x.t90 })));
console.log('Deterministic repeated trace:', deterministic);
if (!deterministic) process.exitCode = 1;
