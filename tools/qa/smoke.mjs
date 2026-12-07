#!/usr/bin/env node
// v9 QA smoke run: starts a static http server + headless Chromium, drives the game through
// menu -> hangar -> battles (several maps / modes) -> graphics presets on the fly -> Esc -> leave -> re-enter.
// Collects console errors / page errors / failed requests / draw calls / frame time / load time / screenshots.
// Usage: node tools/qa/smoke.mjs --root . --out /data/qa/smoke [--maps 3|all|id1,id2] [--quick] [--seconds 20]
// Exit code: 0 = ok, 1 = errors found, 2 = harness failure.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { installBrowserHarness } from './browserHarness.mjs';

const require = createRequire(import.meta.url);
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => {
  if (v.startsWith('--')) a.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return a;
}, []));
const ROOT = path.resolve(args.root || '.');
const GAME = fs.existsSync(path.join(ROOT, 'game', 'index.html')) ? path.join(ROOT, 'game') : ROOT;
const OUT = path.resolve(args.out || 'qa/out/smoke');
const QUICK = !!args.quick;
const MINIMUM = !!args.minimum;
const SECONDS = +(args.seconds || (QUICK ? 6 : 20));
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.ktx2': 'image/ktx2', '.bin': 'application/octet-stream', '.3ds': 'application/octet-stream', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(GAME, p);
    if (!f.startsWith(GAME) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const report = { started: new Date().toISOString(), root: ROOT, quick: QUICK, steps: [], battles: [], console: { errors: [], warnings: 0 }, pageErrors: [], failedRequests: [], ok: false };
const step = (name, data = {}) => { const s = { name, t: +(performance.now() / 1000).toFixed(2), ...data }; report.steps.push(s); console.log('[smoke]', name, JSON.stringify(data).slice(0, 300)); };

let chromium;
try { ({ chromium } = require('playwright')); } catch {
  try { ({ chromium } = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(ROOT, '../to2011-agent'), 'package.json'))('playwright-core')); }
  catch { console.error('Нужен playwright или playwright-core в TO2011_QA_DEPS'); process.exit(2); }
}

async function main() {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  // system Chromium first (sandbox / CI), then Playwright's bundled browser
  const exe = args.chromium || ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find(p => fs.existsSync(p));
  const browser = await chromium.launch({ headless: true, executablePath: exe, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required', '--no-sandbox'] });
  const context = await browser.newContext({ viewport: MINIMUM ? { width: 800, height: 450 } : { width: 1280, height: 720 } });
  await installBrowserHarness(context);
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') report.console.errors.push(m.text().slice(0, 500));
    else if (m.type() === 'warning') report.console.warnings++;
  });
  page.on('pageerror', (e) => report.pageErrors.push(String(e && e.stack || e).slice(0, 800)));
  page.on('response', (r) => { if (r.status() >= 400) report.failedRequests.push(r.status() + ' ' + r.url().replace(/^https?:\/\/[^/]+/, '')); });
  page.on('requestfailed', (r) => report.failedRequests.push('FAIL ' + r.url().replace(/^https?:\/\/[^/]+/, '')));
  await context.addInitScript(minimum => {
    localStorage.setItem('qa', '1');
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Проверка', rank: 12, xp: 0, created: 1,
      equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
    if (minimum) localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'classic', gLit: false, gScale: .5,
      gMSAA: 0, gPostAA: 'off', gAniso: 1, gMipBias: 0, gTexUp: 0, gShadows: 0, gAO: 'off', gBloom: false,
      gSharpen: 0, gVignette: 0, gEnv: false, gFog: 'off', gDynLights: false, gTankStyle: 'classic', gFx: 'low',
      gDecals: false, gDetail: 0, gPBR: 'classic', gFpsLimit: 20, music: false, volume: 0 }));
  }, MINIMUM);

  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForFunction(() => window.__app && window.__app.man && window.__app.play, null, { timeout: 120000 });
  step('menu', { bootMs: Date.now() - t0, gpu: await page.evaluate(() => __app.gpuName), quality: await page.evaluate(() => __app.qualityName) });
  await page.evaluate(async () => { const { closeTopWindow } = await import('./js/ui/windows.js'); while (closeTopWindow()) {} });
  await page.screenshot({ path: path.join(OUT, '00_menu.png') });

  // hangar: switch hulls / turrets through the profile (all items are unlocked)
  const hangar = await page.evaluate(async () => {
    const a = __app; a.setMode('hangar');
    await new Promise(r => setTimeout(r, 1500));
    const man = a.man, p = a.profile;
    const hulls = (man.hulls || []).map(h => h.id).filter(Boolean), turrets = (man.turrets || []).map(t => t.id).filter(Boolean);
    const set = (k, v) => { try { if (typeof p.set === 'function') p.set(k, v); else p[k] = v; } catch (e) { console.error('profile.set ' + k + ': ' + e.message); } };
    for (const h of hulls.slice(0, 3)) { set('hull', h); try { a.hangar.refresh && a.hangar.refresh(); } catch (e) { console.error(e); } await new Promise(r => setTimeout(r, 150)); }
    for (const t of turrets) { set('turret', t); try { a.hangar.refresh && a.hangar.refresh(); } catch (e) { console.error(e); } await new Promise(r => setTimeout(r, 100)); }
    for (let i = 0; i < 30; i++) a.hangar.frame(1 / 30);
    return { hulls, turrets };
  });
  step('hangar', { hulls: hangar.hulls.length, turrets: hangar.turrets.length });
  await page.screenshot({ path: path.join(OUT, '01_hangar.png') });

  // maps
  const allMaps = await page.evaluate(() => __app.man.maps.filter(m => m.ok !== false).map(m => m.id));
  let maps;
  if (args.maps === 'all') maps = allMaps;
  else if (args.maps && /[a-z]/i.test(args.maps)) maps = String(args.maps).split(',');
  else {
    const n = +(args.maps || (QUICK ? 2 : 4));
    const pref = ['summer_magadan', 'summer_sandal', 'winter_kungur', 'summer_silence', 'summer_arena', 'winter_dusseldorf'];
    maps = [...pref.filter(m => allMaps.includes(m)), ...allMaps.filter(m => !pref.includes(m))].slice(0, n);
  }
  const modes = ['DM', 'CTF', 'TDM'];
  const presets = MINIMUM ? ['classic'] : QUICK ? ['classic', 'high'] : ['classic', 'medium', 'high', 'ultra'];

  for (let i = 0; i < maps.length; i++) {
    const mapId = maps[i], mode = modes[i % modes.length];
    const errBefore = report.console.errors.length + report.pageErrors.length;
    const t1 = Date.now();
    const ok = await page.evaluate(async ({ mapId, mode, minimum }) => {
      const { closeTopWindow } = await import('./js/ui/windows.js'); while (closeTopWindow()) {}
      await __app.startBattle({ mapId, mode, bots: minimum ? 1 : 5, timeLimit: 15 });
      return !!__app.battle;
    }, { mapId, mode, minimum: MINIMUM });
    const loadMs = Date.now() - t1;
    if (!ok) { report.battles.push({ mapId, mode, ok: false, loadMs }); step('battle-fail', { mapId, mode }); continue; }
    // deterministic stepping: simulate SECONDS of play, firing every weapon
    const res = await page.evaluate(async ({ seconds, presets, minimum }) => {
      const a = __app, b = a.battle; a.manual = true;
      const r = a.R.r; const out = { frames: 0, presets: {} };
      const key = (type, code, value) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(type, { code, key: value, bubbles: true, cancelable: true, view: window }));
      let firing = false;
      const fire = on => { if (on !== firing) { key(on ? 'keydown' : 'keyup', 'Space', ' '); firing = on; } };
      const step = (n) => { a.tick(n); out.frames += n; };
      const n = Math.round(seconds * 60);
      for (let k = 0; k < n; k += 30) { fire((k / 30) % 4 < 2); step(30); await new Promise(r => setTimeout(r, 0)); }
      fire(false);
      // graphics presets on the fly
      const expectedPresets = {
        classic: { gLit: false, gShadows: 0, gAO: 'off', gMSAA: 2, gScale: 1 },
        medium: { gLit: true, gShadows: 1024, gAO: 'off', gMSAA: 2, gScale: 1 },
        high: { gLit: true, gShadows: 2048, gAO: 'gtao', gMSAA: 4, gScale: 1 },
        ultra: { gLit: true, gShadows: 2048, gAO: 'gtao', gMSAA: 8, gScale: 1.25 },
      };
      const previousGraphics = { ...a.settings.gfx(), gPreset: a.settings.get('gPreset') };
      for (const p of presets) {
        a.settings.applyPreset(p);
        await new Promise(r => setTimeout(r, 50));
        const gfx = a.settings.gfx(), expectedGfx = expectedPresets[p];
        const mismatches = Object.keys(expectedGfx).filter(k => gfx[k] !== expectedGfx[k]);
        if (a.settings.get('gPreset') !== p) mismatches.push('gPreset');
        const presetCheck = { gfx, expectedGfx, presetValid: mismatches.length === 0, mismatches };
        if (!presetCheck.presetValid) {
          out.presets[p] = presetCheck;
          console.error('Graphics preset verification failed: ' + p + ' ' + JSON.stringify(presetCheck));
          continue;
        }
        step(10);
        const ts = performance.now(); const K = 10;
        for (let k = 0; k < K; k++) a.tick(1);
        const ms = (performance.now() - ts) / K;
        // post-processing resets renderer.info on every pass: count one whole frame manually
        r.info.autoReset = false; r.info.reset(); a.tick(1); r.info.autoReset = true;
        out.presets[p] = { ...presetCheck, calls: r.info.render.calls, triangles: r.info.render.triangles, frameMs: +ms.toFixed(1), textures: r.info.memory.textures, geometries: r.info.memory.geometries };
      }
      if (!minimum) a.settings.setMany(previousGraphics);
      // Esc menu open / close
      key('keydown', 'Escape', 'Escape'); key('keyup', 'Escape', 'Escape'); step(5);
      await new Promise(r => setTimeout(r, 0));
      if (!a.hud.menuWin || document.pointerLockElement) throw new Error('Escape did not open the menu and release pointer lock.');
      key('keydown', 'Escape', 'Escape'); key('keyup', 'Escape', 'Escape');
      if (a.hud.menuWin) throw new Error('Escape did not close the menu.');
      out.score = (b.players || b.tanks || []).length;
      a.manual = false;
      return out;
    }, { seconds: SECONDS, presets, minimum: MINIMUM });
    await page.screenshot({ path: path.join(OUT, `b${i + 1}_${mapId}_${mode}.png`) });
    await page.evaluate(() => { __app.leaveBattle(true, true); });
    const errs = report.console.errors.length + report.pageErrors.length - errBefore;
    report.battles.push({ mapId, mode, ok: Object.values(res.presets).every(p => p.presetValid), loadMs, errors: errs, ...res });
    step('battle', { mapId, mode, loadMs, errors: errs, presets: res.presets });
  }
  // re-enter the first map once more (leave / re-enter path, leak check)
  if (maps.length) {
    const mem0 = await page.evaluate(() => ({ geo: __app.R.r.info.memory.geometries, tex: __app.R.r.info.memory.textures }));
    const t2 = Date.now();
    await page.evaluate(async (mapId) => { await __app.startBattle({ mapId, mode: 'DM', bots: 3 }); __app.manual = true; __app.tick(60); __app.manual = false; }, maps[0]);
    const reMs = Date.now() - t2;
    await page.evaluate(() => __app.leaveBattle(true, true));
    const mem1 = await page.evaluate(() => ({ geo: __app.R.r.info.memory.geometries, tex: __app.R.r.info.memory.textures }));
    step('re-enter', { mapId: maps[0], loadMs: reMs, memBefore: mem0, memAfter: mem1 });
    report.reenter = { loadMs: reMs, memBefore: mem0, memAfter: mem1 };
  }
  await page.screenshot({ path: path.join(OUT, '99_menu_after.png') });
  await browser.close();
}

main().then(() => {
  report.failedRequests = [...new Set(report.failedRequests)];
  report.ok = report.console.errors.length === 0 && report.pageErrors.length === 0 && report.failedRequests.length === 0 && report.battles.every(b => b.ok);
  report.finished = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  const md = ['# QA smoke report', '', `Итог: **${report.ok ? 'OK' : 'ЕСТЬ ОШИБКИ'}**`, '',
    '| Карта | Режим | Загрузка, мс | Ошибок | ' + Object.keys(report.battles[0]?.presets || {}).map(p => `${p}: calls / мс кадра`).join(' | ') + ' |',
    '|---|---|---|---|' + Object.keys(report.battles[0]?.presets || {}).map(() => '---').join('|') + '|',
    ...report.battles.map(b => `| ${b.mapId} | ${b.mode} | ${b.loadMs} | ${b.errors ?? '-'} | ` + Object.values(b.presets || {}).map(p => `${p.calls} / ${p.frameMs}`).join(' | ') + ' |'),
    '', `Повторный вход: ${JSON.stringify(report.reenter || {})}`, '',
    '## Ошибки консоли', ...report.console.errors.slice(0, 50).map(e => '- ' + e.replace(/\n/g, ' ')), '',
    '## Ошибки страницы', ...report.pageErrors.slice(0, 30).map(e => '- ' + e.split('\n')[0]), '',
    '## Неудачные запросы', ...report.failedRequests.slice(0, 50).map(e => '- ' + e)];
  fs.writeFileSync(path.join(OUT, 'report.md'), md.join('\n'));
  console.log('[smoke] done ok=' + report.ok + ' errors=' + report.console.errors.length + ' pageErrors=' + report.pageErrors.length + ' 404=' + report.failedRequests.length);
  server.close(); process.exit(report.ok ? 0 : 1);
}).catch((e) => {
  console.error('[smoke] harness failure', e);
  report.harnessError = String(e && e.stack || e);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 1));
  server.close(); process.exit(2);
});
