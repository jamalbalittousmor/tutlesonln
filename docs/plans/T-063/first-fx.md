# T-063 — первый bigExplosion и загрузка GPU

Статус: **first-use stall воспроизведён; конкретный upload/decode не доказан его
единственной причиной**, 2026-12-09. Ниже — анализ до интеграции. Поправка инженера касается только blend key заранее готовящегося дыма, не является обещанием устранить весь выброс.

- Исходное наблюдение: `qa/out/t061/t063-events-key/report.json`, первый
  `bigExplosion`, через ≈2 кадра интервал ≈133 мс; отдельно сообщён ≈267 мс в 1080p.
  Отсутствие linkProgram/HTTP само по себе не исключает декодирование/GPU upload.
- Реальный локальный сеанс, GTX, фиксированные seed/поза/High. Два одинаковых
  эффекта с одинаковыми входами и batch/blend mode. Не создавать вторую игру.
- Во время живой RAF-серии: интервалы callbacks, CPU вызовы update/render,
  события `bigExplosion`; без readPixels/toDataURL/gl.finish. Инструментировать
  `texImage2D`, `texSubImage2D`, `texStorage2D`, `generateMipmap`, `linkProgram`;
  связать GL texture handle с THREE texture и фактическими FX batch owners/URL.
  Время GL-вызова — CPU submission, не GPU duration. Snapshot/PNG только вне серии.
- Диагноз сначала на холодном первом и повторном эффектах. Затем A/B в отдельном
  чистом запуске: warm только sheets, чьи uploads совпали с первым эффектом,
  включая их точный blend mode. Early warm через `window.__qaEarlyFX=true`,
  установленный runner только у `t063firstfxwarm`.
- Отдельно проверить готовность/декодирование изображений, программ/HTTP и
  первичную загрузку текстур. Не считать корреляцию доказательством: warm-контроль
  должен убрать подтверждённые uploads и воспроизводимо изменить задержку.
- Browser только общий `t063-gpu.ps1`, localhost/mock/headless, без native input,
  звука и невидимой второй игры. 0 console/page/HTTP; source hashes и компактные
  события/сводки в evidence. При доказательстве — маленький patch текстом
  интегратору, без global RNG и без прогрева всей библиотеки.

## Наблюдение 1: холодный first-use

`qa/out/t061/t063-firstfx-cold1/report.json`, High GTX 760 800×450: первая
production bigExplosion, второй эффект replay фактических параметров всех spawn
(без замены Math.random), та же позиция/flash/decal transform. Первый третий
следующий RAF interval **99,9 мс**, второй максимум за 1,7 с **16,8 мс**.
Первый event CPU trigger 4,9 мс, max submit 6,8 мс; longtasks/linkProgram = 0.
Пять textures × storage/subImage/mipmap: proc smoke 128² normal, chunk 32² normal,
spark 32×8 additive; на следующем кадре tank smoke 160×128 normal, ещё кадр
позже smoky mark 32² normal. Последний upload предшествует провалу на один кадр.
Это корреляция, причинность проверяется узким warm-контролем.

В preload существует `pack:tank/smoke+` (AdditiveBlending=2), тогда как
bigExplosion создаёт `pack:tank/smoke` (NormalBlending=1). HTMLImage один и тот же,
THREE texture/batch отдельные. Mark задаёт новый Image.src в event, load приходит
на следующем кадре; явных decode/createImageBitmap вызовов production нет.
ResourceTiming первого прохода пуст при Image.src/load: буфер очистить до серии,
не трактовать отсутствие ResourceTiming как отсутствие запроса.

Первый warm A/B загружает **только два image-backed owners**: normal tank/smoke
и smoky/mark; `decode()` + renderer.initTexture + неблокирующий GPU fence **до**
живой серии. Procedural sheets остаются холодными. Так image/decode гипотеза
проверяется отдельно, без перемещения procedural RNG/прогрева библиотеки.

## Различающие контроли

- `t063-firstfx-warm-images1`: **только** smoke normal + mark decoded/uploaded
  заранее. В live осталось 3 procedural textures × storage/subImage/mipmap.
  Первый провал **83,3 мс**, повторный max 16,8 мс. Значит двух PNG недостаточно,
  декодирование только этих файлов не доказано причиной всего большого провала.
- `ready-cold1/ready-warm1`: в обеих руках заранее созданы/decoded ровно 5
  подтверждённых owners, только warm вызывает initTexture. Однако пустой видимый
  batch renderer посещает даже с instanceCount=0: cold загрузил 4 текстуры в RAF 0.
  Это **неразличающий для event upload** контроль; не считать его успехом фикса.
- `held-cold1/held-warm1`: те же 5 owners подготовлены одинаково в обеих руках,
  их batch.mesh невидим до event. Cold: все **15** storage/subImage/mipmap вызовов
  в event, но первые следующие интервалы ≤16,8 мс. Warm: 0 live uploads и те же
  ≤16,8 мс. Recipe двух рук побайтово совпадает, game snapshot одинаковый.
  Это отрицательный контроль против утверждения «сам GL upload этих sheets
  неизбежно создаёт 100-мс стоп». Подготовка источника/batch за 2 с достаточна
  в этом проходе даже без раннего initTexture; роль async canvas readiness,
  driver lazy work и иного first-use нужно отличать от явного GL CPU времени.

Обе руки готовят procedural textures в одинаковом порядке; общий headless runner задаёт начальный seed, сам опыт не подменяет/не перематывает Math.random между взрывами. Это QA-контроль одинаковых
входов, не предложение переместить PROC.smoke RNG из игрового event в production.
GL CPU durations первых пяти uploads суммарно <1 мс и не равны GPU latency.

## Итоговая атрибуция

**Первое использование FX воспроизводит отложенный провал без смерти/respawn,
но свести его к декодированию большого explosion atlas или времени GL upload
нельзя.** В исходной стендовой записи по жалобе владельца death1 имеет `+1/+2/+3` RAF gaps
16,5/16,7/**133,4 мс**, death2 16,6/16,7/16,7. Наш прямой вызов production
`FX.bigExplosion` даёт 16,7/16,7/**99,9 мс**, второй идентичный набор частиц
≤16,8 мс. Смерть/перемещение light из сцены не требуются для этого наблюдения.

`tank__explosion.png` (1020×1020), `tank__shockwave.png` (512×512) и лишняя
additive-версия `tank__smoke.png` (160×128) **уже имеют GL handle / gpuVersion=1
до серии**, upload в event отсутствует. Большой explosion atlas не является
новой GPU-загрузкой в момент нашего стопа.

| Реальная поздняя текстура / owner | Размер | Blend | Кадр относительно первого event | GL операции |
|---|---|---|---:|---|
| `proc:smoke` | 128×128 canvas | Normal=1 | 0 | storage → subImage → mipmap |
| `proc:chunk` | 32×32 canvas | Normal=1 | 0 | те же |
| `proc:spark+` | 32×8 canvas | Additive=2 | 0 | те же |
| `pack:tank/smoke` / `tank__smoke.png` | 160×128 HTMLImage | Normal=1 | +1 | те же |
| `_marks['smoky/mark']` / active decal map | 32×32 HTMLImage | Normal=1 | +2 | те же |

Связь строится через tracked `activeTexture/bindTexture` → GL handle →
`renderer.properties.get(texture).__webglTexture` → FX batch/material uniform
или decal map. Это actual owner, не вывод из похожего URL. Shared HTMLImage
может принадлежать двум THREE textures; storage/mipmap handle различает их.
В самом первом frozen QA source subImage перечисляет также shared-image owner
как кандидата; только Normal owner подтверждён его handle. Итоговый QA source
отдаёт приоритет handle и не приписывает additive повторный upload.

Во всех live-сериях `linkProgram=0`, GL CPU calls занимают доли миллисекунды,
longtask >50 мс отсутствует. Ни один из этих фактов не измеряет GPU pipeline
stall/ANGLE deferred image conversion/canvas raster либо command queue.
`HTMLImage.decode`/`createImageBitmap` production явно не вызывает; load image
не гарантирует, что внутренний декодер/driver уже сделал всю работу. Поэтому
отсутствие явных decode calls не является доказательством отсутствия decode.

`smoky/mark` задаёт новый Image.src после первого event, а не использует уже
созданный batch. В natural 1080 framebuffer trace зафиксирован новый resource
`/assets/fx/smoky__mark.png`, 10,6 мс; это дополнительная возможность отложенной
работы, но image-only warm не убирает провал. Утверждение «новых HTTP нет»
относится к исходной записи стенда и не переносится автоматически на
каждый прямой FX-вызов. Начальный ResourceTiming buffer мог быть заполнен
загрузкой игры, поэтому финальный стенд очищает его перед серией.

## A/B с одинаковыми входами

Финальные `t063-firstfx-final-cold1` и `t063-firstfx-final-warm1` используют
одинаковые game SHA-256, QA SHA-256 и **побайтово одинаковые 61 spawn recipes**.
Все five confirmed textures создаются/decoded одинаково в обеих руках, batch
невидим до event. Только warm отправляет их через `renderer.initTexture()` и
дожидается fence до live. Ни одной render-сцены для прогрева не создаётся.
Второй эффект — replay реально снятых параметров первого `bigExplosion`, включая
blends/production particle update, flash и прежний decal transform. Внешний RNG
не подменяется; в обеих руках procedural preparation потребляет RNG одинаково.

| Профиль | Первый эффект, max RAF за 1,7 с | Повторный эффект, max | Live GL storage/subImage/mipmap | Max CPU submit первого окна |
|---|---:|---:|---:|---:|
| Natural cold 800×450 | 99,9 мс | 16,8 мс | 15, event/+1/+2 | 6,8 мс |
| Image-only warm 800×450 | 83,3 мс | 16,8 мс | 9, только procedural | 6,1 мс |
| Matched source-ready cold 1920×1080 | 16,8 мс | 16,8 мс | 15, все в event | 7,0 мс |
| Matched source-ready warm 1920×1080 | 16,9 мс | 16,8 мс | 0 | 7,3 мс |

Natural/image-only game inputs одинаковы, но QA подготовка различается; сравнение
99,9→83,3 **не является** оценкой выигрыша в 16,6 мс по одной паре запусков.
Она доказывает лишь, что заранее выполненные обе PNG loads/decode/upload не
устраняют весь провал. Matched A/B прямо показывает: задание всех пяти uploads
в event не обязано давать большой RAF gap. Дополнительное раннее GPU upload
сверх ранней подготовки источников не показало измеримого преимущества в этой
паре. Точный источник большого natural first-use stall остаётся открытым.

Разведочный `t063-firstfx-1080-cold1` (без source preparation) воспроизвёл
**83,4 мс**, его второй эффект ≤16,8 мс; `1080-warm1` дал ≤16,9 мс. Но recipes
различаются из-за подготовки procedural smoke только в warm — эту пару **нельзя**
принимать как чистый фикс. Это причина введения финального matched контроля.
Сообщённые **267 мс не воспроизведены**, уменьшение по сравнению с ними не заявляется.

Финальный общий 12-секундный max: cold 33,3 мс вне окна первого эффекта,
warm 16,9 мс. Для обоих p50/p95/p99 RAF **16,7/16,8/16,8 мс**; это один проход,
а не доверительный интервал/замер пользовательского монитора. Фреймбуфер был
1920×1080 при browser viewport 800×450 и DPR 1: canvas CSS увеличен в той же
игре и восстановлен после теста. Это проверяет размер рендера, не оконный 1080p
путь/доставку кадра на физический дисплей.

## Минимальный доказанный patch для интегратора

Доказан **неверный blend у preload smoke**, а не гарантированный способ убрать
100/267-мс остановку. Сейчас `Battle.init` добавляет `tank/smoke` в общий Set,
`FX.preload(paths)` вызывает `sheet(path)` с additive=true (`effects.js:178–183`),
а `bigExplosion` требует `sheet(path,false)` (`effects.js:307`). Следовательно,
готовится не тот Batch и дополнительная GPU texture создаётся уже при эффекте.
Это можно исправить следующими **двумя строками** в Battle без новой библиотеки,
RNG/отрисовки или баллистики; здесь patch не применён:

```diff
--- a/game/js/game/battle.js
+++ b/game/js/game/battle.js
@@ before await this.fx.preload([...wfx])
+    wfx.delete('pack:tank/smoke');
+    if (this.fx.has('tank/smoke')) await this.fx.sheet('pack:tank/smoke', false).ready;
     await this.fx.preload([...wfx]).catch(() => {});
```

Это выравнивает readiness/preload с фактическим normal blending и исключает
избыточную additive ветку; не добавляет загрузку всего pack. Mark требует своего
API readiness (сейчас `markTex()` возвращает texture до load), а procedural smoke
при раннем создании расходует Math.random раньше. Ни массовый warm всех sheets,
ни перенос procedural RNG, ни render невидимого второго боя не предлагаются.
До появления различающего опыта **не обосновывается** production initTexture
пяти источников как фикс остановки; проверенный blend patch решает только
доказанную несогласованность. После интеграции его нужно отдельно повторить на
исходном death route пользователя и нескольких холодных запусках.

## Артефакты, воспроизведение и границы

Замороженные компактные отчёты с game/QA source ZIP, SHA-256 и recipes:

- [natural-cold/report.json](evidence/first-fx/natural-cold/report.json) —
  исходный first-use провал и actual GL owners.
- [images-warm/report.json](evidence/first-fx/images-warm/report.json) —
  PNG-only отрицательный контроль.
- [matched-cold/report.json](evidence/first-fx/matched-cold/report.json) и
  [matched-warm/report.json](evidence/first-fx/matched-warm/report.json) —
  одинаковые источники/recipes, разница только в раннем GPU upload.

Размер evidence **2,57 MiB** на момент заморозки: 4 отчёта, по 2 небольших ZIP
и inventory; без PNG, readbacks и гигантских поминутных traces. В raw сохранены
также неразличающие ready-проходы, held-контроль 800×450 и natural-1080 разведка;
они не дублируются в evidence. Финальный source SHA-256
`5d1f888f201ecaf02b681b675a634fe7b4e6a14df46078defa9f746b530cf419`.

```powershell
node --check tools/qa/t063-firstfx.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063firstfx --label <новая-cold-метка>
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063firstfxwarm --label <новая-warm-метка>
```

Текущий page module воспроизводит **matched source-ready 1920×1080**; экспорты
`start/run`, warm выбирает только runner через `window.__qaEarlyFX`. Для natural
и промежуточных опытов точные QA версии лежат в соответствующих ZIP/raw source;
не смешивать их с текущим matched контрактом. Game working tree менялось другими
исполнителями, но между финальными cold/warm **ни одного game hash различия**.

Все сохранённые прогоны: hardware GTX 760 / ANGLE D3D11, настоящий High, seed 6201,
localhost/mock/headless, одна page и одна игра; native input/звук отсутствуют.
В live frame loop нет readPixels/toDataURL/gl.finish — перехватчик проверяет
их отсутствие. GPU fence только до live в warm и без блокирующего ожидания;
прогрев не рендерит offscreen-сцену. Все `captureComplete/runtimeClean=true`,
errors/warnings/missing/requestFailures/harnessErrors пусты, browser/server закрыты.

## Повтор интегратора и исправление blend key

Повтор на закреплённом `afa41a5`: [без ранней GPU-загрузки](evidence/first-fx/integration-held-cold/report.json) и [с ней](evidence/first-fx/integration-held-warm/report.json). Рецепты всех 61 частицы совпали, игровой и QA код совпал, linkProgram=0 и никаких readback в тайминге. **15 → 0** поздних GL операций, а max в окне первого эффекта **16.8 → 16.8 мс**. Заставлять драйвер заранее заливать все текстуры сцены нет оснований.

Применено только подтверждённое исправление: `FX.preload(paths, normalBlendPaths)` сохраняет порядок запросов и готовит `pack:tank/smoke` в том же **NormalBlending**, который реально использует `bigExplosion`. Другие paths по умолчанию additive. Сами частицы, сила/длительность источников и процедурная генерация не переносились в загрузку.

| Natural, 1080 framebuffer | Поздние операции над normal smoke | Все storage/subImage/mipmap | Первое окно max / повторное, мс |
|---|---:|---:|---:|
| [До](evidence/first-fx/preload-before/report.json) | 3 | 15 | 83.3 / 16.8 |
| [После A](evidence/first-fx/preload-after-A/report.json) | 0 | 12 | 83.3 / 16.8 |
| [После B, ещё один профиль](evidence/first-fx/preload-after-B/report.json) | 0 | 12 | 100.1 / 16.8 |

Нужный GPU owner с версией 1 существует до эффекта в обеих финальных загрузках, ненужного `smoke+` нет. До/после после нормализации CRLF отличаются только `battle.js` и `effects.js`. У **естественных** запусков до и после численные recipes не совпали; у A/B двух повторов новой версии совпали. Поэтому не приписывать сдвиги кадров смене скорости физики или улучшению всех FX. Общий gameplay/cosmetic RNG остаётся D-012. Не обещаем устранения выброса 80–100 мс. Для повторения естественной фазы: `--focus t063firstfxnatural` (тот же 1080 framebuffer, без предварительного создания пяти диагностических owners).

Статус ограничений: не выполнен системный GPU/Chrome tracing, поэтому thread decode,
driver deferred raster/texture conversion и иных first-use work по отдельности
не разделены. Нет профиля реального 1080p окна, нескольких повторов natural
на холодном driver cache и полного death/respawn A/B с тем же эффектом. Явная
GL upload корреляция установлена, единственная причина stop не установлена;
production-правок, commits и изменений AIM/Shape этим заданием нет.
