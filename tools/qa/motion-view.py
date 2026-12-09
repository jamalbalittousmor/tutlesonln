"""Build a local comparison page from sealed stage5 camera and pacing evidence."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
destination = ROOT / 'docs/plans/T-062/evidence/stage-5/index.html'
base = destination.parent
camera = json.loads((base / 'camera/report.json').read_bytes())['cameraChoices']
series = []
for key, title in [('pacing-before', 'До'), ('pacing-after', 'После')]:
    file = base / key / 'report.json'
    if file.exists():
        data = json.loads(file.read_bytes())['framePacing']
        for trial in data['trials']:
            summary = trial['summary']
            series.append({'title': title, 'trial': trial['trial'] + 1, 'frames': summary['drawn'],
                           **summary['drawIntervalMs'], 'above25': summary['above25ms'],
                           'above33': summary['above33_34ms'], 'run': trial['longestSlowRun']})
table = ''.join('<tr>' + ''.join('<td>' + str(row[key]) + '</td>' for key in
                               ['title', 'trial', 'frames', 'p50', 'p95', 'p99', 'max', 'above25', 'above33', 'run']) + '</tr>' for row in series)
text = '''<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>T-062 · управление и кадры</title><style>html{color-scheme:dark}body{max-width:1120px;margin:24px auto;padding:0 18px;background:#15191e;color:#ecf1f6;font:16px/1.55 system-ui}h1{font-size:26px}h2{font-size:21px}img{width:100%;display:block}.pair{display:grid;grid-template-columns:1fr 1fr;gap:14px}figure{margin:0}figcaption{font-size:14px}button,select{padding:9px;margin:0 8px 12px 0;background:#273342;color:inherit;border:1px solid #6384a1}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:7px;text-align:right;border-bottom:1px solid #394650}a{color:#8ac5ff}</style>
<h1>T-062: камера и доставка кадров</h1>
<p>Фиксированные изображения позволяют сравнить предел эффекта, но не доказывают комфорт движения. Дефолты скорости/нитро сохранены. Объективные исправления focus и FPS-планировщика не выбирают за владельца новую выразительность.</p>
<h2>Кандидаты камеры</h2><p>A — текущий High (.2/.35); B скорость — только её периферия .55; B нитро — только его периферия .55; C — дополнительный nitro FOV .5; Z — нулевые ручки. Слева A, справа выбранный вариант. Сцена и поза одинаковы; состояние скорости задано численно. Фокус полностью подавляет каналы после затухания.</p>
<select id="variant"><option value="Bspeed">B: периферия скорости</option><option value="Bnitro">B: периферия нитро</option><option value="C">C: малый nitro FOV</option><option value="Z">Z: все каналы0</option></select>
<select id="boost"><option value="nitro">Нитро,13м/с</option><option value="cruise">Обычная,10м/с</option></select><select id="aim"><option value="view">Обычный обзор</option><option value="focus">Полный focus</option></select>
<div class="pair"><figure><img id="left"><figcaption>A: текущий вариант</figcaption></figure><figure><img id="right"><figcaption id="candidate">Выбранный кандидат</figcaption></figure></div>
<p><a href="camera/report.json">Числа огибающих и точные inputs</a>. Неподвижная периферия не сдвигает UV, центр или горизонт; FOV меняет масштаб. Человеческий выбор остаётся отдельным.</p>
<h2>Штатный цикл: три окна по18секунд</h2><p>High800×450,GTX760/D3D11,HUD,четыре танка; запросы толькоlocalhost,headless. Столбцы — интервалы между отправленными кадрами, не физическая задержка дисплея. По1000+ кадров на окно. Разброс отдельных пиков не следует выдавать за доказанное улучшение.</p>
<table><tr><th>Версия</th><th>Повтор</th><th>Кадров</th><th>p50</th><th>p95</th><th>p99</th><th>max,мс</th><th>&gt;25мс</th><th>&gt;33.34мс</th><th>Серия</th></tr>TABLE</table>
<p><a href="pacing-before/report.json">До: все callbacks</a> · <a href="pacing-after/report.json">После: все callbacks</a>. Команды назначены физическим тикам. Записанные positions/routeHash позволяют обнаружить различие траектории; одинаковый сценарий команд сам по себе не доказывает пиксельно одинаковую нагрузку. Оптические A/B выше используют полностью замороженную позу.</p>
<script>const update=()=>{const suffix=boost.value+'-'+aim.value+'.png';left.src='camera/camera-A-'+suffix;right.src='camera/camera-'+variant.value+'-'+suffix;candidate.textContent=variant.options[variant.selectedIndex].text;};for(const el of [variant,boost,aim])el.onchange=update;update();</script></html>'''
destination.write_text(text.replace('TABLE', table), encoding='utf-8')
print('PASS: comparison page', destination, len(series), 'timing windows')
