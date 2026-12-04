// Rapier wrapper: static map collision (from the original collision primitives) + tank bodies + ray queries.
import RAPIER from '../../lib/rapier/rapier.js';
import * as THREE from 'three';

let initP = null;
export function initPhysics() { if (!initP) initP = RAPIER.init(); return initP; }
export { RAPIER };

export const G_STATIC = 0x0001, G_TANK = 0x0002, G_GHOST = 0x0004, G_DEBRIS = 0x0008;
export const groups = (member, filter) => ((member & 0xffff) << 16) | (filter & 0xffff);

const _ray = { o: null };
export class Physics {
  constructor(gravity = 10) {
    this.world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
    this.world.timestep = 1 / 60;
    this.owners = new Map(); // collider handle -> owner object
    this.staticBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.debug = { tris: null, boxes: [] };
    this.ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
  }
  setGravity(g) { this.world.gravity = { x: 0, y: -g, z: 0 }; }
  addMap(col) {
    const tris = col.tris;
    if (tris.length) {
      const idx = new Uint32Array(tris.length / 3); for (let i = 0; i < idx.length; i++) idx[i] = i;
      let desc = RAPIER.ColliderDesc.trimesh(tris, idx);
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
    if (!hit) return null;
    const t = hit.timeOfImpact ?? hit.toi;
    return { dist: t, point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t), normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z), collider: hit.collider, owner: this.owners.get(hit.collider.handle) };
  }
  // all hits sorted by distance (for penetrating shots)
  castAll(origin, dir, max, opts = {}) {
    const r = this.ray; r.origin = origin; r.dir = dir;
    const out = [];
    const filterGroups = groups(0xffff, opts.mask || (G_STATIC | G_TANK));
    this.world.intersectionsWithRay(r, max, true, (h) => {
      const t = h.timeOfImpact ?? h.toi;
      out.push({ dist: t, point: new THREE.Vector3(origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t), normal: new THREE.Vector3(h.normal.x, h.normal.y, h.normal.z), collider: h.collider, owner: this.owners.get(h.collider.handle) });
      return true;
    }, undefined, filterGroups, undefined, opts.exclude);
    out.sort((a, b) => a.dist - b.dist);
    return out;
  }
  // segment test against static world only
  visible(a, b) {
    const d = new THREE.Vector3().subVectors(b, a); const len = d.length(); if (len < 1e-3) return true;
    d.divideScalar(len);
    return !this.cast(a, d, len, { staticOnly: true });
  }
  createTankBody(tank, pos, quat, shape) {
    const desc = RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinearDamping(0.08).setAngularDamping(0.25).setCcdEnabled(true).setCanSleep(false);
    const { half, center, mass } = shape;
    const ix = mass / 12 * (4 * half.y * half.y + 4 * half.z * half.z), iy = mass / 12 * (4 * half.x * half.x + 4 * half.z * half.z), iz = mass / 12 * (4 * half.x * half.x + 4 * half.y * half.y);
    desc.setAdditionalMassProperties(mass, { x: 0, y: shape.comY, z: 0 }, { x: ix, y: iy, z: iz }, { x: 0, y: 0, z: 0, w: 1 });
    const body = this.world.createRigidBody(desc);
    const cols = [];
    for (const b of shape.boxes) {
      const d = RAPIER.ColliderDesc.cuboid(b.half.x, b.half.y, b.half.z).setTranslation(b.center.x, b.center.y, b.center.z)
        .setRotation({ x: b.quat.x, y: b.quat.y, z: b.quat.z, w: b.quat.w }).setDensity(0).setFriction(0.05).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setRestitution(0)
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
    for (const c of cols || []) this.owners.delete(c.handle);
    this.world.removeRigidBody(body);
  }
  dispose() { this.world.free(); }
}
