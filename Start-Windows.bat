@echo off
chcp 65001 >nul
rem Запуск ремейка «Танки Онлайн 2011». При первом запуске ставит PySide6, если его нет.
cd /d "%~dp0"
set "PY=python"
set "PYW=pythonw"
where py >nul 2>nul && (set "PY=py -3" & set "PYW=pyw -3")
%PY% -c "import PySide6" >nul 2>nul
if errorlevel 1 (
  echo Устанавливаю PySide6 ^(один раз, около 200 МБ^)...
  %PY% -m pip install -r requirements.txt
  if errorlevel 1 (
    echo.
    echo Не удалось установить PySide6. Установите Python 3.9 или новее с python.org
    echo ^(при установке отметьте "Add python.exe to PATH"^) и запустите этот файл снова.
    pause
    exit /b 1
  )
)
start "" %PYW% launcher.py %*
if errorlevel 1 (
  %PY% launcher.py %*
  if errorlevel 1 pause
)
