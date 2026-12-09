# T-062 — точка продолжения (после сжатия контекста)

## СОСТОЯНИЕ НА ОСТАНОВКЕ 2026-12-09 — читать первым

Остановка по требованию владельца: в какой-то момент было запущено больше субагентов, чем разрешено. **Правило: одновременно не более двух активных субагентов; нового не запускать, пока не завершён предыдущий блок.** На момент записи активных субагентов **0**, фоновых браузерных прогонов **0**. Публикации, merge, push и изменений `main` нет.

- Ветка `t062-lighting-research`. Этапы 1–4 закоммичены, HEAD — `e96c457` (этап 4, Рельса/Твинс).
- Этап 5 (планировщик, focus, фиксированный руль/сроки припасов) **реализован, CPU-зелёный, но браузерная приёмка не завершена**. Он сохранён отдельным checkpoint-коммитом; **готовым не объявлять**.
- Полная Node-регрессия после production-правок этапа 5: **207/207 passed**, TAP — [evidence/stage-5/node.tap](evidence/stage-5/node.tap). TAP снят до последних docs/QA-only правок; production-файлы после него не менялись.
- Следующие обязательные работы перечислены в разделе «Что осталось»; начинать с них, не переписывая заново уже проверенное.

## Git и рабочее дерево

| | |
|---|---|
| `aa67040` | этап 1: pickup, reload producer, направление солнца, пропуск nav |
| `942001b` | этап 2: базис осевых FX, единый linear→OutputPass, live skin |
| `389482c` | этап 3: specular краски, усиленный контакт, теневая фара |
| `e96c457` | этап 4: общий presenter Рельсы/Твинса, свет отрезка, все фазы и LocalTransport |
| `30c35ab` | checkpoint этапа 5: limiter/focus/fixed steering/timers + evidence, браузерная приёмка не закончена |

Если после сжатия `git status` не пуст — это ожидаемо только для новых правок; сверять с коммитами выше. `main` не трогать, `archive/` и `refs/` только читать, push/merge не делать.

## Что уже принято (этапы 1–4)

- **Этап 1** (`aa67040`): pickup lit/SSGI 4148 px (было 0), host/guest 4148/7490 px; reload 0 невалидных снимков; тени off→on→off 0 px; nav 437244→0. Node 145/145. Evidence: `evidence/stage-1/`.
- **Этап 2** (`942001b`): осевая полоса 96069/96069 с двух сторон; 48 смесей ≤1/255; live/fresh skin 0 px; M3 beam 3216/0/3216. Node 145/145. Evidence: `evidence/stage-2/`.
- **Этап 3** (`389482c`): specular .25 → −18.923/255; контакт под мостом 1.806→5.783/255; фара 512²; цена 401→470 calls, GPU p50 4.016→4.839 мс. Node 146/146, live-gfx 81/81. Evidence: `evidence/stage-3/{final,network,live}/`, [галерея](evidence/stage-3/index.html), [stage-3.md](stage-3.md).
- **Этап 4** (`e96c457`): единый presenter Рельсы offline/host/guest; прямой след без спирали; заряд/вспышка/свет вдоль сегмента; Твинс со светом по owner-снаряду; M0–M3 и LocalTransport; 15 приёмников × 5/45/500 м ΔY′=20.846/255, стена=0, off-return=0 px; два сегмента +2 draw и GPU p50 1.306→2.138 мс; прогрев pass до первого следа и после rebuild. Node 178/178, live-gfx 81/81. Evidence: `evidence/stage-4/{final,network,line,reviewed,warm,live}/`, [галерея](evidence/stage-4/index.html), [stage-4.md](stage-4.md).

Отклонённые прогоны этапов 1–4 и причины — в `stage-3.md`, `stage-4.md`, `implementation.md`. Не перезапускать без новой причины. M0–M3 — текущий pack, не доказанный канон 2011. Удаление 14 косметических RNG-вызовов заряда меняет старую глобальную последовательность `Math.random`; боевые формулы не менялись. Разделение gameplay/cosmetic RNG — открытый U-02.

## Этап 5: что реализовано и проверено

### Production-правки

1. **`game/js/core/frameLimiter.js`** — чистый `FrameLimiter.accept(now, limit)`: хранит deadline следующего принятого callback в мс RAF, сохраняет дробную фазу, принимает максимум один кадр за callback, пропускает просроченные слоты. Cap0 принимает все валидные последовательные timestamps; смена cap и пауза >1 с сбрасывают фазу; невалидные/повторные/обратные отклоняются. Допуск раннего callback 1.5 мс, но не больше четверти периода; его ошибка переносится сеткой deadline.
2. **`game/js/main.js`** — интеграция в штатный `App.loop`; один следующий RAF; `last` остаётся фактическим временем принятого обновления, `dt` мира — реальный интервал, прежний clamp `.1 с`; первый RAF и выход из `manual` дают `dt=0`; setter `manual` обрабатывает переходы между callbacks. Второго RAF-driver нет.
3. **`game/js/game/cameraMotion.js`** — `aim` clamp 0…1; **вся** добавка speed/accel/nitro FOV умножается на `1-aim`. Затухание, defaults `.2/.35`, связь nitro→ride не менялись; `cNitroFov` остаётся 0 по умолчанию.
4. **`game/js/game/steering.js`** (новый) + `battle.js` + `tank.js` + `net/battleNet.js` — чтение мыши/колеса/edges остаётся 1 раз/render-frame, но фильтр руля `tUp=.02+.3*sm`, `tDown=.02+.16*sm`, сброс при смене знака, `sm=0` мгновенный продвигается ровно 1 раз/фиксированный tick. API: `advanceLocalSteering(b, DT)`, `setSteeringTarget(b, target, smoothing, modeKey?)`, `resetLocalSteering(b)`. Guest predicted step фильтрует до `sendInput`/`history.add`; replay не фильтрует и не старит повторно; host не сглаживает уже применённый удалённый input.
5. **Сроки `dd/da/nitro`** — авторитетное старение ровно 1 раз/фиксированный tick, после физики/оружия/снарядов/status updates; значение в начале tick действует весь tick, затем clamp к 0; no-step кадр не расходует; гашение/respawn/pause/clear не оставляют boost. В оба аккумулятора добавлены `1e-12` и clamp остатка к нулю; `STEP=1/60`, лимит 6 и `dt .1` не менялись.
6. **QA:** `tools/qa/frame-limiter.test.mjs` — 10 тестов (VM настоящего `App`), `screen-motion.test.mjs` +5 camera-тестов, `fixed-controls.test.mjs` — 14 тестов через реальные `Battle.frame/step`, Rapier и сетевой adapter. Дополнительно: focus-функции `stage5pacing|stage5camera|stage5focus` в `audit-baseline.mjs`, `tools/qa/stage-five.mjs`, поддержка `--game-revision` и снимка исходников, `freeze-motion.py`, `motion-view.py`, `fx-colors-check.py`.

### Проверено числами

- **Node 207/207**, 0 fail. Applied steer и состояние Rapier побайтово совпадают при 30/60/144 Гц для команд, назначенных физическим тикам; replay/prediction без двойного фильтра; 660 тиков за 11 с при 144 Гц; границы `.01/.02 с`, death/spawn/pause.
- **Limiter, искусственные timestamps:** 144 RAF → cap60 даёт ~60 вместо 48; 144→120 даёт ~120; 165 и jitter проверены; отклонение от `min(source,cap)` ≤1 callback на длинном окне. Это алгоритм, **не** физический монитор 144 Гц.
- **Focus, настоящий `Battle.readPlayerInput` + `TankCamera.update`, 30/60/144 Гц:** при полном MMB focus `motion.fov ≈ 1e-10`, фактический FOV ≈59.497–59.499° при `cNitroFov` 0 и .5; расхождение <0.003°, то есть настройка больше не проникает в focus. Без focus FOV ≈97.99° и ≈99.49° соответственно. [evidence/stage-5/focus/report.json](evidence/stage-5/focus/report.json).
- **Cadence, живые настройки:** cap30→30 draw/s; cap0→60; cap60→59.506; cap120→60; cap144→59.997; cap240→59.997; sim≈60. Headless отдавал ~60 RAF/с, поэтому это проверка фильтра, а не high-refresh. [evidence/stage-5/cadence/report.json](evidence/stage-5/cadence/report.json).
- **Camera candidates:** 20 фиксированных кадров A/Bspeed/Bnitro/C/Z × cruise/nitro × view/focus; при focus все каналы 0. Дефолты не менялись, человеческий выбор не подменён. [evidence/stage-5/camera/report.json](evidence/stage-5/camera/report.json), [страница сравнения](evidence/stage-5/index.html).
- **Исходный Hornet/Local input baseline:** 36 сценариев, repeat hash true. Hornet M3 без нитро yaw 16/17/17 тиков, course 28/29/29 при 30/60/144; Hornet M0 15/15/15 и 25/25/25. Это измерение текущей модели, **не** целевой канон 2011 и не доказательство дефекта сил. [summary](evidence/stage-5/steering-before/summary.json), полная трасса и inputs в `report.zip`/`source.zip`.
- **Исходный frametime, pinned `e96c457`, штатный `App.loop`, High 800×450, HUD, 4 танка, три окна по 18 с:** 1073/1081/1078 отправленных кадров; p50=16.7, p95=16.8, p99=16.8 мс; max=100.6/18.1/66.6 мс; серии медленных кадров 2/0/1. [evidence/stage-5/pacing-before/report.json](evidence/stage-5/pacing-before/report.json).

## Что осталось — в этом порядке

1. **Проверить этап 5 в браузере без параллельных прогонов.** Обязательно: LocalTransport host/guest после fixed steering (одинаковый applied input, нет двойного фильтра/старения, граница истечения nitro), live-gfx 81/81 после изменений `main.js`/`battle.js`/`tank.js`, отсутствие console/page/HTTP errors. Новые labels, `audit-baseline` не перезаписывает существующие.
2. **Снять `pacing-after`** тем же сценарием/маршрутом, что `pacing-before`, три окна ≥1000 кадров: p50/p95/p99/max, >25/>33.34 мс, серии, записанные positions/routeHash. Не выдавать один удачный прогон за улучшение; headless ~60 RAF не доказывает high-refresh. Затем пересобрать `tools/qa/motion-view.py` и обновить страницу.
3. **D-035: производные камеры от физических sample.** Контракт уже описан в [stage-5.md](stage-5.md#d-035-источник-отклика-камеры); реализация ещё не начата. Минимально 3 production-файла: `camera.js` (хранение/интерполяция response, reset/rebase), `battle.js` (sample в конце обычного локального шага), `battleNet.js` (sample после predicted step, не replay, rebase после correction) + QA-тест. Сохранить калибровку 60 Гц, обрабатывать все samples кадра, не продвигать в no-step, не читать render root, цель — до 1 tick задержки. После реализации — отдельный CPU-прогон и, при возможности, headless trace.
4. **Финализировать evidence и docs этапа 5**, обновить `docs/reports/T-062.md`, `docs/backlog.md`, `README.md`, `implementation.md`; закоммитить этап 5 отдельно с зелёным прогоном. Checkpoint-коммит не считать финальной приёмкой.
5. **Только после этого** переходить к субъективному A/B скорости/нитро и характеру Hornet. Эти дефолты требуют владельца: радиус/доворот/занос и выразительность камеры нельзя вывести из JSON. Комфорт человеком не подменять числами.

## Открытые пункты, не смешивать с этапом 5

- **D-012/U-02:** общий RNG gameplay/FX/audio; старая глобальная последовательность после этапа 4 не совпадает. Отдельные streams не сделаны.
- **D-034:** contact velocity обычной подвески считается от origin при ненулевом COM; динамическая опора не согласована. Отдельный физический кандидат, не причина Hornet на плоскости; COM/опору в этапе 5 не трогать.
- **D-035:** описан выше.
- **U-01/U-02 шире:** pickup/mines/CTF и прочие сроки всё ещё используют render-update/render positions; fixed steering/один таймер их не закрывает.
- **D-032/D-033:** слабая выразительность скорости/нитро и семантика «монитор»/числовой лимит; high-refresh физически не проверен.

## Подводные камни (не повторять)

- `RawShaderMaterial` требует `precision highp float;` до добавленных uniform; иначе пустой readback.
- `advance()` синхронным блоком переполняет volatile-очередь LocalTransport; между кадрами нужен `await setTimeout(0)` (`advanceNetwork`).
- Финальный CAS может изменить соседний пиксель на 1/255; допуск контроля 1/255, identity-фактор кандидата точно 0.
- `audit-baseline` не перезаписывает label; всегда новый суффикс. Два браузерных прогона одновременно запрещены.
- `material.clone()` не копирует `onBeforeCompile`; новые hooks проверять и для warm-клона.
- В `tank.js` нет импорта `settings`; использовать `this.battle.app.settings`.
- Гость не делает `battle.netTick++`; возраст сетевого выстрела — по tick последнего снимка.
- `FX.clear()` уже вызывает `rail.clear()`; не обращаться к удалённым лампам после dispose.
- `steering-study` на Node требует `globalThis.window.performance`; без него Rapier падает в `Physics.addMap`. Валиден только прогон `-03`.
- Для pinned-эксперимента использовать `--game-revision <commit>`; иначе субагент/правка может изменить код посреди прогона.

## Ограничения проверки

Headless Chromium/Playwright, временный профиль, mock Pointer Lock, muted, fullscreen blocked, без системного ввода/окон; сеть только localhost/LocalTransport. SwiftShader FPS — не метрика. Не трогать `archive/`, `refs/`, `main`; соседняя лаборатория только read-only. Публикации нет.

## Быстрые команды

```powershell
node --test --test-concurrency=1 tools/qa/*.test.mjs
node tools/qa/audit-baseline.mjs --focus stage5 --label <новый-label>
node tools/qa/audit-baseline.mjs --focus cadence --label <новый-label>
python tools/qa/freeze-iteration.py <label> docs/plans/T-062/evidence/stage-5/<run>
python tools/qa/motion-view.py
```

## Исторические документы

`stage-4.md`, `implementation.md` и более старые записи содержат состояние до `e96c457`; не использовать их как актуальный статус. Актуальный статус — этот блок и `git log`. Контракт этапа 5 — [stage-5.md](stage-5.md); сравнение камеры/кадров — [галерея](evidence/stage-5/index.html).
