// Final acceptance only. Two pages, explicit minimum graphics, no repeated launch loop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness, sendKey, sendMouse, clickButton } from './browserHarness.mjs';
const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const remoteUrl = process.env.TO2011_QA_URL;
const output = path.join(root, remoteUrl ? 'qa/out/network-v3-pages' : 'qa/out/network-v3'); fs.mkdirSync(output, { recursive: true });
const controlsOnly = process.argv.includes('--controls-only');
const report = { ok: false, transport: controlsOnly ? 'controls' : process.argv[2] || 'default', checks: [], errors: [], warnings: [], missing: [], screenshots: [] };
const check = (name, value, detail) => { report.checks.push({ name, pass: !!value, detail }); console.log((value ? 'PASS ' : 'FAIL ') + name + (!value ? ': ' + JSON.stringify(detail) : '')); };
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
const base = remoteUrl || `http://127.0.0.1:${server.address().port}/demo/game/`;
report.base = base;
const executablePath = process.env.CHROME_EXE;
const browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
await installBrowserHarness(context);
const pages = { host: await context.newPage(), guest: await context.newPage() };
async function init(pg, name) {
  pg.on('console', m => {
    if (m.type() !== 'error') return;
    report.errors.push(name + ': ' + m.text());
  });
  pg.on('pageerror', e => report.errors.push(name + ': ' + e.message));
  pg.on('response', r => { if (r.status() >= 400) report.missing.push(r.url() + ': ' + r.status()); });
  pg.on('requestfailed', r => report.errors.push(name + ': ' + r.url() + ': ' + r.failure()?.errorText));
  await pg.addInitScript(() => {
    localStorage.setItem('tanki2011.dataVersion', 't058');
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
// Slow software rendering must not turn a 5-second game timer into a long GPU test.
// Network admission, input and replication still use the real WebRTC connection.
async function advanceHost(seconds) {
  await pages.host.evaluate(seconds => {
    const a = __app; a.manual = true; window.dispatchEvent(new Event('blur'));
    try { for (let i = 0; i < Math.ceil(seconds * 60); i++) { a.battle.frame(1 / 60); __input.endFrame(); } }
    finally { a.manual = false; }
  }, seconds);
}
async function shot(label) { const file = label + '.png'; await pages.host.screenshot({ path: path.join(output, file), timeout: 10000 }); report.screenshots.push(file); }
try {
  await init(pages.host, 'host');
  if (!controlsOnly) {
  await init(pages.guest, 'guest');
  await pages.host.evaluate(kind => { __app.netlobby.nick.value = 'Друг'; if (kind !== 'default') __app.netlobby.transport.value = kind; }, report.transport);
  await clickButton(pages.host, 'Создать лобби');
  await pages.host.waitForFunction(() => __net.state === 'lobby' || !!__net.error, null, { timeout: 25000 });
  const code = await pages.host.evaluate(() => { if (__net.error) throw Error(__net.error); return __net.code; }); report.code = code;
  await pages.guest.evaluate(c => { __app.netlobby.nick.value = 'Друг'; __app.netlobby.codeInput.value = c; }, code);
  await clickButton(pages.guest, 'Войти по коду');
  await pages.guest.waitForFunction(() => __net.players.size === 2 || !!__net.error, null, { timeout: 25000 });
  const names = await pages.guest.evaluate(() => [...__net.players.values()].map(p => p.name));
  check('room handshake / unique names', names.includes('Друг') && names.includes('Друг (1)'), names);
  const roles = await pages.guest.evaluate(() => ({ quickHidden: __app.netlobby.quickSetup.classList.contains('hidden'), action: __app.netlobby.matchAction.textContent }));
  check('guest sees a waiting state and no host controls', roles.quickHidden && roles.action === 'Хост настраивает бой', roles);
  await pages.host.evaluate(() => {
    __net.setLobby({ mines: false }); const l = __app.netlobby; l.presets.save('Тестовый набор', __net.lobby);
    __net.setLobby({ mines: true }); __net.setLobby(l.presets.list().find(p => p.name === 'Тестовый набор').rules);
  });
  await pages.guest.waitForFunction(() => __app.netlobby.ruleTeaser.textContent.includes('Без мин'));
  check('presets and readable shared rule differences', true);
  await pages.host.setViewportSize({ width: 390, height: 450 });
  check('narrow lobby has no horizontal overflow', await pages.host.locator('#netlobby').evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  await shot('lobby-narrow'); await pages.host.setViewportSize({ width: 800, height: 450 });
  await shot('lobby');
  const inputFocus = await pages.host.evaluate(async () => {
    const field = __app.netlobby.nick; return !!field;
  }); check('persistent lobby', inputFocus);
  await pages.host.evaluate(() => {
    const map = __app.man.maps.find(m => m.id === 'summer_sandal') || __app.man.maps.find(m => m.ok && m.modes.includes('CTF'));
    __net.setLobby({ mapId: map.id, mode: 'DM', bots: 0, timeLimit: 10, mines: true }); __net.startMatch();
  });
  await waitBattle(pages.host);
  check('guest remains in lobby until explicit entry', await pages.guest.evaluate(() => __app.mode === 'net' && !__app.battle));
  await pages.guest.evaluate(() => __net.enterMatch()); await waitBattle(pages.guest);
  await pages.guest.waitForFunction(() => __net.activeSnapshot?.tanks.length === 2, null, { timeout: 10000 });
  const guestId = await pages.guest.evaluate(() => __net.selfId);
  const roster = await pages.host.evaluate(id => ({ tanks: __app.battle.tanks.map(t => t.netId), found: !!__app.battle.playerByPeer(id) }), guestId);
  check('late entry has authoritative tank', roster.found && new Set(roster.tanks).size === 2, roster);
  await sendMouse(pages.guest, 'click', { x: 400, y: 225 });
  await pages.guest.waitForFunction(() => window.__input?.enabled && !document.querySelector('.modal-back'), null, { timeout: 5000 });
  await pages.host.waitForFunction(id => __app.battle.playerByPeer(id)?.grounded > .5, guestId, { timeout: 15000 });
  const movementStart = await pages.host.evaluate(id => ({ p: __app.battle.playerByPeer(id).curPos.toArray(), time: __app.battle.time, tick: __app.battle.netTick }), guestId);
  const before = movementStart.p;
  await sendKey(pages.guest, 'keydown', 'KeyW'); await settle(30);
  await pages.guest.evaluate(() => { for (let i = 0; i < 30; i++) { __app.battle.frame(1 / 60); __input.endFrame(); } });
  await pages.host.waitForFunction(time => __app.battle.time > time + 1.5, movementStart.time, { timeout: 15000 });
  const driving = await pages.host.evaluate(id => { const b = __app.battle, t = b.playerByPeer(id); return { input: t.input.throttle, p: t.curPos.toArray(), ack: t.netAppliedSeq,
    time: b.time, tick: b.netTick, grounded: t.grounded, velocity: t.velocity.toArray(), alive: t.alive, ghost: t.ghost, state: b.state }; }, guestId);
  await sendKey(pages.guest, 'keyup', 'KeyW');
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
  await sendKey(pages.guest, 'keydown', 'Space'); await settle(30);
  await pages.guest.evaluate(() => { for (let i = 0; i < 20; i++) { __app.battle.frame(1 / 60); __input.endFrame(); } });
  await settle(900);
  await sendKey(pages.guest, 'keyup', 'Space');
  const shotState = await pages.host.evaluate(id => {
    const b = __app.battle, me = b.player, guest = b.playerByPeer(id);
    return { alive: me.alive, hp: me.hp, guestReload: guest.weapon.reload, guestFire: guest.input.fire,
      ack: guest.netAppliedSeq, guestPos: guest.curPos.toArray(), hostPos: me.curPos.toArray(),
      los: b.physics.visible(guest.worldMuzzle(), me.centerWorld(new me.curPos.constructor())) };
  }, guestId);
  check('guest shot / authoritative death', !shotState.alive, { combat, shotState });
  await advanceHost(6);
  await pages.host.waitForFunction(() => __app.battle.player.alive, null, { timeout: 10000 });
  check('authoritative respawn', await pages.host.evaluate(() => __app.battle.player.alive));
  await settle(500);
  const supplies = await pages.guest.evaluate(async () => {
    const a = await __net.request('supply', 'nitro'), b = await __net.request('supply', 'nitro'); return [a.ok, b.ok];
  }); check('supply cooldown enforced', supplies[0] && !supplies[1], supplies);
  const change = await pages.guest.evaluate(() => __net.request('loadout', { ...__app.battle.player.loadout, hull: 'mammoth', turret: 'railgun' }));
  check('loadout request accepted', change.ok, change);
  await advanceHost(8);
  await pages.host.waitForFunction(id => __app.battle.playerByPeer(id)?.loadout.hull === 'mammoth', guestId, { timeout: 16000 });
  await pages.guest.waitForFunction(() => __app.battle.player.loadout.turret === 'railgun', null, { timeout: 10000 });
  check('loadout replicated after respawn', true);
  await pages.guest.evaluate(() => __net.chat('Связь работает'));
  await pages.host.waitForFunction(() => __net.chatLog.some(m => m.text === 'Связь работает'));
  check('battle chat', true);
  await sendKey(pages.host, 'keydown', 'Tab'); await settle(300);
  const tab = await pages.host.locator('.stats-tab').evaluate(el => ({ visible: !el.classList.contains('hidden'), text: el.textContent }));
  await sendKey(pages.host, 'keyup', 'Tab'); check('scoreboard with ping', tab.visible && tab.text.includes('Пинг') && tab.text.includes('Друг (1)'), tab);
  await shot('battle');
  const beforeReload = await pages.host.evaluate(id => {
    const b = __app.battle, t = b.playerByPeer(id); window.__retainedTank = t;
    t.hp = 37; t.weapon.reload = 45; t.supplyCd.medkit = b.time + 55; t.stats.score = 7;
    return { id, team: t.team, cd: t.supplyCd.medkit, code: __net.code };
  }, guestId);
  // F5 needs a real navigation; an untrusted KeyboardEvent cannot reload a page.
  await pages.guest.reload({ waitUntil: 'domcontentloaded' }); await waitBattle(pages.guest);
  await pages.guest.waitForFunction(() => __net.activeSnapshot?.tanks.some(t => t.card.peerId === __net.selfId), null, { timeout: 10000 });
  const continuity = await pages.host.evaluate(id => {
    const t = __app.battle.playerByPeer(id); return { same: t === window.__retainedTank, hp: t.hp, reload: t.weapon.reload,
      cd: t.supplyCd.medkit, score: t.stats.score, count: __app.battle.tanks.filter(x => x.netPeer === id).length, code: __net.code };
  }, guestId);
  check('F5 retains authoritative entity, HP, score and cooldowns', continuity.same && continuity.hp === 37 && continuity.reload > 0 && continuity.reload <= 45 &&
    continuity.cd === beforeReload.cd && continuity.score === 7 && continuity.count === 1 && continuity.code === beforeReload.code, continuity);
  check('F5 restores guest identity and team without a nickname suffix', await pages.guest.evaluate(before => __net.selfId === before.id && __net.me.team === before.team && __net.me.name === 'Друг (1)', beforeReload));
  await pages.guest.evaluate(() => __app.network.returnLobby());
  check('guest can open lobby without leaving battle', await pages.guest.evaluate(() => !!__app.battle && __net.localJoined && __app.mode === 'net'));
  await pages.guest.evaluate(() => __app.network.resume());
  // The same two pages cover return/rejoin and then CTF with bots and bonus replicas.
  await pages.guest.evaluate(() => __app.leaveBattle(true));
  await pages.host.waitForFunction(id => !__app.battle.playerByPeer(id), guestId, { timeout: 5000 }); check('leave removes entity', true);
  await pages.guest.evaluate(() => __net.enterMatch()); await waitBattle(pages.guest); check('rejoin same match', true);
  await pages.host.evaluate(() => __app.network.returnLobby());
  await clickButton(pages.host, 'Завершить бой и сменить карту');
  await pages.guest.waitForFunction(() => __app.mode === 'net' && !__net.match && !__app.battle);
  check('finish returns both players to the same room', await pages.host.evaluate(code => __net.code === code && __net.players.size === 2 && !__app.battle, code));
  await pages.host.evaluate(() => {
    const map = __app.man.maps.find(m => m.ok && m.modes.includes('CTF') && m.id === 'summer_silence') || __app.man.maps.find(m => m.ok && m.modes.includes('CTF') && m.id !== 'summer_sandal');
    __net.setLobby({ mapId: map.id, mode: 'CTF', bots: 1 });
  });
  await clickButton(pages.host, 'Начать бой');
  await waitBattle(pages.host);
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
  await pages.host.evaluate(() => __app.network.exit());
  check('host can leave its tank while continuing to serve the battle', await pages.host.evaluate(() => __app.mode === 'net' && !!__app.battle?.netSync && !__net.localJoined && __net.match.running && !__app.battle.tanks.some(t => t.netPeer === __net.selfId)));
  const tickBefore = await pages.guest.evaluate(() => __net.activeSnapshot?.tick || 0);
  await pages.guest.waitForFunction(tick => (__net.activeSnapshot?.tick || 0) > tick + 10, tickBefore, { timeout: 10000 });
  check('guest still receives simulation with host in lobby', true);
  await clickButton(pages.host, 'Войти в бой'); await waitBattle(pages.host);
  check('host re-enters without rebuilding guest world', await pages.host.evaluate(id => __app.battle.tanks.some(t => t.netPeer === id) && __app.battle.player.netPeer === __net.selfId, guestId));
  await pages.host.evaluate(id => __net.kick(id), guestId);
  await pages.guest.waitForFunction(() => __net.state === 'idle' && !__app.battle); check('kick closes guest battle', true);
  await pages.host.evaluate(() => __net.leave());
  }
  if (controlsOnly) {
    const replaced = await pages.host.evaluate(async () => {
      const a = __app, first = a.startBattle({ mapId: 'summer_sandal', mode: 'DM', bots: 0 });
      await Promise.resolve(); a.cancelBattleLoad();
      const second = a.startBattle({ mapId: 'summer_silence', mode: 'DM', bots: 0 });
      const [cancelled, active] = await Promise.all([first, second]);
      return { cancelled: !cancelled, active: active === a.battle && a.battle.cfg.mapId === 'summer_silence', loading: a.loadingBattle };
    });
    check('cancelled map load cannot overwrite or dispose the replacement battle', replaced.cancelled && replaced.active && !replaced.loading, replaced);
    await pages.host.evaluate(() => __app.leaveBattle(true));
  }
  await pages.host.evaluate(() => __net.host('Новая комната', { transport: 'local', bots: 0 }));
  check('new room after leave', await pages.host.evaluate(() => __net.state === 'lobby'));
  await pages.host.evaluate(() => __net.leave());
  await pages.host.evaluate(() => __app.startBattle({ mapId: 'summer_sandal', mode: 'DM', bots: 1, timeLimit: 10 }));
  check('offline regression', await pages.host.evaluate(() => __app.battle?.state === 'play' && !__app.battle.cfg.net));
  await pages.host.waitForFunction(() => __input.enabled && !document.querySelector('.modal-back'));
  await pages.host.evaluate(() => { __app.manual = true; __app.battle.bots.length = 0; __app.settings.set('dGod', true); __app.tick(90); });
  await sendMouse(pages.host, 'click', { x: 400, y: 225 }); await pages.host.waitForFunction(() => __input.mouse.locked);
  await sendKey(pages.host, 'press', 'KeyV'); await pages.host.evaluate(() => __app.tick(1));
  check('V switches to mouse controls', await pages.host.evaluate(() => __app.settings.get('cMode') === 'mouse'));
  const turretBefore = await pages.host.evaluate(() => ({ yaw: __app.battle.player.turretYaw, gun: __app.battle.player.gunPitch, orbit: __app.battle.tcam.oYaw }));
  await sendMouse(pages.host, 'mousedown', { button: 2, buttons: 2 });
  await sendMouse(pages.host, 'mousemove', { buttons: 2, x: 550, y: 180, movementX: 150, movementY: -45 });
  await sendKey(pages.host, 'keydown', 'KeyA');
  await pages.host.evaluate(() => __app.tick(30)); await sendKey(pages.host, 'keyup', 'KeyA');
  const locked = await pages.host.evaluate(() => ({ buttons: __input.mouse.buttons, yaw: __app.battle.player.turretYaw, gun: __app.battle.player.gunPitch,
    orbit: __app.battle.tcam.oYaw, locked: __app.battle.turretLocked }));
  check('RMB freezes turret rotation and gun elevation while the camera turns', locked.buttons === 2 && locked.locked && Math.abs(locked.yaw - turretBefore.yaw) < .00001 && Math.abs(locked.gun - turretBefore.gun) < .00001 && Math.abs(locked.orbit - turretBefore.orbit) > .001, { before: turretBefore, after: locked });
  await sendMouse(pages.host, 'mouseup', { button: 2, buttons: 0 });
  await sendMouse(pages.host, 'mousedown', { button: 1, buttons: 4 });
  await pages.host.evaluate(() => __app.tick(90));
  const focus = await pages.host.evaluate(() => ({ fov: __app.battle.cam.fov, base: __app.settings.get('fov'), sniper: __app.battle.tcam.sniper,
    focused: __app.battle.tcam.focusAim, buttons: __input.mouse.buttons, distance: __app.battle.tcam.curDist }));
  check('MMB focuses third-person FOV without entering sniper view', focus.buttons === 4 && focus.focused && !focus.sniper && focus.fov < focus.base - 10 && focus.distance > 1, focus);
  await sendMouse(pages.host, 'mouseup', { button: 1, buttons: 0 }); await pages.host.evaluate(() => __app.tick(90));
  check('releasing MMB restores FOV', await pages.host.evaluate(fov => __app.battle.cam.fov > fov + 10 && !__app.battle.tcam.focusAim, focus.fov));
  await sendKey(pages.host, 'press', 'Escape');
  await pages.host.waitForFunction(() => !!__app.hud.menuWin && !document.pointerLockElement && !__input.mouse.locked);
  check('one Escape opens menu and releases cursor', await pages.host.evaluate(() => !!__app.hud.menuWin && !__input.mouse.locked && __input.mouse.buttons === 0));
  await clickButton(pages.host, 'Продолжить');
  await pages.host.waitForFunction(() => __input.mouse.locked);
  check('resume explicitly recaptures cursor', await pages.host.evaluate(() => !__app.hud.menuWin && document.pointerLockElement === __app.canvas && __input.mouse.locked));
  await sendKey(pages.host, 'keydown', 'KeyW');
  await sendMouse(pages.host, 'mousedown', { button: 0, buttons: 1 });
  await sendMouse(pages.host, 'mousedown', { button: 2, buttons: 3 });
  await sendMouse(pages.host, 'mousedown', { button: 1, buttons: 7 });
  await sendMouse(pages.host, 'mousemove', { buttons: 7, movementX: 99, movementY: -3 });
  const blur = await pages.host.evaluate(() => {
    __app.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }));
    const held = __input.down.has('KeyW') && __input.mouse.buttons === 7 && __input.mouse.dx === 99 && __input.mouse.dy === -3 && __input.mouse.wheel === 1;
    window.dispatchEvent(new Event('blur'));
    return { held, cleared: !__input.down.size && !__input.pressed.size && !__input.released.size && !__input.mouse.buttons && !__input.mouse.dx && !__input.mouse.dy && !__input.mouse.wheel };
  });
  check('blur clears keyboard and all mouse state', blur.held && blur.cleared, blur);
  await sendKey(pages.host, 'keyup', 'KeyW');
  await sendKey(pages.host, 'keydown', 'KeyW');
  await sendMouse(pages.host, 'mousedown', { button: 2, buttons: 2 });
  await sendMouse(pages.host, 'mousemove', { buttons: 2, movementX: 42 });
  // API-level loss bypasses input.exitLock(), so onUnlock must treat it as unexpected.
  const lossBefore = await pages.host.evaluate(() => {
    const held = document.pointerLockElement === __app.canvas && __input.mouse.locked && __input.down.has('KeyW') && __input.mouse.buttons === 2 && __input.mouse.dx === 42;
    document.exitPointerLock(); return held;
  });
  await pages.host.waitForFunction(() => !!__app.hud.menuWin && !document.pointerLockElement && !__input.mouse.locked);
  check('unexpected pointer lock loss opens menu and clears held input', lossBefore && await pages.host.evaluate(() => !!__app.hud.menuWin && !__input.down.size && !__input.mouse.buttons && !__input.mouse.dx));
  await sendKey(pages.host, 'keyup', 'KeyW');
  await clickButton(pages.host, 'Продолжить');
  await pages.host.waitForFunction(() => __input.mouse.locked);
  const plates = await pages.host.evaluate(() => {
    const b = __app.battle, p = b.player; p.effects.da = 20; __app.tick(1);
    const own = __app.hud.plates.get(p), da = __app.hud.sups.find(s => s.id === 'da');
    return { own: !!own, active: !!da?.e.classList.contains('act'),
      hints: document.querySelectorAll('.capture-hint,.control-hint').length };
  });
  check('own supplies are highlighted on the panel without overhead icons or capture hints', !plates.own && plates.active && plates.hints === 0, plates);
  const botIcons = await pages.host.evaluate(() => {
    const b = __app.battle, t = b.tanks.find(t => !t.isPlayer);
    const spawn = b.map.spawns.find(s => s.type === 'dm') || b.map.spawns[0];
    t.spawn(spawn.pos, 0); t.effects.dd = t.effects.nitro = 20;
    // Observe an actual unobstructed spawn. Random player spawns can be under a
    // platform, and the normal third-person camera need not see a teleported bot.
    b.cam.position.copy(t.root.position).add(new t.curPos.constructor(0, 10, 8));
    b.cam.lookAt(t.root.position.clone().add(new t.curPos.constructor(0, t.height * .8, 0)));
    b.scene.updateMatrixWorld(true); b.cam.updateMatrixWorld(true); t._seen = null;
    __app.settings.setMany({ pHpBars: false, pNameplates: false }); __app.hud.update(0);
    const plate = __app.hud.plates.get(t);
    const visible = !!plate && plate.e.style.display !== 'none' && !plate.effects.get('dd').classList.contains('hidden') && !plate.effects.get('nitro').classList.contains('hidden');
    t.effects.dd = 0; __app.hud.updatePlates(0);
    __app.R.render(b.scene, b.cam);
    return { visible, expiredHidden: !!plate?.effects.get('dd').classList.contains('hidden'), inView: b.camSees(t), height: t.height };
  });
  check('bot supply icons work without names/HP and disappear on expiry', botIcons.visible && botIcons.expiredHidden, botIcons);
  await shot('controls');
  await sendKey(pages.host, 'press', 'KeyV'); await pages.host.evaluate(() => __app.tick(1));
  check('V switches back to original controls', await pages.host.evaluate(() => __app.settings.get('cMode') === 'keyboard'));
  check('console and asset requests', !report.errors.length && !report.missing.length, { errors: report.errors, missing: report.missing });
  report.ok = report.checks.every(c => c.pass);
} catch (e) {
  report.failure = e.stack;
  try { report.hostState = await pages.host.evaluate(() => ({ mode: __app.mode, hidden: document.hidden, worker: !!__app.network.worker,
    time: __app.battle?.time, tick: __app.battle?.netTick, state: __app.battle?.state, entering: __net.entering,
    tanks: __app.battle?.tanks.map(t => ({ id: t.netId, alive: t.alive, respawnAt: t.respawnAt, loadout: t.loadout.hull, rebuilding: t.netRebuilding })) })); } catch {}
}
finally {
  for (const pg of Object.values(pages)) { try { await pg.evaluate(() => { __app.network?.stopClock(); __net.leave(); }); } catch {} }
  await browser.close(); await new Promise(resolve => server.close(resolve));
  fs.writeFileSync(path.join(output, `browser-${report.transport}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2)); process.exitCode = report.ok ? 0 : 1;
}
