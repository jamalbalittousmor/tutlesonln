// Tank skin = paint (colormap) tiled at native texel scale, combined with the part's lightmap (hard-light) and
// the details layer on top — the way the 2011 client composed tank textures.
// v3 "modern" style (lit graphics): baked highlights are toned down (the sun lights the tank for real), the baked
// occlusion stays; a normal map and a roughness map are derived from the lightmap/details so the light picks up
// panels, rivets and edges; everything is upscaled on the GPU (bicubic + sharpening) instead of being magnified blurry.
import * as THREE from 'three';
import { getImage, tryImage } from '../core/assets.js';
import { TQ, upscaleImage } from './texquality.js';

const skinCache = new Map();
// v9: pbr = classic (flat, like 2011) | limited (normal map only, cheaper) | full (normal + roughness maps)
export const SKIN = { style: 'modern', lit: true, pbr: 'full' };
export function setSkinStyle(o) { Object.assign(SKIN, o); }
export function setSkinAnisotropy() { /* v2 API: anisotropy now comes from texquality (TQ.aniso) */ }

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function makeTex(cv, srgb = true) {
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = TQ.aniso;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function composeSkin(lightmap, details, paintFile, opts = {}) {
  const modern = SKIN.lit && SKIN.style !== 'classic';
  const up = TQ.up >= 2 ? 1 : 0;
  const key = [lightmap, details, paintFile, modern ? 'm' : 'c', up].join('|');
  if (skinCache.has(key)) return skinCache.get(key);
  const p = (async () => {
    const [lm, det, paint] = await Promise.all([getImage('tanks/' + lightmap), tryImage(details ? 'tanks/' + details : null), tryImage(paintFile)]);
    const W = lm.width, H = lm.height;
    const cv = canvas(W, H);
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const detailsOpaque = details && /\.jpe?g$/i.test(details);
    if (detailsOpaque && det) ctx.drawImage(det, 0, 0, W, H); // special skins (pumpkin/snowman): details = the colour texture
    else if (paint) { ctx.fillStyle = ctx.createPattern(paint, 'repeat'); ctx.fillRect(0, 0, W, H); }
    else { ctx.fillStyle = '#6a7f3a'; ctx.fillRect(0, 0, W, H); }
    // lightmap pixels (also the source of the height field)
    const lc = canvas(W, H), lx = lc.getContext('2d', { willReadFrequently: true });
    lx.drawImage(lm, 0, 0, W, H);
    const lid = lx.getImageData(0, 0, W, H), L = lid.data;
    const lum = new Float32Array(W * H);
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) lum[j] = (L[i] * 0.299 + L[i + 1] * 0.587 + L[i + 2] * 0.114) / 255;
    if (modern) {
      // keep the baked occlusion (darkening) almost fully, soften the baked highlights (the sun adds them now)
      for (let i = 0; i < L.length; i += 4) for (let k = 0; k < 3; k++) {
        const v = L[i + k] / 255;
        L[i + k] = Math.round(255 * (v < 0.5 ? 0.5 - (0.5 - v) * 0.92 : 0.5 + (v - 0.5) * 0.5));
      }
      lx.putImageData(lid, 0, 0);
    }
    ctx.globalCompositeOperation = 'hard-light';
    ctx.drawImage(lc, 0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
    let detA = null;
    if (det && !detailsOpaque) {
      ctx.drawImage(det, 0, 0, W, H);
      if (modern) { const dc = canvas(W, H), dx = dc.getContext('2d', { willReadFrequently: true }); dx.drawImage(det, 0, 0, W, H); const d = dx.getImageData(0, 0, W, H).data; detA = new Float32Array(W * H); for (let j = 0; j < detA.length; j++) detA[j] = d[j * 4 + 3] / 255; }
    }
    const scale = up ? (Math.max(W, H) <= 280 ? 4 : 2) : 1;
    const upc = (c, sharpen) => (scale > 1 ? upscaleImage(c, { scale, sharpen, repeat: false, maxOut: 2048 }) : null) || c;
    const tex = makeTex(upc(cv, TQ.sharpen));
    if (modern) {
      // height = smoothed lightmap luminance (+ a little from the details edges)
      const h = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = Math.min(W - 1, Math.max(0, x + dx)), yy = Math.min(H - 1, Math.max(0, y + dy)); s += lum[yy * W + xx]; n++; }
        h[y * W + x] = s / n + (detA ? detA[y * W + x] * 0.15 : 0);
      }
      const nc = canvas(W, H), nx = nc.getContext('2d'); const nid = nx.createImageData(W, H), N = nid.data;
      const rc = canvas(W, H), rx = rc.getContext('2d'); const rid = rx.createImageData(W, H), Rr = rid.data;
      const k = 2.2 * (W / 256);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const xl = Math.max(0, x - 1), xr = Math.min(W - 1, x + 1), yu = Math.max(0, y - 1), yd = Math.min(H - 1, y + 1);
        const gx = (h[y * W + xr] - h[y * W + xl]) * k, gy = (h[yd * W + x] - h[yu * W + x]) * k;
        let vx = -gx, vy = gy, vz = 1; const l = Math.hypot(vx, vy, vz); vx /= l; vy /= l; vz /= l;
        const i = (y * W + x) * 4;
        N[i] = Math.round((vx * 0.5 + 0.5) * 255); N[i + 1] = Math.round((vy * 0.5 + 0.5) * 255); N[i + 2] = Math.round((vz * 0.5 + 0.5) * 255); N[i + 3] = 255;
        // roughness (green channel): crevices and details rougher, open painted panels a bit smoother
        const lu = lum[y * W + x], da = detA ? detA[y * W + x] : 0;
        // Keep every painted panel fairly rough: the old 0.72 floor produced a mirror-like
        // grazing highlight on the long top edge, which read as a white cardboard stripe.
        const r = Math.min(0.99, Math.max(0.88, 0.92 + (0.5 - lu) * 0.1 + da * 0.04));
        Rr[i] = Rr[i + 1] = Rr[i + 2] = Math.round(r * 255); Rr[i + 3] = 255;
      }
      nx.putImageData(nid, 0, 0); rx.putImageData(rid, 0, 0);
      tex.userData.normalMap = makeTex(upc(nc, 0), false);
      tex.userData.roughnessMap = makeTex(upc(rc, 0), false);
    }
    return tex;
  })();
  skinCache.set(key, p);
  p.catch(() => { if (skinCache.get(key) === p) skinCache.delete(key); });
  return p;
}

// quality: renderer qName ('classic' = unlit 2011 look, 'lit' = lit graphics)
function paintedMaterial(options) {
  const m = new THREE.MeshStandardMaterial(options);
  // T-062, stage-3: only the specular lobes change; keep the existing painted
  // diffuse/lightmap/normal/roughness. A separate uniform also permits paired QA.
  const strength = m.userData.paintSpecularStrength = { value: 0.25 };
  m.onBeforeCompile = shader => {
    shader.uniforms.paintSpecularStrength = strength;
    shader.fragmentShader = 'uniform float paintSpecularStrength;\n' + shader.fragmentShader.replace(
      '#include <aomap_fragment>', `#include <aomap_fragment>
      reflectedLight.directSpecular *= paintSpecularStrength;
      reflectedLight.indirectSpecular *= paintSpecularStrength;`);
  };
  return m;
}
export function tankMaterial(tex, quality) {
  if (quality === 'classic' || !SKIN.lit) return new THREE.MeshBasicMaterial({ map: tex });
  const nm = tex.userData.normalMap, rm = tex.userData.roughnessMap;
  const mode = SKIN.pbr || 'full';
  // T-059: the old 0.4–0.5 environment term produced a wide white sheen on flat hulls.
  // Keep a faint sky response for shape, but let the paint read as painted steel, not foil.
  if (SKIN.style === 'classic' || mode === 'classic' || !nm) return paintedMaterial({ map: tex, roughness: 0.9, metalness: 0.0, envMapIntensity: 0.12 });
  if (mode === 'limited') return paintedMaterial({ map: tex, normalMap: nm, normalScale: new THREE.Vector2(0.7, -0.7), roughness: 0.9, metalness: 0.01, envMapIntensity: 0.14 });
  return paintedMaterial({
    map: tex, normalMap: nm, normalScale: new THREE.Vector2(0.45, -0.45), roughnessMap: rm, roughness: 1.0,
    metalness: 0.008, envMapIntensity: 0.12,
  });
}

export function clearSkins() {
  for (const p of skinCache.values()) p.then(t => { t.dispose(); t.userData.normalMap?.dispose(); t.userData.roughnessMap?.dispose(); }).catch(() => {});
  skinCache.clear();
}
