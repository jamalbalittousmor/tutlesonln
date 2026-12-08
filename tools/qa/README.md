# tools/qa — автоматический прогон

**Живой фреймтайм:** [инструкция, готовый график и проверка FPS-лимитов](../../docs/plans/T-062/frame-cadence.md). `audit-baseline.mjs --focus cadence --label <новая-метка>` наблюдает штатный App.loop в бою; `frame-view.mjs <report.json> [after.json]` строит автономный HTML. `frame-recorder.js` можно использовать отдельно в DevTools для записи 1–30 с в своём бою.

**T-062: восстановить контекст без запуска игры** — `python tools/qa/light-evidence.py` (Python 3 + Pillow). Проверяет локальные отчёты, snapshot исходников и точные RGB-кадры. Команды повторения только нужного headless-сценария, модели света и численных стендов — в [журнале High](../../docs/plans/T-062/light-study.md), [источниках FX](../../docs/plans/T-062/rail-sources.md) и [фреймтайме/шасси](../../docs/plans/T-062/motion-pacing.md). Для этого исследования не нужен общий smoke или сетевой браузерный прогон.

```
npm i playwright            # один раз; браузер — системный chromium или playwright install chromium
node tools/qa/smoke.mjs --root . --quick --minimum --chromium PATH
node tools/qa/smoke.mjs --root . --out qa_out --maps all
```
Параметры: `--root` (корень сборки), `--out` (папка отчёта), `--maps N|all|id,id`, `--quick` (2 карты, пресеты classic/high), `--seconds`, `--chromium PATH`.

`--minimum` оставляет только минимальную графику и окно 800×450, включая загрузку меню и ангара.
Для повседневной приёмки демо используйте этот параметр. Зависимости можно брать из соседней
`to2011-agent` или указать `TO2011_QA_DEPS`; `playwright-core` тоже поддерживается.

Сеть и QoL: `node --test tools/qa/network.test.mjs tools/qa/input.test.mjs`, затем один комплексный прогон
`node tools/qa/network-browser.mjs default` с `CHROME_EXE`. Проверяются две карты, F5,
сохранение танка, выход хоста из боя, чат/CTF/расходники, ПКМ/СКМ/V/Esc и одиночный режим.
Результаты находятся в `qa/out/network-v3/`.
Для точечной приёмки управления и отмены загрузки карты: `node tools/qa/network-browser.mjs --controls-only`.
Для проверки опубликованной игры задайте `TO2011_QA_URL=https://jamalbalittousmor.github.io/tutlesonln/game/`.
Прогон использует отдельный профиль браузера с минимальной графикой; результаты сохраняются в `qa/out/network-v3-pages/`.

Оба браузерных сценария до создания страниц устанавливают общий `browserHarness.mjs` через
`context.addInitScript`. Заглушки `requestPointerLock`, `exitPointerLock` и `pointerLockElement`
работают только внутри DOM, отправляют асинхронный `pointerlockchange` и поддерживают промис
`input.requestLock()`. Нативный Pointer Lock API не вызывается; заглушки повторно устанавливаются
при перезагрузке и в дочерних фреймах. Все клики, движения мыши и клавиши отправляются DOM-событиями
внутри `page.evaluate`; переключение окна на передний план и системный ввод не используются.
Проверка F5 выполняет настоящую `page.reload()`, сохраняя путь восстановления сетевого игрока.
Проверки Esc/«Продолжить», потери захвата, blur, ПКМ/СКМ/V проходят через обработчики игры,
без прямого изменения состояния `__input`. Ошибки консоли, страницы и запросов, включая публичные
сетевые релеи, остаются ошибками отчёта; внешние релеи не блокируются, поскольку они нужны сетевому сценарию.
QA-данные задают версию хранилища `t058`, чтобы миграция не удаляла тестовые настройки и профиль.

### T-058: числовые стенды

```powershell
node --test tools/qa/chassis.test.mjs tools/qa/polish.test.mjs `
  tools/qa/effects.test.mjs tools/qa/network.test.mjs tools/qa/input.test.mjs
node tools/qa/chassis.mjs before --baseline   # один раз: трасса e00d4a6
node tools/qa/chassis.mjs after               # покой, стыки, выступы, мост 2042, уклон 20°
```

`gameModules.mjs` разрешает bare `three` из vendored-копии и отдаёт `orig/…` из локальной папки,
поэтому стендам не нужен HTTP-сервер. `chassis.mjs` печатает таблицу и падает, если смещение в покое
или на уклоне ≥1 см, подъём на выступах ≥15 см, |vy| ≥0,7 м/с, а разгон/разворот отличаются от
базовой трассы более чем на 5%. `--baseline` подменяет только `physicsStep/postStep` из коммита
`e00d4a6`, чтобы получить честное «до» без отдельного worktree. Повторная трасса сверяется по SHA-256.

Браузерная визуальная приёмка (одна страница, фиксированная камера, без системного ввода):

```powershell
$env:CHROME_EXE='C:\Program Files\Google\Chrome\Application\chrome.exe'
node tools/qa/polish-browser.mjs --baseline   # снимки e00d4a6 через git show
node tools/qa/polish-browser.mjs              # проверки T-058 и снимки «после»
```

Сравниваются `qa/out/t058/shadow-stage-*.png`, `tank-shadow-*.png`, `alpha-props-*.png`;
числа draw calls/текселя/загрузок пишутся в `browser-after.json`. FPS SwiftShader там не измеряется.
`polish-browser.mjs` не заменяет ручную проверку настоящего pointer lock.

Отдельные числовые стенды графики:

```powershell
node tools/qa/shadow-probe.mjs   # 145 вариантов одной карты 2048: край, RMS, контакт, acne
node tools/qa/alpha-probe.mjs    # нулевые/встречные нормали 3DS и белая кайма PNG
```

`alpha-probe` поднимает собственный http-сервер и браузер, ничего в игре не меняет;
исходный baseline получается удалением production-ремонта нормалей только в отдаваемом
модуле. `shadow-probe` меняет только runtime-параметры света. Оба отчёта — в `qa/out/t058/`.
Время загрузки карты после cutout-подготовки измеряется smoke-прогоном; FPS SwiftShader
для сравнения производительности не используется.

Проверка без запуска браузера: `node --check tools/qa/browserHarness.mjs`,
`node --check tools/qa/network-browser.mjs`, `node --check tools/qa/smoke.mjs`.
Фактический захват/освобождение курсора ОС проверяется отдельно вручную; автоматические сценарии
проверяют только DOM-контракт и реакцию игры. Синтетические события не дают доверенный user gesture,
поэтому системный pointer lock, полноэкранный режим и политики автозапуска аудио ими не проверяются.

Сценарий: меню → ангар (корпуса и пушки) → бои DM/CTF/TDM → стрельба → пресеты графики (draw calls, треугольники, время кадра, память) → Esc-меню → выход → повторный вход (проверка утечек).

Результат: `report.json`, `report.md`, скриншоты. Код выхода: 0 — всё хорошо, 1 — есть ошибки консоли/страницы/404, 2 — сбой самого прогона.

Draw calls считаются за целый кадр (`renderer.info.autoReset` выключается на время замера, потому что постобработка сбрасывает счётчик на каждом проходе).
