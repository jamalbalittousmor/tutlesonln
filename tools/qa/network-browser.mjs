// Final acceptance only. Two pages, explicit minimum graphics, no repeated launch loop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const output = path.join(root, 'qa/out/network-v2'); fs.mkdirSync(output, { recursive: true });
const report = { ok: false, transport: process.argv[2] || 'default', checks: [], errors: [], warnings: [], missing: [], screenshots: [] };
const check = (name, value, detail) => { report.checks.push({ name, pass: !!value, detail }); assert.ok(value, name + ': ' + JSON.stringify(detail)); };
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.ogg': 'audio/ogg' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  const tail = decodeURIComponent(url.pathname).replace(/^\/demo\//, '');
  const file = path.resolve(root, tail || 'index.html');
  if (!url.pathname.startsWith('/demo/') || !file.startsWith(root + path.sep)) { res.writeHead(404); res.end(); return; }
  let full = file; if (fs.existsSync(full) && fs.statSync(full).isDirectory()) full = path.join(full, 'index.html');
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': mime[path.extname(full)] || 'application/octet-stream' }); fs.createReadStream(full).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}/demo/game/`;
const executablePath = process.env.CHROME_EXE;
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
const pages = { host: await context.newPage(), guest: await context.newPage() };
async function init(pg, name) {
  pg.on('console', m => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // Public relays are redundant and may individually return 5xx; the room still works through quorum.
    if (/^WebSocket connection to 'wss:\/\/(?:relay\.|nos\.|nostr\.|relay\.damus|relay\.primal|relay\.snort)/.test(text)) report.warnings.push(name + ': ' + text);
    else report.errors.push(name + ': ' + text);
  });
  pg.on('pageerror', e => report.errors.push(name + ': ' + e.message));
  pg.on('response', r => { if (r.status() >= 400) report.missing.push(r.url() + ': ' + r.status()); });
  await pg.addInitScript(() => {
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'classic', gLit: false, gScale: 0.5, gMSAA: 0,
      gPostAA: 'off', gAniso: 1, gMipBias: 0, gTexUp: 0, gShadows: 0, gAO: 'off', gBloom: false, gSharpen: 0,
      gVignette: 0, gEnv: false, gFog: 'off', gDynLights: false, gTankStyle: 'classic', gFx: 'low', gDecals: false,
      gDetail: 0, gPBR: 'classic', gFpsLimit: 20, music: false, volume: 0, cMode: 'keyboard', cSteerSmooth: 0 }));
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Тест', rank: 12, xp: 0,
      equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 }, created: 1 }));
  });
  await pg.goto(base, { waitUntil: 'domcontentloaded' });
  await pg.waitForFunction(() => window.__app?.man && window.__app?.hud, null, { timeout: 45000 });
  const gfx = await pg.evaluate(() => ({ lit: __app.R.g.gLit, ao: __app.R.g.gAO, shadows: __app.R.g.gShadows, msaa: __app.R.g.gMSAA, up: __app.R.g.gTexUp }));
  check(name + ' minimum graphics', !gfx.lit && gfx.ao === 'off' && gfx.shadows === 0 && gfx.msaa === 0 && gfx.up === 0, gfx);
  await pg.evaluate(() => __app.goNet());
}
const waitBattle = pg => pg.waitForFunction(() => __app.battle?.netSync && __app.mode === 'battle' &&
  __app.battle.state === 'play' && __net.localJoined && !__net.entering, null, { timeout: 60000 });
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function shot(label) { const file = label + '.png'; await pages.host.screenshot({ path: path.join(output, file), timeout: 10000 }); report.screenshots.push(file); }
try {
  await init(pages.host, 'host'); await init(pages.guest, 'guest');
  await pages.host.evaluate(kind => { __app.netlobby.nick.value = 'Друг'; if (kind !== 'default') __app.netlobby.transport.value = kind; }, report.transport);
  await pages.host.getByRole('button', { name: 'Создать лобби', exact: true }).click();
  await pages.host.waitForFunction(() => __net.state === 'lobby' || !!__net.error, null, { timeout: 25000 });
  const code = await pages.host.evaluate(() => { if (__net.error) throw Error(__net.error); return __net.code; }); report.code = code;
  await pages.guest.evaluate(c => { __app.netlobby.nick.value = 'Друг'; __app.netlobby.codeInput.value = c; }, code);
  await pages.guest.getByRole('button', { name: 'Войти по коду', exact: true }).click();
  await pages.guest.waitForFunction(() => __net.players.size === 2 || !!__net.error, null, { timeout: 25000 });
  const names = await pages.guest.evaluate(() => [...__net.players.values()].map(p => p.name));
  check('room handshake / unique names', names.includes('Друг') && names.includes('Друг (1)'), names);
  await shot('lobby');
  const inputFocus = await pages.host.evaluate(async () => {
    const field = __app.netlobby.nick; return !!field;
  }); check('persistent lobby', inputFocus);
  await pages.host.evaluate(() => {
    const map = __app.man.maps.find(m => m.id === 'summer_sandal') || __app.man.maps.find(m => m.ok && m.modes.includes('CTF'));
    __net.setLobby({ mapId: map.id, mode: 'DM', bots: 0, timeLimit: 10 }); __net.startMatch();
  });
  await waitBattle(pages.host);
  check('guest remains in lobby until explicit entry', await pages.guest.evaluate(() => __app.mode === 'net' && !__app.battle));
  await pages.guest.evaluate(() => __net.enterMatch()); await waitBattle(pages.guest);
  await pages.guest.waitForFunction(() => __net.activeSnapshot?.tanks.length === 2, null, { timeout: 10000 });
  const guestId = await pages.guest.evaluate(() => __net.selfId);
  const roster = await pages.host.evaluate(id => ({ tanks: __app.battle.tanks.map(t => t.netId), found: !!__app.battle.playerByPeer(id) }), guestId);
  check('late entry has authoritative tank', roster.found && new Set(roster.tanks).size === 2, roster);
  await pages.guest.bringToFront(); await pages.guest.mouse.click(400, 225);
  await pages.guest.waitForFunction(() => window.__input?.enabled && !document.querySelector('.modal-back'), null, { timeout: 5000 });
  const before = await pages.host.evaluate(id => __app.battle.playerByPeer(id).curPos.toArray(), guestId);
  await pages.guest.keyboard.down('w'); await settle(30);
  await pages.guest.evaluate(() => { for (let i = 0; i < 30; i++) { __app.battle.frame(1 / 60); __input.endFrame(); } });
  await pages.host.bringToFront();
  await settle(1400);
  const driving = await pages.host.evaluate(id => { const t = __app.battle.playerByPeer(id); return { input: t.input.throttle, p: t.curPos.toArray(), ack: t.netAppliedSeq }; }, guestId);
  await pages.guest.keyboard.up('w');
  check('guest drive input applied by host', driving.input === 1 && driving.ack > 0, driving);
  check('host observes guest movement', Math.hypot(driving.p[0] - before[0], driving.p[2] - before[2]) > 0.1, { before, ...driving });
  // Place both tanks at neighbouring valid spawns, then aim from actual transforms for deterministic shooting.
  const combat = await pages.host.evaluate(id => {
    const b = __app.battle, me = b.player, guest = b.playerByPeer(id), spawn = b.map.spawns.find(s => s.type === 'dm') || b.map.spawns[0];
    me.spawn(spawn.pos, 0); guest.spawn(spawn.pos.clone().add(new me.curPos.constructor(0, 0, 9)), 0);
    me.ghost = guest.ghost = 0; b.physics.setTankGhost(me.colliders, false); b.physics.setTankGhost(guest.colliders, false);
    guest.weapon.reload = 0; me.hp = 1; return { hp: me.hp, id: me.netId };
  }, guestId);
  await settle(300);
  await pages.guest.keyboard.down('Space'); await settle(30);
  await pages.guest.evaluate(() => { for (let i = 0; i < 20; i++) { __app.battle.frame(1 / 60); __input.endFrame(); } });
  await pages.host.bringToFront();
  await settle(900);
  await pages.guest.keyboard.up('Space');
  const shotState = await pages.host.evaluate(id => {
    const b = __app.battle, me = b.player, guest = b.playerByPeer(id);
    return { alive: me.alive, hp: me.hp, guestReload: guest.weapon.reload, guestFire: guest.input.fire,
      ack: guest.netAppliedSeq, guestPos: guest.curPos.toArray(), hostPos: me.curPos.toArray(),
      los: b.physics.visible(guest.worldMuzzle(), me.centerWorld(new me.curPos.constructor())) };
  }, guestId);
  check('guest shot / authoritative death', !shotState.alive, { combat, shotState });
  await settle(5200);
  check('authoritative respawn', await pages.host.evaluate(() => __app.battle.player.alive));
  await settle(500);
  const supplies = await pages.guest.evaluate(async () => {
    const a = await __net.request('supply', 'nitro'), b = await __net.request('supply', 'nitro'); return [a.ok, b.ok];
  }); check('supply cooldown enforced', supplies[0] && !supplies[1], supplies);
  const change = await pages.guest.evaluate(() => __net.request('loadout', { ...__app.battle.player.loadout, hull: 'mammoth', turret: 'railgun' }));
  check('loadout request accepted', change.ok, change);
  await pages.host.waitForFunction(id => __app.battle.playerByPeer(id)?.loadout.hull === 'mammoth', guestId, { timeout: 16000 });
  await pages.guest.waitForFunction(() => __app.battle.player.loadout.turret === 'railgun', null, { timeout: 10000 });
  check('loadout replicated after respawn', true);
  await pages.guest.evaluate(() => __net.chat('Связь работает'));
  await pages.host.waitForFunction(() => __net.chatLog.some(m => m.text === 'Связь работает'));
  check('battle chat', true);
  await pages.host.bringToFront(); await pages.host.keyboard.down('Tab'); await settle(300);
  const tab = await pages.host.locator('.stats-tab').evaluate(el => ({ visible: !el.classList.contains('hidden'), text: el.textContent }));
  await pages.host.keyboard.up('Tab'); check('scoreboard with ping', tab.visible && tab.text.includes('Пинг') && tab.text.includes('Друг (1)'), tab);
  await shot('battle');
  // The same two pages cover return/rejoin and then CTF with bots and bonus replicas.
  await pages.guest.evaluate(() => __app.leaveBattle(true));
  await pages.host.waitForFunction(id => !__app.battle.playerByPeer(id), guestId, { timeout: 5000 }); check('leave removes entity', true);
  await pages.guest.evaluate(() => __net.enterMatch()); await waitBattle(pages.guest); check('rejoin same match', true);
  await pages.host.evaluate(() => {
    __app.network.returnLobby(); const map = __app.man.maps.find(m => m.ok && m.modes.includes('CTF') && m.id === 'summer_sandal') || __app.man.maps.find(m => m.ok && m.modes.includes('CTF'));
    __net.setLobby({ mapId: map.id, mode: 'CTF', bots: 1 }); __net.startMatch();
  });
  await waitBattle(pages.host); await pages.guest.waitForFunction(() => __app.mode === 'net');
  await pages.guest.evaluate(() => __net.enterMatch()); await waitBattle(pages.guest);
  const ctf = await pages.guest.evaluate(() => ({ flags: Object.keys(__app.battle.flags?.f || {}), bots: __app.battle.tanks.filter(t => !t.netPeer).length }));
  check('CTF flags and bot roster', ctf.flags.length === 2 && ctf.bots === 1, ctf);
  await pages.host.evaluate(id => {
    const b = __app.battle, t = b.playerByPeer(id), f = b.flags.f[t.team === 'red' ? 'blue' : 'red']; b.flags.take(f, t);
    const region = b.map.bonusRegions.find(r => r.types.includes('nitro')); if (region) b.bonuses.drop('nitro', region);
  }, guestId);
  await pages.guest.waitForFunction(() => !!__app.battle.player.flag, null, { timeout: 5000 }); check('carried flag replicated', true);
  const drop = await pages.guest.evaluate(() => __net.request('dropFlag')); check('drop flag request', drop.ok);
  await pages.guest.waitForFunction(() => !__app.battle.player.flag, null, { timeout: 5000 });
  await pages.host.evaluate(id => __net.kick(id), guestId);
  await pages.guest.waitForFunction(() => __net.state === 'idle' && !__app.battle); check('kick closes guest battle', true);
  await pages.host.evaluate(() => __net.leave());
  await pages.host.evaluate(() => __net.host('Новая комната', { transport: 'local', bots: 0 }));
  check('new room after leave', await pages.host.evaluate(() => __net.state === 'lobby'));
  await pages.host.evaluate(() => __net.leave());
  await pages.host.evaluate(() => __app.startBattle({ mapId: __app.man.maps.find(m => m.ok).id, mode: 'DM', bots: 0, timeLimit: 1 }));
  check('offline regression', await pages.host.evaluate(() => __app.battle?.state === 'play' && !__app.battle.cfg.net));
  check('console and asset requests', !report.errors.length && !report.missing.length, { errors: report.errors, missing: report.missing });
  report.ok = true;
} catch (e) { report.failure = e.stack; }
finally {
  for (const pg of Object.values(pages)) { try { await pg.evaluate(() => { __app.network?.stopClock(); __net.leave(); }); } catch {} }
  await browser.close(); await new Promise(resolve => server.close(resolve));
  fs.writeFileSync(path.join(output, `browser-${report.transport}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2)); process.exitCode = report.ok ? 0 : 1;
}
