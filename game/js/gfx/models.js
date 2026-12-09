// Tank part & prop geometry from original 3DS files (TO cm Z-up -> game metres Y-up).
import * as THREE from 'three';
import { parse3DS, buildTriangles, applyM, invert, mul, IDENTITY, bounds } from './parser3ds.js';
import { getBuffer } from '../core/assets.js';

const S = 0.01;
const toG = (x, y, z, out = new THREE.Vector3()) => out.set(x * S, z * S, -y * S);

function makeGeometry(tris, m) {
  // m: 3x4 matrix applied to positions (TO units) before conversion; normals use its rotation.
  const n = tris.pos.length / 3;
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = tris.pos[i * 3], y = tris.pos[i * 3 + 1], z = tris.pos[i * 3 + 2];
    const p = m ? applyM(m, x, y, z) : [x, y, z];
    pos[i * 3] = p[0] * S; pos[i * 3 + 1] = p[2] * S; pos[i * 3 + 2] = -p[1] * S;
    let nx = tris.nrm[i * 3], ny = tris.nrm[i * 3 + 1], nz = tris.nrm[i * 3 + 2];
    if (m) { const a = nx * m[0] + ny * m[1] + nz * m[2], b = nx * m[4] + ny * m[5] + nz * m[6], c = nx * m[8] + ny * m[9] + nz * m[10]; const l = Math.hypot(a, b, c) || 1; nx = a / l; ny = b / l; nz = c / l; }
    nrm[i * 3] = nx; nrm[i * 3 + 1] = nz; nrm[i * 3 + 2] = -ny;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(tris.uv, 2));
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

function relVerts(obj, inv) {
  const v = obj.verts, o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i += 3) { const p = applyM(inv, v[i], v[i + 1], v[i + 2]); o[i] = p[0]; o[i + 1] = p[1]; o[i + 2] = p[2]; }
  return o;
}

function obbOf(obj, invFrame) {
  // oriented box of a helper box object, in frame space (TO units) -> game {center, half, quat}
  const Wrel = obj.hasNode ? mul(invFrame, obj.world) : invFrame;
  const local = obj.hasNode ? relVerts(obj, invert(obj.world)) : obj.verts;
  const b = bounds(local);
  const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const cw = applyM(Wrel, c[0], c[1], c[2]);
  const cols = [[Wrel[0], Wrel[4], Wrel[8]], [Wrel[1], Wrel[5], Wrel[9]], [Wrel[2], Wrel[6], Wrel[10]]];
  const len = cols.map(a => Math.hypot(...a) || 1);
  const half = [0, 1, 2].map(k => (b.max[k] - b.min[k]) / 2 * len[k]);
  // rotation matrix columns in TO frame -> game frame (x, z, -y)
  const ax = cols.map((a, k) => toG(a[0] / len[k], a[1] / len[k], a[2] / len[k]).multiplyScalar(1 / S));
  const m = new THREE.Matrix4().makeBasis(ax[0], ax[2], ax[1].clone().negate());
  // local TO axes x,y,z map to game local x, -z, y  => half extents in game local (x, z_TO, y_TO)
  const quat = new THREE.Quaternion().setFromRotationMatrix(m);
  return { center: toG(cw[0], cw[1], cw[2]), half: new THREE.Vector3(half[0] * S, half[2] * S, half[1] * S), quat };
}

function bboxOf(obj, invFrame) {
  const v = relVerts(obj, invFrame);
  const b = bounds(v);
  return {
    center: toG((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2),
    bottom: toG((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]),
    top: toG((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.max[2]),
    size: new THREE.Vector3((b.max[0] - b.min[0]) * S, (b.max[2] - b.min[2]) * S, (b.max[1] - b.min[1]) * S),
  };
}

const partCache = new Map();
export function loadTankPart(file, kind) {
  const key = kind + ':' + file;
  if (!partCache.has(key)) partCache.set(key, (async () => {
    const r = parse3DS(await getBuffer('tanks/' + file));
    const re = kind === 'hull' ? /^hull$/i : /^turret/i;
    let frame = r.objects.find(o => re.test(o.name));
    if (!frame) frame = r.objects.reduce((a, b) => (b.faces.length > a.faces.length ? b : a));
    const inv = frame.hasNode ? invert(frame.world) : IDENTITY;
    const tris = buildTriangles({ ...frame, verts: relVerts(frame, inv) }, r.materials);
    const geometry = makeGeometry(tris, null);
    const part = { kind, file, geometry, bbox: geometry.boundingBox.clone() };
    const by = (rx) => r.objects.filter(o => o !== frame && rx.test(o.name));
    if (kind === 'hull') {
      const mount = by(/^mount/i)[0];
      part.mount = mount ? bboxOf(mount, inv).bottom : new THREE.Vector3(0, part.bbox.max.y, 0);
      const sp = (side) => by(new RegExp('^sp' + side + '\\d', 'i')).sort((a, b) => a.name.localeCompare(b.name)).map(o => {
        const bb = bboxOf(o, inv); return { origin: bb.top, length: bb.size.y };
      });
      part.suspension = { left: sp('L'), right: sp('R') };
      part.boxes = by(/^box/i).map(o => obbOf(o, inv));
      const body = by(/^body$/i)[0];
      part.body = body ? obbOf(body, inv) : null;
      const simple = by(/^simple/i);
      part.simple = simple.map(o => obbOf(o, inv));
    } else {
      part.muzzles = by(/^muzzle/i).sort((a, b) => a.name.localeCompare(b.name)).map(o => bboxOf(o, inv).center);
      if (!part.muzzles.length) part.muzzles = [new THREE.Vector3(0, (part.bbox.min.y + part.bbox.max.y) / 2, part.bbox.min.z)];
      const f = by(/^fmnt/i)[0];
      part.flagMount = f ? bboxOf(f, inv).bottom : new THREE.Vector3(0, part.bbox.max.y, part.bbox.max.z * 0.6);
    }
    return part;
  })());
  return partCache.get(key);
}

// --- props --------------------------------------------------------------------------
const propCache = new Map();
// Geometric edges, not UV seams. An open one-sided sheet has no back faces to
// populate a conventional back-face shadow map from some light directions.
// No tolerance welding: do not silently seal actual gaps in the source mesh.
export function needsTwoSidedShadow(pos) {
  const vertices=new Map(), edges=new Map(), stride=1+pos.length/3;
  const vertex=i=>{const k=`${pos[i]},${pos[i+1]},${pos[i+2]}`;
    if(!vertices.has(k))vertices.set(k,vertices.size);return vertices.get(k);};
  const edge=(a,b)=>{if(a===b)return;const key=Math.min(a,b)*stride+Math.max(a,b);
    const count=(edges.get(key)||0)+(a<b?1:-1);if(count===0)edges.delete(key);else edges.set(key,count);};
  for(let i=0;i<pos.length;i+=9){const a=vertex(i),b=vertex(i+3),c=vertex(i+6);edge(a,b);edge(b,c);edge(c,a);}
  return edges.size!==0;
}
// returns [{mat, tex (orig-relative path or null), color, alpha, pos, nrm, uv}] in TO units (prop local)
export function loadPropMesh(libDir, meshFile, mats) {
  const key = libDir + '/' + meshFile;
  if (!propCache.has(key)) propCache.set(key, (async () => {
    const r = parse3DS(await getBuffer('lib/' + libDir + '/' + meshFile));
    const parts = new Map();
    // v4: like the original MeshLoader, a prop is ONE mesh — the first object of the file. The other objects are
    // collision boxes / planes / triangles of the level editor ("01 - Default" grey) and occluders; they were never drawn
    const vis = r.objects.filter(o => o.faces.length && !/^occl/i.test(o.name) && !/^banner/i.test(o.name));
    const main = vis.find(o => o.faceMats.some(f => f.faces.length && mats && mats[f.name])) || vis[0];
    // prop origin = pivot of that object (the 3DS scene position of the object is irrelevant)
    const frame = main || r.objects[0];
    const inv = frame && frame.hasNode ? invert(frame.world) : IDENTITY;
    // the whole mesh gets one texture (the first material's map), also faces of other materials
    let defTex = null;
    if (main) for (const f of main.faceMats) if (f.faces.length && mats && mats[f.name]) { defTex = mats[f.name]; break; }
    for (const obj0 of main ? [main] : []) {
      const obj = inv === IDENTITY ? obj0 : { ...obj0, verts: relVerts(obj0, inv) };
      const tris = buildTriangles(obj, r.materials);
      if (!tris) continue;
      for (const g of tris.groups) {
        if (g.mat == null) continue; // faces without material are invisible in Alternativa3D
        const m = r.materials.get(g.mat);
        if (!m) continue;
        const texFile = (mats && mats[g.mat]) || defTex;
        const k = (texFile ? 't|' + texFile : (g.mat || '') + '|') + '|spec:' + (m.specularLevel ?? 1);
        if (!parts.has(k)) parts.set(k, { mat: g.mat, tex: texFile ? 'lib/' + libDir + '/' + texFile : null, color: m.diffuse, transparency: m.transparency, specularLevel: m.specularLevel ?? 1, chunks: [] });
        parts.get(k).chunks.push({ pos: tris.pos.subarray(g.start * 3, (g.start + g.count) * 3), nrm: tris.nrm.subarray(g.start * 3, (g.start + g.count) * 3), uv: tris.uv.subarray(g.start * 2, (g.start + g.count) * 2) });
      }
    }
    return [...parts.values()].map(p => {
      const n = p.chunks.reduce((a, c) => a + c.pos.length, 0);
      const pos = new Float32Array(n), nrm = new Float32Array(n), uv = new Float32Array(n / 3 * 2);
      let o = 0, ou = 0;
      for (const c of p.chunks) { pos.set(c.pos, o); nrm.set(c.nrm, o); uv.set(c.uv, ou); o += c.pos.length; ou += c.uv.length; }
      return { mat: p.mat, tex: p.tex, color: p.color, transparency: p.transparency, specularLevel: p.specularLevel,
        openShadow: needsTwoSidedShadow(pos), pos, nrm, uv };
    });
  })());
  return propCache.get(key);
}

export { makeGeometry };
