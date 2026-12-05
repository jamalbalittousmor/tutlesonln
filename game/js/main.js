// Application: renderer, screens (play / hangar / battle), loading screen, main loop, global keys.  v3
import { loadManifest, getJSON, ORIG } from './core/assets.js';
import { settings, GFX_PRESETS } from './core/settings.js';
import { setTexRenderer, setTexQuality, DETAIL_U } from './gfx/texquality.js';
import { setSkinStyle } from './gfx/tankskin.js';
import { profile } from './core/profile.js';
import { input } from './core/input.js';
import { audio } from './core/audio.js';
import { el, pick } from './core/util.js';
import { Renderer } from './gfx/renderer.js';
import { Battle } from './game/battle.js';
import { Shell } from './ui/shell.js';
import { PlayScreen } from './ui/play.js';
import { HangarScreen } from './ui/hangar.js';
import { openSettings } from './ui/settings.js';
import { Hud } from './ui/hud.js';
import { NetLobby } from './ui/netlobby.js';
import { net } from './net/session.js';
import { installHost, installClient, rebuildTank, addPlayerTank } from './net/battleNet.js';
import { openNetGarage } from './ui/netgarage.js';
import { setUiRoot, anyWindowOpen, closeTopWindow, confirmBox, openName, toast } from './ui/windows.js';

const HULL_POOL = ['wasp', 'hunter', 'titan', 'dictator', 'hornet', 'viking', 'mammoth'];
const TURRET_POOL = ['smoky', 'firebird', 'twins', 'railgun', 'isida', 'thunder', 'freeze', 'ricochet', 'shaft'];

const TIPS = [
  'Управление мышью (как в World of Tanks): мышь — обзор и наведение, ЛКМ — выстрел, колесо — дистанция камеры.',
  'Shift или колесо до упора — снайперский вид с приближением ×2, ×4, ×8.',
  'Маркер ствола показывает, куда реально попадёт снаряд с учётом автодоводки.',
  'Классическое управление 2011 года (Z/X — башня, пробел — выстрел) включается в Настройках → Управление.',
  'Клавиши 1–5 включают припасы: аптечку, двойную защиту, двойной урон, ускорение и мину.',
  'Шафт: короткое нажатие — обычный выстрел, удержание — снайперский режим. Чем дольше целитесь, тем сильнее выстрел.',
  'Рельса стреляет насквозь: одним выстрелом можно поразить сразу несколько танков.',
  'Изида лечит союзников и отнимает здоровье у противников.',
  'Огнемёт поджигает противника, Фриз — замедляет его движение и поворот башни.',
  'Рикошет отскакивает от стен: стреляйте из-за угла!',
  'Гром наносит урон по площади — и вам тоже, если стрелять в упор.',
  'Враги подсвечиваются красным контуром, союзники — зелёным. Танк за укрытием виден силуэтом.',
  'Всё открыто: любые пушки, корпуса, модификации и краски — в Ангаре.',
  'Настройки → Отладка: бессмертие, убийство с одного выстрела, без перезарядки.',
  'Delete — самоуничтожение, если танк перевернулся или застрял.',
  'В режиме «Захват флага» клавиша F бросает флаг.',
  'Краски защищают от определённых пушек. Подбирайте краску под противников!',
  'Tab — статистика боя, Enter — чат, T — командный чат.',
  'Esc — меню боя: настройки, пауза, рестарт раунда и выход.',
];

// v9: material model. auto = by graphics: unlit / classic tanks → classic, strong shadows + AO → full, else limited
function pbrMode(g, v) {
  if (v && v !== 'auto') return v;
  if (!g.gLit || g.gTankStyle === 'classic') return 'classic';
  return (g.gShadows || 0) >= 2048 && g.gAO && g.gAO !== 'off' ? 'full' : 'limited';
}

class App {
  constructor() {
    this.canvas = document.getElementById('view');
    this.canvasHome = { parent: this.canvas.parentNode, next: this.canvas.nextSibling };
    this.uiRoot = document.getElementById('ui');
    setUiRoot(this.uiRoot);
    this.profile = profile; this.settings = settings;
    this.battle = null; this.mode = 'boot'; this.loadingBattle = false;
    this.last = performance.now();
    window.__app = this;
window.__net = net;
window.__input = input; // отладка: состояние ввода (тесты, разбор «не едет»)
  }

  async start() {
    // renderer + automatic graphics level by GPU
    try { this.R = new Renderer(this.canvas); }
    catch (e) { this.fatal('Не удалось запустить WebGL', 'Ваша видеокарта или драйвер не поддерживает WebGL 2. Обновите драйвер видеокарты или запустите игру через launcher.py.'); return; }
    this.R.onRestore = () => this.contextRestored();
    setTexRenderer(this.R.r);
    this.autoQuality = this.detectQuality();
    this.applySettings(true);
    settings.on('changeMany', (keys) => { if (keys.some(k => k[0] === 'g' && k !== 'gFpsLimit')) this.applySettings(false, keys); });
    // original assets imported from the user's archive
    this.man = await loadManifest();
    if (!this.man) { this.missingAssets(); return; }
    // screens
    this.shell = new Shell(this, this.uiRoot);
    this.play = new PlayScreen(this, this.uiRoot);
    this.hangar = new HangarScreen(this, this.uiRoot);
    this.netlobby = new NetLobby(this, this.uiRoot);
    const h = el('div'); this.uiRoot.append(h); this.hud = new Hud(this, h);
    this.loading = this.makeLoading(); this.uiRoot.append(this.loading.root);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyB' && this.mode === 'battle' && this.battle && net.role && !anyWindowOpen()) { e.preventDefault(); openNetGarage(this); }
    });
    this.bindGlobal();
    this.setMode('play');
    if (profile.isNew) openName(this, true);
    requestAnimationFrame((t) => this.loop(t));
  }

  detectQuality() {
    let name = '';
    try { const gl = this.R.r.getContext(); const ext = gl.getExtension('WEBGL_debug_renderer_info'); name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch (e) { /* ignore */ }
    this.gpuName = String(name || '');
    this.softGpu = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(this.gpuName);
    if (this.softGpu) return 'classic';
    if (/intel|mali|adreno|powervr|videocore|vivante/i.test(this.gpuName)) return 'medium';
    if (/RTX\s*[2345]0[789]0|RTX\s*[45]0[6]0|RX\s*[6789][789]\d\d/i.test(this.gpuName)) return 'ultra';
    return 'high';
  }
  get qualityName() { const q = settings.get('gPreset'); return q === 'auto' ? this.autoQuality : q; }
  // effective graphics options: "auto" = the preset picked for this GPU
  effectiveGfx() {
    const g = settings.gfx();
    return settings.get('gPreset') === 'auto' ? { ...g, ...GFX_PRESETS[this.autoQuality].v } : g;
  }
  applySettings(initial, keys) {
    const g = this.effectiveGfx();
    const before = this.appliedGfx || null;
    const auto = settings.get('gPreset') === 'auto';
    // software rasterizer (no GPU acceleration): lower the internal resolution automatically
    this.R.configure(g, auto && this.softGpu ? 0.6 : 1);
    setTexQuality({ aniso: g.gAniso, bias: g.gMipBias, up: g.gTexUp, sharpen: 0.5, alphaToCoverage: (g.gMSAA | 0) > 0 });
    setSkinStyle({ style: g.gTankStyle, lit: !!g.gLit, pbr: pbrMode(g, settings.get('gPBR')) });
    DETAIL_U.value = g.gLit ? (g.gDetail || 0) : 0;
    this.appliedGfx = g;
    if (!initial && before) {
      const heavy = ['gLit', 'gTexUp', 'gTankStyle'].some(k => before[k] !== g[k]);
      if (this.battle) {
        this.battle.applyGfx(g);
        if (heavy) toast('Материалы и текстуры обновятся в следующем бою');
      }
      if (this.hangar && (heavy || before.gShadows !== g.gShadows || before.gEnv !== g.gEnv)) this.hangar.rebuild3D();
    }
    this.applyViewport();
  }

  // ---------------------------------------------------------------- screens
  setMode(m) {
    this.mode = m;
    this.play && (m === 'play' ? this.play.show() : this.play.hide());
    this.hangar && (m === 'hangar' ? this.hangar.show() : this.hangar.hide());
    this.netlobby && (m === 'net' ? this.netlobby.show() : this.netlobby.hide());
    if (this.shell) { this.shell.root.classList.toggle('hidden', m === 'battle' || m === 'loading'); this.shell.setMode(m); }
    document.body.dataset.mode = m;
    // one WebGL canvas for everything: full window in battle, behind the hangar screen in the hangar
    this.placeCanvas(m === 'hangar' && this.hangar ? this.hangar.view : null);
    this.canvas.style.visibility = m === 'battle' ? 'visible' : 'hidden'; // the hangar shows it when its scene is ready
    this.applyViewport();
  }
  placeCanvas(host) {
    const cv = this.canvas;
    if (host) { if (cv.parentNode !== host) host.prepend(cv); }
    else if (cv.parentNode !== this.canvasHome.parent) {
      const { parent, next } = this.canvasHome;
      if (next && next.parentNode === parent) parent.insertBefore(cv, next); else parent.prepend(cv);
    }
  }
  confirmLeave(text, fn) {
    if (!this.battle) { fn(); return; }
    confirmBox('Выход из боя', text, 'Выйти', () => { this.leaveBattle(true, false); fn(); });
  }
  goPlay() { if (this.loadingBattle) return; this.confirmLeave('Покинуть бой и вернуться к выбору карты?', () => this.setMode('play')); }
  goHangar() { if (this.loadingBattle) return; this.confirmLeave('Покинуть бой и перейти в ангар?', () => this.setMode('hangar')); }
  goNet() { if (this.loadingBattle) return; this.confirmLeave('Покинуть бой и вернуться в лобби?', () => this.setMode('net')); }
  openSettings(tab) { return openSettings(this, tab); }

  async startBattle(cfg) {
    if (this.loadingBattle) return;
    if (this.battle) this.leaveBattle(true, false);
    this.loadingBattle = true;
    const man = this.man; const meta = man.maps.find(m => m.id === cfg.mapId);
    this.loading.show(meta ? meta.name : '', cfg);
    this.setMode('loading');
    const b = new Battle(this, cfg);
    try {
      await b.load((p, label) => this.loading.set(p, label));
    } catch (e) {
      console.error(e);
      this.loadingBattle = false; this.loading.hide();
      try { b.dispose(); } catch (e2) { /* ignore */ }
      this.setMode('play');
      toast('Не удалось загрузить бой: ' + e.message, 5000);
      return;
    }
    this.loadingBattle = false;
    this.battle = b;
    this.hud.bind(b);
    this.bindXp(b);
    input.captureGame = true; input.clear();
    this.setMode('battle');
    this.loading.hide();
    this.focusGame();
    audio.play('spawn', { ui: true, vol: 0.6 });
    audio.playMusic('battle'); audio.ambience(true);
  }
  // Хост: проверить и применить смену техники (себе или клиенту по просьбе).
  async applyNetLoadout(peerId, lo) {
    const b = this.battle;
    if (!b || !net.isHost || !lo) return false;
    const tank = peerId === net.transport.selfId ? b.player : b.playerByPeer(peerId);
    if (!tank) return false;
    const L = net.lobby;
    if ((L.hullsOff || []).includes(lo.hull) || (L.turretsOff || []).includes(lo.turret)) return false; // пул
    const clean = {
      hull: lo.hull, hullMod: Math.max(0, Math.min(3, lo.hullMod | 0)),
      turret: lo.turret, turretMod: Math.max(0, Math.min(3, lo.turretMod | 0)),
      paint: lo.paint || tank.loadout.paint, skin: null,
    };
    await rebuildTank(b, tank, clean);
    const p = net.players.get(peerId);
    if (p) p.loadout = { ...tank.loadout };
    net.sendEvent({ k: 'loadout', id: tank.netId, lo: tank.loadout });
    return true;
  }

  // Хост: игрок вошёл после старта — создать ему танк и выдать конфиг, где он уже есть.
  async admitLateJoiner(peerId) {
    const b = this.battle;
    if (!b || !net.isHost || !net.started) return;
    if (b.playerByPeer(peerId)) return;
    const p = net.players.get(peerId);
    if (!p) return;
    const tank = await addPlayerTank(b, net, { peerId, name: p.name, team: p.team, loadout: p.loadout });
    if (net.cfg && net.cfg.net && Array.isArray(net.cfg.net.players)) {
      net.cfg.net.players.push({ peerId, name: p.name, team: tank.team, ready: true, loadout: tank.loadout, rank: p.rank | 0 });
      net.resendStart(peerId, net.cfg);
    }
  }
  // ---- сеть: тикер для хоста. В фоновой вкладке requestAnimationFrame задушен, и мир «замирает»,
  // поэтому хост-симуляцию дополнительно тянет Worker: его таймеры браузер душит намного позже.
  startNetTicker() {
    if (this._netTicker) return;
    try {
      const src = "let id=null;onmessage=e=>{if(e.data==='start'){if(id)clearInterval(id);id=setInterval(()=>postMessage(1),10)}else if(e.data==='stop'){clearInterval(id);id=null}}";
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'application/javascript' })));
      w.onmessage = () => this.netHiddenTick();
      w.postMessage('start');
      this._netTicker = w;
      this._netTickerEl = document.createElement('div');
      this._netTickerEl.id = 'net-host-warn';
      this._netTickerEl.className = 'hidden';
      this._netTickerEl.textContent = 'Вы хост: вкладка в фоне — бой идёт медленнее. Вернитесь на неё.';
      document.body.append(this._netTickerEl);
      document.addEventListener('visibilitychange', () => this.updateHostBanner());
      this.updateHostBanner();
    } catch (e) { console.warn('[net] worker ticker:', e && e.message); }
  }

  stopNetTicker() {
    if (this._netTicker) { try { this._netTicker.postMessage('stop'); this._netTicker.terminate(); } catch (e) { /* ignore */ } }
    this._netTicker = null;
    if (this._netTickerEl) { this._netTickerEl.remove(); this._netTickerEl = null; }
  }

  updateHostBanner() {
    const el2 = this._netTickerEl; if (!el2) return;
    const on = document.hidden && net.isHost && this.mode === 'battle' && this.battle;
    el2.classList.toggle('hidden', !on);
  }

  // один шаг симуляции вне requestAnimationFrame (вызывается воркером)
  netHiddenTick() {
    if (!document.hidden) return;
    if (!net.isHost || !this.battle || this.mode !== 'battle') return;
    const now = performance.now();
    const last = this._netTickAt || now;
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    this._netTickAt = now;
    if (dt <= 0) return;
    this.updateHostBanner();
    try { this.battle.frame(dt); input.endFrame(); } catch (e) { console.error(e); }
  }
  // ---- сеть: сборка конфига боя из настроек лобби (только хост) и запуск боя у всех
  startNetBattleFromLobby() {
    if (!net.isHost) return;
    const L = net.lobby;
    const man = this.man;
    const pTier = 3;
    const botNames = ['Vovan_2000', 'DeD_MoPo3', 'Snaiper_RU', 'Bratok', 'Sanya_Pro', 'KoT_B_CanoGax', 'Tankist_86', 'Pyro_Max', 'Kolyan', 'Zloy_Ded', 'Dimon4ik', 'Mr_Railgun'];
    const hulls = HULL_POOL.filter(h => !(L.hullsOff || []).includes(h));
    const turrets = TURRET_POOL.filter(t => !(L.turretsOff || []).includes(t));
    const pick = (arr, i) => arr[Math.floor(Math.random() * arr.length)] || arr[0];
    const bots = [];
    const nBots = Math.max(0, Math.min(20, L.bots | 0));
    for (let i = 0; i < nBots; i++) {
      bots.push({
        name: botNames[i % botNames.length] + (i >= botNames.length ? '_' + (i + 1) : ''),
        team: null,
        loadout: {
          hull: pick(hulls.length ? hulls : HULL_POOL, i), hullMod: L.botTier === 'low' ? 0 : 3,
          turret: pick(turrets.length ? turrets : TURRET_POOL, i), turretMod: L.botTier === 'low' ? 0 : 3,
          paint: 'colormap', skin: null,
        },
      });
    }
    const cfg = {
      mapId: L.mapId, mode: L.mode, theme: null,
      timeLimit: L.timeLimit | 0, scoreLimit: 0, maxPlayers: 16,
      bots: nBots, botLevel: L.botLevel, botTier: L.botTier === 'any' ? 'mixed' : L.botTier,
      supplies: L.supplies || 'all', ff: !!L.ff, sky: L.sky || 'auto',
      netBots: bots,
      tuning: L.tuning || { hull: {}, turret: {} },
      netNoReload: !!L.noReload, netOneShot: !!L.oneShot, netGod: !!L.god,
    };
    net.start(cfg);
  }

  // вызывается у всех по сообщению START (хост — сразу после нажатия, клиент — по сети)
  async startNetBattle(cfg) {
    // сетевой бой не должен стартовать «под модалкой»: пока окно открыто, ввод выключен (input.enabled=false)
    // и игрок не может ни ехать, ни стрелять. Закрываем всё, что осталось от меню/первого запуска.
    for (let i = 0; i < 8 && closeTopWindow(); i++) { /* закрыть все окна */ }
    document.querySelectorAll('.modal-back').forEach(e => e.remove());
    const bcfg = { ...cfg };
    bcfg.net = { ...(bcfg.net || {}), myPeerId: (net.transport && net.transport.selfId) || '' };
    bcfg.playerLoadout = (bcfg.net && bcfg.net.players ? (bcfg.net.players.find(p => p.peerId === bcfg.net.myPeerId) || {}).loadout : null) || profile.loadout();
    await this.startBattle(bcfg);
    const b = this.battle;
    if (!b) return;
    if (net.isHost) {
      installHost(b, net);
      // просьбы клиентов: смена техники
      net.on('request', (peerId, kind, payload) => { if (kind === 'loadout') this.applyNetLoadout(peerId, payload); });
    } else {
      installClient(b, net);
    }
    net.attachBattle(b);
    this.startNetTicker();
    // опоздавший: хост догружает танк и выдаёт ему полный конфиг
    net.on('peer', (peerId) => this.admitLateJoiner(peerId));
    // чат из сети → в фид боя (своё сообщение уже показано локально из battle.say)
    net.on('chat', (m) => { if (m && !m.self && this.battle) this.battle.emit('chat', { who: { name: m.from }, text: m.text }); });
  }
  // v9: cosmetic experience — the player's battle score is added to the profile XP; rank-up = sound + message
  bindXp(b) {
    b.on('score', (t, n) => {
      if (!t || !t.isPlayer || !(n > 0) || !settings.get('pRanks')) return;
      const r = profile.addXp(n);
      if (r == null) return;
      t.rankIdx = r;
      audio.play('rankUp', { ui: true, vol: 0.9, vary: 0 });
      b.centerMessage('Новое звание: ' + profile.rankName, '#ffd84a', 4);
    });
  }
  leaveBattle(skipConfirm, toMenu = true) {
    const b = this.battle; if (!b) return;
    const go = () => {
      this.hud.unbind();
      b.dispose(); this.battle = null;
      audio.ambience(false); audio.playMusic('menu');
      input.captureGame = false; input.exitLock(); input.enabled = true;
      if (toMenu) this.setMode('play');
    };
    if (skipConfirm) go(); else confirmBox('Выход из боя', 'Покинуть бой?', 'Выйти', go);
  }
  focusGame() {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (this.battle) input.requestLock(this.canvas);
  }
  toggleFullscreen() {
    // in launcher.py the whole window goes fullscreen (same as F11)
    if (window.__launcher) { location.href = 'tanki://launcher/fullscreen'; return; }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => toast('Полноэкранный режим недоступен'));
  }
  quit() {
    if (this.battle) this.leaveBattle(true, false);
    if (window.__launcher) { location.href = 'tanki://launcher/quit'; return; }
    window.close();
    setTimeout(() => toast('Чтобы выйти, закройте окно или вкладку'), 300);
  }
  // +/- : size of the 3D view inside the window (as in the 2011 client)
  setViewport(v) { settings.set('viewport', Math.round(v * 10) / 10); this.applyViewport(); }
  applyViewport() {
    const v = this.mode === 'battle' ? (settings.get('viewport') || 1) : 1;
    const s = this.canvas.style;
    if (v >= 0.999) { s.width = '100%'; s.height = '100%'; s.left = '0'; s.top = '0'; this.canvas.classList.remove('framed'); }
    else { s.width = v * 100 + '%'; s.height = v * 100 + '%'; s.left = (1 - v) * 50 + '%'; s.top = (1 - v) * 50 + '%'; this.canvas.classList.add('framed'); }
  }

  // ---------------------------------------------------------------- global input
  bindGlobal() {
    const unlockAudio = () => { audio.init().then(() => { audio.resume(); audio.playMusic(this.battle ? 'battle' : 'menu'); }); };
    window.addEventListener('pointerdown', unlockAudio);
    window.addEventListener('keydown', unlockAudio);
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') {
        if (this.hud && this.hud.chatOpen) return;
        if (anyWindowOpen()) { closeTopWindow(); e.preventDefault(); return; }
        if (this.battle && this.mode === 'battle') { this.hud.openMenu(); e.preventDefault(); }
      } else if (e.code === 'F11' && !e.repeat) { e.preventDefault(); this.toggleFullscreen(); }
    });
    this.canvas.addEventListener('mousedown', () => { if (this.battle && this.mode === 'battle' && !input.mouse.locked && !anyWindowOpen()) input.requestLock(this.canvas); });
    document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) input.mouse.buttons = 0; });
    window.addEventListener('contextmenu', (e) => { if (!(e.target && e.target.tagName === 'INPUT')) e.preventDefault(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) input.clear(); });
  }

  // ---------------------------------------------------------------- main loop
  // deterministic stepping for automated tests: __app.manual = true; __app.tick(frames)
  tick(n = 1, dt = 1 / 60) {
    const b = this.battle; if (!b) return;
    for (let i = 0; i < n; i++) { b.frame(dt); this.hud.update(dt); input.endFrame(); }
    this.R.render(b.scene, b.cam);
  }
  loop(now) {
    const lim = settings.get('gFpsLimit') | 0;
    if (lim > 0 && now - this.last < 1000 / lim - 1.5) { requestAnimationFrame((t) => this.loop(t)); return; }
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000)); this.last = now;
    if (this.manual) { requestAnimationFrame((t) => this.loop(t)); return; }
    try {
      const b = this.battle;
      if (b && this.mode === 'battle') {
        // windows (menu / results / settings) do not stop the battle — like the online original; P pauses
        // В сетевом бою управление не должно зависеть от остатков окон меню: закрываем их на старте,
        // но страховка нужна — иначе клиент «не едет», хотя бой идёт. Чат по-прежнему глушит ввод.
        const netBattle = !!(b.netSession && b.netSession.role);
        input.enabled = !this.hud.chatOpen && (netBattle || !anyWindowOpen());
        b.frame(dt);
        this.R.render(b.scene, b.cam);
        this.hud.update(dt);
      } else if (this.mode === 'hangar') this.hangar.frame(dt);
    } catch (e) { console.error(e); }
    input.endFrame();
    requestAnimationFrame((t) => this.loop(t));
  }

  // ---------------------------------------------------------------- loading screen
  makeLoading() {
    const bar = el('i'), lbl = el('div', { class: 'lbl' }), tip = el('div', { class: 'tip' }), name = el('div', { class: 'mapname' });
    const logo = el('img', { class: 'logo', alt: '', src: ORIG + (this.man.ui && this.man.ui.logo ? this.man.ui.logo : 'ui/logo.png') });
    logo.onerror = () => { logo.replaceWith(el('div', { class: 'logo-t' }, 'ТАНКИ ОНЛАЙН')); };
    const root = el('div', { id: 'loading', class: 'screen full hidden' }, el('div', { class: 'shade' }), el('div', { class: 'box' }, logo, name, el('div', { class: 'bar' }, bar), lbl, tip));
    let tipT = 0;
    return {
      root,
      show: (mapName, cfg) => {
        const shots = (this.man.ui && this.man.ui.shots) || [];
        root.style.backgroundImage = shots.length ? `url("${ORIG}${pick(shots)}")` : 'none';
        name.textContent = mapName + (cfg && cfg.mode ? ' — ' + ({ DM: 'Каждый за себя', TDM: 'Командный бой', CTF: 'Захват флага' }[cfg.mode]) : '');
        bar.style.width = '0%'; lbl.textContent = 'Загрузка…'; tip.textContent = pick(TIPS);
        root.classList.remove('hidden');
        clearInterval(tipT); tipT = setInterval(() => { tip.textContent = pick(TIPS); }, 6000);
      },
      set: (p, label) => { bar.style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%'; if (label) lbl.textContent = label + '… ' + Math.round(p * 100) + '%'; },
      hide: () => { root.classList.add('hidden'); clearInterval(tipT); },
    };
  }

  // ---------------------------------------------------------------- error screens
  // the GPU process was reset: redraw everything that lives only in render targets
  contextRestored() {
    console.warn('WebGL: контекст восстановлен');
    try { if (this.battle && this.battle.skyBox) this.battle.skyBox.bakeEnv(); } catch (e) { console.warn(e); }
    if (this.hangar && this.hangar.h) this.hangar.h.contextRestored();
  }
  missingAssets() {
    const box = el('div', { class: 'window', style: { width: 'min(640px, 92vw)' } },
      el('div', { class: 'w-head' }, el('div', { class: 'w-title' }, 'Не найдены оригинальные ресурсы игры')),
      el('div', { class: 'w-body' },
        el('p', {}, 'Модели танков, карты, текстуры и небо 2011 года не входят в код игры: они импортируются из вашего архива с ресурсами Танков Онлайн (тот самый ZIP с папкой 04_TanksTestingTool).'),
        el('p', {}, el('b', {}, 'Самый простой способ: '), 'запустите ', el('code', {}, 'launcher.py'), ' — при первом запуске он сам предложит выбрать архив и всё импортирует.'),
        el('p', {}, el('b', {}, 'Вручную: '), el('code', {}, 'python tools/import_assets.py путь/к/архиву.zip'), ' — после этого перезапустите игру.'),
        el('p', { class: 'dim' }, 'Ресурсы копируются в папку game/orig и используются только локально, для личной игры.')),
      el('div', { class: 'w-foot' },
        window.__launcher ? el('button', { class: 'btn primary', onclick: () => { location.href = 'tanki://launcher/import'; } }, 'Выбрать архив и импортировать…') : null,
        el('button', { class: 'btn' + (window.__launcher ? ' ghost' : ' primary'), onclick: () => location.reload() }, 'Проверить снова')));
    this.uiRoot.append(el('div', { class: 'modal-back in' }, box));
  }
  fatal(title, text) {
    this.uiRoot.append(el('div', { class: 'modal-back in' }, el('div', { class: 'window', style: { width: 'min(560px, 92vw)' } }, el('div', { class: 'w-head' }, el('div', { class: 'w-title' }, title)), el('div', { class: 'w-body' }, text))));
  }
}

const app = new App();
app.start().catch((e) => { console.error(e); app.fatal('Ошибка запуска', String(e && e.message || e)); });
