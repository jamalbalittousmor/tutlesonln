// Texture quality: anisotropic filtering, mip LOD bias (sharper textures at distance) and GPU upscaling of the
// low-resolution 2011 textures (2×, Catmull-Rom bicubic with alpha-weighted colour + unsharp mask, tile-aware wrapping).
// The upscaled pixels are read back into a canvas, so they survive a WebGL context loss like ordinary images.
import * as THREE from 'three';

export const TQ = { aniso: 8, bias: 0, up: 0, sharpen: 0.5, maxAniso: 8, alphaToCoverage: false };
let R = null; // THREE.WebGLRenderer used for the upscaling passes

export function setTexRenderer(r) { R = r; TQ.maxAniso = r.capabilities.getMaxAnisotropy(); }
export function setTexQuality(o) { Object.assign(TQ, o); TQ.aniso = Math.max(1, Math.min(TQ.maxAniso, TQ.aniso | 0 || 1)); }

// map_fragment with an optional LOD bias (#define MIP_BIAS); textures in WebGL2 accept the bias argument
let patched = false;
export function installShaderPatches() {
  if (patched) return; patched = true;
  const C = THREE.ShaderChunk;
  C.map_fragment = C.map_fragment.replace('vec4 sampledDiffuseColor = texture2D( map, vMapUv );',
    '#ifdef MIP_BIAS\n\tvec4 sampledDiffuseColor = texture2D( map, vMapUv, MIP_BIAS );\n#else\n\tvec4 sampledDiffuseColor = texture2D( map, vMapUv );\n#endif');
}

// apply anisotropy + LOD bias to one material (call again after the settings change, then needsUpdate)
export function tuneMaterial(m) {
  if (!m) return m;
  if (m.alphaTest > 0 && m.alphaToCoverage !== !!TQ.alphaToCoverage) {
    m.alphaToCoverage = !!TQ.alphaToCoverage; m.needsUpdate = true;
  }
  const bias = m.alphaTest > 0 ? 0 : TQ.bias, previousBias = m.defines?.MIP_BIAS;
  const had = m.defines && 'MIP_BIAS' in m.defines;
  if (Math.abs(bias) > 0.01) { m.defines = { ...(m.defines || {}), MIP_BIAS: bias.toFixed(2) }; }
  else if (had) { const d = { ...m.defines }; delete d.MIP_BIAS; m.defines = d; }
  for (const k of ['map', 'normalMap', 'roughnessMap', 'aoMap']) {
    const t = m[k]; if (t && t.anisotropy !== TQ.aniso) { t.anisotropy = TQ.aniso; t.needsUpdate = !!t.image; }
  }
  if (previousBias !== m.defines?.MIP_BIAS) m.needsUpdate = true;
  return m;
}
export function tuneScene(scene) {
  scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) if (m.map || m.normalMap) tuneMaterial(m); });
}

// Original PNGs contain white RGB under alpha=0. Extend opaque colours before filtering/mip generation
// so cutout edges do not pick up that white matte. Alpha and opaque texels stay unchanged.
const cutoutTextures = new WeakMap();
function prepareCutoutPixels(data, width, height) {
  let whiteUnderAlpha = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128 && data[i] > 180 && data[i + 1] > 180 && data[i + 2] > 180) { whiteUnderAlpha = true; break; }
  }
  if (!whiteUnderAlpha) return null;
  const count = width * height, queue = new Int32Array(count), seen = new Uint8Array(count);
  let head = 0, tail = 0;
  // Interior opaque texels cannot fill neighbours. Edge seeds retain the
  // row-major BFS order without queueing the whole solid area.
  for (let i = 0; i < count; i++) {
    if (data[i * 4 + 3] < 128) continue;
    seen[i] = 1;
    const x = i % width;
    if ((x > 0 && data[(i - 1) * 4 + 3] < 128) || (x + 1 < width && data[(i + 1) * 4 + 3] < 128) ||
        (i >= width && data[(i - width) * 4 + 3] < 128) || (i + width < count && data[(i + width) * 4 + 3] < 128)) queue[tail++] = i;
  }
  // Eight breadth-first layers; alpha and visible RGB are never written.
  for (let depth = 0; depth < 8 && head < tail; depth++) {
    const end = tail;
    while (head < end) {
      const i = queue[head++], x = i % width, p = i * 4;
      if (x > 0 && !seen[i - 1]) {
        const j = i - 1, q = j * 4; seen[j] = 1;
        data[q] = data[p]; data[q + 1] = data[p + 1]; data[q + 2] = data[p + 2]; queue[tail++] = j;
      }
      if (x + 1 < width && !seen[i + 1]) {
        const j = i + 1, q = j * 4; seen[j] = 1;
        data[q] = data[p]; data[q + 1] = data[p + 1]; data[q + 2] = data[p + 2]; queue[tail++] = j;
      }
      if (i >= width && !seen[i - width]) {
        const j = i - width, q = j * 4; seen[j] = 1;
        data[q] = data[p]; data[q + 1] = data[p + 1]; data[q + 2] = data[p + 2]; queue[tail++] = j;
      }
      if (i + width < count && !seen[i + width]) {
        const j = i + width, q = j * 4; seen[j] = 1;
        data[q] = data[p]; data[q + 1] = data[p + 1]; data[q + 2] = data[p + 2]; queue[tail++] = j;
      }
    }
  }
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height };
}
function prepareCutoutImage(image) {
  const { width, height } = image;
  // DataTextures already contain unpremultiplied bytes; avoid a canvas round-trip.
  if (image.data) return prepareCutoutPixels(new Uint8Array(image.data), width, height);
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  // Keep the original Canvas conversion: willReadFrequently changes visible RGB rounding.
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return prepareCutoutPixels(ctx.getImageData(0, 0, width, height).data, width, height);
}
export function cutoutTexture(source) {
  if (cutoutTextures.has(source)) return cutoutTextures.get(source);
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  for (const k of ['colorSpace', 'wrapS', 'wrapT', 'minFilter', 'magFilter', 'anisotropy', 'generateMipmaps', 'flipY']) tex[k] = source[k];
  cutoutTextures.set(source, tex);
  let disposed = false;
  const dispose = () => {
    disposed = true; tex.dispose();
    if (tex.image?.data?.length > 4) tex.image = { data: null, width: tex.image.width, height: tex.image.height };
    cutoutTextures.delete(source); source.removeEventListener('dispose', dispose);
  };
  source.addEventListener('dispose', dispose);
  const useSource = () => {
    // Materials created before ready still hold the wrapper; update its image too.
    tex.isDataTexture = source.isDataTexture === true; tex.image = source.image; tex.needsUpdate = !!source.image;
    cutoutTextures.set(source, source); return source;
  };
  tex.userData.ready = Promise.resolve(source.userData.ready).then(() => {
    if (disposed) return tex;
    const image = source.image;
    if (!image) { tex.userData.missing = true; return tex; }
    const prepared = prepareCutoutImage(image);
    if (!prepared) return useSource();
    // DataTexture retains RGB at alpha=0; a canvas upload would premultiply those colours back to zero.
    tex.image = prepared; tex.needsUpdate = true;
    return tex;
  }).catch(error => {
    if (disposed) return tex;
    // Preparation is optional: one bad PNG must not reject buildMap's readiness barrier.
    // Caching the source also prevents repeated warnings/retries for this texture.
    console.warn('cutout texture: using original image after preparation failed', error);
    return useSource();
  });
  return tex;
}

// ---------------------------------------------------------------- GPU upscale
const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const FS = /* glsl */`
uniform sampler2D src; uniform vec2 srcSize; uniform vec2 dstTexel; uniform float sharpen;
varying vec2 vUv;
vec4 tap(vec2 uv) { vec4 c = texture2D(src, uv); return vec4(c.rgb * c.a, c.a); } // premultiplied: no dark fringes
vec4 cr(vec2 uv) {
  vec2 sp = uv * srcSize;
  vec2 t1 = floor(sp - 0.5) + 0.5;
  vec2 f = sp - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (t1 - 1.0) / srcSize, t3 = (t1 + 2.0) / srcSize, t12 = (t1 + w2 / w12) / srcSize;
  vec4 r = tap(vec2(t0.x, t0.y)) * w0.x * w0.y + tap(vec2(t12.x, t0.y)) * w12.x * w0.y + tap(vec2(t3.x, t0.y)) * w3.x * w0.y
         + tap(vec2(t0.x, t12.y)) * w0.x * w12.y + tap(vec2(t12.x, t12.y)) * w12.x * w12.y + tap(vec2(t3.x, t12.y)) * w3.x * w12.y
         + tap(vec2(t0.x, t3.y)) * w0.x * w3.y + tap(vec2(t12.x, t3.y)) * w12.x * w3.y + tap(vec2(t3.x, t3.y)) * w3.x * w3.y;
  return max(r, vec4(0.0));
}
void main() {
  vec4 c = cr(vUv);
  if (sharpen > 0.0) {
    vec4 b = (cr(vUv + vec2(dstTexel.x, 0.0)) + cr(vUv - vec2(dstTexel.x, 0.0)) + cr(vUv + vec2(0.0, dstTexel.y)) + cr(vUv - vec2(0.0, dstTexel.y))) * 0.25;
    vec3 s = c.rgb + (c.rgb - b.rgb) * sharpen * 1.6;
    c.rgb = clamp(s, vec3(0.0), vec3(c.a));
  }
  vec3 rgb = c.a > 1e-4 ? c.rgb / c.a : vec3(0.0);
  gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), clamp(c.a, 0.0, 1.0));
}`;
let quad = null;
function getQuad() {
  if (quad) return quad;
  const mat = new THREE.ShaderMaterial({
    uniforms: { src: { value: null }, srcSize: { value: new THREE.Vector2() }, dstTexel: { value: new THREE.Vector2() }, sharpen: { value: 0 } },
    vertexShader: VS, fragmentShader: FS, depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); mesh.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(mesh);
  quad = { mat, scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
  return quad;
}

// image/canvas -> upscaled canvas (or null if not possible). repeat: tiling texture (wrap at the edges)
export function upscaleImage(img, { scale = 2, sharpen = TQ.sharpen, repeat = true, maxOut = 2048 } = {}) {
  if (!R || !img || !img.width) return null;
  const W = Math.min(maxOut, Math.round(img.width * scale)), H = Math.min(maxOut, Math.round(img.height * scale));
  if (W <= img.width && H <= img.height) return null;
  const q = getQuad();
  const src = new THREE.Texture(img);
  src.colorSpace = THREE.NoColorSpace; src.generateMipmaps = false; src.minFilter = THREE.LinearFilter; src.magFilter = THREE.LinearFilter;
  src.wrapS = src.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  src.needsUpdate = true;
  const rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: false, type: THREE.UnsignedByteType, generateMipmaps: false });
  const u = q.mat.uniforms;
  u.src.value = src; u.srcSize.value.set(img.width, img.height); u.dstTexel.value.set(1 / W, 1 / H); u.sharpen.value = sharpen;
  const prevRT = R.getRenderTarget(), prevTM = R.toneMapping, prevAuto = R.autoClear;
  let out = null;
  try {
    R.toneMapping = THREE.NoToneMapping; R.autoClear = true;
    R.setRenderTarget(rt); R.render(q.scene, q.cam);
    const buf = new Uint8Array(W * H * 4);
    R.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    // GL rows are bottom-up; the canvas wants top-down (the texture keeps flipY like a normal image)
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(W, H); const row = W * 4;
    for (let y = 0; y < H; y++) id.data.set(buf.subarray((H - 1 - y) * row, (H - y) * row), y * row);
    ctx.putImageData(id, 0, 0);
    out = cv;
  } catch (e) { console.warn('upscale', e); out = null; }
  finally { R.setRenderTarget(prevRT); R.toneMapping = prevTM; R.autoClear = prevAuto; rt.dispose(); src.dispose(); }
  return out;
}

// textures up to this size are upscaled (bigger ones are sharp enough)
export const UPSCALE_MAX_SRC = 512;
export function wantUpscale(img) { return TQ.up >= 2 && img && img.width && Math.max(img.width, img.height) <= UPSCALE_MAX_SRC && img.width * img.height > 64; }

// ---------------------------------------------------------------- detail grain for magnified textures
// Close up, a 256 px texture on a 5 m wall is magnified 4-8x and looks like soap. A fine tiling noise is blended in
// only where a texel covers more than one screen pixel, so near surfaces get crisp grain and distant ones stay clean.
export const DETAIL_U = { value: 0 };
let detailTex = null;
function makeDetailTex() {
  const N = 256, d = new Uint8Array(N * N * 4);
  const rnd = (x, y, s) => { let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const val = (x, y, cell, s) => {
    const gx = x / cell, gy = y / cell, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0, n = N / cell;
    const c = (a, b) => rnd(((a % n) + n) % n, ((b % n) + n) % n, s);
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (c(x0, y0) * (1 - sx) + c(x0 + 1, y0) * sx) * (1 - sy) + (c(x0, y0 + 1) * (1 - sx) + c(x0 + 1, y0 + 1) * sx) * sy;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = val(x, y, 2, 1) * 0.45 + val(x, y, 4, 2) * 0.3 + val(x, y, 8, 3) * 0.17 + val(x, y, 16, 4) * 0.08;
    const i = (y * N + x) * 4; d[i] = d[i + 1] = d[i + 2] = Math.max(0, Math.min(255, Math.round(v * 255))); d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4; t.needsUpdate = true;
  return t;
}
export function withDetail(m) {
  if (!m || !m.map) return m;
  detailTex = detailTex || makeDetailTex();
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(m, sh, r);
    sh.uniforms.tDetail = { value: detailTex }; sh.uniforms.uDetail = DETAIL_U;
    sh.fragmentShader = 'uniform sampler2D tDetail;\nuniform float uDetail;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
    {
      vec2 tsz = vec2(textureSize(map, 0));
      vec2 tuv = vMapUv * tsz;
      vec2 fw = fwidth(tuv);
      float mag = clamp(1.6 - max(fw.x, fw.y) * 1.6, 0.0, 1.0);
      if (uDetail > 0.0 && mag > 0.0) {
        float dn = texture2D(tDetail, tuv / 40.0).r + texture2D(tDetail, tuv / 13.0 + 0.37).r * 0.5 - 0.75;
        diffuseColor.rgb *= 1.0 + dn * uDetail * 0.42 * mag;
      }
    }
#endif`);
  };
  const prevKey = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : () => '';
  m.customProgramCacheKey = () => prevKey() + '|detail';
  return m;
}
