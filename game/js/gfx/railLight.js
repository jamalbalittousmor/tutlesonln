// T-062: a bounded, camera-local approximation of light from a finite rail trail.
// Reuses an existing opaque normal/depth buffer; no PointLights or simulation state.
// The colour response uses opaque HDR radiance as an albedo proxy, not a full BRDF.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export const RAIL_LIGHT_LIMIT = 2;
export const RAIL_LIGHT_POOL_SIZE = 8;
export const RAIL_LIGHT_DEPTH_STEPS = 8;
// View/world units are metres: 2 cm normal offset/depth tolerance, not a fraction
// of the light radius. Uncertain depth edges are rejected instead of increasing it.
export const RAIL_LIGHT_BIAS = 0.02;

export function railLightEnvelope(age, life = 0.8) {
  if (!Number.isFinite(age) || !Number.isFinite(life) || age < 0 || life <= 0) return 0;
  const u = Math.max(0, Math.min(1, 1 - age / life));
  return u * u * (3 - 2 * u);
}

// Caller owns out. Also used by camera selection, including the A === B case.
export function closestPointOnRail(point, start, end, out) {
  const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
  const lengthSq = dx * dx + dy * dy + dz * dz;
  const dot = (point.x - start.x) * dx + (point.y - start.y) * dy + (point.z - start.z) * dz;
  const t = Math.max(0, Math.min(1, dot / Math.max(lengthSq, 1e-8)));
  return out.set(start.x + dx * t, start.y + dy * t, start.z + dz * t);
}

const vertexShader = /* glsl */`
precision highp float;
precision highp int;
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const gatherShader = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tDepth, tNormal, tDiffuse;
uniform mat4 projection, inverseProjection;
uniform vec2 geometryTexel;
uniform int activeCount;
uniform vec3 segmentStart[${RAIL_LIGHT_LIMIT}], segmentEnd[${RAIL_LIGHT_LIMIT}], segmentColor[${RAIL_LIGHT_LIMIT}];
uniform vec2 segmentParams[${RAIL_LIGHT_LIMIT}]; // radius (m), intensity including temporal envelope
uniform float strength, surfaceBias;
varying vec2 vUv;

bool inScreen(vec2 uv) {
  return all(greaterThan(uv, geometryTexel * 0.5)) && all(lessThan(uv, 1.0 - geometryTexel * 0.5));
}
vec2 pixelCenter(vec2 uv) { return (floor(uv / geometryTexel) + 0.5) * geometryTexel; }
bool hasSurface(float depth) { return depth > 0.0 && depth < 1.0; }
vec3 positionAt(vec2 uv, float depth) {
  vec4 p = inverseProjection * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
vec3 normalAt(vec2 uv) { return normalize(texture2D(tNormal, uv).xyz * 2.0 - 1.0); }
bool projectInside(vec3 p, out vec2 uv) {
  vec4 clip = projection * vec4(p, 1.0);
  if (clip.w <= 0.0) return false;
  vec3 ndc = clip.xyz / clip.w;
  uv = ndc.xy * 0.5 + 0.5;
  return ndc.z > -1.0 && ndc.z < 1.0 && inScreen(uv);
}

// Erode uncertain silhouettes/corners by one G-buffer pixel. The buffer may be
// half resolution: reconstruct at its texel centres, not at a mismatched full-res UV.
bool receiverSafe(vec2 uv, vec3 x, vec3 n) {
  for (int i = 0; i < 4; i++) {
    vec2 offset = i == 0 ? vec2(1.0, 0.0) : i == 1 ? vec2(-1.0, 0.0) :
                  i == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0);
    vec2 tap = uv + offset * geometryTexel;
    if (!inScreen(tap)) return false;
    float depth = texture2D(tDepth, tap).r;
    if (!hasSurface(depth)) return false;
    if (dot(n, normalAt(tap)) < 0.95 || abs(dot(n, positionAt(tap, depth) - x)) > 2.0 * surfaceBias) return false;
  }
  return true;
}

// Exactly eight depth probes, independent of rail length. Include Q so a beam
// endpoint inside/behind a visible wall cannot bypass the last probe. Empty depth
// at Q is valid: a rail floats in air. Unknown/offscreen/near-clipped paths fail.
float visibleSegment(vec3 x, vec3 n, vec3 q) {
  vec3 origin = x + n * surfaceBias;
  vec2 uv;
  if (!projectInside(origin, uv)) return 0.0;
  for (int j = 1; j <= ${RAIL_LIGHT_DEPTH_STEPS}; j++) {
    vec3 samplePoint = mix(origin, q, float(j) / float(${RAIL_LIGHT_DEPTH_STEPS}));
    if (!projectInside(samplePoint, uv)) return 0.0;
    vec2 tap = pixelCenter(uv);
    float depth = texture2D(tDepth, tap).r;
    if (!hasSurface(depth)) continue;
    vec3 surface = positionAt(tap, depth);
    // The receiver's own plane cannot block a ray leaving its front hemisphere.
    // This removes self-occlusion without a large depth tolerance at grazing views.
    if (dot(n, normalAt(tap)) > 0.98 && abs(dot(n, surface - x)) <= 2.0 * surfaceBias) continue;
    if (surface.z > samplePoint.z + surfaceBias) return 0.0;
  }
  return 1.0;
}

void main() {
  gl_FragColor = vec4(0.0);
  vec2 uv = pixelCenter(vUv);
  if (!inScreen(uv)) return;
  float depth = texture2D(tDepth, uv).r;
  if (!hasSurface(depth)) return;
  vec3 x = positionAt(uv, depth), n = normalAt(uv);
  if (!receiverSafe(uv, x, n)) return;
  vec3 signal = vec3(0.0);
  for (int i = 0; i < ${RAIL_LIGHT_LIMIT}; i++) {
    if (i >= activeCount) break;
    vec3 a = segmentStart[i], d = segmentEnd[i] - a;
    float s = clamp(dot(x - a, d) / max(dot(d, d), 1e-8), 0.0, 1.0);
    vec3 q = a + s * d, delta = q - x;
    float distance = length(delta), radius = segmentParams[i].x;
    if (distance >= radius) continue;
    float u = clamp(1.0 - distance / radius, 0.0, 1.0);
    float attenuation = u * u * (3.0 - 2.0 * u);
    float lambert = max(0.0, dot(n, delta / max(distance, 1e-4)));
    float weight = attenuation * lambert * segmentParams[i].y;
    if (weight <= 0.0) continue;
    signal += segmentColor[i] * weight * visibleSegment(x, n, q);
  }
  // Only opaque radiance is sampled. Transparent/additive effects are drawn later.
  vec3 receiver = sqrt(clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0));
  gl_FragColor = vec4(signal * receiver * strength, 0.0);
}`;

const compositeShader = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tSignal;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(tSignal, vUv).rgb, 0.0); }`;

const finiteVector = v => v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
function finiteMatrix(matrix) {
  if (!matrix) return false;
  for (let i = 0; i < 16; i++) if (!Number.isFinite(matrix.elements[i])) return false;
  return true;
}
function better(a, b) {
  return !b || (a.score === b.score ? a.key < b.key : a.score > b.score);
}

export class RailLightPass extends Pass {
  constructor(geometry, camera, scene) {
    super(); this.needsSwap = false;
    this.geometry = geometry; this.camera = camera; this.scene = scene;
    this.activeCount = 0; this.selectedKeys = ['', '']; this._lightsEnabled = true; this._disposed = false;
    this.warmed = false;
    this.uniforms = {
      tDepth: { value: null }, tNormal: { value: null }, tDiffuse: { value: null },
      projection: { value: new THREE.Matrix4() }, inverseProjection: { value: new THREE.Matrix4() },
      geometryTexel: { value: new THREE.Vector2(1, 1) }, activeCount: { value: 0 },
      segmentStart: { value: [new THREE.Vector3(), new THREE.Vector3()] },
      segmentEnd: { value: [new THREE.Vector3(), new THREE.Vector3()] },
      segmentColor: { value: [new THREE.Color(0), new THREE.Color(0)] },
      segmentParams: { value: [new THREE.Vector2(), new THREE.Vector2()] },
      strength: { value: 1 }, surfaceBias: { value: RAIL_LIGHT_BIAS },
    };
    this.material = new THREE.ShaderMaterial({ name: 'RailLight.gather', uniforms: this.uniforms,
      vertexShader, fragmentShader: gatherShader, depthTest: false, depthWrite: false,
      blending: THREE.NoBlending, toneMapped: false });
    this.signal = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false });
    this.signal.texture.name = 'rail-light.signal';
    // Add in place without sampling the destination, preserving its opaque depth
    // and alpha for the subsequent transparent scene pass. There is no history.
    this.composite = new THREE.ShaderMaterial({ name: 'RailLight.composite',
      uniforms: { tSignal: { value: this.signal.texture } }, vertexShader, fragmentShader: compositeShader,
      depthTest: false, depthWrite: false, toneMapped: false, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
    this.quad = new FullScreenQuad(this.material);
    this._candidates = Array.from({ length: RAIL_LIGHT_POOL_SIZE }, () => ({
      start: new THREE.Vector3(), end: new THREE.Vector3(), color: new THREE.Color(0),
      key: '', radius: 0, energy: 0, score: 0,
    }));
    this._frustum = new THREE.Frustum(); this._origin = new THREE.Vector3();
    this._clipStart = new THREE.Vector3(); this._clipEnd = new THREE.Vector3(); this._closest = new THREE.Vector3();
  }
  get lightsEnabled() { return this._lightsEnabled; }
  set lightsEnabled(value) {
    this._lightsEnabled = !!value;
    if (!this._lightsEnabled) this._clearSelection();
  }
  _clearSelection() {
    this.activeCount = 0; this.uniforms.activeCount.value = 0; this.uniforms.tDiffuse.value = null;
    for (let i = 0; i < RAIL_LIGHT_LIMIT; i++) {
      this.selectedKeys[i] = ''; this.uniforms.segmentParams.value[i].set(0, 0);
    }
  }
  setSize(w, h) {
    if (this._disposed) return;
    this.signal.setSize(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  }
  // Compile both retained fullscreen materials and allocate their target while
  // loading/rebuilding. Do not inject a fake shot or touch the scene's pixels.
  warm(renderer) {
    if (this._disposed || this.warmed) return;
    const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace?.() || 0,
      mip = renderer.getActiveMipmapLevel?.() || 0;
    const geometry = new THREE.PlaneGeometry(2, 2), mesh = new THREE.Mesh(geometry, this.material),
      camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    try {
      renderer.initRenderTarget(this.signal); renderer.setRenderTarget(this.signal);
      for (const material of [this.material, this.composite]) {
        mesh.material = material;
        const compiled = renderer.compile(mesh, camera);
        for (const source of compiled) renderer.properties.get(source).currentProgram?.getUniforms();
      }
      this.warmed = true;
    } finally { geometry.dispose(); renderer.setRenderTarget(previous, face, mip); }
  }
  // Clip the centreline to the current view: outside Q is deliberately unknown
  // to the depth test. Rank projected capsule coverage times colour/age/energy,
  // rather than pool order or endpoint distance (which loses long crossing rails).
  _score(candidate) {
    const a = candidate.start, b = candidate.end;
    let low = 0, high = 1;
    for (const plane of this._frustum.planes) {
      const da = plane.distanceToPoint(a), db = plane.distanceToPoint(b);
      if (da < 0 && db < 0) return 0;
      if (da < 0) low = Math.max(low, da / (da - db));
      else if (db < 0) high = Math.min(high, da / (da - db));
    }
    if (low > high) return 0;
    const ca = this._clipStart.lerpVectors(a, b, low), cb = this._clipEnd.lerpVectors(a, b, high);
    closestPointOnRail(this._origin, ca, cb, this._closest);
    const depth = this.camera.isPerspectiveCamera ? Math.max(this.camera.near, -this._closest.z) : 1;
    const projection = this.camera.projectionMatrix;
    const rx = candidate.radius * Math.abs(projection.elements[0]) * 0.5 / depth;
    const ry = candidate.radius * Math.abs(projection.elements[5]) * 0.5 / depth;
    ca.applyMatrix4(projection).multiplyScalar(0.5).addScalar(0.5);
    cb.applyMatrix4(projection).multiplyScalar(0.5).addScalar(0.5);
    const width = Math.max(0, Math.min(1, Math.max(ca.x, cb.x) + rx) - Math.max(0, Math.min(ca.x, cb.x) - rx));
    const height = Math.max(0, Math.min(1, Math.max(ca.y, cb.y) + ry) - Math.max(0, Math.min(ca.y, cb.y) - ry));
    const area = Math.min(width * height, 2 * Math.hypot(ca.x - cb.x, ca.y - cb.y) * Math.max(rx, ry) + Math.PI * rx * ry);
    return area * candidate.energy * (0.2126 * candidate.color.r + 0.7152 * candidate.color.g + 0.0722 * candidate.color.b);
  }
  // Public, allocation-free preparation for diagnostics and the renderer's split
  // decision. render() also calls it, so the pass can be used on its own.
  update() {
    this._clearSelection();
    const u = this.uniforms, geometry = this.geometry, camera = this.camera;
    if (this._disposed || !this.enabled || !this._lightsEnabled || !(u.strength.value > 0) ||
        !Number.isFinite(u.strength.value) || !geometry?.depthTexture || !geometry?.normalTexture || !camera) return 0;
    const segments = this.scene?.userData.railFX?.rail?.segments;
    if (!segments) return 0;
    camera.updateWorldMatrix(true, false);
    if (!finiteMatrix(camera.matrixWorldInverse) || !finiteMatrix(camera.projectionMatrix) ||
        !finiteMatrix(camera.projectionMatrixInverse) || camera.projectionMatrix.determinant() === 0) return 0;
    u.tDepth.value = geometry.depthTexture; u.tNormal.value = geometry.normalTexture;
    u.projection.value.copy(camera.projectionMatrix); u.inverseProjection.value.copy(camera.projectionMatrixInverse);
    const image = geometry.depthTexture.image, rt = geometry.normalRenderTarget;
    u.geometryTexel.value.set(1 / Math.max(1, rt?.width || image?.width || this.signal.width),
      1 / Math.max(1, rt?.height || image?.height || this.signal.height));
    this._frustum.setFromProjectionMatrix(camera.projectionMatrix);
    for (let i = 0; i < RAIL_LIGHT_POOL_SIZE; i++) {
      const candidate = this._candidates[i], source = segments[i]; candidate.score = 0;
      if (!source || typeof source.key !== 'string' || !source.key || !finiteVector(source.start) || !finiteVector(source.end) ||
          !Number.isFinite(source.radius) || source.radius <= 0 || !Number.isFinite(source.intensity) || source.intensity <= 0 ||
          !source.color || !Number.isFinite(source.color.r) || !Number.isFinite(source.color.g) || !Number.isFinite(source.color.b) ||
          source.color.r < 0 || source.color.g < 0 || source.color.b < 0) continue;
      candidate.energy = source.intensity * railLightEnvelope(source.age, source.life);
      if (!(candidate.energy > 0)) continue;
      candidate.start.copy(source.start).applyMatrix4(camera.matrixWorldInverse);
      candidate.end.copy(source.end).applyMatrix4(camera.matrixWorldInverse);
      if (!finiteVector(candidate.start) || !finiteVector(candidate.end)) continue;
      candidate.color.copy(source.color); candidate.radius = source.radius; candidate.key = source.key;
      const score = this._score(candidate);
      if (Number.isFinite(score) && score > 0) candidate.score = score;
    }
    for (let slot = 0; slot < RAIL_LIGHT_LIMIT; slot++) {
      let best = null;
      for (const candidate of this._candidates) {
        if (candidate.score > 0 && (slot === 0 || candidate.key !== this.selectedKeys[0]) && better(candidate, best)) best = candidate;
      }
      if (!best) break;
      this.selectedKeys[slot] = best.key; u.segmentStart.value[slot].copy(best.start); u.segmentEnd.value[slot].copy(best.end);
      u.segmentColor.value[slot].copy(best.color); u.segmentParams.value[slot].set(best.radius, best.energy);
      this.activeCount++;
    }
    u.activeCount.value = this.activeCount;
    return this.activeCount;
  }
  render(renderer, writeBuffer, readBuffer) {
    if (!this.update() || !readBuffer?.texture) return;
    const previous = renderer.getRenderTarget(), clear = renderer.autoClear;
    const face = renderer.getActiveCubeFace?.() || 0, mip = renderer.getActiveMipmapLevel?.() || 0;
    try {
      renderer.autoClear = false;
      this.uniforms.tDiffuse.value = readBuffer.texture;
      this.quad.material = this.material; renderer.setRenderTarget(this.signal); this.quad.render(renderer);
      this.quad.material = this.composite; renderer.setRenderTarget(readBuffer); this.quad.render(renderer);
    } finally {
      this.quad.material = this.material;
      renderer.autoClear = clear; renderer.setRenderTarget(previous, face, mip);
    }
  }
  dispose() {
    if (this._disposed) return;
    this._disposed = true; this.enabled = false; this._clearSelection();
    this.uniforms.tDepth.value = null; this.uniforms.tNormal.value = null; this.composite.uniforms.tSignal.value = null;
    this.signal.dispose(); this.material.dispose(); this.composite.dispose(); this.quad.dispose();
    this.geometry = null; this.camera = null; this.scene = null;
  }
}
