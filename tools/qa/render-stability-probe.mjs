// T-060: fixed render fixtures; no production changes, OS input or absolute software-GPU FPS.
// node tools/qa/render-stability-probe.mjs --baseline  (all game/js from 100dd13)
// node tools/qa/render-stability-probe.mjs             (run only after implementation is ready)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const baseline = process.argv.includes('--baseline'), tag = baseline ? 'before' : 'after';
const revision = '100dd13', out = path.join(root, 'qa/out/t060/render');
fs.mkdirSync(out, { recursive: true });
const report = { tag, revision: baseline ? revision : 'working-tree', viewport: [800, 450], seed: 600,
  errors: [], missing: [], requestsFailed: [], warnings: [], checks: [], shots: [], frames: {}, comparisons: {},
  baselineRewrite: { policy: 'every game/js/** request, including unchanged modules; missing historical files fail closed', served: [], failures: [] } };
function check(name, pass, detail, acceptance = true) {
  const item = { name, pass: !!pass, detail, acceptance: acceptance && !baseline };
  report.checks.push(item); console.log(`${item.acceptance ? (pass ? 'PASS' : 'FAIL') : 'OBSERVE'} ${name}`, JSON.stringify(detail ?? null));
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const historical = new Map();
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\//, '') || 'index.html';
  if (tail === 'favicon.ico') { res.writeHead(204); res.end(); return; }
  const rel = `game/${tail}`, file = path.resolve(root, rel);
  if (!file.startsWith(path.join(root, 'game') + path.sep)) { res.writeHead(403); res.end(); return; }
  if (baseline && rel.startsWith('game/js/')) {
    try {
      if (!historical.has(rel)) historical.set(rel, execFileSync('git', ['show', `${revision}:${rel}`], { cwd: root, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));
      report.baselineRewrite.served.push(rel);
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); res.end(historical.get(rel));
    } catch (e) { report.baselineRewrite.failures.push({ rel, error: String(e) }); res.writeHead(404); res.end('Historical module unavailable'); }
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
  await installBrowserHarness(context);
  await context.addInitScript(() => {
    let seed = 600; Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'custom', gLit: true, gScale: 1,
      gMSAA: 0, gPostAA: 'off', gAniso: 1, gMipBias: 0, gTexUp: 0, gShadows: 1024, gShadowDist: 60, gShadowSoft: 'soft', gShadowFar: false,
      gAO: 'off', gAOStrength: .5, gContactShadows: false, gGI: 'off', gGIStrength: 1, gBloom: false, gBloomStrength: .2,
      gSharpen: 0, gVignette: 0, gEnv: false, gFog: 'off', gDynLights: false, gTankStyle: 'modern', gPBR: 'full',
      gDetail: 0, gFx: 'low', gDecals: false, gSky: false, gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1,
      gFpsLimit: 10, music: false, volume: 0 }));
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'QA T060', rank: 12, xp: 0, created: 1,
      equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
  });
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push({ type: 'pageerror', message: e.stack }));
  page.on('console', m => { if (m.type() === 'error') report.errors.push({ type: 'console', message: m.text() });
    else if (m.type() === 'warning') report.warnings.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) report.missing.push({ url: r.url(), status: r.status() }); });
  page.on('requestfailed', r => report.requestsFailed.push({ url: r.url(), error: r.failure()?.errorText }));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.man && __app.play, null, { timeout: 45000 });
  await page.evaluate(async () => {
    __app.manual = true;
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0,
      tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
    __app.manual = true;
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  report.contract = await page.evaluate(async () => {
    const T = await import('three'), { DEFAULTS } = await import('./js/core/settings.js');
    const a = __app, b = a.battle, p = b.player;
    p.spawn(new T.Vector3(0, 2, 0), 0); p.activate(); p.setOpacity(1); p.update(0, 1);
    a.R.speedFx = a.R.nitroFx = 0;
    // Three's Object3D.clone JSON-copies userData; live meshes contain circular Tank/Battle references.
    const visualClone = source => {
      const copy = source.isMesh ? new T.Mesh(source.geometry, source.material) : new T.Group();
      copy.position.copy(source.position); copy.quaternion.copy(source.quaternion); copy.scale.copy(source.scale);
      copy.visible = source.visible; copy.castShadow = source.castShadow; copy.receiveShadow = source.receiveShadow;
      copy.renderOrder = source.renderOrder; copy.frustumCulled = source.frustumCulled;
      copy.userData.noAO = !!source.userData.noAO;
      for (const child of source.children) copy.add(visualClone(child));
      return copy;
    };
    const tank = visualClone(p.root); tank.name = 'QA frozen real Viking/Smoky';
    tank.position.set(0, 0, 0); tank.quaternion.identity(); tank.updateMatrixWorld(true);
    const box = new T.Box3().setFromObject(tank); tank.position.y -= box.min.y; tank.updateMatrixWorld(true);
    const tankBox = new T.Box3().setFromObject(tank);
    const camera = new T.PerspectiveCamera(55, 800 / 450, .1, 80);
    const scene = new T.Scene(); scene.background = new T.Color(0x080a0d); scene.userData.exposure = 1;
    const floor = new T.Mesh(new T.PlaneGeometry(32, 32), new T.MeshStandardMaterial({ color: 0x999999, roughness: 1, metalness: 0 }));
    floor.name = 'QA neutral floor'; floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    const wall = new T.Mesh(new T.BoxGeometry(24, 8, .3), new T.MeshStandardMaterial({ color: 0x999999, roughness: 1 }));
    wall.position.set(0, 4, -4); wall.castShadow = wall.receiveShadow = true; scene.add(wall, tank);
    const hemi = new T.HemisphereLight(0xffffff, 0xffffff, .4); scene.add(hemi);
    const sun = new T.DirectionalLight(0xffffff, 2.4); sun.position.set(-6, 12, -12); sun.target.position.set(0, 0, 0);
    sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: .1, far: 60 });
    sun.shadow.bias = -.00004; sun.shadow.normalBias = .008; scene.add(sun, sun.target);
    const effect = new T.Mesh(new T.PlaneGeometry(1.5, 1.5), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .08, depthWrite: false, side: T.DoubleSide }));
    effect.name = 'QA fading effect'; effect.userData.noAO = true; effect.position.set(-7, 5.2, -3); effect.visible = false; scene.add(effect);
    const Q = window.__renderQA = { T, a, b, p, scene, camera, floor, wall, tank, tankBox, hemi, sun, effect, stage: '', snapshots: new Map(),
      initial: { battle: b, hp: p.hp, pos: p.curPos.toArray(), score: JSON.stringify(b.scores ?? b.score ?? null) } };
    Q.set = values => { for (const [k, v] of Object.entries(values)) a.settings.setGfx(k, v); };
    Q.stageScene = stage => {
      Q.stage = stage; tank.visible = stage === 'contact'; effect.visible = stage === 'gi';
      if (stage === 'contact') {
        scene.background.set(0x080a0d); wall.material.color.setHex(0x999999); wall.position.set(0, 4, -4); wall.scale.set(1, 1, 1);
        sun.position.set(-6, 12, -12); sun.target.position.set(0, 0, 0); hemi.intensity = .4;
        camera.position.set(7, 5.2, 9); camera.lookAt(0, .6, 0);
      } else {
        scene.background.set(0x020304); wall.material.color.setHex(0xf00808); wall.position.set(0, 2.5, -3); wall.scale.set(.5, .625, 1);
        // Horizontal direct light illuminates the red wall; N dot L is zero on the neutral floor.
        sun.position.set(0, 4, 12); sun.target.position.set(0, 4, -3); hemi.intensity = .25;
        camera.position.set(6, 4.8, 8); camera.lookAt(0, .5, -1.3);
      }
      camera.updateMatrixWorld(); scene.updateMatrixWorld(true); sun.shadow.needsUpdate = true;
    };
    Q.mask = () => {
      const ray = new T.Raycaster(), uv = new T.Vector2(), masks = { near: [], far: [], sky: [], fading: [], center: [], edge: [] };
      const width = a.canvas.width, height = a.canvas.height, blockers = tank.visible ? [floor, tank, wall] : [floor, wall];
      const bounds = tankBox;
      for (let y = 1; y < height; y += 3) for (let x = 1; x < width; x += 3) {
        const index = ((height - 1 - y) * width + x) * 4;
        if (x >= width * .25 && x < width * .75 && y >= height * .25 && y < height * .75) masks.center.push(index);
        else if (x < width * .1 || x > width * .9 || y < height * .1 || y > height * .9) masks.edge.push(index);
        uv.set((x + .5) / width * 2 - 1, 1 - (y + .5) / height * 2); ray.setFromCamera(uv, camera);
        const hit = ray.intersectObjects(blockers, true)[0];
        const fadeHit = effect.visible ? ray.intersectObject(effect)[0] : null;
        if (fadeHit && (!hit || fadeHit.distance < hit.distance)) { masks.fading.push(index); continue; }
        if (!hit) { masks.sky.push(index); continue; }
        if (hit.object !== floor) continue;
        const { x: wx, z: wz } = hit.point;
        if (Q.stage === 'contact') {
          const dx = Math.max(bounds.min.x - wx, 0, wx - bounds.max.x), dz = Math.max(bounds.min.z - wz, 0, wz - bounds.max.z), d = Math.hypot(dx, dz);
          if (d < .5 && wz > -2.5) masks.near.push(index);
          if (d > 2.5 && d < 4 && Math.abs(wx) < 5 && wz < 3) masks.far.push(index);
        } else {
          if (Math.abs(wx) < 2.7 && wz > -2.7 && wz < -.2) masks.near.push(index);
          if (Math.abs(wx) < 2.7 && wz > 2 && wz < 5) masks.far.push(index);
        }
      }
      return masks;
    };
    Q.capture = name => {
      const R = a.R, r = R.r; R.frameNo = 16; r.info.autoReset = false; r.info.reset();
      const originalRender = r.render, renderStages = [];
      r.render = function (renderScene, renderCamera) {
        renderStages.push({ fixture: renderScene === scene, floorMaterial: renderScene === scene ? floor.material.type : null,
          override: renderScene.overrideMaterial?.type || null, camera: renderCamera.type });
        return originalRender.call(this, renderScene, renderCamera);
      };
      try { R.render(scene, camera); } finally { r.render = originalRender; }
      const gl = r.getContext(), pixels = new Uint8Array(a.canvas.width * a.canvas.height * 4);
      gl.readPixels(0, 0, a.canvas.width, a.canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const masks = Q.mask();
      const summary = indices => { const s = [0, 0, 0]; for (const i of indices) for (let c = 0; c < 3; c++) s[c] += pixels[i + c];
        const rgb = s.map(v => v / Math.max(1, indices.length)); return { pixels: indices.length, rgb, luma: .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2], redExcess: rgb[0] - (rgb[1] + rgb[2]) / 2 }; };
      const summaries = Object.fromEntries(Object.entries(masks).map(([k, v]) => [k, summary(v)]));
      const targets = [], targetSeen = new Set();
      const targetInfo = (value, name) => {
        if (!value?.isWebGLRenderTarget || targetSeen.has(value)) return; targetSeen.add(value);
        targets.push({ name, width: value.width, height: value.height, samples: value.samples,
          type: value.texture.type, format: value.texture.format, depthBuffer: value.depthBuffer, depthTexture: !!value.depthTexture });
      };
      if (R.composer) {
        targetInfo(R.composer.renderTarget1, 'composer.renderTarget1'); targetInfo(R.composer.renderTarget2, 'composer.renderTarget2');
        for (const [i, pass] of R.composer.passes.entries()) for (const [key, value] of Object.entries(pass)) {
          targetInfo(value, `${i}.${pass.constructor.name}.${key}`);
          if (Array.isArray(value)) value.forEach((target, j) => targetInfo(target, `${i}.${pass.constructor.name}.${key}[${j}]`));
        }
      }
      const metrics = { stage: Q.stage, width: a.canvas.width, height: a.canvas.height, camera: camera.position.toArray(), target: Q.stage === 'contact' ? [0, .6, 0] : [0, .5, -1.3],
        calls: r.info.render.calls, triangles: r.info.render.triangles, memory: { ...r.info.memory }, programs: r.info.programs.length,
        passes: R.composer?.passes.map(p => ({ name: p.constructor.name, enabled: p.enabled })) || [], keys: Object.keys(R.passes),
        composer: !!R.composer, final: !!R.passes.final, uniforms: { speed: R.passes.final?.material?.uniforms.speed?.value, nitro: R.passes.final?.material?.uniforms.nitro?.value },
        tone: r.toneMapping, samples: summaries, glError: gl.getError(), renderStages,
        geometryRenders: renderStages.filter(s => s.fixture && (s.floorMaterial === 'ShaderMaterial' || s.override)).length, targets };
      Q.snapshots.set(name, { pixels, masks, metrics }); r.info.autoReset = true;
      // Encode immediately: the default framebuffer need not survive a task boundary.
      return { metrics, png: a.canvas.toDataURL('image/png').split(',')[1] };
    };
    Q.compare = (left, right) => {
      const A = Q.snapshots.get(left), B = Q.snapshots.get(right), result = {};
      if (A.pixels.length !== B.pixels.length) throw new Error('Cannot compare different resolutions');
      for (const [name, indices] of Object.entries(A.masks)) {
        let mean = 0, maximum = 0, lumaDelta = 0, redDelta = 0, changed = 0;
        for (const i of indices) {
          const d = [0, 1, 2].map(c => B.pixels[i + c] - A.pixels[i + c]);
          const m = Math.max(...d.map(Math.abs)); mean += d.reduce((s, v) => s + Math.abs(v), 0) / 3; maximum = Math.max(maximum, m); if (m > 1) changed++;
          lumaDelta += .2126 * d[0] + .7152 * d[1] + .0722 * d[2]; redDelta += d[0] - (d[1] + d[2]) / 2;
        }
        const n = Math.max(1, indices.length); result[name] = { pixels: indices.length, meanAbs: mean / n, maxAbs: maximum, changed, lumaDelta: lumaDelta / n, redExcessDelta: redDelta / n };
      }
      return result;
    };
    return { map: 'summer_2042', tank: 'live Viking M3 / Smoky M3 cloned once and grounded by visual Box3', simulationSteps: 0,
      tankBox: { min: tankBox.min.toArray(), max: tankBox.max.toArray() }, cameraFov: 55,
      floorColor: '0x999999', wallColor: { contact: '0x999999', gi: '0xf00808' }, hemi: { contact: .4, gi: .25 }, sunIntensity: 2.4,
      giLight: 'horizontal directional light: red wall illuminated, neutral floor has no direct contribution',
      defaults: { cSpeedFx: DEFAULTS.cSpeedFx, cNitroFx: DEFAULTS.cNitroFx, cNitroFov: DEFAULTS.cNitroFov, gGI: DEFAULTS.gGI, gTone: DEFAULTS.gTone },
      renderer: a.gpuName, harness: !Object.getOwnPropertyDescriptor(Element.prototype, 'requestPointerLock').writable };
  });
  async function set(values) { await page.evaluate(values => __renderQA.set(values), values); }
  async function stage(name) { await page.evaluate(name => __renderQA.stageScene(name), name); }
  async function capture(name) {
    const { png, metrics } = await page.evaluate(name => __renderQA.capture(name), name);
    const file = `${name}-${tag}.png`; fs.writeFileSync(path.join(out, file), Buffer.from(png, 'base64'));
    report.shots.push(file); report.frames[name] = metrics; return metrics;
  }
  async function compare(name, a, b) { const value = await page.evaluate(([a, b]) => __renderQA.compare(a, b), [a, b]); report.comparisons[name] = value; return value; }

  await stage('contact');
  await set({ gAO: 'off', gContactShadows: false, gGI: 'off' });
  await capture('contact-off');
  await set({ gContactShadows: true }); await capture('contact-on');
  const contact = await compare('contact', 'contact-off', 'contact-on');
  check('geometric contact darkens visible floor inside the large wall shadow', report.frames['contact-on'].keys.includes('contact') && contact.near.pixels > 30 && contact.near.lumaDelta < -.15 && contact.near.lumaDelta < contact.far.lumaDelta - .1, contact);
  await set({ gContactShadows: false }); await capture('contact-disabled');
  const contactDisabled = await compare('contactDisabled', 'contact-off', 'contact-disabled');
  check('gContactShadows=false removes the contact contribution', contactDisabled.near.maxAbs <= 1, contactDisabled.near);

  // Keep the same linear HDR compositing path on both sides: direct-to-screen
  // alpha blending is in sRGB whereas a composer blends in linear light.
  await stage('gi'); await set({ gAO: 'off', gContactShadows: false, gGI: 'off', gGIStrength: 1, gMSAA: 2 }); await capture('gi-off');
  await set({ gGI: 'ssgi', gGIStrength: 0 }); await capture('gi-zero');
  await set({ gGIStrength: .5 }); await capture('gi-half');
  await set({ gGIStrength: 1 }); await capture('gi-on');
  const gi = await compare('gi', 'gi-off', 'gi-on'), zero = await compare('giZero', 'gi-off', 'gi-zero'), half = await compare('giHalf', 'gi-off', 'gi-half');
  check('SSGI transfers red wall radiance into a neutral floor with AO off', report.frames['gi-on'].keys.includes('gi') && gi.near.pixels > 30 && gi.near.redExcessDelta > .3, gi);
  check('gGIStrength controls zero/half/full radiance', zero.near.meanAbs <= .6 && half.near.redExcessDelta > 0 && half.near.redExcessDelta < gi.near.redExcessDelta, { zero: zero.near, half: half.near, full: gi.near });
  check('dark sky and fading effect remain free of GI halos', gi.sky.pixels > 100 && gi.fading.pixels > 10 && gi.sky.maxAbs <= 1 && gi.fading.maxAbs <= 1, { sky: gi.sky, fading: gi.fading });
  await set({ gGI: 'off', gAO: 'gtao' }); await capture('ao-only');
  check('AO and GI can be enabled independently', report.frames['ao-only'].keys.includes('ao') && !report.frames['ao-only'].keys.includes('gi') && !report.frames['gi-on'].keys.includes('ao'), { ao: report.frames['ao-only'].keys, gi: report.frames['gi-on'].keys });
  if (!baseline) {
    await stage('contact'); await set({ gAO: 'gtao', gGI: 'off', gContactShadows: false }); await capture('contact-ao-only');
    await set({ gContactShadows: true }); await capture('contact-ao-both');
    const aoContact = await compare('contactAO', 'contact-ao-only', 'contact-ao-both');
    check('AO and contact share one geometry render while contact retains an independent contribution',
      report.frames['contact-ao-both'].geometryRenders === 1 && report.frames['contact-ao-only'].geometryRenders === 1 && aoContact.near.lumaDelta < -.1,
      { ao: report.frames['contact-ao-only'].renderStages, both: report.frames['contact-ao-both'].renderStages, difference: aoContact.near });
  }

  // Starting the cue must render in the current frame, both with and without a composer.
  await stage('contact');
  for (const existingComposer of [true, false]) {
    await page.evaluate(() => { __app.R.speedFx = __app.R.nitroFx = 0; });
    await set({ gAO: 'off', gGI: 'off', gContactShadows: false, gPostAA: existingComposer ? 'fxaa' : 'off', gMSAA: 0 });
    const prefix = existingComposer ? 'cue-composer' : 'cue-direct';
    const idle = await capture(`${prefix}-idle`);
    await page.evaluate(() => { __app.R.speedFx = .2; __app.R.nitroFx = .35; });
    const first = await capture(`${prefix}-first`);
    const steady = await capture(`${prefix}-steady`);
    const cue = await compare(prefix, `${prefix}-idle`, `${prefix}-first`);
    check(`${prefix}: first current frame renders and activates FinalPass`, first.calls > 0 && first.final && first.uniforms.speed === .2 && first.uniforms.nitro === .35, { idle, first, steady, difference: cue });
    check(`${prefix}: nitro preserves the central 50 percent`, cue.center.maxAbs <= 1, cue.center);
    check(`${prefix}: screen cue changes peripheral pixels`, cue.edge.meanAbs > .05, cue.edge);
  }
  const defaults = report.contract.defaults;
  check('calm default controls and tone mapping off', defaults.cSpeedFx === .2 && defaults.cNitroFx === .35 && defaults.cNitroFov === 0 && defaults.gTone === 'off', defaults);
  if (!baseline) {
    // Same input frame at separated frame numbers: rotating/pulsating cues must not reappear.
    await set({ gAO: 'off', gGI: 'off', gContactShadows: false, gPostAA: 'off', gVignette: .00001 });
    await page.evaluate(() => { const R = __app.R; R.speedFx = R.nitroFx = 1; R._rebuild = true; });
    await capture('cue-max');
    report.motionCue = await page.evaluate(() => {
      const Q = __renderQA, R = __app.R, r = R.r, gl = r.getContext(), snapshots = [];
      for (const frame of [1, 20, 40]) {
        R.frameNo = frame; R.render(Q.scene, Q.camera);
        const pixels = new Uint8Array(__app.canvas.width * __app.canvas.height * 4);
        gl.readPixels(0, 0, __app.canvas.width, __app.canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels); snapshots.push(pixels);
      }
      let maximum = 0, mean = 0;
      for (let i = 0; i < snapshots[0].length; i += 4) for (let c = 0; c < 3; c++) {
        const d = Math.abs(snapshots[0][i + c] - snapshots[2][i + c]); maximum = Math.max(maximum, d); mean += d;
      }
      const shader = R.passes.final?.material?.fragmentShader || '';
      return { maximum, mean: mean / (snapshots[0].length * .75),
        samples: (shader.match(/texture2D\(tDiffuse/g) || []).length,
        legacyRotation: /atan\s*\(|sin\s*\(ang|sd\s*\*\s*t|uv\s*=\s*vUv\s*-/.test(shader) };
    });
    check('screen cue stays still across time and has no legacy UV displacement', report.motionCue.maximum <= 1 && !report.motionCue.legacyRotation, report.motionCue);
    await page.evaluate(() => { __app.R.speedFx = __app.R.nitroFx = 0; }); await capture('cue-max-off');
    const cueMaximum = await compare('cueMaximum', 'cue-max-off', 'cue-max');
    check('maximum cue preserves the center and caps edge color change at 4 percent', cueMaximum.center.maxAbs <= 1 && cueMaximum.edge.maxAbs <= 11, cueMaximum);

    report.screenMotion = await page.evaluate(() => {
      const { a, b, p } = __renderQA, R = a.R, tc = b.tcam;
      const saved = { velocity: { ...p.body.linvel() }, nitro: p.effects.nitro, mode: tc.mode, sniper: tc.sniper,
        focusBlend: tc.focusBlend, scoping: p.weapon.scoping, motion: b.screenMotion,
        speedStrength: a.settings.get('cSpeedFx'), nitroStrength: a.settings.get('cNitroFx') };
      try {
        tc.mode = 'follow'; tc.sniper = false; tc.focusBlend = 0; p.weapon.scoping = false; b.screenMotion = null;
        a.settings.set('cSpeedFx', .2); a.settings.set('cNitroFx', .35);
        p.body.setLinvel({ x: p.hs?.speed || 10, y: 0, z: 0 }, true); p.effects.nitro = 5;
        const ramp = [];
        for (let i = 0; i < 60; i++) { b.updateScreenFx(1 / 60); if ([0, 14, 29, 59].includes(i)) ramp.push({ frame: i + 1, speed: R.speedFx, nitro: R.nitroFx }); }
        tc.sniper = true; for (let i = 0; i < 180; i++) b.updateScreenFx(1 / 60);
        const sniper = { speed: R.speedFx, nitro: R.nitroFx };
        tc.sniper = false; tc.focusBlend = 1; for (let i = 0; i < 180; i++) b.updateScreenFx(1 / 60);
        const aim = { speed: R.speedFx, nitro: R.nitroFx };
        tc.focusBlend = 0; a.settings.set('cSpeedFx', 0); a.settings.set('cNitroFx', 0); b.updateScreenFx(1 / 60);
        const zero = { speed: R.speedFx, nitro: R.nitroFx };
        return { ramp, sniper, aim, zero, simulationSteps: 0, position: p.curPos.toArray() };
      } finally {
        p.body.setLinvel(saved.velocity, true); p.effects.nitro = saved.nitro; tc.mode = saved.mode; tc.sniper = saved.sniper;
        tc.focusBlend = saved.focusBlend; p.weapon.scoping = saved.scoping; b.screenMotion = saved.motion;
        a.settings.set('cSpeedFx', saved.speedStrength); a.settings.set('cNitroFx', saved.nitroStrength); R.speedFx = R.nitroFx = 0;
      }
    });
    const motion = report.screenMotion;
    check('battle produces smoothed cue intensities without stepping simulation', motion.ramp[0].speed > 0 && motion.ramp[0].speed < motion.ramp[1].speed && motion.ramp[1].speed < motion.ramp.at(-1).speed && motion.ramp[0].nitro < motion.ramp.at(-1).nitro, motion.ramp);
    check('aiming, sniper and zero settings suppress screen cues', Math.max(motion.sniper.speed, motion.sniper.nitro, motion.aim.speed, motion.aim.nitro) < .004 && motion.zero.speed === 0 && motion.zero.nitro === 0, { sniper: motion.sniper, aim: motion.aim, zero: motion.zero });

    // Every pass (including composer.copyPass) is observed before it can be retired.
    // Count actual GL object lifetimes as well as three's memory/program counters.
    report.cycles = await page.evaluate(() => {
      const Q = __renderQA, a = Q.a, R = a.R, r = R.r, gl = r.getContext();
      R.speedFx = R.nitroFx = 0;
      const resources = {}, originals = [], records = [], seen = new WeakSet(), events = [];
      for (const kind of ['Texture', 'Framebuffer', 'Renderbuffer', 'Buffer', 'Program', 'Shader', 'VertexArray']) {
        const create = `create${kind}`, remove = `delete${kind}`;
        if (!gl[create] || !gl[remove]) continue;
        const state = resources[kind] = { made: 0, deleted: 0, active: new Set() }, make = gl[create], del = gl[remove];
        originals.push([create, make], [remove, del]);
        gl[create] = function (...args) { const value = make.apply(this, args); if (value) { state.active.add(value); state.made++; } return value; };
        gl[remove] = function (value) { if (state.active.delete(value)) state.deleted++; return del.call(this, value); };
      }
      const observe = () => {
        const composer = R.composer; if (!composer) return;
        for (const [label, pass] of [...composer.passes.map((pass, i) => [`${pass.constructor.name}[${i}]`, pass]), ['copyPass', composer.copyPass]]) {
          if (!pass || seen.has(pass)) continue; seen.add(pass);
          const record = { label, calls: 0, materialDisposals: 0, targetDisposals: 0, retired: false };
          records.push(record); const original = pass.dispose;
          pass.dispose = function (...args) { record.calls++; return original?.apply(this, args); };
          const watched = new Set();
          for (const object of Object.values(pass)) {
            if (!object || watched.has(object)) continue; watched.add(object);
            if (object.isMaterial) object.addEventListener('dispose', () => { record.materialDisposals++; });
            if (object.isWebGLRenderTarget) object.addEventListener('dispose', () => { record.targetDisposals++; });
          }
          record.composer = composer;
        }
      };
      const memory = () => ({ ...r.info.memory, programs: r.info.programs.length,
        gl: Object.fromEntries(Object.entries(resources).map(([k, v]) => [k, v.active.size])) });
      const render = () => { observe(); const previous = R.composer; r.info.autoReset = false; r.info.reset(); R.render(Q.scene, Q.camera); observe();
        if (previous && previous !== R.composer) for (const record of records) if (record.composer === previous) record.retired = true;
        const calls = r.info.render.calls; r.info.autoReset = true; return calls; };
      const apply = (key, value) => {
        a.settings.setGfx(key, value); const calls = render();
        events.push({ key, value, calls, sameBattle: a.battle === Q.initial.battle, hp: Q.p.hp, pos: Q.p.curPos.toArray(),
          score: JSON.stringify(Q.b.scores ?? Q.b.score ?? null), state: Q.b.state, tone: r.toneMapping,
          keys: Object.keys(R.passes), scale: R.pixelRatio });
      };
      const sequence = [['gContactShadows', true], ['gGI', 'ssgi'], ['gAO', 'gtao'], ['gScale', .8], ['gPostAA', 'fxaa'],
        ['gContactShadows', false], ['gGI', 'off'], ['gAO', 'off'], ['gScale', 1], ['gPostAA', 'off']];
      const samples = [];
      try {
        Q.set({ gContactShadows: false, gGI: 'off', gAO: 'off', gScale: 1, gPostAA: 'off', gMSAA: 0, gVignette: 0 }); render();
        for (let cycle = 0; cycle < 10; cycle++) {
          for (const [key, value] of sequence) apply(key, value);
          samples.push({ cycle: cycle + 1, ...memory() });
        }
        const first = samples[1], last = samples.at(-1), retired = records.filter(record => record.retired);
        const leakKinds = Object.keys(last.gl).filter(k => last.gl[k] > first.gl[k]);
        return { samples, events, retired: retired.map(({ composer, ...record }) => record),
          missingDispose: retired.filter(record => record.calls !== 1).map(record => ({ label: record.label, calls: record.calls })),
          missingCopyMaterialDispose: retired.filter(record => record.label === 'copyPass' && record.materialDisposals !== 1).length,
          leakKinds, noGrowth: last.geometries <= first.geometries && last.textures <= first.textures && last.programs <= first.programs && !leakKinds.length,
          resources: Object.fromEntries(Object.entries(resources).map(([k, v]) => [k, { made: v.made, deleted: v.deleted, active: v.active.size }])),
          initial: { hp: Q.initial.hp, pos: Q.initial.pos, score: Q.initial.score },
          unchanged: events.every(e => e.sameBattle && e.hp === Q.initial.hp && JSON.stringify(e.pos) === JSON.stringify(Q.initial.pos) && e.score === Q.initial.score && e.state === 'play' && e.tone === 0 && e.calls > 0) };
      } finally { for (const [name, original] of originals) gl[name] = original; }
    });
    check('10 live graphics cycles preserve battle HP, position, score and tone off', report.cycles.unchanged && report.cycles.samples.length === 10, { cycles: report.cycles.samples.length, events: report.cycles.events.length, unchanged: report.cycles.unchanged });
    check('GPU resource counts plateau after warmup', report.cycles.noGrowth, { samples: report.cycles.samples, leakKinds: report.cycles.leakKinds });
    check('every retired pass and composer copyPass is disposed exactly once', report.cycles.retired.length > 0 && !report.cycles.missingDispose.length && !report.cycles.missingCopyMaterialDispose,
      { retired: report.cycles.retired.length, missingDispose: report.cycles.missingDispose, missingCopyMaterialDispose: report.cycles.missingCopyMaterialDispose });
  }
  check('DOM pointer-lock harness installed before application code', report.contract.harness, report.contract.harness, false);
  check('all historical JS requests used git show', !baseline || report.baselineRewrite.served.length > 20 && !report.baselineRewrite.failures.length, { served: report.baselineRewrite.served.length, failures: report.baselineRewrite.failures }, false);
} catch (error) {
  report.errors.push({ type: 'runner', message: error.stack }); console.error(error);
} finally {
  report.baselineRewrite.served = [...new Set(report.baselineRewrite.served)].sort();
  report.ok = !report.errors.length && !report.missing.length && !report.requestsFailed.length && report.checks.filter(c => c.acceptance).every(c => c.pass);
  fs.writeFileSync(path.join(out, `${tag}.json`), JSON.stringify(report, null, 2));
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
console.log(JSON.stringify({ tag, ok: report.ok, errors: report.errors, missing: report.missing, requestsFailed: report.requestsFailed,
  frames: Object.fromEntries(Object.entries(report.frames).map(([k, v]) => [k, { calls: v.calls, passes: v.passes.length, memory: v.memory, programs: v.programs }])),
  report: path.join(out, `${tag}.json`) }, null, 2));
if (!report.ok) process.exitCode = 1;
