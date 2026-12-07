// T-060 geometric acceptance. No browser, textures or OS input.
// Run from the project root: node tools/qa/drop-probe.mjs [--label=repeat]
// All simulation output is confined to qa/out/t060/physics/.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { THREE as T, Physics, RAPIER, chassis, buildMapCollision, stats, manifest } from './gameModules.mjs';
const { toMatrix, toQuat, toVec } = await import('../../game/js/core/util.js');
const { loadPropMesh } = await import('../../game/js/gfx/models.js');
const { applyPhysicsTuning } = await import('../../game/js/game/tank.js');
await applyPhysicsTuning();

const DT = 1 / 60, SECONDS = 8, TAIL = 2, OUT = 'qa/out/t060/physics';
const label = process.argv.find(a => a.startsWith('--label='))?.slice(8) || 'after';
if (!/^[a-z0-9-]+$/.test(label)) throw new Error('Invalid output label');
const hash = x => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
const readJSON = async p => JSON.parse(await readFile(p, 'utf8'));
const map = await readJSON('game/orig/maps/summer_2042.json');
const libs = await readJSON('game/orig/lib/libs.json');
const mapCollision = buildMapCollision(map);
const box = (x, y, z, hx, hy, hz) => ({ center: new T.Vector3(x, y, z), half: new T.Vector3(hx, hy, hz), quat: new T.Quaternion() });
const floor = thickness => ({ tris: new Float32Array(), boxes: [box(0, -thickness / 2, 0, 500, thickness / 2, 500)] });
const planeData = count => {
  const columns = count === 1 ? 1 : 2, rows = count / columns;
  const size = count === 1 ? 100 : 5;
  return { boxes: [], tris: [], planes: Array.from({ length: count }, (_, i) =>
    [size * 100, size * 100, (i % columns - (columns - 1) / 2) * size * 100,
      (Math.floor(i / columns) - (rows - 1) / 2) * size * 100, 0, 0, 0, 0]) };
};

// Height queries use actual transformed visual triangles, without textures/WebGL.
// Barycentric lookup is double-sided. It measures vertical gap, not contact depth.
function visualSurface(triangles, layer, radius = 1.5) {
  const cells = new Map(), cellSize = 2;
  for (const tri of triangles) {
    const [a, b, c] = tri;
    const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
    if (Math.abs(det) < 1e-10) continue;
    const minY = Math.min(a.y, b.y, c.y), maxY = Math.max(a.y, b.y, c.y);
    if (maxY < layer - radius || minY > layer + .5) continue;
    const item = { a, b, c, det };
    for (let x = Math.floor(Math.min(a.x, b.x, c.x) / cellSize); x <= Math.floor(Math.max(a.x, b.x, c.x) / cellSize); x++) {
      for (let z = Math.floor(Math.min(a.z, b.z, c.z) / cellSize); z <= Math.floor(Math.max(a.z, b.z, c.z) / cellSize); z++) {
        const key = `${x},${z}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(item);
      }
    }
  }
  return (x, z) => {
    let top = -Infinity;
    for (const { a, b, c, det } of cells.get(`${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`) || []) {
      const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / det;
      const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / det;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const y = u * a.y + v * b.y + (1 - u - v) * c.y;
      if (y >= layer - radius && y <= layer + .5) top = Math.max(top, y);
    }
    return Number.isFinite(top) ? top : null;
  };
}

async function bridgeSurface(x, z) {
  const triangles = [], sourceProps = [], seen = new Set();
  for (const [index, p] of map.props.entries()) {
    // Local source bridge deck and its immediate neighbours. Other map collision
    // remains present; only the visual measurement is restricted to this layer.
    if (Math.abs(p[1] / 100 - x) > 12 || Math.abs(-p[2] / 100 - z) > 12) continue;
    const t = map.types[p[0]], lib = libs[t.lib], e = lib?.groups[t.group]?.[t.name];
    if (t.group !== 'Bridge' || !e?.mesh) continue;
    const key = p.join(','); if (seen.has(key)) continue; seen.add(key);
    const parts = await loadPropMesh(lib.dir, e.mesh, e.mats), m = toMatrix(...p.slice(1));
    sourceProps.push({ index, type: t, placement: p, mesh: `game/orig/lib/${lib.dir}/${e.mesh}` });
    for (const part of parts) for (let i = 0; i < part.pos.length; i += 9) {
      triangles.push([0, 3, 6].map(j => new T.Vector3(...part.pos.subarray(i + j, i + j + 3)).applyMatrix4(m)));
    }
  }
  return { height: visualSurface(triangles, 9), sourceProps, triangles: triangles.length };
}
const bridge = await bridgeSurface(-17.5, -17.5);
const flatHeight = () => 0;
const fixtures = [
  { id: 'flat-box-2m', collision: floor(2), height: flatHeight, top: 0, x: 0, z: 0 },
  { id: 'flat-box-016m', collision: floor(.16), height: flatHeight, top: 0, x: 0, z: 0 },
  ...[1, 4, 6, 8].map(n => ({ id: n === 1 ? 'flat-plane' : `coplanar-${n}`, collision: buildMapCollision(planeData(n)),
    height: (x, z) => n === 1 || (Math.abs(x) <= 5 && Math.abs(z) <= n / 2 * 2.5) ? 0 : null,
    top: 0, x: 0, z: n === 6 ? 2.5 : 0 })),
  { id: '2042-bridge-center', collision: mapCollision, height: bridge.height, top: 9, x: -17.5, z: -17.5 },
  { id: '2042-bridge-seam', collision: mapCollision, height: bridge.height, top: 9, x: -17.5, z: -20 },
];
// Moving landing: a long minimal floor with a seam at z=0; same top on both sides.
const moving = { id: 'moving-seam-10ms', top: 0, x: 0, z: 0, height: flatHeight,
  collision: { tris: new Float32Array(), boxes: [box(0, -.08, -100, 100, .08, 100), box(0, -.08, 100, 100, .08, 100)] }, speed: 10 };
fixtures.push(moving);

function hullGeometry(tank) {
  const a = tank.hullPart.geometry.attributes.position.array;
  const bottom = tank.hullPart.bbox.min.y, width = Math.max(Math.abs(tank.hullPart.bbox.min.x), Math.abs(tank.hullPart.bbox.max.x));
  const track = [], all = [], seen = new Set();
  for (let i = 0; i < a.length; i += 3) {
    const p = new T.Vector3(a[i], a[i + 1], a[i + 2]);
    const key = p.toArray().join(','); if (seen.has(key)) continue; seen.add(key);
    all.push(p);
    if (p.y <= bottom + .05 && Math.abs(p.x) >= width * .55) track.push(p);
  }
  if (track.length < 4) throw new Error(`Cannot identify track bottom for ${tank.loadout.hull}`);
  const helper = tank.shape.boxes.flatMap(b => b.vertices ?
    Array.from({ length: b.vertices.length / 3 }, (_, i) => new T.Vector3(...b.vertices.subarray(i * 3, i * 3 + 3))) :
    Array.from({ length: 8 }, (_, i) => new T.Vector3((i & 1 ? 1 : -1) * b.half.x,
      (i & 2 ? 1 : -1) * b.half.y, (i & 4 ? 1 : -1) * b.half.z).applyQuaternion(b.quat).add(b.center)));
  return { track, all, helper, bottom, width };
}

function metric(geometry, fixture, pos, quat) {
  let clearance = Infinity, lowest = null, covered = 0, visualMinY = Infinity, helperMinY = Infinity;
  const v = new T.Vector3();
  for (const p of geometry.track) {
    v.copy(p).applyQuaternion(quat).add(pos);
    visualMinY = Math.min(visualMinY, v.y);
    const top = fixture.height(v.x, v.z);
    if (top === null) continue;
    covered++;
    if (v.y - top < clearance) { clearance = v.y - top; lowest = { point: v.toArray(), surfaceY: top, local: p.toArray() }; }
  }
  for (const p of geometry.helper) helperMinY = Math.min(helperMinY, v.copy(p).applyQuaternion(quat).add(pos).y);
  return { clearance: Number.isFinite(clearance) ? clearance : null, penetration: Number.isFinite(clearance) ? Math.max(0, -clearance) : null,
    trackMinY: visualMinY, helperMinY, covered, samples: geometry.track.length, lowest };
}

function suspension(tank, before) {
  const rays = tank.contacts.length, g = tank.battle.gravity, mass = tank.hs.mass;
  const k = mass * g / (rays * .35), damping = 1.1 * Math.sqrt(k * mass / rays), cap = mass * 60 / rays;
  const up = new T.Vector3(0, 1, 0).applyQuaternion(before.quat), rel = new T.Vector3(), v = new T.Vector3();
  let maxCompression = 0, inside = 0, saturated = 0, appliedN = 0, valid = 0;
  for (const c of tank.contacts) {
    if (!c.hit) continue;
    const n = c.hit.normal;
    if (n.lengthSq() > 1e-8 && (n.dot(up) <= .2 || n.y <= 0)) continue;
    valid++;
    const compression = (c.neutralLength ?? c.L) - c.hit.dist;
    maxCompression = Math.max(maxCompression, compression);
    if (n.lengthSq() < 1e-8 && c.hit.dist === 0) inside++;
    const speed = v.crossVectors(before.angular, rel.subVectors(c.o, before.pos)).add(before.velocity).dot(up);
    const raw = Math.max(0, k * compression - damping * speed);
    if (raw >= cap) saturated++;
    appliedN += Math.min(raw, cap);
  }
  return { valid, inside, saturated, maxCompression, appliedN, kPerRay: k, dampingPerRay: damping, forceCapPerRay: cap };
}
function state(t) {
  const v = t.body.linvel(), w = t.body.angvel();
  return { pos: t.curPos.clone(), quat: t.curQuat.clone(), velocity: new T.Vector3(v.x, v.y, v.z), angular: new T.Vector3(w.x, w.y, w.z) };
}
const contactDetails = t => t.contacts.map(c => ({ origin: c.o.toArray(), length: c.L, hit: c.hit &&
  { distance: c.hit.dist, point: c.hit.point.toArray(), normal: c.hit.normal.toArray(), kind: c.hit.owner?.kind } }));
function collisionAt(ph, fixture, point) {
  const h = ph.cast(new T.Vector3(point[0], fixture.top + 4, point[2]), new T.Vector3(0, -1, 0), 12, { staticOnly: true });
  return h ? { top: h.point.y, normal: h.normal.toArray(), visualY: fixture.height(point[0], point[2]) } : null;
}

const hulls = ['wasp', 'hornet', 'viking', 'mammoth'];
const metadata = new Map();
async function runDrop(fixture, hull, mod, height, options = {}) {
  const ph = new Physics(10);
  if (options.solverIterations) ph.world.numSolverIterations = options.solverIterations;
  if (options.ccdSubsteps) ph.world.maxCcdSubsteps = options.ccdSubsteps;
  ph.addMap(fixture.collision);
  const flightEstimate = Math.sqrt(2 * height / 10);
  const startZ = fixture.z + (fixture.speed ? fixture.speed * (1 - Math.exp(-.08 * flightEstimate)) / .08 : 0);
  const tank = await chassis(ph, hull, mod, new T.Vector3(fixture.x, fixture.top + height, startZ));
  tank.prevPos.copy(tank.curPos); tank.prevQuat.copy(tank.curQuat);
  if (options.ccd === false) tank.body.enableCcd(false);
  if (fixture.speed) tank.body.setLinvel({ x: 0, y: 0, z: -fixture.speed }, true);
  const geometry = hullGeometry(tank), key = `${hull}${mod}`;
  if (!metadata.has(key)) metadata.set(key, { hull, mod, file: tank.hullPart.file, stats: tank.hs,
    visualBottom: geometry.bottom, trackBottomVertices: geometry.track.map(v => v.toArray()),
    minimumHelperLocalY: Math.min(...geometry.helper.map(v => v.y)),
    suspension: [...tank.suspension.left, ...tank.suspension.right].map(r => ({ origin: r.origin.toArray(), length: r.length,
      neutralLength: r.neutralLength, staticWeight: r.staticWeight,
      flatEquilibriumOriginYIgnoringIntegrator: r.neutralLength - .35 * r.staticWeight - r.origin.y })) });
  const result = { id: `${fixture.id}/${key}/${height}m${options.name ? '/' + options.name : ''}`, fixture: fixture.id,
    hull, mod, height, options, start: tank.curPos.toArray(), dt: DT, seconds: SECONDS,
    world: { solverIterations: ph.world.numSolverIterations, maxCcdSubsteps: ph.world.maxCcdSubsteps, ccd: tank.body.isCcdEnabled() },
    firstSupport: null, peak: null, maximumPenetration: 0, minimumTrackClearance: Infinity,
    insideRaySamples: 0, saturatedRaySamples: 0, missingVisualFrames: 0, maxStateSyncError: 0 };
  const trace = [], full = [], tail = [];
  try {
    for (let i = 0; i < SECONDS / DT; i++) {
      const before = state(tank);
      tank.physicsStep(DT);
      const s = suspension(tank, before);
      if (s.valid && !result.firstSupport) result.firstSupport = { time: i * DT, originY: before.pos.y,
        downwardSpeed: -before.velocity.y, ...s, contacts: contactDetails(tank) };
      ph.step(DT); tank.postStep();
      const m = metric(geometry, fixture, tank.curPos, tank.curQuat), after = state(tank);
      const bodyPos = tank.body.translation();
      result.maxStateSyncError = Math.max(result.maxStateSyncError,
        tank.curPos.distanceTo(new T.Vector3(bodyPos.x, bodyPos.y, bodyPos.z)));
      result.insideRaySamples += s.inside; result.saturatedRaySamples += s.saturated;
      if (m.clearance === null) result.missingVisualFrames++;
      else {
        result.minimumTrackClearance = Math.min(result.minimumTrackClearance, m.clearance);
        if (!result.peak || m.penetration > result.maximumPenetration) {
          result.maximumPenetration = m.penetration;
          result.peak = { step: i + 1, time: (i + 1) * DT, ...m, origin: tank.curPos.toArray(), quaternion: tank.curQuat.toArray(),
            velocity: after.velocity.toArray(), suspensionBeforeIntegration: s, contactsBeforeIntegration: contactDetails(tank),
            collisionAtLowest: collisionAt(ph, fixture, m.lowest.point),
            interpolation: [0, .5, 1].map(alpha => ({ alpha, clearance: metric(geometry, fixture,
              new T.Vector3().lerpVectors(tank.prevPos, tank.curPos, alpha),
              new T.Quaternion().slerpQuaternions(tank.prevQuat, tank.curQuat, alpha)).clearance })) };
        }
      }
      if ((i + 1) * DT > SECONDS - TAIL) tail.push(m.penetration);
      trace.push([(i + 1) * DT, tank.curPos.y, m.clearance, m.penetration, m.helperMinY - fixture.top,
        tank.grounded, after.velocity.y, s.maxCompression, s.inside, s.saturated, s.appliedN, m.covered]);
      full.push([...tank.curPos, ...tank.curQuat, ...after.velocity, ...after.angular, ...trace.at(-1)]);
    }
    const end = metric(geometry, fixture, tank.curPos, tank.curQuat), v = tank.body.linvel();
    const validTail = tail.filter(x => x !== null);
    result.settled = { windowSeconds: TAIL, validSamples: validTail.length,
      minimumPenetration: validTail.length ? Math.min(...validTail) : null,
      maximumPenetration: validTail.length ? Math.max(...validTail) : null,
      meanPenetration: validTail.length ? validTail.reduce((a, b) => a + b, 0) / validTail.length : null,
      finalPenetration: end.penetration, finalClearance: end.clearance, finalOrigin: tank.curPos.toArray(), finalQuaternion: tank.curQuat.toArray(),
      finalVerticalSpeed: v.y, grounded: tank.grounded, collisionAtLowest: end.lowest && collisionAt(ph, fixture, end.lowest.point),
      contacts: contactDetails(tank) };
    result.traceSha256 = hash(full);
    if (!Number.isFinite(result.minimumTrackClearance)) result.minimumTrackClearance = null;
    return { result, trace };
  } finally { ph.dispose(); }
}

// Same scene setup and inputs as chassis.mjs, with output in the allowed folder.
async function driveScene(hull, scene) {
  const ph = new Physics(); ph.addMap(floor(2));
  try {
    const t = await chassis(ph, hull, 3);
    for (let i = 0; i < 180; i++) { t.physicsStep(DT); ph.step(DT); t.postStep(); }
    t.input.throttle = scene === 'accelerate' ? 1 : 0;
    t.input.steer = scene === 'turn' ? 1 : 0;
    const trace = []; let t90 = null;
    for (let i = 0; i < (scene === 'accelerate' ? 360 : 240); i++) {
      t.physicsStep(DT); ph.step(DT); t.postStep();
      const v = t.body.linvel(), w = t.body.angvel();
      if (t90 === null && Math.hypot(v.x, v.z) >= .9 * t.hs.speed) t90 = (i + 1) * DT;
      trace.push([...t.curPos, ...t.curQuat, v.x, v.y, v.z, w.x, w.y, w.z]);
    }
    return { hull: `${hull}3`, scene, t90, yawRate: t.body.angvel().y, traceSha256: hash(trace) };
  } finally { ph.dispose(); }
}

function axisAudit() {
  const counts = { ...mapCollision.counts, upwardPlanes: 0, upwardPlanesReplaced: 0, otherPlanesReplaced: 0, outputBoxes: mapCollision.boxes.length,
    inputBoxes: map.boxes.length, triangles: mapCollision.tris.length / 9 };
  const examples = [];
  for (const [index, p] of map.planes.entries()) {
    const [w, l, x, y, z, rx, ry, rz] = p, q = toQuat(rx, ry, rz);
    const actual = new T.Vector3(0, 0, 1).transformDirection(toMatrix(x, y, z, rx, ry, rz));
    const used = new T.Vector3(0, 1, 0).applyQuaternion(q);
    const replaced = used.y > .95 && Math.abs(w * l) > 10000;
    if (actual.y > .95) { counts.upwardPlanes++; if (replaced) counts.upwardPlanesReplaced++; }
    else if (replaced) counts.otherPlanesReplaced++;
    if (replaced) examples.push({ index, source: p, actualNormal: actual.toArray(), classificationNormal: used.toArray() });
  }
  const identities = [[0, 0, 0], [-Math.PI / 2, 0, 0], [0, 0, Math.PI / 2]].map(([rx, ry, rz]) => {
    const normal = new T.Vector3(0, 0, 1).transformDirection(toMatrix(0, 0, 0, rx, ry, rz));
    const yBasis = new T.Vector3(0, 1, 0).applyQuaternion(toQuat(rx, ry, rz));
    return { rotation: [rx, ry, rz], actual: normal.toArray(), yBasis: yBasis.toArray(), error: normal.distanceTo(yBasis) };
  });
  return { counts, examples, identities, syntheticHorizontal: { input: planeData(1).planes[0],
    outputBoxes: buildMapCollision(planeData(1)).boxes.length, outputTriangles: buildMapCollision(planeData(1)).tris.length / 9 } };
}
function rayOriginAudit() {
  return [['box', floor(2)], ['plane', buildMapCollision(planeData(1))]].map(([name, collision]) => {
    const ph = new Physics(); ph.addMap(collision);
    try { return { fixture: name, samples: [.2, .001, 0, -.001, -.1].map(y => {
      const hit = ph.cast(new T.Vector3(0, y, 0), new T.Vector3(0, -1, 0), 1, { staticOnly: true });
      return { originY: y, hit: hit && { distance: hit.dist, normal: hit.normal.toArray(), point: hit.point.toArray() } };
    }) }; } finally { ph.dispose(); }
  });
}

const distribution = values => {
  const a = [...values].sort((x, y) => x - y);
  return { count: a.length, mean: a.reduce((x, y) => x + y, 0) / a.length, p50: a[Math.floor(a.length * .5)], p95: a[Math.floor(a.length * .95)], max: a.at(-1) };
};
async function profile(fixture, hull) {
  const ph = new Physics(); ph.addMap(fixture.collision);
  try {
    const t = await chassis(ph, hull, 3, new T.Vector3(fixture.x, fixture.top + .3, fixture.z));
    for (let i = 0; i < 180; i++) { t.physicsStep(DT); ph.step(DT); t.postStep(); }
    const cast = ph.cast.bind(ph), casts = [], chassisTimes = [], solverTimes = [], postTimes = [];
    ph.cast = (...args) => { const start = performance.now(); const hit = cast(...args); casts.push(performance.now() - start); return hit; };
    for (let i = 0; i < 600; i++) {
      let start = performance.now(); t.physicsStep(DT); chassisTimes.push(performance.now() - start);
      start = performance.now(); ph.step(DT); solverTimes.push(performance.now() - start);
      start = performance.now(); t.postStep(); postTimes.push(performance.now() - start);
    }
    return { fixture: fixture.id, hull, measuredSteps: 600, castsPerStep: casts.length / 600,
      chassisIncludingTimedCastsMs: distribution(chassisTimes), worldStepMs: distribution(solverTimes),
      postStepMs: distribution(postTimes), singleCastMs: distribution(casts),
      timedCastShareOfChassis: casts.reduce((a, b) => a + b, 0) / chassisTimes.reduce((a, b) => a + b, 0),
      note: 'Wall-clock Node diagnostics, instrumentation included; not a browser FPS benchmark.' };
  } finally { ph.dispose(); }
}

const results = [], traces = [], diagnostic = [];
for (const fixture of fixtures) {
  for (const hull of hulls) for (const height of [2, 5, 10, 20]) {
    const run = await runDrop(fixture, hull, 3, height); results.push(run.result); traces.push({ id: run.result.id, frames: run.trace });
  }
  console.log(`Measured ${fixture.id}: 16 drops`);
}
// All 28 hull/mod combinations at 20 m catch model-specific equilibrium offsets.
for (const hull of stats.HULLS) for (let mod = 0; mod < 4; mod++) {
  if (mod === 3 && hulls.includes(hull)) continue;
  const run = await runDrop(fixtures[0], hull, mod, 20); results.push(run.result); traces.push({ id: run.result.id, frames: run.trace });
}
// One variable per diagnostic; the baseline always remains fixed 1/60 s.
for (const hull of ['wasp', 'hornet']) for (const options of [
  { name: 'solver2', solverIterations: 2 }, { name: 'solver8', solverIterations: 8 },
  { name: 'ccd-off', ccd: false }, { name: 'ccd-substeps4', ccdSubsteps: 4 },
]) {
  const run = await runDrop(fixtures[0], hull, 3, 20, options); diagnostic.push(run.result); traces.push({ id: run.result.id, frames: run.trace });
}
const repeatChecks = [];
for (const fixture of [fixtures[0], fixtures[7]]) for (const hull of ['wasp', 'hornet']) {
  const first = results.find(r => r.fixture === fixture.id && r.hull === hull && r.mod === 3 && r.height === 20);
  const repeated = await runDrop(fixture, hull, 3, 20);
  repeatChecks.push({ id: first.id, traceSha256: first.traceSha256, repeated: repeated.result.traceSha256,
    identical: first.traceSha256 === repeated.result.traceSha256 });
}
const historical = await readJSON('qa/out/t058/chassis-before.json');
const regression = [];
for (const hull of hulls) for (const scene of ['accelerate', 'turn']) {
  const row = await driveScene(hull, scene), repeated = await driveScene(hull, scene);
  const old = historical.results.find(r => r.hull === row.hull && r.scene === scene);
  const metricName = scene === 'accelerate' ? 't90' : 'yawRate';
  regression.push({ ...row, repeatedTraceIdentical: row.traceSha256 === repeated.traceSha256,
    historicalReference: 'qa/out/t058/chassis-before.json', metric: metricName, before: old[metricName],
    relativeDifference: row[metricName] / old[metricName] - 1, withinFivePercent: Math.abs(row[metricName] / old[metricName] - 1) <= .05 });
}
const timings = [];
for (const fixture of [fixtures[0], fixtures[6]]) for (const hull of ['wasp', 'hornet']) timings.push(await profile(fixture, hull));
const sourceHashes = {};
for (const file of ['tools/qa/drop-probe.mjs', 'tools/qa/gameModules.mjs', 'tools/qa/game-loader.mjs', 'game/js/game/tank.js',
  'game/js/game/physics.js', 'game/js/gfx/mapbuild.js', 'game/js/gfx/models.js', 'game/js/core/util.js',
  'game/orig/maps/summer_2042.json', 'game/assets/tuning/physics.json']) sourceHashes[file] = hash(await readFile(file, 'utf8'));
const report = { schema: 1, label, node: process.version, dt: DT, gravity: 10, durationSeconds: SECONDS, settledWindowSeconds: TAIL,
  proposedVisualToleranceM: .05, toleranceIsOriginalReference: false, sourceHashes,
  definitions: { minimumTrackClearance: 'min(vertex.worldY - actual visual surface height at the same XZ), metres; negative = submerged',
    maximumPenetration: 'max(0, -minimumTrackClearance) over sampled 1/60 s endpoints',
    settled: 'last 2 seconds of an 8 second simulation; final penetration and min/max/mean in that window',
    trackSamples: 'unique original hull mesh vertices within 5 cm of the local minimum Y and outer 45% on either side',
    height: 'initial body/root origin above support top, not free space below the hull; all meshes have local bottom approximately zero',
    contacts: 'suspension cast results before the world step; pose and penetration after integration',
    helperMinY: 'lowest vertex of the actual clipped convex hull/cuboid, not the untrimmed helper or AABB' },
  limitations: ['No browser: geometric intersection is not a screenshot or visual acceptance.',
    'Track low-strip vertex sampling and vertical height are exact for sampled vertices on a flat top; do not measure mesh intersection volume, texture alpha, or all rotated silhouette edges.',
    'Peaks are sampled at 1/60 s; internal CCD/solver extrema between endpoints may be larger.',
    'Bridge visual metric includes nearby source Bridge props on the 9 m layer; full 2042 collision is simulated. The owner screenshot location is unknown.',
    'No other tanks, weapons, network prediction or player input except the explicitly identified moving landing.',
    'The 0.05 m value is a proposed visual error bound, not a measurement from original Tanki.'],
  geometryAudit: axisAudit(), rayOrigins: rayOriginAudit(), bridgeVisual: { sourceProps: bridge.sourceProps, triangleCount: bridge.triangles },
  hullGeometry: [...metadata.values()], results, diagnostic, repeatChecks, regression, timings,
  reproducible: repeatChecks.every(r => r.identical) && regression.every(r => r.repeatedTraceIdentical),
  driveRegressionPass: regression.every(r => r.withinFivePercent),
  physicsDigest: hash({ results, diagnostic, regression }), knownVisualFailures: results.filter(r => r.maximumPenetration > .05).length };
await mkdir(OUT, { recursive: true });
await writeFile(`${OUT}/${label}.json`, JSON.stringify(report, null, 2) + '\n');
await writeFile(`${OUT}/${label}-traces.json`, JSON.stringify({ dt: DT, columns: ['time', 'originY', 'trackClearance', 'penetration',
  'helperClearance', 'grounded', 'verticalVelocity', 'maxCompression', 'insideRays', 'saturatedRays', 'springForceN', 'coveredTrackSamples'], traces }) + '\n');
await writeFile(`${OUT}/${label}.csv`, ['fixture,hull,mod,height_m,max_penetration_m,settled_max_m,settled_final_m,inside_ray_samples,saturated_ray_samples',
  ...results.map(r => [r.fixture, r.hull, r.mod, r.height, r.maximumPenetration, r.settled.maximumPenetration,
    r.settled.finalPenetration, r.insideRaySamples, r.saturatedRaySamples].join(','))].join('\n') + '\n');
console.table(results.filter(r => r.height === 20 && r.mod === 3 && hulls.includes(r.hull)).map(r => ({ scene: r.fixture, hull: r.hull,
  peak_m: +r.maximumPenetration.toFixed(5), settled_m: +r.settled.finalPenetration?.toFixed(5), inside: r.insideRaySamples })));
console.log(JSON.stringify({ drops: results.length, diagnostics: diagnostic.length, reproducible: report.reproducible,
  driveRegressionPass: report.driveRegressionPass, knownVisualFailures: report.knownVisualFailures, physicsDigest: report.physicsDigest,
  output: `${OUT}/${label}.json` }));
if (!report.reproducible || !report.driveRegressionPass || report.knownVisualFailures) process.exitCode = 1;
