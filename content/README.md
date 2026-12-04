# content/

Исходные описания контента. Игра читает только готовый результат из `game/assets/`, а он уже лежит в сборке, так что пересобирать нужно только после правок.

- `manifest/sounds.json` — звуки: источник, `gain`, `loopFrom`, `at` → `game/assets/sounds/pack.json`
- `manifest/fx.json` — эффекты → `game/assets/fx/pack.json`
- `tuning/*.json` — тюнинг (сейчас `physics.json`) → `game/assets/tuning/`. Ключи, начинающиеся с `_`, — комментарии.

Команды:
```
python3 tools/build_content.py            # sounds + fx + tuning
python3 tools/build_content.py tuning
python3 tools/build_content.py validate   # только проверка, ничего не пишет
```
Источники с префиксом `to_nostalgia:` / `to_gui:` берутся из папки «Дополнительные ассеты (важно)», она в сборку не входит.
