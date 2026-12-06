import { cleanLobby, cleanText, clone, statFields, tunedStats } from './protocol.js';
import { HULLS, TURRETS, NAMES, hull, turret } from '../data/stats.js';

const LABELS = { hp: 'HP', speed: 'скорость', turn: 'поворот корпуса', mass: 'масса', rot: 'поворот башни',
  dmg: 'урон', reload: 'перезарядка', dps: 'урон/с', heal: 'лечение', fuel: 'запас', recoil: 'отдача', impulse: 'импульс',
  charge: 'зарядка', fullCharge: 'полный заряд', tankReload: 'зарядка бака', aimDmg: 'прицельный урон', range: 'дальность' };
const display = value => (Array.isArray(value) ? value : [value]).map(n => Number(n.toFixed(2))).join(' / ');
export function ruleDifferences(rules) {
  const out = [];
  if (rules.supplies === 'none') out.push('Без припасов и ящиков');
  else if (rules.supplies === 'boxes') out.push('Припасы только из ящиков');
  if (!rules.mines) out.push('Без мин');
  if (rules.ff) out.push('Огонь по своим');
  if (rules.theme === 'space') out.push('Низкая гравитация');
  for (const [key, label] of [['god', 'Бессмертие игроков'], ['oneShot', 'Уничтожение одним выстрелом'], ['noReload', 'Без перезарядки']]) if (rules[key]) out.push(label);
  for (const id of [...rules.hullsOff, ...rules.turretsOff]) out.push((NAMES[id] || id) + ' отключён');
  for (const [kind, ids, stats] of [['hull', HULLS, hull], ['turret', TURRETS, turret]]) {
    for (const [key, factor] of Object.entries(rules.multipliers[kind])) if (factor !== 1) out.push(`${kind === 'hull' ? 'Корпуса' : 'Пушки'}: ${LABELS[key] || key} ×${display(factor)}`);
    for (const id of ids) for (let mod = 0; mod < 4; mod++) {
      const over = rules.tuning[kind][id]?.[mod]; if (!over) continue;
      const base = stats(id, mod), result = tunedStats(base, kind, id, mod, rules);
      for (const [key] of statFields(kind, id, mod)) if (Object.hasOwn(over, key) && display(result[key]) !== display(base[key]))
        out.push(`${NAMES[id]} М${mod}: ${LABELS[key] || key} ${display(result[key])} вместо ${display(base[key])}`);
    }
  }
  return out;
}
const KEY = 'tanki2011.room.presets.v1';
export class RoomPresets {
  constructor(storage, maps) { this.storage = storage; this.maps = maps; }
  list() {
    try {
      const data = JSON.parse(this.storage.getItem(KEY) || '[]');
      if (!Array.isArray(data)) return [];
      return data.slice(0, 12).flatMap(p => { try { return [{ name: cleanText(p.name, 40), rules: cleanLobby(p.rules, this.maps) }]; } catch { return []; } });
    } catch { return []; }
  }
  save(name, rules) {
    name = cleanText(name, 40); if (!name) throw Error('Назовите набор правил');
    const list = this.list().filter(p => p.name !== name);
    if (list.length >= 12) throw Error('Сохранено 12 наборов. Удалите ненужный или используйте существующее имя.');
    list.push({ name, rules: cleanLobby(clone(rules), this.maps) });
    this.storage.setItem(KEY, JSON.stringify(list)); return name;
  }
  remove(name) { this.storage.setItem(KEY, JSON.stringify(this.list().filter(p => p.name !== name))); }
}
