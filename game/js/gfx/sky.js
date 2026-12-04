// Skybox from the original 6144x1024 strips: faces 0..3 = horizon panorama (turning right), 4 = top, 5 = bottom.
import * as THREE from 'three';
import { getImage } from '../core/assets.js';
import { Sky } from 'three/addons/objects/Sky.js';

const cache = new Map();
// ImageBitmaps cut straight from the strip and pre-flipped for GL (texture.flipY = false). Uploading large 2D-canvas
// textures broke the WebGL context on some software rasterizers (ANGLE over llvmpipe); bitmaps use the plain image path
async function faces(file) {
  if (cache.has(file)) return cache.get(file);
  const p = getImage(file).then(im => {
    const n = 6, fw = im.width / n, fh = im.height;
    const jobs = [];
    for (let i = 0; i < n; i++) jobs.push(createImageBitmap(im, i * fw, 0, fw, fh, { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
    return Promise.all(jobs);
  });
  cache.set(file, p);
  return p;
}

function analyse(cvs) {
  // sun azimuth = brightest column of the upper half of the side faces; horizon/zenith colours.
  const N = 64; let best = -1, bestI = 0; const horizon = [0, 0, 0], zenith = [0, 0, 0], ground = [0, 0, 0];
  const lum = [];
  for (let f = 0; f < 4; f++) {
    const c = document.createElement('canvas'); c.width = N; c.height = N;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.translate(0, N); x.scale(1, -1); x.drawImage(cvs[f], 0, 0, N, N); // the face bitmaps are stored upside down (GL order)
    const d = x.getImageData(0, 0, N, N).data;
    for (let col = 0; col < N; col++) {
      let s = 0;
      for (let row = Math.floor(N * 0.2); row < Math.floor(N * 0.5); row++) { const i = (row * N + col) * 4; s += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; }
      lum.push(s);
    }
    for (let col = 0; col < N; col++) {
      const i = (Math.floor(N * 0.47) * N + col) * 4; horizon[0] += d[i]; horizon[1] += d[i + 1]; horizon[2] += d[i + 2];
      const j = (Math.floor(N * 0.1) * N + col) * 4; zenith[0] += d[j]; zenith[1] += d[j + 1]; zenith[2] += d[j + 2];
      const k = (Math.floor(N * 0.85) * N + col) * 4; ground[0] += d[k]; ground[1] += d[k + 1]; ground[2] += d[k + 2];
    }
  }
  // smooth
  for (let i = 0; i < lum.length; i++) {
    let s = 0; for (let k = -6; k <= 6; k++) s += lum[(i + k + lum.length) % lum.length];
    if (s > best) { best = s; bestI = i; }
  }
  const cnt = 4 * N;
  const col = (a) => new THREE.Color(a[0] / cnt / 255, a[1] / cnt / 255, a[2] / cnt / 255);
  // column index -> azimuth. face f centre faces direction: 0:-Z, 1:+X, 2:+Z, 3:-X ; u from left to right (turning right)
  const t = (bestI + 0.5) / lum.length; // 0..1 around, starting at left edge of face 0
  const ang = (t * 4 - 0.5) * (Math.PI / 2); // 0 at face 0 centre, positive = turning right
  const dir = new THREE.Vector3(Math.sin(ang), 0, -Math.cos(ang));
  return { sunAzimuthDir: dir, horizon: col(horizon), zenith: col(zenith), ground: col(ground) };
}

// sun azimuth + horizon colours of a skybox without building it (procedural sky keeps the map's sun direction)
export async function skyInfo(file) { return analyse(await faces(file)); }

// v4: procedural sky (Preetham model) for the time-of-day presets; gain / grey (overcast) / tint / stars added
export function makeProcSky(size, L) {
  const sky = new Sky(); sky.scale.setScalar(size);
  const m = sky.material, p = L.procSky, u = m.uniforms;
  u.turbidity.value = p.turbidity; u.rayleigh.value = p.rayleigh; u.mieCoefficient.value = p.mie; u.mieDirectionalG.value = p.mieG;
  u.sunPosition.value.copy(L.procSun);
  u.skyGain = { value: p.gain }; u.skyStars = { value: p.stars }; u.skyGrey = { value: p.grey }; u.skyTint = { value: new THREE.Vector3(...p.tint) };
  m.fragmentShader = 'uniform float skyGain, skyStars, skyGrey; uniform vec3 skyTint;\n' + m.fragmentShader.replace('gl_FragColor = vec4( retColor, 1.0 );', `
      retColor *= skyGain * skyTint;
      retColor = mix(retColor, vec3(dot(retColor, vec3(0.2126, 0.7152, 0.0722))), skyGrey);
      retColor *= 1.0 - 0.45 * smoothstep(0.0, -0.3, direction.y);
      if (skyStars > 0.0) {
        vec3 sd = direction * 380.0; vec3 cell = floor(sd);
        float h = fract(sin(dot(cell, vec3(12.9898, 78.233, 45.164))) * 43758.5453);
        float st = step(0.9965, h) * smoothstep(0.5, 0.1, length(fract(sd) - 0.5)) * smoothstep(0.02, 0.25, direction.y);
        retColor += vec3(0.8, 0.88, 1.0) * st * (0.35 + 0.65 * fract(h * 97.0)) * skyStars;
      }
      gl_FragColor = vec4( retColor, 1.0 );`);
  m.depthTest = false; m.depthWrite = false; m.fog = false;
  sky.renderOrder = -1000; sky.frustumCulled = false;
  const g = new THREE.Group(); g.name = 'sky'; g.add(sky);
  return { group: g, procedural: true, sunAzimuthDir: new THREE.Vector3(L.dir.x, 0, L.dir.z).normalize(), horizon: L.horizon.clone(), zenith: L.zenith.clone(), ground: L.hemiGround.clone() };
}

export async function makeSky(file, size = 2400) {
  const cvs = await faces(file);
  const g = new THREE.Group(); g.name = 'sky';
  const D = size / 2;
  const mk = (i) => {
    const t = new THREE.Texture(cvs[i]); t.flipY = false; t.needsUpdate = true; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
    return new THREE.MeshBasicMaterial({ map: t, depthWrite: false, depthTest: false, fog: false, side: THREE.FrontSide, toneMapped: false });
  };
  const plane = (i, pos, lookDir, up) => {
    const geo = new THREE.PlaneGeometry(size * 1.002, size * 1.002);
    const m = new THREE.Mesh(geo, mk(i));
    m.position.copy(pos);
    // plane faces +Z by default; we want it to face the centre (normal = -lookDir) with given up
    const mtx = new THREE.Matrix4();
    const z = lookDir.clone().negate(); const x = new THREE.Vector3().crossVectors(up, z).normalize(); const y = new THREE.Vector3().crossVectors(z, x);
    mtx.makeBasis(x, y, z); m.quaternion.setFromRotationMatrix(mtx);
    m.renderOrder = -1000; m.frustumCulled = false;
    g.add(m);
  };
  const Y = new THREE.Vector3(0, 1, 0);
  plane(0, new THREE.Vector3(0, 0, -D), new THREE.Vector3(0, 0, -1), Y);
  plane(1, new THREE.Vector3(D, 0, 0), new THREE.Vector3(1, 0, 0), Y);
  plane(2, new THREE.Vector3(0, 0, D), new THREE.Vector3(0, 0, 1), Y);
  plane(3, new THREE.Vector3(-D, 0, 0), new THREE.Vector3(-1, 0, 0), Y);
  plane(4, new THREE.Vector3(0, D, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1));
  plane(5, new THREE.Vector3(0, -D, 0), new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1));
  const info = analyse(cvs);
  return { group: g, ...info };
}

// The sky lives in the scene: the six original planes follow the camera, like the skybox mesh of the
// 2011 client. Nothing is rendered into cube targets (less video memory, robust on software GPUs);
// the lit modes get a PMREM environment captured straight from the same planes.
const _wp = new THREE.Vector3();
function envMaterial(map, sat, gain, tint) {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, sat: { value: sat }, gain: { value: gain }, tint: { value: tint || new THREE.Color(1, 1, 1) } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler2D map; uniform float sat, gain; uniform vec3 tint; varying vec2 vUv; void main() { vec3 c = texture2D(map, vUv).rgb; float l = dot(c, vec3(0.2126, 0.7152, 0.0722)); gl_FragColor = vec4(mix(vec3(l), c, sat) * gain * tint, 1.0); }',
    depthTest: false, depthWrite: false, side: THREE.FrontSide,
  });
}
export class SkyBox {
  constructor(renderer, sky, { env = true } = {}) {
    this.renderer = renderer; this.sky = sky; this.group = sky.group;
    this.wantEnv = env; this.envRT = null; this.scene = null; this.envIntensity = 1; this.envSat = 0.35; this.envGain = 1.0;
    // own material in override passes (GTAO normals): writes no depth, so the sky stays "background"
    this.group.traverse(o => { if (o.material) { o.material.allowOverride = false; o.material.toneMapped = true; } });
  }
  // v4: time of day — colour multiplier and saturation of the original skybox (display and lighting environment)
  setLook(tint, sat = 1) {
    this.tint = tint ? tint.clone() : new THREE.Color(1, 1, 1); this.sat = sat;
    this.group.traverse(o => {
      const m = o.material; if (!o.isMesh || !m || !m.map || !m.isMeshBasicMaterial) return;
      m.color.copy(this.tint);
      if (!m.userData.satU) {
        const u = m.userData.satU = { value: sat };
        m.onBeforeCompile = (sh) => { sh.uniforms.skySat = u; sh.fragmentShader = 'uniform float skySat;\n' + sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, skySat);'); };
        m.needsUpdate = true;
      }
      m.userData.satU.value = sat;
    });
    return this;
  }
  attach(scene, { show = true, envIntensity = 1, tint = null, sat = 1 } = {}) {
    this.scene = scene; this.envIntensity = envIntensity;
    if (tint || sat !== 1) this.setLook(tint, sat);
    scene.add(this.group);
    this.setVisible(show);
    this.bakeEnv();
    return this;
  }
  setVisible(show) {
    this.group.visible = !!show;
    if (this.scene) this.scene.background = show ? null : this.sky.horizon.clone().multiply(this.tint || new THREE.Color(1, 1, 1));
  }
  // (re)capture the environment map; also called after a WebGL context loss
  bakeEnv() {
    if (!this.wantEnv || !this.scene) return;
    const g = this.group, parent = g.parent, vis = g.visible, pos = g.position.clone();
    const tmp = new THREE.Scene(); tmp.add(g); g.position.set(0, 0, 0); g.visible = true;
    // the lighting environment is a de-saturated copy of the sky: reflections keep the sky's brightness and
    // direction, but a golden/red sky no longer paints every surface brown
    const swaps = [];
    g.traverse(o => { if (o.isMesh && o.material && o.material.map) { swaps.push([o, o.material]); o.material = envMaterial(o.material.map, this.envSat * (this.sat ?? 1), this.envGain, this.tint); } });
    const pm = new THREE.PMREMGenerator(this.renderer);
    const old = this.envRT;
    try { this.envRT = pm.fromScene(tmp, 0, 1, 10000); }
    finally {
      for (const [o, m] of swaps) { o.material.dispose(); o.material = m; }
      pm.dispose(); if (parent) parent.add(g); g.position.copy(pos); g.visible = vis;
    }
    if (old) old.dispose();
    this.scene.environment = this.envRT.texture; this.scene.environmentIntensity = this.envIntensity;
  }
  follow(camera) {
    if (camera.parent) camera.getWorldPosition(_wp); else _wp.copy(camera.position);
    this.group.position.copy(_wp);
  }
  spin(a) { this.group.rotation.y = a; if (this.scene && this.scene.environmentRotation) this.scene.environmentRotation.y = -a; }
  dispose() {
    if (this.envRT) this.envRT.dispose(); this.envRT = null;
    this.group.removeFromParent();
    this.group.traverse(o => { if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } if (o.geometry) o.geometry.dispose(); });
  }
}
