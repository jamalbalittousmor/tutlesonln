// CPU-only contracts for the real pass and renderer chain. Shader compilation,
// wall visibility and measured pixel contribution require the browser fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./game-loader.mjs', { parentURL: import.meta.url });
const T = await import('../../game/lib/three/three.module.js');
const { RailLightPass, closestPointOnRail, railLightEnvelope } = await import('../../game/js/gfx/railLight.js');
const { Renderer } = await import('../../game/js/gfx/renderer.js');
const { OutputPass } = await import('../../game/lib/three/addons/postprocessing/OutputPass.js');
const { NormalDepthPass } = await import('../../game/js/gfx/ssao.js');

globalThis.window = { devicePixelRatio: 1 };
const near = (actual, expected, label = '') => assert.ok(Math.abs(actual - expected) < 1e-8, `${label}: ${actual} != ${expected}`);
const vectorNear = (actual, expected) => assert.ok(actual.distanceTo(expected) < 1e-7, `${actual.toArray()} != ${expected.toArray()}`);
function segment(key = 'shot:1', intensity = 1.25) {
  return { start: new T.Vector3(-2, 0, -10), end: new T.Vector3(2, 0, -10),
    color: new T.Color().setRGB(0.5, 0.8, 1), radius: 4.2, intensity, age: 0.2, life: 0.8, key };
}
function fixture(segments = [segment()], camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)) {
  const scene = new T.Scene(); scene.userData.railFX = { rail: { segments } };
  const geometry = new NormalDepthPass(scene, camera); geometry.setSize(640, 360);
  const pass = new RailLightPass(geometry, camera, scene); pass.setSize(640, 360);
  return { pass, scene, camera, geometry, segments, dispose() { pass.dispose(); geometry.dispose(); } };
}
function mockRenderer(onDraw = () => {}) {
  return {
    target: { name: 'previous' }, face: 3, mip: 2, autoClear: true, draws: 0, binds: 0,
    getRenderTarget() { return this.target; }, getActiveCubeFace() { return this.face; }, getActiveMipmapLevel() { return this.mip; },
    setRenderTarget(target, face = 0, mip = 0) { this.target = target; this.face = face; this.mip = mip; this.binds++; },
    render(object) { this.draws++; onDraw(this, object); },
    initRenderTarget() {}, compile(mesh) { return new Set([mesh.material]); },
    properties: { get() { return { currentProgram: { getUniforms() {} } }; } },
  };
}
function readBuffer() { return { texture: new T.Texture() }; }

test('finite nearest point covers every interior station at 5/45/500 m and clamps both ends', () => {
  const start = new T.Vector3(0, 2, 0), end = new T.Vector3(), point = new T.Vector3(), out = new T.Vector3();
  for (const length of [5, 45, 500]) {
    end.set(length, 2, 0);
    for (const s of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      point.set(s * length, 0, 1.5);
      assert.strictEqual(closestPointOnRail(point, start, end, out), out);
      near(out.x, s * length); near(out.y, 2); near(out.z, 0); near(point.distanceTo(out), 2.5);
      vectorNear(closestPointOnRail(point, end, start, out), new T.Vector3(s * length, 2, 0));
    }
    point.set(-10, 0, 1.5); vectorNear(closestPointOnRail(point, start, end, out), start);
    point.set(length + 10, 0, 1.5); vectorNear(closestPointOnRail(point, start, end, out), end);
  }
  vectorNear(closestPointOnRail(point, start, start, out), start);
  assert.ok(out.toArray().every(Number.isFinite));
});

test('time envelope is bounded, monotone, smooth at expiry and rejects invalid ages', () => {
  near(railLightEnvelope(0), 1); near(railLightEnvelope(0.2), 0.84375); near(railLightEnvelope(0.4), 0.5);
  let previous = 1;
  for (let age = 0; age <= 1; age += 0.001) {
    const value = railLightEnvelope(age); assert.ok(value >= 0 && value <= previous); previous = value;
  }
  for (const age of [0.8, 1, Infinity, NaN, -0.1]) assert.equal(railLightEnvelope(age), 0);
  assert.ok(railLightEnvelope(0.8 - 1e-5) < 1e-8);
  for (const life of [0, -1, Infinity, NaN]) assert.equal(railLightEnvelope(0.2, life), 0);
});

test('quota chooses contribution across all eight slots and resolves equal candidates by stable ID', () => {
  const segments = Array.from({ length: 8 }, (_, i) => segment(`shot:${7 - i}`, i === 7 ? 10 : 1));
  const f = fixture(segments);
  try {
    assert.equal(f.pass.update(), 2); assert.deepEqual(f.pass.selectedKeys, ['shot:0', 'shot:1']);
    for (const s of segments) s.intensity = 1;
    for (let i = 0; i < 8; i++) {
      segments.push(segments.shift());
      assert.equal(f.pass.update(), 2); assert.deepEqual(f.pass.selectedKeys, ['shot:0', 'shot:1']);
    }
    segments[0].key = segments[1].key = 'duplicate'; segments.splice(2);
    assert.equal(f.pass.update(), 1); assert.deepEqual(f.pass.selectedKeys, ['duplicate', '']);
  } finally { f.dispose(); }
});

test('screen coverage, radiance colour and age affect selection; offscreen energy cannot win', () => {
  const small = segment('small'), broad = segment('broad'), expired = segment('expired', 100), offscreen = segment('offscreen', 1000);
  small.radius = 0.1; broad.radius = 2; expired.age = expired.life;
  offscreen.start.x = 1000; offscreen.end.x = 1010;
  const f = fixture([small, broad, expired, offscreen]);
  try {
    f.pass.update(); assert.deepEqual(f.pass.selectedKeys, ['broad', 'small']);
    small.radius = broad.radius; small.color.setRGB(1, 1, 1); broad.color.setRGB(0.01, 0.01, 0.01);
    f.pass.update(); assert.deepEqual(f.pass.selectedKeys, ['small', 'broad']);
    small.age = 0.799; f.pass.update(); assert.deepEqual(f.pass.selectedKeys, ['broad', 'small']);
  } finally { f.dispose(); }
});

test('long rails crossing the frustum are selected even with both endpoints offscreen', () => {
  const crossing = segment('crossing'); crossing.start.x = -250; crossing.end.x = 250;
  const f = fixture([crossing]);
  try { assert.equal(f.pass.update(), 1); assert.equal(f.pass.selectedKeys[0], crossing.key); }
  finally { f.dispose(); }
});

test('bad and expired sources cannot inject nonfinite uniforms or retain a previous selection', () => {
  const f = fixture();
  const changes = [s => { s.start.x = NaN; }, s => { s.end.z = Infinity; }, s => { s.radius = 0; },
    s => { s.radius = NaN; }, s => { s.intensity = Infinity; }, s => { s.intensity = -1; },
    s => { s.color.r = NaN; }, s => { s.color.g = -1; }, s => { s.age = s.life; },
    s => { s.age = -1; }, s => { s.life = 0; }, s => { s.key = ''; }];
  try {
    for (const change of changes) {
      f.segments[0] = segment(); assert.equal(f.pass.update(), 1);
      change(f.segments[0]); assert.equal(f.pass.update(), 0); assert.deepEqual(f.pass.selectedKeys, ['', '']);
      assert.equal(f.pass.uniforms.activeCount.value, 0);
      assert.ok(f.pass.uniforms.segmentParams.value.every(v => v.toArray().every(Number.isFinite) && v.y === 0));
    }
    f.segments[0] = segment(); f.segments[0].end.copy(f.segments[0].start);
    assert.equal(f.pass.update(), 1);
    assert.ok(f.pass.uniforms.segmentStart.value[0].toArray().every(Number.isFinite));
    vectorNear(f.pass.uniforms.segmentStart.value[0], f.pass.uniforms.segmentEnd.value[0]);
  } finally { f.dispose(); }
});

test('world endpoints follow translated/rotated parented cameras without applying scene transforms twice', () => {
  const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000), parent = new T.Group();
  parent.position.set(20, 4, 30); parent.rotation.set(0.1, 0.5, 0); parent.add(camera); camera.position.set(1, 2, 3);
  camera.updateWorldMatrix(true, false);
  const source = segment(); source.start.applyMatrix4(camera.matrixWorld); source.end.applyMatrix4(camera.matrixWorld);
  const originalStart = source.start.clone(), originalEnd = source.end.clone(), f = fixture([source], camera);
  try {
    f.scene.position.set(500, 60, -100); f.scene.rotation.y = 0.7;
    assert.equal(f.pass.update(), 1);
    vectorNear(f.pass.uniforms.segmentStart.value[0], new T.Vector3(-2, 0, -10));
    vectorNear(f.pass.uniforms.segmentEnd.value[0], new T.Vector3(2, 0, -10));
    parent.position.x += 0.2; parent.rotation.y += 0.02;
    assert.equal(f.pass.update(), 1);
    vectorNear(f.pass.uniforms.segmentStart.value[0], originalStart.clone().applyMatrix4(camera.matrixWorldInverse));
    vectorNear(f.pass.uniforms.segmentEnd.value[0], originalEnd.clone().applyMatrix4(camera.matrixWorldInverse));
    vectorNear(source.start, originalStart); vectorNear(source.end, originalEnd);
    assert.ok(f.pass.uniforms.projection.value.equals(camera.projectionMatrix));
    assert.ok(f.pass.uniforms.inverseProjection.value.equals(camera.projectionMatrixInverse));
  } finally { f.dispose(); }
});

test('offscreen, beyond-far and wholly near-clipped sources are suppressed; orthographic cameras work', () => {
  const f = fixture();
  try {
    for (const [x, z] of [[0, 1], [0, -0.05], [0, -1001], [1000, -10]]) {
      f.segments[0].start.set(x, 0, z); f.segments[0].end.copy(f.segments[0].start); assert.equal(f.pass.update(), 0);
    }
    f.pass.camera = new T.OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    f.segments[0] = segment(); assert.equal(f.pass.update(), 1);
    f.pass.camera.projectionMatrix.elements[0] = NaN; assert.equal(f.pass.update(), 0);
  } finally { f.dispose(); }
});

test('preparation reuses public arrays, uniforms and GPU resources without consuming random numbers', () => {
  const f = fixture(), p = f.pass;
  const resources = () => [p.uniforms, p.selectedKeys, p.material, p.composite, p.signal,
    p.uniforms.segmentStart.value, p.uniforms.segmentStart.value[0], p.uniforms.segmentParams.value[0]];
  const refs = resources();
  const random = Math.random;
  try {
    Math.random = () => { throw new Error('presentation consumed RNG'); };
    for (let i = 0; i < 1000; i++) { f.segments[0].age = (i % 80) / 100; assert.equal(p.update(), 1); }
    const after = resources();
    for (let i = 0; i < refs.length; i++) assert.strictEqual(after[i], refs[i]);
  } finally { Math.random = random; f.dispose(); }
});

test('one or two active sources cost two draws with no destination texture feedback and preserved alpha/depth', () => {
  const f = fixture([segment('a'), segment('b')]), read = readBuffer();
  const r = mockRenderer((renderer, object) => {
    if (renderer.draws % 2 === 1) {
      assert.strictEqual(renderer.target, f.pass.signal); assert.strictEqual(object.material, f.pass.material);
      assert.strictEqual(object.material.uniforms.tDiffuse.value, read.texture);
      assert.notStrictEqual(renderer.target.texture, object.material.uniforms.tDiffuse.value);
      assert.equal(object.material.blending, T.NoBlending);
    } else {
      assert.strictEqual(renderer.target, read); assert.strictEqual(object.material, f.pass.composite);
      assert.strictEqual(object.material.uniforms.tSignal.value, f.pass.signal.texture);
      assert.equal(object.material.blendSrcAlpha, T.ZeroFactor); assert.equal(object.material.blendDstAlpha, T.OneFactor);
    }
    assert.equal(object.material.depthWrite, false); assert.equal(object.material.toneMapped, false);
    assert.equal(renderer.autoClear, false);
  });
  const target = r.target;
  try {
    f.pass.render(r, {}, read); assert.equal(r.draws, 2); assert.equal(f.pass.activeCount, 2);
    f.segments[1].age = 0.8; f.pass.render(r, {}, read); assert.equal(r.draws, 4); assert.equal(f.pass.activeCount, 1);
    assert.strictEqual(r.target, target); assert.equal(r.face, 3); assert.equal(r.mip, 2); assert.equal(r.autoClear, true);
    assert.equal(f.pass.needsSwap, false); assert.equal(f.pass.signal.depthBuffer, false);
  } finally { read.texture.dispose(); f.dispose(); }
});

test('expiry, dynamic-light policy and independent strength/enable controls perform zero draws or target binds', () => {
  const f = fixture(), r = mockRenderer(), read = readBuffer();
  try {
    f.pass.render(r, {}, read); assert.equal(r.draws, 2);
    for (const off of ['expiry', 'policy', 'strength', 'enabled', 'missingFX', 'missingDepth']) {
      f.segments[0].age = 0.2; f.pass.lightsEnabled = true; f.pass.enabled = true; f.pass.uniforms.strength.value = 1;
      f.scene.userData.railFX = { rail: { segments: f.segments } }; f.pass.geometry = f.geometry;
      if (off === 'expiry') f.segments[0].age = 0.8;
      if (off === 'policy') { f.pass.lightsEnabled = false; assert.equal(f.pass.activeCount, 0); }
      if (off === 'strength') f.pass.uniforms.strength.value = 0;
      if (off === 'enabled') f.pass.enabled = false;
      if (off === 'missingFX') delete f.scene.userData.railFX;
      if (off === 'missingDepth') f.pass.geometry = { normalTexture: f.geometry.normalTexture };
      const before = [r.draws, r.binds]; f.pass.render(r, {}, read);
      assert.deepEqual([r.draws, r.binds], before, off); assert.equal(f.pass.activeCount, 0, off);
      assert.deepEqual(f.pass.selectedKeys, ['', '']); assert.equal(f.pass.uniforms.tDiffuse.value, null);
    }
  } finally { read.texture.dispose(); f.dispose(); }
});

test('both gather and composite failures restore target/face/mip/autoClear and permit the next frame', () => {
  for (const failAt of [1, 2]) {
    const f = fixture(), read = readBuffer(), error = new Error('injected GPU draw failure');
    const r = mockRenderer(renderer => { if (renderer.draws === failAt) throw error; });
    const target = r.target;
    try {
      assert.throws(() => f.pass.render(r, {}, read), e => e === error);
      assert.strictEqual(r.target, target); assert.equal(r.face, 3); assert.equal(r.mip, 2); assert.equal(r.autoClear, true);
      assert.strictEqual(f.pass.quad.material, f.pass.material);
      const count = r.draws; f.pass.render(r, {}, read); assert.equal(r.draws, count + 2);
    } finally { read.texture.dispose(); f.dispose(); }
  }
});

test('loading warm-up compiles both retained materials without a shot/draw and restores the target on failure', () => {
  for (const failure of [false, true]) {
    const f=fixture([]),r=mockRenderer(),target=r.target,compiled=[];
    let allocated=0,uniforms=0;
    r.initRenderTarget=rt=>{assert.strictEqual(rt,f.pass.signal);allocated++;};
    r.compile=mesh=>{compiled.push(mesh.material);if(failure&&compiled.length===2)throw Error('compile failed');return new Set([mesh.material]);};
    r.properties.get=()=>({currentProgram:{getUniforms(){uniforms++;}}});
    try{
      if(failure)assert.throws(()=>f.pass.warm(r),/compile failed/);else f.pass.warm(r);
      assert.deepEqual(compiled,[f.pass.material,f.pass.composite]);assert.equal(allocated,1);
      assert.equal(r.draws,0);assert.equal(f.pass.activeCount,0);assert.strictEqual(r.target,target);
      assert.equal(r.face,3);assert.equal(r.mip,2);assert.equal(f.pass.warmed,!failure);
      if(!failure){f.pass.warm(r);assert.equal(allocated,1);assert.equal(uniforms,2);}
    }finally{f.dispose();}
  }
});

test('resize and replaced G-buffer/FX sources update in place; dispose owns only its resources and is idempotent', () => {
  const f = fixture(), p = f.pass, originalSignal = p.signal, disposed = { signal: 0, material: 0, composite: 0, borrowed: 0 };
  p.signal.addEventListener('dispose', () => disposed.signal++); p.material.addEventListener('dispose', () => disposed.material++);
  p.composite.addEventListener('dispose', () => disposed.composite++);
  f.geometry.depthTexture.addEventListener('dispose', () => disposed.borrowed++);
  f.geometry.normalTexture.addEventListener('dispose', () => disposed.borrowed++);
  const replacementDepth = new T.DepthTexture(200, 100), replacementNormal = new T.Texture();
  try {
    p.setSize(1000, 500); assert.strictEqual(p.signal, originalSignal); assert.equal(p.signal.width, 1000); assert.equal(p.signal.height, 500);
    p.geometry = { depthTexture: replacementDepth, normalTexture: replacementNormal }; p.update();
    assert.strictEqual(p.uniforms.tDepth.value, replacementDepth); assert.strictEqual(p.uniforms.tNormal.value, replacementNormal);
    assert.deepEqual(p.uniforms.geometryTexel.value.toArray(), [1 / 200, 1 / 100]);
    f.scene.userData.railFX = { rail: { segments: [segment('replacement')] } };
    assert.equal(p.update(), 1); assert.equal(p.selectedKeys[0], 'replacement');
    // setSize itself releases old storage; count only the terminal disposal here.
    disposed.signal = 0; p.dispose(); p.dispose();
    assert.deepEqual(disposed, { signal: 1, material: 1, composite: 1, borrowed: 0 });
    assert.equal(p.update(), 0); assert.equal(p.scene, null); assert.equal(p.camera, null); assert.equal(p.geometry, null);
    assert.equal(p.uniforms.tDepth.value, null); assert.equal(p.uniforms.tNormal.value, null);
    assert.equal(p.composite.uniforms.tSignal.value, null);
    const r = mockRenderer(); p.render(r, {}, { texture: replacementNormal }); assert.equal(r.draws, 0); assert.equal(r.binds, 0);
  } finally { replacementDepth.dispose(); replacementNormal.dispose(); f.dispose(); }
});

const baseGraphics = { gLit: true, gDynLights: true, gAO: 'off', gGI: 'off', gContactShadows: false,
  gScale: 1, gMSAA: 0, gBloom: false, gPostAA: 'off', gTone: 'off', gShadows: 0, gSharpen: 0 };
function rendererFixture(overrides = {}) {
  const g = { ...baseGraphics, ...overrides }, r = mockRenderer();
  Object.assign(r, { ratio: 1, toneMapping: T.NoToneMapping, shadowMap: { enabled: false, type: T.PCFSoftShadowMap },
    setPixelRatio(ratio) { this.ratio = ratio; }, getPixelRatio() { return this.ratio; }, setSize() {} });
  const renderer = Object.assign(Object.create(Renderer.prototype), { r, g, extraScale: 1, maxSamples: 4,
    canvas: { clientWidth: 320, clientHeight: 180 }, size: new T.Vector2(), passes: {}, composer: null, frameNo: 0 });
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  scene.userData.railFX = { rail: { segments: [segment()] } };
  renderer._build(scene, camera);
  return { renderer, scene, camera, dispose() { renderer._dispose(); } };
}

test('renderer reuses AO-only/contact/GI geometry, adds no mandatory G-buffer and orders one linear output', () => {
  for (const options of [{}, { gLit: false, gAO: 'gtao', gGI: 'ssgi', gContactShadows: true },
    { gAO: 'gtao' }, { gAO: 'sao' }, { gAO: 'gtao', gDynLights: false },
    { gContactShadows: true }, { gGI: 'ssgi' }, { gAO: 'gtao', gGI: 'ssgi' }]) {
    const f = rendererFixture(options), { passes, composer, g } = f.renderer;
    try {
      const hasGeometry = g.gLit && (g.gAO !== 'off' || g.gContactShadows || g.gGI === 'ssgi');
      assert.equal(!!passes.geometry, !!hasGeometry, JSON.stringify(options)); assert.equal(!!passes.rail, !!hasGeometry);
      assert.equal(composer.passes.filter(p => p instanceof OutputPass).length, 1);
      if (!hasGeometry) { assert.equal(passes.transparent, undefined); assert.equal(passes.scene, undefined); continue; }
      assert.strictEqual(passes.rail.geometry, passes.geometry);
      assert.equal(passes.rail.lightsEnabled, g.gDynLights !== false);
      if (g.gDynLights === false) assert.equal(passes.rail.update(), 0);
      if (passes.ao) assert.strictEqual(passes.geometry, passes.ao, 'AO-only geometry is published, not duplicated');
      else assert.ok(passes.geometry instanceof NormalDepthPass);
      const index = p => composer.passes.indexOf(p);
      assert.ok(index(passes.geometry) < index(passes.opaque)); assert.ok(index(passes.opaque) < index(passes.rail));
      if (passes.gi) assert.ok(index(passes.gi) < index(passes.rail));
      assert.ok(index(passes.rail) < index(passes.transparent)); assert.ok(index(passes.transparent) < index(passes.output));
      assert.equal(passes.rail.signal.texture.colorSpace, T.NoColorSpace);
    } finally { f.dispose(); }
  }
});

test('live gDynLights and independent pass controls select the zero-extra-draw scene path without rebuild', () => {
  const f = rendererFixture({ gContactShadows: true }), host = f.renderer, original = host.composer, rail = host.passes.rail;
  host.composer.render = () => {}; // CPU checks the actual live chain decision; no WebGL context.
  try {
    host.render(f.scene, f.camera); assert.equal(rail.activeCount, 1);
    assert.equal(host.passes.scene.enabled, false); assert.equal(host.passes.opaque.enabled, true); assert.equal(host.passes.transparent.enabled, true);
    host.configure({ ...host.g, gDynLights: false }); assert.equal(rail.activeCount, 0); assert.equal(host._rebuild, false);
    host.render(f.scene, f.camera); assert.strictEqual(host.composer, original);
    assert.equal(host.passes.scene.enabled, true); assert.equal(host.passes.opaque.enabled, false); assert.equal(host.passes.transparent.enabled, false);
    host.configure({ ...host.g, gDynLights: true }); host.render(f.scene, f.camera); assert.equal(rail.activeCount, 1);
    for (const independent of ['enabled', 'strength', 'expiry']) {
      rail.enabled = true; rail.uniforms.strength.value = 1; f.scene.userData.railFX.rail.segments[0].age = 0.2;
      if (independent === 'enabled') rail.enabled = false;
      if (independent === 'strength') rail.uniforms.strength.value = 0;
      if (independent === 'expiry') f.scene.userData.railFX.rail.segments[0].age = 0.8;
      host.render(f.scene, f.camera); assert.equal(rail.activeCount, 0); assert.equal(host.passes.scene.enabled, true);
    }
  } finally { f.dispose(); }
});

test('live rebuild/resize/camera change/release dispose prior rail resources and preserve scene ownership', () => {
  const f = rendererFixture({ gContactShadows: true }), host = f.renderer, first = host.passes.rail;
  let disposed = 0; first.material.addEventListener('dispose', () => disposed++);
  try {
    host.canvas.clientWidth = 800; host._build(f.scene, f.camera);
    assert.equal(disposed, 1); assert.equal(first.update(), 0); assert.notStrictEqual(host.passes.rail, first);
    assert.equal(host.passes.rail.signal.width, 800);
    const second = host.passes.rail, camera = f.camera.clone(); host._build(f.scene, camera);
    assert.strictEqual(host.passes.rail.camera, camera); assert.equal(second.update(), 0);
    const third = host.passes.rail; host.releaseScene(new T.Scene()); assert.strictEqual(host.passes.rail, third);
    host.releaseScene(f.scene); assert.equal(third.update(), 0); assert.equal(host.composer, null);
    assert.equal(host.scene, null); assert.equal(host.camera, null); assert.ok(f.scene.userData.railFX);
    assert.deepEqual(host.passes, {});
  } finally { f.dispose(); }
});
