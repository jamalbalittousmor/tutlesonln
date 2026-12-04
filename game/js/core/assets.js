// Asset access for the imported originals (game/orig/...). All files are read relative to the page.
import * as THREE from 'three';
import { TQ, wantUpscale, upscaleImage } from '../gfx/texquality.js';

export const ORIG = 'orig/';
const cache = new Map();

// transient failures (a busy disk or the launcher under load) are retried; a failed entry leaves the cache,
// so the next battle tries again
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function fetchOk(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok && r.status !== 0) throw Object.assign(new Error('HTTP ' + r.status + ' ' + url), { http: true });
      return r;
    } catch (e) {
      if (e.http || i >= tries - 1) throw e;
      await sleep(150 * (i + 1) * (i + 1));
    }
  }
}
function cached(key, make) {
  if (!cache.has(key)) {
    const p = make(); cache.set(key, p);
    p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
  }
  return cache.get(key);
}
export function getJSON(path) { const url = ORIG + path; return cached(url, () => fetchOk(url).then(r => r.json())); }
export function getBuffer(path) { const url = ORIG + path; return cached(url, () => fetchOk(url).then(r => r.arrayBuffer())); }
function loadImage(url, tries = 3) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.decoding = 'async';
    im.onload = () => res(im);
    im.onerror = () => { if (tries > 1) sleep(150 * (4 - tries) * (4 - tries)).then(() => loadImage(url, tries - 1)).then(res, rej); else rej(new Error('image ' + url)); };
    im.src = url;
  });
}
export function getImage(path) { const url = ORIG + path; return cached('img:' + url, () => loadImage(url)); }
export function tryImage(path) { return path ? getImage(path).catch(() => null) : Promise.resolve(null); }

const texCache = new Map();
export function setMaxAnisotropy() { /* v2 API: anisotropy now comes from gfx/texquality.js (TQ.aniso) */ }
// cached texture of an original file; with "texture upscale" on, small textures are upscaled 2x on the GPU
export function getTexture(path, opts = {}) {
  const repeat = opts.repeat !== false;
  const up = opts.enhance !== false && TQ.up >= 2;
  const key = path + (opts.srgb === false ? ':lin' : '') + (repeat ? '' : ':clamp') + (up ? ':up' : '');
  if (!texCache.has(key)) {
    const tex = new THREE.Texture();
    tex.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.anisotropy = TQ.aniso;
    if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.userData.ready = getImage(path).then(im => {
      let src = im;
      if (up && wantUpscale(im)) { const c = upscaleImage(im, { repeat }); if (c) { src = c; tex.userData.upscaled = true; } }
      tex.image = src; tex.needsUpdate = true; return tex;
    }).catch(e => { console.warn(e.message); tex.userData.missing = true; return tex; });
    texCache.set(key, tex);
  }
  return texCache.get(key);
}
export function clearCaches() { cache.clear(); texCache.clear(); }
// v4: textures of map libraries are freed when a battle ends (GPU memory used to grow with every new map);
// shared ones (bonus boxes, effects, flags) stay. A map played again simply loads them from disk again.
export function releaseMapTextures() {
  let n = 0;
  for (const [k, tex] of [...texCache]) {
    if (!k.startsWith('lib/') || k.startsWith('lib/bonus/')) continue;
    tex.dispose(); texCache.delete(k); cache.delete('img:' + ORIG + k.split(':')[0]); n++;
  }
  return n;
}

let manifest = null;
export async function loadManifest() {
  try {
    const r = await fetch(ORIG + 'manifest.json', { cache: 'no-store' });
    if (!r.ok) return null;
    manifest = await r.json();
    return manifest;
  } catch (e) { return null; }
}
export const getManifest = () => manifest;
