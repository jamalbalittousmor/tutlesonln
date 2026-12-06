# tools/qa — автоматический прогон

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

Сценарий: меню → ангар (корпуса и пушки) → бои DM/CTF/TDM → стрельба → пресеты графики (draw calls, треугольники, время кадра, память) → Esc-меню → выход → повторный вход (проверка утечек).

Результат: `report.json`, `report.md`, скриншоты. Код выхода: 0 — всё хорошо, 1 — есть ошибки консоли/страницы/404, 2 — сбой самого прогона.

Draw calls считаются за целый кадр (`renderer.info.autoReset` выключается на время замера, потому что постобработка сбрасывает счётчик на каждом проходе).
