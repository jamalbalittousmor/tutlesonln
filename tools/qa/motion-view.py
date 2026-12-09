"""Build a local comparison page from sealed stage5 camera and pacing evidence."""
import json
from math import dist
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
destination = ROOT / 'docs/plans/T-062/evidence/stage-5/index.html'
base = destination.parent
before, after = [json.loads((base / key / 'report.json').read_bytes()) for key in ('paired-before', 'paired-after')]
for report in (before, after):
    assert report['captureComplete'] and report['runtimeClean'] and not report['software'], report['label']
    assert len(report['framePacing']['trials']) == 3
for key in ('browserVersion', 'launchArgs', 'viewport', 'dpr', 'seed', 'os'):
    assert before[key] == after[key], key
for key in ('map', 'roster', 'gfx'):
    assert before['start'][key] == after['start'][key], key
assert before['environment']['renderer'] == after['environment']['renderer']
qa_hashes = lambda report: {name: digest for name, digest in report['sourceHashes'].items() if name.startswith('tools/qa/')}
assert qa_hashes(before) == qa_hashes(after), 'Pacing runner changed between revisions'

old_runs, new_runs = (r['framePacing']['trials'] for r in (before, after))
all_runs = old_runs + new_runs
common = min(len(run['applied']) for run in all_runs)
assert common >= 840 and all(run['applied'][:common] == all_runs[0]['applied'][:common] for run in all_runs)
assert all(run['events'] == [{'tick': 360, 'nitro': True}] and run['summary']['drawn'] >= 1000 for run in all_runs)
alignment = []
for i, (old, new) in enumerate(zip(old_runs, new_runs), 1):
    matched = [(a, b) for a, b in zip(old['positions'], new['positions']) if a['tick'] == b['tick']]
    assert matched and matched[-1][0]['tick'] >= 840
    alignment.append({'pair': i, 'matchedPositions': len(matched), 'maxPositionDeltaM': max(dist(a['p'], b['p']) for a, b in matched)})

series = []
for trials, title in ((old_runs, 'До'), (new_runs, 'После')):
    for trial in trials:
        summary = trial['summary']
        series.append({'title': title, 'trial': trial['trial'] + 1, 'frames': summary['drawn'],
                       **summary['drawIntervalMs'], 'above25': summary['above25ms'],
                       'above33': summary['above33_34ms'], 'run': trial['longestSlowRun']})
comparison = {'labels': [before['label'], after['label']], 'sameQASources': True, 'identicalAppliedPrefixTicks': common,
              'nitroActivations': len(all_runs), 'alignment': alignment, 'windows': series}
(base / 'pacing-comparison.json').write_bytes((json.dumps(comparison, ensure_ascii=False, indent=2) + '\n').encode())
route_note = f'Совпали команды первых {common} тиков всех шести окон; нитро включилось 6/6. ' + \
    'Максимальное расхождение записанных позиций по трём парам: ' + ' / '.join(f"{p['maxPositionDeltaM']:.4f}" for p in alignment) + ' м.'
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
<p><a href="camera/report.json">Числа огибающих и точные входы</a>. Неподвижная периферия не сдвигает UV, центр или горизонт; FOV меняет масштаб. Человеческий выбор остаётся отдельным. <a href="focus-final/report.json">Проверка боевой камеры после D-035</a> · <a href="focus-final/mouse-sniper.png">Снайперский вид</a> · <a href="focus-final/shaft-scope.png">Шафт</a>.</p>
<h2>Штатный цикл: три окна по18секунд</h2><p>High800×450,GTX760/D3D11,HUD,четыре танка; запросы толькоlocalhost,headless. Столбцы — интервалы между отправленными кадрами, не физическая задержка дисплея. По1000+ кадров на окно. Разброс отдельных пиков не следует выдавать за доказанное улучшение.</p>
<table><tr><th>Версия</th><th>Повтор</th><th>Кадров</th><th>p50</th><th>p95</th><th>p99</th><th>max,мс</th><th>&gt;25мс</th><th>&gt;33.34мс</th><th>Серия</th></tr>TABLE</table>
<p><a href="paired-before/report.json">До: все callbacks</a> · <a href="paired-after/report.json">После: все callbacks</a> · <a href="pacing-comparison.json">Сверка</a>. ROUTE_NOTE Одинаковый сценарий сам по себе не доказывает пиксельно одинаковую нагрузку.</p>
<script>const update=()=>{const suffix=boost.value+'-'+aim.value+'.png';left.src='camera/camera-A-'+suffix;right.src='camera/camera-'+variant.value+'-'+suffix;candidate.textContent=variant.options[variant.selectedIndex].text;};for(const el of [variant,boost,aim])el.onchange=update;update();</script></html>'''
destination.write_bytes(text.replace('TABLE', table).replace('ROUTE_NOTE', route_note).encode())
print('PASS: comparison page', destination, len(series), 'timing windows')
