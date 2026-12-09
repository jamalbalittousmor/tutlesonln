# T-062 — точка продолжения (после сжатия контекста)

**Обновление после возобновления 2026-12-09:** этап4 ниже уже реализован и проверен — [контракт, результаты, риски](stage-4.md), [ход реализации](implementation.md#этап-4-точка-передачи-в-работе). 177/177 Node, реальные M0–M3, LocalTransport и GPU line-control сохранены в `evidence/stage-4/{final,network,line}`. Следующее направление — движение/камера/фреймтайм. Описанное ниже состояние каркаса — историческая точка до возобновления, не актуальное рабочее дерево; текущий git status проверять заново. Документы stage4/fx-colors уже вошли в `9a92ac4`.

**Дата: 2026-12-09.** Проект `C:\Games\LibreChat-Tooken-OneAI-v5\workspace\to2011-demo`, ветка `t062-lighting-research`. Публикации, слияния и push не было. Всё ниже — локальная разработка.

## Состояние git

| | |
|---|---|
| `aa67040` | этап 1: pickup, reload producer, направление солнца, пропуск nav |
| `942001b` | этап 2: базис осевых FX, единый linear→OutputPass, live skin |
| `389482c` | этап 3: specular краски, усиленный контакт, теневая фара |
| Рабочее дерево | **изменён `game/js/gfx/effects.js`** (+5 строк, подключение RailFX), **новые неотслеживаемые** `docs/plans/T-062/stage-4.md`, `docs/plans/T-062/evidence/stage-4/fx-colors.json`, `game/js/gfx/fxProfiles.js`, `game/js/gfx/railFX.js` |

Незакоммиченный код этапа 4 **не подключён к игре** и **не проверен**: прошёл только `node --check`. Не committing его вместе с документацией намеренно: следующий шаг — сначала `node --test`, затем подключение оружия и сетевых событий.

## Что уже принято и где доказательства

- **Этап 1** (`aa67040`): pickup lit/SSGI 4148 px (было 0), host/guest через LocalTransport 4148/7490 px; reload 0 невалидных снимков (было 130/150 и 82/360); тени off→on→off 0 изменённых px (было 301601); nav 437244→0 без ботов. Node 145/145. Evidence: `docs/plans/T-062/evidence/stage-1/`, [implementation.md](implementation.md).
- **Этап 2** (`942001b`): осевая полоса 96069/96069 каналов с двух сторон; 48 смесей с ошибкой ≤1/255; live/fresh skin 0 px; штатный M3 pack beam 3216/0/3216 px. Node 145/145. Evidence: `docs/plans/T-062/evidence/stage-2/`.
- **Этап 3** (`389482c`): specular .25 → −18.923/255 в косом ROI, production/A-B 0 px; контакт под мостом 1.806→5.783/255 при far=0; фара 512² с заслоном/стеной, гашение настройками/смертью, LocalTransport host/guest; цена 401→470 calls, GPU p50 4.016→4.839 мс. Node **146/146**, live-gfx **81/81**. Evidence: `docs/plans/T-062/evidence/stage-3/{final,network,live}/`, [галерея](evidence/stage-3/index.html), [stage-3.md](stage-3.md).

Полный список отклонённых прогонов и их причины — в [stage-3.md](stage-3.md) и [implementation.md](implementation.md). Их не перезапускать без новой причины.

## Этап 4: что уже лежит в рабочем дереве

Контракт — [stage-4.md](stage-4.md). Измеренные цвета — [evidence/stage-4/fx-colors.json](evidence/stage-4/fx-colors.json) (alpha-weighted linear RGB, нормализация по максимальному каналу; хеши PNG внутри).

- `game/js/gfx/fxProfiles.js` — таблицы `RAIL_CHARGE_RGB`, `RAIL_BEAM_RGB`, `TWINS_RGB` (M0–M3) и `fxMod()`. Числа совпадают с JSON. Это инженерные оттенки света, не канон 2011.
- `game/js/gfx/railFX.js` — `class RailFX` + `railEnvelope(age)` + `railShotKey(e)`:
  - `charge(weapon, dt)` — один набор charge-спрайтов на текущую зарядку, следует дулу, свет `2.6*smoothstep(u)*(1+.1*sin(2π*2.2*age))` из пула 12, `owner` = объект;
  - `stopCharge(weapon)` — убивает спрайты немедленно (**TODO: мягкое затухание 0.06 с ещё не сделано**);
  - `shot(event, age=0)` — дедупликация по `railShotKey` при `fxV===1`, legacy без дедупликации; полоса .8 с, ядро .42 с (только если age<.42), вспышка .16 с; запись сегмента в фиксированный пул 8;
  - `twinsLight(pos, mod, owner, intensity)` — цветной свет снаряда через существующий пул;
  - `update(dt)` стареет сегменты; `clear()` обнуляет всё.
- `game/js/gfx/effects.js` — только каркас: `this.rail = new RailFX(this); this.scene.userData.railFX = this;` в конструкторе, `this.rail.update(dt)` в `update`, `this.rail.clear()` в `clear`, `delete scene.userData.railFX` в `dispose`.

**Важно:** этих классов пока никто не вызывает. Старый код Рельсы (заряд + спираль) и старый сетевой `effect('shot')` не тронуты. Никакой свет вдоль сегмента ещё не нарисован.

## Следующие шаги этапа 4 (в этом порядке)

1. **Сначала прогнать существующие тесты** — `node --test --test-concurrency=1 tools/qa/*.test.mjs`. Ожидание 146/146; FX-фикстуры теперь создают RailFX (проверить, что не ломает dispose/clear). Только после зелёного — подключать.
2. **`game/js/game/weapons.js`, класс Railgun (строки ~172-261):**
   - в `frame(dt)` (или `step`) вызывать `this.b.fx.rail.charge(this, dt)` вместо инлайн-спавнов зарядки (строки 199-212, включая 14 орбитальных частиц и `Math.random`). Зарядка по-прежнему не потребляет боевой RNG; презентация не должна читать render root. Позиция — `worldMuzzle(0)`.
   - `reset()`/смерть/`stopLoops()` → `this.b.fx.rail.stopCharge(this)`.
   - в `shoot()` заменить блок «beam + spiral trail» (строки 240-259) на один `b.fx.rail.shot({...})`; убрать `Math.random` и орбитальные `proc:glow`. Оставить расчёт трассы/урона/`recoil`/звук/`networkShot`.
   - в `networkShot` или рядом добавить метаданные: `fxV:1`, `generation` (стабилен на spawn, например `t.spawnTime`), `shotSeq` (локальный монотонный счётчик выстрелов оружия), `tick` (`b.netTick`), `end` в мировых метрах. Host применяет презентатор локально тем же вызовом, что и гость, — иначе картинки разойдутся.
3. **`game/js/net/battleNet.js` (`effect`, ветка railgun/shoot ~293-322):** не дублировать ручные спрайты, вызывать общий презентатор `b.fx.rail.shot(event, age)`. `age = clamp((latestSnapshotTick − event.tick)/60, 0, .8)`; без снимка — 0. Дубликат/поздний пакет не перезапускают вспышку. Legacy-события без `fxV` продолжают работать без дедупликации.
4. **`game/js/net/protocol.js` (`validEvent`, case `'shot'`, строки ~139-141):** принять опциональные `fxV===1`, `generation` (строка/конечное число), `shotSeq` (int ≥0), `tick` (int ≥0), не ослабляя существующие проверки. Legacy остаётся валидным.
5. **Твинс, свет в полёте:** в `Twins.shoot()` и `battleNet` обновлять `b.fx.rail.twinsLight(p.pos, mod, p)` по позиции снаряда (owner = объект снаряда, чтобы свет переезжал); спрайт `fx/twins/mN/shot.png` не перекрашивать — цвет только у света. При попадании/истечении свет гаснет, пул не растёт.
6. **Свет вдоль сегмента Рельсы:** новый pass (предпочтительно `game/js/gfx/railLight.js`) по контракту stage-4: аналитический конечный сегмент, максимум 2 сегмента, 8 depth-проверок между X и Q, `s=clamp(dot(X−A,d)/dot(d,d))`, защита `A=B` от NaN, вклад ≤ шума контроля за непрозрачным заслоном. Подключение в `renderer.js` после сцены и до `OutputPass`, только при `gLit`, доступном G-buffer (`passes.geometry`) и `gDynLights !== false`. Без G-buffer/классики — спрайты и тайминг остаются, света нет. Скрытые комнаты не обещать.
7. **Тесты и стенд:** добавить в `tools/qa/effects.test.mjs` проверки презентатора без браузера (RNG не вызывается: подменить `Math.random` счётчиком; дедупликация; age≥.8 ничего не создаёт; A=B без NaN); новый focus в `audit-baseline.mjs` (например `stage4`) для реального выстрела M0–M3, раздельного скрытия полосы/света, ΔY′ у s=.05/.25/.5/.75/.95 на 5/45/500 м, заслона, квоты 2 и выключенного `gDynLights`; LocalTransport host/guest. Затем `python tools/qa/freeze-iteration.py <новый-label> docs/plans/T-062/evidence/stage-4/<run>` и отдельный docs/commit.

## Подводные камни, уже поймавшие нас (не повторять)

- `RawShaderMaterial` требует `precision highp float;` **до** добавленных uniform; иначе shader error и пустой readback (stage2-01).
- `advance()` синхронным блоком на много секунд переполняет volatile-очередь LocalTransport; между кадрами нужен `await new Promise(r=>setTimeout(r,0))` (`advanceNetwork`), транспорт не ослаблять.
- Финальный CAS (gSharpen) может изменить соседний с силуэтом пиксель на 1/255; допуск контроля 1/255, не 0. Identity-фактор кандидата должен быть точно 0.
- `audit-baseline` не перезаписывает существующий label; всегда новый суффикс. `light-evidence.py --raw` специально сверяет production с датированным до-production raw — после наших изменений он падает, для новых итераций использовать `freeze-iteration.py`.
- Не запускать два браузерных прогона одновременно: `t062-stage3-budget-01` из-за этого не использован для чисел. Порт/браузер конфликтуют.
- `material.clone()` не копирует `onBeforeCompile`; `warmShaders` копирует его вручную. Новые material hooks проверять и для warm-клона.
- В `tank.js` нет импорта `settings`; использовать `this.battle.app.settings` (уже поймано на lamp-production).
- Гость не делает `battle.netTick++`; для возраста события брать tick из последнего снимка, а не локальный счётчик.
- `FX.clear()` уже вызывает `rail.clear()`; при добавлении остановок источников следить, чтобы не обращаться к удалённым лампам после dispose.

## Ограничения проверки (не менять)

Headless Chromium/Playwright, временный профиль, mock Pointer Lock, muted, fullscreen blocked, без системного ввода/окон; сеть только localhost/LocalTransport. SwiftShader FPS — не метрика. Новых субагентов без поручения не запускать, публикации не делать. Не трогать `archive/`, `refs/`, `main`; соседняя лаборатория только read-only.

## Быстрые команды

```powershell
# синтаксис новых файлов
node --check game/js/gfx/fxProfiles.js; node --check game/js/gfx/railFX.js; node --check game/js/gfx/effects.js
# вся Node-регрессия
node --test --test-concurrency=1 tools/qa/*.test.mjs
# пример браузерного focus после подключения (label всегда новый)
node tools/qa/audit-baseline.mjs --focus stage4 --label t062-stage4-01
# сохранение зелёного прогона с inputs/PNG/hashes
python tools/qa/freeze-iteration.py t062-stage4-01 docs/plans/T-062/evidence/stage-4/run-01
```

## Текущий статус этапа 4

**Каркас презентатора лежит, но не подключён и не проверен.** Первое действие после сжатия: `node --test` на текущем дереве, затем шаг 2 из списка. До подключения не объявлять U-08/U-07 закрытыми.
