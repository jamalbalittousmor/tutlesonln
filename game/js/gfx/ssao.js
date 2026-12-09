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
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { battleSunCascades } from './shadowCoverage.js';

export const SSAO = {
  tSSAO: { value: null },
  ssaoTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
  ssaoOn: { value: 0 },
  ssaoStrength: { value: 0.8 },
  ssaoDirect: { value: 0.35 },
  tContact: { value: null },
  contactOn: { value: 0 },
  contactStrength: { value: 0.65 },
};

// --------------------------------------------------------------- global shader patch (lit materials)
let patched = false;
export function installSSAOChunks() {
  if (patched) return; patched = true;
  const C = THREE.ShaderChunk;
  C.aomap_pars_fragment = C.aomap_pars_fragment + `
#ifndef NO_SSAO
uniform sampler2D tSSAO, tContact; uniform vec2 ssaoTexel;
uniform float ssaoOn, ssaoStrength, ssaoDirect, contactOn, contactStrength;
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
  if (contactOn > 0.5) {
    float contact = mix(1.0, texture2D(tContact, gl_FragCoord.xy * ssaoTexel).r, contactStrength);
    reflectedLight.indirectDiffuse *= contact;
    reflectedLight.indirectSpecular *= contact;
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
    if (!Object.prototype.hasOwnProperty.call(P, 'customProgramCacheKey')) P.customProgramCacheKey = function () {
      // The injection changes shader source even when the user's hook is unchanged.
      return (autoOptOut(this) ? 'ao:off|' : 'ao:base|') + (this.__userObc ? this.__userObc.toString() : '');
    };
  }
}
function autoOptOut(material) {
  // Match Three's generateDefines: an explicit false is not emitted (r180).
  const flag = material?.defines?.NO_SSAO;
  return !!material?.transparent && !(material.alphaTest > 0) && (flag === undefined || flag === false);
}
// Three.Material.clone() omits shader hooks. Copy our original material hook,
// NOT the AO accessor's wrapper: that wrapper closes over the source material's
// transparency and has a different program cache key. Otherwise warm opaque
// clones of a protected tank compile a program the live opaque tank cannot use.
export function warmOpacityVariant(source, transparent) {
  const clone=source.clone();
  if(source.__userObc) clone.onBeforeCompile=source.__userObc;
  else if(Object.hasOwn(source,'onBeforeCompile')) clone.onBeforeCompile=source.onBeforeCompile;
  if(Object.hasOwn(source,'customProgramCacheKey'))clone.customProgramCacheKey=source.customProgramCacheKey;
  clone.transparent=transparent;clone.depthWrite=!transparent;clone.opacity=transparent ? 0.5 : 1;
  return clone;
}
function attachOnly(sh) {
  sh.uniforms.battleSunCascades = battleSunCascades;
  if (autoOptOut(this)) sh.fragmentShader = '#define NO_SSAO\n' + sh.fragmentShader;
  sh.uniforms.tSSAO = SSAO.tSSAO; sh.uniforms.ssaoTexel = SSAO.ssaoTexel; sh.uniforms.ssaoOn = SSAO.ssaoOn;
  sh.uniforms.ssaoStrength = SSAO.ssaoStrength; sh.uniforms.ssaoDirect = SSAO.ssaoDirect;
  sh.uniforms.tContact = SSAO.tContact; sh.uniforms.contactOn = SSAO.contactOn;
  sh.uniforms.contactStrength = SSAO.contactStrength;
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
const omittedNormal = new THREE.MeshBasicMaterial({ visible: false });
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
  m.side = src.side;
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
  if (m.blending === THREE.AdditiveBlending || m.colorWrite === false || m.visible === false || m.depthWrite === false) return true;
  if (m.opacity < 0.98) return true;                          // fading / ghost / transparent props
  if (m.transparent && m.depthWrite === false) return true;   // decals, rings, glass
  return false;
}

// Shared alpha-aware geometry buffer for AO, contact occlusion and SSGI.
// Restore both renderer and scene state even when compiling a material fails.
export function renderNormalDepth(renderer, scene, camera, target, swaps = [], color = 0x7777ff) {
  swaps.length = 0;
  const bg = scene.background, fog = scene.fog, env = scene.environment, override = scene.overrideMaterial;
  const oldTarget = renderer.getRenderTarget(), oldColor = renderer.getClearColor(new THREE.Color());
  const ca = renderer.getClearAlpha(), ac = renderer.autoClear;
  const sm = renderer.shadowMap.autoUpdate, sn = renderer.shadowMap.needsUpdate;
  try {
    scene.traverseVisible(o => {
      if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return;
      const mats = o.material;
      if (Array.isArray(mats)) {
        swaps.push(o, mats); o.material = mats.map(m => aoExcluded(o, m) ? omittedNormal : normalMat(m)); return;
      }
      if (aoExcluded(o, mats)) { swaps.push(o, mats); o.material = omittedNormal; return; }
      swaps.push(o, mats); o.material = normalMat(mats);
    });
    scene.background = null; scene.fog = null; scene.environment = null; scene.overrideMaterial = null;
    renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false;
    renderer.setRenderTarget(target); renderer.autoClear = false;
    renderer.setClearColor(color, 0); renderer.clear();
    renderer.render(scene, camera);
  } finally {
    renderer.shadowMap.autoUpdate = sm; renderer.shadowMap.needsUpdate = sn;
    renderer.autoClear = ac; renderer.setClearColor(oldColor, ca); renderer.setRenderTarget(oldTarget);
    scene.background = bg; scene.fog = fog; scene.environment = env; scene.overrideMaterial = override;
    for (let i = 0; i < swaps.length; i += 2) {
      swaps[i].material = swaps[i + 1];
    }
    swaps.length = 0;
  }
}

export class NormalDepthPass extends Pass {
  constructor(scene, camera, scale = 0.5) {
    super(); this.scene = scene; this.camera = camera; this.scale = scale; this.needsSwap = false;
    this.normalRenderTarget = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.depthTexture = this.normalRenderTarget.depthTexture;
    this.normalTexture = this.normalRenderTarget.texture; this._swap = [];
  }
  setSize(w, h) { this.normalRenderTarget.setSize(Math.max(1, Math.round(w * this.scale)), Math.max(1, Math.round(h * this.scale))); }
  render(renderer) { renderNormalDepth(renderer, this.scene, this.camera, this.normalRenderTarget, this._swap); }
  dispose() { this.normalRenderTarget.dispose(); }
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
    renderNormalDepth(renderer, this.scene, this.camera, renderTarget, this._swap, clearColor);
  }
  _overrideVisibility() {}
  _restoreVisibility() {}
  render(renderer, writeBuffer, readBuffer, dt, mask) {
    super.render(renderer, writeBuffer, readBuffer, dt, mask);
    SSAO.tSSAO.value = this.pdRenderTarget.texture;
  }
  dispose() {
    // r180 GTAOPass.dispose omits these two owned materials.
    super.dispose(); this.gtaoMaterial.dispose(); this.blendMaterial.dispose();
    if (SSAO.tSSAO.value === this.pdRenderTarget.texture) { SSAO.tSSAO.value = null; SSAO.ssaoOn.value = 0; }
  }
}
