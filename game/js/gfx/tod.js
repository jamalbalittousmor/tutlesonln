// v4: time of day for a battle. A preset (map / morning / day / evening / sunset / night / overcast) plus
// fine sliders; resolved into concrete sun / ambient / sky / fog / shadow parameters by todLight().
import * as THREE from 'three';

const DEG = Math.PI / 180;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export const TOD_LIST = [['map', 'Как на карте'], ['morning', 'Утро'], ['day', 'День'], ['evening', 'Вечер'], ['sunset', 'Закат'], ['night', 'Ночь'], ['overcast', 'Пасмурно']];
// elev: sun height (deg); az: turn of the sun relative to the sun painted on the skybox (deg);
// sun / amb / fog: multipliers; tint: -1 cold … +1 warm; sky: suggested sky ('auto' = the map's skybox, 'proc' = procedural)
const P = {
  map:      { elev: 36, az: 0, sun: 1,    amb: 1,    fog: 1,   tint: 0,     sky: 'auto' },
  morning:  { elev: 14, az: 0, sun: 0.9,  amb: 0.95, fog: 1.7, tint: -0.15, sky: 'proc' },
  day:      { elev: 58, az: 0, sun: 1.05, amb: 1,    fog: 0.8, tint: 0,     sky: 'proc' },
  evening:  { elev: 10, az: 0, sun: 0.95, amb: 0.85, fog: 1.1, tint: 0.3,   sky: 'proc' },
  sunset:   { elev: 3.5, az: 0, sun: 0.95, amb: 0.75, fog: 1.3, tint: 0.55, sky: 'proc' },
  night:    { elev: 38, az: 0, sun: 1,    amb: 1,    fog: 1,   tint: 0,     sky: 'proc' },
  overcast: { elev: 50, az: 0, sun: 1,    amb: 1,    fog: 1.6, tint: -0.1,  sky: 'auto' },
};
export const TOD_KEYS = ['elev', 'az', 'sun', 'amb', 'fog', 'tint'];
export function todPreset(id) { const p = P[id] || P.map; return { preset: P[id] ? id : 'map', ...p }; }
export function normTod(t) {
  const d = todPreset(t && t.preset);
  const r = { ...d };
  if (t) for (const k of TOD_KEYS) if (Number.isFinite(+t[k])) r[k] = +t[k];
  r.elev = clamp(r.elev, 2, 88); r.az = clamp(r.az, -180, 180); r.sun = clamp(r.sun, 0, 2.5); r.amb = clamp(r.amb, 0, 2.5); r.fog = clamp(r.fog, 0, 3); r.tint = clamp(r.tint, -1, 1);
  return r;
}
export const todIsDefault = (t) => { const d = todPreset(t.preset); return TOD_KEYS.every(k => Math.abs((+t[k]) - d[k]) < 1e-6); };

// warm (+) / cold (-) shift of a colour
function shift(c, t) {
  if (t > 0) { c.r *= 1 + 0.1 * t; c.g *= 1 - 0.04 * t; c.b *= 1 - 0.32 * t; }
  else if (t < 0) { t = -t; c.r *= 1 - 0.18 * t; c.g *= 1 - 0.04 * t; c.b *= 1 + 0.16 * t; }
  return c;
}

// info: analysed skybox (sunAzimuthDir, horizon, zenith, ground) or null; proc: procedural sky
export function todLight(tod, info, { theme = null, proc = false } = {}) {
  const t = normTod(tod);
  const night = t.preset === 'night', over = t.preset === 'overcast';
  const e = t.elev;
  // the sun stays where the skybox painted it unless turned by the slider
  const base = info ? Math.atan2(info.sunAzimuthDir.x, -info.sunAzimuthDir.z) : 0.55;
  const a = base + t.az * DEG;
  const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e * DEG), Math.sin(e * DEG), -Math.cos(a) * Math.cos(e * DEG)).normalize();
  // sun colour / strength by height: white at noon, orange near the horizon
  const w = Math.pow(clamp((32 - e) / 29, 0, 1), 1.4);
  const sunColor = new THREE.Color(1, 0.96, 0.9).lerp(new THREE.Color(1, 0.5, 0.22), w);
  if (theme === 'winter') sunColor.lerp(new THREE.Color(0.94, 0.97, 1), 0.5 * (1 - w));
  shift(sunColor, t.tint);
  let sunI = 3.75 * (0.38 + 0.62 * smooth(1, 24, e)) * t.sun;
  const ambDay = 0.72 + 0.28 * smooth(0, 22, e);
  // v7: less ambient fill, stronger sun -> shadows read clearly (v5 looked as if shadows were off)
  let hemiEnv = 0.30 * ambDay * t.amb, hemiNoEnv = 0.70 * ambDay * t.amb, envI = 0.32 * ambDay * t.amb;
  // Low sun needs more direct-to-ambient contrast to make long shadows readable.
  const lowSun = 1 - smooth(4, 25, e);
  sunI *= 1 + 0.3 * lowSun;
  hemiEnv *= 1 - 0.3 * lowSun; hemiNoEnv *= 1 - 0.3 * lowSun; envI *= 1 - 0.3 * lowSun;
  let exposure = 1.2 + 0.14 * (1 - smooth(2, 16, e)), shadowI = 1, shadowSoft = 1;
  // sky tint (original skybox) and saturation
  const skyTint = shift(new THREE.Color(1, 1, 1), t.tint * 0.6).multiplyScalar(0.6 + 0.4 * smooth(0, 18, e));
  let skySat = 1;
  if (!proc && w > 0.2 && t.preset !== 'map') skyTint.lerp(new THREE.Color(1, 0.72, 0.5).multiplyScalar(0.8), 0.5 * w);
  // procedural sky colours (sRGB-ish, used for the ambient and the haze)
  let horizon, zenith;
  if (proc) {
    horizon = new THREE.Color(0.66, 0.75, 0.86).lerp(new THREE.Color(0.92, 0.6, 0.4), w);
    zenith = new THREE.Color(0.3, 0.47, 0.78).lerp(new THREE.Color(0.28, 0.34, 0.55), w);
    shift(horizon, t.tint * 0.5);
  } else {
    horizon = info ? info.horizon.clone() : new THREE.Color(0xb0c0d0);
    zenith = info ? info.zenith.clone() : new THREE.Color(0x8aa6c8);
    horizon.multiply(skyTint); zenith.multiply(skyTint);
  }
  const ground = info ? info.ground.clone() : new THREE.Color(0x605a50);
  if (night) {
    sunColor.setRGB(0.55, 0.66, 1.0); shift(sunColor, t.tint);
    sunI = 1.15 * t.sun; hemiEnv = 0.8 * t.amb; hemiNoEnv = 1.0 * t.amb; envI = 0.3 * t.amb; exposure = 1.5; shadowI = 0.85;
    skyTint.setRGB(0.13, 0.16, 0.27); shift(skyTint, t.tint * 0.5); skySat = 0.6;
    horizon = new THREE.Color(0.075, 0.09, 0.15); zenith = new THREE.Color(0.03, 0.04, 0.08); ground.setRGB(0.08, 0.08, 0.09);
  } else if (over) {
    sunI *= 0.3; hemiEnv *= 1.5; hemiNoEnv *= 1.35; envI *= 1.35; shadowI = 0.45; shadowSoft = 3;
    skyTint.multiplyScalar(0.9); skySat = 0.25;
    const g = (horizon.r + horizon.g + horizon.b) / 3; horizon.setRGB(g * 0.97, g, g * 1.04).multiplyScalar(1.05);
    const z = (zenith.r + zenith.g + zenith.b) / 3; zenith.setRGB(z * 0.97, z, z * 1.04);
  }
  // ambient: sky colour from above, a neutral (de-tinted) ground bounce from below — no brown cast
  const hemiSky = zenith.clone().lerp(horizon, 0.6); const hg = (hemiSky.r + hemiSky.g + hemiSky.b) / 3; hemiSky.lerp(new THREE.Color(hg * 0.95, hg, hg * 1.08), night ? 0.2 : 0.5);
  const grey = (ground.r + ground.g + ground.b) / 3; ground.lerp(new THREE.Color(grey, grey, grey), 0.6);
  // haze in the colour of the horizon
  const fogColor = horizon.clone(); const fl = (fogColor.r + fogColor.g + fogColor.b) / 3;
  fogColor.lerp(new THREE.Color(fl, fl, fl * 1.04), 0.35); if (!night) fogColor.lerp(new THREE.Color(1, 1, 1), 0.12);
  // procedural sky (Preetham) parameters; at night the model's sun sits under the horizon (dark sky + stars)
  const procSun = night ? new THREE.Vector3(dir.x, -0.18, dir.z).normalize() : dir.clone();
  const procSky = { turbidity: over ? 14 : 2.2 + 3 * w, rayleigh: over ? 4 : 1 + 1.6 * w, mie: over ? 0.03 : 0.005, mieG: 0.8, gain: night ? 0.3 : 0.62, stars: night ? 1 : 0, grey: over ? 0.75 : 0, tint: night ? [0.55, 0.68, 1.25] : [1, 1, 1] };
  // unlit billboards (bushes, trees): brightness relative to the default lighting, tinted by the light colour
  const irr = sunI * Math.max(0.25, Math.sin(e * DEG)) * 0.32 + hemiEnv * 0.3 + envI * 0.55;
  const ref = 3.75 * Math.sin(36 * DEG) * 0.32 + 0.33 * 0.3 + 0.5 * 0.55;
  const k = clamp(irr / ref * (1.2 / exposure), 0.12, 1.25);
  const sc = sunColor.clone(); const mx = Math.max(sc.r, sc.g, sc.b) || 1; sc.multiplyScalar(1 / mx);
  const spriteColor = new THREE.Color(1, 1, 1).lerp(sc, night ? 0.8 : 0.45).multiplyScalar(k);
  return { tod: t, night, spriteColor, over, dir, sunColor, sunI, hemiSky, hemiGround: ground, hemiEnv, hemiNoEnv, envI, exposure, shadowI, shadowSoft, skyTint, skySat, horizon, zenith, fogColor, fogMul: t.fog, procSun, procSky };
}
