// Quality presets never own colour preferences. Custom is a saved manual quality snapshot.
import { Emitter } from './util.js';
import './storageVersion.js';
const KEY = 'tanki2011.settings.v3';
export const COLOR_KEYS = ['gTone', 'gExposure', 'gSaturation', 'gContrast', 'gVignette'];
export const QUALITY_KEYS = ['gScale', 'gMSAA', 'gPostAA', 'gAniso', 'gMipBias', 'gTexUp', 'gShadows', 'gShadowDist',
  'gShadowSoft', 'gShadowFar', 'gAO', 'gAOStrength', 'gContactShadows', 'gContactStrength', 'gGI', 'gGIStrength',
  'gBloom', 'gBloomStrength', 'gSharpen', 'gEnv', 'gFog',
  'gDynLights', 'gTankStyle', 'gFx', 'gDecals', 'gSky', 'gLit', 'gDetail', 'gPBR'];
export const GFX_KEYS = [...QUALITY_KEYS, ...COLOR_KEYS];
const BASE_QUALITY = { gLit: true, gScale: 1, gMSAA: 2, gPostAA: 'off', gAniso: 8, gMipBias: 0,
  gTexUp: 0, gShadows: 1024, gShadowDist: 60, gShadowSoft: 'soft', gShadowFar: true,
  gAO: 'off', gAOStrength: 0.5, gBloom: false, gBloomStrength: 0.2, gSharpen: 0.15,
  gContactShadows: false, gContactStrength: 0.65, gGI: 'off', gGIStrength: 0.35,
  gEnv: false, gFog: 'light', gDynLights: true, gTankStyle: 'modern', gPBR: 'limited',
  gFx: 'medium', gDecals: true, gSky: true, gDetail: 0.2 };
export const GFX_PRESETS = {
  classic: { label: 'Классика 2011', desc: 'Оригинальные текстуры, плоский свет, без теней и AO',
    v: { ...BASE_QUALITY, gLit: false, gShadows: 0, gDynLights: false, gFog: 'off', gTankStyle: 'classic', gPBR: 'classic', gDetail: 0, gSharpen: 0 } },
  medium: { label: 'Средние', desc: 'Тени 1K, сглаживание 2×, свет от оружия', v: { ...BASE_QUALITY } },
  high: { label: 'Высокие', desc: 'Тени 2K, сглаживание 4×, затенение и текстуры 2×',
    v: { ...BASE_QUALITY, gShadows: 2048, gMSAA: 4, gAniso: 16, gTexUp: 2, gAO: 'gtao', gContactShadows: true, gEnv: true, gPBR: 'full', gFx: 'high', gDetail: 0.35 } },
  ultra: { label: 'Ультра', desc: 'Суперсэмплинг 125%, сглаживание 8×, мягкие тени 2K',
    v: { ...BASE_QUALITY, gScale: 1.25, gMSAA: 8, gShadows: 2048, gAniso: 16,
      gTexUp: 2, gAO: 'gtao', gContactShadows: true, gEnv: true, gPBR: 'full', gFx: 'high', gDetail: 0.4 } },
};
export const DEFAULTS = {
  ...GFX_PRESETS.high.v, gPreset: 'high', gFpsLimit: 0,
  gTone: 'off', gToneTouched: false, gExposure: 1, gSaturation: 1, gContrast: 1, gVignette: 0,
  fov: 90, showFps: true, cMode: 'mouse', cSens: 1, cInvertY: false, cCamDist: 9,
  invertReverse: false, camFollowPitch: false, cSteerSmooth: 0.5,
  cFocusZoom: 1.75, cSpeedFov: 1, cSpeedFx: 0.2, cNitroFx: 0.35, cNitroFov: 0, cRideMotion: 0.65, pCamShake: 1,
  pAutoAim: 'orig', pDmgNumbers: true, pHitMarkers: true, pCrosshair: true,
  pGunMarker: 'stable', pHeadlights: true,
  pOutlines: 'contour', pNameplates: true, pHpBars: true, pSupplyIcons: true, pBotChat: false,
  pKillFeed: true, pRanks: true, shaftLaser: true,
  volume: 0.42, vSfx: 1, vEngine: 0.7, vUi: 0.8, bgShots: true, sHitSound: true, sReverb: false,
  music: true, vMusic: 0.24, sAmbient: true, sTurret: true,
  dGod: false, dOneShot: false, dNoReload: false, dShowDebug: false, viewport: 1,
  lastBattle: { name: '2042', variant: 'summer', mode: 'TDM', bots: 3, botLevel: 'easy', botTier: 'mixed',
    team: 'auto', time: 15, limit: 0, supplies: 'all', sky: 'auto', space: false, ff: false,
    tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } },
};
const quality = values => Object.fromEntries(QUALITY_KEYS.map(k => [k, values[k]]));
export class Settings extends Emitter {
  constructor() {
    super(); let saved;
    try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { saved = {}; }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    // Retired options are not retained in memory or written back on the next save.
    saved = Object.fromEntries(Object.entries(saved).filter(([k]) => Object.hasOwn(DEFAULTS, k) || k === 'customQuality'));
    this.v = { ...structuredClone(DEFAULTS), ...saved };
    if (!['stable', 'geometry'].includes(this.v.pGunMarker)) this.v.pGunMarker = 'stable';
    // T-059: tone mapping is opt-in. Old saves without an explicit user choice keep the
    // neutral default from T-058; force only that default to off and keep old AgX/ACES picks.
    if (!saved.gToneTouched && (!saved.gTone || saved.gTone === 'neutral')) this.v.gTone = 'off';
    const hasQuality = QUALITY_KEYS.some(k => Object.hasOwn(saved, k));
    if ((!Object.hasOwn(saved, 'gPreset') && hasQuality) || (!GFX_PRESETS[this.v.gPreset] && this.v.gPreset !== 'custom')) {
      this.v.gPreset = 'custom';
    }
    this.custom = { ...quality(this.v), ...Object.fromEntries(QUALITY_KEYS.filter(k => saved.customQuality?.[k] !== undefined).map(k => [k, saved.customQuality[k]])) };
  }
  get(k) { return this.v[k]; }
  set(k, val) { if (this.v[k] === val) return; this.v[k] = val; this.save(); this.emit('change', k, val); this.emit('changeMany', [k]); }
  setMany(obj) {
    const keys = Object.keys(obj).filter(k => this.v[k] !== obj[k]); Object.assign(this.v, obj); this.save();
    for (const k of keys) this.emit('change', k, this.v[k]); if (keys.length) this.emit('changeMany', keys);
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify({ ...this.v, customQuality: this.custom })); } catch { /* storage disabled */ } }
  reset(keys = Object.keys(DEFAULTS)) {
    for (const k of keys) this.v[k] = structuredClone(DEFAULTS[k]);
    // Resetting sound or colour must not overwrite the last manual quality set.
    if (keys.some(k => QUALITY_KEYS.includes(k))) this.custom = quality(this.v);
    this.save(); this.emit('change', '*'); this.emit('changeMany', keys);
  }
  setGfx(k, val) {
    if (k === 'gTone') { this.setMany({ gTone: val, gToneTouched: true }); return; }
    if (COLOR_KEYS.includes(k)) { this.set(k, val); return; }
    this.custom = { ...quality(this.v), [k]: val }; this.setMany({ [k]: val, gPreset: 'custom' });
  }
  applyPreset(name) {
    const values = name === 'custom' ? this.custom : GFX_PRESETS[name]?.v;
    if (values) this.setMany({ ...values, gPreset: name });
  }
  gfx() { return Object.fromEntries(GFX_KEYS.map(k => [k, this.v[k]])); }
}
export const settings = new Settings();
