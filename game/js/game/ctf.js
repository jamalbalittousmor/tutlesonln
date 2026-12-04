// Capture the flag: original banner sprites (fx/base/red_flag.png, blue_flag.png), base markers, carry/drop/return rules.
import * as THREE from 'three';
import { getTexture, getImage } from '../core/assets.js';
import { audio } from '../core/audio.js';

const OTHER = { red: 'blue', blue: 'red' };
const RU = { red: 'красных', blue: 'синих' };

function flagMaterial(team) {
  const tex = getTexture('fx/base/' + team + '_flag.png', { repeat: false });
  const m = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.4, side: THREE.DoubleSide, fog: false });
  // cylindrical billboard (like the map sprites)
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
      vec4 wp0 = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
      float sx = length(modelMatrix[0].xyz); float sy = length(modelMatrix[1].xyz);
      vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      camR = normalize(vec3(camR.x, 0.0, camR.z) + vec3(1e-5, 0.0, 0.0));
      vec3 wpos = wp0.xyz + camR * transformed.x * sx + vec3(0.0, 1.0, 0.0) * transformed.y * sy;
      vec4 mvPosition = viewMatrix * vec4(wpos, 1.0);
      gl_Position = projectionMatrix * mvPosition;`);
  };
  m.customProgramCacheKey = () => 'flagbb';
  return m;
}

export class Flags {
  constructor(battle) {
    this.b = battle; this.f = {};
  }
  async init() {
    const b = this.b; const fl = b.map.flags;
    for (const team of ['red', 'blue']) {
      const base = fl[team].clone();
      const h = b.physics.cast(base.clone().add(new THREE.Vector3(0, 2, 0)), new THREE.Vector3(0, -1, 0), 10, { staticOnly: true });
      if (h) base.y = h.point.y;
      const im = await getImage('fx/base/' + team + '_flag.png').catch(() => null);
      const aspect = im ? im.width / im.height : 200 / 350;
      const H = 3.4, W = H * aspect;
      const geo = new THREE.PlaneGeometry(1, 1); geo.translate(0, 0.5, 0);
      const mesh = new THREE.Mesh(geo, flagMaterial(team)); mesh.scale.set(W, H, 1); mesh.renderOrder = 5;
      // base marker: glowing ring on the ground
      const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.0, 32), new THREE.MeshBasicMaterial({ color: team === 'red' ? 0xff3020 : 0x3080ff, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2; ring.position.copy(base); ring.position.y += 0.06;
      b.scene.add(mesh, ring);
      this.f[team] = { team, base, pos: base.clone(), state: 'base', carrier: null, dropT: 0, mesh, ring, lockTank: null, lockUntil: 0 };
      mesh.position.copy(base);
    }
  }
  flagOf(team) { return this.f[team]; }
  carriedBy(t) { for (const k in this.f) if (this.f[k].carrier === t) return this.f[k]; return null; }
  reset() { for (const k in this.f) { const f = this.f[k]; f.state = 'base'; f.carrier = null; f.pos.copy(f.base); f.mesh.position.copy(f.base); } }
  update(dt) {
    const b = this.b;
    for (const team of ['red', 'blue']) {
      const f = this.f[team];
      if (f.state === 'carried') {
        const t = f.carrier;
        if (!t || !t.alive) { this.drop(f, t ? t.root.position : f.pos); continue; }
        const m = t.turretPart.flagMount.clone(); t.turretPivot.localToWorld(m);
        f.pos.copy(m); f.mesh.position.copy(m);
      } else {
        if (f.state === 'dropped') { f.dropT += dt; if (f.dropT > 45) this.returnFlag(f, null); }
        f.mesh.position.copy(f.pos);
      }
      f.ring.material.opacity = 0.4 + 0.2 * Math.sin(b.time * 3);
    }
    if (b.state !== 'play') return;
    // touches
    for (const t of b.tanks) {
      if (!t.alive || t.ghost > 0 || !t.team) continue;
      const pos = t.root.position;
      for (const team of ['red', 'blue']) {
        const f = this.f[team];
        if (f.state === 'carried') continue;
        const dx = pos.x - f.pos.x, dz = pos.z - f.pos.z, dy = pos.y - f.pos.y;
        if (dx * dx + dz * dz > 2.6 * 2.6 || Math.abs(dy) > 3) continue;
        if (t.team !== team) {
          if (f.lockTank === t && b.time < f.lockUntil) continue;
          this.take(f, t);
        } else if (f.state === 'dropped') this.returnFlag(f, t);
        else if (f.state === 'base') {
          const enemyFlag = this.f[OTHER[team]];
          if (enemyFlag.carrier === t) this.capture(enemyFlag, t);
        }
      }
    }
  }
  take(f, t) {
    const b = this.b;
    f.state = 'carried'; f.carrier = t; f.dropT = 0;
    b.flagEvent('take', f.team, t);
  }
  drop(f, at, voluntary = false) {
    const b = this.b; const t = f.carrier;
    const p = at.clone(); p.y += 1.5;
    const h = b.physics.cast(p, new THREE.Vector3(0, -1, 0), 40, { staticOnly: true });
    f.pos.copy(h ? h.point : at);
    f.state = 'dropped'; f.carrier = null; f.dropT = 0;
    if (t) { f.lockTank = t; f.lockUntil = b.time + (voluntary ? 3 : 0); }
    b.flagEvent('lose', f.team, t);
  }
  returnFlag(f, t) {
    const b = this.b;
    f.state = 'base'; f.carrier = null; f.pos.copy(f.base); f.dropT = 0;
    b.flagEvent('return', f.team, t);
  }
  capture(f, t) {
    const b = this.b;
    f.state = 'base'; f.carrier = null; f.pos.copy(f.base);
    b.flagEvent('capture', f.team, t);
  }
  dropBy(t) { const f = this.carriedBy(t); if (f) this.drop(f, t.root.position, true); }
  dispose() { for (const k in this.f) { this.b.scene.remove(this.f[k].mesh, this.f[k].ring); } }
}
export { OTHER, RU };
