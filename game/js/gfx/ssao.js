// v7: screen-space ambient occlusion that is applied INSIDE the lit materials instead of on top of the finished frame.
//
// Why (v5 bugs): GTAOPass rendered its normal/depth buffer with one override material (MeshNormalMaterial), so
//  - alpha-tested foliage / fences became solid rectangles      -> dark frames around sprites;
//  - transparent / fading objects (dying tank, picked box, ghost) were written too -> frames hanging in the air;
//  - the AO multiplied the whole frame, incl. additive effects  -> dark semi-transparent objects.
// Now:
//  1. AOPrePass runs BEFORE the scene: an alpha-aware normal+depth prepass that skips everything transparent,
//     fading, additive or marked userData.noAO, then GTAO + Poisson denoise (three.js GTAOPass internals).
//  2. Every lit material samples the AO texture by screen position and darkens only ambient/indirect light
//     (direct sun partially, see SSAO.direct). Unlit, transparent and additive materials never see AO.
import * as THREE from 'three';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';

export const SSAO = {
  tSSAO: { value: null },
  ssaoTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
  ssaoOn: { value: 0 },
  ssaoStrength: { value: 0.8 },
  ssaoDirect: { value: 0.35 },
};

// --------------------------------------------------------------- global shader patch (lit materials)
let patched = false;
export function installSSAOChunks() {
  if (patched) return; patched = true;
  const C = THREE.ShaderChunk;
  C.aomap_pars_fragment = C.aomap_pars_fragment + `
#ifndef NO_SSAO
uniform sampler2D tSSAO; uniform vec2 ssaoTexel; uniform float ssaoOn, ssaoStrength, ssaoDirect;
#endif`;
  C.aomap_fragment = C.aomap_fragment + `
#ifndef NO_SSAO
  if (ssaoOn > 0.5) {
    float sao = texture2D(tSSAO, gl_FragCoord.xy * ssaoTexel).r;
    sao = mix(1.0, sao, ssaoStrength);
    reflectedLight.indirectDiffuse *= sao;
    reflectedLight.indirectSpecular *= sao;
    reflectedLight.directDiffuse *= mix(1.0, sao, ssaoDirect);
  }
#endif`;
}

// materials get the shared uniforms through onBeforeCompile (three clones ShaderLib uniforms, so a global
// assignment would not survive). Prototype hook = every lit material, existing own hooks are chained.
const LIT = ['MeshStandardMaterial', 'MeshPhysicalMaterial', 'MeshPhongMaterial', 'MeshLambertMaterial', 'MeshToonMaterial'];
export function hookLitMaterials() {
  for (const n of LIT) {
    const P = THREE[n] && THREE[n].prototype; if (!P || P.__ssao) continue;
    P.__ssao = true;
    const desc = Object.getOwnPropertyDescriptor(P, 'onBeforeCompile');
    // accessor on the prototype: own assignments are wrapped so the AO uniforms are always attached
    Object.defineProperty(P, 'onBeforeCompile', {
      configurable: true,
      get() { return this.__obc || attachOnly; },
      set(fn) { this.__userObc = fn; this.__obc = (sh, r) => { attachOnly.call(this, sh); fn && fn.call(this, sh, r); }; },
    });
    void desc;
    // three keys programs by onBeforeCompile.toString(): keep the user's hook as the key, not the shared wrapper
    if (!Object.prototype.hasOwnProperty.call(P, 'customProgramCacheKey')) P.customProgramCacheKey = function () { return this.__userObc ? this.__userObc.toString() : ''; };
  }
}
function attachOnly(sh) {
  if (this?.transparent && !this?.alphaTest) sh.fragmentShader = '#define NO_SSAO\n' + sh.fragmentShader;
  sh.uniforms.tSSAO = SSAO.tSSAO; sh.uniforms.ssaoTexel = SSAO.ssaoTexel; sh.uniforms.ssaoOn = SSAO.ssaoOn;
  sh.uniforms.ssaoStrength = SSAO.ssaoStrength; sh.uniforms.ssaoDirect = SSAO.ssaoDirect;
}

// --------------------------------------------------------------- alpha-aware normal prepass material
const NVS = /* glsl */`
varying vec3 vN; varying vec2 vUv;
uniform mat3 uvTransform;
void main() {
  vUv = (uvTransform * vec3(uv, 1.0)).xy;
  vec3 n = normal; vec3 p = position;
#ifdef USE_INSTANCING
  n = mat3(instanceMatrix) * n; p = (instanceMatrix * vec4(p, 1.0)).xyz;
#endif
  vN = normalize(normalMatrix * n);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const NFS = /* glsl */`
varying vec3 vN; varying vec2 vUv;
uniform sampler2D map; uniform float alphaCut; uniform float useMap;
void main() {
  if (useMap > 0.5 && texture2D(map, vUv).a < alphaCut) discard;
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
}`;
let _plain = new WeakMap();
const normalMaterials = new Set();
function disposeNormalMaterial(m) {
  if (!normalMaterials.delete(m)) return;
  m.uniforms.map.value = null; // The texture belongs to the source material / asset cache.
  m.dispose();
}
function sourceMaterialDisposed(event) {
  const src = event.target, m = _plain.get(src);
  src.removeEventListener('dispose', sourceMaterialDisposed);
  _plain.delete(src);
  if (m) disposeNormalMaterial(m);
}
function normalMat(src) {
  const cut = src.alphaTest > 0 ? src.alphaTest : (src.alphaToCoverage || src.transparent ? 0.5 : 0);
  const map = cut > 0 && src.map ? src.map : null;
  let m = _plain.get(src);
  if (!m) {
    m = new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, alphaCut: { value: cut }, useMap: { value: map ? 1 : 0 }, uvTransform: { value: new THREE.Matrix3() } },
      vertexShader: NVS, fragmentShader: NFS, side: src.side, blending: THREE.NoBlending,
    });
    _plain.set(src, m); normalMaterials.add(m);
    // One shared listener: the strong normal-material set must not retain src.
    src.addEventListener('dispose', sourceMaterialDisposed);
  }
  if (map) { map.updateMatrix && map.matrixAutoUpdate && map.updateMatrix(); m.uniforms.uvTransform.value.copy(map.matrix); }
  m.uniforms.map.value = map; m.uniforms.alphaCut.value = cut; m.uniforms.useMap.value = map ? 1 : 0;
  return m;
}
export function clearAOMaterials() {
  for (const m of normalMaterials) disposeNormalMaterial(m);
  _plain = new WeakMap();
  // Sources may outlive a clear. Their shared listener retains neither src nor m,
  // and addEventListener deduplicates it if a later render creates a new normal material.
}
export function aoExcluded(o, m) {
  if (!m || o.userData.noAO || o.isPoints || o.isLine || o.isLine2 || o.isSprite) return true;
  if (m.isShaderMaterial && !m.userData.aoNormal) return true; // effects, outlines, sky
  if (m.blending === THREE.AdditiveBlending || m.colorWrite === false || m.visible === false) return true;
  if (m.opacity < 0.98) return true;                          // fading / ghost / transparent props
  if (m.transparent && m.depthWrite === false) return true;   // decals, rings, glass
  return false;
}

export class AOPrePass extends GTAOPass {
  constructor(scene, camera, w, h, quality = 1) {
    super(scene, camera, w, h);
    this.output = GTAOPass.OUTPUT.Off;
    this.needsSwap = false; this.clear = false;
    this.quality = quality;
    this._swap = [];
  }
  // replaces scene.overrideMaterial: per-object normal material that keeps alpha cut-outs, skips non-opaque
  _renderOverride(renderer, overrideMaterial, renderTarget, clearColor, clearAlpha) {
    if (overrideMaterial !== this.normalMaterial) return super._renderOverride(renderer, overrideMaterial, renderTarget, clearColor, clearAlpha);
    const sw = this._swap; sw.length = 0;
    this.scene.traverseVisible((o) => {
      if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
      const mats = o.material;
      if (Array.isArray(mats)) {
        if (mats.some(m => aoExcluded(o, m))) { o.visible = false; sw.push(o, null); return; }
        sw.push(o, mats); o.material = mats.map(normalMat); return;
      }
      if (aoExcluded(o, mats)) { o.visible = false; sw.push(o, null); return; }
      sw.push(o, mats); o.material = normalMat(mats);
    });
    const bg = this.scene.background, fog = this.scene.fog, env = this.scene.environment;
    this.scene.background = null; this.scene.fog = null;
    renderer.getClearColor(this._originalClearColor);
    const ca = renderer.getClearAlpha(), ac = renderer.autoClear;
    const sm = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(renderTarget); renderer.autoClear = false;
    renderer.setClearColor(clearColor); renderer.setClearAlpha(clearAlpha || 0); renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.shadowMap.autoUpdate = sm;
    renderer.autoClear = ac; renderer.setClearColor(this._originalClearColor); renderer.setClearAlpha(ca);
    this.scene.background = bg; this.scene.fog = fog; this.scene.environment = env;
    for (let i = 0; i < sw.length; i += 2) { const o = sw[i], m = sw[i + 1]; if (m === null) o.visible = true; else o.material = m; }
    sw.length = 0;
  }
  _overrideVisibility() {}
  _restoreVisibility() {}
  render(renderer, writeBuffer, readBuffer, dt, mask) {
    super.render(renderer, writeBuffer, readBuffer, dt, mask);
    SSAO.tSSAO.value = this.pdRenderTarget.texture;
  }
}
