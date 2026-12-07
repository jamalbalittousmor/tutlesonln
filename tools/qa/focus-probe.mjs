// T-058: exercise battle setup focus and settings reset in Chrome.
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const game = path.join(root, 'game');
const output = path.join(root, 'qa/out/t058/focus.json');
const report = { checks: [], errors: [] };
const check = (name, pass, detail) => report.checks.push({ name, pass, detail });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const file = path.resolve(game, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(game + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
});

let browser;
try {
  const deps = process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent');
  const { chromium } = createRequire(path.join(deps, 'package.json'))('playwright-core');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  report.chrome = browser.version();
  const context = await browser.newContext({ viewport: { width: 800, height: 450 } });
  await installBrowserHarness(context);
  await context.addInitScript(() => {
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Проверка фокуса' }));
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'classic', music: false, volume: 0,
      lastBattle: { name: '2042', variant: 'summer', mode: 'TDM' } }));
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.stack));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('#shell button[data-k="play"]', { state: 'visible' });
  const menu = await page.evaluate(() => {
    const tab = document.querySelector('#shell button[data-k="play"]');
    const before = document.querySelector('#play .setup-in');
    tab.focus({ preventScroll: true });
    tab.click();
    const start = document.querySelector('#play .go button');
    return { startLabel: start?.textContent, panelOpened: !before?.isConnected && !!start?.getClientRects().length,
      keptMenuFocus: document.activeElement === tab };
  });
  check('Battle menu opens setup without stealing focus', menu.startLabel === 'В бой' && menu.panelOpened && menu.keptMenuFocus, menu);

  await page.evaluate(() => document.querySelector('#play details.tod summary').click());
  await page.waitForFunction(() => window.__app.play.todOpen);
  const cases = [
    { key: 'mode:CTF', saved: ['mode', 'CTF'] },
    { key: 'time:20', saved: ['time', 20] },
    { key: 'supplies:bonuses', saved: ['supplies', 'bonuses'] },
    { key: 'tod-preset:night', saved: ['tod.preset', 'night'] },
    { key: 'tod:elev', change: true, renders: 0, saved: ['tod.elev', 39] },
    { key: 'tod-reset', fallback: 'disabled', saved: ['tod.elev', 38] },
    { key: 'space', saved: ['space', true] },
    // A programmatic click does not move focus, so the active team control disappears.
    { key: 'team:auto', click: 'mode:DM', fallback: 'missing', saved: ['mode', 'DM'] },
  ];
  for (const test of cases) {
    const detail = await page.evaluate(async ({ key, click, change, saved }) => {
      const panel = document.querySelector('#play .setup');
      const find = value => panel.querySelector(`[data-focus="${CSS.escape(value)}"]`);
      const getOpts = () => panel.querySelector('.opts');
      const control = find(key);
      const trigger = find(click || key);
      if (!control || !trigger || trigger.disabled) throw new Error(`Missing or disabled trigger for ${key}`);

      getOpts().scrollTop = 32;
      control.focus({ preventScroll: true });
      const before = getOpts().scrollTop;
      const focusedBefore = document.activeElement === control;
      let renders = 0;
      const observer = new MutationObserver(records => { renders += records.length; });
      observer.observe(panel, { childList: true });
      try {
        if (change) {
          control.stepUp();
          control.dispatchEvent(new Event('input', { bubbles: true }));
          control.dispatchEvent(new Event('change', { bubbles: true }));
        } else trigger.click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      } finally { observer.disconnect(); }

      const target = find(key);
      const active = document.activeElement;
      const settings = JSON.parse(localStorage.getItem('tanki2011.settings.v3'));
      const value = saved[0].split('.').reduce((obj, part) => obj?.[part], settings.lastBattle);
      return { key, focusedBefore, afterKey: active.dataset.focus || null, onContainer: active === getOpts(),
        targetStatus: !target ? 'missing' : target.disabled ? 'disabled' : 'enabled', sameControl: active === control,
        scrollBefore: before, scrollAfter: getOpts().scrollTop, renders, value };
    }, test);
    const focusOK = test.fallback ? detail.onContainer && detail.targetStatus === test.fallback : detail.afterKey === test.key;
    check(test.key, detail.focusedBefore && focusOK && detail.scrollBefore > 0 && detail.scrollBefore === detail.scrollAfter &&
      detail.renders === (test.renders ?? 1) && detail.sameControl === !!test.change && detail.value === test.saved[1], detail);
  }

  for (const focus of ['grid', 'panel', 'hidden']) {
    const detail = await page.evaluate(focus => {
      const { play, settings } = window.__app;
      const cards = [...play.grid.children];
      const sandal = cards.find(card => card._g.name === 'Сандал');
      if (!sandal) throw new Error('Missing Сандал card for reset regression');
      sandal.click();
      const beforeSelection = play.sel.name;
      const getOpts = () => play.panel.querySelector('.opts');
      play.grid.scrollTop = 32;
      getOpts().scrollTop = 32;
      const gridScroll = play.grid.scrollTop, panelScroll = getOpts().scrollTop;
      const filter = play.filter, query = play.q;
      const target = focus === 'grid' ? sandal : focus === 'panel' ? play.panel.querySelector('[data-focus="time:15"]') :
        document.querySelector('#shell button[data-k="play"]');
      if (focus === 'hidden') play.hide();
      target.focus({ preventScroll: true });
      const focusedBefore = document.activeElement === target;
      settings.reset();
      const selectedAfterReset = [...play.grid.querySelectorAll('.map-card.sel')].map(card => card._g.name);
      if (focus === 'hidden') play.show();
      const selected = [...play.grid.querySelectorAll('.map-card.sel')];
      const active = document.activeElement;
      return { focus, beforeSelection, focusedBefore, selection: play.sel.name, selectedAfterReset,
        selectedNames: selected.map(card => card._g.name), selectedMatches: selected.length === 1 && selected[0]._g === play.sel,
        panelName: play.panel.querySelector('.big-pv h2')?.textContent,
        sameCards: cards.length === play.grid.children.length && cards.every((card, i) => card === play.grid.children[i]),
        focusKept: focus === 'panel' ? active.dataset.focus === 'time:15' : active === target,
        gridScrollBefore: gridScroll, gridScrollAfter: play.grid.scrollTop,
        panelScrollBefore: panelScroll, panelScrollAfter: getOpts().scrollTop,
        filtersKept: play.filter === filter && play.q === query };
    }, focus);
    check(`Settings reset synchronizes selection (${focus})`, detail.beforeSelection === 'Сандал' && detail.focusedBefore &&
      detail.selection === '2042' && detail.selectedAfterReset.length === 1 && detail.selectedAfterReset[0] === detail.selection &&
      detail.selectedMatches && detail.panelName === detail.selection && detail.sameCards && detail.focusKept && detail.filtersKept &&
      detail.gridScrollBefore > 0 && detail.gridScrollAfter === detail.gridScrollBefore &&
      detail.panelScrollBefore > 0 && detail.panelScrollAfter === detail.panelScrollBefore, detail);
  }
} catch (error) {
  report.errors.push(error.stack);
} finally {
  try { await browser?.close(); } catch (error) { report.errors.push(error.stack); }
  if (server.listening) await new Promise(resolve => server.close(resolve));
  report.ok = report.errors.length === 0 && report.checks.length > 0 && report.checks.every(result => result.pass);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
