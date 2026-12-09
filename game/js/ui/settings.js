// «Настройки» (v3): tabs Графика / Управление / Звук / Игра / Отладка. Every change applies immediately
// (graphics through settings 'changeMany' → App.applySettings), works from the menu and from the battle (Esc).
import { el, fmtNum } from '../core/util.js';
import { settings, GFX_PRESETS, GFX_KEYS } from '../core/settings.js';
import { openWindow, confirmBox, openHelp } from './windows.js';
import { rankIcon } from './icons.js';
import * as S from '../data/stats.js';
import { audio } from '../core/audio.js';
import { sceneCard } from './sceneReport.js';

const pct = (x) => Math.round(x * 100) + '%';

export function openSettings(app, tab = 'gfx') {
  const rows = [];
  const refreshers = [];
  const refresh = () => { for (const f of refreshers) f(); };
  // Manual quality edits save «Свои»; colour edits keep the active quality preset.
  const setG = (k, v) => { settings.setGfx(k, v); refresh(); };
  const val = (k) => (k[0] === 'g' && GFX_KEYS.includes(k) ? app.effectiveGfx()[k] : settings.get(k));
  const setV = (k, v) => { if (k[0] === 'g' && GFX_KEYS.includes(k)) setG(k, v); else { settings.set(k, v); refresh(); } };

  const row = (label, ctl, hint) => el('div', { class: 'srow' }, el('div', { class: 'sl' }, el('div', { class: 'st' }, label), hint ? el('div', { class: 'sh' }, hint) : null), el('div', { class: 'sc' }, ctl));
  const toggle = (k, label, hint) => {
    const inp = el('input', { type: 'checkbox', onchange: (e) => setV(k, e.target.checked) });
    refreshers.push(() => { inp.checked = !!val(k); });
    return row(label, el('label', { class: 'switch' }, inp, el('span')), hint);
  };
  const slider = (k, label, min, max, step, fmt, hint) => {
    const out = el('span', { class: 'sv' });
    const inp = el('input', { type: 'range', min, max, step, oninput: (e) => { out.textContent = fmt(+e.target.value); }, onchange: (e) => setV(k, +e.target.value) });
    refreshers.push(() => { const v = val(k); inp.value = v; out.textContent = fmt(+v); });
    return row(label, el('div', { class: 'slider' }, inp, out), hint);
  };
  const seg = (k, label, opts, hint) => {
    const box = el('div', { class: 'seg' });
    const btns = opts.map(([v, t]) => { const b = el('button', { onclick: () => setV(k, v) }, t); b._v = v; box.append(b); return b; });
    refreshers.push(() => { const cur = val(k); for (const b of btns) b.classList.toggle('on', String(b._v) === String(cur)); });
    return row(label, box, hint);
  };
  const head = (t) => el('h3', { class: 'sh3' }, t);

  // ---------------------------------------------------------------- graphics
  const presetBox = el('div', { class: 'presets' });
  const presetList = [...Object.entries(GFX_PRESETS).map(([k, p]) => [k, p.label, p.desc]), ['custom', 'Свои', 'Вернуть последний набор ручных настроек']];
  const pbtns = presetList.map(([k, label, desc]) => {
    const b = el('button', { class: 'preset', onclick: () => { settings.applyPreset(k); refresh(); } }, el('b', {}, label), el('span', {}, desc));
    b._k = k; presetBox.append(b); return b;
  });
  refreshers.push(() => { const cur = settings.get('gPreset'); for (const b of pbtns) b.classList.toggle('on', b._k === cur); });
  const gpu = el('div', { class: 'gpu' }, 'Видеокарта: ' + (app.gpuName || 'неизвестно') + (app.softGpu ? ' — программная отрисовка, ускорение недоступно' : ''));
  const gfx = [
    presetBox, gpu,
    head('Экран'),
    slider('gScale', 'Разрешение отрисовки', 0.5, 2, 0.05, pct, 'больше 100% — суперсэмплинг (чётче, но тяжелее)'),
    seg('gFpsLimit', 'Ограничение FPS', [[0, 'Без лимита'], [30, '30'], [60, '60'], [120, '120'], [144, '144'], [240, '240']],
      window.__launcher ? (window.__launcher.uncappedRequested ? 'Запрошен режим без VSync. Числовой лимит игры действует отдельно.' : 'Чтобы запросить вывод без VSync, запустите лаунчер с --uncapped.') : 'Без лимита игры. Частоту кадров вкладке задают браузер и дисплей.'),
    slider('fov', 'Угол обзора', 50, 100, 1, (x) => x + '°'),
    toggle('showFps', 'Показывать FPS'),
    head('Сглаживание и резкость'),
    seg('gMSAA', 'MSAA', [[0, 'выкл'], [2, '2×'], [4, '4×'], [8, '8×']], 'аппаратное сглаживание краёв'),
    seg('gPostAA', 'Пост-сглаживание', [['off', 'выкл'], ['fxaa', 'FXAA'], ['smaa', 'SMAA']], 'дополнительно сглаживает лесенки'),
    slider('gSharpen', 'Резкость', 0, 1, 0.05, pct, 'адаптивная резкость (CAS) против «мыла»'),
    head('Текстуры'),
    seg('gAniso', 'Анизотропная фильтрация', [[1, 'выкл'], [2, '2×'], [4, '4×'], [8, '8×'], [16, '16×']], 'чёткость земли под углом'),
    slider('gMipBias', 'Чёткость дальних текстур', -1, 0.5, 0.05, (x) => (x > 0 ? '+' : '') + x.toFixed(2), 'меньше — чётче вдали (может рябить)'),
    seg('gTexUp', 'Улучшение текстур', [[0, 'выкл'], [2, '2× + резкость']], 'увеличивает старые текстуры 2011 года на видеокарте'),
    slider('gDetail', 'Детализация вблизи', 0, 1, 0.05, pct, 'мелкий рельеф на текстурах, когда смотрите в упор'),
    seg('gTankStyle', 'Материал танков', [['classic', 'как в 2011'], ['modern', 'современный']], 'современный: металл, рельеф из карты освещения'),
    seg('gPBR', 'Модель материалов (PBR)', [['auto', 'авто'], ['classic', 'классика'], ['limited', 'упрощённая'], ['full', 'полная']], 'полная: рельеф + шероховатость; упрощённая: только рельеф; авто — по пресету'),
    head('Свет и тени'),
    toggle('gLit', 'Освещение', 'выключено — плоская картинка как во Flash-клиенте'),
    seg('gShadows', 'Тени', [[0, 'выкл'], [512, '512'], [1024, '1K'], [2048, '2K'], [4096, '4K']], 'разрешение карты теней; 512 быстрее, 4K чётче'),
    slider('gShadowDist', 'Область теней вокруг камеры', 30, 160, 5, (x) => x + ' м', 'меньше область — чётче тени при том же разрешении'),
    seg('gShadowSoft', 'Края теней', [['hard', 'чёткие'], ['soft', 'мягкие']], 'чёткие — более узкая граница; мягкие — более плавный переход'),
    toggle('gShadowFar', 'Дальние тени', 'грубый каскад за пределами области; выключите, если видите переход'),
    seg('gAO', 'Затенение (AO)', [['off', 'выкл'], ['sao', 'SAO'], ['gtao', 'GTAO']], 'тени в углах и под объектами'),
    slider('gAOStrength', 'Сила затенения', 0, 1, 0.05, pct),
    toggle('gContactShadows', 'Контактное затемнение', 'локальная тень у гусениц и в углах, в том числе внутри большой тени'),
    slider('gContactStrength', 'Сила контактного затемнения', 0, 1, 0.05, pct),
    seg('gGI', 'Глобальное освещение', [['off', 'выкл'], ['ssgi', 'SSGI']], 'переотражение света от видимых поверхностей; за краем экрана вклад исчезает'),
    slider('gGIStrength', 'Сила переотражённого света', 0, 1, 0.05, pct),
    toggle('gEnv', 'Отражения неба', 'металл и блики отражают небо карты'),
    toggle('gDynLights', 'Свет от выстрелов и взрывов'),
    head('Цвет · независимо от пресета качества'),
    seg('gTone', 'Тонмаппинг', [['off', 'выкл'], ['neutral', 'нейтральный'], ['agx', 'AgX'], ['aces', 'ACES']]),
    slider('gExposure', 'Яркость', 0.5, 1.8, 0.05, pct),
    slider('gSaturation', 'Насыщенность', 0.5, 1.5, 0.05, pct),
    slider('gContrast', 'Контраст', 0.7, 1.4, 0.05, pct),
    toggle('gBloom', 'Свечение (bloom)'),
    slider('gBloomStrength', 'Сила свечения', 0, 1, 0.05, pct),
    slider('gVignette', 'Виньетка', 0, 0.5, 0.01, pct),
    seg('gFog', 'Дымка', [['off', 'выкл'], ['light', 'лёгкая'], ['normal', 'обычная']]),
    head('Эффекты'),
    seg('gFx', 'Частицы', [['low', 'мало'], ['medium', 'средне'], ['high', 'много']], 'дым, искры, обломки'),
    toggle('gDecals', 'Следы попаданий'),
    toggle('gSky', 'Небо'),
  ];

  // ---------------------------------------------------------------- controls
  const ctl = [
    seg('cMode', 'Управление', [['mouse', 'мышь (как в WoT)'], ['keyboard', 'клавиатура (2011)']], 'V — переключить в бою. Мышь: ПКМ блокирует башню, удержание колёсика приближает вид от третьего лица. Клавиатура: Z/X — башня'),
    head('Режим мыши (WoT)'),
    slider('cFocusZoom', 'Приближение полуприцела', 1.1, 2.5, 0.05, x => '×' + x.toFixed(2), 'удержание колёсика: вид от третьего лица'),
    slider('cSens', 'Чувствительность мыши', 0.2, 3, 0.05, (x) => x.toFixed(2)),
    toggle('cInvertY', 'Инвертировать мышь по вертикали'),
    slider('cCamDist', 'Дистанция камеры', 4, 20, 0.5, (x) => x + ' м', 'начальная, колесо меняет её в бою'),
    slider('cSteerSmooth', 'Плавность поворота корпуса', 0, 1, 0.05, pct, '0 — мгновенно, как клавиши оригинала'),
    toggle('invertReverse', 'Инверсия поворота при движении назад', 'как опция клиента 2011'),
    toggle('camFollowPitch', 'Камера повторяет наклон танка', 'клавиатурный режим'),
    slider('pCamShake', 'Тряска камеры', 0, 1.5, 0.05, pct),
    slider('cSpeedFov', 'Угол обзора на скорости', 0, 1, 0.05, pct, 'плавное расширение до 10°; 0 — выключить'),
    slider('cSpeedFx', 'Экранный эффект скорости', 0, 1, 0.05, pct, 'мягкий неподвижный оттенок по краям; центр остаётся чётким; 0 — выключить'),
    slider('cNitroFx', 'Эффект нитро', 0, 1, 0.05, pct, 'плавное усиление оттенка по краям без вращения и размытия; 0 — выключить'),
    slider('cNitroFov', 'Расширение обзора от нитро', 0, 1, 0.05, pct, 'до 3°; по умолчанию выключено'),
    slider('cRideMotion', 'Реакция камеры на неровности', 0, 1, 0.05, pct, 'короткое затухающее смещение, без раскачивания горизонта'),
    toggle('pHeadlights', 'Фары танка (F)', 'тёплый свет из переда танка; удобно на ночных картах'),
    el('div', { class: 'srow' }, el('div', { class: 'sl' }, el('div', { class: 'st' }, 'Клавиши'), el('div', { class: 'sh' }, 'полный список управления')), el('div', { class: 'sc' }, el('button', { class: 'btn', onclick: () => openHelp() }, 'Показать'))),
  ];
  // ---------------------------------------------------------------- sound
  const snd = [
    slider('volume', 'Общая громкость', 0, 1, 0.01, pct),
    slider('vSfx', 'Выстрелы и взрывы', 0, 1.5, 0.01, pct),
    slider('vEngine', 'Двигатели', 0, 1.5, 0.01, pct),
    slider('vUi', 'Интерфейс', 0, 1.5, 0.01, pct),
    toggle('bgShots', 'Выстрелы других танков', 'выключите, чтобы слышать только свои'),
    toggle('sHitSound', 'Звук попадания', 'короткий сигнал, когда ваш снаряд попал или уничтожил танк'),
    toggle('sReverb', 'Эхо', 'отражение звука от стен и холмов; вдали звук глуше'),
    toggle('music', 'Музыка', 'треки оригинального клиента: в меню и в бою'),
    slider('vMusic', 'Громкость музыки', 0, 1, 0.01, pct),
    toggle('sAmbient', 'Звуки окружения', 'фон локации в бою'),
    toggle('sTurret', 'Звук поворота башни', 'только своей'),
    el('p', { class: 'note' }, 'Встроенный набор: ' + ((audio.packNames || []).length) + ' звуков из оригинального клиента (game/assets/sounds). ' + (audio.sampleNames && audio.sampleNames.length ? 'Ваши замены: ' + audio.sampleNames.join(', ') + '. ' : '') + 'Свои звуки положите в game/sounds (имена — в game/sounds/README.txt): они заменяют встроенные. Пересборка набора: tools/build_content.py.'),
  ];
  // ---------------------------------------------------------------- gameplay
  const game = [
    seg('pAutoAim', 'Автодоводка снаряда', [['orig', 'как в 2011'], ['off', 'выкл']], 'режим клавиатуры: в момент выстрела снаряд сам доворачивает на танк над или под стволом; прицел и башня не двигаются. В режиме мыши доводки нет'),
    toggle('pCrosshair', 'Точка прицеливания', 'режим мыши: точка, куда смотрит камера; кружок — куда смотрит ствол'),
    seg('pGunMarker', 'Поведение кружка ствола', [['stable', 'стабильное'], ['geometry', 'по геометрии']], 'кружок сохраняется в обоих режимах; стабильный режим уменьшает скачки у препятствий'),
    toggle('pHitMarkers', 'Отметка попадания'),
    toggle('pDmgNumbers', 'Цифры урона'),
    seg('pOutlines', 'Контуры танков', [['contour', 'контур'], ['xray', 'контур + сквозь стены'], ['off', 'выкл']], 'красный — противник, зелёный — союзник'),
    toggle('pNameplates', 'Имена над танками'),
    toggle('pHpBars', 'Полоски здоровья над танками'),
    toggle('pSupplyIcons', 'Припасы над другими танками', 'свои активные припасы выделены оранжевым на нижней панели'),
    toggle('pKillFeed', 'Лента уничтожений'),
    toggle('pRanks', 'Опыт и звания', 'звание растёт за очки в бою; только косметика, ничего не блокирует'),
    toggle('pBotChat', 'Боты пишут в чат'),
    toggle('shaftLaser', 'Лазер прицела Шафта'),
  ];
  // ---------------------------------------------------------------- debug
  const rankSel = el('select', { class: 'inp', onchange: (e) => { app.profile.rank = +e.target.value; refresh(); } }, ...S.RANKS.map((r, i) => el('option', { value: i }, r.name)));
  const rankIco = el('span', { class: 'rank-ico' });
  refreshers.push(() => { rankSel.value = String(app.profile.rank); rankIco.innerHTML = rankIcon(app.profile.rank, 26); });
  const st = app.profile.d.stats;
  const dbg = [
    row('Звание', el('div', { class: 'rankpick' }, rankIco, rankSel), 'значок у имени; выбранное звание сохраняется, опыт дальше растёт от него'),
    toggle('dGod', 'Бессмертие', 'ваш танк не получает урона'),
    toggle('dOneShot', 'Уничтожение с одного попадания'),
    toggle('dNoReload', 'Без перезарядки', 'перезарядка не дольше 0,12 с, бесконечные заряды и огонь'),
    toggle('dShowDebug', 'Отладочная информация в бою', 'то же, что F3'),
    app.battle && !app.battle.cfg.net ? row('Карточка сцены',el('button',{class:'btn ghost',onclick:()=>{
      const card=sceneCard(app);if(!card)return;
      const text=el('textarea',{readonly:true,rows:12,style:{width:'100%',boxSizing:'border-box'},'aria-label':'Параметры сцены'});
      text.value=JSON.stringify(card,null,2);
      openWindow({title:'Карточка сцены',width:'min(680px, 94vw)',body:[el('p',{},'Скопируйте текст, если хотите передать этот ракурс для проверки. Ничего не отправлено.'),text],buttons:[{label:'Закрыть'}]});text.focus();text.select();
    }},'Показать параметры'),'камера, свет и свой танк в одиночном бою; без профиля и чата') : null,
    el('div', { class: 'srow' }, el('div', { class: 'sl' }, el('div', { class: 'st' }, 'Статистика'), el('div', { class: 'sh' }, 'боёв ' + st.battles + ', побед ' + st.wins + ', уничтожено ' + fmtNum(st.kills) + ', потеряно ' + fmtNum(st.deaths))),
      el('div', { class: 'sc' }, el('button', { class: 'btn ghost', onclick: () => confirmBox('Сбросить статистику', 'Обнулить счётчики боёв?', 'Сбросить', () => { app.profile.d.stats = { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 }; app.profile.save(); }) }, 'Сбросить'))),
    window.__launcher ? el('div', { class: 'srow' }, el('div', { class: 'sl' }, el('div', { class: 'st' }, 'Ресурсы игры'), el('div', { class: 'sh' }, 'заново импортировать модели, карты и текстуры из архива')),
      el('div', { class: 'sc' }, el('button', { class: 'btn ghost', onclick: () => confirmBox('Импорт ресурсов', 'Заново импортировать модели, карты и текстуры из архива? Игра перезагрузится, настройки сохранятся.', 'Импортировать', () => { location.href = 'tanki://launcher/reimport'; }) }, 'Импортировать…'))) : null,
    el('div', { class: 'srow' }, el('div', { class: 'sl' }, el('div', { class: 'st' }, 'Все настройки'), el('div', { class: 'sh' }, 'вернуть значения по умолчанию')),
      el('div', { class: 'sc' }, el('button', { class: 'btn danger', onclick: () => confirmBox('Сброс настроек', 'Вернуть все настройки к значениям по умолчанию?', 'Сбросить', () => { settings.reset(); refresh(); }) }, 'Сбросить'))),
  ];

  const TABS = [['gfx', 'Графика', gfx], ['ctl', 'Управление', ctl], ['snd', 'Звук', snd], ['game', 'Игра', game], ['dbg', 'Отладка', dbg]];
  const nav = el('div', { class: 's-nav' }), pane = el('div', { class: 's-pane' });
  const show = (id) => {
    for (const b of nav.children) b.classList.toggle('on', b._id === id);
    const t = TABS.find(x => x[0] === id) || TABS[0];
    pane.replaceChildren(...t[2].filter(Boolean)); pane.scrollTop = 0;
  };
  for (const [id, label] of TABS) { const b = el('button', { onclick: () => show(id) }, label); b._id = id; nav.append(b); }
  refresh(); show(tab);
  const off = settings.on('change', () => refresh());
  return openWindow({ title: 'Настройки', cls: 'settings-win', width: 'min(980px, 96vw)', body: el('div', { class: 's-wrap' }, nav, pane), onClose: () => off() });
}
