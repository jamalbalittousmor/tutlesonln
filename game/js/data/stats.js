// Game balance: 2012 wiki tables (stats2012.js) + weapon behaviour parameters that the wiki does not list.
import { STATS } from './stats2012.js';

export const HULLS = ['wasp', 'hunter', 'titan', 'dictator', 'hornet', 'viking', 'mammoth'];
export const TURRETS = ['smoky', 'firebird', 'twins', 'railgun', 'isida', 'thunder', 'freeze', 'ricochet', 'shaft'];
export const NAMES = {
  wasp: 'Васп', hunter: 'Хантер', titan: 'Титан', dictator: 'Диктатор', hornet: 'Хорнет', viking: 'Викинг', mammoth: 'Мамонт',
  smoky: 'Смоки', firebird: 'Огнемёт', twins: 'Твинс', railgun: 'Рельса', isida: 'Изида', thunder: 'Гром', freeze: 'Фриз', ricochet: 'Рикошет', shaft: 'Шафт',
  smoky_xt: 'Смоки XT', pumpkin: 'Тыква', snowman: 'Снеговик',
};

// Behaviour per weapon. Distances in metres, angles in degrees, impulses in N·s per 1000 kg.
// range: [full-damage distance, distance where `min` is reached, min factor]
export const WEAPON = {
  smoky: { kind: 'shot', range: [50, 100, 0.2], maxDist: 250, impulse: 3.2, recoil: 1.2, aimUp: 12, aimDown: 12 },
  firebird: { kind: 'stream', range: [15, 20, 0], cone: 20, heat: true, aimUp: 0, aimDown: 0 },
  twins: { kind: 'plasma', range: [40, 60, 0], maxDist: 80, speed: 50, impulse: 0.8, recoil: 0.3, radius: 0.4, aimUp: 12, aimDown: 12 },
  railgun: { kind: 'rail', range: null, maxDist: 500, impulse: 4.5, recoil: 3.0, penetration: 0.5, aimUp: 12, aimDown: 12 },
  isida: { kind: 'beam', range: [10, 10, 1], maxDist: 10, cone: 20, aimUp: 0, aimDown: 0 },
  thunder: { kind: 'shot', range: [60, 120, 0.5], maxDist: 300, impulse: 5.0, recoil: 2.5, splash: [5, 10, 0.25], aimUp: 12, aimDown: 12 },
  freeze: { kind: 'stream', range: [15, 20, 0], cone: 20, cold: true, aimUp: 0, aimDown: 0 },
  ricochet: { kind: 'ricochet', range: [60, 80, 0], maxDist: 100, speed: 45, impulse: 1.2, recoil: 0.6, radius: 0.35, bounces: 6, aimUp: 18, aimDown: 18 },
  shaft: { kind: 'shaft', range: null, maxDist: 600, impulse: 4.0, recoil: 2.0, aimUp: 7, aimDown: 7, aimRange: [-25, 35] },
};

const cacheH = new Map(), cacheT = new Map();
export function hull(id, mod) {
  const k = id + mod; let v = cacheH.get(k);
  if (!v) { const s = STATS.hulls[id][mod]; v = { ...s, id, mod }; cacheH.set(k, v); }
  return v;
}
// special turrets: Smoky XT = Smoky with 26–46 damage (wiki: "как у Грома M3"); Pumpkin / Snowman = holiday Smoky skins
export function turretKey(id) { return id === 'smoky_xt' || id === 'pumpkin' || id === 'snowman' ? 'smoky' : id; }
export function turret(id, mod) {
  const k = id + mod; let v = cacheT.get(k);
  if (!v) {
    const base = turretKey(id);
    const s = STATS.turrets[base][id === base ? mod : 3];
    v = { ...s, ...WEAPON[base], id: base, skin: id === base ? null : id, mod };
    if (id === 'smoky_xt') { v.dmg = [26, 46]; v.reload = 1.5; v.rot = 103.1; }
    cacheT.set(k, v);
  }
  return v;
}
// damage factor by distance
export function falloff(range, d) {
  if (!range) return 1;
  const [a, b, m] = range;
  if (d <= a) return 1;
  if (d >= b) return m;
  return 1 - (1 - m) * (d - a) / (b - a);
}
export const PAINT_STATS = new Map(STATS.paints.map(p => [p.name, p]));
export function paintProtection(paintName, weapon) {
  const p = PAINT_STATS.get(paintName); return p && p.prot[weapon] ? p.prot[weapon] / 100 : 0;
}
export const RANKS = STATS.ranks;
export function rankOf(xp) { let r = 0; for (let i = 0; i < RANKS.length; i++) if (xp >= RANKS[i].xp) r = i; return r; }
export const RANK_EN = ['Recruit', 'Private', 'Gefreiter', 'Corporal', 'Master Corporal', 'Sergeant', 'Staff Sergeant', 'Master Sergeant', 'First Sergeant', 'Sergeant-Major',
  'Warrant Officer 1', 'Warrant Officer 2', 'Warrant Officer 3', 'Warrant Officer 4', 'Warrant Officer 5', 'Third Lieutenant', 'Second Lieutenant', 'First Lieutenant',
  'Captain', 'Major', 'Lieutenant Colonel', 'Colonel', 'Brigadier', 'Major General', 'Lieutenant General', 'General', 'Marshal'];

export const SUPPLIES = [
  { id: 'medkit', key: 1, name: 'Аптечка', price: 15, rank: 3 },
  { id: 'da', key: 2, name: 'Двойная защита', price: 5, rank: 4 },
  { id: 'dd', key: 3, name: 'Двойная энергия', price: 5, rank: 4 },
  { id: 'nitro', key: 4, name: 'Ускорение', price: 5, rank: 4 },
  { id: 'mine', key: 5, name: 'Мина', price: 10, rank: 10 },
];
export const SUPPLY_TIME = 60, SUPPLY_COOLDOWN = 75, BONUS_TIME = 30;
export const MAP_STATS = STATS.maps;
export { STATS };
