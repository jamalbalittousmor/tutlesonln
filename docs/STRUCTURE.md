# Структура проекта ТО2011

Актуальный статический аудит после T-060: [T-061 — физика, сеть, рендер, ресурсы и UI/UX](reports/T-061.md). В нём разделены факты кода, гипотезы и предложения; запуски игры и тестов в этой фазе не выполнялись.

Следующая точка входа: [план T-062 и восстановление контекста](plans/T-062/README.md), [журнал headless-проверок](plans/T-062/testing.md). Запуски отдельно разрешены владельцем после статического аудита; рабочий код пока не меняется.

```
launcher.py, run.sh, Запуск (Windows).bat   запуск (локальный сервер + браузер)
game/                    сама игра (статический сайт, открывать через сервер)
  index.html             importmap: three → lib/three
  js/main.js             App: режимы menu/hangar/battle/loading, настройки, опыт (bindXp)
  js/core/               assets, audio, content (loadTuning), input, profile (опыт/звания), settings, util
  js/data/               stats.js (характеристики, звания RANKS + rankOf), stats2012.js
  js/game/               battle (бой, счёт, загрузка + loadTimes), tank (физика корпуса, applyRecoil/applyHitImpulse, PHYS),
                         weapons, bonuses, ctf, ai, nav, camera + cameraMotion, physics (Rapier)
  js/net/                transport → session → controller/BattleSync; protocol/snapshot — проверка данных,
                         resume — секреты вкладки, roomRules — сводка и местные наборы правил
  js/gfx/                renderer (композер/постобработка), effects (частицы, пул света 12), tankskin (материалы, PBR-режимы),
                         mapbuild, models, parser3ds, sky, tod, ssao, outline, hangar, texquality, thumbs
  js/ui/                 hud, hangar, play, settings, shell, windows, icons
  assets/                готовый контент: fx/, sounds/ (pack.json), tuning/ (JSON-тюнинг)
  orig/                  оригинальные ресурсы 2011 (manifest.json)
content/                 исходники и описания контента (см. content/README.md)
  manifest/              sounds.json, fx.json
  tuning/                physics.json (→ game/assets/tuning)
tools/
  build_content.py       сборка контента: sounds | fx | tuning | validate | --check
  import_assets.py       импорт ресурсов из архивов
  qa/smoke.mjs           автоматический прогон (headless Chromium)
docs/STRUCTURE.md        этот файл
```

## Правила
- Числа для баланса и тюнинга храните в `content/tuning/*.json` и читайте через `loadTuning(name, defaults)`, а не в коде.
- После правки content/ запускайте `python3 tools/build_content.py <раздел>`, затем `validate`.
- После правок кода запускайте итоговый `node tools/qa/smoke.mjs --root . --quick --minimum --chromium PATH`.
  Должно быть 0 ошибок. Повседневные прогоны — только минимальная графика; сетевую логику
  сначала проверяет `node --test tools/qa/network.test.mjs` без браузера.
