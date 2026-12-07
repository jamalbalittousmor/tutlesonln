// Rapier wrapper: static map collision (from the original collision primitives) + tank bodies + ray queries.
import RAPIER from '../../lib/rapier/rapier.js';
import * as THREE from 'three';

let initP = null;
export function initPhysics() { if (!initP) initP = RAPIER.init(); return initP; }
export { RAPIER };

export const G_STATIC = 0x0001, G_TANK = 0x0002, G_GHOST = 0x0004, G_DEBRIS = 0x0008;
export const groups = (member, filter) => ((member & 0xffff) << 16) | (filter & 0xffff);

const Y_AXIS = new THREE.Vector3(0, 1, 0);
export class Physics {
  constructor(gravity = 10) {
    this.world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
    this.world.timestep = 1 / 60;
    this.owners = new Map(); // collider handle -> owner object
    this.shotTargets = new Set(); this.shotRay = new THREE.Raycaster();
    this.shotLocal = new THREE.Matrix4(); this.shotRotation = new THREE.Quaternion();
    this.staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.debug = { tris: null, boxes: [] };
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    this.supportOrigin = new THREE.Vector3();
  }
  setGravity(g) { this.world.gravity = { x: 0, y: -g, z: 0 }; }
  // Semi-implicit solver substeps: sum(i/n)/n = (n+1)/(2n).
  // Verified by tools/qa/chassis.test.mjs against this vendored Rapier build.
  get gravityPositionFraction() { const n=this.world.numSolverIterations; return (n+1)/(2*n); }
  addMap(col) {
    const tris = col.tris;
    if (tris.length) {
      const idx = new Uint32Array(tris.length / 3); for (let i = 0; i < idx.length; i++) idx[i] = i;
      // T-059: weld duplicated vertices and fix internal edges so coplanar prop pieces
      // behave as one floor instead of a pile of independent triangles.
      const flags = RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES |
        RAPIER.TriMeshFlags.MERGE_DUPLICATE_VERTICES |
        RAPIER.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES |
        RAPIER.TriMeshFlags.DELETE_DUPLICATE_TRIANGLES;
      let desc;
      try { desc = RAPIER.ColliderDesc.trimesh(tris, idx, flags); }
      catch (e) { console.warn('trimesh flags rejected, using plain trimesh', e); desc = RAPIER.ColliderDesc.trimesh(tris, idx); }
      desc.setCollisionGroups(groups(G_STATIC, 0xffff)).setFriction(0.6);
      this.mapMesh = this.world.createCollider(desc, this.staticBody);
      this.owners.set(this.mapMesh.handle, { kind: 'static' });
    }
    for (const b of col.boxes) {
      const d = RAPIER.ColliderDesc.cuboid(Math.max(0.01, b.half.x), Math.max(0.01, b.half.y), Math.max(0.01, b.half.z))
        .setTranslation(b.center.x, b.center.y, b.center.z).setRotation({ x: b.quat.x, y: b.quat.y, z: b.quat.z, w: b.quat.w })
        .setCollisionGroups(groups(G_STATIC, 0xffff)).setFriction(0.6);
      const c = this.world.createCollider(d, this.staticBody);
      this.owners.set(c.handle, { kind: 'static' });
    }
    this.debug.tris = tris; this.debug.boxes = col.boxes;
    this.world.step();
  }
  step(dt) { this.world.timestep = dt; this.world.step(); }
  // nearest hit; opts: {exclude: rigidBody, staticOnly, solid, filter(owner)->bool}
  cast(origin, dir, max, opts = {}) {
    const r = this.ray; r.origin = origin; r.dir = dir;
    const filterGroups = opts.staticOnly ? groups(0xffff, G_STATIC) : groups(0xffff, opts.mask || (G_STATIC | G_TANK));
    const pred = opts.filter ? (c) => opts.filter(this.owners.get(c.handle)) : undefined;
    const hit = this.world.castRayAndGetNormal(r, max, opts.solid !== false, undefined, filterGroups, undefined, opts.exclude, pred);
    const t = hit ? hit.timeOfImpact ?? hit.toi : 0;
    const result = hit ? { dist: t, point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t), normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z), collider: hit.collider, owner: this.owners.get(hit.collider.handle) } : null;
    if (!opts.shot || opts.staticOnly) return result;
    return this.turretHits(origin, dir, result ? Math.min(max, result.dist) : max, opts)[0] || result;
  }
  // Suspension only: start at most one model-derived origin-to-track distance
  // higher, retaining the original ray endpoint. This finds a real top normal
  // when the ordinary origin is inside a box or slightly below a triangle.
  // Shot/visibility casts keep their original inside-solid and owner semantics.
  castSupport(origin, down, max, lift, exclude) {
    const start = this.supportOrigin.copy(origin).addScaledVector(down, -lift);
    const hit = this.cast(start, down, max + lift, { exclude });
    if (!hit || hit.normal.y <= 0 || hit.normal.dot(down) >= -.2) return null;
    hit.dist -= lift;
    hit.recovered = hit.dist < 0;
    return hit;
  }
  turretHits(origin, dir, max, opts) {
    if (opts.staticOnly || (opts.mask && !(opts.mask & G_TANK))) return [];
    const ray = this.shotRay; ray.set(origin, dir); ray.near = 0; ray.far = max;
    const hits = [];
    for (const tank of this.shotTargets) {
      if (!tank.body || tank.body === opts.exclude || !tank.alive || tank.ghost > 0) continue;
      if (opts.filter && !opts.filter({ kind: 'tank', tank })) continue;
      const mesh = tank.shotMesh;
      if (!mesh) continue;
      mesh.matrixWorld.compose(tank.curPos, tank.curQuat, mesh.scale);
      mesh.matrixWorld.multiply(this.shotLocal.compose(tank.hullPart.mount,
        this.shotRotation.setFromAxisAngle(Y_AXIS, tank.turretYaw), mesh.scale));
      const intersection = ray.intersectObject(mesh, false)[0];
      if (intersection) hits.push({ dist: intersection.distance, point: intersection.point,
        normal: intersection.face.normal.clone().transformDirection(mesh.matrixWorld), owner: { kind: 'tank', tank } });
    }
    return hits.sort((a, b) => a.dist - b.dist);
  }
  // all hits sorted by distance (for penetrating shots)
  castAll(origin, dir, max, opts = {}) {
    const r = this.ray; r.origin = origin; r.dir = dir;
    const out = [];
    const filterGroups = groups(0xffff, opts.staticOnly ? G_STATIC : opts.mask || (G_STATIC | G_TANK));
    this.world.intersectionsWithRay(r, max, true, (h) => {
      const t = h.timeOfImpact ?? h.toi;
      out.push({ dist: t, point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t), normal: new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z), collider: h.collider, owner: this.owners.get(h.collider.handle) });
      return true;
    }, undefined, filterGroups, undefined, opts.exclude,
      opts.filter ? c => opts.filter(this.owners.get(c.handle)) : undefined);
    out.sort((a, b) => a.dist - b.dist);
    if (opts.shot) { out.push(...this.turretHits(origin, dir, max, opts)); out.sort((a, b) => a.dist - b.dist); }
    return out;
  }
  // segment test against static world only
  visible(a, b) {
    const d = new THREE.Vector3().subVectors(b, a); const len = d.length(); if (len < 1e-3) return true;
    d.divideScalar(len);
    return !this.cast(a, d, len, { staticOnly: true });
  }
  createTankBody(tank, pos, quat, shape) {
    this.shotTargets.add(tank);
    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinearDamping(0.08).setAngularDamping(0.25).setCcdEnabled(true).setCanSleep(false);
    const { half, center, mass } = shape;
    const ix = mass / 12 * (4 * half.y * half.y + 4 * half.z * half.z), iy = mass / 12 * (4 * half.x * half.x + 4 * half.z * half.z), iz = mass / 12 * (4 * half.x * half.x + 4 * half.y * half.y);
    desc.setAdditionalMassProperties(mass, { x: 0, y: shape.comY, z: 0 }, { x: ix, y: iy, z: iz }, { x: 0, y: 0, z: 0, w: 1 });
    const body = this.world.createRigidBody(desc);
    const cols = [];
    for (const b of shape.boxes) {
      const d = b.vertices ? RAPIER.ColliderDesc.convexHull(b.vertices) :
        RAPIER.ColliderDesc.cuboid(b.half.x, b.half.y, b.half.z).setTranslation(b.center.x, b.center.y, b.center.z)
          .setRotation({ x: b.quat.x, y: b.quat.y, z: b.quat.z, w: b.quat.w });
      if (!d) throw new Error('Invalid chassis collision helper');
      d.setDensity(0).setFriction(0.05).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setRestitution(0)
        .setCollisionGroups(groups(G_TANK, G_STATIC | G_TANK | G_DEBRIS));
      const c = this.world.createCollider(d, body); cols.push(c); this.owners.set(c.handle, { kind: 'tank', tank });
    }
    return { body, colliders: cols };
  }
  setTankGhost(cols, ghost) {
    for (const c of cols) c.setCollisionGroups(ghost ? groups(G_GHOST, G_STATIC) : groups(G_TANK, G_STATIC | G_TANK | G_DEBRIS));
  }
  // destroyed hull: still a physical obstacle for tanks, but transparent for shots (rays only test static + live tanks)
  setTankWreck(cols) { for (const c of cols) c.setCollisionGroups(groups(G_DEBRIS, G_STATIC | G_TANK)); }
  removeBody(body, cols) {
    for (const tank of this.shotTargets) if (tank.body === body) this.shotTargets.delete(tank);
    for (const c of cols || []) this.owners.delete(c.handle);
    this.world.removeRigidBody(body);
  }
  dispose() { this.shotTargets.clear(); this.owners.clear(); this.world.free(); }
}
