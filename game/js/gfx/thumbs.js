// Item pictures for the garage: hulls / turrets rendered from the original models (factory green paint, 3/4 view,
// transparent background), parachute boxes for supplies. Rendered once into an offscreen target and cached as data URLs.
import * as THREE from 'three';
import { buildTankModel, disposeModel } from './hangar.js';
import { loadBox } from '../game/bonuses.js';
import { getTexture } from '../core/assets.js';

const BOX_TEX = { medkit: 'medkit.jpg', da: 'da.jpg', dd: 'dd.jpg', nitro: 'ds.jpg' };

export class Thumbs {
  constructor(renderer, man) {
    this.r = renderer; this.man = man;
    this.cache = new Map(); this.jobs = []; this.busy = false;
    const s = this.scene = new THREE.Scene();
    s.add(new THREE.HemisphereLight(0xe8eef8, 0x3a3830, 1.25));
    const key = new THREE.DirectionalLight(0xfff6e6, 2.1); key.position.set(-5, 9, -7); s.add(key);
    const fill = new THREE.DirectionalLight(0xcfe0ff, 0.6); fill.position.set(7, 3, -2); s.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.9); rim.position.set(2, 5, 9); s.add(rim);
    this.cam = new THREE.PerspectiveCamera(26, 1, 0.05, 500);
  }
  // promise of a data URL; jobs run one after another on the shared renderer (urgent ones first)
  get(key, w, h, make, urgent = false) {
    const k = key + '@' + w + 'x' + h;
    let e = this.cache.get(k);
    if (!e) {
      let res; const p = new Promise(r => { res = r; });
      e = { p, job: { w, h, make, res, key } }; this.cache.set(k, e);
      if (urgent) this.jobs.unshift(e.job); else this.jobs.push(e.job);
      this.pump();
    } else if (urgent && e.job) { const i = this.jobs.indexOf(e.job); if (i > 0) { this.jobs.splice(i, 1); this.jobs.unshift(e.job); } }
    return e.p;
  }
  // paused while the garage is hidden: the battle gets the whole GPU
  setPaused(p) { this.paused = !!p; if (!p) this.pump(); }
  async pump() {
    if (this.busy || this.paused) return; this.busy = true;
    while (this.jobs.length && !this.paused) {
      const j = this.jobs.shift();
      let url = null;
      try { url = await this._job(j.w, j.h, j.make); } catch (err) { console.warn('thumb', j.key, err); }
      const e = this.cache.get(j.key + '@' + j.w + 'x' + j.h); if (e) e.job = null;
      j.res(url);
      await new Promise(r => setTimeout(r, 0));
    }
    if (!this.jobs.length && this._pending) { const d = this._pending; this._pending = null; d(); }
    this.busy = false;
  }
  hull(id, mod, w, h, urgent) { return this.get('h:' + id + mod, w, h, () => this._tank({ hull: id, hullMod: mod, turret: 'smoky', turretMod: 0 }, { hull: true }), urgent); }
  turret(id, mod, w, h, urgent) {
    const special = !!this.man.specialTurrets.find(s => s.id === id);
    const L = special ? { hull: 'wasp', hullMod: 0, turret: 'smoky', turretMod: 0, skin: id } : { hull: 'wasp', hullMod: 0, turret: id, turretMod: mod };
    return this.get('t:' + id + mod, w, h, () => this._tank(L, { turret: true }), urgent);
  }
  supply(id, w, h, urgent) { return this.get('s:' + id, w, h, () => this._supply(id), urgent); }
  async _tank(L, parts) {
    const res = await buildTankModel(this.man, { paint: 'colormap', ...L }, 'high', parts);
    if (res.turret) res.turret.position.set(0, 0, 0);
    return { obj: res.group, dispose: () => disposeModel(res), view: parts.turret ? 'turret' : 'hull' };
  }
  async _supply(id) {
    const g = new THREE.Group();
    if (id === 'mine') {
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.14, 32), new THREE.MeshStandardMaterial({ color: 0x3a3d36, roughness: 0.45, metalness: 0.7 }));
      const top = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.06, 24), new THREE.MeshStandardMaterial({ color: 0x55594f, roughness: 0.4, metalness: 0.7 })); top.position.y = 0.09;
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 10), new THREE.MeshBasicMaterial({ color: 0xff3020 })); lamp.position.y = 0.14;
      g.add(body, top, lamp);
      return { obj: g, dispose: () => { body.geometry.dispose(); top.geometry.dispose(); lamp.geometry.dispose(); }, view: 'mine' };
    }
    const geo = await loadBox();
    const tex = getTexture('lib/bonus/' + BOX_TEX[id]);
    await tex.userData.ready;
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.05 }));
    g.add(m);
    return { obj: g, dispose: () => m.material.dispose(), view: 'box' };
  }
  async _job(w, h, make) {
    const { obj, dispose, view } = await make();
    const S = 2, W = w * S, H = h * S;
    this.scene.add(obj);
    // fit the bounding sphere; 3/4 view from the front-right (models face -Z)
    const box = new THREE.Box3().setFromObject(obj); const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const dir = view === 'mine' ? new THREE.Vector3(0.5, 0.9, 1).normalize() : view === 'box' ? new THREE.Vector3(0.9, 0.55, 1.1).normalize() : new THREE.Vector3(0.95, 0.62, -1.0).normalize();
    const cam = this.cam; cam.aspect = w / h;
    const rad = size.length() / 2;
    let d = rad / Math.sin(cam.fov * Math.PI / 360);
    // tighten the framing on the projected bounding box (elongated barrels waste a bounding sphere)
    const corners = []; for (let i = 0; i < 8; i++) corners.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    const margin = view === 'box' || view === 'mine' ? 0.78 : 0.9;
    for (let it = 0; it < 3; it++) {
      cam.position.copy(c).addScaledVector(dir, d); cam.lookAt(c); cam.near = d / 20; cam.far = d * 4; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
      let m = 0; const p = new THREE.Vector3();
      for (const k of corners) { p.copy(k).project(cam); m = Math.max(m, Math.abs(p.x), Math.abs(p.y)); }
      d *= m / margin;
    }
    cam.position.copy(c).addScaledVector(dir, d); cam.lookAt(c); cam.near = d / 20; cam.far = d * 4; cam.updateProjectionMatrix();
    const rt = new THREE.WebGLRenderTarget(W, H, { depthBuffer: true });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const r = this.r;
    const prevRT = r.getRenderTarget(), prevC = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha(), prevSh = r.shadowMap.enabled;
    r.shadowMap.enabled = false;
    r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(true, true, true);
    r.render(this.scene, cam);
    const buf = new Uint8Array(W * H * 4);
    r.readRenderTargetPixels(rt, 0, 0, W, H, buf);
    r.setRenderTarget(prevRT); r.setClearColor(prevC, prevA); r.shadowMap.enabled = prevSh;
    rt.dispose();
    this.scene.remove(obj);
    // v4: the previous picture's materials are freed only now — freeing them right away also deleted their shader
    // program, so every next picture compiled the very same shader again (≈1 compile per icon)
    const prev = this._pending; this._pending = dispose || null; prev && prev();
    // flip rows, then downsample 2x for clean edges
    const big = document.createElement('canvas'); big.width = W; big.height = H;
    const id = big.getContext('2d').createImageData(W, H); const row = W * 4;
    for (let y = 0; y < H; y++) id.data.set(buf.subarray((H - 1 - y) * row, (H - y) * row), y * row);
    big.getContext('2d').putImageData(id, 0, 0);
    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ctx = out.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(big, 0, 0, w, h);
    return out.toDataURL('image/png');
  }
}
