// Navigation graph built from the original collision geometry: multi-layer walkable grid (bridges, tunnels),
// edges validated by ray casts, A* with wall-proximity cost, path smoothing.
import * as THREE from 'three';

const DOWN3 = new THREE.Vector3(0, -1, 0);

class Heap {
  constructor() { this.k = []; this.v = []; }
  push(key, val) { const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val); while (i > 0) { const p = (i - 1) >> 1; if (v[p] <= v[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; } }
  pop() {
    const k = this.k, v = this.v; const top = k[0]; const lk = k.pop(), lv = v.pop();
    if (k.length) { k[0] = lk; v[0] = lv; let i = 0; const n = k.length; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < n && v[l] < v[m]) m = l; if (r < n && v[r] < v[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m; } }
    return top;
  }
  get size() { return this.k.length; }
}

export class NavGrid {
  constructor() { this.ready = false; }
  async build(physics, bounds, spawns, onProgress = () => {}) {
    const t0 = performance.now();
    const w = bounds.max.x - bounds.min.x, d = bounds.max.z - bounds.min.z;
    const cell = w * d > 50000 ? 2.5 : 2.0;
    this.cell = cell;
    this.ox = bounds.min.x; this.oz = bounds.min.z;
    this.nx = Math.max(1, Math.ceil(w / cell)); this.nz = Math.max(1, Math.ceil(d / cell));
    const top = bounds.max.y + 5, depth = bounds.max.y - bounds.min.y + 20;
    const px = [], py = [], pz = [];
    const cellNodes = new Map(); // cell index -> [node ids]
    const o = new THREE.Vector3(), dn = new THREE.Vector3(0, -1, 0), up = new THREE.Vector3(0, 1, 0);
    let lastYield = performance.now();
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < this.nx; ix++) {
        const x = this.ox + (ix + 0.5) * cell, z = this.oz + (iz + 0.5) * cell;
        let y = top, guard = 0;
        while (guard++ < 6) {
          o.set(x, y, z);
          const h = physics.cast(o, dn, y - (top - depth), { staticOnly: true, solid: false });
          if (!h) break;
          const hy = h.point.y;
          if (h.normal.y > 0.72) {
            // clearance above the floor (tank height)
            o.set(x, hy + 0.25, z);
            const c = physics.cast(o, up, 1.9, { staticOnly: true, solid: false });
            if (!c) {
              const id = px.length; px.push(x); py.push(hy); pz.push(z);
              const ci = iz * this.nx + ix; let l = cellNodes.get(ci); if (!l) cellNodes.set(ci, l = []); l.push(id);
            }
          }
          y = hy - 0.08;
        }
      }
      if (performance.now() - lastYield > 30) { onProgress(0.45 * iz / this.nz); await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); }
    }
    const n = px.length;
    this.px = Float32Array.from(px); this.py = Float32Array.from(py); this.pz = Float32Array.from(pz);
    this.cellNodes = cellNodes; this.n = n;
    // edges (8-neighbourhood, validated)
    const adj = Array.from({ length: n }, () => []);
    const dirs = [[1, 0], [0, 1], [1, 1], [-1, 1]];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), dv = new THREE.Vector3();
    const maxStep = cell * 0.75;
    let done = 0;
    for (const [ci, ids] of cellNodes) {
      const ix = ci % this.nx, iz = (ci / this.nx) | 0;
      for (const [dx, dz] of dirs) {
        const jx = ix + dx, jz = iz + dz; if (jx < 0 || jz < 0 || jx >= this.nx || jz >= this.nz) continue;
        const other = cellNodes.get(jz * this.nx + jx); if (!other) continue;
        for (const i of ids) for (const j of other) {
          const dy = this.py[j] - this.py[i];
          if (Math.abs(dy) > maxStep * (dx && dz ? 1.41 : 1)) continue;
          a.set(this.px[i], this.py[i] + 0.7, this.pz[i]); b.set(this.px[j], this.py[j] + 0.7, this.pz[j]);
          dv.subVectors(b, a); const L = dv.length(); dv.divideScalar(L);
          if (physics.cast(a, dv, L, { staticOnly: true, solid: false })) continue;
          // floor under the middle (no holes)
          a.set((this.px[i] + this.px[j]) / 2, Math.max(this.py[i], this.py[j]) + 0.6, (this.pz[i] + this.pz[j]) / 2);
          const f = physics.cast(a, dn, 1.4 + Math.abs(dy), { staticOnly: true, solid: false });
          if (!f || f.normal.y < 0.6) continue;
          const len = Math.hypot(this.px[j] - this.px[i], dy, this.pz[j] - this.pz[i]);
          adj[i].push(j, len); adj[j].push(i, len);
        }
      }
      if (++done % 400 === 0 && performance.now() - lastYield > 30) { onProgress(0.45 + 0.45 * done / cellNodes.size); await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); }
    }
    // keep the component(s) reachable from spawn points
    const keep = new Uint8Array(n);
    const stack = [];
    for (const s of spawns) { const id = this._nearestRaw(s.pos, cellNodes); if (id >= 0 && !keep[id]) { keep[id] = 1; stack.push(id); } }
    while (stack.length) { const i = stack.pop(); const e = adj[i]; for (let k = 0; k < e.length; k += 2) { const j = e[k]; if (!keep[j]) { keep[j] = 1; stack.push(j); } } }
    if (!stack.length && !keep.some(Boolean)) keep.fill(1);
    this.keep = keep;
    // CSR + wall proximity cost (nodes with missing neighbours are near walls/edges)
    const off = new Int32Array(n + 1); let m = 0;
    for (let i = 0; i < n; i++) { off[i] = m; if (keep[i]) m += adj[i].length / 2; }
    off[n] = m;
    const to = new Int32Array(m), w8 = new Float32Array(m), cost = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue; const e = adj[i]; let k = off[i];
      for (let q = 0; q < e.length; q += 2) { to[k] = e[q]; w8[k] = e[q + 1]; k++; }
      const deg = e.length / 2; cost[i] = 1 + Math.max(0, 8 - deg) * 0.22;
    }
    // v4: real clearance — 8 horizontal probes per node; nodes closer than ~2.3 m to a wall/prop get expensive, so paths
    // keep the whole hull (half-width up to 1.85 m) off corners instead of only the centre line
    const clr = new Float32Array(n).fill(9), PR = 2.6;
    const dirs8 = []; for (let k = 0; k < 8; k++) { const an = k * Math.PI / 4; dirs8.push(new THREE.Vector3(Math.cos(an), 0, Math.sin(an))); }
    done = 0;
    for (let i = 0; i < n; i++) {
      if (!keep[i]) continue; let mn = PR;
      for (const hgt of [0.55, 1.3]) {
        a.set(this.px[i], this.py[i] + hgt, this.pz[i]);
        for (const d8 of dirs8) { const h = physics.cast(a, d8, mn, { staticOnly: true, solid: false }); if (h && h.dist < mn) mn = h.dist; }
      }
      clr[i] = mn;
      if (mn < 2.3) cost[i] *= 1 + (2.3 - mn) * 1.1;
      if (++done % 2000 === 0 && performance.now() - lastYield > 30) { onProgress(0.9 + 0.08 * i / n); await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); }
    }
    this.clr = clr;
    // blur the wall cost one ring so bots keep some distance from walls
    const cost2 = cost.slice();
    for (let i = 0; i < n; i++) { if (!keep[i]) continue; let mx = cost[i]; for (let k = off[i]; k < off[i + 1]; k++) mx = Math.max(mx, cost[to[k]] * 0.85); cost2[i] = mx; }
    this.off = off; this.to = to; this.w = w8; this.cost = cost2; this.pen = new Float32Array(n);
    this.kept = []; for (let i = 0; i < n; i++) if (keep[i]) this.kept.push(i);
    this.ready = this.kept.length > 0;
    this.buildMs = Math.round(performance.now() - t0);
    onProgress(1);
    return this;
  }
  _nearestRaw(p, cellNodes) {
    const ix = Math.floor((p.x - this.ox) / this.cell), iz = Math.floor((p.z - this.oz) / this.cell);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= 3 && best < 0; r++) for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const l = cellNodes.get((iz + dz) * this.nx + (ix + dx)); if (!l || ix + dx < 0 || ix + dx >= this.nx) continue;
      for (const id of l) { if (this.keep && !this.keep[id]) continue; const d = (this.px[id] - p.x) ** 2 + ((this.py[id] - p.y) * 3) ** 2 + (this.pz[id] - p.z) ** 2; if (d < bd) { bd = d; best = id; } }
    }
    return best;
  }
  nearest(p) { return this._nearestRaw(p, this.cellNodes); }
  pos(i, out = new THREE.Vector3()) { return out.set(this.px[i], this.py[i], this.pz[i]); }
  randomNode() { return this.kept[(Math.random() * this.kept.length) | 0]; }
  nodeNear(p, radius) {
    // random node within radius of p
    for (let k = 0; k < 12; k++) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * radius; const id = this.nearest({ x: p.x + Math.cos(a) * r, y: p.y, z: p.z + Math.sin(a) * r }); if (id >= 0) return id; }
    return this.nearest(p);
  }
  // v4: spots where bots got stuck repeatedly become expensive for every bot (capped)
  penalize(p, r = 4, amount = 3) {
    if (!this.pen) return;
    const r2 = r * r;
    for (let i = 0; i < this.n; i++) {
      const dx = this.px[i] - p.x, dz = this.pz[i] - p.z, dy = this.py[i] - p.y;
      if (dx * dx + dz * dz < r2 && Math.abs(dy) < 3) this.pen[i] = Math.min(8, this.pen[i] + amount * (1 - Math.sqrt(dx * dx + dz * dz) / r * 0.5));
    }
  }
  // A*; returns array of node ids or null
  path(a, b, maxIter = 20000) {
    if (a < 0 || b < 0) return null; if (a === b) return [a];
    const n = this.n; const g = this._g || (this._g = new Float32Array(n)); const from = this._f || (this._f = new Int32Array(n)); const mark = this._m || (this._m = new Uint32Array(n));
    this._gen = (this._gen || 0) + 1; const gen = this._gen;
    const heap = new Heap(); const bx = this.px[b], by = this.py[b], bz = this.pz[b];
    g[a] = 0; from[a] = -1; mark[a] = gen; heap.push(a, 0);
    const closed = this._c || (this._c = new Uint32Array(n));
    let it = 0;
    while (heap.size && it++ < maxIter) {
      const i = heap.pop();
      if (i === b) break;
      if (closed[i] === gen) continue; closed[i] = gen;
      for (let k = this.off[i]; k < this.off[i + 1]; k++) {
        const j = this.to[k]; const ng = g[i] + this.w[k] * this.cost[j] * (1 + this.pen[j]);
        if (mark[j] !== gen || ng < g[j]) {
          mark[j] = gen; g[j] = ng; from[j] = i;
          const h = Math.hypot(this.px[j] - bx, this.py[j] - by, this.pz[j] - bz);
          heap.push(j, ng + h * 1.05);
        }
      }
    }
    if (mark[b] !== gen) return null;
    const out = []; for (let i = b; i !== -1; i = from[i]) { out.push(i); if (out.length > 5000) break; }
    return out.reverse();
  }
  // string-pull: drop intermediate nodes when a straight drive is clear
  smooth(ids, physics) {
    if (!ids || ids.length < 3) return ids ? ids.map(i => this.pos(i)) : [];
    const out = [this.pos(ids[0])]; let i = 0;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
    while (i < ids.length - 1) {
      let best = i + 1;
      for (let j = Math.min(ids.length - 1, i + 10); j > i + 1; j--) {
        if (Math.abs(this.py[ids[j]] - this.py[ids[i]]) > 1.2) continue;
        a.set(this.px[ids[i]], this.py[ids[i]] + 0.8, this.pz[ids[i]]); b.set(this.px[ids[j]], this.py[ids[j]] + 0.8, this.pz[ids[j]]);
        d.subVectors(b, a); const L = d.length(); d.divideScalar(L);
        if (physics.cast(a, d, L, { staticOnly: true, solid: false })) continue;
        // the corridor must be clear for the whole hull width, not only the centre line
        const sx = -d.z, sz = d.x, sl = Math.hypot(sx, sz) || 1; let wide = true;
        for (const off of [-1.75, 1.75]) {
          const a2 = new THREE.Vector3(a.x + sx / sl * off, a.y, a.z + sz / sl * off);
          if (physics.cast(a2, d, L, { staticOnly: true, solid: false })) { wide = false; break; }
        }
        if (!wide) continue;
        // floor must exist under the straight segment (no shortcuts over holes / off ledges)
        let ok = true;
        for (let s = 1; s <= 3 && ok; s++) {
          const f = s / 4; const y0 = this.py[ids[i]] + (this.py[ids[j]] - this.py[ids[i]]) * f;
          b.set(this.px[ids[i]] + (this.px[ids[j]] - this.px[ids[i]]) * f, y0 + 0.8, this.pz[ids[i]] + (this.pz[ids[j]] - this.pz[ids[i]]) * f);
          const h = physics.cast(b, DOWN3, 2.2, { staticOnly: true, solid: false });
          if (!h || h.normal.y < 0.65) ok = false;
        }
        if (ok) { best = j; break; }
      }
      out.push(this.pos(ids[best])); i = best;
    }
    return out;
  }
}
