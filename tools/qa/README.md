# tools/qa — автоматический прогон

```
npm i playwright            # один раз; браузер — системный chromium или playwright install chromium
node tools/qa/smoke.mjs --root . --out qa_out --quick
node tools/qa/smoke.mjs --root . --out qa_out --maps all
```
Параметры: `--root` (корень сборки), `--out` (папка отчёта), `--maps N|all|id,id`, `--quick` (2 карты, пресеты classic/high), `--seconds`, `--chromium PATH`.

Сценарий: меню → ангар (корпуса и пушки) → бои DM/CTF/TDM → стрельба → пресеты графики (draw calls, треугольники, время кадра, память) → Esc-меню → выход → повторный вход (проверка утечек).

Результат: `report.json`, `report.md`, скриншоты. Код выхода: 0 — всё хорошо, 1 — есть ошибки консоли/страницы/404, 2 — сбой самого прогона.

Draw calls считаются за целый кадр (`renderer.info.autoReset` выключается на время замера, потому что постобработка сбрасывает счётчик на каждом проходе).
