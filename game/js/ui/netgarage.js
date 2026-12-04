// «Техника в бою»: смена корпуса и пушки без выхода из боя.
// Клиент отправляет просьбу хосту, хост проверяет и пересобирает танк, остальным уходит событие.
// У хоста то же самое, но сразу — он и есть авторитет.
import { el } from '../core/util.js';
import { net } from '../net/session.js';
import { HULLS, TURRETS, NAMES } from '../data/stats.js';
import { profile } from '../core/profile.js';

export function openNetGarage(app) {
  const battle = app.battle;
  if (!battle || !net.role) return;
  const me = battle.player;
  if (!me) return;
  const lob = net.lobby || {};
  const allowedHulls = HULLS.filter(h => !(lob.hullsOff || []).includes(h));
  const allowedTurrets = TURRETS.filter(t => !(lob.turretsOff || []).includes(t));
  const cur = { ...me.loadout };

  const sel = (opts, value, onChange) => {
    const s = el('select', { class: 'inp', onchange: (e) => onChange(e.target.value) },
      ...opts.map(([v, label]) => el('option', { value: v, selected: v === value }, label)));
    return s;
  };
  const modSel = (value, onChange) => sel([[0, 'М0'], [1, 'М1'], [2, 'М2'], [3, 'М3']].map(([v, l]) => [String(v), l]), String(value), (v) => onChange(+v));

  const apply = el('button', { class: 'btn primary', onclick: async () => {
    const lo = { ...cur };
    if (net.isHost) {
      await app.applyNetLoadout(net.transport.selfId, lo);
    } else {
      net.request('loadout', lo);
      net.emit('decision', 'loadout', true, 'запрос отправлен');
    }
    back.remove();
  } }, 'Применить');

  const cancel = el('button', { class: 'btn ghost', onclick: () => back.remove() }, 'Отмена');
  const back = el('div', { class: 'modal-back' }, el('div', { class: 'modal' },
    el('div', { class: 'w-title' }, 'Техника в бою'),
    el('p', { class: 'w-text' }, net.isHost ? 'Меняете технику себе. Хост считает мир, поэтому применится сразу.' : 'Просьба уйдёт хосту: он проверит пул и пересоберёт ваш танк.'),
    el('div', { class: 'nl-grid' },
      el('label', {}, 'Корпус', sel(allowedHulls.map(h => [h, NAMES[h] || h]), cur.hull, (v) => { cur.hull = v; })),
      el('label', {}, 'Модификация', modSel(cur.hullMod, (v) => { cur.hullMod = v; })),
      el('label', {}, 'Пушка', sel(allowedTurrets.map(t => [t, NAMES[t] || t]), cur.turret, (v) => { cur.turret = v; })),
      el('label', {}, 'Модификация', modSel(cur.turretMod, (v) => { cur.turretMod = v; }))),
    el('div', { class: 'nl-btns' }, apply, cancel)));
  document.body.append(back);
  return back;
}
