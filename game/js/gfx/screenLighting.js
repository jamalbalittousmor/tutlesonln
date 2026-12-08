// T-060: local contact occlusion and one-bounce screen-space diffuse lighting.
// Both reuse the alpha-aware normal/depth buffer. SSGI reads linear HDR radiance
// after RenderPass; it cannot recover surfaces outside the current camera view.
// Contract and limits: docs/specs/stability-render.md.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { SSAO, aoExcluded } from './ssao.js';

const vertexShader = `varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const geometryGLSL = /* glsl */`
uniform sampler2D tDepth, tNormal;
uniform mat4 projection, inverseProjection;
varying vec2 vUv;
vec3 positionAt(vec2 uv) {
  float depth = texture2D(tDepth, uv).r;
  vec4 p = inverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
vec3 normalAt(vec2 uv) { return normalize(texture2D(tNormal, uv).xyz * 2.0 - 1.0); }
bool surfaceAt(vec2 uv) { return texture2D(tDepth, uv).r < 0.99999; }
bool inScreen(vec2 uv) { return all(greaterThan(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0))); }
vec2 footprint(vec3 p, float radius) {
  return radius * vec2(projection[0][0], projection[1][1]) * 0.5 / max(0.1, -p.z);
}
float edgeFade(vec2 uv) {
  vec2 e = min(uv, 1.0 - uv);
  return smoothstep(0.0, 0.035, min(e.x, e.y));
}`;
const contactShader = /* glsl */`
${geometryGLSL}
void main() {
  if (!surfaceAt(vUv)) { gl_FragColor = vec4(1.0); return; }
  vec3 p = positionAt(vUv), n = normalAt(vUv);
  const float radius = 1.35;
  vec2 extent = footprint(p, radius);
  float blocked = 0.0;
  for (int i = 0; i < 16; i++) {
    float index = float(i) + 0.5;
    float angle = index * 2.39996323;
    vec2 uv = vUv + vec2(cos(angle), sin(angle)) * sqrt(index / 16.0) * extent;
    if (!inScreen(uv) || !surfaceAt(uv)) continue;
    vec3 delta = positionAt(uv) - p;
    float distance = length(delta);
    if (distance < 0.025 || distance > radius) continue;
    float height = dot(n, delta);
    float horizon = max(0.0, (height - 0.035) / distance);
    blocked += horizon * (1.0 - smoothstep(0.45, radius, distance));
  }
  // T-062 stage-3 calibration: same radius/taps and indirect-only application.
  // Gain 9 gives readable ground contact in the shaded bridge fixture; far ROI
  // and removing the tank from this G-buffer are explicit negative controls.
  float visibility = 1.0 - clamp(blocked * (9.0 / 16.0) * edgeFade(vUv), 0.0, 0.9);
  gl_FragColor = vec4(vec3(visibility), 1.0);
}`;
const bounceShader = /* glsl */`
${geometryGLSL}
uniform sampler2D tDiffuse;
// Reject a contribution when an intervening visible surface blocks its segment.
bool visibleSegment(vec3 p, vec3 q) {
  for (int j = 1; j <= 3; j++) {
    vec3 mid = mix(p, q, float(j) * 0.25);
    vec4 clip = projection * vec4(mid, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (inScreen(uv) && surfaceAt(uv) && positionAt(uv).z > mid.z + 0.15) return false;
  }
  return true;
}
void main() {
  if (!surfaceAt(vUv)) { gl_FragColor = vec4(0.0); return; }
  vec3 p = positionAt(vUv), n = normalAt(vUv);
  const float radius = 4.0;
  vec2 extent = footprint(p, radius);
  vec3 bounced = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    float index = float(i) + 0.5;
    float angle = index * 2.39996323;
    vec2 uv = vUv + vec2(cos(angle), sin(angle)) * sqrt(index / 16.0) * extent;
    if (!inScreen(uv) || !surfaceAt(uv)) continue;
    vec3 q = positionAt(uv), delta = q - p;
    float distance = length(delta);
    if (distance < 0.08 || distance > radius) continue;
    vec3 direction = delta / distance, sourceNormal = normalAt(uv);
    float receiver = max(0.0, dot(n, direction) - 0.025);
    float emitter = max(0.0, dot(sourceNormal, -direction));
    float weight = receiver * emitter * pow(1.0 - distance / radius, 2.0);
    if (weight < 0.001 || !visibleSegment(p + n * 0.05, q + sourceNormal * 0.05)) continue;
    // Bound very bright effects; transparent/additive emitters have no geometry entry.
    vec3 radiance = min(texture2D(tDiffuse, uv).rgb, vec3(3.0));
    bounced += radiance * weight * edgeFade(uv);
  }
  vec3 receiver = sqrt(clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0));
  gl_FragColor = vec4(bounced * receiver * (2.0 / 16.0) * edgeFade(vUv), 1.0);
}`;
const filterGLSL = /* glsl */`
uniform sampler2D tSignal;
uniform vec2 signalTexel;
vec3 filteredSignal(vec2 uv) {
  vec3 center = positionAt(uv), normal = normalAt(uv), sum = vec3(0.0);
  float total = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 tap = clamp(uv + vec2(float(x), float(y)) * signalTexel, 0.001, 0.999);
    if (!surfaceAt(tap)) continue;
    vec3 delta = positionAt(tap) - center;
    float weight = exp(-abs(dot(normal, delta)) * 18.0) * pow(max(0.0, dot(normal, normalAt(tap))), 8.0);
    weight *= (x == 0 && y == 0) ? 2.0 : 1.0;
    sum += texture2D(tSignal, tap).rgb * weight; total += weight;
  }
  return sum / max(total, 0.0001);
}`;
const contactFilterShader = /* glsl */`
${geometryGLSL}
${filterGLSL}
void main() { gl_FragColor = vec4(surfaceAt(vUv) ? filteredSignal(vUv) : vec3(1.0), 1.0); }`;
const compositeShader = /* glsl */`
${geometryGLSL}
${filterGLSL}
uniform float strength;
void main() {
  vec3 bounce = surfaceAt(vUv) ? filteredSignal(vUv) : vec3(0.0);
  gl_FragColor = vec4(bounce * strength, 0.0);
}`;

function uniforms(geometry, camera) {
  return {
    tDepth: { value: geometry.depthTexture }, tNormal: { value: geometry.normalTexture },
    projection: { value: camera.projectionMatrix }, inverseProjection: { value: camera.projectionMatrixInverse },
  };
}
function material(fragmentShader, values) {
  return new THREE.ShaderMaterial({ uniforms: values, vertexShader, fragmentShader,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending });
}
function target(name) {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  rt.texture.name = name; return rt;
}
function draw(renderer, quad, shader, rt) {
  const previous = renderer.getRenderTarget(), clear = renderer.autoClear;
  try { quad.material = shader; renderer.setRenderTarget(rt); renderer.autoClear = false; quad.render(renderer); }
  finally { renderer.autoClear = clear; renderer.setRenderTarget(previous); }
}

export class ContactOcclusionPass extends Pass {
  constructor(geometry, camera, strength = 0.65) {
    super(); this.needsSwap = false; this.scale = 0.5; this.strength = strength;
    this.raw = target('contact.raw'); this.filtered = target('contact.filtered');
    this.gather = material(contactShader, uniforms(geometry, camera));
    this.filter = material(contactFilterShader, { ...uniforms(geometry, camera),
      tSignal: { value: this.raw.texture }, signalTexel: { value: new THREE.Vector2() } });
    this.quad = new FullScreenQuad(this.gather);
  }
  setSize(w, h) {
    const W = Math.max(1, Math.round(w * this.scale)), H = Math.max(1, Math.round(h * this.scale));
    this.raw.setSize(W, H); this.filtered.setSize(W, H); this.filter.uniforms.signalTexel.value.set(1 / W, 1 / H);
  }
  render(renderer) {
    if (this.strength <= 0) { SSAO.contactOn.value = 0; return; }
    draw(renderer, this.quad, this.gather, this.raw);
    draw(renderer, this.quad, this.filter, this.filtered);
    SSAO.tContact.value = this.filtered.texture; SSAO.contactOn.value = 1; SSAO.contactStrength.value = this.strength;
  }
  dispose() {
    this.raw.dispose(); this.filtered.dispose(); this.gather.dispose(); this.filter.dispose();
    this.quad.dispose();
    if (SSAO.tContact.value === this.filtered.texture) { SSAO.tContact.value = null; SSAO.contactOn.value = 0; }
  }
}

export class DiffuseBouncePass extends Pass {
  constructor(geometry, camera, strength = 0.35) {
    super(); this.needsSwap = false; this.scale = 0.5; this.strength = strength; this.raw = target('ssgi.bounce');
    this.gather = material(bounceShader, { ...uniforms(geometry, camera), tDiffuse: { value: null } });
    this.composite = material(compositeShader, { ...uniforms(geometry, camera),
      tSignal: { value: this.raw.texture }, signalTexel: { value: new THREE.Vector2() },
      strength: { value: strength } });
    // Add in place without sampling the destination. This preserves the opaque
    // depth buffer, so transparent effects can be rendered normally AFTER GI.
    Object.assign(this.composite, { transparent: true, blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    this.quad = new FullScreenQuad(this.gather);
  }
  setSize(w, h) {
    const W = Math.max(1, Math.round(w * this.scale)), H = Math.max(1, Math.round(h * this.scale));
    this.raw.setSize(W, H); this.composite.uniforms.signalTexel.value.set(1 / W, 1 / H);
  }
  render(renderer, writeBuffer, readBuffer) {
    if (this.strength <= 0) return;
    this.gather.uniforms.tDiffuse.value = readBuffer.texture;
    draw(renderer, this.quad, this.gather, this.raw);
    this.composite.uniforms.strength.value = this.strength;
    draw(renderer, this.quad, this.composite, readBuffer);
  }
  dispose() { this.raw.dispose(); this.gather.dispose(); this.composite.dispose(); this.quad.dispose(); }
}

const hiddenMaterial = new THREE.MeshBasicMaterial({ visible: false });
// Split the regular scene render around GI; no extra colour/depth render of the
// opaque scene, and particles cannot be mistaken for a diffuse light source.
export class SceneLayerPass extends RenderPass {
  constructor(scene, camera, transparent = false) {
    super(scene, camera); this.transparent = transparent; this.clear = !transparent; this.swaps = [];
    this.shadowOnly = new Map();
  }
  shadowMaterial(source) {
    let mask = this.shadowOnly.get(source);
    if (!mask) {
      mask = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
      this.shadowOnly.set(source, mask);
      const release = () => {
        source.removeEventListener('dispose', release); this.shadowOnly.delete(source); mask.dispose();
      };
      mask.userData.release = release; source.addEventListener('dispose', release);
    }
    // Preserve every property WebGLShadowMap uses to construct a depth variant.
    for (const key of ['map', 'alphaMap', 'alphaTest', 'alphaToCoverage', 'side', 'shadowSide',
      'displacementMap', 'displacementScale', 'displacementBias', 'clipShadows',
      'clippingPlanes', 'clipIntersection', 'wireframe', 'wireframeLinewidth']) mask[key] = source[key];
    mask.visible = source.visible;
    return mask;
  }
  render(renderer, writeBuffer, readBuffer, ...args) {
    const swaps = this.swaps; swaps.length = 0;
    const bg = this.scene.background, sm = renderer.shadowMap.autoUpdate, sn = renderer.shadowMap.needsUpdate;
    try {
      this.scene.traverseVisible(o => {
        if (!o.material) return;
        const source = o.material;
        const beforeGI = m => !m.transparent && (!aoExcluded(o, m) || (m.depthWrite === false && o.renderOrder < 0));
        const include = m => beforeGI(m) !== this.transparent;
        // The opaque pass still updates shadows. Keep excluded casters visible
        // to its shadow renderer, but write neither colour nor scene depth.
        const omitted = m => !this.transparent && o.castShadow ? this.shadowMaterial(m) : hiddenMaterial;
        if (Array.isArray(source)) {
          swaps.push(o, source);
          o.material = source.map(m => include(m) ? m : omitted(m));
        } else if (!include(source)) { swaps.push(o, source); o.material = omitted(source); }
      });
      if (this.transparent) {
        this.scene.background = null; renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false;
      }
      super.render(renderer, writeBuffer, readBuffer, ...args);
    } finally {
      this.scene.background = bg; renderer.shadowMap.autoUpdate = sm; renderer.shadowMap.needsUpdate = sn;
      for (let i = 0; i < swaps.length; i += 2) {
        swaps[i].material = swaps[i + 1];
      }
      swaps.length = 0;
    }
  }
  dispose() {
    for (const [source, mask] of this.shadowOnly) {
      source.removeEventListener('dispose', mask.userData.release); mask.dispose();
    }
    this.shadowOnly.clear();
  }
}
