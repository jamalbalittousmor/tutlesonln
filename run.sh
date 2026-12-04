#!/bin/sh
# Запуск ремейка «Танки Онлайн 2011» (Linux / macOS). При первом запуске ставит PySide6, если его нет.
cd "$(dirname "$0")" || exit 1
PY=${PYTHON:-python3}
if ! "$PY" -c "import PySide6" >/dev/null 2>&1; then
  echo "Устанавливаю PySide6 (один раз, около 200 МБ)..."
  "$PY" -m pip install --user -r requirements.txt || { echo "Не удалось установить PySide6: python3 -m pip install -r requirements.txt"; exit 1; }
fi
exec "$PY" launcher.py "$@"
