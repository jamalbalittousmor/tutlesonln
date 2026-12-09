// Builds a battle map from the converted original map JSON: merged static geometry per texture,
// billboard sprites (trees, bushes), physics collision data, spawns, bonus regions, flags.
import * as THREE from 'three';
import { getJSON, getTexture, getImage } from '../core/assets.js';
import { loadPropMesh } from './models.js';
import { toMatrix, toVec, toQuat } from '../core/util.js';
import { TQ, tuneMaterial, withDetail, cutoutTexture } from './texquality.js';
import { attachSheetReceiver } from './openShadow.js';

let _sharedSpriteGeo = null;

export function billboardMaterial(tex, lit) {
  const params={ map: tex, alphaTest: 0.5, side: THREE.DoubleSide };
  const m = lit ? new THREE.MeshLambertMaterial(params) : new THREE.MeshBasicMaterial(params);
  if (lit) m.defines = { NO_SSAO: 1 }; // No camera-facing cards in the normal prepass.
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
      vec4 wp0 = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      float sx = length(instanceMatrix[0].xyz);
      float sy = length(instanceMatrix[1].xyz);
      vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      camR = normalize(vec3(camR.x, 0.0, camR.z) + vec3(1e-5, 0.0, 0.0));
      vec3 wpos = wp0.xyz + camR * transformed.x * sx + vec3(0.0, 1.0, 0.0) * transformed.y * sy;
      vec4 mvPosition = viewMatrix * vec4(wpos, 1.0);
      vBbDepth = -mvPosition.z;
      gl_Position = projectionMatrix * mvPosition;`);
    sh.vertexShader = 'varying float vBbDepth;\n' + sh.vertexShader;
    if (lit) {
      // The two stock chunks normally use the unrotated XY card. Use its drawn
      // position for shadows and an upright, view-independent canopy normal.
      sh.vertexShader=sh.vertexShader.replace('#include <worldpos_vertex>', 'vec4 worldPosition=vec4(wpos,1.0);')
        .replace('#include <defaultnormal_vertex>', 'vec3 transformedNormal=mat3(viewMatrix)*vec3(0.,1.,0.);');
      sh.fragmentShader=sh.fragmentShader.replace('#include <normal_fragment_begin>', 'vec3 normal=normalize(vNormal);')
        .replace('#include <lights_lambert_pars_fragment>', THREE.ShaderChunk.lights_lambert_pars_fragment
          .replace('saturate( dot( geometryNormal, directLight.direction ) )', 'saturate(0.5 + 0.5 * dot(geometryNormal, directLight.direction))'));
    }
    sh.fragmentShader = 'varying float vBbDepth;\n' + sh.fragmentShader.replace('#include <alphatest_fragment>', `
      // screen-door fade 2.5–7 m from the camera (no sorting needed, works with alpha test)
      float bbFade = smoothstep(2.5, 7.0, vBbDepth);
      float bbNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      if (bbFade < 0.999 && bbFade <= bbNoise) discard;
      #include <alphatest_fragment>`);
  };
  m.customProgramCacheKey = () => lit ? 'canopy-lit-v1' : 'billboard';
  return m;
}

export function propMaterial(texPath, color, quality, opts = {}) {
  const lit = quality !== 'classic';
  const params = {};
  let tex = null, cutout = false;
  if (texPath) {
    tex = getTexture(texPath);
    params.map = tex;
    if (/\.png$/i.test(texPath)) {
      tex = cutoutTexture(tex); params.map = tex;
      cutout = true; params.alphaTest = 0.5; params.side = THREE.DoubleSide;
      // Match cutout coverage in the colour, normal and shadow passes.
      params.shadowSide = THREE.DoubleSide;
      // T-059: a tiny depth bias keeps a cutout fence from fighting a wall it almost touches.
      // It is much smaller than the removed global offset, so the contact shadow stays put.
      params.polygonOffset = true; params.polygonOffsetFactor = -1; params.polygonOffsetUnits = -1;
    }
  } else params.color = color ? new THREE.Color(color[0], color[1], color[2]) : new THREE.Color(0.6, 0.6, 0.6);
  if (opts.transparent) { params.transparent = true; params.opacity = opts.opacity; params.depthWrite = false; params.polygonOffset = true; params.polygonOffsetFactor = -1; params.polygonOffsetUnits = -2; }
  if (lit && opts.openShadow && !opts.transparent) params.shadowSide = THREE.DoubleSide;
  const m = lit ? new THREE.MeshStandardMaterial({ ...params, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.6 }) : new THREE.MeshBasicMaterial(params);
  if (lit && opts.specularLevel != null && opts.specularLevel !== 1) {
    // The asset specifies the strength, not a new roughness or ambient level.
    const level = { value: opts.specularLevel };
    m.onBeforeCompile = shader => {
      shader.uniforms.propSpecularLevel=level;
      shader.fragmentShader='uniform float propSpecularLevel;\n'+shader.fragmentShader.replace('#include <aomap_fragment>',
        '#include <aomap_fragment>\nreflectedLight.directSpecular *= propSpecularLevel;\nreflectedLight.indirectSpecular *= propSpecularLevel;');
    };
    m.customProgramCacheKey=()=> 'prop-spec-level-v1';
  }
  m.userData.cutout = cutout;
  m.userData.openShadow = !!(lit && opts.openShadow && !cutout && !opts.transparent);
  if (cutout || opts.transparent) m.defines = { NO_SSAO: 1 };
  if ((cutout || opts.transparent) && TQ.alphaToCoverage) m.alphaToCoverage = true;
  if (lit && tex) withDetail(m);
  if (m.userData.openShadow) attachSheetReceiver(m);
  return tuneMaterial(m);
}

// Opposite coplanar faces in imported 3DS smoothing groups can cancel their vertex normals.
// Keep valid smoothing; fall back to the face normal only for zero / reversed normals.
export function repairPropNormals(pos, nrm) {
  let repaired = 0;
  for (let i = 0; i < pos.length; i += 9) {
    const ax = pos[i + 3] - pos[i], ay = pos[i + 4] - pos[i + 1], az = pos[i + 5] - pos[i + 2];
    const bx = pos[i + 6] - pos[i], by = pos[i + 7] - pos[i + 1], bz = pos[i + 8] - pos[i + 2];
    let fx = ay * bz - az * by, fy = az * bx - ax * bz, fz = ax * by - ay * bx;
    const len = Math.hypot(fx, fy, fz);
    if (len < 1e-12) continue; // Degenerate triangles do not cover any pixels.
    fx /= len; fy /= len; fz /= len;
    for (let j = i; j < i + 9; j += 3) {
      if (nrm[j] * fx + nrm[j + 1] * fy + nrm[j + 2] * fz > 1e-6) continue;
      nrm[j] = fx; nrm[j + 1] = fy; nrm[j + 2] = fz; repaired++;
    }
  }
  return repaired;
}

export async function buildMap(meta, { quality = 'high', onProgress = () => {} } = {}) {
  const [data, libs] = await Promise.all([getJSON(meta.file), getJSON('lib/libs.json')]);
  onProgress(0.1);
  const types = data.types.map(t => {
    if (!t.ok || t.lib === 'Functional') return null;
    const L = libs[t.lib]; const e = L && L.groups[t.group] && L.groups[t.group][t.name];
    if (!e) return null;
    return { ...e, dir: L.dir, texName: t.tex, lib: t.lib };
  });
  const meshes = new Map();
  const jobs = [];
  // Start PNG image loads alongside mesh I/O. Preparation runs synchronously
  // once each image is ready; getTexture caches by path and options.
  const textureJobs = new Set();
  const preloadTexture = path => {
    if (/\.png$/i.test(path)) textureJobs.add(cutoutTexture(getTexture(path)).userData.ready);
  };
  types.forEach(t => {
    if (t?.sprite) textureJobs.add(getImage('lib/' + t.dir + '/' + t.sprite).catch(() => null));
    if (t && t.mesh) {
      const override = t.tex && t.texName && t.tex[t.texName];
      for (const path of new Set(Object.values(t.mats || {}).filter(Boolean))) preloadTexture('lib/' + t.dir + '/' + (override || path));
      const k = t.dir + '/' + t.mesh;
      if (!meshes.has(k)) { meshes.set(k, null); jobs.push(loadPropMesh(t.dir, t.mesh, t.mats).then(p => meshes.set(k, p)).catch(e => { console.warn('prop', k, e); meshes.set(k, []); })); }
    }
  });
  let done = 0;
  jobs.forEach(j => j.then(() => onProgress(0.1 + 0.6 * (++done / jobs.length))));
  await Promise.all(jobs);

  // ---- bucket static props by texture
  const buckets = new Map();
  const sprites = new Map();
  const M = new THREE.Matrix4();
  const bounds = new THREE.Box3();
  const seen = new Set(); let dupes = 0;
  for (const p of data.props) {
    const t = types[p[0]];
    if (!t) continue;
    // the original maps contain exact duplicates (same prop placed twice) — they z-fight; keep one
    const dk = p[0] + ':' + [p[1], p[2], p[3]].map(v => Math.round(v)).join(',') + ':' + [p[4], p[5], p[6]].map(v => Math.round((v || 0) * 1000)).join(',');
    if (seen.has(dk)) { dupes++; continue; }
    seen.add(dk);
    toMatrix(p[1], p[2], p[3], p[4], p[5], p[6], M);
    if (t.sprite) {
      const path = 'lib/' + t.dir + '/' + t.sprite;
      if (!sprites.has(path)) sprites.set(path, { t, list: [] });
      sprites.get(path).list.push(toVec(p[1], p[2], p[3]));
      continue;
    }
    const parts = meshes.get(t.dir + '/' + t.mesh);
    if (!parts) continue;
    const override = t.tex && t.texName && t.tex[t.texName] ? 'lib/' + t.dir + '/' + t.tex[t.texName] : null;
    for (const part of parts) {
      const tex = part.tex ? (override || part.tex) : null;
      const transparent = part.transparency > 0.05;
      const key = (tex || ('c:' + (part.color || [0.6, 0.6, 0.6]).map(v => v.toFixed(2)).join(','))) + (transparent ? '|t' + part.transparency.toFixed(2) : '');
      const openShadow=part.openShadow && !transparent && !(tex && /\.png$/i.test(tex)); // cutouts already cast both sides
      const bucketKey=key+'|spec:'+part.specularLevel+'|sheet:'+Number(openShadow);
      let b = buckets.get(bucketKey);
      if (!b) { b = { name:key, tex, color: part.color, transparency: part.transparency, specularLevel:part.specularLevel, openShadow, n: 0, items: [] }; buckets.set(bucketKey, b); }
      b.items.push([part, M.clone()]); b.n += part.pos.length;
    }
  }
  if (dupes) console.info('map: skipped ' + dupes + ' duplicate props');
  onProgress(0.75);
  const group = new THREE.Group(); group.name = 'map';
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  for (const b of buckets.values()) {
    const pos = new Float32Array(b.n), nrm = new Float32Array(b.n), uv = new Float32Array(b.n / 3 * 2);
    let o = 0, ou = 0;
    for (const [part, m] of b.items) {
      const e = m.elements;
      nm.setFromMatrix4(m);
      const ne = nm.elements;
      const P = part.pos, N = part.nrm;
      for (let i = 0; i < P.length; i += 3) {
        const x = P[i], y = P[i + 1], z = P[i + 2];
        pos[o + i] = e[0] * x + e[4] * y + e[8] * z + e[12];
        pos[o + i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        pos[o + i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        const a = N[i], bb = N[i + 1], c = N[i + 2];
        let nx = ne[0] * a + ne[3] * bb + ne[6] * c, ny = ne[1] * a + ne[4] * bb + ne[7] * c, nz = ne[2] * a + ne[5] * bb + ne[8] * c;
        const l = Math.hypot(nx, ny, nz) || 1;
        nrm[o + i] = nx / l; nrm[o + i + 1] = ny / l; nrm[o + i + 2] = nz / l;
      }
      uv.set(part.uv, ou);
      o += P.length; ou += part.uv.length;
    }
    repairPropNormals(pos, nrm);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.computeBoundingBox(); g.computeBoundingSphere();
    bounds.union(g.boundingBox);
    const mat = propMaterial(b.tex, b.color, quality, {specularLevel:b.specularLevel, openShadow:b.openShadow, transparent:b.transparency > 0.05, opacity:1-b.transparency});
    if (mat.userData.cutout) textureJobs.add(mat.map.userData.ready);
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = b.name;
    mesh.userData.prop = { tex: b.tex, color: b.color, transparency: b.transparency, specularLevel:b.specularLevel, openShadow:b.openShadow };
    mesh.castShadow = quality !== 'classic' && !(b.transparency > 0.05);
    mesh.receiveShadow = quality !== 'classic';
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  // ---- sprites (billboards)
  if (!_sharedSpriteGeo) _sharedSpriteGeo = new THREE.PlaneGeometry(1, 1);
  for (const [path, s] of sprites) {
    let im = null;
    try { im = await getImage(path); } catch (e) { continue; }
    const tex = getTexture(path, { repeat: false });
    const w = im.width * s.t.scale * 0.01, h = im.height * s.t.scale * 0.01;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.translate(0.5 - s.t.ox, s.t.oy - 0.5, 0);
    const mat = tuneMaterial(billboardMaterial(tex, quality !== 'classic'));
    if (TQ.alphaToCoverage) mat.alphaToCoverage = true;
    const im3 = new THREE.InstancedMesh(geo, mat, s.list.length);
    im3.receiveShadow = quality !== 'classic';
    const mm = new THREE.Matrix4();
    s.list.forEach((p, i) => { mm.makeScale(w, h, 1); mm.setPosition(p); im3.setMatrixAt(i, mm); });
    im3.frustumCulled = false;
    im3.userData.noAO = true; // Normal prepass cannot reproduce the billboard vertex shader.
    im3.userData.spritePath = path;
    im3.name = 'sprites:' + path;
    group.add(im3);
  }
  onProgress(0.9);

  // ---- collision
  const colliders = buildMapCollision(data);
  const spawns = data.spawns.map(s => ({ type: s[0], pos: toVec(s[1], s[2], s[3]), yaw: s[4] }));
  const bonusRegions = data.bonuses.map(b => {
    const a = toVec(b.min[0], b.min[1], b.min[2]), c = toVec(b.max[0], b.max[1], b.max[2]);
    return { types: b.t, box: new THREE.Box3(a.clone().min(c), a.clone().max(c)) };
  });
  const flags = data.flags ? { red: toVec(...data.flags.red), blue: toVec(...data.flags.blue) } : null;
  if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-50, -5, -50), new THREE.Vector3(50, 20, 50));
  await Promise.all(textureJobs);
  // Non-matte PNGs resolve to the original cached texture instead of a pixel copy.
  for (const mesh of group.children) {
    const mat = mesh.material;
    if (mat?.userData.cutout && mat.map?.userData.ready) mat.map = await mat.map.userData.ready;
  }
  onProgress(1);
  // T-059: graphics settings can swap lit/unlit materials without rebuilding the map.
  const rebuildMaterials = (nextQuality) => {
    const nextLit = nextQuality !== 'classic';
    for (const mesh of group.children) {
      const p = mesh.userData.prop;
      if (p) {
        const old = mesh.material;
        mesh.material = propMaterial(p.tex, p.color, nextQuality,
          {specularLevel:p.specularLevel, openShadow:p.openShadow, transparent:p.transparency > 0.05, opacity:1-p.transparency});
        mesh.castShadow = nextLit && !(p.transparency > 0.05);
        mesh.receiveShadow = nextLit;
        old?.dispose?.();
      } else if (mesh.userData.spritePath) {
        const old = mesh.material;
        const tex = getTexture(mesh.userData.spritePath, { repeat: false });
        mesh.material = tuneMaterial(billboardMaterial(tex, nextLit));
        mesh.receiveShadow = nextLit;
        if (TQ.alphaToCoverage) mesh.material.alphaToCoverage = true;
        old?.dispose?.();
      }
    }
  };
  return { group, colliders, spawns, bonusRegions, flags, bounds, meta, rebuildMaterials };
}

// Merge only rectangles on the same plane, with the same orientation and a
// complete shared span. A bounding rectangle across a gap or an L-shaped union
// is deliberately forbidden. This keeps the exact floor area while reducing
// the number of broad-phase objects introduced by the thick floor colliders.
function mergeFloorBoxes(floors) {
  const groups = new Map(), epsilon = 1e-6;
  for (const b of floors) {
    const inverse = b.quat.clone().invert(), center = b.center.clone().applyQuaternion(inverse);
    const key = [...b.quat.toArray(), center.y].map(v => v.toFixed(6)).join(',');
    if (!groups.has(key)) groups.set(key, { quat: b.quat, y: center.y, halfY: b.half.y, rects: [] });
    groups.get(key).rects.push({ x0: center.x - b.half.x, x1: center.x + b.half.x,
      z0: center.z - b.half.z, z1: center.z + b.half.z });
  }
  const result = [];
  const same = (a, b) => Math.abs(a - b) < epsilon;
  for (const { quat, y, halfY, rects } of groups.values()) {
    let changed;
    do {
      changed = false;
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const xMerge = same(a.z0, b.z0) && same(a.z1, b.z1) && a.x1 >= b.x0 - epsilon && b.x1 >= a.x0 - epsilon;
        const zMerge = same(a.x0, b.x0) && same(a.x1, b.x1) && a.z1 >= b.z0 - epsilon && b.z1 >= a.z0 - epsilon;
        if (!xMerge && !zMerge) continue;
        Object.assign(a, { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1),
          z0: Math.min(a.z0, b.z0), z1: Math.max(a.z1, b.z1) });
        rects.splice(j--, 1); changed = true;
      }
    } while (changed);
    for (const r of rects) result.push({ center: new THREE.Vector3((r.x0 + r.x1) / 2, y, (r.z0 + r.z1) / 2).applyQuaternion(quat),
      half: new THREE.Vector3((r.x1 - r.x0) / 2, halfY, (r.z1 - r.z0) / 2), quat });
  }
  return result;
}

// Geometry-only path also used by the chassis bench, without textures or WebGL.
export function buildMapCollision(data) {
  const triList = [], floors = [], M = new THREE.Matrix4();
  const corner = new THREE.Vector3();
  const boxes = data.boxes.map(b => ({
    center: toVec(b[3], b[4], b[5]), half: new THREE.Vector3(Math.abs(b[0]) / 200, Math.abs(b[2]) / 200, Math.abs(b[1]) / 200), quat: toQuat(b[6], b[7], b[8]),
  }));
  // T-059: a large upward-facing plane is a floor, not a zero-thickness sheet.
  // Give it a thin box so a tank landing at speed cannot tunnel between prop pieces.
  for (const pl of data.planes) {
    const [w, l, x, y, z, rx, ry, rz] = pl;
    const q = toQuat(rx, ry, rz);
    // toQuat already converts the TO frame to Y-up game coordinates.
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    if (normal.y > 0.95 && Math.abs(w * l) > 10000) {
      const center = toVec(x, y, z).addScaledVector(normal, -0.08);
      floors.push({ center, half: new THREE.Vector3(Math.abs(w) * 0.005, 0.08, Math.abs(l) * 0.005), quat: q });
      continue;
    }
    toMatrix(x, y, z, rx, ry, rz, M);
    const c = [[-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2]].map(([a, b]) => corner.set(a, b, 0).applyMatrix4(M).toArray());
    triList.push(...c[0], ...c[1], ...c[2], ...c[0], ...c[2], ...c[3]);
  }
  for (const t of data.tris) {
    toMatrix(t[9], t[10], t[11], t[12], t[13], t[14], M);
    for (let k = 0; k < 3; k++) triList.push(...corner.set(t[k * 3], t[k * 3 + 1], t[k * 3 + 2]).applyMatrix4(M).toArray());
  }
  boxes.push(...mergeFloorBoxes(floors));
  return { tris: new Float32Array(triList), boxes,
    counts: { sourceBoxes: data.boxes.length, floorPieces: floors.length, mergedFloors: boxes.length - data.boxes.length } };
}
