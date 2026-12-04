// Tank readability: a contour around every other tank (enemies red, allies green, constant width in screen pixels)
// and the optional «x-ray» — a translucent silhouette of tanks hidden behind walls.
// Contour = inverted hull: back faces pushed outwards along smoothed normals in clip space.
// X-ray = depth cleared, then a depth pre-pass + one translucent colour layer (no double blending of overlapping parts).
import * as THREE from 'three';
import { settings } from '../core/settings.js';

export const OUTLINE_COLORS = { enemy: 0xff3a24, ally: 0x46e05a, flag: 0xffd84a };

// smoothed (position-welded) normals so the pushed shell has no cracks at hard edges
export function smoothNormals(geo) {
  if (geo.attributes.smoothNormal) return;
  const pos = geo.attributes.position, n = pos.count, idx = geo.index;
  const map = new Map(), ids = new Int32Array(n); const acc = [];
  for (let i = 0; i < n; i++) {
    const k = Math.round(pos.getX(i) * 500) + ',' + Math.round(pos.getY(i) * 500) + ',' + Math.round(pos.getZ(i) * 500);
    let id = map.get(k); if (id === undefined) { id = acc.length / 3; map.set(k, id); acc.push(0, 0, 0); }
    ids[i] = id;
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const tris = idx ? idx.count / 3 : n / 3;
  for (let t = 0; t < tris; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    e1.subVectors(b, a); e2.subVectors(c, a); e1.cross(e2); // area-weighted face normal
    for (const i of [i0, i1, i2]) { const o = ids[i] * 3; acc[o] += e1.x; acc[o + 1] += e1.y; acc[o + 2] += e1.z; }
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const o = ids[i] * 3; let x = acc[o], y = acc[o + 1], z = acc[o + 2]; const L = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / L; out[i * 3 + 1] = y / L; out[i * 3 + 2] = z / L;
  }
  geo.setAttribute('smoothNormal', new THREE.BufferAttribute(out, 3));
}

const RES = { value: new THREE.Vector2(1280, 720) };
const VS_SHELL = `
attribute vec3 smoothNormal;
uniform vec2 uRes; uniform float uPx;
void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * smoothNormal);
  vec2 d = (projectionMatrix * vec4(n, 0.0)).xy;
  float L = length(d);
  if (L > 1e-6) clip.xy += d / L * uPx * 2.0 / uRes * clip.w;
  gl_Position = clip;
}`;
const FS_FLAT = `
uniform vec3 uColor; uniform float uAlpha;
void main() {
  gl_FragColor = vec4(uColor, uAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
const VS_XRAY = `
varying float vRim;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  vRim = 1.0 - abs(dot(n, normalize(-mv.xyz)));
  gl_Position = projectionMatrix * mv;
}`;
const FS_XRAY = `
uniform vec3 uColor; uniform float uAlpha;
varying float vRim;
void main() {
  gl_FragColor = vec4(uColor * (0.75 + 0.6 * vRim), uAlpha * (0.45 + 0.55 * vRim));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function contourMat(color, px) {
  return new THREE.ShaderMaterial({ uniforms: { uColor: { value: new THREE.Color(color) }, uAlpha: { value: 1 }, uPx: { value: px }, uRes: RES },
    vertexShader: VS_SHELL, fragmentShader: FS_FLAT, side: THREE.BackSide });
}
function xrayMat(color) {
  return new THREE.ShaderMaterial({ uniforms: { uColor: { value: new THREE.Color(color) }, uAlpha: { value: 0.5 } },
    vertexShader: VS_XRAY, fragmentShader: FS_XRAY, transparent: true, depthWrite: false, depthFunc: THREE.LessEqualDepth });
}

export class Outlines {
  constructor(battle) {
    this.b = battle;
    this.mats = {
      enemy: contourMat(OUTLINE_COLORS.enemy, 2.0), ally: contourMat(OUTLINE_COLORS.ally, 1.4),
      xEnemy: xrayMat(OUTLINE_COLORS.enemy), xAlly: xrayMat(OUTLINE_COLORS.ally),
      pre: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true }),
    };
    this.items = new Map();
    // clears the depth buffer right before the x-ray silhouettes (only in the main colour pass, not in AO/normal passes)
    const clr = new THREE.Mesh(new THREE.PlaneGeometry(0.001, 0.001), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, transparent: true }));
    clr.frustumCulled = false; clr.renderOrder = 900; clr.visible = false;
    clr.onBeforeRender = (r, scene) => { if (!scene.overrideMaterial) r.clearDepth(); };
    battle.scene.add(clr); this.clr = clr;
    for (const t of battle.tanks) this.attach(t);
  }
  attach(t) {
    if (t.isPlayer || this.items.has(t) || !t.hullMesh) return;
    const it = { contour: [], xray: [], pre: [], rel: null };
    for (const m of [t.hullMesh, t.turretMesh]) {
      smoothNormals(m.geometry);
      const c = new THREE.Mesh(m.geometry, this.mats.enemy); c.renderOrder = 1; c.visible = false; c.raycast = () => {};
      const p = new THREE.Mesh(m.geometry, this.mats.pre); p.renderOrder = 901; p.visible = false; p.raycast = () => {};
      const x = new THREE.Mesh(m.geometry, this.mats.xEnemy); x.renderOrder = 902; x.visible = false; x.raycast = () => {};
      m.add(c, p, x); it.contour.push(c); it.pre.push(p); it.xray.push(x);
    }
    this.items.set(t, it);
  }
  update() {
    const b = this.b, mode = settings.get('pOutlines') || 'contour', p = b.player;
    const R = b.app.R;
    if (R && R.canvas) RES.value.set(R.canvas.clientWidth || 1280, R.canvas.clientHeight || 720);
    const scope = p && p.weapon && p.weapon.scoping;
    let anyX = false;
    for (const [t, it] of this.items) {
      const on = mode !== 'off' && t.alive && t.root.visible && !t.left;
      const ally = b.isAlly(p, t);
      const rel = ally ? 'ally' : 'enemy';
      if (rel !== it.rel) {
        it.rel = rel;
        for (const c of it.contour) c.material = this.mats[rel];
        for (const x of it.xray) x.material = ally ? this.mats.xAlly : this.mats.xEnemy;
      }
      for (const c of it.contour) c.visible = on;
      // x-ray only for tanks fully hidden from the camera, within 180 m (not while looking through the Shaft scope)
      let xr = false;
      if (on && mode === 'xray' && !scope) {
        const d = b.cam.position.distanceTo(t.root.position);
        xr = d < 180 && !b.camSees(t);
      }
      for (const x of it.xray) x.visible = xr;
      for (const q of it.pre) q.visible = xr;
      if (xr) anyX = true;
    }
    this.clr.visible = anyX;
  }
  dispose() {
    for (const it of this.items.values()) for (const m of [...it.contour, ...it.xray, ...it.pre]) m.parent && m.parent.remove(m);
    this.items.clear();
    if (this.clr) { this.clr.parent && this.clr.parent.remove(this.clr); this.clr.geometry.dispose(); this.clr.material.dispose(); }
    for (const m of Object.values(this.mats)) m.dispose();
  }
}
