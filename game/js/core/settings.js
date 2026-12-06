// Persistent user settings (localStorage), v3: detailed graphics, controls, gameplay assists, sound buses, debug.
import { Emitter } from './util.js';

const KEY = 'tanki2011.settings.v3';
const OLD_KEY = 'tanki2011.settings.v1';

// ---------------------------------------------------------------- graphics presets
// every g* key below is a detailed graphics option; a preset just fills them in
export const GFX_KEYS = ['gScale', 'gMSAA', 'gPostAA', 'gAniso', 'gMipBias', 'gTexUp', 'gShadows', 'gShadowDist', 'gShadowSoft', 'gShadowSoftness',
  'gAO', 'gAOStrength', 'gBloom', 'gBloomStrength', 'gTone', 'gExposure', 'gSaturation', 'gContrast', 'gSharpen', 'gVignette', 'gEnv',
  'gFog', 'gDynLights', 'gTankStyle', 'gFx', 'gDecals', 'gSky', 'gLit', 'gDetail'];

export const GFX_PRESETS = {
  classic: { label: 'Классика 2011', desc: 'Как во Flash-клиенте: без освещения и постобработки, чёткие текстуры',
    v: { gLit: false, gScale: 1, gMSAA: 4, gPostAA: 'off', gAniso: 16, gMipBias: -0.4, gTexUp: 0, gShadows: 0, gShadowDist: 60, gShadowSoft: 'soft', gShadowSoftness: 1,
      gAO: 'off', gAOStrength: 0.5, gBloom: false, gBloomStrength: 0.3, gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1, gSharpen: 0.2, gVignette: 0,
      gEnv: false, gFog: 'off', gDynLights: false, gTankStyle: 'classic', gFx: 'medium', gDecals: true, gSky: true, gDetail: 0 } },
  low: { label: 'Низкое', desc: 'Для слабых видеокарт и ноутбуков',
    v: { gLit: true, gScale: 0.85, gMSAA: 0, gPostAA: 'fxaa', gAniso: 4, gMipBias: 0, gTexUp: 0, gShadows: 1024, gShadowDist: 50, gShadowSoft: 'hard', gShadowSoftness: 1,
      gAO: 'off', gAOStrength: 0.5, gBloom: false, gBloomStrength: 0.3, gTone: 'neutral', gExposure: 1, gSaturation: 1.05, gContrast: 1.03, gSharpen: 0.25, gVignette: 0,
      gEnv: false, gFog: 'light', gDynLights: false, gTankStyle: 'modern', gFx: 'low', gDecals: true, gSky: true, gDetail: 0 } },
  medium: { label: 'Среднее', desc: 'Тени, сглаживание и свет от выстрелов',
    v: { gLit: true, gScale: 1, gMSAA: 4, gPostAA: 'off', gAniso: 8, gMipBias: -0.25, gTexUp: 0, gShadows: 2048, gShadowDist: 65, gShadowSoft: 'soft', gShadowSoftness: 0.8,
      gAO: 'off', gAOStrength: 0.7, gBloom: true, gBloomStrength: 0.25, gTone: 'neutral', gExposure: 1, gSaturation: 1.08, gContrast: 1.04, gSharpen: 0.3, gVignette: 0.08,
      gEnv: true, gFog: 'light', gDynLights: true, gTankStyle: 'modern', gFx: 'medium', gDecals: true, gSky: true, gDetail: 0.35 } },
  high: { label: 'Высокое', desc: 'Мягкие тени 2K, затенение (AO), отражения неба, улучшенные текстуры',
    v: { gLit: true, gScale: 1, gMSAA: 4, gPostAA: 'smaa', gAniso: 16, gMipBias: -0.4, gTexUp: 2, gShadows: 2048, gShadowDist: 80, gShadowSoft: 'soft', gShadowSoftness: 1,
      gAO: 'gtao', gAOStrength: 0.7, gBloom: true, gBloomStrength: 0.3, gTone: 'neutral', gExposure: 1, gSaturation: 1.1, gContrast: 1.05, gSharpen: 0.35, gVignette: 0.12,
      gEnv: true, gFog: 'normal', gDynLights: true, gTankStyle: 'modern', gFx: 'high', gDecals: true, gSky: true, gDetail: 0.5 } },
  ultra: { label: 'Ультра', desc: 'Максимум: суперсэмплинг, тени 2K, сильное затенение, всё включено',
    v: { gLit: true, gScale: 1.25, gMSAA: 8, gPostAA: 'smaa', gAniso: 16, gMipBias: -0.5, gTexUp: 2, gShadows: 4096, gShadowDist: 100, gShadowSoft: 'soft', gShadowSoftness: 1,
      gAO: 'gtao', gAOStrength: 0.8, gBloom: true, gBloomStrength: 0.32, gTone: 'neutral', gExposure: 1, gSaturation: 1.1, gContrast: 1.05, gSharpen: 0.4, gVignette: 0.12,
      gEnv: true, gFog: 'normal', gDynLights: true, gTankStyle: 'modern', gFx: 'high', gDecals: true, gSky: true, gDetail: 0.6 } },
};

export const DEFAULTS = {
  // graphics: the owner's tuned set («custom»), not a preset — a fresh install starts exactly like this
  gPreset: 'custom',      // auto | classic | low | medium | high | ultra | custom
  gLit: true, gScale: 1, gMSAA: 2, gPostAA: 'off', gAniso: 16, gMipBias: -0.35, gTexUp: 2,
  gShadows: 1024, gShadowDist: 120, gShadowSoft: 'hard', gShadowSoftness: 1,
  gAO: 'gtao', gAOStrength: 0.5, gBloom: false, gBloomStrength: 0, gTone: 'off',
  gExposure: 1, gSaturation: 0.95, gContrast: 1.05, gSharpen: 0.55, gVignette: 0.12,
  gEnv: false, gFog: 'normal', gDynLights: true, gTankStyle: 'modern', gFx: 'high',
  gDecals: true, gSky: true, gDetail: 1,
  gFpsLimit: 0,           // 0 = by monitor (vsync)
  fov: 90,
  showFps: true,
  // controls
  cMode: 'mouse',         // mouse (camera follows the mouse, turret follows the camera — like WoT) | keyboard (2011: Z/X turret)
  cSens: 1,
  cInvertY: false,
  cCamDist: 9,            // mouse camera: default distance (m)
  invertReverse: false,   // keyboard: swap left/right while reversing (2011 option)
  camFollowPitch: false,
  cSteerSmooth: 0.5,      // hull steering ramp: 0 = instant (original keys) … 1 = smooth
  cFocusZoom: 1.45, cSpeedFov: 1, cRideMotion: 0.65,
  // gameplay
  pAutoAim: 'orig',       // keyboard mode: orig (the shell is steered by the vertical fan, like 2011) | off. Mouse mode: never
  pDmgNumbers: true,
  pHitMarkers: true,
  pCrosshair: true,       // mouse mode: dot where the camera aims (the gun marker is always shown)
  pBarrelMark: true,      // keyboard mode: discreet marker where the barrel points
  pOutlines: 'contour',   // contour | xray | off
  pNameplates: true,
  pHpBars: true,
  pSupplyIcons: true,
  pBotChat: false,
  pKillFeed: true,
  pRanks: true,           // v9: cosmetic experience / rank-ups from battle score (nothing is locked)
  gPBR: 'full',           // v9: auto (by preset) | classic | limited | full — material model of tanks / props
  shaftLaser: true,
  pCamShake: 1.5,
  // sound
  volume: 0.42, vSfx: 1, vEngine: 0.7, vUi: 0.8, bgShots: true, sHitSound: true, sReverb: false,
  music: true, vMusic: 0.24, sAmbient: true, sTurret: true,
  // debug
  dGod: false, dOneShot: false, dNoReload: false, dShowDebug: false,
  // battle setup shown on a fresh install (the owner's tuned setup; «Сброс» restores it)
  lastBattle: {
    name: '2042', variant: 'summer', mode: 'TDM', bots: 3, botLevel: 'easy', botTier: 'mixed',
    team: 'auto', time: 15, limit: 0, supplies: 'all', sky: 'auto', space: false, ff: false,
    tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' },
  },
  viewport: 1,
};

class Settings extends Emitter {
  constructor() {
    super();
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { saved = null; }
    if (!saved) {
      // first start of v3: keep the few v1 values that still mean the same thing
      saved = {};
      try {
        const o = JSON.parse(localStorage.getItem(OLD_KEY) || '{}');
        for (const k of ['volume', 'invertReverse', 'camFollowPitch', 'shaftLaser', 'bgShots', 'showFps']) if (k in o) saved[k] = o[k];
      } catch (e) { /* ignore */ }
    }
    this.v = { ...DEFAULTS, ...saved };
    if (this.v.pAutoAim === 'strong') this.v.pAutoAim = 'orig'; // v3 option removed in v4
    if (this.v.gShadows > 2048) this.v.gShadows = 2048;            // v4: 2K is the maximum (cascades instead of one huge map)
  }
  get(k) { return this.v[k]; }
  set(k, val) { if (this.v[k] === val) return; this.v[k] = val; this.save(); this.emit('change', k, val); this.emit('changeMany', [k]); }
  setMany(obj) { const ch = []; for (const k in obj) if (this.v[k] !== obj[k]) { this.v[k] = obj[k]; ch.push(k); } this.save(); for (const k of ch) this.emit('change', k, this.v[k]); if (ch.length) this.emit('changeMany', ch); }
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.v)); } catch (e) { /* storage may be unavailable */ } }
  reset(keys) {
    const ks = keys || Object.keys(DEFAULTS);
    for (const k of ks) this.v[k] = DEFAULTS[k];
    this.save(); this.emit('change', '*'); this.emit('changeMany', ks);
  }
  // detailed graphics option changed by the user -> preset becomes "custom"
  setGfx(k, val) { this.setMany({ [k]: val, gPreset: 'custom' }); }
  applyPreset(name) {
    const p = GFX_PRESETS[name];
    if (!p) { this.set('gPreset', name); return; }
    this.setMany({ ...p.v, gPreset: name });
  }
  gfx() { const o = {}; for (const k of GFX_KEYS) o[k] = this.v[k]; return o; }
}
export const settings = new Settings();
