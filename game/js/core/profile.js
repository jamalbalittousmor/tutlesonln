// Local player profile (v3 sandbox): name, cosmetic rank (chosen in «Отладка»), current tank (any hull / turret / M0–M3 / paint),
// simple career counters. v9: cosmetic experience (XP from battle score raises the rank); no crystals, purchases or supply stock — everything is open.
import { Emitter } from './util.js';
import './storageVersion.js';
import { RANKS, STATS, HULLS, TURRETS, rankOf } from '../data/stats.js';

const KEY = 'tanki2011.profile.v3', OLD = 'tanki2011.profile.v1';

function fresh(name) {
  return {
    name: name || 'Танкист',
    rank: 12,
    xp: (RANKS[12] && RANKS[12].xp) || 0,
    equip: { hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3, paint: 'colormap', skin: null },
    stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 },
    created: Date.now(),
  };
}
const clampMod = (v) => Math.max(0, Math.min(3, v | 0));

class Profile extends Emitter {
  constructor() {
    super();
    let d = null;
    try { d = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { d = null; }
    this.isNew = !d;
    if (!d) {
      // v2 profile: keep the name and the equipped tank (the old progression itself is not carried over)
      d = fresh();
      try {
        const o = JSON.parse(localStorage.getItem(OLD) || 'null');
        if (o) {
          if (o.name) d.name = o.name;
          const e = o.equip || {};
          d.equip = { ...d.equip, hull: e.hull || 'wasp', turret: e.turret || 'smoky', paint: e.paint || 'colormap', skin: e.skin || null,
            hullMod: clampMod(o.hulls && o.hulls[e.hull]), turretMod: clampMod(o.turrets && o.turrets[e.turret]) };
          this.isNew = false;
        }
      } catch (e) { /* ignore */ }
    }
    const f = fresh();
    this.d = { ...f, ...d, equip: { ...f.equip, ...(d.equip || {}) }, stats: { ...f.stats, ...(d.stats || {}) } };
    if (!HULLS.includes(this.d.equip.hull)) this.d.equip.hull = 'wasp';
    if (!TURRETS.includes(this.d.equip.turret)) this.d.equip.turret = 'smoky';
    if (typeof this.d.xp !== 'number' || !isFinite(this.d.xp)) this.d.xp = (RANKS[this.rank] && RANKS[this.rank].xp) || 0;
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify(this.d)); } catch (e) { /* ignore */ } this.emit('change'); }
  reset(name) { this.d = fresh(name || this.d.name); this.save(); }
  get name() { return this.d.name; }
  set name(v) { this.d.name = String(v || 'Танкист').trim().slice(0, 20) || 'Танкист'; this.save(); }
  get rank() { return Math.max(0, Math.min(RANKS.length - 1, this.d.rank | 0)); }
  // «Отладка»: the chosen rank is kept; XP is moved to that rank's threshold so it keeps growing from there
  set rank(v) { this.d.rank = Math.max(0, Math.min(RANKS.length - 1, v | 0)); this.d.xp = (RANKS[this.d.rank] && RANKS[this.d.rank].xp) || 0; this.save(); }
  get rankName() { return RANKS[this.rank].name; }
  get xp() { return Math.max(0, this.d.xp || 0); }
  // XP of the next rank (null on the last one)
  get nextRankXp() { const n = RANKS[this.rank + 1]; return n ? n.xp : null; }
  // v9: cosmetic experience. Returns the new rank index when the rank went up, otherwise null. Never lowers the rank.
  addXp(n) {
    n = Math.max(0, Math.round(n || 0)); if (!n) return null;
    this.d.xp = this.xp + n;
    const r = Math.min(RANKS.length - 1, rankOf(this.d.xp)), up = r > this.rank;
    if (up) this.d.rank = r;
    this._saveSoon(up);
    if (up) this.emit('rankUp', r);
    return up ? r : null;
  }
  _saveSoon(now) {
    if (now) { clearTimeout(this._st); this._st = 0; this.save(); return; }
    if (!this._st) this._st = setTimeout(() => { this._st = 0; this.save(); }, 1500);
  }
  get equipped() { return this.d.equip; }
  // slot: hull | turret | paint | skin; mod slots: hullMod | turretMod
  equip(slot, value) {
    const e = this.d.equip;
    if (slot === 'hullMod' || slot === 'turretMod') e[slot] = clampMod(value);
    else e[slot] = value;
    if (slot === 'turret') e.skin = null;
    this.save();
  }
  loadout() {
    const e = this.d.equip;
    return { hull: e.hull, hullMod: clampMod(e.hullMod), turret: e.turret, turretMod: clampMod(e.turretMod), paint: e.paint, skin: e.skin || null };
  }
  recordBattle(r) {
    const s = this.d.stats; s.battles++; if (r.win) s.wins++;
    s.kills += r.kills | 0; s.deaths += r.deaths | 0; s.playTime += r.time || 0; s.best = Math.max(s.best, r.score || 0);
    this.save();
  }
}
export const profile = new Profile();
export { HULLS, TURRETS, STATS };
