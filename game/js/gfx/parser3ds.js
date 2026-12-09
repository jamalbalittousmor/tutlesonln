// 3DS parser with Alternativa3D semantics (keyframer hierarchy, pivots, axis-angle rotations,
// smoothing groups, UV mapping transforms). Output stays in source units (TO: cm, Z-up, +Y forward).

const ID = {
  MAIN: 0x4D4D, EDIT: 0x3D3D, OBJECT: 0x4000, TRIMESH: 0x4100, VERTS: 0x4110, FACES: 0x4120, FACEMAT: 0x4130,
  UVS: 0x4140, SMOOTH: 0x4150, MATRIX: 0x4160, MATERIAL: 0xAFFF, MAT_NAME: 0xA000, MAT_DIFFUSE: 0xA020,
  MAT_SPEC_LEVEL: 0xA041, MAT_TRANSP: 0xA050, MAT_TEXMAP: 0xA200, MAP_FILE: 0xA300, MAP_USCALE: 0xA354, MAP_VSCALE: 0xA356,
  MAP_UOFF: 0xA358, MAP_VOFF: 0xA35A, MAP_ROT: 0xA35C, KEYF: 0xB000, NODE_HDR: 0xB010, NODE_DUMMY: 0xB011,
  PIVOT: 0xB013, POS: 0xB020, ROT: 0xB021, SCL: 0xB022, COLOR_F: 0x0010, COLOR_24: 0x0011, LIN_COLOR_24: 0x0012,
  PCT_I: 0x0030, PCT_F: 0x0031,
};

function cstr(dv, o, end) {
  let s = '';
  while (o < end) { const c = dv.getUint8(o++); if (!c) break; s += String.fromCharCode(c); }
  return [s, o];
}

// Alternativa: getRotationFrom3DSAngleAxis(angle, x, z, y) — note the swapped argument names.
function a3dEuler(angle, x, z, y) {
  const s = Math.sin(angle), c = Math.cos(angle), t = 1 - c;
  const k = x * y * t + z * s;
  if (k >= 1) { const h = angle / 2; return [0, -Math.PI / 2, -2 * Math.atan2(x * Math.sin(h), Math.cos(h))]; }
  if (k <= -1) { const h = angle / 2; return [0, Math.PI / 2, 2 * Math.atan2(x * Math.sin(h), Math.cos(h))]; }
  return [
    -Math.atan2(x * s - y * z * t, 1 - (x * x + z * z) * t),
    -Math.asin(x * y * t + z * s),
    -Math.atan2(y * s - x * z * t, 1 - (y * y + z * z) * t),
  ];
}

// 3x4 affine matrices stored as [a,b,c,d, e,f,g,h, i,j,k,l] (rows), like Alternativa's Transform3D.
function compose(px, py, pz, rx, ry, rz, sx, sy, sz) {
  const cx = Math.cos(rx), snx = Math.sin(rx), cy = Math.cos(ry), sny = Math.sin(ry), cz = Math.cos(rz), snz = Math.sin(rz);
  const czsy = cz * sny, szsy = snz * sny;
  return [
    cz * cy * sx, czsy * snx * sy - snz * cx * sy, czsy * cx * sz + snz * snx * sz, px,
    snz * cy * sx, szsy * snx * sy + cz * cx * sy, szsy * cx * sz - cz * snx * sz, py,
    -sny * sx, cy * snx * sy, cy * cx * sz, pz,
  ];
}
export function mul(m, n) {
  return [
    m[0] * n[0] + m[1] * n[4] + m[2] * n[8], m[0] * n[1] + m[1] * n[5] + m[2] * n[9], m[0] * n[2] + m[1] * n[6] + m[2] * n[10], m[0] * n[3] + m[1] * n[7] + m[2] * n[11] + m[3],
    m[4] * n[0] + m[5] * n[4] + m[6] * n[8], m[4] * n[1] + m[5] * n[5] + m[6] * n[9], m[4] * n[2] + m[5] * n[6] + m[6] * n[10], m[4] * n[3] + m[5] * n[7] + m[6] * n[11] + m[7],
    m[8] * n[0] + m[9] * n[4] + m[10] * n[8], m[8] * n[1] + m[9] * n[5] + m[10] * n[9], m[8] * n[2] + m[9] * n[6] + m[10] * n[10], m[8] * n[3] + m[9] * n[7] + m[10] * n[11] + m[11],
  ];
}
export function invert(m) {
  const [a, b, c, d, e, f, g, h, i, j, k, l] = m;
  const det = 1 / (-c * f * i + b * g * i + c * e * j - a * g * j - b * e * k + a * f * k);
  return [
    (-g * j + f * k) * det, (c * j - b * k) * det, (-c * f + b * g) * det, (d * g * j - c * h * j - d * f * k + b * h * k + c * f * l - b * g * l) * det,
    (g * i - e * k) * det, (-c * i + a * k) * det, (c * e - a * g) * det, (c * h * i - d * g * i + d * e * k - a * h * k - c * e * l + a * g * l) * det,
    (-f * i + e * j) * det, (b * i - a * j) * det, (-b * e + a * f) * det, (d * f * i - b * h * i - d * e * j + a * h * j + b * e * l - a * f * l) * det,
  ];
}
export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
export function applyM(m, x, y, z) {
  return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}

export function parse3DS(buffer) {
  const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer);
  const objects = new Map();
  const materials = new Map();
  const nodes = [];

  function readColor(o, end) {
    let col = null;
    while (o + 6 <= end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      if (len < 6) break;
      if (id === ID.COLOR_24 || id === ID.LIN_COLOR_24) col = [dv.getUint8(o + 6) / 255, dv.getUint8(o + 7) / 255, dv.getUint8(o + 8) / 255];
      else if (id === ID.COLOR_F) col = [dv.getFloat32(o + 6, true), dv.getFloat32(o + 10, true), dv.getFloat32(o + 14, true)];
      o += len;
    }
    return col;
  }
  function readPct(o, end) {
    while (o + 6 <= end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      if (len < 6) break;
      if (id === ID.PCT_I) return dv.getUint16(o + 6, true);
      if (id === ID.PCT_F) return dv.getFloat32(o + 6, true);
      o += len;
    }
    return 0;
  }
  function walk(o, end, ctx) {
    while (o + 6 <= end) {
      const id = dv.getUint16(o, true), len = dv.getUint32(o + 2, true);
      if (len < 6 || o + len > end) break;
      const b = o + 6, e = o + len;
      switch (id) {
        case ID.MAIN: case ID.EDIT: case ID.KEYF: walk(b, e, ctx); break;
        case ID.OBJECT: {
          const [name, p] = cstr(dv, b, e);
          const obj = { name, verts: null, uvs: null, faces: null, smooth: null, faceMats: [], matrix: null };
          walk(p, e, obj);
          if (obj.verts) objects.set(name, obj);
          break;
        }
        case ID.TRIMESH: walk(b, e, ctx); break;
        case ID.VERTS: {
          const n = dv.getUint16(b, true), a = new Float32Array(n * 3);
          for (let i = 0; i < n * 3; i++) a[i] = dv.getFloat32(b + 2 + i * 4, true);
          ctx.verts = a; break;
        }
        case ID.UVS: {
          const n = dv.getUint16(b, true), a = new Float32Array(n * 2);
          for (let i = 0; i < n * 2; i++) a[i] = dv.getFloat32(b + 2 + i * 4, true);
          ctx.uvs = a; break;
        }
        case ID.FACES: {
          const n = dv.getUint16(b, true), a = new Uint16Array(n * 3);
          for (let i = 0; i < n; i++) {
            a[i * 3] = dv.getUint16(b + 2 + i * 8, true); a[i * 3 + 1] = dv.getUint16(b + 4 + i * 8, true); a[i * 3 + 2] = dv.getUint16(b + 6 + i * 8, true);
          }
          ctx.faces = a;
          walk(b + 2 + n * 8, e, ctx);
          break;
        }
        case ID.FACEMAT: {
          const [name, p] = cstr(dv, b, e);
          const n = dv.getUint16(p, true), a = new Uint16Array(n);
          for (let i = 0; i < n; i++) a[i] = dv.getUint16(p + 2 + i * 2, true);
          ctx.faceMats.push({ name, faces: a }); break;
        }
        case ID.SMOOTH: {
          const n = ctx.faces ? ctx.faces.length / 3 : 0, a = new Uint32Array(n);
          for (let i = 0; i < n && b + i * 4 + 4 <= e; i++) a[i] = dv.getUint32(b + i * 4, true);
          ctx.smooth = a; break;
        }
        case ID.MATRIX: {
          const f = []; for (let i = 0; i < 12; i++) f.push(dv.getFloat32(b + i * 4, true));
          // file: X axis, Y axis, Z axis, origin -> rows of affine matrix
          ctx.matrix = [f[0], f[3], f[6], f[9], f[1], f[4], f[7], f[10], f[2], f[5], f[8], f[11]];
          break;
        }
        case ID.MATERIAL: {
          const m = { name: '', tex: null, diffuse: null, transparency: 0, uScale: 1, vScale: 1, uOff: 0, vOff: 0, rot: 0 };
          walk(b, e, m); materials.set(m.name, m); break;
        }
        case ID.MAT_NAME: ctx.name = cstr(dv, b, e)[0]; break;
        case ID.MAT_DIFFUSE: ctx.diffuse = readColor(b, e); break;
        case ID.MAT_SPEC_LEVEL: {
          // 3DS integer percentage is 0..100, floating percentage is 0..1.
          // An absent/unknown representation is not the authored value zero.
          if (e-b < 6) break;
          const type=dv.getUint16(b,true), size=dv.getUint32(b+2,true);
          if(size>e-b) break;
          const level=type===ID.PCT_I && size===8 ? dv.getUint16(b+6,true)/100 :
            type===ID.PCT_F && size===10 ? dv.getFloat32(b+6,true) : NaN;
          if(Number.isFinite(level)) ctx.specularLevel=Math.max(0,Math.min(1,level));
          break;
        }
        case ID.MAT_TRANSP: ctx.transparency = readPct(b, e) / 100; break;
        case ID.MAT_TEXMAP: walk(b, e, ctx); break;
        case ID.MAP_FILE: ctx.tex = cstr(dv, b, e)[0]; break;
        case ID.MAP_USCALE: ctx.uScale = dv.getFloat32(b, true); break;
        case ID.MAP_VSCALE: ctx.vScale = dv.getFloat32(b, true); break;
        case ID.MAP_UOFF: ctx.uOff = dv.getFloat32(b, true); break;
        case ID.MAP_VOFF: ctx.vOff = dv.getFloat32(b, true); break;
        case ID.MAP_ROT: ctx.rot = dv.getFloat32(b, true); break;
        default:
          if (id >= 0xB001 && id <= 0xB007) {
            const node = { type: id, name: '', parent: 0xFFFF, pivot: null, pos: null, rot: null, scl: null };
            walk(b, e, node); nodes.push(node);
          } else if (ctx && ctx.type !== undefined) {
            // node sub-chunks
            if (id === ID.NODE_HDR) {
              const [name, p] = cstr(dv, b, e); ctx.name = name; ctx.parent = dv.getUint16(p + 4, true);
            } else if (id === ID.NODE_DUMMY) { ctx.instanceOf = ctx.name; ctx.name = cstr(dv, b, e)[0]; }
            else if (id === ID.PIVOT) ctx.pivot = [dv.getFloat32(b, true), dv.getFloat32(b + 4, true), dv.getFloat32(b + 8, true)];
            else if (id === ID.POS) ctx.pos = [dv.getFloat32(b + 20, true), dv.getFloat32(b + 24, true), dv.getFloat32(b + 28, true)];
            else if (id === ID.ROT) ctx.rot = a3dEuler(dv.getFloat32(b + 20, true), dv.getFloat32(b + 24, true), dv.getFloat32(b + 28, true), dv.getFloat32(b + 32, true));
            else if (id === ID.SCL) ctx.scl = [dv.getFloat32(b + 20, true), dv.getFloat32(b + 24, true), dv.getFloat32(b + 28, true)];
          }
      }
      o = e;
    }
  }
  walk(0, dv.byteLength, null);

  // Resolve hierarchy → world transform per object; build final vertex positions.
  const out = [];
  const used = new Set();
  const worlds = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const p = n.pos || [0, 0, 0], r = n.rot || [0, 0, 0], s = n.scl || [1, 1, 1];
    let local = compose(p[0], p[1], p[2], r[0], r[1], r[2], s[0], s[1], s[2]);
    const parent = n.parent !== 0xFFFF && n.parent < i ? worlds[n.parent] : null;
    worlds[i] = parent ? mul(parent, local) : local;
  }
  const finish = (obj, world, node) => {
    let pre = IDENTITY;
    if (node) {
      pre = obj.matrix ? invert(obj.matrix) : IDENTITY.slice();
      if (node.pivot) { pre = pre.slice(); pre[3] -= node.pivot[0]; pre[7] -= node.pivot[1]; pre[11] -= node.pivot[2]; }
    }
    const m = node ? mul(world, pre) : IDENTITY;
    const v = obj.verts, w = new Float32Array(v.length);
    for (let i = 0; i < v.length; i += 3) {
      const r = applyM(m, v[i], v[i + 1], v[i + 2]); w[i] = r[0]; w[i + 1] = r[1]; w[i + 2] = r[2];
    }
    out.push({ name: obj.name, verts: w, uvs: obj.uvs, faces: obj.faces || new Uint16Array(0), smooth: obj.smooth,
      faceMats: obj.faceMats, world: node ? world : IDENTITY, hasNode: !!node, parent: node && node.parent !== 0xFFFF && nodes[node.parent] ? nodes[node.parent].name : null });
  };
  if (nodes.length) {
    nodes.forEach((n, i) => {
      const obj = objects.get(n.name);
      if (obj && !used.has(n.name)) { used.add(n.name); finish(obj, worlds[i], n); }
    });
  }
  for (const [name, obj] of objects) if (!used.has(name)) finish(obj, IDENTITY, null);
  // Empty nodes (dummies) are useful as locators.
  const locators = {};
  nodes.forEach((n, i) => { locators[n.name] = { world: worlds[i], parent: n.parent !== 0xFFFF && nodes[n.parent] ? nodes[n.parent].name : null, pivot: n.pivot }; });
  return { objects: out, materials, locators };
}

// Material UV transform (Alternativa: matrix in flash UV space, v' = 1 - v).
export function uvTransform(mat) {
  if (!mat || (mat.rot === 0 && mat.uOff === 0 && mat.vOff === 0 && mat.uScale === 1 && mat.vScale === 1)) return null;
  const rot = -mat.rot * Math.PI / 180, c = Math.cos(rot), s = Math.sin(rot);
  return (u, vf) => {
    let x = u - mat.uOff - 0.5, y = vf + mat.vOff - 0.5;
    const rx = (x * c - y * s) * mat.uScale, ry = (x * s + y * c) * mat.vScale; // flash Matrix: rotate, then scale
    return [rx + 0.5, ry + 0.5];
  };
}

// Build flat (non-indexed) triangle arrays with smoothing-group normals.
// Returns { pos: Float32Array, nrm: Float32Array, uv: Float32Array, groups: [{mat, start, count}] }  (counts in vertices)
export function buildTriangles(obj, materials) {
  const v = obj.verts, f = obj.faces, nf = f.length / 3;
  if (!nf) return null;
  // face -> material
  const faceMat = new Int32Array(nf).fill(-1);
  const matNames = [];
  obj.faceMats.forEach((fm, mi) => { matNames.push(fm.name); for (const fi of fm.faces) if (fi < nf) faceMat[fi] = mi; });
  // face normals (area weighted)
  const fn = new Float32Array(nf * 3);
  for (let i = 0; i < nf; i++) {
    const a = f[i * 3] * 3, b = f[i * 3 + 1] * 3, c = f[i * 3 + 2] * 3;
    const e1x = v[b] - v[a], e1y = v[b + 1] - v[a + 1], e1z = v[b + 2] - v[a + 2];
    const e2x = v[c] - v[a], e2y = v[c + 1] - v[a + 1], e2z = v[c + 2] - v[a + 2];
    fn[i * 3] = e1y * e2z - e1z * e2y; fn[i * 3 + 1] = e1z * e2x - e1x * e2z; fn[i * 3 + 2] = e1x * e2y - e1y * e2x;
  }
  // weld by position for smoothing
  const key = new Map(); const pid = new Int32Array(v.length / 3);
  for (let i = 0; i < v.length / 3; i++) {
    const k = Math.round(v[i * 3] * 100) + ',' + Math.round(v[i * 3 + 1] * 100) + ',' + Math.round(v[i * 3 + 2] * 100);
    let id = key.get(k); if (id === undefined) { id = key.size; key.set(k, id); } pid[i] = id;
  }
  const facesAt = Array.from({ length: key.size }, () => []);
  for (let i = 0; i < nf; i++) for (let j = 0; j < 3; j++) facesAt[pid[f[i * 3 + j]]].push(i);
  const sm = obj.smooth;
  // order faces by material
  const order = Array.from({ length: nf }, (_, i) => i).sort((a, b) => faceMat[a] - faceMat[b]);
  const pos = new Float32Array(nf * 9), nrm = new Float32Array(nf * 9), uv = new Float32Array(nf * 6);
  const groups = [];
  const uvs = obj.uvs;
  // v4: the original parser (TTT / client) computes the material UV matrix but never applies it — Isida's turret
  // has a 13×13 tiling left over from a test texture, which broke its UVs here
  const tfs = matNames.map(() => null);
  let o = 0;
  for (let oi = 0; oi < nf; oi++) {
    const i = order[oi]; const mi = faceMat[i];
    if (!groups.length || groups[groups.length - 1].mi !== mi) groups.push({ mi, mat: mi >= 0 ? matNames[mi] : null, start: oi * 3, count: 0 });
    groups[groups.length - 1].count += 3;
    const g = sm ? sm[i] : 0;
    const tf = mi >= 0 ? tfs[mi] : null;
    for (let j = 0; j < 3; j++) {
      const vi = f[i * 3 + j];
      pos[o * 3] = v[vi * 3]; pos[o * 3 + 1] = v[vi * 3 + 1]; pos[o * 3 + 2] = v[vi * 3 + 2];
      let nx = 0, ny = 0, nz = 0;
      if (g) {
        for (const fi of facesAt[pid[vi]]) if (fi === i || (sm[fi] & g)) { nx += fn[fi * 3]; ny += fn[fi * 3 + 1]; nz += fn[fi * 3 + 2]; }
      } else { nx = fn[i * 3]; ny = fn[i * 3 + 1]; nz = fn[i * 3 + 2]; }
      const l = Math.hypot(nx, ny, nz) || 1;
      nrm[o * 3] = nx / l; nrm[o * 3 + 1] = ny / l; nrm[o * 3 + 2] = nz / l;
      if (uvs && vi * 2 + 1 < uvs.length) {
        let u = uvs[vi * 2], vv = uvs[vi * 2 + 1];
        if (tf) { const r = tf(u, 1 - vv); u = r[0]; vv = 1 - r[1]; }
        uv[o * 2] = u; uv[o * 2 + 1] = vv;
      }
      o++;
    }
  }
  return { pos, nrm, uv, groups };
}

export function bounds(verts) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < verts.length; i += 3) for (let k = 0; k < 3; k++) { const x = verts[i + k]; if (x < mn[k]) mn[k] = x; if (x > mx[k]) mx[k] = x; }
  return { min: mn, max: mx };
}
