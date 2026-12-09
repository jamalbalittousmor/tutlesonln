#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Лаунчер фанатского ремейка «Танки Онлайн» образца 2011–2012 года.

Игра открывается в собственном окне на движке Chromium (Qt WebEngine из PySide6).
Локальный сервер не нужен: файлы из папки game/ отдаются окну напрямую через
собственную схему адресов tanki://game/…

    python launcher.py                  обычный запуск
    python launcher.py --import ПУТЬ    импортировать ресурсы из архива (.zip) или папки и запустить
    python launcher.py --reimport       повторить импорт (архив будет найден автоматически)
    python launcher.py --fullscreen     запуск сразу на весь экран
    python launcher.py --software       программная отрисовка (если драйвер видеокарты сбоит)
    python launcher.py --uncapped       запросить вывод без VSync в этом запуске
    python launcher.py --check          самопроверка: загрузить игру и короткий бой, вывести отчёт

В игре: F11 — полный экран, F12 — инструменты разработчика (для отчётов об ошибках),
Ctrl+Shift+R — перезагрузить игру, Ctrl+Q — выход.
"""
import argparse
import json
import mimetypes
import os
import re
import shutil
import sys
import time
import zipfile

APP_NAME = 'Танки Онлайн 2011 — ремейк'
APP_ID = 'tanki2011'
LAUNCHER_VERSION = '3.0'
ROOT = os.path.dirname(os.path.abspath(__file__))
GAME_DIR = os.path.join(ROOT, 'game')
ORIG_DIR = os.path.join(GAME_DIR, 'orig')
IMPORTER = os.path.join(ROOT, 'tools', 'import_assets.py')
SCHEME = b'tanki'
START_URL = 'tanki://game/index.html'
MIN_QT = (6, 6)


# ----------------------------------------------------------------------------
# PySide6 present?
# ----------------------------------------------------------------------------
def _fail_no_qt(err):
    msg = ('Для запуска нужен PySide6 (Qt WebEngine).\n\n'
           'Установите зависимости командой:\n'
           '    %s -m pip install -r requirements.txt\n\n'
           'Ошибка: %s' % (os.path.basename(sys.executable) or 'python', err))
    print(msg, file=sys.stderr)
    try:  # показать окно, если лаунчер запущен двойным щелчком
        import tkinter
        from tkinter import messagebox
        r = tkinter.Tk()
        r.withdraw()
        messagebox.showerror(APP_NAME, msg)
        r.destroy()
    except Exception:
        pass
    sys.exit(1)


try:
    import PySide6
    from PySide6.QtCore import (QBuffer, QByteArray, QCoreApplication, QEvent, QFile, QIODevice, QObject, QProcess,
                                QProcessEnvironment, QSettings, QStandardPaths, Qt, QTimer, QUrl)
    from PySide6.QtGui import QColor, QDesktopServices, QIcon, QKeySequence, QShortcut, QSurfaceFormat
    from PySide6.QtWidgets import (QApplication, QDialog, QFileDialog, QHBoxLayout, QLabel, QMainWindow,
                                   QMessageBox, QPlainTextEdit, QProgressBar, QPushButton, QVBoxLayout)
    from PySide6.QtWebEngineCore import (QWebEnginePage, QWebEngineProfile, QWebEngineScript,
                                         QWebEngineSettings, QWebEngineUrlRequestJob, QWebEngineUrlScheme,
                                         QWebEngineUrlSchemeHandler)
    from PySide6.QtWebEngineWidgets import QWebEngineView
except ImportError as _e:  # pragma: no cover
    _fail_no_qt(_e)

try:
    from PySide6.QtWebEngineCore import QWebEnginePermission  # Qt 6.8+
except ImportError:
    QWebEnginePermission = None

QT_VERSION = tuple(int(x) for x in re.findall(r'\d+', PySide6.__version__)[:2])

MIME = {
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.xml': 'application/xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.bmp': 'image/bmp',
    '.wasm': 'application/wasm', '.3ds': 'application/octet-stream', '.bin': 'application/octet-stream',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
    '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
    '.flac': 'audio/flac', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.aac': 'audio/aac',
}
SOUND_EXTS = ('.ogg', '.mp3', '.wav', '.m4a', '.flac', '.opus', '.webm', '.aac')


# ----------------------------------------------------------------------------
# helpers: user data, assets state, archive search
# ----------------------------------------------------------------------------
def user_data_dir(override=None):
    """Сохранения (прогресс, настройки) лежат рядом с игрой в userdata/, если папка доступна для записи,
    иначе — в профиле пользователя (AppData / ~/.local/share). Можно указать свою папку ключом --data-dir."""
    local = os.path.abspath(override) if override else os.path.join(ROOT, 'userdata')
    try:
        os.makedirs(local, exist_ok=True)
        probe = os.path.join(local, '.write_test')
        with open(probe, 'w') as fh:
            fh.write('ok')
        os.remove(probe)
        return local
    except OSError:
        base = QStandardPaths.writableLocation(QStandardPaths.StandardLocation.AppDataLocation) or os.path.expanduser('~')
        path = os.path.join(base, APP_ID)
        os.makedirs(path, exist_ok=True)
        return path


def importer_version():
    try:
        with open(IMPORTER, encoding='utf-8') as fh:
            m = re.search(r'^IMPORTER_VERSION\s*=\s*(\d+)', fh.read(), re.M)
        return int(m.group(1)) if m else 0
    except OSError:
        return 0


def assets_state():
    """(есть ли ресурсы, версия импортёра, которой они сделаны, краткая сводка)"""
    try:
        with open(os.path.join(ORIG_DIR, 'manifest.json'), encoding='utf-8') as fh:
            man = json.load(fh)
        maps = sum(1 for m in man.get('maps', []) if m.get('ok'))
        return True, int(man.get('version', 0)), '%d карт, %d корпусов, %d пушек' % (
            maps, len(man.get('hulls', [])), len(man.get('turrets', [])))
    except (OSError, ValueError):
        return False, 0, ''


def zip_has_ttt(path):
    """Быстрая проверка по оглавлению ZIP: есть ли внутри TanksTestingTool (config.xml + data/tanks + library)."""
    try:
        with zipfile.ZipFile(path) as z:
            names = [n.replace('\\', '/').lower() for n in z.namelist()]
    except (OSError, zipfile.BadZipFile, ValueError):
        return False
    bases = set(n[:-len('config.xml')] for n in names if n.endswith('config.xml'))
    if not bases:
        return False
    for b in bases:
        if any(n.startswith(b + 'data/tanks/') for n in names) and any(n.startswith(b + 'library/') for n in names):
            return True
    return False


def dir_has_ttt(path, depth=4, budget=None):
    """Есть ли в папке (до depth уровней вглубь) TanksTestingTool."""
    budget = budget if budget is not None else [3000]
    try:
        entries = os.listdir(path)
    except OSError:
        return False
    low = {e.lower(): e for e in entries}
    if 'config.xml' in low and os.path.isdir(os.path.join(path, 'data', 'tanks')) and 'library' in low:
        return True
    if depth <= 0:
        return False
    for e in entries:
        if e.startswith('.') or e.lower() in ('node_modules', 'windows', 'program files', 'appdata', 'orig'):
            continue
        p = os.path.join(path, e)
        if not os.path.isdir(p):
            continue
        budget[0] -= 1
        if budget[0] <= 0:
            return False
        if dir_has_ttt(p, depth - 1, budget):
            return True
    return False


def is_valid_source(path):
    if os.path.isdir(path):
        return dir_has_ttt(path, depth=5)
    return os.path.isfile(path) and zipfile.is_zipfile(path) and zip_has_ttt(path)


def find_archives():
    """Ищет архив с ресурсами рядом с игрой, в «Загрузках», на рабочем столе и в «Документах»."""
    places = [ROOT, os.path.dirname(ROOT), os.getcwd()]
    for loc in (QStandardPaths.StandardLocation.DownloadLocation, QStandardPaths.StandardLocation.DesktopLocation,
                QStandardPaths.StandardLocation.DocumentsLocation):
        places += QStandardPaths.standardLocations(loc)
    home = os.path.expanduser('~')
    places += [os.path.join(home, d) for d in ('Downloads', 'Загрузки', 'Desktop', 'Рабочий стол')]
    seen, found = set(), []
    for place in places:
        place = os.path.abspath(place)
        if place in seen or not os.path.isdir(place):
            continue
        seen.add(place)
        try:
            entries = os.listdir(place)
        except OSError:
            continue
        for e in entries:
            p = os.path.join(place, e)
            if os.path.abspath(p) in (GAME_DIR, ROOT):
                continue
            try:
                if e.lower().endswith('.zip') and os.path.isfile(p) and os.path.getsize(p) > 20 * 1024 * 1024:
                    if zip_has_ttt(p):
                        found.append(p)
                elif os.path.isdir(p) and not e.startswith('.') and dir_has_ttt(p, depth=3, budget=[400]):
                    found.append(p)
            except OSError:
                pass
    uniq = []
    for p in found:
        if p not in uniq:
            uniq.append(p)
    # самые конкретные варианты: сначала ZIP, папку-«родителя» другой найденной папки не предлагаем
    uniq = [p for p in uniq if not any(q != p and q.startswith(p.rstrip(os.sep) + os.sep) for q in uniq if os.path.isdir(q))]
    uniq.sort(key=lambda p: (os.path.isdir(p), -os.path.getmtime(p)))
    return uniq


# ----------------------------------------------------------------------------
# tanki://game/...  →  файлы папки game/
# ----------------------------------------------------------------------------
class GameSchemeHandler(QWebEngineUrlSchemeHandler):
    def __init__(self, root, parent=None):
        super().__init__(parent)
        self.root = os.path.realpath(root)

    def requestStarted(self, job):
        url = job.requestUrl()
        method = bytes(job.requestMethod()).upper()
        if method not in (b'GET', b'HEAD'):
            job.fail(QWebEngineUrlRequestJob.Error.RequestDenied)
            return
        if url.host() != 'game':
            job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
            return
        rel = url.path(QUrl.ComponentFormattingOption.FullyDecoded).lstrip('/') or 'index.html'
        full = os.path.realpath(os.path.join(self.root, rel))
        if full != self.root and not full.startswith(self.root + os.sep):
            job.fail(QWebEngineUrlRequestJob.Error.RequestDenied)
            return
        if os.path.isdir(full):
            full = os.path.join(full, 'index.html')
        if rel == 'sounds/index.json' and not os.path.isfile(full):
            self.reply_bytes(job, 'application/json; charset=utf-8', json.dumps(self.sound_list(), ensure_ascii=False).encode('utf-8'))
            return
        if not os.path.isfile(full):
            job.fail(QWebEngineUrlRequestJob.Error.UrlNotFound)
            return
        ext = os.path.splitext(full)[1].lower()
        mime = MIME.get(ext) or mimetypes.guess_type(full)[0] or 'application/octet-stream'
        f = QFile(full, job)  # живёт, пока жив запрос
        if not f.open(QIODevice.OpenModeFlag.ReadOnly):
            job.fail(QWebEngineUrlRequestJob.Error.RequestFailed)
            return
        job.reply(QByteArray(mime.encode('ascii')), f)

    # список ваших звуков в game/sounds (игра сама сопоставляет имена файлов со звуками, см. game/sounds/README.txt)
    def sound_list(self):
        base = os.path.join(self.root, 'sounds')
        out = []
        for dirpath, _dirs, files in os.walk(base):
            for fn in files:
                if fn.lower().endswith(SOUND_EXTS):
                    out.append(os.path.relpath(os.path.join(dirpath, fn), base).replace(os.sep, '/'))
        return {'files': sorted(out)}

    def reply_bytes(self, job, mime, data):
        buf = QBuffer(job)
        buf.setData(QByteArray(data))
        buf.open(QIODevice.OpenModeFlag.ReadOnly)
        job.reply(QByteArray(mime.encode('ascii')), buf)


def register_scheme():
    s = QWebEngineUrlScheme(SCHEME)
    s.setSyntax(QWebEngineUrlScheme.Syntax.Host)
    flags = QWebEngineUrlScheme.Flag.SecureScheme | QWebEngineUrlScheme.Flag.CorsEnabled
    for name in ('FetchApiAllowed', 'ContentSecurityPolicyIgnored'):
        if hasattr(QWebEngineUrlScheme.Flag, name):
            flags |= getattr(QWebEngineUrlScheme.Flag, name)
    s.setFlags(flags)
    QWebEngineUrlScheme.registerScheme(s)


# ----------------------------------------------------------------------------
# page / window
# ----------------------------------------------------------------------------
class GamePage(QWebEnginePage):
    def __init__(self, profile, parent, launcher):
        super().__init__(profile, parent)
        self.launcher = launcher

    def javaScriptConsoleMessage(self, level, message, line, source):
        names = {QWebEnginePage.JavaScriptConsoleMessageLevel.InfoMessageLevel: 'info',
                 QWebEnginePage.JavaScriptConsoleMessageLevel.WarningMessageLevel: 'warn',
                 QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel: 'ERROR'}
        src = source.rsplit('/', 1)[-1] if source else ''
        self.launcher.log('[js %s] %s%s' % (names.get(level, '?'), message, (' (%s:%d)' % (src, line)) if src else ''))

    def acceptNavigationRequest(self, url, nav_type, is_main_frame):
        scheme = url.scheme()
        if scheme == SCHEME.decode():
            if url.host() == 'launcher':  # команды из игры: tanki://launcher/import
                QTimer.singleShot(0, lambda: self.launcher.command(url.path().strip('/')))
                return False
            return True
        if scheme in ('data', 'blob', 'about'):
            return True
        if scheme in ('http', 'https', 'mailto'):
            QDesktopServices.openUrl(url)  # внешние ссылки — в обычный браузер
        return False

    def createWindow(self, _type):
        # target=_blank: открыть адрес во внешнем браузере
        tmp = QWebEnginePage(self.profile(), self)
        tmp.urlChanged.connect(lambda u: (QDesktopServices.openUrl(u) if u.scheme() in ('http', 'https') else None,
                                          tmp.deleteLater()))
        return tmp


class MainWindow(QMainWindow):
    def __init__(self, launcher, profile):
        super().__init__()
        self.launcher = launcher
        self.setWindowTitle(APP_NAME)
        self.setMinimumSize(960, 600)
        self.view = QWebEngineView(self)
        self.page = GamePage(profile, self.view, launcher)
        self.page.setBackgroundColor(QColor('#11150d'))
        self.view.setPage(self.page)
        self.view.setContextMenuPolicy(Qt.ContextMenuPolicy.NoContextMenu)
        self.setCentralWidget(self.view)
        self.devtools = None
        self.was_maximized = False

        st = self.page.settings()
        A = QWebEngineSettings.WebAttribute
        for name, val in (('WebGLEnabled', True), ('Accelerated2dCanvasEnabled', True), ('LocalStorageEnabled', True),
                          ('FullScreenSupportEnabled', True), ('PlaybackRequiresUserGesture', False),
                          ('ShowScrollBars', False), ('ScrollAnimatorEnabled', False), ('FocusOnNavigationEnabled', True),
                          ('JavascriptCanOpenWindows', False), ('PdfViewerEnabled', False), ('PluginsEnabled', False),
                          ('AllowWindowActivationFromJavaScript', True), ('ErrorPageEnabled', True)):
            if hasattr(A, name):
                st.setAttribute(getattr(A, name), val)

        self.page.fullScreenRequested.connect(self.on_fullscreen_request)
        self.page.windowCloseRequested.connect(self.close)
        self.page.renderProcessTerminated.connect(self.on_render_crash)
        self.page.loadFinished.connect(self.on_load_finished)
        if QWebEnginePermission is not None and hasattr(self.page, 'permissionRequested'):
            self.page.permissionRequested.connect(self.on_permission)
        else:
            self.page.featurePermissionRequested.connect(self.on_feature_permission)

        # F11/F12 срабатывают раньше страницы (в любом состоянии игры) и в окне инструментов разработчика
        self.shortcuts = []
        for seq, fn in (('F11', self.toggle_fullscreen), ('F12', self.toggle_devtools),
                        ('Ctrl+Shift+R', self.reload), ('Ctrl+Q', self.close)):
            sc = QShortcut(QKeySequence(seq), self)
            sc.setContext(Qt.ShortcutContext.ApplicationShortcut)
            sc.setAutoRepeat(False)
            sc.activated.connect(fn)
            self.shortcuts.append(sc)

        icon = os.path.join(ORIG_DIR, 'ui', 'logo.png')
        if os.path.isfile(icon):
            self.setWindowIcon(QIcon(icon))

    # -- permissions: захват курсора (управление башней мышью) разрешаем, остальное — нет
    def on_permission(self, perm):
        if perm.permissionType() == QWebEnginePermission.PermissionType.MouseLock:
            perm.grant()
        else:
            perm.deny()

    def on_feature_permission(self, origin, feature):
        ok = feature == QWebEnginePage.Feature.MouseLock
        P = QWebEnginePage.PermissionPolicy
        self.page.setFeaturePermission(origin, feature, P.PermissionGrantedByUser if ok else P.PermissionDeniedByUser)

    # -- fullscreen
    def on_fullscreen_request(self, req):
        req.accept()
        if req.toggleOn():
            self.enter_fullscreen()
        else:
            self.leave_fullscreen(sync_page=False)

    def enter_fullscreen(self):
        if not self.isFullScreen():
            self.was_maximized = self.isMaximized()
            self.showFullScreen()

    def leave_fullscreen(self, sync_page=True):
        if sync_page:
            self.page.triggerAction(QWebEnginePage.WebAction.ExitFullScreen)
        if self.isFullScreen():
            if self.was_maximized:
                self.showMaximized()
            else:
                self.showNormal()

    def toggle_fullscreen(self):
        if self.isFullScreen():
            self.leave_fullscreen()
        else:
            self.enter_fullscreen()

    def toggle_devtools(self):
        if self.devtools is None:
            self.devtools = QWebEngineView()
            self.devtools.setWindowTitle('Инструменты разработчика — ' + APP_NAME)
            self.devtools.resize(1100, 720)
            self.page.setDevToolsPage(self.devtools.page())
        if self.devtools.isVisible():
            self.devtools.hide()
        else:
            self.devtools.show()
            self.devtools.raise_()

    def reload(self):
        self.page.triggerAction(QWebEnginePage.WebAction.ReloadAndBypassCache)

    def on_load_finished(self, ok):
        if not ok:
            self.launcher.log('Не удалось загрузить ' + self.page.url().toString())
        self.view.setFocus()

    def on_render_crash(self, status, code):
        if self.launcher.closing:
            return
        self.launcher.log('Процесс отрисовки завершился: status=%s code=%s' % (status, code))
        if self.launcher.args.check:
            self.launcher.finish_check(False, 'render process terminated (%s)' % code)
            return
        r = QMessageBox.critical(self, APP_NAME, 'Процесс игры аварийно завершился (код %s).\n'
                                 'Чаще всего это сбой драйвера видеокарты. Перезапустить игру?\n\n'
                                 'Если сбой повторяется, запустите лаунчер с ключом --software.' % code,
                                 QMessageBox.StandardButton.Retry | QMessageBox.StandardButton.Close)
        if r == QMessageBox.StandardButton.Retry:
            self.page.load(QUrl(START_URL))
        else:
            self.close()

    def closeEvent(self, ev):
        self.launcher.closing = True
        self.launcher.save_geometry(self)
        if self.devtools is not None:
            self.devtools.close()
        super().closeEvent(ev)


# ----------------------------------------------------------------------------
# import dialog (tools/import_assets.py в отдельном процессе)
# ----------------------------------------------------------------------------
class ImportDialog(QDialog):
    def __init__(self, source, parent=None):
        super().__init__(parent)
        self.setWindowTitle('Импорт ресурсов — ' + APP_NAME)
        self.setModal(True)
        self.resize(620, 200)
        self.source = source
        self.ok = False
        self.buf = ''
        self.tail = []

        lay = QVBoxLayout(self)
        head = QLabel('<b>Импорт оригинальных ресурсов</b><br><span style="color:#666">%s</span>' % (
            source.replace('&', '&amp;').replace('<', '&lt;')))
        head.setWordWrap(True)
        self.status = QLabel('Запуск…')
        self.bar = QProgressBar()
        self.bar.setRange(0, 100)
        self.logw = QPlainTextEdit()
        self.logw.setReadOnly(True)
        self.logw.setMaximumBlockCount(4000)
        self.logw.hide()
        row = QHBoxLayout()
        self.more = QPushButton('Подробнее')
        self.more.setCheckable(True)
        self.more.toggled.connect(self.toggle_log)
        self.btn = QPushButton('Отмена')
        self.btn.clicked.connect(self.on_button)
        row.addWidget(self.more)
        row.addStretch(1)
        row.addWidget(self.btn)
        for w in (head, self.status, self.bar, self.logw):
            lay.addWidget(w)
        lay.addLayout(row)

        self.proc = QProcess(self)
        env = QProcessEnvironment.systemEnvironment()
        env.insert('PYTHONIOENCODING', 'utf-8')
        env.insert('PYTHONUTF8', '1')
        env.insert('PYTHONUNBUFFERED', '1')
        self.proc.setProcessEnvironment(env)
        self.proc.setProcessChannelMode(QProcess.ProcessChannelMode.MergedChannels)
        self.proc.readyReadStandardOutput.connect(self.on_output)
        self.proc.finished.connect(self.on_finished)
        self.proc.errorOccurred.connect(self.on_error)
        self.proc.setWorkingDirectory(ROOT)
        self.proc.setProgram(sys.executable)
        self.proc.setArguments(['-u', IMPORTER, source, '--out', ORIG_DIR])
        QTimer.singleShot(0, self.proc.start)

    def toggle_log(self, on):
        self.logw.setVisible(on)
        self.resize(self.width(), 520 if on else 200)

    def on_output(self):
        self.buf += bytes(self.proc.readAllStandardOutput()).decode('utf-8', 'replace')
        while '\n' in self.buf:
            line, self.buf = self.buf.split('\n', 1)
            line = line.rstrip('\r')
            m = re.match(r'PROGRESS (\d+) (.*)$', line)
            if m:
                self.bar.setValue(int(m.group(1)))
                self.status.setText(m.group(2))
            self.logw.appendPlainText(line)
            self.tail = (self.tail + [line])[-12:]

    def on_finished(self, code, status):
        self.on_output()
        good = status == QProcess.ExitStatus.NormalExit and code == 0 and assets_state()[0]
        self.ok = bool(good)
        if good:
            self.bar.setValue(100)
            self.btn.setText('Играть')
            QTimer.singleShot(900, self.accept)
        else:
            self.status.setText('<span style="color:#b00">Импорт не удался</span>')
            self.more.setChecked(True)
            self.btn.setText('Закрыть')
            _clean_tmp()

    def on_error(self, err):
        if err == QProcess.ProcessError.FailedToStart:
            self.status.setText('Не удалось запустить импорт: %s' % self.proc.errorString())
            self.btn.setText('Закрыть')

    def on_button(self):
        if self.proc.state() != QProcess.ProcessState.NotRunning:
            self.proc.kill()
            self.proc.waitForFinished(3000)
            _clean_tmp()
            self.reject()
        elif self.ok:
            self.accept()
        else:
            self.reject()

    def reject(self):
        if self.proc.state() != QProcess.ProcessState.NotRunning:
            self.proc.kill()
            self.proc.waitForFinished(3000)
            _clean_tmp()
        super().reject()


def _clean_tmp():
    shutil.rmtree(ORIG_DIR + '.tmp', ignore_errors=True)


# ----------------------------------------------------------------------------
# launcher
# ----------------------------------------------------------------------------
class Launcher(QObject):
    def __init__(self, app, args):
        super().__init__(app)
        self.app = app
        self.args = args
        self.closing = False
        self.win = None
        self.data_dir = user_data_dir(args.data_dir)
        self.log_fh = open(os.path.join(self.data_dir, 'launcher.log'), 'w', encoding='utf-8')
        self.settings = QSettings(os.path.join(self.data_dir, 'launcher.ini'), QSettings.Format.IniFormat)
        self.log('%s, лаунчер %s, PySide6 %s, Python %s' % (APP_NAME, LAUNCHER_VERSION, PySide6.__version__,
                                                           sys.version.split()[0]))
        self.check_t0 = time.time()
        self.check_report = {}

    def log(self, text):
        line = time.strftime('%H:%M:%S ') + text
        try:
            self.log_fh.write(line + '\n')
            self.log_fh.flush()
        except (OSError, ValueError):
            pass
        if self.args.check or self.args.verbose:
            print(line, flush=True)

    # -- assets
    def pick_source(self, parent, intro):
        """Диалог выбора архива. Возвращает путь или None."""
        found = find_archives()
        while True:
            box = QMessageBox(parent)
            box.setWindowTitle(APP_NAME)
            box.setIcon(QMessageBox.Icon.Information)
            text = intro + '\n\n'
            if found:
                text += 'Найден архив с ресурсами:\n%s\n\nИмпортировать его? Это займёт около минуты.' % found[0]
            else:
                text += ('Укажите ZIP-архив с ресурсами (тот, где есть папка 04_TanksTestingTool) '
                         'или уже распакованную папку.')
            box.setText(text)
            b_use = box.addButton('Импортировать', QMessageBox.ButtonRole.AcceptRole) if found else None
            b_zip = box.addButton('Выбрать архив…' if not found else 'Другой архив…', QMessageBox.ButtonRole.ActionRole)
            b_dir = box.addButton('Выбрать папку…', QMessageBox.ButtonRole.ActionRole)
            b_no = box.addButton('Отмена', QMessageBox.ButtonRole.RejectRole)
            box.setDefaultButton(b_use or b_zip)
            box.exec()
            c = box.clickedButton()
            if c is b_no or c is None:
                return None
            if c is b_use:
                return found[0]
            start = os.path.dirname(found[0]) if found else os.path.expanduser('~')
            if c is b_zip:
                path, _ = QFileDialog.getOpenFileName(parent, 'Архив с ресурсами Танков Онлайн', start,
                                                      'ZIP-архив (*.zip);;Все файлы (*)')
            else:
                path = QFileDialog.getExistingDirectory(parent, 'Папка с ресурсами Танков Онлайн', start)
            if not path:
                continue
            if is_valid_source(path):
                return path
            QMessageBox.warning(parent, APP_NAME, 'В «%s» не найдена папка TanksTestingTool '
                                '(config.xml, data/tanks, library).\nНужен архив с ресурсами ТО 2011–2012 года.' % path)

    def run_import(self, source, parent=None):
        self.log('Импорт из ' + source)
        dlg = ImportDialog(source, parent)
        ok = dlg.exec() == QDialog.DialogCode.Accepted and dlg.ok
        self.log('Импорт: ' + ('успешно' if ok else 'не выполнен') + ('' if ok else ' | ' + ' / '.join(dlg.tail[-4:])))
        if not ok and dlg.tail:
            QMessageBox.warning(parent, APP_NAME, 'Импорт не выполнен.\n\n' + '\n'.join(dlg.tail[-6:]))
        return ok

    def ensure_assets(self):
        have, ver, _ = assets_state()
        a = self.args
        if a.check:
            return have
        if a.import_path:
            src = os.path.abspath(a.import_path)
            if not is_valid_source(src):
                QMessageBox.warning(None, APP_NAME, 'В «%s» не найдены ресурсы (папка TanksTestingTool).' % src)
                src = self.pick_source(None, 'Нужен архив с ресурсами Танков Онлайн 2011–2012.')
            return self.run_import(src) if src else have
        if have and not a.reimport:
            if ver < importer_version():
                r = QMessageBox.question(None, APP_NAME, 'Ресурсы игры импортированы старой версией импортёра.\n'
                                         'Обновить их сейчас? Это займёт около минуты.')
                if r == QMessageBox.StandardButton.Yes:
                    src = self.pick_source(None, 'Повторный импорт ресурсов.')
                    if src:
                        self.run_import(src)
            return True
        intro = ('Повторный импорт ресурсов.' if have else
                 'Добро пожаловать!\n\nМодели танков, карты, текстуры и небо 2011 года не входят в код ремейка: '
                 'они один раз импортируются из вашего архива с ресурсами «Танков Онлайн» в папку game/orig '
                 'и используются только локально.')
        src = self.pick_source(None, intro)
        if src:
            return self.run_import(src) or have
        return have

    def command(self, cmd):
        """Команды из игры (tanki://launcher/<cmd>)."""
        if cmd in ('import', 'reimport'):
            if self.win.isFullScreen():
                self.win.leave_fullscreen()
            src = self.pick_source(self.win, 'Импорт ресурсов из архива.' if cmd == 'import' else 'Повторный импорт ресурсов.')
            if src and self.run_import(src, self.win):
                self.win.page.load(QUrl(START_URL))
        elif cmd == 'fullscreen':
            self.win.toggle_fullscreen()
        elif cmd == 'devtools':
            self.win.toggle_devtools()
        elif cmd == 'quit':
            self.win.close()

    # -- window
    def save_geometry(self, win):
        if not win.isFullScreen():
            self.settings.setValue('geometry', win.saveGeometry())
        self.settings.setValue('maximized', win.isMaximized() or (win.isFullScreen() and win.was_maximized))
        self.settings.sync()

    def make_profile(self):
        prof = QWebEngineProfile(APP_ID, self.app)
        prof.setPersistentStoragePath(os.path.join(self.data_dir, 'storage'))
        prof.setCachePath(os.path.join(self.data_dir, 'cache'))
        prof.setHttpCacheType(QWebEngineProfile.HttpCacheType.MemoryHttpCache)
        prof.setPersistentCookiesPolicy(QWebEngineProfile.PersistentCookiesPolicy.AllowPersistentCookies)
        prof.setHttpUserAgent(prof.httpUserAgent() + ' TankiLauncher/' + LAUNCHER_VERSION)
        self.handler = GameSchemeHandler(GAME_DIR, prof)
        prof.installUrlSchemeHandler(SCHEME, self.handler)
        info = {'name': 'launcher.py', 'version': LAUNCHER_VERSION, 'qt': PySide6.__version__,
                'canImport': True, 'platform': sys.platform, 'uncappedRequested': self.args.uncapped}
        s = QWebEngineScript()
        s.setName('launcher-info')
        s.setInjectionPoint(QWebEngineScript.InjectionPoint.DocumentCreation)
        s.setWorldId(QWebEngineScript.ScriptWorldId.MainWorld)
        s.setRunsOnSubFrames(False)
        s.setSourceCode('window.__launcher = Object.freeze(%s);' % json.dumps(info))
        prof.scripts().insert(s)
        return prof

    def start(self):
        if not os.path.isfile(os.path.join(GAME_DIR, 'index.html')):
            QMessageBox.critical(None, APP_NAME, 'Не найдена папка game/ рядом с launcher.py.')
            return False
        if not self.ensure_assets() and self.args.check:
            self.finish_check(False, 'assets missing: run the importer first')
            return False
        self.profile = self.make_profile()
        self.win = MainWindow(self, self.profile)
        geo = self.settings.value('geometry')
        if geo is not None and not self.args.check:
            self.win.restoreGeometry(geo)
        else:
            scr = self.app.primaryScreen().availableGeometry()
            w, h = (self.args.size or (min(1440, int(scr.width() * 0.86)), min(900, int(scr.height() * 0.86))))
            self.win.resize(w, h)
            self.win.move(scr.x() + (scr.width() - w) // 2, scr.y() + (scr.height() - h) // 2)
        if self.args.fullscreen:
            self.win.showFullScreen()
        elif str(self.settings.value('maximized', 'false')).lower() == 'true' and not self.args.check:
            self.win.showMaximized()
        else:
            self.win.show()
        self.win.page.load(QUrl(START_URL))
        if self.args.check:
            QTimer.singleShot(500, self.check_step)
        return True

    def shutdown(self):
        """Порядок важен: сначала страницы (окно игры и окно инструментов), потом профиль."""
        import shiboken6
        self.closing = True
        w = self.win
        if w is not None and shiboken6.isValid(w):
            if w.devtools is not None and shiboken6.isValid(w.devtools):
                w.page.setDevToolsPage(None)
                shiboken6.delete(w.devtools)
            w.devtools = None
            shiboken6.delete(w)
        self.win = None
        prof = getattr(self, 'profile', None)
        if prof is not None and shiboken6.isValid(prof):
            shiboken6.delete(prof)
        self.profile = None
        try:
            self.log_fh.close()
        except OSError:
            pass

    # -- self-check (--check): загрузка, меню, ангар, короткий бой, FPS, снимок экрана
    CHECK_JS = r'''(() => { const a = window.__app; if (!a) return JSON.stringify({ boot: false });
      const r = { boot: true, mode: a.mode, gpu: a.gpuName || '', quality: a.R ? a.R.qName : '', man: !!a.man,
        maps: a.man ? a.man.maps.filter(m => m.ok).length : 0, launcher: !!window.__launcher,
        storage: (() => { try { if (!window.__chk) { window.__chk = (+localStorage.getItem('launcher.checks') || 0) + 1; localStorage.setItem('launcher.checks', String(window.__chk)); } return window.__chk; } catch (e) { return 0; } })(),
        player: a.profile ? a.profile.name : '',
        garage_ready: !!(a.hangar && a.hangar.h && a.hangar.h.ready), gl_losses: a.R && a.R.losses ? a.R.losses.length : 0,
        fatal: (document.querySelector('.modal-back .w-title') || {}).textContent || '' };
      if (a.battle) { r.battle = { loaded: true, tanks: a.battle.tanks ? a.battle.tanks.length : 0, fps: a.hud ? Math.round(a.hud.fps) : 0 }; }
      return JSON.stringify(r); })()'''

    def check_step(self):
        if self.closing:
            return
        el = time.time() - self.check_t0
        if el > self.args.check_timeout:
            self.finish_check(False, 'timeout')
            return
        self.win.page.runJavaScript(self.CHECK_JS, 0, self.on_check_result)

    def on_check_result(self, res):
        try:
            r = json.loads(res) if res else {}
        except (TypeError, ValueError):
            r = {}
        self.check_report.update(r)
        stage = self.check_report.get('_stage', 'boot')
        nxt = 500
        if stage == 'boot' and r.get('mode') == 'play':
            self.log('check: меню загружено, GPU: %s, качество: %s, карт: %s' % (r.get('gpu'), r.get('quality'), r.get('maps')))
            self.check_report['_stage'] = 'garage'
            self.check_report['menu_s'] = round(time.time() - self.check_t0, 1)
            self.check_stage_t = time.time()
            self.win.page.runJavaScript("document.querySelectorAll('.modal-back').forEach(e => e.remove());"
                                        "window.__app.goHangar();", 0)
        elif stage == 'garage' and (r.get('garage_ready') or time.time() - self.check_stage_t > 40):
            # a few seconds of the garage scene (turntable, thumbnails), then a short battle
            self.check_report['garage_s'] = round(time.time() - self.check_t0, 1) if r.get('garage_ready') else None
            self.check_report['_stage'] = 'garage_run'
            self.check_stage_t = time.time() + 3
        elif stage == 'garage_run' and time.time() >= self.check_stage_t:
            self.check_report['_stage'] = 'battle'
            self.win.page.runJavaScript("window.__app.startBattle({ mapId: %s, mode: 'DM', bots: 5, maxPlayers: 8, timeLimit: 10 });"
                                        % json.dumps(self.args.check_map), 0)
        elif stage == 'boot' and r.get('fatal') and r.get('mode') == 'boot':
            self.finish_check(False, 'startup error: ' + r['fatal'])
            return
        elif stage == 'boot' and r.get('boot') and r.get('mode') == 'boot' and el_gt(self.check_t0, 30):
            self.finish_check(False, 'game did not start')
            return
        elif stage == 'battle' and r.get('mode') == 'battle':
            self.check_report['_stage'] = 'run'
            self.check_report['battle_s'] = round(time.time() - self.check_t0, 1)
            self.check_run_until = time.time() + 8
        elif stage == 'run' and time.time() >= self.check_run_until:
            if self.args.shot:
                img = self.win.view.grab()
                img.save(self.args.shot)
                self.check_report['shot'] = self.args.shot
            self.finish_check(True, 'ok')
            return
        QTimer.singleShot(nxt, self.check_step)

    def finish_check(self, ok, why):
        rep = dict(self.check_report)
        rep.pop('_stage', None)
        rep['ok'] = ok
        rep['result'] = why
        rep['elapsed_s'] = round(time.time() - self.check_t0, 1)
        print('CHECK ' + json.dumps(rep, ensure_ascii=False), flush=True)
        self.check_ok = ok
        self.closing = True
        QTimer.singleShot(0, lambda: self.win.close() if self.win else self.app.quit())
        if self.win is None:
            QTimer.singleShot(0, self.app.quit)


def el_gt(t0, sec):
    return time.time() - t0 > sec


# ----------------------------------------------------------------------------
def parse_args(argv):
    ap = argparse.ArgumentParser(description='Лаунчер ремейка «Танки Онлайн 2011»')
    ap.add_argument('--import', dest='import_path', metavar='ПУТЬ', help='импортировать ресурсы из архива .zip или папки')
    ap.add_argument('--reimport', action='store_true', help='повторить импорт ресурсов')
    ap.add_argument('--fullscreen', action='store_true', help='запуск на весь экран')
    ap.add_argument('--software', action='store_true', help='программная отрисовка (без видеокарты)')
    ap.add_argument('--uncapped', action='store_true', help='запросить вывод без VSync; выберите «Без лимита» в игре')
    ap.add_argument('--size', type=lambda s: tuple(int(x) for x in s.lower().split('x')), metavar='ШxВ',
                    help='размер окна, например 1280x800')
    ap.add_argument('--data-dir', metavar='ПАПКА', help='где хранить сохранения и настройки (по умолчанию userdata/)')
    ap.add_argument('--verbose', action='store_true', help='печатать журнал (консоль игры) в терминал')
    ap.add_argument('--check', action='store_true', help='самопроверка и выход')
    ap.add_argument('--check-map', default='summer_sandal', help=argparse.SUPPRESS)
    ap.add_argument('--check-timeout', type=float, default=180, help=argparse.SUPPRESS)
    ap.add_argument('--shot', help=argparse.SUPPRESS)
    return ap.parse_known_args(argv)


def request_uncapped_compositor():
    """Process-local opt-in. Must precede QApplication/QtWebEngine startup."""
    fmt = QSurfaceFormat.defaultFormat()
    fmt.setSwapInterval(0)
    QSurfaceFormat.setDefaultFormat(fmt)
    name = 'QTWEBENGINE_CHROMIUM_FLAGS'
    flags = os.environ.get(name, '')
    for switch in ('--disable-frame-rate-limit', '--disable-gpu-vsync'):
        if switch not in flags.split(): flags += ' ' + switch
    os.environ[name] = flags.strip()


def main():
    args, qt_argv = parse_args(sys.argv[1:])
    if QT_VERSION < MIN_QT:
        print('Внимание: PySide6 %s устарел, нужен %d.%d или новее (pip install -U PySide6).' % (
            PySide6.__version__, *MIN_QT), file=sys.stderr)

    flags = os.environ.get('QTWEBENGINE_CHROMIUM_FLAGS', '').split()
    flags += ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--autoplay-policy=no-user-gesture-required',
              '--enable-unsafe-swiftshader']
    if args.software:
        # программный растеризатор вместо драйвера видеокарты: WARP в Windows, Mesa llvmpipe в Linux
        if sys.platform.startswith('win'):
            flags += ['--use-angle=d3d11-warp']
        else:
            os.environ['LIBGL_ALWAYS_SOFTWARE'] = '1'
    os.environ['QTWEBENGINE_CHROMIUM_FLAGS'] = ' '.join(dict.fromkeys(flags))
    if args.uncapped:
        request_uncapped_compositor()

    register_scheme()  # до создания QApplication
    QCoreApplication.setAttribute(Qt.ApplicationAttribute.AA_ShareOpenGLContexts)
    QCoreApplication.setOrganizationName('tanki-remake')
    QCoreApplication.setApplicationName(APP_ID)
    app = QApplication([sys.argv[0]] + qt_argv)
    app.setApplicationDisplayName(APP_NAME)
    if hasattr(app, 'setDesktopFileName'):
        app.setDesktopFileName(APP_ID)

    launcher = Launcher(app, args)
    launcher.check_ok = False
    if not launcher.start():
        launcher.shutdown()
        return 2 if args.check else 0
    code = app.exec()
    launcher.shutdown()
    if args.check:
        return 0 if launcher.check_ok else 1
    return code


if __name__ == '__main__':
    sys.exit(main())
