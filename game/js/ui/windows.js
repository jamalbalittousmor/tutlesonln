// Modal windows (v3): generic window stack, confirm, toast, call sign, controls help.
import { el } from '../core/util.js';
import { icon } from './icons.js';
import { settings } from '../core/settings.js';
import { input } from '../core/input.js';

let uiRoot = null;
export function setUiRoot(r) { uiRoot = r; }
const stack = [];
export function anyWindowOpen() { return stack.length > 0; }
export function closeTopWindow() { const w = stack[stack.length - 1]; if (w && w.closable) { w.close(); return true; } return false; }

// buttons: [{ label, cls: 'primary' | 'danger' | 'ghost' | '', onclick(api) -> false keeps the window open }]
export function openWindow({ title, body, buttons = [], width, closable = true, onClose, cls = '' }) {
  input.enabled = false; input.clear(); input.exitLock();
  const bodyEl = el('div', { class: 'w-body' }); if (body) bodyEl.append(...[].concat(body));
  const foot = el('div', { class: 'w-foot' });
  const win = el('div', { class: 'window ' + cls, style: width ? { width: typeof width === 'number' ? width + 'px' : width } : null },
    el('div', { class: 'w-head' }, el('span', { class: 'w-title' }, title), closable ? el('button', { class: 'icon-btn', title: 'Закрыть (Esc)', html: icon('close', 14), onclick: () => api.close() }) : null),
    bodyEl, buttons.length ? foot : null);
  const back = el('div', { class: 'modal-back' }, win);
  back.addEventListener('mousedown', (e) => { if (e.target === back && closable) api.close(); });
  const api = {
    root: back, win, body: bodyEl, closable,
    close() { if (!back.isConnected) return; back.remove(); const i = stack.indexOf(api); if (i >= 0) stack.splice(i, 1); input.clear(); input.enabled = !stack.length; onClose && onClose(); },
  };
  for (const b of buttons) foot.append(el('button', { class: 'btn ' + (b.cls || ''), onclick: () => { const r = b.onclick ? b.onclick(api) : undefined; if (r !== false && b.close !== false) api.close(); } }, b.label));
  (uiRoot || document.body).append(back);
  stack.push(api);
  requestAnimationFrame(() => back.classList.add('in'));
  return api;
}

export function confirmBox(title, text, okLabel, onOk) {
  return openWindow({ title, width: 420, body: el('div', {}, text), buttons: [{ label: 'Отмена', cls: 'ghost' }, { label: okLabel || 'Да', cls: 'primary', onclick: onOk }] });
}

export function toast(text, ms = 2600) {
  let box = (uiRoot || document.body).querySelector('.toasts');
  if (!box) { box = el('div', { class: 'toasts' }); (uiRoot || document.body).append(box); }
  const t = el('div', { class: 'toast' }, text);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
}

// ------------------------------------------------------------------ call sign
export function openName(app, first) {
  const inp = el('input', { type: 'text', maxlength: 20, value: first ? '' : app.profile.name, placeholder: 'Позывной', class: 'inp wide' });
  const ok = () => { const v = inp.value.trim().replace(/[^\wа-яё\-. ]/gi, '').slice(0, 20); app.profile.name = v || 'Танкист'; };
  const w = openWindow({ title: first ? 'Добро пожаловать, танкист!' : 'Позывной', width: 440, closable: !first, body: el('div', {},
    first ? el('p', { class: 'lead' }, 'Это офлайн-песочница «Танков Онлайн» 2011 года: вся техника открыта, бои — с ботами. Выберите позывной — его увидят боты в бою.') : null,
    inp),
  buttons: [{ label: 'Готово', cls: 'primary', onclick: ok }] });
  setTimeout(() => inp.focus(), 50);
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { ok(); w.close(); } e.stopPropagation(); });
  return w;
}

// ------------------------------------------------------------------ controls help
export function openHelp() {
  const mouse = settings.get('cMode') !== 'keyboard';
  const K = (keys, what) => el('div', { class: 'krow' }, el('div', { class: 'kk' }, ...keys.map(k => el('kbd', {}, k))), el('div', { class: 'kw' }, what));
  const sec = (title, ...rows) => el('div', { class: 'help-sec' }, el('h4', {}, title), ...rows);
  const body = el('div', { class: 'help' },
    el('div', { class: 'help-cols' },
      sec('Движение и стрельба',
        K(['W', 'A', 'S', 'D'], 'движение (или стрелки)'),
        mouse ? K(['Мышь'], 'камера и прицел: башня поворачивается за прицелом') : K(['Z', 'X'], 'поворот башни'),
        mouse ? K(['ЛКМ'], 'выстрел (или пробел)') : K(['Пробел'], 'выстрел'),
        mouse ? K(['ПКМ'], 'осмотреться: башня остаётся на месте') : K(['C'], 'башню по центру'),
        mouse ? K(['СКМ'], 'удерживать: плавное приближение от третьего лица') : null,
        mouse ? K(['Колесо'], 'дальность камеры; до упора — снайперский вид') : K(['Q', 'E'], 'высота камеры'),
        mouse ? K(['Shift'], 'снайперский вид ×2 / ×4 / ×8 (колесо)') : K(['Колесо'], 'высота камеры'),
        mouse ? K(['Z', 'X', 'C'], 'башня клавишами / по центру') : null),
      sec('Бой',
        K(['1', '2', '3', '4', '5'], 'аптечка, защита, урон, ускорение, мина'),
        K(['F'], 'фары; с флагом — бросить флаг'), K(['Del'], 'самоуничтожение (3 с)'),
        K(['V'], 'переключить мышь / управление 2011'),
        K(['Tab'], 'статистика'), K(['Enter'], 'чат, T — командный'),
        K(['P'], 'пауза'), K(['Esc'], 'меню боя'),
        K(['F3'], 'отладка'), K(['F4'], 'свободная камера'), K(['F11'], 'полный экран'))),
    sec('Шафт', el('p', {}, 'Короткое нажатие — быстрый выстрел. Удерживайте огонь — танк встаёт, камера уходит в прицел; ', mouse ? 'наводите мышью' : 'наводите стрелками', '. Чем дольше держите, тем сильнее выстрел. Отпустите — выстрел.')),
    sec('Автодоводка', el('p', {}, mouse ? 'В режиме мыши доводки нет: снаряд летит точно в маркер ствола.' : 'Как в 2011: прицел и ствол не двигаются, а в момент выстрела снаряд сам доворачивает на противника, если тот в пределах угла доводки над или под стволом. Выключается в «Настройки → Игра».')),
    el('p', { class: 'dim' }, 'Фанатский офлайн-ремейк «Танков Онлайн» 2011–2012 годов. Модели, текстуры и карты импортируются из вашего архива ресурсов. Только для личного некоммерческого использования. «Танки Онлайн» — © AlternativaPlatform.'));
  openWindow({ title: 'Управление', width: 'min(760px, 94vw)', body, buttons: [{ label: 'Понятно', cls: 'primary' }] });
}
