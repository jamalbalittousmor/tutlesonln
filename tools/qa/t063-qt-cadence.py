"""Bounded, offscreen Qt compositor probe. No game, no real window, disk profile, network or input."""
import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--uncapped', action='store_true')
parser.add_argument('--swiftshader', action='store_true',help='Alternate private 2D control backend; never a performance benchmark')
parser.add_argument('--out', type=Path, required=True)
args = parser.parse_args()
if args.out.exists(): raise SystemExit('Use a new output name')
# Capture native Chromium messages too: a working JS clock with a lost D3D
# surface must never be presented as successful desktop rendering.
if os.environ.get('T063_QT_PROBE_CHILD')!='1':
    env={**os.environ,'T063_QT_PROBE_CHILD':'1','PYTHONDONTWRITEBYTECODE':'1'}
    proc=subprocess.run([sys.executable,'-B',__file__,*sys.argv[1:]],env=env,capture_output=True,timeout=24)
    stderr=proc.stderr.decode('utf-8','replace'); messages=[s for s in stderr.splitlines() if ':ERROR:' in s or 'Traceback' in s]
    if not args.out.exists(): raise SystemExit(stderr[-2000:] or 'No Qt result')
    data=json.loads(args.out.read_bytes());data.update(nativeErrors=messages,accepted=not proc.returncode and not messages)
    args.out.write_bytes((json.dumps(data,indent=2)+'\n').encode());print(proc.stdout.decode('utf-8','replace').strip())
    if not data['accepted']: raise SystemExit('Unaccepted Qt surface; native errors: '+str(len(messages)))
    raise SystemExit(0)
os.environ['QT_QPA_PLATFORM'] = 'offscreen'
os.environ['QT_QUICK_BACKEND'] = 'software'
# QPA offscreen + this GTX/D3D shared image path loses its swap surface. A
# software 2D clock control is legitimate for callbacks, NOT for game FPS.
backend='--use-angle=swiftshader --enable-unsafe-swiftshader' if args.swiftshader else '--disable-gpu'
os.environ['QTWEBENGINE_CHROMIUM_FLAGS'] = backend+' --mute-audio --disable-background-networking --disable-component-update --disable-sync'
sys.path.insert(0,str(Path(__file__).resolve().parents[2]))
from PySide6 import QtWebEngineCore, QtWebEngineWidgets  # fail without a GUI import-error dialog
import launcher
from PySide6.QtCore import QTimer, QUrl
from PySide6.QtGui import QSurfaceFormat
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineUrlRequestInterceptor
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication
import shiboken6

class OnlyDocument(QWebEngineUrlRequestInterceptor):
    def interceptRequest(self, info):
        if info.requestUrl().scheme() not in ('about','data','qrc'): info.block(True)

# Use the exact production opt-in, rather than assuming a Chromium switch is honoured in Qt.
if args.uncapped: launcher.request_uncapped_compositor()
app=QApplication(['qa-qt-cadence'])
if app.platformName()!='offscreen': raise SystemExit('Refusing to create a desktop window')
with tempfile.TemporaryDirectory(prefix='t063-qt-') as tmp:
    profile=QWebEngineProfile(app)
    assert profile.isOffTheRecord()
    profile.setPersistentStoragePath(tmp);profile.setHttpCacheType(QWebEngineProfile.HttpCacheType.NoCache)
    guard=OnlyDocument(profile);profile.setUrlRequestInterceptor(guard)
    page=QWebEnginePage(profile);page.setAudioMuted(True);view=QWebEngineView();view.setPage(page);view.resize(320,180)
    # The only document is an in-memory 2D canvas. Flush after a bounded series via titleChanged.
    report={'requested':args.uncapped,'qt':launcher.PySide6.__version__,'platform':app.platformName(),'offTheRecord':profile.isOffTheRecord(),
            'audioMuted':page.isAudioMuted(),'requestedSwapInterval':QSurfaceFormat.defaultFormat().swapInterval(),
            'flags':os.environ['QTWEBENGINE_CHROMIUM_FLAGS'].split(),'scope':'Qt offscreen 2D callbacks, not game draws or physical presentation'}
    def result(value):
        report.update(json.loads(value));app.quit()
    def receive(value):
        if value=='cadence-done': page.runJavaScript('JSON.stringify(window.measurement)',0,result)
    page.titleChanged.connect(receive)
    html='''<!doctype html><canvas id="c" width="320" height="180"></canvas><script>
    Object.defineProperty(Element.prototype,'requestPointerLock',{value:()=>Promise.reject()});
    Object.defineProperty(Element.prototype,'requestFullscreen',{value:()=>Promise.reject()});
    let first,last,rows=[],warm;const pen=c.getContext('2d');function frame(t){
      warm??=t;if(t-warm>350){first??=t;if(last!=null)rows.push(t-last);last=t;}
      pen.fillStyle=rows.length%2?'#666':'#999';pen.fillRect(0,0,320,180);
      if(first!=null && (t-first>=1500 || rows.length>=15000)){
        window.measurement={elapsedMs:t-first,intervals:rows.length,hz:1000*rows.length/(t-first),rows,visibility:document.visibilityState};document.title='cadence-done';
      }else requestAnimationFrame(frame);
    }requestAnimationFrame(frame);</script>'''
    page.setHtml(html,QUrl('about:blank'));view.show();QTimer.singleShot(12000,app.quit);app.exec()
    view.close();shiboken6.delete(view);shiboken6.delete(page);shiboken6.delete(profile)
    if report.get('intervals',0)<10: raise SystemExit('No valid offscreen Qt callbacks; mode not verified')
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_bytes((json.dumps(report,indent=2)+'\n').encode())
    print('Qt:', report['qt'], 'uncapped:', args.uncapped, 'callbacks/s:', round(report['hz'],2), 'n:', report['intervals'])
