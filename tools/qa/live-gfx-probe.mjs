// T-060: every graphics option must apply during a battle without a restart.
// One page, fixed camera, no native pointer lock. Run:
//   $env:CHROME_EXE='C:\Program Files\Google\Chrome\Application\chrome.exe'; node tools/qa/live-gfx-probe.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness, sendKey } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const label=process.argv.includes('--label')?process.argv[process.argv.indexOf('--label')+1]:'live';
if(!/^[a-zA-Z0-9_-]+$/.test(label))throw Error('Invalid label');
const out = path.join(root, 'qa/out/t060',label);
if (fs.existsSync(path.join(out, 'live-gfx.json'))) throw Error('Choose a new label; existing evidence is immutable.');
fs.mkdirSync(out, { recursive: true });
const launchArgs = ['--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync'];
if (!process.argv.includes('--hardware')) launchArgs.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
const report = { label, launchArgs, errors: [], warnings: [], requestFailures: [], missing: [], checks: [], shots: [],
  safety: { headless: true, personalProfile: false, nativeInput: false, sound: false } };
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
report.codeSHA256=Object.fromEntries(['tools/qa/live-gfx-probe.mjs','tools/qa/browserHarness.mjs'].map(n=>[n,digest(fs.readFileSync(path.join(root,n)))]));
const check = (name, pass, detail) => { report.checks.push({ name, pass: !!pass, detail }); console.log(pass ? 'PASS' : 'FAIL', name, detail ?? ''); };
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\//, '') || 'index.html';
  if (tail === 'favicon.ico') { res.writeHead(204); res.end(); return; }
  const rel = 'game/' + tail, file = path.resolve(root, rel);
  if (!file.startsWith(path.join(root, 'game') + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if(rel.startsWith('game/js/')||rel.startsWith('game/assets/tuning/')){
    const bytes=fs.readFileSync(file),h=digest(bytes);
    if(report.codeSHA256[rel]&&report.codeSHA256[rel]!==h)report.errors.push('Input changed during live-gfx: '+rel);
    report.codeSHA256[rel]=h;res.end(bytes);return;
  }
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const executablePath = process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await chromium.launch({ headless: true, executablePath, args: launchArgs });
report.browserVersion = browser.version();
const context = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
const origin=`http://127.0.0.1:${server.address().port}/`;
await context.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
await installBrowserHarness(context);
await context.addInitScript(() => {
  Object.defineProperty(Element.prototype, 'requestFullscreen', { value: () => Promise.reject(new DOMException('Disabled in QA', 'NotAllowedError')), writable: false, configurable: false });
  localStorage.setItem('tanki2011.dataVersion', 't058');
  localStorage.setItem('tanki2011.settings.v3', JSON.stringify({
    gPreset: 'high', gLit: true, gScale: 1, gMSAA: 2, gPostAA: 'off', gAniso: 8, gMipBias: 0, gTexUp: 0,
    gShadows: 2048, gShadowDist: 60, gShadowSoft: 'soft', gAO: 'off', gAOStrength: 0.5,
    gBloom: false, gBloomStrength: 0.2, gSharpen: 0, gVignette: 0, gEnv: true, gFog: 'off',
    gDynLights: true, gTankStyle: 'modern', gPBR: 'full', gDetail: 0, gFx: 'medium', gDecals: true,
    gSky: true, gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1, gFpsLimit: 10, music: false, volume: 0,
  }));
  localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Проверка', rank: 12, xp: 0, created: 1,
    equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
    stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
});
const page = await context.newPage();
page.on('pageerror', e => report.errors.push(e.stack));
page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); else if (m.type() === 'warning') report.warnings.push(m.text()); });
page.on('response', r => { if (r.status() >= 400) report.missing.push(r.url() + ': ' + r.status()); });
page.on('requestfailed', r => report.requestFailures.push({ url: r.url(), error: r.failure()?.errorText }));
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.man && __app.play, null, { timeout: 45000 });
  report.environment = await page.evaluate(() => ({ renderer: __app.gpuName, audioMuted: __app.settings.get('volume') === 0,
    pointerLockMock: Object.getOwnPropertyDescriptor(Element.prototype, 'requestPointerLock')?.writable === false,
    fullscreenBlocked: Object.getOwnPropertyDescriptor(Element.prototype, 'requestFullscreen')?.writable === false }));
  if (!report.environment.audioMuted || !report.environment.pointerLockMock || !report.environment.fullscreenBlocked) throw Error('Safety invariant failed');
  await page.evaluate(async () => {
    __app.manual = true;
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0,
      tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
    __app.manual = true;
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  const base = await page.evaluate(() => {
    const b = __app.battle, p = b.player, V = p.curPos.constructor;
    p.spawn(new V(-17.5, 9, -17.5), 0); p.activate(); p.setOpacity(1);
    for (let i = 0; i < 60; i++) { p.physicsStep(1 / 60); b.physics.step(1 / 60); p.postStep(); }
    p.update(0, 1); b.tcam.mode = 'fixed';
    const target = new V(-17.5, 10, -17.5), offsets = [[6, 4, 7], [-6, 4, 7], [6, 4, -7], [-6, 4, -7]];
    const camera = offsets.map(o => target.clone().add(new V(...o))).find(c => b.physics.visible(target, c));
    b.tcam.free.pos.copy(camera); b.tcam.focus.copy(target); b.updateCamera(1 / 60);
    b.cam.position.copy(camera); b.cam.lookAt(target); b.cam.updateMatrixWorld();
    __app.hud.root.style.visibility = 'hidden';
    __app.R.render(b.scene, b.cam);
    return { hp: p.hp, pos: p.curPos.toArray(), state: b.state, tone: __app.R.r.toneMapping, preset: __app.settings.get('gPreset') };
  });
  check('battle started with tone mapping off', base.state === 'play' && base.tone === 0, base);
  const contact = await page.evaluate(() => {
    const p = __app.battle.player; p.update(1 / 60, 1);
    return { visible: !!p.contactShadow?.visible, y: p.contactShadow?.position.y,
      geometric: !!__app.R.passes.contact,
      normalY: p.contactShadow ? new (p.curPos.constructor)(0, 0, 1).applyQuaternion(p.contactShadow.quaternion).y : null };
  });
  check('geometric contact replaces the fallback blob', contact.geometric && !contact.visible, contact);
  await sendKey(page, 'press', 'KeyF');
  const lightsOn = await page.evaluate(() => { const b = __app.battle; b.handleKeys(1 / 60); __input.pressed.clear(); return b.player.headlights; });
  await sendKey(page, 'press', 'KeyF');
  const lightsOff = await page.evaluate(() => { const b = __app.battle; b.handleKeys(1 / 60); __input.pressed.clear(); return b.player.headlights; });
  check('F toggles the player headlights', lightsOn === true && lightsOff === false, { lightsOn, lightsOff });

  // Each entry changes one setting and verifies that the battle object, HP and position survive.
  const changes = [
    ['gLit', false], ['gLit', true], ['gTankStyle', 'classic'], ['gTankStyle', 'modern'],
    ['gPBR', 'classic'], ['gPBR', 'full'], ['gShadows', 0], ['gShadows', 2048], ['gShadows', 4096], ['gShadows', 2048],
    ['gShadowDist', 120], ['gShadowDist', 60], ['gShadowSoft', 'hard'], ['gShadowSoft', 'soft'],
    ['gShadowFar', false], ['gShadowFar', true],
    ['gAO', 'gtao'], ['gAO', 'off'], ['gBloom', true], ['gBloom', false],
    ['gContactShadows', false], ['gContactShadows', true], ['gContactStrength', 1], ['gContactStrength', 0.65],
    ['gGI', 'ssgi'], ['gGIStrength', 1], ['gGIStrength', 0], ['gGI', 'off'],
    ['gFog', 'normal'], ['gFog', 'off'], ['gSky', false], ['gSky', true],
    ['gEnv', false], ['gEnv', true], ['gDynLights', false], ['gDynLights', true],
    ['gFx', 'low'], ['gFx', 'high'], ['gDecals', false], ['gDecals', true],
    ['gAniso', 16], ['gAniso', 8], ['gMipBias', -0.5], ['gMipBias', 0],
    ['gDetail', 0.8], ['gDetail', 0], ['gTexUp', 2], ['gTexUp', 0], ['gScale', 0.8], ['gScale', 1],
    ['gMSAA', 0], ['gMSAA', 2], ['gPostAA', 'fxaa'], ['gPostAA', 'off'],
    ['gExposure', 1.2], ['gExposure', 1], ['gSaturation', 1.2], ['gSaturation', 1],
    ['gContrast', 1.1], ['gContrast', 1], ['gVignette', 0.2], ['gVignette', 0],
    ['gSharpen', 0.5], ['gSharpen', 0], ['gTone', 'agx'], ['gTone', 'off'],
  ];
  for (const [k, v] of changes) {
    const r = await page.evaluate(async ({ k, v }) => {
      const a = __app, b = a.battle, p = b.player;
      a.settings.setGfx(k, v);
      await new Promise(resolve => setTimeout(resolve, k === 'gTexUp' ? 600 : 40));
      if (k === 'gLit') p.update(0.001, 1);
      a.R.render(b.scene, b.cam);
      const flat = o => [].concat(o?.material || []).map(m => m.type);
      return { sameBattle: a.battle === b, state: b.state, hp: p.hp, pos: p.curPos.toArray(),
        hull: flat(p.hullMesh), map: flat(b.map.group.children[0]),
        lights: b.fx.lights.length, lit: b.fx.lit, decals: b.fx.decalsOn,
        tone: a.R.r.toneMapping, fog: !!b.scene.fog, env: !!b.scene.environment,
        aniso: (await import('./js/gfx/texquality.js')).TQ.aniso,
        pixelRatio: a.R.pixelRatio, ao: !!a.R.passes.ao,
        farCast: !!b.sunFar?.castShadow, farSize: b.sunFar?.shadow.mapSize.x, farExtent: b.shadowFarExtent,
        shadowSize: b.sun?.shadow.mapSize.x, lightPower: b.fx.lights.reduce((s, l) => s + l.intensity, 0),
        contact: !!p.contactShadow?.visible, contactPass: !!a.R.passes.contact, giPass: !!a.R.passes.gi };
    }, { k, v });
    const ok = r.sameBattle && r.state === 'play' && r.hp === base.hp && JSON.stringify(r.pos) === JSON.stringify(base.pos);
    check(`live ${k}=${v}`, ok, r);
  }

  const far = await page.evaluate(() => {
    const b = __app.battle;
    return { main: b.sun.castShadow, far: !!b.sunFar?.castShadow, farSize: b.sunFar?.shadow.mapSize.x,
      farExtent: b.shadowFarExtent, mainSize: b.sun.shadow.mapSize.x, mainExtent: b.shadowExtent };
  });
  check('far shadow cascade is active beyond the near extent', far.main && far.far && far.farSize >= 512 && far.farExtent >= 120, far);

  // Tone mapping is opt-in and presets must never re-enable it.
  const tone = await page.evaluate(async () => {
    const a = __app;
    a.settings.setGfx('gTone', 'agx'); const explicit = a.settings.get('gTone');
    a.settings.applyPreset('high'); const afterPreset = a.settings.get('gTone');
    a.settings.applyPreset('classic'); const afterClassic = a.settings.get('gTone');
    return { explicit, afterPreset, afterClassic, touched: a.settings.get('gToneTouched') };
  });
  check('presets preserve an explicit tone mapping choice', tone.explicit === 'agx' && tone.afterPreset === 'agx' && tone.afterClassic === 'agx', tone);
  await page.evaluate(() => { __app.settings.applyPreset('high'); __app.settings.setGfx('gTone', 'off'); });
  const marker = await page.evaluate(() => {
    const a = __app, b = a.battle, before = b.player.curPos.toArray();
    b.tcam.mode = 'follow'; a.hud.root.style.visibility = '';
    const states = [];
    for (const mode of ['stable', 'geometry']) {
      a.settings.set('pGunMarker', mode); b.updateAim(); a.hud.updateAim(1 / 60, false);
      states.push({ mode, visible: !a.hud.markEl.classList.contains('hidden'), cls: a.hud.markEl.className });
    }
    a.settings.set('pGunMarker', 'stable'); a.hud.root.style.visibility = 'hidden'; b.tcam.mode = 'fixed';
    return { states, noDistanceNode: !a.hud.markEl.querySelector('.dist'),
      retiredOptionAbsent: !Object.keys(a.settings.v).some(k => /rangefinder/i.test(k)),
      sameBattle: a.battle === b, samePosition: JSON.stringify(before) === JSON.stringify(b.player.curPos.toArray()) };
  });
  check('both live marker modes retain the circle and distance feature is removed', marker.states.every(s => s.visible) && marker.noDistanceNode && marker.retiredOptionAbsent && marker.sameBattle && marker.samePosition, marker);

  // Actual pickup path (not just the helper): box animation, lights, headlights and decals.
  const integration = await page.evaluate(async () => {
    const b = __app.battle, p = b.player, V = p.curPos.constructor;
    b.fx.clear();
    const fake = { type: 'armorup', pos: new V(-17.5, 9, -10), taken: false };
    const before = b.fx.extra.length,boxesBefore=p.boxes||0;
    b.bonuses.pickup(p, fake);
    const mesh = b.scene.children.at(-1), y0 = mesh.position.y;
    b.bonuses.pickup(p, fake); // A taken box cannot issue a second award/cue.
    b.fx.update(1/6);
    const mid = { rise: mesh.position.y - y0, opacity: mesh.material.opacity, size:mesh.scale.x, attached:mesh.parent===b.scene,
      depthWrite:mesh.material.depthWrite,shared:mesh.material===b.bonuses.mats.get('armorup'),award:(p.boxes||0)-boxesBefore };
    b.fx.update(1/6);
    mid.extra = b.fx.extra.length - before;
    p.setHeadlights(true); const on = p.headlight.intensity;
    p.setHeadlights(false); const off = p.headlight.intensity;
    const n0 = b.fx.decals.length;
    b.impact(new V(-17.5, 10, -17.5), new V(0, 1, 0), 'smoky', { fxMod: 0 }, true);
    const tank = b.fx.decals.length;
    b.impact(new V(-17.5, 10, -17.5), new V(0, 1, 0), 'smoky', { fxMod: 0 }, false);
    const surface = b.fx.decals.length;
    b.fx.bigExplosion(new V(-17.5, 12, -17.5), null);
    const air = b.fx.decals.length;
    const ground = b.physics.cast(new V(-17.5, 12, -17.5), new V(0, -1, 0), 8, { staticOnly: true });
    b.fx.bigExplosion(new V(-17.5, 12, -17.5), ground);
    const grounded = b.fx.decals.length;
    const slope = new V(0.25, 0.95, 0.1).normalize(), p0 = new V(-17.5, 9.2, -17.5);
    b.fx.scorch(p0, slope, 2);
    const d = b.fx.decals.at(-1), dn = new V(0, 0, 1).applyQuaternion(d.m.quaternion);
    const normalDot = dn.dot(slope);
    return { mid, removed: !mesh.parent, headlights: [on, off],
      decals: { n0, tank, surface, air, grounded, normalDot } };
  });
  check('actual pickup rises and shrinks while opaque, grants once and leaves no mesh at one third of a second',
    integration.mid.rise>0 && Math.abs(integration.mid.size-.5)<1e-6 && integration.mid.opacity===1 && integration.mid.attached &&
    integration.mid.depthWrite && integration.mid.shared && integration.mid.award===1 && integration.mid.extra===0 && integration.removed, integration);
  check('headlights toggle and decals never land on a tank or in the air',
    integration.headlights[0] > 0 && integration.headlights[1] === 0 &&
    integration.decals.tank === integration.decals.n0 && integration.decals.surface === integration.decals.n0 + 1 &&
    integration.decals.air === integration.decals.surface && integration.decals.grounded === integration.decals.surface + 1 &&
    integration.decals.normalDot > 0.99, integration);

  const realPickup = await page.evaluate(() => {
    const b = __app.battle, p = b.player;
    b.fx.clear();
    const region = b.map.bonusRegions.find(r => r.types.includes('armorup')) || b.map.bonusRegions[0];
    if (!region) return null;
    b.bonuses.drop('armorup', region);
    const box = b.bonuses.boxes.at(-1);
    box.landed = true; box.pos.copy(p.root.position); box.pos.y += 0.1; box.group.position.copy(box.pos);
    const beforeBoxes = b.bonuses.boxes.length, beforeExtra = b.fx.extra.length;
    b.bonuses.update(1 / 60);
    const out = { beforeBoxes, afterBoxes: b.bonuses.boxes.length, extra: b.fx.extra.length - beforeExtra, taken: box.taken, removed: !box.group.parent };
    b.fx.update(2.3);
    return out;
  });
  check('real box pickup removes its group and starts the visual animation',
    !!realPickup && realPickup.afterBoxes === realPickup.beforeBoxes - 1 && realPickup.extra === 1 && realPickup.taken && realPickup.removed, realPickup);

  // Drop the real player body onto every map spawn from 20 m. This catches the
  // "tank sinks into a flat multi-prop platform" class of collision bugs.
  const drops = await page.evaluate(() => {
    const b = __app.battle, p = b.player, out = [];
    const minY = b.map.bounds.min.y;
    for (const s of b.map.spawns.slice(0, 24)) {
      const start = s.pos.clone(); start.y += 20;
      p.spawn(start, 0); p.activate(); p.setOpacity(1);
      Object.assign(p.input, { throttle: 0, steer: 0, turret: 0, fire: false, turretTo: null, gunPitch: null });
      for (let i = 0; i < 180; i++) { p.physicsStep(1 / 60); b.physics.step(1 / 60); p.postStep(); }
      out.push({ y: p.curPos.y, ground: s.pos.y, minY, x: p.curPos.x, z: p.curPos.z });
    }
    return out;
  });
  const badDrops = drops.filter(d => !Number.isFinite(d.y) || d.y < d.ground - 3 || d.y < d.minY + 1);
  check('tank dropped from 20 m lands on every tested spawn without falling through', drops.length >= 10 && badDrops.length === 0, { tested: drops.length, bad: badDrops.slice(0, 5) });

  await page.screenshot({ path: path.join(out, 'live-gfx.png') }); report.shots.push('live-gfx.png');
  await page.evaluate(() => {
    const b = __app.battle, p = b.player, V = p.curPos.constructor;
    // The drop test moved the player; put the real hull back under the close-up camera.
    p.spawn(new V(-17.5, 9, -17.5), 0); p.activate(); p.setOpacity(1); p.update(0, 1);
    b.cam.position.set(-21.5, 10.6, -12.5); b.cam.lookAt(-17.5, 9.6, -17.5); b.cam.updateMatrixWorld();
    __app.R.render(b.scene, b.cam);
  });
  await page.screenshot({ path: path.join(out, 'tank-closeup.png') }); report.shots.push('tank-closeup.png');

  // Night + headlights + nitro screen cue. This starts a second battle in the same page.
  await page.evaluate(async () => {
    __app.manual = true;
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0,
      tod: { preset: 'night', elev: 38, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'proc' } });
    __app.manual = true;
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  const night = await page.evaluate(async () => {
    const a = __app, b = a.battle, p = b.player, V = p.curPos.constructor;
    p.spawn(new V(-17.5, 9, -17.5), 0); p.activate(); p.setOpacity(1);
    for (let i = 0; i < 30; i++) { p.physicsStep(1 / 60); b.physics.step(1 / 60); p.postStep(); }
    p.update(0, 1); b.tcam.mode = 'fixed';
    const target = new V(-17.5, 10, -17.5), camera = new V(-23.5, 14, -10.5);
    b.tcam.free.pos.copy(camera); b.tcam.focus.copy(target); b.updateCamera(1 / 60);
    b.cam.position.copy(camera); b.cam.lookAt(target); b.cam.updateMatrixWorld();
    p.setHeadlights(true); p.effects.nitro = 0; b.updateScreenFx(); a.R.render(b.scene, b.cam);
    return { headlight: p.headlight?.intensity, speedFx: a.R.speedFx, nitroFx: a.R.nitroFx, exposure: b.scene.userData.exposure };
  });
  await page.screenshot({ path: path.join(out, 'night-headlights.png') }); report.shots.push('night-headlights.png');
  const nitro = await page.evaluate(() => {
    const a = __app, b = a.battle, p = b.player;
    p.effects.nitro = 5; p.body.setLinvel({ x: 0, y: 0, z: -p.hs.speed }, true);
    b.tcam.mode = 'follow';
    for (let i = 0; i < 60; i++) b.updateScreenFx(1 / 60);
    b.tcam.mode = 'fixed'; a.R.render(b.scene, b.cam);
    return { speedFx: a.R.speedFx, nitroFx: a.R.nitroFx };
  });
  await page.screenshot({ path: path.join(out, 'night-nitro.png') }); report.shots.push('night-nitro.png');
  await page.evaluate(() => { const b = __app.battle; b.player.setHeadlights(false); b.player.effects.nitro = 0; b.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.updateScreenFx(); __app.R.render(b.scene, b.cam); });
  await page.screenshot({ path: path.join(out, 'night-off.png') }); report.shots.push('night-off.png');
  check('night headlights are on and the nitro cue is active separately', night.headlight > 0 && night.speedFx < 0.001 && night.nitroFx === 0 && nitro.speedFx > 0 && nitro.nitroFx > 0, { night, nitro });

  // Isolate camera/barrel parallax high above the real map. These are real
  // Rapier colliders and real input/weapon paths, not mocked raycast results.
  report.aim = await page.evaluate(async () => {
    const { RAPIER, groups, G_STATIC } = await import('./js/game/physics.js');
    const { steeringPoint } = await import('./js/game/aiming.js');
    const T = await import('three'), a = __app, b = a.battle, p = b.player, ph = b.physics;
    const input = __input, rows = [], colliders = [];
    const collider = (x,y,z,hx,hy,hz) => {
      const c = ph.world.createCollider(RAPIER.ColliderDesc.cuboid(hx,hy,hz).setTranslation(x,y,z)
        .setCollisionGroups(groups(G_STATIC,0xffff)),ph.staticBody);
      ph.owners.set(c.handle,{kind:'static'});colliders.push(c);return c;
    };
    collider(0,99,0,20,1,20); const near=collider(0,104,-.3,10,5,.1);collider(0,104,-90,10,5,.2);
    const setup = (mode) => {
      a.settings.setMany({cMode:'mouse',pGunMarker:mode,cSpeedFx:0,cNitroFx:0,cNitroFov:0});
      p.spawn(new T.Vector3(0,100,0),0);p.activate();p.setOpacity(1);
      near.setEnabled(false);
      for(let i=0;i<180;i++){p.physicsStep(1/60);ph.step(1/60);p.postStep();}
      p.update(0,1);p.gunPitch=0;p.turretYaw=0;p.update(0,1);
      const pivot=p.turretPivot.getWorldPosition(new T.Vector3());
      b.cam.position.copy(pivot).add(new T.Vector3(0,.5,8));
      b.cam.lookAt(b.cam.position.clone().add(new T.Vector3(0,-.2,-1)));b.cam.updateMatrixWorld();
      b.tcam.mode='follow';b.tcam.oYaw=0;b.tcam.oPitch=0;b.tcam.sniper=false;
      b.aimDepthState=null;b.aimDepthKey=null;input.enabled=true;input.down.clear();input.pressed.clear();
      a.hud.root.style.visibility='';
      near.setEnabled(true);ph.step(1/60);p.postStep();
    };
    const circle=()=>{b.updateAim();a.hud.updateAim(1/60,false);return a.hud.markEl.style.transform;};
    try {
      setup('stable');const stableNear=circle();near.setEnabled(false);ph.step(1/60);p.postStep();const stableFar=circle();
      setup('geometry');const geometryNear=circle();near.setEnabled(false);ph.step(1/60);p.postStep();const geometryFar=circle();
      for(const hz of [30,60,144]){
        setup('stable');b.readPlayerInput(1/hz);
        const firstState=JSON.stringify(b.aimDepthState);b.updateAim();
        const noDoubleStep=firstState===JSON.stringify(b.aimDepthState);
        const before=p.input.gunPitch;near.setEnabled(false);ph.step(1/60);p.postStep();
        b.readPlayerInput(1/hz);const first=p.input.gunPitch,trace=[];
        for(let i=0;i<Math.ceil(.8*hz);i++){
          b.readPlayerInput(1/hz);b.updateAim();
          trace.push({time:(i+1)/hz,requestedPitch:p.input.gunPitch,steering:b.aimSteering.toArray(),
            hit:b.aimPoint.toArray(),marker:b.gunMarker.point.toArray()});
          input.endFrame();
        }
        const pivot=p.turretPivot.getWorldPosition(new T.Vector3()),muzzle=p.worldMuzzle(0);
        const raw=steeringPoint(b.cam.position,new T.Vector3(0,0,-1),b.aimPoint,pivot,pivot.distanceTo(muzzle));
        // Independent physical oracle: rotate the ACTUAL local muzzle to the
        // requested yaw and check that its elevated ray intersects raw. Using
        // the old current-muzzle helper here would test the removed feedback loop.
        const up=new T.Vector3(0,1,0),fwd=new T.Vector3(0,0,-1).applyQuaternion(p.curQuat);
        const yaw=p.input.turretTo-Math.atan2(-fwd.x,-fwd.z);
        const pivotWorld=p.hullPart.mount.clone().applyQuaternion(p.curQuat).add(p.curPos);
        const src=p.turretPart.muzzles[0].clone().applyAxisAngle(up,yaw).applyQuaternion(p.curQuat).add(pivotWorld);
        const local=raw.clone().sub(src).applyQuaternion(p.curQuat.clone().invert());
        const target=Math.atan2(local.y,Math.hypot(local.x,local.z));
        const projected=new T.Vector3(0,Math.sin(p.input.gunPitch),-Math.cos(p.input.gunPitch)).applyAxisAngle(up,yaw);
        const physicalMiss=local.clone().cross(projected).length();
        // Capture a real hitscan shot in a transition pose. Its endpoint must
        // equal the unfiltered weapon prediction; its direction is the barrel.
        p.gunPitch=Math.min(.1,Math.max(-.1,first));p.update(0,1);
        const expected=p.weapon.predict(),axis=p.weapon.barrelDir(p.turretDir());let shot=null;
        const original=p.weapon.networkShot;
        p.weapon.networkShot=(origin,direction,end)=>{shot={direction:direction.clone(),end:end?.clone()};};
        try{p.weapon.shoot();}finally{p.weapon.networkShot=original;}
        rows.push({hz,noDoubleStep,nearPitch:before,firstPitch:first,targetPitch:target,finalPitch:p.input.gunPitch,
          physicalMiss,exactFinal:Math.abs(p.input.gunPitch-target)<1e-9 && physicalMiss<1e-5 && local.dot(projected)>0,
          firstJump:Math.abs(first-before),oldJump:Math.abs(target-before),
          shotFollowsBarrel:!!shot&&shot.direction.dot(axis)>.999999,
          shotMatchesPrediction:!!shot?.end&&shot.end.distanceTo(expected.point)<1e-4,trace});
      }
      return {stableNear,stableFar,geometryNear,geometryFar,rows};
    } finally {
      for(const c of colliders){ph.owners.delete(c.handle);ph.world.removeCollider(c,true);}
      a.settings.setMany({pGunMarker:'stable',cSpeedFx:.2,cNitroFx:.35});a.hud.root.style.visibility='hidden';
    }
  });
  check('stable circle ignores real cover depth while geometry mode retains its intersection',
    report.aim.stableNear===report.aim.stableFar && report.aim.geometryNear!==report.aim.geometryFar,
    {stableNear:report.aim.stableNear,stableFar:report.aim.stableFar,geometryNear:report.aim.geometryNear,geometryFar:report.aim.geometryFar});
  check('real cover release converges exactly at 30/60/144 Hz without a duplicate depth step',
    report.aim.rows.every(r=>r.noDoubleStep&&r.exactFinal&&r.firstJump<r.oldJump*.5),report.aim.rows.map(({trace,...r})=>r));
  check('real shots follow the barrel and the unsmoothed collision prediction during cover release',
    report.aim.rows.every(r=>r.shotFollowsBarrel&&r.shotMatchesPrediction),report.aim.rows.map(({trace,...r})=>r));

  check('no console errors or failed assets', !report.errors.length && !report.missing.length && !report.requestFailures.length,
    { errors: report.errors, missing: report.missing, requestFailures: report.requestFailures });
} catch (error) {
  report.errors.push(error.stack); console.error(error);
} finally {
  try { await browser.close(); report.safety.browserClosed = true; } catch (e) { report.errors.push(String(e)); }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); report.safety.serverClosed = true;
  report.ok = report.checks.every(c => c.pass) && !report.errors.length && !report.missing.length && !report.requestFailures.length;
  fs.writeFileSync(path.join(out, 'live-gfx.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exitCode = 1;
