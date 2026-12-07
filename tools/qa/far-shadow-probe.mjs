// T-059: does the far cascade leave a visible density jump at the near-map edge?
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness } from './browserHarness.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const out = path.join(root, 'qa/out/t059'); fs.mkdirSync(out, { recursive: true });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\//, '') || 'index.html';
  const file = path.resolve(root, 'game', tail);
  if (!file.startsWith(path.join(root, 'game') + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
await installBrowserHarness(context);
await context.addInitScript(() => {
  localStorage.setItem('tanki2011.dataVersion', 't058');
  localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'high', gLit: true, gScale: 1, gMSAA: 2, gPostAA: 'off', gAniso: 8, gMipBias: 0, gTexUp: 0,
    gShadows: 2048, gShadowDist: 60, gShadowSoft: 'soft', gAO: 'off', gBloom: false, gSharpen: 0, gVignette: 0, gEnv: false,
    gFog: 'off', gDynLights: false, gTankStyle: 'modern', gPBR: 'full', gDetail: 0, gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1, gFpsLimit: 10, music: false, volume: 0 }));
  localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Far shadow', rank: 12, xp: 0, created: 1,
    equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null }, stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.stack));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.man && __app.play, null, { timeout: 45000 });
  await page.evaluate(async () => {
    __app.manual = true;
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0, tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
    __app.manual = true;
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  const snap = await page.evaluate(async () => {
    const T = await import('three'), a = __app, b = a.battle, R = a.R;
    b.map.group.visible = false; b.fx.clear();
    for (const c of b.scene.children) if (c.isMesh && c !== b.map.group) c.visible = false;
    b.scene.background = new T.Color(0x8a9098);
    b.hemi.intensity = 0.25;
    b.scene.environment = null;
    const floor = new T.Mesh(new T.PlaneGeometry(600, 600), new T.MeshStandardMaterial({ color: 0x9a9a9a, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = 0; floor.receiveShadow = true; b.scene.add(floor);
    const boxMat = new T.MeshStandardMaterial({ color: 0x6a6a6a, roughness: 0.9 });
    for (const [x, z, h] of [[0, -25, 2], [0, -85, 2], [0, -145, 2], [-12, -55, 1], [12, -115, 1]]) {
      const m = new T.Mesh(new T.BoxGeometry(3, h, 3), boxMat); m.position.set(x, h / 2, z); m.castShadow = m.receiveShadow = true; b.scene.add(m);
    }
    b.cam.position.set(0, 90, 40); b.cam.lookAt(0, 0, -85); b.cam.fov = 60; b.cam.aspect = 800 / 450; b.cam.updateProjectionMatrix(); b.cam.updateMatrixWorld();
    a.hud.root.style.visibility = 'hidden';
    b.sunDir.set(0.5, 0.8, 0.3).normalize();
    b.sun.position.copy(new T.Vector3(0, 0, -85)).addScaledVector(b.sunDir, 400);
    b.sun.target.position.set(0, 0, -85);
    b.sunFar.position.copy(new T.Vector3(0, 0, -85)).addScaledVector(b.sunDir, 400);
    b.sunFar.target.position.set(0, 0, -85);
    R.render(b.scene, b.cam);
    return { main: b.sun.shadow.mapSize.toArray(), far: b.sunFar.shadow.mapSize.toArray(), farCast: b.sunFar.castShadow, extent: b.shadowExtent, farExtent: b.shadowFarExtent };
  });
  await page.screenshot({ path: path.join(out, 'far-shadow.png') });
  const data = await page.evaluate(() => __app.R.r.domElement.toDataURL('image/png'));
  fs.writeFileSync(path.join(out, 'far-shadow-canvas.png'), Buffer.from(data.split(',')[1], 'base64'));
  console.log(JSON.stringify({ snap, errors, ok: !errors.length }, null, 2));
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
