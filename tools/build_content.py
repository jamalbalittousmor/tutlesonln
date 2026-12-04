#!/usr/bin/env python3
"""
Сборщик контента ТО2011.

Исходники лежат в content/packs/<пак>/..., описание — в content/manifest/*.json.
Результат пишется в game/assets/... вместе с pack.json, который игра читает при запуске.
Игра работает и без пересборки: готовый результат уже лежит в game/assets.

Запуск:
    python tools/build_content.py            # всё
    python tools/build_content.py sounds     # только звуки (+ музыка)
    python tools/build_content.py fx         # только эффекты
    python tools/build_content.py tuning     # только тюнинг (content/tuning/*.json -> game/assets/tuning/)
    python tools/build_content.py validate   # проверить всё (манифесты, исходники, тюнинг, файлы в game/assets), ничего не писать
    python tools/build_content.py --check    # проверить манифесты и исходники, ничего не писать

Нужно: Python 3.9+, numpy, Pillow (pip install numpy pillow), ffmpeg в PATH (для звуков).
"""
import json, math, shutil, subprocess, sys, tempfile, wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONTENT = ROOT / 'content'
MANIFEST = CONTENT / 'manifest'
SR = 44100


def log(*a, **k):
    print(*a, flush=True, **k)


def src_path(spec):
    """'пак:путь' → content/packs/пак/путь; иначе путь от корня проекта."""
    if ':' in spec and not (len(spec) > 1 and spec[1] == ':'):
        pack, rel = spec.split(':', 1)
        return CONTENT / 'packs' / pack / rel
    return ROOT / spec


def load_json(p):
    with open(p, encoding='utf-8') as f:
        return json.load(f)


def write_json(p, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write('\n')


# ---------------------------------------------------------------- sounds

def decode(path):
    import numpy as np
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()


def process(a, o):
    import numpy as np
    s = int(round(float(o.get('start', 0)) * SR))
    e = int(round(float(o['end']) * SR)) if 'end' in o else len(a)
    a = a[s:max(s + 1, min(e, len(a)))].copy()
    if len(a):
        a -= float(a.mean())
    fi = int(float(o.get('fadeIn', 0.002)) * SR)
    if 0 < fi < len(a):
        a[:fi] *= np.linspace(0, 1, fi, dtype=np.float32)
    if 'loop' in o:
        # бесшовная петля: хвост длиной loop плавно (равная мощность) вливается в начало петли.
        # loopFrom (с, от start) — у звука есть «вступление»: петля крутится с этой точки, вступление звучит один раз.
        L = int(round(float(o.get('loopFrom', 0)) * SR))
        L = max(0, min(L, len(a) // 2))
        body = a[L:]
        n = min(int(float(o['loop']) * SR), len(body) // 3)
        if n > 16:
            t = np.linspace(0, 1, n, dtype=np.float32)
            head, tail = body[:n].copy(), body[-n:].copy()
            body[:n] = head * np.sqrt(t) + tail * np.sqrt(1 - t)
            a = np.concatenate([a[:L], body[:-n]])
    else:
        fo = int(float(o.get('fadeOut', 0.01)) * SR)
        if 0 < fo < len(a):
            a[-fo:] *= np.linspace(1, 0, fo, dtype=np.float32) ** 2
    if 'gain' in o:
        # фиксированное усиление в дБ — для наборов, где важны относительные уровни (двигатель: холостые тише хода)
        a *= 10 ** (float(o['gain']) / 20)
    elif 'normalize' in o and len(a):
        pk = float(np.abs(a).max())
        if pk > 1e-6:
            a *= (10 ** (float(o['normalize']) / 20)) / pk
    return np.clip(a, -1, 1)


def encode(a, out, quality='5'):
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        w = Path(td) / 'x.wav'
        with wave.open(str(w), 'wb') as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(SR)
            f.writeframes((a * 32767).astype('<i2').tobytes())
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(w), '-c:a', 'libvorbis', '-q:a', quality, str(out)], check=True)


def build_sounds(check=False):
    man = load_json(MANIFEST / 'sounds.json')
    out_dir = ROOT / man.get('out', 'game/assets/sounds')
    pack = {'version': 2, 'sounds': {}, 'vol': {}, 'loops': [], 'loopStart': {}, 'at': {}, 'music': []}
    missing = [v['src'] for vs in man['sounds'].values() for v in vs if not src_path(v['src']).exists()]
    missing += [t['src'] for t in man.get('music', {}).get('tracks', []) if not src_path(t['src']).exists()]
    if missing:
        log('Нет исходников:', *missing, sep='\n  ')
        if check:
            return False
    if check:
        log('sounds: манифест в порядке,', len(man['sounds']), 'звуков')
        return True
    if shutil.which('ffmpeg') is None:
        log('ffmpeg не найден — звуки не пересобраны (готовые остаются в', out_dir, ')')
        return False
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.glob('*.ogg'):
        f.unlink()
    for name, variants in man['sounds'].items():
        files = []
        for i, v in enumerate(variants):
            p = src_path(v['src'])
            if not p.exists():
                continue
            a = process(decode(p), v)
            fn = f'{name}.ogg' if len(variants) == 1 else f'{name}_{i + 1}.ogg'
            encode(a, out_dir / fn)
            files.append(fn)
            if 'vol' in v:
                pack['vol'][name] = v['vol']
            if 'loop' in v and name not in pack['loops']:
                pack['loops'].append(name)
            if 'loop' in v and float(v.get('loopFrom', 0)) > 0:
                pack['loopStart'][name] = round(float(v['loopFrom']), 4)
            if 'at' in v:
                # момент события внутри файла (с от начала клипа), напр. выстрел рельсы после зарядки
                pack['at'][name] = round(float(v['at']), 4)
        if files:
            pack['sounds'][name] = files
            log(f'  звук {name}: {len(files)} шт.')
    mus = man.get('music', {})
    if mus.get('tracks'):
        music_dir = out_dir / 'music'
        music_dir.mkdir(parents=True, exist_ok=True)
        for tr in mus['tracks']:
            p = src_path(tr['src'])
            if not p.exists():
                continue
            out = music_dir / (tr['id'] + '.ogg')
            if not out.exists() or out.stat().st_mtime < p.stat().st_mtime:
                subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(p), '-vn', '-ac', '2', '-c:a', 'libvorbis',
                                '-b:a', mus.get('bitrate', '112k'), str(out)], check=True)
            pack['music'].append({'id': tr['id'], 'title': tr.get('title', tr['id']), 'file': 'music/' + out.name, 'use': tr.get('use', 'menu')})
            log('  музыка', tr['id'])
    write_json(out_dir / 'pack.json', pack)
    log('sounds →', out_dir.relative_to(ROOT))
    return True


# ---------------------------------------------------------------- fx

def build_fx(check=False):
    man = load_json(MANIFEST / 'fx.json')
    out_dir = ROOT / man.get('out', 'game/assets/fx')
    max_tex = int(man.get('maxTexture', 2048))
    pack = {'version': 1, 'fx': {}}
    entries = {k: v for k, v in man['fx'].items() if not k.startswith('_')}
    missing = [v['src'] for v in entries.values() if not src_path(v['src']).exists()]
    if missing:
        log('Нет исходников:', *missing, sep='\n  ')
        if check:
            return False
    if check:
        log('fx: манифест в порядке,', len(entries), 'эффектов')
        return True
    from PIL import Image
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.glob('*.png'):
        f.unlink()
    for fid, v in entries.items():
        p = src_path(v['src'])
        if not p.exists():
            continue
        im = Image.open(p).convert('RGBA')
        if v.get('rotate'):
            # вертикальная текстура луча → горизонтальная (в игре u идёт вдоль луча)
            im = im.rotate(int(v['rotate']), expand=True)
        W, H = im.size
        info = {}
        fi = p.parent / 'frame_info.json'
        if fi.exists() and not v.get('ignoreFrameInfo'):
            info = load_json(fi).get('params', {})
        fw = int(v.get('frameWidth', info.get('frame_width', 0)) or 0)
        fh = int(v.get('frameHeight', info.get('frame_height', 0)) or 0)
        if 'grid' in v:
            fw, fh = W // int(v['grid'][0]), H // int(v['grid'][1])
        if not fw or not fh:
            # горизонтальная лента квадратных кадров (формат 2011) или одиночная картинка
            fh = H
            fw = int(v.get('frameWidth', H if v.get('strip', True) and W >= 2 * H else W))
        cols, rows = max(1, W // fw), max(1, H // fh)
        frames = max(1, min(int(v.get('frames', info.get('num_frames', cols * rows))), cols * rows))
        cells = [im.crop(((i % cols) * fw, (i // cols) * fh, (i % cols) * fw + fw, (i // cols) * fh + fh)) for i in range(frames)]
        scale = float(v.get('scale', 1))
        if frames == 1:
            nc, nr = 1, 1
        else:
            nc = max(1, min(frames, math.ceil(math.sqrt(frames * fh / max(1, fw)))))
            nr = math.ceil(frames / nc)
        while (nc * fw * scale > max_tex or nr * fh * scale > max_tex) and scale > 0.05:
            scale *= 0.5
        cw, ch = max(1, int(round(fw * scale))), max(1, int(round(fh * scale)))
        atlas = Image.new('RGBA', (nc * cw, nr * ch), (0, 0, 0, 0))
        for i, c in enumerate(cells):
            if (cw, ch) != (fw, fh):
                c = c.resize((cw, ch), Image.LANCZOS)
            atlas.paste(c, ((i % nc) * cw, (i // nc) * ch))
        fn = fid.replace('/', '__') + '.png'
        atlas.save(out_dir / fn, optimize=True)
        e = {'file': fn, 'cols': nc, 'rows': nr, 'frames': frames, 'aspect': round(fw / fh, 4)}
        for k in ('fps', 'blend', 'size', 'life', 'note', 'color', 'wrap'):
            if k in v:
                e[k] = v[k]
        if 'fps' not in e and info.get('fps'):
            e['fps'] = info['fps']
        pack['fx'][fid] = e
        log(f'  fx {fid}: {frames} кадр. {nc}x{nr} по {cw}x{ch}')
    write_json(out_dir / 'pack.json', pack)
    log('fx →', out_dir.relative_to(ROOT))
    return True


def build_tuning(check=False):
    """v9: content/tuning/*.json -> game/assets/tuning/*.json (JSON is validated; keys starting with _ are comments)."""
    src, dst = CONTENT / 'tuning', ROOT / 'game' / 'assets' / 'tuning'
    if not src.is_dir():
        log('tuning: нет content/tuning — пропуск'); return True
    ok = True
    for p in sorted(src.glob('*.json')):
        try:
            obj = json.loads(p.read_text(encoding='utf-8'))
            if not isinstance(obj, dict): raise ValueError('корень должен быть объектом')
        except Exception as e:
            log(f'tuning: ОШИБКА {p.name}: {e}'); ok = False; continue
        out = dst / p.name
        if check:
            same = out.is_file() and json.loads(out.read_text(encoding='utf-8')) == obj
            log(f'tuning: {p.name} ' + ('ok' if same else 'устарел в game/assets — запустите build_content.py tuning'))
        else:
            dst.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
            log(f'tuning: {p.name} -> game/assets/tuning/')
    return ok


def validate_assets():
    """v9: every file referenced by game/assets/*/pack.json exists."""
    ok = True
    for pack in sorted((ROOT / 'game' / 'assets').glob('*/pack.json')):
        try:
            data = json.loads(pack.read_text(encoding='utf-8'))
        except Exception as e:
            log(f'validate: ОШИБКА {pack}: {e}'); ok = False; continue
        files, miss = set(), []
        def walk(v):
            if isinstance(v, dict):
                for k, x in v.items():
                    if k in ('file', 'files', 'src') and isinstance(x, (str, list)):
                        for f in ([x] if isinstance(x, str) else x):
                            if isinstance(f, str): files.add(f)
                    else: walk(x)
            elif isinstance(v, list):
                for x in v: walk(x)
        walk(data)
        for f in sorted(files):
            if not (pack.parent / f).is_file(): miss.append(f)
        log(f'validate: {pack.parent.name}/pack.json — файлов {len(files)}, не найдено {len(miss)}' + (': ' + ', '.join(miss[:10]) if miss else ''))
        ok &= not miss
    return ok


def main(argv):
    check = '--check' in argv
    what = [a for a in argv if not a.startswith('-')] or ['sounds', 'fx', 'tuning']
    if 'validate' in what:
        check, what = True, ['sounds', 'fx', 'tuning', 'assets']
    ok = True
    if 'tuning' in what:
        ok &= bool(build_tuning(check))
    if 'assets' in what:
        ok &= bool(validate_assets())
    if 'sounds' in what:
        ok &= bool(build_sounds(check))
    if 'fx' in what:
        ok &= bool(build_fx(check))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
