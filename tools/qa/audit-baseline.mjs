// T-061 diagnostic baseline. HEADLESS ONLY; no native input or personal profile.
// node tools/qa/audit-baseline.mjs --label baseline-01 [--software]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { installBrowserHarness } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2), value = key => args[args.indexOf(key) + 1];
const label = args.includes('--label') ? value('--label') : 'baseline-01';
const focus = args.includes('--focus') ? value('--focus') : 'full';
const studyBlocks = {
  materials: ['pacing', 'headlamp', 'materials', 'rail'], optics: ['headlamp', 'materials', 'rail'],
  bridge: ['underBridge', 'headlamp'], budget: ['drivingPacing', 'lampBudget'], surface: ['outputPaths', 'propFace'],
  arsenal: ['arsenalTrace'],
  cadence: ['liveCadence'],
};
const study = Object.hasOwn(studyBlocks, focus);
if (!study && !['full', 'visual', 'lighting'].includes(focus)) throw Error('Unknown focus');
if (!/^[a-zA-Z0-9_-]+$/.test(label)) throw Error('Invalid label');
const out = path.join(root, 'qa/out/t061', label);
if (fs.existsSync(path.join(out, 'report.json'))) throw Error('Choose a new label; existing evidence is immutable.');
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(out, 'source'), { recursive: true });
for (const file of ['audit-page.mjs', 'audit-baseline.mjs', 'browserHarness.mjs']) fs.copyFileSync(path.join(root, 'tools/qa', file), path.join(out, 'source', file));
if (study) fs.copyFileSync(path.join(root,'tools/qa/light-study.mjs'),path.join(out,'source/light-study.mjs'));
if (focus === 'cadence') fs.copyFileSync(path.join(root,'tools/qa/frame-recorder.js'),path.join(out,'source/frame-recorder.js'));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const sourceFiles = execFileSync('git', ['ls-files', 'game/js', 'game/assets/tuning', 'tools/qa/audit-page.mjs'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
sourceFiles.push('tools/qa/audit-page.mjs', 'tools/qa/audit-baseline.mjs', 'tools/qa/browserHarness.mjs');
if (study) sourceFiles.push('tools/qa/light-study.mjs');
if (focus === 'cadence') sourceFiles.push('tools/qa/frame-recorder.js');
const sourceHashes = Object.fromEntries([...new Set(sourceFiles)].map(f => [f, createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')]));
const report = { label, focus, revision, started: new Date().toISOString(), node: process.version,
  os: { platform: os.platform(), release: os.release(), cpu: os.cpus()[0]?.model, cores: os.cpus().length },
  viewport: [800, 450], dpr: 1, seed: 6201, sourceHashes,
  safety: { headless: true, personalProfile: false, nativeInput: false, sound: false, maxPages: 1,
    renderSamplesPerVariant: 10, pauseBetweenSamplesMs: 80 },
  errors: [], warnings: [], errorStages: [], missing: [], requestFailures: [], harnessErrors: [], observations: [], shots: [], loads: [], renders: [] };
let stage = 'boot';
const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
const note = (name, data) => { report.observations.push({ name, data }); console.log(`[audit] ${name} ${JSON.stringify(data).slice(0, 600)}`); save(); };
const quantiles = samples => {
  const a = samples.filter(Number.isFinite).sort((a, b) => a - b);
  const q = p => a[Math.min(a.length - 1, Math.floor(p * a.length))] ?? null;
  return { n: a.length, min: a[0] ?? null, p50: q(.5), p95: q(.95), max: a.at(-1) ?? null };
};
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.3ds': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  try {
    let tail = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    if (tail === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    let file;
    if (tail === '/__qa/audit-page.mjs') file = path.join(root, 'tools/qa/audit-page.mjs');
    else if (study && tail === '/__qa/light-study.mjs') file=path.join(root,'tools/qa/light-study.mjs');
    else {
      if (tail.endsWith('/')) tail += 'index.html';
      file = path.resolve(root, 'game', '.' + tail);
      if (!file.startsWith(path.join(root, 'game') + path.sep)) { res.writeHead(403); res.end(); return; }
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(500); res.end(); }
});
let browser, page, watchdog;
async function call(method, ...args) { return page.evaluate(async ({ method, args }) => await window.qa[method](...args), { method, args }); }
async function shot(name) {
  stage = name;
  const { png, metrics } = await call('capture', name), file = `${name}.png`;
  fs.writeFileSync(path.join(out, file), Buffer.from(png, 'base64'));
  report.shots.push({ name, file, metrics }); save(); return metrics;
}
async function load(map, bots = 0, classic = false) {
  const result = await call('load', map, bots, classic); report.loads.push(result);
  note('load', { map, bots, classic, readyMs: result.readyMs, navMs: result.nav.ms, navCasts: result.navCasts,
    texturesWithoutImageAtPlay: result.texturesWithoutImageAtPlay });
}
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const flags = ['--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--num-raster-threads=1'];
  if (args.includes('--software')) flags.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  report.launchArgs = flags;
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: flags, timeout: 30000 });
  report.browserVersion = browser.version();
  watchdog = setTimeout(() => { report.harnessErrors.push('12-minute watchdog'); save(); browser?.close().catch(() => {}); }, 12 * 60 * 1000);
  const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await installBrowserHarness(context);
  await context.addInitScript(() => {
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: () => Promise.reject(new DOMException('Disabled in QA', 'NotAllowedError')), writable: false, configurable: false });
    window.__qaSeed = 6201;
    Math.random = () => { window.__qaSeed = (Math.imul(window.__qaSeed, 1664525) + 1013904223) >>> 0; return window.__qaSeed / 4294967296; };
    let app;
    Object.defineProperty(window, '__app', { get: () => app, set: value => { app = value; value.manual = true; }, configurable: false });
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'custom', gLit: false, gScale: 1,
      gMSAA: 0, gPostAA: 'off', gTexUp: 0, gShadows: 0, gAO: 'off', gContactShadows: false, gGI: 'off', gBloom: false,
      gSharpen: 0, gEnv: false, gFog: 'off', gFpsLimit: 10, gTone: 'off', music: false, volume: 0, sAmbient: false,
      cSpeedFx: 0, cNitroFx: 0, cSpeedFov: 0, cRideMotion: 0, pCamShake: 0, pOutlines: 'off', cMode: 'keyboard' }));
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'QA', rank: 12, xp: 0,
      equip: { hull: 'hornet', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
  });
  page = await context.newPage(); page.setDefaultTimeout(60000);
  page.on('console', m => { if (m.type() === 'error') { report.errors.push(m.text()); report.errorStages.push({ stage, message: m.text() }); } else if (m.type() === 'warning') report.warnings.push(m.text()); });
  page.on('pageerror', e => report.errors.push(e.stack || String(e)));
  page.on('response', r => { if (r.status() >= 400) report.missing.push({ url: r.url(), status: r.status() }); });
  page.on('requestfailed', r => report.requestFailures.push({ url: r.url(), error: r.failure()?.errorText }));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.play && __app.man);
  await page.evaluate(async () => { window.qa = await import('/__qa/audit-page.mjs'); });
  report.environment = await call('info');
  report.software = /swiftshader|llvmpipe|software|basic render/i.test(report.environment.renderer);
  note('environment', report.environment);
  if (!report.environment.harnessLocked || !report.environment.fullscreenBlocked || !report.environment.manual) throw Error('Safety invariant failed');
  if(study) {
    // Sequential; no visible browser, external navigation, native input or screenshots while timing.
    delete report.safety.renderSamplesPerVariant; delete report.safety.pauseBetweenSamplesMs;
    if (focus === 'cadence') await page.addScriptTag({path:path.join(root, 'tools/qa/frame-recorder.js')});
    await page.evaluate(async()=>{window.study=await import('/__qa/light-study.mjs');});
    for(const name of ['start', ...studyBlocks[focus]]) {
      stage=name;const part=await page.evaluate(async k=>await window.study[k](),name);
      for(const [id,png] of Object.entries(part.images||{})){fs.writeFileSync(path.join(out,id+'.png'),Buffer.from(png,'base64'));report.shots.push({name:id,file:id+'.png'});}
      delete part.images;report[name]=part;save();console.log('[study]',name,JSON.stringify(part.stats||part.results||part.measurements?.map(v=>[v.id,v.lum])||part).slice(0,900));
    }
  } else {
  await page.screenshot({ path: path.join(out, 'ui-menu.png') });
  if (focus === 'full') {
    for (let i = 0; i < 3; i++) await load('summer_2042', 0, true);
    report.collision = await call('collisionProfile'); note('collision-builder', report.collision);
  }
  await load('summer_2042', 0, false); await call('bridgePose');
  await shot('map-lit-baseline');
  if (focus === 'lighting') {
    const initial = await call('lightDirections'); await shot('sun-no-shadows-initial');
    await call('graphics', { gShadows: 1024 });
    const on = await call('lightDirections'); await shot('sun-shadows-on');
    await call('graphics', { gShadows: 0 });
    const restored = await call('lightDirections'); await shot('sun-no-shadows-return');
    const diff = await call('compare', 'sun-no-shadows-initial', 'sun-no-shadows-return');
    report.lightDirection = { initial, on, restored, diff }; note('sun-direction', report.lightDirection);
  }
  if (focus !== 'lighting') {
  if (focus === 'full') {
    report.cpuIdle = await call('cpuFrames', 240);
    note('cpu-idle', { ms: quantiles(report.cpuIdle.samples), casts: report.cpuIdle.casts });
  }
  const renderVariants = [
    ['lit', {}], ['near-shadow', { gShadows: 1024 }], ['two-shadows', { gShadows: 1024, gShadowFar: true }],
    ['ao', { gAO: 'gtao' }], ['contact', { gContactShadows: true }],
    ['ao-contact', { gAO: 'gtao', gContactShadows: true }], ['gi', { gGI: 'ssgi' }],
    ['high-fixed-resolution', { gShadows: 2048, gShadowFar: true, gAO: 'gtao', gContactShadows: true, gMSAA: 4, gEnv: true }],
  ];
  for (const [name, overrides] of renderVariants) {
    await call('graphics', overrides); await call('renderSample'); await call('renderSample');
    const samples = [];
    for (let i = 0; i < 10; i++) { samples.push(await call('renderSample')); await page.waitForTimeout(80); }
    const metrics = await shot(`render-${name}`);
    const row = { name, overrides, samples, submit: quantiles(samples.map(s => s.submitMs)),
      completed: quantiles(samples.map(s => s.completedMs)), gpu: quantiles(samples.map(s => s.gpuMs)), metrics };
    report.renders.push(row); note('render', { name, calls: metrics.calls, triangles: metrics.triangles, submit: row.submit, completed: row.completed, gpu: row.gpu });
  }
  if (focus === 'full') {
  await call('graphics', { gMSAA: 2 }); await shot('exposure-1');
  await call('graphics', { gMSAA: 2, gExposure: 1.8 }); await shot('exposure-18');
  report.exposure = await call('compare', 'exposure-1', 'exposure-18'); note('exposure-off-tone', report.exposure);
  report.skin = await call('skinComparison'); note('live-skin', report.skin);
  }
  report.pickups = [];
  for (const style of ['classic', 'lit', 'gi']) {
    const frames = [{ state: await call('pickupStart', style), frame: 1 }];
    await shot(`pickup-${style}-001`);
    for (const [count, at] of [[29, 30], [36, 66], [67, 133]]) {
      const s = await call('advance', count), visibility = await call('pickupVisibility');
      frames.push({ state: s, frame: at, visibility }); await shot(`pickup-${style}-${String(at).padStart(3, '0')}`);
    }
    report.pickups.push({ style, frames }); await call('pickupEnd'); note('pickup', { style, frames });
  }
  if (focus === 'visual') {
    report.pickupControls = [];
    for (const style of ['lit', 'gi']) {
      stage = `control-${style}-setup`;
      await call('pickupStart', style); await call('advance', 65);
      await shot(`control-${style}-before`);
      const before = await call('pickupVisibility');
      const intervention = await call('pickupShaderControl');
      const errorCountBefore = report.errors.length;
      await shot(`control-${style}-after`);
      const after = await call('pickupVisibility');
      await page.waitForTimeout(100);
      report.pickupControls.push({ style, before, intervention, after, newErrorsAfter: report.errors.length - errorCountBefore });
      await call('pickupEnd'); note('pickup-control', report.pickupControls.at(-1));
    }
    stage = 'shadow-fixture';
    await call('graphics'); await call('bridgePose');
    const fixture = await call('shadowFixture');
    for (const frame of fixture.frames) {
      fs.writeFileSync(path.join(out, `${frame.name}.png`), Buffer.from(frame.png, 'base64'));
      report.shots.push({ name: frame.name, file: `${frame.name}.png`, metrics: frame.metrics });
      delete frame.png;
    }
    report.contactFixture = fixture; note('contact-fixture', { roi: fixture.roi, conditions: fixture.conditions });
    report.weaponVisuals = [];
    for (const turret of ['twins', 'ricochet', 'railgun']) {
      await call('graphics'); await call('equip', turret); await call('beginShot');
      await call('advance', turret === 'railgun' ? 70 : 10);
      const state = await call('shotState'); await shot(`weapon-${turret}`);
      report.weaponVisuals.push({ turret, state }); note('weapon-visual', { turret, state });
    }
  }
  if (focus === 'full') {
  await call('graphics'); report.weapons = [];
  for (const turret of ['twins', 'ricochet', 'railgun']) {
    await call('equip', turret);
    const first = await call('beginShot'); await call('advance', turret === 'railgun' ? 70 : 10);
    const flight = await call('shotState'); await shot(`weapon-${turret}`);
    const snapshot = await call('snapshotSequence', turret === 'railgun' ? 360 : 150);
    report.weapons.push({ turret, first, flight, snapshot }); note('weapon', { turret, flight, snapshot });
  }
  await load('summer_2042', 3, true);
  report.cpuBots = await call('cpuFrames', 240); note('cpu-bots', { ms: quantiles(report.cpuBots.samples), casts: report.cpuBots.casts });
  for (const map of ['summer_sandal', 'winter_2042']) {
    await load(map, 0, true); await shot(map);
  }
  }
  }
  }
  report.finalEnvironment = await call('info');
  await call('cleanup');
} catch (e) {
  report.harnessErrors.push(e.stack || String(e)); console.error(e);
} finally {
  clearTimeout(watchdog);
  if (browser) { try { await browser.close(); report.safety.browserClosed = true; } catch (e) { report.harnessErrors.push(String(e)); } }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); report.safety.serverClosed = true;
  report.finished = new Date().toISOString();
  report.captureComplete = !report.harnessErrors.length;
  report.runtimeClean = !report.errors.length && !report.missing.length && !report.requestFailures.length;
  save();
}
console.log(JSON.stringify({ out, captureComplete: report.captureComplete, runtimeClean: report.runtimeClean,
  errors: report.errors, harnessErrors: report.harnessErrors, missing: report.missing, renderer: report.environment?.renderer }));
if (!report.captureComplete || !report.runtimeClean) process.exitCode = 1;
