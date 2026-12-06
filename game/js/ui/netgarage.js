// Смена техники подтверждается хостом и применяется при респавне.
import { el } from '../core/util.js';
import { net } from '../net/session.js';
import { HULLS, TURRETS, NAMES } from '../data/stats.js';
import { input } from '../core/input.js';
import { openWindow, toast, anyWindowOpen } from './windows.js';

let activeGarage = null;

export function openNetGarage(app) {
  const battle = app.battle;
  if (!battle?.player || net.state !== 'lobby' || !net.role) return;
  if (activeGarage?.root.isConnected) return activeGarage;
  const current = net.players.get(net.selfId)?.loadout || battle.player.loadout;
  if (!current) return;
  const fields = {}, paints = [...new Map([...(app.man.paints || []), ...(app.man.holidayPaints || [])].map(p => [p.id, p])).values()];
  let pending = false, closed = false, unsubscribe;
  const message = el('p', { class: 'net-message', role: 'status', 'aria-live': 'polite' });
  const select = (key, label, options) => {
    const node = el('select', { class: 'inp', onchange: () => { message.textContent = ''; refresh(); } },
      ...options.map(([value, name]) => el('option', { value }, name)));
    node.value = String(current[key] ?? '');
    fields[key] = node;
    return el('label', { class: 'net-field' }, el('span', {}, label), node);
  };
  const mods = [0, 1, 2, 3].map(n => [n, 'М' + n]);
  const body = el('div', { class: 'net-garage-body' },
    el('p', { class: 'net-lead' }, 'Выбранная техника появится при следующем респавне. У живого танка начнётся обычный отсчёт самоуничтожения.'),
    el('div', { class: 'net-grid' },
      select('hull', 'Корпус', HULLS.map(id => [id, NAMES[id] || id])), select('hullMod', 'Модификация корпуса', mods),
      select('turret', 'Пушка', TURRETS.map(id => [id, NAMES[id] || id])), select('turretMod', 'Модификация пушки', mods),
      select('paint', 'Краска', paints.map(p => [p.id, p.name || p.id]))),
    el('p', { class: 'net-hint' }, 'Хост проверит выбранную технику по пулу текущего раунда. Дождитесь подтверждения запроса.'), message);
  body.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
  body.addEventListener('keyup', e => { if (e.key !== 'Escape') e.stopPropagation(); });

  input.exitLock(); input.clear(); input.enabled = false;
  const api = openWindow({
    title: 'Техника в сетевом бою', width: 580, cls: 'net-garage', body,
    buttons: [
      { label: 'Отмена', cls: 'ghost' },
      { label: 'Применить при респавне', cls: 'primary', close: false, onclick: () => { submit(); return false; } },
    ],
    onClose: () => {
      closed = true; unsubscribe?.(); if (activeGarage === api) activeGarage = null;
      input.clear(); input.enabled = app.mode === 'battle' && !app.hud?.chatOpen && !anyWindowOpen();
    },
  });
  activeGarage = api;
  const apply = api.win.querySelector('.w-foot .primary');
  const cancel = api.win.querySelector('.w-foot .ghost');

  function problem() {
    const rules = net.match?.cfg?.net?.lobby || net.match?.cfg || battle.cfg || net.lobby;
    if (!HULLS.includes(fields.hull.value) || (rules.hullsOff || []).includes(fields.hull.value)) return 'Выберите корпус, разрешённый в текущем раунде.';
    if (!TURRETS.includes(fields.turret.value) || (rules.turretsOff || []).includes(fields.turret.value)) return 'Выберите пушку, разрешённую в текущем раунде.';
    if (!paints.some(p => p.id === fields.paint.value)) return 'Выберите доступную краску.';
    for (const key of ['hullMod', 'turretMod']) if (!/^[0-3]$/.test(fields[key].value)) return 'Выберите модификации от М0 до М3.';
    return '';
  }

  function refresh() {
    if (closed) return;
    if (net.state !== 'lobby' || !net.role || app.battle !== battle) { api.close(); return; }
    const rules = net.match?.cfg?.net?.lobby || net.match?.cfg || battle.cfg || net.lobby;
    for (const [key, node] of Object.entries(fields)) {
      node.disabled = pending;
      const off = key === 'hull' ? rules.hullsOff : key === 'turret' ? rules.turretsOff : [];
      for (const option of node.options) option.disabled = (off || []).includes(option.value);
    }
    const invalid = problem();
    apply.disabled = pending || !!invalid;
    apply.textContent = pending ? 'Ждём подтверждение…' : 'Применить при респавне';
    cancel.textContent = pending ? 'Закрыть' : 'Отмена';
    if (invalid && !pending) { message.textContent = invalid; message.classList.add('bad'); }
  }

  async function submit() {
    if (pending || closed) return;
    const invalid = problem();
    if (invalid) { message.textContent = invalid; message.classList.add('bad'); return; }
    const clean = {
      hull: fields.hull.value, hullMod: Number(fields.hullMod.value),
      turret: fields.turret.value, turretMod: Number(fields.turretMod.value), paint: fields.paint.value, skin: null,
    };
    pending = true; message.textContent = 'Ждём решения хоста…'; message.classList.remove('bad'); refresh();
    try {
      const result = await net.request('loadout', clean);
      if (closed) return;
      if (result?.ok !== true) {
        message.textContent = String(result?.reason || 'Хост отклонил смену техники.'); message.classList.add('bad');
        return;
      }
      toast('Техника принята. Она появится при следующем респавне.', 4200);
      api.close();
    } catch (e) {
      if (!closed) { message.textContent = String(e?.message || e || 'Не удалось получить ответ хоста.'); message.classList.add('bad'); }
    } finally { pending = false; refresh(); }
  }

  unsubscribe = net.on('change', refresh);
  refresh();
  return api;
}
