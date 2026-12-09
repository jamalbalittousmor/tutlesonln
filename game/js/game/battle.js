// One battle on an original 2011 map: world, tanks + bots, DM / TDM / CTF rules, damage, score,
// respawn with ghost mode, delayed self-destruct, end of round with results and automatic restart (as on the 2011 servers).
// v3 sandbox: no crystals / experience / battle fund; bot equipment comes from the battle setup (botTier).
import * as THREE from 'three';
import { Emitter, clamp, rand, pick, shuffle, DEG, lerp, wrapAngle } from '../core/util.js';
import { getManifest, releaseMapTextures } from '../core/assets.js';
import { clearSkins } from '../gfx/tankskin.js';
import { buildMap } from '../gfx/mapbuild.js';
import { makeSky, makeProcSky, skyInfo, SkyBox } from '../gfx/sky.js';
import { todLight } from '../gfx/tod.js';
import { FX } from '../gfx/effects.js';
import { Physics, initPhysics } from './physics.js';
import { Tank, applyPhysicsTuning, setModelVisible } from './tank.js';
import { createWeapon, Projectiles } from './weapons.js';
import { Bonuses, parachuteMaterials } from './bonuses.js';
import { Flags, OTHER } from './ctf.js';
import { NavGrid } from './nav.js';
import { Bot, BOT_NAMES } from './ai.js';
import { TankCamera, ZOOMS, viewDir } from './camera.js';
import { steeringPoint, stableSteeringPoint, barrelAngles } from './aiming.js';
import { setSteeringTarget, advanceLocalSteering, resetLocalSteering } from './steering.js';
import { loadTuning } from '../core/content.js';
import { CAMERA_DEFAULTS } from './cameraMotion.js';
import { ScreenMotion } from './screenMotion.js';
import { clearAOMaterials } from '../gfx/ssao.js';
import * as S from '../data/stats.js';
import { audio } from '../core/audio.js';
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { tuneScene } from '../gfx/texquality.js';
import { Outlines } from '../gfx/outline.js';
import { tunedStats, emptyInput } from '../net/protocol.js';

const STEP = 1 / 60;
// WoT-style control: the gun elevates/depresses towards the reticle within these limits (rad)
export const GUN_UP = 20 * Math.PI / 180, GUN_DOWN = 10 * Math.PI / 180;
const WRECK_TIME = 3, RESPAWN_TIME = 4.2, SELF_DESTRUCT = 3, RESTART_TIME = 10;
const IMPULSE_K = 0.42;
export const CAM_NEAR = 0.45, CAM_FAR = 2600, SKY_SIZE = 2400; // near/far tuned against z-fighting (was 0.1 / 6000)
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _q2v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export const DEFAULT_CFG = {
  mapId: 'summer_sandal', mode: 'DM', theme: null, sky: null, timeLimit: 15, scoreLimit: 0, maxPlayers: 8, bots: 7,
  botLevel: 'normal', botTier: 'mine', ff: false, autobalance: true, supplies: 'all', playerTeam: null, name: '',
};
export const MODE_RU = { DM: 'Каждый за себя', TDM: 'Командный бой', CTF: 'Захват флага' };
export const TEAM_RU = { red: 'Красные', blue: 'Синие' };

export function themeOf(meta, cfg = {}) {
  if (cfg.theme) return cfg.theme;
  if (/^winter/.test(meta.id)) return 'winter';
  return 'summer';
}
export function defaultSky(meta, theme) {
  if (theme === 'space') return 'sky5';
  if (/нов(ым|ый) год/i.test(meta.name)) return 'sky7';
  if (theme === 'winter') return 'sky4';
  if (/пустын|иран/i.test(meta.name)) return 'sky3';
  return 'sky0';
}

// ------------------------------------------------------------------ bot equipment by tier (M0–M3) chosen in the battle setup
const TURRET_W = { smoky: 1, firebird: 1.15, twins: 1, railgun: 1.35, isida: 0.8, thunder: 1.1, freeze: 1, ricochet: 0.9, shaft: 0.75 };
const HULL_W = { wasp: 1, hunter: 1.3, titan: 1.1, dictator: 0.9, hornet: 1.15, viking: 1.1, mammoth: 0.8 };
const TIER_RANKS = [[0, 6], [5, 12], [11, 19], [18, 26]];
function weighted(items, w) { let sum = 0; for (const x of items) sum += w(x); let r = Math.random() * sum; for (const x of items) { r -= w(x); if (r <= 0) return x; } return items[items.length - 1]; }
// tier: 0..3 (fixed modification), 'mixed' (random per bot) or 'mine' (the player's average modification ±1)
export function botLoadout(tier, man, playerTier = 1) {
  let hm, tm;
  if (tier === 'mixed') { hm = Math.floor(Math.random() * 4); tm = Math.floor(Math.random() * 4); }
  else if (tier === 'mine') { const base = playerTier; hm = clamp(base + (Math.random() < 0.25 ? -1 : Math.random() < 0.2 ? 1 : 0), 0, 3); tm = clamp(base + (Math.random() < 0.25 ? -1 : Math.random() < 0.2 ? 1 : 0), 0, 3); }
  else { hm = tm = clamp(tier | 0, 0, 3); }
  const h = weighted(S.HULLS, id => HULL_W[id] || 1);
  const tt = weighted(S.TURRETS, id => TURRET_W[id] || 1);
  const paints = man.paints.length ? man.paints : [{ id: 'colormap' }];
  const paint = paints[Math.floor(Math.random() * paints.length)];
  let skin = null;
  if (tt === 'smoky' && Math.random() < 0.1) skin = 'smoky_xt';
  const tierAvg = Math.round((hm + tm) / 2);
  const [r0, r1] = TIER_RANKS[tierAvg];
  return { loadout: { hull: h, hullMod: hm, turret: tt, turretMod: tm, paint: paint.id, skin }, rank: Math.floor(rand(r0, r1 + 0.999)) };
}

// Множители ТТХ из лобби: оборачиваем функции таблиц, а не правим общие данные — иначе настройки
// одного боя протекли бы в следующий. Числа перемножаются, массивы вида dmg:[a,b] — поэлементно.
const TUNE_FIELDS = ['hp', 'speed', 'turn', 'mass', 'rot', 'reload', 'dmg', 'dps', 'fuel', 'heal', 'freeze', 'shots', 'tankReload', 'charge', 'fullCharge', 'aimDmg', 'damage'];
function tuneStats(base, tuning) {
  if (!tuning) return base;
  // формат: tuning.hull[id][mod] = { hp, speed, turn, mass }, tuning.turret[id][mod] = { reload, dmg:[a,b], rot, dps } —
  // это АБСОЛЮТНЫЕ значения из лобби, а не множители; данные общие не мутируем — возвращаем копию с кэшем.
  const cache = new Map();
  const wrap = (fn, kind) => (id, mod) => {
    const perId = (tuning[kind] || {})[id];
    if (!perId) return fn(id, mod);
    const over = perId[mod] || perId[String(mod)];
    if (!over || !Object.keys(over).length) return fn(id, mod);
    const key = kind + ':' + id + ':' + mod;
    if (cache.has(key)) return cache.get(key);
    const src = fn(id, mod);
    const out = { ...src };
    for (const [k, v] of Object.entries(over)) {
      if (!TUNE_FIELDS.includes(k)) continue;
      if (Array.isArray(out[k]) && Array.isArray(v)) out[k] = v.map((x, i) => (typeof x === 'number' ? x : out[k][i]));
      else if (typeof v === 'number' && isFinite(v) && v >= 0) out[k] = v;
    }
    cache.set(key, out);
    return out;
  };
  return { hull: wrap(base.hull, 'hull'), turret: wrap(base.turret, 'turret') };
}

export class Battle extends Emitter {
  constructor(app, cfg) {
    super();
    this.app = app;
    this.cfg = { ...DEFAULT_CFG, ...cfg };
    this.mode = this.cfg.mode;
    this.teamMode = this.mode !== 'DM';
    const rules = this.cfg.net?.lobby;
    this.stats = rules ? { hull: (id, mod) => tunedStats(S.hull(id, mod), 'hull', id, mod, rules),
      turret: (id, mod) => tunedStats(S.turret(id, mod), 'turret', S.turretKey(id), mod, rules) } : tuneStats({ hull: S.hull, turret: S.turret }, cfg.tuning);
    this.time = 0; this.roundStart = 0; this.state = 'loading'; this.paused = false;
    this.tanks = []; this.bots = []; this.player = null;    this.score = { red: 0, blue: 0 };
    this.acc = 0; this.frameNo = 0;
    this.engines = new Map();
    this.mouseYaw = null;
    this.chatOpen = false;
    this.disposed = false;
    this.roundNo = 1;
    // ---- сеть: client = мир не считаем, только применяем снапшоты; host = считаем и рассылаем
    this.netClient = !!cfg.net?.isClient;
    this.netSession = null;
    this.netTimeLeft = null;
    this.nextNetId = 0;
  }
  get quality() { return this.app.R.qName; }
  get elapsed() { return this.time - this.roundStart; }
  get timeLeft() { if (this.netTimeLeft != null) return this.netTimeLeft; return this.cfg.timeLimit > 0 ? Math.max(0, this.cfg.timeLimit * 60 - this.elapsed) : null; }
  // танк по сетевому идентификатору игрока (для инпутов с хоста)
  playerByPeer(peerId) { for (const t of this.tanks) if (t.netPeer === peerId) return t; return null; }

  // ================================================================== loading
  async load(onProgress = () => {}) {
    // v9: load-time marks per stage (battle.loadTimes, printed as [load] in the console)
    const T0 = performance.now(), lm = this.loadTimes = {}; let lastL = null, lastT = T0;
    const op0 = onProgress; onProgress = (p, label) => { if (label && label !== lastL) { const n = performance.now(); if (lastL) lm[lastL] = Math.round((lm[lastL] || 0) + n - lastT); lastL = label; lastT = n; } op0(p, label); };
    await Promise.all([applyPhysicsTuning(), loadTuning('camera', CAMERA_DEFAULTS)]);
    const man = getManifest();
    const meta = man.maps.find(m => m.id === this.cfg.mapId && m.ok) || (!this.cfg.net && man.maps.find(m => m.ok));
    if (!meta) throw new Error('Карта недоступна: ' + this.cfg.mapId);
    this.meta = meta; this.man = man;
    this.theme = themeOf(meta, this.cfg);
    if (!this.cfg.name) this.cfg.name = meta.name + ' ' + this.mode;
    if (this.mode === 'CTF' && !meta.modes.includes('CTF')) { this.mode = this.cfg.mode = 'TDM'; }
    const P = (a, b, label) => (p) => onProgress(a + (b - a) * clamp(p, 0, 1), label);
    await initPhysics();
    const scene = this.scene = new THREE.Scene();
    // ---- map geometry (original props / textures / collision primitives)
    const map = this.map = await buildMap(meta, { quality: this.quality, onProgress: P(0.02, 0.55, 'Загрузка карты') });
    scene.add(map.group);
    // ---- sky + lighting
    onProgress(0.56, 'Небо и освещение');
    await this.setupSky();
    // ---- physics (navigation is only used by authoritative bot controllers)
    this.gravity = this.theme === 'space' ? 4 : 10;
    this.physics = new Physics(this.gravity);
    this.physics.addMap(map.colliders);
    this.killY = map.bounds.min.y - 40;
    // ---- effects, bonuses, flags
    this.fx = new FX(scene, man, this.quality);
    this.fx.configure(this.app.R.g);
    const fxp = []; for (const w of ['smoky', 'thunder', 'shaft']) fxp.push('fx/' + w + '/m0/explosion.png', 'fx/' + w + '/m0/shot.png');
    await this.fx.preload(fxp).catch(() => {});
    this.projectiles = new Projectiles(this);
    this.bonuses = new Bonuses(this);
    await this.bonuses.init();
    if (this.mode === 'CTF') {
      if (!map.flags) { this.mode = this.cfg.mode = 'TDM'; }
      else { this.flags = new Flags(this); await this.flags.init(); }
    }
    // ---- camera
    this.cam = new THREE.PerspectiveCamera(settings.get('fov'), 16 / 9, CAM_NEAR, CAM_FAR);
    this.tcam = new TankCamera(this, this.cam);
    // ---- tanks
    onProgress(0.60, 'Танки');
    await this.createTanks(P(0.60, 0.75, 'Танки'));
    // No spawn or simulation step has run yet. NavGrid queries static geometry only.
    if (this.bots.length) {
      onProgress(0.75, 'Подготовка ботов');
      this.nav = new NavGrid();
      await this.nav.build(this.physics, map.bounds, map.spawns, P(0.75, 0.96, 'Подготовка ботов'));
    }
    // sprite strips of every weapon present in this battle
    onProgress(0.97, 'Эффекты');
    const wfx = new Set(); for (const t of this.tanks) for (const f of t.weapon.fxFiles()) if (f) wfx.add(f);
    await this.fx.packReady;
    for (const id of ['tank/explosion', 'tank/shockwave', 'tank/smoke', 'smoky/explosion', 'shaft/explosion', 'mine/main', 'dust']) if (this.fx.has(id)) wfx.add('pack:' + id);
    await this.fx.preload([...wfx]).catch(() => {});
    this.on('scope', (v) => { if (this.tcam.mode === 'scope' || this.tcam.mode === 'follow' || this.tcam.mode === 'swoop') this.tcam.mode = v ? 'scope' : 'follow'; });
    // initial spawn
    for (const t of this.tanks) this.respawn(t, true);
    this.tcam.snap(this.player);
    this.outlines = new Outlines(this);
    onProgress(0.99, 'Шейдеры');
    await this.warmShaders();
    this.state = 'play';
    this.roundStart = this.time;
    onProgress(1, 'Готово');
    lm.total = Math.round(performance.now() - T0); console.info('[load] ' + JSON.stringify(lm));
  }

  async setupSky() {
    const scene = this.scene, man = this.man;
    const g = this.app.R.g, lit = this.quality !== 'classic';
    const proc = this.cfg.sky === 'proc';
    const skyId = !proc && this.cfg.sky ? this.cfg.sky : defaultSky(this.meta, this.theme);
    const skyMeta = man.skies.find(s => s.id === skyId) || man.skies[0];
    this.skyId = proc ? 'proc' : skyMeta.id;
    // v4: time of day (cfg.tod) → sun / ambient / sky / haze; the sun keeps the azimuth of the map's own skybox
    let info = null, sky = null;
    try {
      if (proc) info = await skyInfo(skyMeta.file);
      else { sky = await makeSky(skyMeta.file, SKY_SIZE); info = sky; }
    } catch (e) { console.warn('sky', e); }
    const L = this.light = todLight(this.cfg.tod, info, { theme: this.theme, proc });
    this.skyInfo = info;
    const envOn = lit && g.gEnv !== false;
    try {
      if (proc) sky = makeProcSky(SKY_SIZE, L);
      if (sky) this.skyBox = new SkyBox(this.app.R.r, sky, { env: envOn }).attach(scene, { show: g.gSky !== false || proc, envIntensity: L.envI, tint: proc ? null : L.skyTint, sat: proc ? 1 : L.skySat });
      else scene.background = L.horizon.clone();
    } catch (e) { console.warn('sky', e); scene.background = new THREE.Color(0x9fb8c8); }
    this.sunDir = L.dir.clone();
    // T-059: near cascade (sharp) + far cascade (deliberately blocky, no hard cutoff at 60 m).
    const farOn = lit && (g.gShadows | 0) > 0 && g.gShadowFar !== false;
    const sun = this.sun = new THREE.DirectionalLight(lit ? L.sunColor : 0xfff3e2, lit ? L.sunI * (farOn ? 0.65 : 1) : 1.6);
    const sunFar = this.sunFar = new THREE.DirectionalLight(lit ? L.sunColor : 0xffffff, lit && farOn ? L.sunI * 0.35 : 0);
    // Light direction exists regardless of whether a shadow frustum will follow the camera.
    this.placeSun(sun, sun.target.position);
    this.placeSun(sunFar, sunFar.target.position);
    sunFar.castShadow = false;
    this.setupShadows(g);
    scene.add(sun, sun.target, sunFar, sunFar.target);
    const env = lit && !!(this.skyBox && this.skyBox.envRT);
    this.hemi = new THREE.HemisphereLight(L.hemiSky, L.hemiGround, lit ? (env ? L.hemiEnv : L.hemiNoEnv) : 1.25);
    scene.add(this.hemi);
    scene.userData.exposure = lit ? L.exposure : 1;
    if (lit) this.map.group.traverse(o => { const m = o.material; if (m && m.userData && m.userData.billboard) m.color.copy(L.spriteColor); });
    this.setupFog(g);
    if (this.theme === 'space') this.spaceSpin = true;
  }

  setupShadows(g) {
    const sun = this.sun; if (!sun) return;
    const lit = this.quality !== 'classic';
    const res = this.app.R.q.shadows | 0;
    if (!(lit && res > 0)) {
      sun.castShadow = false;
      if (this.sunFar) this.sunFar.castShadow = false;
      return;
    }
    sun.castShadow = true;
    if (sun.shadow.mapSize.x !== res) { sun.shadow.mapSize.set(res, res); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    // gShadowDist is total coverage, not a half extent. The near map keeps contact detail.
    const E = this.shadowExtent = Math.max(15, (g.gShadowDist || 60) * .5);
    Object.assign(sun.shadow.camera, { left: -E, right: E, top: E, bottom: -E, near: 100, far: 500 });
    const texel = (2 * E) / res;
    sun.shadow.bias = -0.00004; sun.shadow.normalBias = Math.max(0.008, Math.min(0.02, texel * 0.25));
    sun.shadow.intensity = this.light?.shadowI ?? 1;
    sun.shadow.radius = 1;
    sun.shadow.camera.updateProjectionMatrix();

    // Far cascade: low resolution (512–1024) over 240–360 m. Its edges are intentionally
    // blocky, but there is no visible wall where the near map ends.
    const far = this.sunFar;
    const farOn = far && g.gShadowFar !== false;
    if (far) {
      far.castShadow = !!farOn;
      if (!farOn) return;
      const farRes = Math.max(512, Math.min(1024, res >> 1));
      if (far.shadow.mapSize.x !== farRes) { far.shadow.mapSize.set(farRes, farRes); if (far.shadow.map) { far.shadow.map.dispose(); far.shadow.map = null; } }
      const farE = this.shadowFarExtent = Math.max(120, (g.gShadowDist || 60) * 3);
      Object.assign(far.shadow.camera, { left: -farE, right: farE, top: farE, bottom: -farE, near: 80, far: 1200 });
      const farTexel = (2 * farE) / farRes;
      far.shadow.bias = -0.00008; far.shadow.normalBias = Math.max(0.02, Math.min(0.08, farTexel * 0.25));
      far.shadow.intensity = this.light?.shadowI ?? 1;
      far.shadow.radius = 1;
      far.shadow.camera.updateProjectionMatrix();
    }
  }
  // distance haze in the colour of the horizon (the 2011 client had none)
  setupFog(g) {
    const scene = this.scene, lit = this.quality !== 'classic';
    const L = this.light;
    const size = this.map.bounds.getSize(_v); const diag = Math.hypot(size.x, size.z);
    scene.fog = null;
    const k = L ? L.fogMul : 1;
    if (!lit || g.gFog === 'off' || k < 0.02) return;
    const fogCol = L ? L.fogColor.clone() : new THREE.Color(0xb0c0d0);
    if (g.gFog === 'light') scene.fog = new THREE.Fog(fogCol, Math.max(160, diag * 1.1) / k, Math.max(900, diag * 4.5) / k);
    else scene.fog = new THREE.Fog(fogCol, Math.max(110, diag * 0.6) / k, Math.max(650, diag * 2.8) / k);
  }
  // graphics settings changed during the battle: everything that can change live does
  applyGfx(g, before = null, keys = []) {
    const scene = this.scene; if (!scene || this.disposed) return;
    const lit = this.quality !== 'classic';
    const changed = k => !before || before[k] !== g[k];
    if (this.skyBox) {
      this.skyBox.wantEnv = lit && g.gEnv !== false;
      this.skyBox.setVisible(g.gSky !== false || this.skyId === 'proc');
      if (this.skyBox.wantEnv && !this.skyBox.envRT) this.skyBox.bakeEnv();
      scene.environment = this.skyBox.wantEnv && this.skyBox.envRT ? this.skyBox.envRT.texture : null;
    }
    this.applyLighting(g);
    if (this.fx) { this.fx.setLit(lit); this.fx.configure(g); }
    // T-059: materials are rebuilt from the cached geometry/textures, not from a battle restart.
    const mapChanged = changed('gLit') || changed('gTexUp');
    if (mapChanged) this.map?.rebuildMaterials?.(this.quality);
    const skinChanged = changed('gTankStyle') || changed('gPBR') || changed('gLit');
    const texChanged = changed('gTexUp') || changed('gTankStyle') || changed('gLit');
    if (skinChanged || texChanged) for (const t of this.tanks) {
      if (texChanged) t.refreshSkin();
      else t.refreshMaterials();
    }
    for (const t of this.tanks) t.refreshHeadlightPolicy?.();
    if (changed('gLit')) {
      this.bonuses?.refreshMaterials?.(lit);
      this.flags?.refreshMaterials?.(lit);
    }
    const fogBefore = !!scene.fog;
    this.setupFog(g);
    this.setupShadows(g);
    tuneScene(scene);
    // Uniform-only edits (exposure/GI strength/colour) must not invalidate every
    // material on the map. Texture defines are handled by tuneMaterial, and the
    // renderer detects fog/environment/light and shadow-program variants.
    if (fogBefore !== !!scene.fog || changed('gLit')) this.app.R.invalidate(scene);
  }
  // Keep sun/hemi/exposure consistent when gLit or gEnv changes in place.
  applyLighting(g = this.app.R.g) {
    const scene = this.scene, L = this.light; if (!scene || !L) return;
    const lit = this.quality !== 'classic';
    const env = lit && g.gEnv !== false && !!this.skyBox?.envRT;
    const farOn = lit && (g.gShadows | 0) > 0 && g.gShadowFar !== false;
    if (this.sun) {
      this.sun.color.copy(lit ? L.sunColor : new THREE.Color(0xfff3e2));
      this.sun.intensity = lit ? L.sunI * (farOn ? 0.65 : 1) : 1.6;
    }
    if (this.sunFar) {
      this.sunFar.color.copy(lit ? L.sunColor : new THREE.Color(0xffffff));
      this.sunFar.intensity = lit && farOn ? L.sunI * 0.35 : 0;
    }
    if (this.hemi) {
      this.hemi.color.copy(lit ? L.hemiSky : new THREE.Color(0xbcd2e8));
      this.hemi.groundColor.copy(lit ? L.hemiGround : new THREE.Color(0x605a50));
      this.hemi.intensity = lit ? (env ? L.hemiEnv : L.hemiNoEnv) : 1.25;
    }
    scene.userData.exposure = lit ? L.exposure : 1;
  }

  async createTanks(onProgress) {
    const prof = this.app.profile, man = this.man;
    const cfg = this.cfg;
    const pRank = prof.rank;
    const pl = new Tank(this, { name: prof.name, isPlayer: true, loadout: cfg.playerLoadout || prof.loadout() });
    pl.rankIdx = pRank;
    this.player = pl;
    const list = [pl];
    const names = shuffle(BOT_NAMES.slice().filter(n => n !== prof.name));
    // ---- сетевой бой: состав задаёт хост, у всех сторон он одинаковый, порядок = netId
    const netcfg = cfg.net;
    let done = 0;
    if (netcfg && Array.isArray(netcfg.players) && netcfg.players.length) {
      list.length = 0; this.tanks = [];
      this.nextNetId = 0;
      for (const p of netcfg.players) {
        const t = new Tank(this, { name: p.name, loadout: p.loadout, team: p.team || null, isPlayer: p.peerId === netcfg.myPeerId });
        t.netPeer = p.peerId;
        t.netId = p.netId || p.peerId;
        t.rankIdx = p.rank | 0;
        if (t.isPlayer) { this.player = t; t.rankIdx = p.rank | 0; }
        list.push(t);
      }
      for (const b of (netcfg.bots || [])) {
        const t = new Tank(this, { name: b.name, loadout: b.loadout, team: b.team || null });
        t.netId = b.netId;
        list.push(t);
      }
      await Promise.all(list.map(async (t) => {
        await t.build(man, this.quality);
        t.paintName = (man.paints.find(p => p.id === t.loadout.paint) || man.holidayPaints.find(p => p.id === t.loadout.paint) || { name: '' }).name;
        t.weapon = createWeapon(t, this);
        this.scene.add(t.root);
        onProgress(++done / list.length);
      }));
      this.tanks = list;
      if (!list.some(t => t.isPlayer)) throw new Error('В составе боя отсутствует ваш танк');
      // ботов-контроллеров держит только хост: клиент мира не считает
      if (!this.netClient) for (const t of list) if (!t.isPlayer && !t.netPeer) { t.bot = new Bot(this, t, cfg.botLevel); this.bots.push(t.bot); }
      this.assignRoles();
      return;
    }
    const roster = Array.isArray(cfg.roster) && cfg.roster.length ? cfg.roster.slice(0, Math.max(1, (cfg.maxPlayers || 32) - 1)) : null;
    const pL = pl.loadout, pTier = Math.round(((pL.hullMod | 0) + (pL.turretMod | 0)) / 2);
    const mk = (name, team) => {
      const g = botLoadout(cfg.botTier, man, pTier);
      const t = new Tank(this, { name, loadout: g.loadout });
      t.rankIdx = g.rank; t.team = team || null;
      list.push(t);
    };
    if (roster) for (const p of roster) mk(p.name || names.pop() || 'Танкист', p.team);
    else {
      const nBots = clamp(cfg.bots | 0, 0, 31);
      for (let i = 0; i < nBots; i++) mk(names[i % names.length] + (i >= names.length ? '_' + (i + 1) : ''));
    }
    // teams
    if (this.teamMode) {
      const others = list.slice(1);
      if (roster && others.every(t => t.team === 'red' || t.team === 'blue')) {
        const nr = others.filter(t => t.team === 'red').length, nb = others.length - nr;
        pl.team = cfg.playerTeam || (nr < nb ? 'red' : nb < nr ? 'blue' : (Math.random() < 0.5 ? 'red' : 'blue'));
        // autobalance: move one bot if the player's side became 2+ larger
        if (cfg.autobalance) {
          const cnt = (tm) => list.filter(t => t.team === tm).length;
          while (Math.abs(cnt('red') - cnt('blue')) > 1) {
            const big = cnt('red') > cnt('blue') ? 'red' : 'blue';
            const mv = others.filter(t => t.team === big).pop(); if (!mv) break;
            mv.team = OTHER[big];
          }
        }
      } else {
        const pt = cfg.playerTeam || (Math.random() < 0.5 ? 'red' : 'blue');
        pl.team = pt;
        const nRed = Math.floor(list.length / 2) + (list.length % 2 && pt === 'red' ? 1 : 0);
        let red = pt === 'red' ? 1 : 0;
        for (const t of shuffle(others)) { if (red < nRed) { t.team = 'red'; red++; } else t.team = 'blue'; }
      }
    } else for (const t of list) t.team = null;

    await Promise.all(list.map(async (t) => {
      await t.build(man, this.quality);
      t.paintName = (man.paints.find(p => p.id === t.loadout.paint) || man.holidayPaints.find(p => p.id === t.loadout.paint) || { name: '' }).name;
      t.weapon = createWeapon(t, this);
      this.scene.add(t.root);
      onProgress(++done / list.length);
    }));
    this.tanks = list;
    for (const t of list) if (!t.isPlayer) { t.bot = new Bot(this, t, cfg.botLevel); this.bots.push(t.bot); }
    this.assignRoles();
  }
  assignRoles() {
    if (this.mode !== 'CTF') return;
    for (const team of ['red', 'blue']) {
      const mates = this.bots.filter(b => b.t.team === team);
      mates.forEach((b, i) => { b.role = i % 3 === 0 ? 'defend' : i % 3 === 1 ? 'attack' : 'hunt'; });
      if (mates.length === 1) mates[0].role = 'attack';
    }
  }

  // ================================================================== rules helpers
  canDamage(a, b) {
    if (!a || !b || a === b) return false;
    if (!this.teamMode) return true;
    return a.team !== b.team || !!this.cfg.ff;
  }
  isAlly(a, b) { return this.teamMode && a !== b && a.team === b.team; }
  enemiesOf(t) { return this.tanks.filter(o => o !== t && o.alive && this.canDamage(t, o)); }

  pickSpawn(t) {
    const sp = this.map.spawns;
    let list = this.teamMode ? sp.filter(s => s.type === t.team) : sp.filter(s => s.type === 'dm');
    if (!list.length) list = sp.filter(s => s.type === 'dm');
    if (!list.length) list = sp;
    let best = list[0], bs = -Infinity;
    for (const s of list) {
      let dmin = 1e9, occupied = false;
      for (const o of this.tanks) {
        if (o === t || !o.alive || !o.body) continue;
        const d = o.curPos.distanceTo(s.pos);
        if (d < 4.5) occupied = true;
        if (this.canDamage(t, o)) dmin = Math.min(dmin, d);
      }
      const score = Math.min(dmin, 120) + rand(0, 35) - (occupied ? 1000 : 0);
      if (score > bs) { bs = score; best = s; }
    }
    return best;
  }

  respawn(t, initial = false) {
    if (!initial && this.netSync && (t.netRebuilding || this.netSync.prepareRebuild(t))) return;
    const s = this.pickSpawn(t);
    t.spawn(s.pos, s.yaw);
    if (!initial) t.ghost = 3.0;
    t.deadTime = 0; t.left = false;
    if (t.bot) t.bot.reset();
    if (t.isPlayer) {
      this.mouseYaw = null;
      if (!initial) { this.tcam.mode = 'swoop'; this.tcam.startSwoop(t); }
      else this.tcam.mode = 'follow';
      this.emit('respawn', t);
      audio.play('spawn', { ui: true, vol: 0.5 });
      if (audio.has('engineStart')) audio.play('engineStart', { vol: 0.8, vary: 0, bus: 'eng' });
    }
  }

  addScore(t, n) {
    if (!n) return;
    t.stats.score = Math.max(0, t.stats.score + n);
    this.emit('score', t, n);
  }

  // ================================================================== damage pipeline
  damage(target, amount, attacker, weaponId, o = {}) {
    if (!target || !target.alive || target.ghost > 0 || this.state !== 'play') return 0;
    const self = attacker === target;
    if (attacker && !self && !this.canDamage(attacker, target)) return 0;
    let d = amount;
    if (attacker && attacker.effects.dd > 0) d *= 2;
    if (target.effects.da > 0) d *= 0.5;
    const prot = S.paintProtection(target.paintName, weaponId);
    if (prot) d *= 1 - prot;
    if (this.netClient) return 0;
    const rules = this.cfg.net?.lobby;
    if (rules ? target.netPeer && rules.god : target.isPlayer && settings.get('dGod')) d = 0;
    else if (!self && (rules ? attacker?.netPeer && rules.oneShot : attacker?.isPlayer && settings.get('dOneShot'))) d = Math.max(d, target.hp + 1);
    if (!(d > 0)) return 0;
    target.hp -= d; target.lastDamageTime = this.time;
    if (attacker && !self) { target.lastHitBy = attacker; target.lastHitTime = this.time; attacker.stats.damage += d; }
    if (o.impulse && o.dir && target.body) {
      const k = o.impulse * 1000 * IMPULSE_K;
      const p = o.point || target.centerWorld(_w);
      const dir = _v.copy(o.dir); dir.y = dir.y * 0.5 + 0.08; dir.normalize();
      target.applyHitImpulse(dir, k, p); // v9: tank.js (PHYS.hitImpulseScale)
    }
    if (target.isPlayer && !o.dot) { this.tcam.shake = Math.max(this.tcam.shake, Math.min(0.9, d / 35)); }
    if (!o.dot) { target.hitFlash = Math.min(1, 0.55 + d / Math.max(1, target.maxHp) * 2); if (o.point && !o.splash) this.fx.tankHit(o.point, o.dir, d / Math.max(1, target.maxHp)); }
    if (!o.dot && weaponId !== 'mine') {
      if (target.isPlayer) audio.play('hitTaken', { vol: clamp(0.45 + d / Math.max(1, target.maxHp) * 1.4, 0.45, 1) });
      else if (o.point) audio.play('hit', { pos: o.point, vol: attacker && attacker.isPlayer ? 0.75 : 0.45 });
    }
    this.emit('damage', target, d, attacker, weaponId, o);
    if (target.hp <= 0.001) this.kill(target, attacker, weaponId);
    return d;
  }
  healBy(target, amount, healer) {
    if (!target.alive) return 0;
    const h = target.heal(amount);
    if (h > 0 && healer) {
      healer.healAcc = (healer.healAcc || 0) + h;
      while (healer.healAcc >= 10) { healer.healAcc -= 10; this.addScore(healer, 1); }
    }
    return h;
  }
  splash(point, base, spec, attacker, weaponId, directTarget, impulse) {
    if (!spec) return;
    const [r1, r2, minF] = spec;
    for (const t of this.tanks) {
      if (!t.alive || t.ghost > 0 || t === directTarget) continue;
      if (t !== attacker && !this.canDamage(attacker, t)) continue;
      const c = t.centerWorld(new THREE.Vector3());
      let d = c.distanceTo(point) - t.radius * 0.55; if (d < 0) d = 0;
      if (d >= r2) continue;
      const dir = c.clone().sub(point); const L = dir.length() || 1; dir.divideScalar(L);
      const from = point.clone().addScaledVector(dir, 0.25);
      if (!this.physics.visible(from, c)) continue;
      const f = d <= r1 ? 1 : lerp(1, minF, (d - r1) / (r2 - r1));
      this.damage(t, base * f, attacker, weaponId, { point: c, dir, impulse: impulse * f, splash: true });
    }
  }
  impact(point, normal, kind, weapon, onTank = false) {
    if (kind === 'rail') kind = 'railgun';
    if (this.netSync?.host) this.emit('netEffect', { kind: 'impact', p: point.toArray(), n: normal.toArray(), weapon: kind, mod: weapon?.fxMod || 0, tank: onTank });
    const fx = this.fx, mod = weapon ? weapon.fxMod : 0;
    const p = point.clone().addScaledVector(normal, 0.3);
    if (kind === 'smoky') {
      fx.spawn('fx/smoky/m' + mod + '/explosion.png', { pos: p, size: 3.4, life: 0.5, fade: false });
      this.sparks(point, normal, 6, [3, 1.8, 0.7]);
      if (!onTank) fx.scorch(point, normal, 1.6, fx.has('smoky/mark') ? 'smoky/mark' : null);
      fx.flash(p, 0xffaa55, 58, 0.16, 14);
      audio.play('smokyHit', { pos: point, vol: 0.7 });
    } else if (kind === 'thunder') {
      fx.spawn('fx/thunder/m' + mod + '/explosion.png', { pos: p.clone().addScaledVector(UP, 0.6), size: 7.5, life: 0.9, fade: false });
      for (let i = 0; i < 6; i++) fx.spawn('proc:smoke', { pos: p.clone().add(new THREE.Vector3(rand(-0.8, 0.8), rand(0, 0.8), rand(-0.8, 0.8))), vel: new THREE.Vector3(rand(-1, 1), rand(0.8, 2.2), rand(-1, 1)), size: rand(2, 3.2), grow: 1.4, life: rand(1.4, 2.4), rot: rand(0, 6), spin: rand(-0.5, 0.5), color: [0.16, 0.15, 0.14], alpha: 0.7, drag: 0.9, fadeStart: 0.2 }, false);
      this.sparks(point, normal, 12, [3, 1.6, 0.6]);
      if (!onTank) fx.scorch(point, normal, 3.4, fx.has('smoky/mark') ? 'smoky/mark' : null);
      fx.flash(p, 0xff9944, 144, 0.32, 29);
      audio.play('thunderHit', { pos: point, vol: 1 });
    } else if (kind === 'twins' || kind === 'ricochet') {
      fx.spawn('fx/' + kind + '/m' + mod + '/explosion.png', { pos: p, size: 2.6, life: kind === 'twins' ? .4 : .45, fade: false });
      fx.flash(p, kind === 'twins' ? 0x88aaff : 0xffaa55, 12, .12, 9);
      audio.play(kind + 'Hit', { pos: point, vol: .8 });
    } else if (kind === 'railgun') {
      fx.spawn('proc:glow', { pos: p, size: 1.6, life: 0.35, color: [1.2, 1.4, 2.4] });
      this.sparks(point, normal, 8, [1.6, 2.2, 3.2]);
      if (!onTank) fx.scorch(point, normal, 0.9);
    } else if (kind === 'shaft') {
      fx.spawn('fx/shaft/m' + mod + '/explosion.png', { pos: p, size: 3.8, life: 0.45, fade: false });
      this.sparks(point, normal, 8, [3, 1.2, 0.5]);
      const sm = fx.has('shaft/mark/m' + Math.min(3, mod)) ? 'shaft/mark/m' + Math.min(3, mod) : null;
      if (!onTank) fx.scorch(point, normal, 1.4, sm);
      fx.flash(p, 0xff7744, 68, 0.18, 16);
      audio.play('shaftHit', { pos: point, vol: 0.75 });
    }
  }
  sparks(point, normal, n, color) {
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().addScaledVector(normal, 1.4).normalize().multiplyScalar(rand(5, 13));
      this.fx.spawn('proc:spark', { pos: point.clone().addScaledVector(normal, 0.05), vel: v, size: 0.07, axis: v.clone().multiplyScalar(0.04), grav: 14, life: rand(0.25, 0.6), color, update: (p) => p.axis.copy(p.vel).multiplyScalar(0.04) });
    }
  }

  kill(victim, killer, weaponId) {
    if (!victim.alive) return;
    victim.alive = false; victim.hp = 0;
    if (victim === this.player) resetLocalSteering(this);
    victim.setHeadlights(false);
    victim.deadTime = this.time; victim.respawnAt = this.time + RESPAWN_TIME;
    victim.stats.deaths++;
    victim.selfDestructAt = 0;
    const selfKill = !killer || killer === victim;
    if (!selfKill) {
      killer.stats.kills++;
      this.addScore(killer, 10);
      if (this.mode === 'TDM' && killer.team !== victim.team) this.score[killer.team]++;
      if (this.teamMode && killer.team === victim.team) this.addScore(killer, -10);
      this.feed({ who: killer, text: 'уничтожил', target: victim, kind: 'kill', weapon: weaponId });
    } else {
      this.feed({ who: victim, text: 'самоуничтожился' });
    }
    if (this.flags) { const f = this.flags.carriedBy(victim); if (f) this.flags.drop(f, victim.curPos.clone()); }
    this.bonuses.removeMinesOf(victim);
    victim.effects.dd = victim.effects.da = victim.effects.nitro = 0;
    victim.temp = 0; victim.freeze = 0; victim.burn = 0;
    victim.input.fire = false; victim.input.throttle = 0; victim.input.steer = 0; victim.input.turret = 0;
    victim.weapon && victim.weapon.reset();
    victim.setOpacity(1); victim.setBurnt(true);
    if (victim.body) {
      this.physics.setTankWreck(victim.colliders);
      const m = victim.hs.mass; const k = m * 3.2;
      victim.body.applyImpulse({ x: rand(-0.3, 0.3) * k, y: k, z: rand(-0.3, 0.3) * k }, true);
      victim.body.applyTorqueImpulse({ x: rand(-1, 1) * m * 0.8, y: rand(-1, 1) * m * 0.4, z: rand(-1, 1) * m * 0.8 }, true);
    }
    const c = victim.centerWorld(new THREE.Vector3());
    const ground = this.physics.cast(c.clone().setY(c.y + 3), new THREE.Vector3(0, -1, 0), 8, { staticOnly: true });
    this.fx.bigExplosion(c, ground);
    victim.smoke = 2.6;
    audio.play('tankBoom', { pos: c, vol: 1 });
    if (this.player && this.player.alive && this.player.curPos.distanceTo(c) < 25) this.tcam.shake = Math.max(this.tcam.shake, 0.6 * (1 - this.player.curPos.distanceTo(c) / 25));
    if (victim.isPlayer) { this.tcam.mode = 'dead'; this.emit('death', victim, killer); }
    if (victim.bot) victim.bot.reset();
    this.emit('kill', victim, killer, weaponId);
    this.checkLimits();
  }

  selfDestruct(t) {
    if (!t.alive || t.selfDestructAt || this.state !== 'play') return;
    t.selfDestructAt = this.time + SELF_DESTRUCT;
    if (t.isPlayer) this.centerMessage('Самоуничтожение через ' + SELF_DESTRUCT + ' сек', '#ff9c3a', SELF_DESTRUCT);
  }

  // ================================================================== CTF events (from ctf.js)
  flagEvent(kind, flagTeam, t) {
    const pt = this.player ? this.player.team : null;
    const ours = flagTeam === pt;
    const f = this.flags.flagOf(flagTeam);
    if (kind === 'take') {
      t.flag = f;
      this.feed({ who: t, text: ours ? 'взял наш флаг' : 'взял флаг противника' });
      if (ours || t.isPlayer) this.centerMessage(t.isPlayer ? 'Вы взяли флаг! Везите его на свою базу' : t.name + ' взял наш флаг', ours ? '#ff7b5a' : '#d8f06a');
      audio.play('flagTake', { ui: true, vol: 0.8 });
    } else if (kind === 'lose') {
      if (t) { t.flag = null; this.feed({ who: t, text: ours ? 'потерял наш флаг' : 'потерял флаг' }); }
      audio.play('flagLost', { ui: true, vol: 0.7 });
    } else if (kind === 'return') {
      if (t) { this.feed({ who: t, text: 'вернул флаг' }); this.addScore(t, 5); t.stats.returns++; }
      else this.feed({ text: 'Флаг ' + (flagTeam === 'red' ? 'красных' : 'синих') + ' возвращён на базу', color: '#cfd6c0' });
      audio.play('flagReturn', { ui: true, vol: 0.8 });
    } else if (kind === 'capture') {
      t.flag = null;
      this.score[t.team]++;
      t.stats.flags++;
      const enemies = this.tanks.filter(o => o.team && o.team !== t.team && !o.left).length;
      this.addScore(t, clamp(10 * enemies, 10, 100));
      this.feed({ who: t, text: ours ? 'захватил наш флаг' : 'захватил флаг' });
      this.centerMessage(t.name + (ours ? ' захватил наш флаг' : ' захватил флаг'), ours ? '#ff7b5a' : '#d8f06a');
      audio.play('flagCapture', { ui: true, vol: 0.9 });
      this.checkLimits();
    }
    this.emit('flag', kind, flagTeam, t);
  }

  // ================================================================== messages
  feed(item) { item.time = performance.now(); this.emit('feed', item); }
  centerMessage(text, color = '#d8f06a', dur = 3) { this.emit('center', { text, color, dur }); }
  botChat(t, text) { if (settings.get('pBotChat')) this.emit('chat', { who: t, text, team: false }); }
  say(text, team) {
    if (this.netSession) { this.netSession.chat(text, team); return; }
    this.emit('chat', { who: this.player, text, team: !!team });
    // bots sometimes answer
    if (settings.get('pBotChat') && Math.random() < 0.35 && this.bots.length) {
      const b = pick(this.bots); setTimeout(() => !this.disposed && this.botChat(b.t, pick([')', '+', 'ага', 'го', 'ок', 'лол', 'ну давай', 'не мешай', '++'])), rand(1200, 3500));
    }
  }
  // ================================================================== round end / restart
  checkLimits() {
    if (this.state !== 'play') return;
    const L = this.cfg.scoreLimit | 0;
    if (L > 0) {
      if (this.mode === 'DM') { if (this.tanks.some(t => t.stats.kills >= L)) this.endRound('score'); }
      else if (this.score.red >= L || this.score.blue >= L) this.endRound('score');
    }
  }
  results() {
    const rows = this.tanks.filter(t => !t.left).map(t => ({ t, name: t.name, rank: t.rankIdx, team: t.team, score: t.stats.score, kills: t.stats.kills, deaths: t.stats.deaths, flags: t.stats.flags, damage: Math.round(t.stats.damage || 0), isPlayer: t.isPlayer }));
    rows.sort((a, b) => b.score - a.score || b.kills - a.kills || a.deaths - b.deaths);
    let winner = null;
    if (!this.teamMode) winner = rows[0] ? rows[0].t : null;
    else { const R = this.score.red, B = this.score.blue; winner = R > B ? 'red' : B > R ? 'blue' : null; }
    return { mode: this.mode, rows, winner, score: { ...this.score }, map: this.meta.name };
  }
  endRound(reason) {
    if (this.state !== 'play') return;
    this.state = 'end';
    resetLocalSteering(this);
    this.restartAt = this.time + RESTART_TIME;
    for (const t of this.tanks) { t.input.fire = false; t.input.throttle = 0; t.input.steer = 0; t.input.turret = 0; t.weapon && t.weapon.reset(); t.selfDestructAt = 0; }
    const res = this.results();
    res.reason = reason;
    const me = res.rows.find(r => r.isPlayer);
    const prof = this.app.profile;
    if (me) {
      const win = this.teamMode ? res.winner === this.player.team : res.winner === this.player;
      prof.recordBattle({ win, kills: me.kills, deaths: me.deaths, time: this.elapsed, score: me.score });
      res.win = win; res.me = me;
    }
    this.lastResults = res;
    audio.play(audio.has('battleEnd') ? 'battleEnd' : (res.win ? 'flagCapture' : 'flagLost'), { ui: true, vol: 0.75 });
    this.emit('end', res);
  }
  restartRound() {
    this.state = 'play'; this.roundNo++;
    this.roundStart = this.time;
    this.score.red = this.score.blue = 0;
    this.projectiles.clear(); this.bonuses.clear(); this.fx.clear();
    if (this.flags) { this.flags.reset(); for (const t of this.tanks) t.flag = null; }
    for (const t of this.tanks) { t.stats = { kills: 0, deaths: 0, score: 0, flags: 0, returns: 0, damage: 0 }; t.supplyCd = {}; this.respawn(t, true); t.ghost = 3; }
    this.tcam.snap(this.player); this.tcam.mode = 'follow';
    this.centerMessage('Новый раунд!', '#d8f06a', 2.5);
    this.emit('restart');
  }

  // ================================================================== per-frame
  frame(rdt) {
    if (this.state === 'loading' || this.disposed) return;
    const dt = Math.min(rdt, 0.1);
    this.frameNo++;
    this.handleKeys(dt);
    if (this.paused || this.uiPaused) { resetLocalSteering(this); this.updateCamera(0, this.cameraAlpha); return; }
    this.readPlayerInput(dt);
    // сеть: клиент не симулирует мир, он его рисует по снапшотам; хост считает и рассылает
    if (this.netClient) { this.netClientFrame(dt); return; }
    this.acc += dt;
    let n = 0;
    while (this.acc + 1e-12 >= STEP && n < 6) { this.step(STEP); this.acc = Math.max(0, this.acc - STEP); n++; }
    if (n >= 6) this.acc = 0;
    const alpha = this.acc / STEP;
    for (const t of this.tanks) {
      t.update(dt, alpha);
      if (t.weapon) t.weapon.frame(dt);
      if (!t.alive && t.smoke > 0 && t.root.visible) {
        t.smoke -= dt;
        if (Math.random() < dt * 14) this.fx.spawn('proc:smoke', { pos: t.centerWorld(_v).clone().add(new THREE.Vector3(rand(-0.6, 0.6), 0.4, rand(-0.6, 0.6))), vel: new THREE.Vector3(rand(-0.4, 0.4), rand(1.5, 2.6), rand(-0.4, 0.4)), size: rand(1.4, 2.4), grow: 1.6, life: rand(1.6, 2.6), rot: rand(0, 6), spin: rand(-0.4, 0.4), color: [0.1, 0.09, 0.08], alpha: 0.75, drag: 0.6, fadeStart: 0.2 }, false);
      }
    }
    this.bonuses.update(dt);
    if (this.flags) this.flags.update(dt);
    this.fx.update(dt);
    if (this.spaceSpin && this.skyBox) { this.skySpin = (this.skySpin || 0) + dt * 0.01; this.skyBox.spin(this.skySpin); }
    this.updateCamera(dt, alpha);
    this.updateAim();
    this.updateScreenFx(dt);
    this.outlines.update(dt);
    if (this.skyBox) this.skyBox.follow(this.cam);
    this.updateAudio(dt);
    if (this.netSync) this.netSync.afterFrame(dt);
    if (this.state === 'play') {
      const tl = this.timeLeft; if (tl !== null && tl <= 0) this.endRound('time');
    } else if (!this.cfg.net && this.state === 'end' && this.time >= this.restartAt) this.restartRound();
    if (this.state === 'end') this.time += dt; // results countdown runs while the simulation idles
  }

  // клиент сети: свой мир не считаем — рисуем последний снапшот, держим камеру и отправляем инпут
  netClientFrame(dt) {
    this.netSync?.clientFrame(dt);
    this.fx.update(dt);
    if (this.skyBox) this.skyBox.follow(this.cam);
    this.updateCamera(dt, this.netSync?.acc / STEP);
    this.updateAim();
    this.updateScreenFx(dt);
    this.outlines.update(dt);
  }
  // Screen-space speed/nitro cue; pure presentation, no effect on physics or aim.
  updateScreenFx(dt = STEP) {
    const R = this.app?.R; if (!R) return;
    const p = this.player; let speed = 0, nitro = 0;
    if (p && p.alive && p.body) {
      const v = p.body.linvel();
      speed = Math.hypot(v.x, v.z);
      if (p.effects.nitro > 0) nitro = settings.get('cNitroFx') ?? 0.35;
    }
    this.screenMotion ||= new ScreenMotion();
    const aim = p?.weapon?.scoping || this.tcam?.sniper ? 1 : this.tcam?.focusBlend || 0;
    this.screenMotion.step(dt, { speed, maxSpeed: p?.hs?.speed || 10,
      speedStrength: settings.get('cSpeedFx') ?? 0.2, nitroStrength: nitro,
      active: !!p?.alive && this.tcam?.mode === 'follow', aim });
    R.speedFx = this.screenMotion.speed; R.nitroFx = this.screenMotion.nitro;
    if (settings.get('cNitroFx') === 0) { this.screenMotion.nitro = 0; R.nitroFx = 0; }
  }

  step(h) {
    this.netSync?.beforeStep();
    advanceLocalSteering(this, h);
    this.netTick = (this.netTick || 0) + 1;
    this.time += h;    const playing = this.state === 'play';
    if (playing) for (const b of this.bots) if (b.t.alive) b.step(h);
    for (const t of this.tanks) if (t.body) t.physicsStep(h);
    for (const t of this.tanks) if (t.weapon) t.weapon.step(h, playing && t.alive && !!t.input.fire);
    if (this.cfg.net) { if (this.cfg.net.lobby.noReload && this.state === 'play') for (const t of this.tanks) if (t.netPeer && t.weapon && t.alive) t.weapon.noReload(); }
    else if (this.player && this.player.weapon && settings.get('dNoReload')) this.player.weapon.noReload();
    this.projectiles.step(h);
    this.physics.step(h);
    for (const t of this.tanks) t.postStep();
    this.stepStatus(h);
    // Entry state applies to the entire simulation tick, including damage/status updates.
    // Replicated guest state and movement replay never run this authoritative clock.
    // Camera response samples the completed physical tick before its remaining
    // supply duration is aged, so nitro remains visible for the full entry tick.
    if (this.player?.body) this.tcam?.samplePhysics?.(this.player, h);
    for (const t of this.tanks) t.ageSupplyEffects(h);
  }

  stepStatus(h) {
    for (const t of this.tanks) {
      if (t.alive) {
        if (t.temp !== 0) {
          if (t.tempHold > 0) t.tempHold -= h;
          else if (t.temp > 0) {
            this.damage(t, t.burnDps * t.temp * h, t.tempSrc && t.tempSrc !== t ? t.tempSrc : null, 'firebird', { dot: true, burn: true });
            t.temp = Math.max(0, t.temp - h / 3);
          } else t.temp = Math.min(0, t.temp + h / 3.5);
        }
        t.burn = Math.max(0, t.temp); t.freeze = Math.max(0, -t.temp);
        if (t.curPos.y < this.killY) this.kill(t, null, 'fall');
        else if (t.selfDestructAt && this.time >= t.selfDestructAt) { t.selfDestructAt = 0; this.kill(t, t, 'self'); }
      } else if (t.deadTime) {
        const since = this.time - t.deadTime;
        if (since > WRECK_TIME && t.root.visible) {
          setModelVisible(t, false);
          if (t.body) { this.physics.removeBody(t.body, t.colliders); t.body = null; }
        }
        if (this.time >= t.respawnAt && this.state === 'play') this.respawn(t);
      }
    }
  }

  // ---------------------------------------------------------------- keys that work even when dead / paused
  handleKeys(dt) {
    if (this.chatOpen) return;
    const t = this.player;
    if (input.hit('controlMode')) {
      settings.set('cMode', this.tcam.mouseStyle ? 'keyboard' : 'mouse');
      this.centerMessage(this.tcam.mouseStyle ? 'Управление мышью · ПКМ — блок башни · СКМ — приближение' : 'Управление 2011 · Z/X — башня · V — вернуть мышь', '#d8f06a', 3);
    }
    const controlMode = settings.get('cMode');
    if (this.controlMode && this.controlMode !== controlMode) {
      const tc = this.tcam, dir = this.cam.getWorldDirection(_v);
      tc.yaw = tc.oYaw = Math.atan2(-dir.x, -dir.z); tc.oPitch = Math.asin(clamp(dir.y, -1, 1));
      tc.sniper = false; tc.focusAim = false; this.aimLock = null; t.input.center = false;
    }
    this.controlMode = controlMode;
    if (input.hit('pause')) this.setPaused(!this.paused);
    if (input.hit('freeCam')) {
      if (this.tcam.mode === 'free') { this.tcam.mode = t.alive ? 'follow' : 'dead'; }
      else { this.tcam.mode = 'free'; this.tcam.free.pos.copy(this.cam.position); const d = this.cam.getWorldDirection(_v); this.tcam.free.yaw = Math.atan2(-d.x, -d.z); this.tcam.free.pitch = Math.asin(clamp(d.y, -1, 1)); }
    }
    if (input.hit('bigger')) this.app.setViewport(Math.min(1, settings.get('viewport') + 0.1));
    if (input.hit('smaller')) this.app.setViewport(Math.max(0.4, settings.get('viewport') - 0.1));
    if (this.paused || this.state !== 'play') return;
    if (input.hit('selfDestruct')) { if (this.netSession) this.netSession.request('selfDestruct'); else this.selfDestruct(t); }
    if (t.alive) {
      const ids = ['medkit', 'da', 'dd', 'nitro', 'mine'];
      for (let i = 0; i < 5; i++) if (input.hit('sup' + (i + 1))) {
        if (this.netSession) this.netSession.request('supply', ids[i]);
        else if (!this.bonuses.useSupply(t, ids[i])) audio.play('dry', { ui: true, vol: 0.4 });
      }
      // F is contextual: drop the carried flag, otherwise toggle the player's headlights.
      if (input.hit('headlights')) {
        if (this.flags && t.flag) { if (this.netSession) this.netSession.request('dropFlag'); else this.flags.dropBy(t); }
        else if (t.isPlayer && settings.get('pHeadlights') !== false) {
          t.setHeadlights(!t.headlights);
          this.centerMessage(t.headlights ? 'Фары включены' : 'Фары выключены', '#d8f06a', 1.6);
        }
      }
    }
    const cu = input.is('camUp'), cd = input.is('camDown');
    if (cu || cd) { if (this.tcam.mouseStyle) this.tcam.oPitch = clamp(this.tcam.oPitch - (cu ? 1 : -1) * dt * 0.9, -1.2, 0.5); else this.tcam.changeHeight((cu ? 1 : -1) * dt * 1.1); }
    if (input.mouse.wheel && !this.tcam.mouseStyle) this.tcam.changeHeight(-input.mouse.wheel * 0.06);
  }
  setPaused(p) {
    if (this.cfg.net) return; // a local menu cannot pause the shared world
    this.paused = p;
    if (p) resetLocalSteering(this);
    if (p) { for (const t of this.tanks) t.input.fire = false; }
    this.emit('pause', p);
  }

  readPlayerInput(dt) {
    const t = this.player, inp = t.input, tc = this.tcam;
    tc.focusAim = input.enabled && input.mouse.locked && (input.mouse.buttons & 4) !== 0 && tc.mouseStyle && !tc.sniper &&
      !t.weapon.scoping && tc.mode === 'follow' && t.alive && this.state === 'play';
    this.turretLocked = input.enabled && input.mouse.locked && (input.mouse.buttons & 2) !== 0 && tc.mouseStyle;
    inp.manualAim = tc.mouseStyle; inp.autoAim = settings.get('pAutoAim') === 'off' ? 'off' : 'orig';
    if (!input.enabled || (this.netSession && !this.netSession.localJoined) || !t.alive || this.state !== 'play' || this.chatOpen || tc.mode === 'free') {
      inp.throttle = 0; inp.steer = 0; inp.turret = 0; inp.fire = false; inp.aimPitch = null; inp.turretTo = null; inp.gunPitch = null;
      inp.center = false; resetLocalSteering(this); tc.focusAim = false; this.turretLocked = false;
      this.aimDepthState = null;
      if (input.enabled && tc.mode === 'free') this.freeCamInput(dt);
      else if (input.enabled && !t.alive && tc.mouseStyle) this.orbitInput(dt);
      return;
    }
    let thr = (input.is('forward') ? 1 : 0) - (input.is('back') ? 1 : 0);
    let st = (input.is('left') ? 1 : 0) - (input.is('right') ? 1 : 0);
    if (settings.get('invertReverse') && thr < 0) st = -st;
    let tur = (input.is('turretLeft') ? 1 : 0) - (input.is('turretRight') ? 1 : 0);
    const mouse = input.mouse;
    const mouseStyle = tc.mouseStyle;
    const sens = settings.get('cSens') || 1;
    let fire = input.is('fire') || (mouse.locked && (mouse.buttons & 1) !== 0);
    const scoping = !!t.weapon.scoping;
    if (input.hit('center')) inp.center = true;
    inp.turretTo = null; inp.gunPitch = null;
    if (scoping) {
      // Shaft sniper mode: left/right (or mouse X) aim horizontally, forward/back (or mouse Y) vertically; the hull is locked
      if (mouse.locked) {
        if (tur === 0) tur = clamp(-mouse.dx * 0.06 * sens / Math.max(dt * 14, 0.2), -1, 1);
        thr = clamp(thr + -mouse.dy * 0.05 * sens * (settings.get('cInvertY') ? -1 : 1) / Math.max(dt * 14, 0.2), -1, 1);
      }
      inp.aimPitch = clamp(thr, -1, 1);
      tur = clamp(tur + st, -1, 1); thr = 0; st = 0;
      tc.oYaw = t.aimYaw(); // the orbit camera continues from the scope direction
    } else {
      inp.aimPitch = null;
      if (mouseStyle) {
        this.orbitInput(dt);
        this.updateAimTarget(dt, true);
        if (tur !== 0) inp.center = false;
        if (tur === 0 && !inp.center && !this.turretLocked && this.aimAngles) {
          inp.turretTo = this.aimAngles.yaw;
          inp.gunPitch = clamp(this.aimAngles.pitch, -GUN_DOWN, GUN_UP);
        }
      }
    }
    if (this.turretLocked) { tur = 0; inp.center = false; inp.turretTo = null; inp.gunPitch = t.gunPitch; inp.aimPitch = 0; }
    // Sample once per render; consume the target only immediately before local physics.
    setSteeringTarget(this, st, settings.get('cSteerSmooth') ?? .5, `${mouseStyle}:${scoping}:${tc.mode}`);
    inp.throttle = thr; inp.turret = tur; inp.fire = fire;
  }
  // mouse style: orbit + zoom (also while dead)
  orbitInput(dt) {
    const tc = this.tcam, mouse = input.mouse;
    if (mouse.locked) {
      const sens = settings.get('cSens') || 1, inv = settings.get('cInvertY') ? -1 : 1;
      const k = 0.0021 * sens * (tc.sniper ? 0.5 / ZOOMS[tc.zoomI] : 1 / Math.max(1, tc.zoom));
      tc.oYaw = wrapAngle(tc.oYaw - mouse.dx * k);
      tc.oPitch = clamp(tc.oPitch - mouse.dy * k * inv, -1.2, tc.sniper ? 0.35 : 0.5);
    }
    if (mouse.wheel) tc.zoomStep(-mouse.wheel);
    if (input.hit('zoom') && this.player.alive) tc.toggleSniper();
  }
  updateAimTarget(dt = 0, advanceDepth = false) {
    const t = this.player, tc = this.tcam;
    if (!t?.alive || !t.body) { this.aimDepthState = null; this.aimAngles = null; return; }
    const scope = !!t.weapon.scoping;
    const V = scope ? t.weapon.scopeDir(new THREE.Vector3()) : tc.mouseStyle ? viewDir(tc.oYaw, tc.oPitch, new THREE.Vector3()) : tc.view;
    const from = scope ? t.weapon.eyePos(new THREE.Vector3()) : tc.mouseStyle ? this.cam.position : tc.focus;
    const h = this.physics.cast(from, V, 1500, { exclude: t.body, shot: true });
    this.aimPoint = (this.aimPoint || new THREE.Vector3());
    if (h) this.aimPoint.copy(h.point); else this.aimPoint.copy(from).addScaledVector(V, 1500);
    this.aimTarget = h && h.owner && h.owner.tank && h.owner.tank !== t ? h.owner.tank : null;
    const pivot = t.turretPivot.getWorldPosition(new THREE.Vector3()), muzzle = t.worldMuzzle(0);
    this.aimSteering ||= new THREE.Vector3();
    const stateKey = `${t.id}:${tc.mouseStyle}:${tc.sniper}:${tc.mode}:${scope}:${settings.get('pGunMarker')}`;
    if (stateKey !== this.aimDepthKey || this.aimDepthPosition?.distanceToSquared(t.curPos) > 36) this.aimDepthState = null;
    this.aimDepthKey = stateKey;
    this.aimDepthPosition ||= new THREE.Vector3(); this.aimDepthPosition.copy(t.curPos);
    const stable = settings.get('pGunMarker') !== 'geometry' && tc.mouseStyle && !scope &&
      !this.turretLocked && !t.input.center && !t.input.turret;
    if (stable) {
      const result = stableSteeringPoint(from, V, h?.point, pivot, pivot.distanceTo(muzzle),
        this.aimDepthState, advanceDepth ? dt : 0);
      this.aimSteering.copy(result.point);
      if (advanceDepth) this.aimDepthState = result.state;
    } else {
      steeringPoint(from, V, h?.point, pivot, pivot.distanceTo(muzzle), this.aimSteering);
      this.aimDepthState = null;
    }
    // Solve from a single completed hull pose. The current muzzle still belongs
    // to the real hit/prediction path; it must not feed turret yaw back into itself.
    const physicalPivot = t.hullPart.mount.clone().applyQuaternion(t.curQuat).add(t.curPos);
    this.aimAngles = barrelAngles(this.aimSteering, muzzle, t.curQuat, physicalPivot, t.turretPart.muzzles[0]);
    this.aimPrefer = this.aimAngles.pitch;
  }
  // Gun marker uses the exact same obstruction and shot geometry as the weapon.
  updateAim() {
    const t = this.player;
    if (!t?.alive || !t.body) { this.gunMarker = null; return; }
    this.updateAimTarget();
    // The collision sample is current; HUD projects either this exact point or
    // the actual barrel direction, without modifying the shot or its auto-aim.
    this.gunMarker = t.weapon.predict ? t.weapon.predict() : null;
  }
  freeCamInput(dt) {
    const f = this.tcam.free, sp = (input.down.has('ShiftLeft') ? 60 : 18) * dt;
    if (input.mouse.locked) { f.yaw -= input.mouse.dx * 0.0025; f.pitch = clamp(f.pitch - input.mouse.dy * 0.0025, -1.5, 1.5); }
    const fw = new THREE.Vector3(-Math.sin(f.yaw) * Math.cos(f.pitch), Math.sin(f.pitch), -Math.cos(f.yaw) * Math.cos(f.pitch));
    const rt = new THREE.Vector3(Math.cos(f.yaw), 0, -Math.sin(f.yaw));
    if (input.is('forward')) f.pos.addScaledVector(fw, sp);
    if (input.is('back')) f.pos.addScaledVector(fw, -sp);
    if (input.is('right')) f.pos.addScaledVector(rt, sp);
    if (input.is('left')) f.pos.addScaledVector(rt, -sp);
    if (input.is('camUp')) f.pos.y += sp; if (input.is('camDown')) f.pos.y -= sp;
    if (input.is('turretLeft')) f.yaw += dt * 1.5; if (input.is('turretRight')) f.yaw -= dt * 1.5;
  }

  updateCamera(dt, alpha = 1) {
    const t = this.player, tc = this.tcam;
    if (t.alive && tc.mode === 'dead') tc.mode = 'follow';
    if (tc.mode === 'scope' && !(t.weapon && t.weapon.scoping)) tc.mode = 'follow';
    tc.fovBase = settings.get('fov');
    this.cameraAlpha = Number.isFinite(alpha) ? alpha : 1;
    tc.update(dt, t, false);
    // Shadow frustums follow the camera focus; each is snapped to its own texel grid.
    if (this.sun) {
      const focus = _w.copy(tc.mode === 'free' ? this.cam.position : t.root.position);
      const E = this.shadowExtent || 40;
      if (tc.mode !== 'scope') focus.addScaledVector(this.cam.getWorldDirection(_v).setY(0).normalize(), E * 0.4);
      this.updateShadowLight(this.sun, E, focus);
      if (this.sunFar?.castShadow) this.updateShadowLight(this.sunFar, this.shadowFarExtent || 180, focus);
    }
  }
  updateShadowLight(light, extent, focus) {
    if (!light?.castShadow) return;
    const texel = (extent * 2) / light.shadow.mapSize.x;
    const m = light.userData._m || (light.userData._m = new THREE.Matrix4());
    const mi = light.userData._mi || (light.userData._mi = new THREE.Matrix4());
    m.lookAt(_v.set(0, 0, 0), _v2.copy(this.sunDir).negate(), UP); mi.copy(m).invert();
    const p = light.userData._focus || (light.userData._focus = new THREE.Vector3());
    p.copy(focus).applyMatrix4(mi);
    p.x = Math.round(p.x / texel) * texel; p.y = Math.round(p.y / texel) * texel;
    p.applyMatrix4(m);
    this.placeSun(light, p);
  }
  placeSun(light, p) {
    light.target.position.copy(p);
    light.position.copy(p).addScaledVector(this.sunDir, 400);
  }
  updateAudio(dt) {
    const cam = this.cam;
    audio.setListener(cam.position, cam.getWorldDirection(_v).clone(), UP);
    if (!audio.ready) return;
    // engines: player + the 5 nearest tanks
    const near = this.tanks.filter(t => t.alive && t.body).map(t => ({ t, d: t.isPlayer ? -1 : t.curPos.distanceTo(cam.position) })).sort((a, b) => a.d - b.d).slice(0, 6).map(x => x.t);
    for (const [t, e] of this.engines) if (!near.includes(t)) { e.stop(); this.engines.delete(t); }
    for (const t of near) {
      let e = this.engines.get(t);
      if (!e) { e = audio.engine(t.isPlayer ? null : t.curPos); if (!e) continue; this.engines.set(t, e); }
      const v = t.velocity.length(); const rpm = clamp(0.15 + v / Math.max(4, t.hs.speed) * 0.75 + Math.abs(t.input.steer) * 0.15 + Math.abs(t.input.throttle) * 0.1, 0, 1.2);
      const drive = Math.abs(t.input.throttle || 0) > 0.1 || Math.abs(t.input.steer || 0) > 0.1;
      e.set(rpm, this.paused ? 0 : (t.isPlayer ? 0.6 : 0.45), t.curPos, v / Math.max(4, t.hs.speed), drive);
    }
    // player: turret drive whine
    const P = this.player;
    if (P && P.alive && !this.paused && audio.has('turret') && settings.get('sTurret') !== false) {
      if (!this.turretSnd) this.turretSnd = audio.loop('turret', { vol: 0, bus: 'eng' });
      const w = Math.abs(P.input.turret || 0);
      this._turretVol = (this._turretVol || 0) + (w * 0.32 - (this._turretVol || 0)) * Math.min(1, dt * 12);
      this.turretSnd && this.turretSnd.setVol(this._turretVol);
    } else if (this.turretSnd) { this.turretSnd.setVol(0); }
  }

  // ================================================================== info for HUD
  // is the tank visible from the camera (static world only)? cached, refreshed every few frames per tank
  camSees(t) {
    const c = t._seen || (t._seen = { v: true, at: -99 });
    if (this.frameNo - c.at >= 10 + (t.id % 4)) {
      c.at = this.frameNo;
      const cp = this.cam.position, y0 = t.root.position.y, hgt = t.height || 2;
      c.v = this.physics.visible(cp, _v3.copy(t.root.position).setY(y0 + hgt * 0.95)) || this.physics.visible(cp, t.centerWorld(_v3).setY(y0 + hgt * 0.45));
    }
    return c.v;
  }
  playerPlace() {
    const rows = this.tanks.filter(t => !t.left).slice().sort((a, b) => b.stats.score - a.stats.score);
    return rows.indexOf(this.player) + 1;
  }

  // v4: compile the shaders now, not in the middle of the fight (first enemy leaving spawn protection, the first bonus
  // box or decal used to hitch for 50–300 ms): the scene as it is + the second opacity variant of every tank material +
  // materials that only appear later (bonus boxes, mines, decals)
  async warmShaders() {
    const R = this.app.R; if (!R || !R.r || !this.scene || !this.cam) return;
    const t0 = performance.now();
    R.prepare?.(this.scene, this.cam);
    // materials that are not in the scene yet hang on tiny meshes of a temporary group
    const tmp = new THREE.Group(); const plane = new THREE.PlaneGeometry(0.02, 0.02);
    const extra = [];
    if (this.bonuses) { if (this.bonuses.mats) extra.push(...this.bonuses.mats.values()); if (this.bonuses.mineMat) extra.push(this.bonuses.mineMat); }
    const decal = this.fx.decalMaterial(); extra.push(decal);
    const [chute, lines] = parachuteMaterials(this.quality !== 'classic'); extra.push(chute);
    // both opacity variants of every tank material stay referenced for the whole battle (spawn protection makes the
    // hull translucent, then opaque again — an unreferenced program is deleted and would be compiled again)
    this._warmKeep = [];
    for (const t of this.tanks) for (const m of [t.hullMat, t.turretMat]) if (m) for (const tr of [false, true]) {
      const c = m.clone(); c.onBeforeCompile = m.onBeforeCompile; c.customProgramCacheKey = m.customProgramCacheKey;
      c.transparent = tr; c.depthWrite = !tr; c.opacity = tr ? 0.5 : 1; this._warmKeep.push(c); extra.push(c);
    }
    for (const m of extra) if (m) { const me = new THREE.Mesh(plane, m); me.castShadow = me.receiveShadow = true; me.frustumCulled = false; tmp.add(me); }
    if (lines) { const ln = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0.01, 0)]), lines); ln.frustumCulled = false; tmp.add(ln); this._warmLine = ln.geometry; }
    tmp.position.set(0, -1e4, 0);
    this.scene.add(tmp);
    const r = R.r, prev = r.getRenderTarget();
    // with post-processing the scene is drawn into a render target: linear output, no tone mapping
    const rt = R.usePost ? new THREE.WebGLRenderTarget(1, 1) : null;
    const headlights = !!this.player?.headlights;
    try {
      r.setRenderTarget(rt);
      for (const lightOn of [true, false]) {
        this.player?.setHeadlights(lightOn);
        const mats = r.compile(this.scene, this.cam);
        // Wait for the driver before the loading screen ends. Allocate the one
        // shadow map too, so the first F press does not allocate it in battle.
        for (const m of mats) { const pp = r.properties.get(m); if (pp && pp.currentProgram) pp.currentProgram.getUniforms(); }
        if (lightOn && this.player?.headlight?.castShadow) r.render(this.scene, this.cam);
      }
    } catch (e) { console.warn('shader warm-up:', e && e.message); }
    finally { this.player?.setHeadlights(headlights); }
    r.setRenderTarget(prev); rt && rt.dispose();
    this.scene.remove(tmp); this._warmKeep.push(decal); this._warmPlane = plane;
    this.warmMs = Math.round(performance.now() - t0);
  }

  dispose() {
    if (this.disposed) return;
    resetLocalSteering(this);
    this.netSync?.dispose();
    this.disposed = true;
    this.app?.R?.releaseScene?.(this.scene);
    for (const e of this.engines.values()) e.stop(); this.engines.clear();
    if (this.turretSnd) { this.turretSnd.stop(); this.turretSnd = null; }
    for (const t of this.tanks) t.weapon && t.weapon.dispose();
    this.outlines && this.outlines.dispose();
    if (this.fx) this.fx.dispose();
    if (this.physics) this.physics.dispose();
    if (this.scene) this.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) for (const m of [].concat(o.material)) m.dispose();
      if (o.isLight && o.shadow) o.shadow.dispose();
    });
    if (this.skyBox) { this.skyBox.dispose(); this.skyBox = null; }
    if (this._warmKeep) { for (const m of this._warmKeep) m.dispose(); this._warmKeep = null; this._warmPlane && this._warmPlane.dispose(); this._warmLine && this._warmLine.dispose(); }
    clearAOMaterials(); releaseMapTextures(); clearSkins();
    this._h = {};
  }
}
export { OTHER };
