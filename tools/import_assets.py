#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Импорт оригинальных ассетов «Танков Онлайн» (2011–2012) из ВАШЕГО архива
в папку game/orig/ ремейка. Нужна только стандартная библиотека Python 3.8+.

    python tools/import_assets.py <архив.zip | распакованная папка> [--out game/orig]

Что ищется в архиве: папка TanksTestingTool (config.xml + data/tanks + library + TanksMaps),
по возможности — пресс-кит (логотип, скриншоты) и CSV с таблицей карт.
Ассеты никуда не отправляются и не встраиваются в код игры: они просто
раскладываются в game/orig/ в удобном для движка виде (имена файлов в нижнем
регистре, карты конвертируются из XML в компактный JSON).

Строки вида "PROGRESS <0..100> <текст>" в stdout читает лаунчер.
"""
import argparse
import io
import json
import math
import os
import re
import shutil
import struct
import sys
import time
import unicodedata
import zipfile
import xml.etree.ElementTree as ET

IMPORTER_VERSION = 4

# ----------------------------------------------------------------------------
# helpers
# ----------------------------------------------------------------------------
_TR = {
    'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh', 'з': 'z', 'и': 'i',
    'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't',
    'у': 'u', 'ф': 'f', 'х': 'h', 'ц': 'c', 'ч': 'ch', 'ш': 'sh', 'щ': 'sch', 'ъ': '', 'ы': 'y', 'ь': '',
    'э': 'e', 'ю': 'yu', 'я': 'ya', '№': 'n',
}


def translit(s):
    out = []
    for ch in s:
        lo = ch.lower()
        out.append(_TR.get(lo, lo))
    return ''.join(out)


def fname(name):
    """Normalized file name used everywhere in game/orig (lowercase ascii)."""
    name = unicodedata.normalize('NFC', name).strip()
    s = translit(name)
    s = re.sub(r'[^a-z0-9._-]+', '_', s)
    s = re.sub(r'_+', '_', s).strip('_')
    return s or 'x'


def slug(name):
    s = fname(name).replace('.', '_')
    return s


def num(v, default=0.0):
    try:
        return float(str(v).strip().replace(',', '.'))
    except Exception:
        return default


def r3(v):
    return round(v, 3)


def r6(v):
    return round(v, 6)


def log(*a):
    print(*a, flush=True)


def progress(p, msg):
    print('PROGRESS %d %s' % (int(p), msg), flush=True)


# ----------------------------------------------------------------------------
# sources
# ----------------------------------------------------------------------------
class DirSource:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.files = {}
        for dp, dn, fn in os.walk(self.root):
            for f in fn:
                ap = os.path.join(dp, f)
                rp = os.path.relpath(ap, self.root).replace(os.sep, '/')
                self.files[unicodedata.normalize('NFC', rp)] = ap
        self.desc = self.root

    def read(self, rp):
        with open(self.files[rp], 'rb') as fh:
            return fh.read()

    def copy(self, rp, dst):
        shutil.copyfile(self.files[rp], dst)


class ZipSource:
    def __init__(self, path):
        self.z = zipfile.ZipFile(path)
        self.files = {}
        for info in self.z.infolist():
            if info.is_dir():
                continue
            name = info.filename
            if not (info.flag_bits & 0x800):
                try:
                    raw = name.encode('cp437')
                except UnicodeEncodeError:
                    raw = None
                if raw is not None:
                    try:
                        name = raw.decode('utf-8')
                    except UnicodeDecodeError:
                        name = raw.decode('cp866', errors='replace')
            name = unicodedata.normalize('NFC', name.replace('\\', '/'))
            self.files[name] = info
        self.desc = path

    def read(self, rp):
        return self.z.read(self.files[rp])

    def copy(self, rp, dst):
        with self.z.open(self.files[rp]) as src, open(dst, 'wb') as out:
            shutil.copyfileobj(src, out, 1 << 20)


def open_source(path):
    if os.path.isdir(path):
        return DirSource(path)
    if zipfile.is_zipfile(path):
        return ZipSource(path)
    raise SystemExit('Не удалось открыть: %s (нужен .zip или папка)' % path)


class Tree:
    """Case-insensitive view on a subdirectory of a source."""

    def __init__(self, src, base):
        self.src = src
        self.base = base.rstrip('/') + '/' if base else ''
        self.idx = {}
        bl = self.base.lower()
        for rp in src.files:
            if rp.lower().startswith(bl):
                rel = rp[len(self.base):]
                self.idx[rel.lower()] = rp

    def find(self, rel):
        return self.idx.get(rel.replace('\\', '/').lower())

    def list(self, prefix=''):
        pl = prefix.lower().rstrip('/')
        pl = pl + '/' if pl else ''
        return [(k, v) for k, v in self.idx.items() if k.startswith(pl)]


def find_ttt(src):
    cands = []
    for rp in src.files:
        low = rp.lower()
        if low.endswith('config.xml'):
            base = rp[:-len('config.xml')].rstrip('/')
            bl = (base + '/').lower() if base else ''
            has_tanks = any(k.lower().startswith(bl + 'data/tanks/') for k in src.files)
            has_lib = any(k.lower().startswith(bl + 'library/') for k in src.files)
            if has_tanks and has_lib:
                score = 10 if 'old' in base.lower() else 0
                cands.append((score, base))
    if not cands:
        return None
    cands.sort(reverse=True)
    return cands[0][1]


# ----------------------------------------------------------------------------
# 3DS material table (for prop textures)
# ----------------------------------------------------------------------------
def read_3ds_materials(data):
    """Return (materials {name: texture file}, used material names list)."""
    mats = {}
    used = []

    def cstr(b, o):
        e = b.find(b'\0', o)
        if e < 0:
            e = len(b)
        return b[o:e].decode('cp1251', errors='replace'), e + 1

    def walk(o, end, ctx):
        while o + 6 <= end:
            cid, ln = struct.unpack_from('<HI', data, o)
            if ln < 6 or o + ln > end:
                break
            body = o + 6
            ce = o + ln
            if cid in (0x4D4D, 0x3D3D):
                walk(body, ce, ctx)
            elif cid == 0xAFFF:
                m = {'name': None, 'tex': None}
                walk(body, ce, m)
                if m['name'] is not None:
                    mats[m['name']] = m['tex']
            elif cid == 0xA000 and isinstance(ctx, dict):
                ctx['name'], _ = cstr(data, body)
            elif cid == 0xA200 and isinstance(ctx, dict):
                walk(body, ce, ctx)
            elif cid == 0xA300 and isinstance(ctx, dict):
                ctx['tex'], _ = cstr(data, body)
            elif cid == 0x4000:
                _, p = cstr(data, body)
                walk(p, ce, ctx)
            elif cid == 0x4100:
                walk(body, ce, ctx)
            elif cid == 0x4120:
                n = struct.unpack_from('<H', data, body)[0]
                walk(body + 2 + n * 8, ce, ctx)
            elif cid == 0x4130:
                nm, _ = cstr(data, body)
                if nm not in used:
                    used.append(nm)
            o = ce

    try:
        walk(0, len(data), None)
    except Exception:
        pass
    return mats, used


def resolve_tex(tree, prefix, name, cache_names):
    """Case-insensitive texture lookup inside a library folder, tolerant to 8.3 names."""
    if not name:
        return None
    base = name.replace('\\', '/').split('/')[-1].strip()
    low = base.lower()
    names = cache_names
    if low in names:
        return low
    stem, ext = os.path.splitext(low)
    for e in ('.jpg', '.png', '.jpeg', '.gif'):
        if stem + e in names:
            return stem + e
    if '~' in stem:
        pre = stem.split('~')[0]
        for k in sorted(names):
            if k.startswith(pre) and k.endswith(ext or '.jpg'):
                return k
    return None


# ----------------------------------------------------------------------------
# config.xml (not well-formed XML: tags contain '№'), parse with regex
# ----------------------------------------------------------------------------
PROFILE_KEYS = {
    'macca': 'mass', 'масса': 'mass', 'демпфирование': 'damping', 'двигатель': 'power',
    'передняяскорость': 'maxForward', 'задняяскорость': 'maxBackward', 'pазворотнаместе': 'turnInPlace',
    'разворотнаместе': 'turnInPlace', 'смещениеточкиz': 'offsetZ', 'малаясилатрения': 'smallFriction',
    'отношениечастей': 'partsRatio', 'силатрения№1': 'friction1', 'силатрения№2': 'friction2',
    'силатрения№3': 'friction3', 'силатяги№1': 'traction1', 'силатяги№2': 'traction2',
    'трениеприповороте': 'turnFriction', 'силавнутреннейгусеницы': 'innerTrackForce',
    'силавнешнейгусеницы': 'outerTrackForce', 'динамикавнутреннейгусеницы': 'innerTrackDynamics',
    'динамикавнешнейгусеницы': 'outerTrackDynamics', 'трениеприповоротевдвижении': 'turnFrictionMoving',
    'ограничениевнутреннейгусеницы': 'innerTrackLimit', 'ограничениевнешнейгусеницы': 'outerTrackLimit',
}


def attrs(s):
    return dict(re.findall(r'([\w-]+)\s*=\s*"([^"]*)"', s))


def parse_config(text):
    res = {'hulls': [], 'turrets': [], 'colormaps': []}
    m = re.search(r'<hulls>(.*?)</hulls>', text, re.S)
    if m:
        for hm in re.finditer(r'<hull>(.*?)</hull>', m.group(1), re.S):
            body = hm.group(1)
            mm = re.search(r'<model\s+([^>]*?)/?>', body)
            if not mm:
                continue
            a = attrs(mm.group(1))
            prof = {}
            pm = re.search(r'<profile>(.*?)</profile>', body, re.S)
            if pm:
                for k, v in re.findall(r'<([^<>/\s]+)>\s*([^<]*?)\s*</\1>', pm.group(1)):
                    key = PROFILE_KEYS.get(k.lower(), k)
                    prof[key] = num(v)
            res['hulls'].append({'model': a.get('file'), 'lightmap': a.get('lightmap'),
                                 'details': a.get('details'), 'physics': prof})
    m = re.search(r'<turrets>(.*?)</turrets>', text, re.S)
    if m:
        for mm in re.finditer(r'<model\s+([^>]*?)/?>', m.group(1)):
            a = attrs(mm.group(1))
            res['turrets'].append({'model': a.get('file'), 'lightmap': a.get('lightmap'),
                                   'details': a.get('details')})
    m = re.search(r'<colormaps>(.*?)</colormaps>', text, re.S)
    if m:
        for mm in re.finditer(r'<image\s+([^>]*?)/?>', m.group(1)):
            res['colormaps'].append(attrs(mm.group(1)).get('file'))
    return res


HULLS = [
    ('wasp', 'Васп', 'Wasp'), ('hunter', 'Хантер', 'Hunter'), ('titan', 'Титан', 'Titan'),
    ('dictator', 'Диктатор', 'Dictator'), ('hornet', 'Хорнет', 'Hornet'), ('viking', 'Викинг', 'Viking'),
    ('mammoth', 'Мамонт', 'Mammoth'),
]
TURRETS = [
    ('smoky', 'Смоки', 'Smoky'), ('firebird', 'Огнемёт', 'Firebird'), ('twins', 'Твинс', 'Twins'),
    ('railgun', 'Рельса', 'Railgun'), ('isida', 'Изида', 'Isida'), ('thunder', 'Гром', 'Thunder'),
    ('freeze', 'Фриз', 'Freeze'), ('ricochet', 'Рикошет', 'Ricochet'), ('shaft', 'Шафт', 'Shaft'),
]
SPECIAL_TURRETS = {
    'smokyxt': ('smoky_xt', 'Смоки XT', 'Smoky XT'),
    'pumpkin': ('pumpkin', 'Тыква', 'Pumpkin'),
    'snowman': ('snowman', 'Снеговик', 'Snowman'),
}

# colormap file -> paint name (matched by eye with the 2012 garage);
# the rest are listed as "Краска №N".
PAINT_NAMES = {
    'colormap.jpg': 'Зелёный', 'colormap_54.jpg': 'Красный', 'colormap_53.jpg': 'Синий',
    'colormap_47.jpg': 'Праздник', 'colormap_52.jpg': 'Чёрный', 'colormap_51.jpg': 'Белый',
    'colormap_50.jpg': 'Оранж', 'colormap_48.jpg': 'С любовью', 'colormap_0.jpg': 'Микросхема',
    'colormap_3.jpg': 'Репортер', 'colormap_27.jpg': 'Мэри', 'colormap_21.jpg': 'Питон',
    'colormap_33.jpg': 'Аллигатор', 'colormap_32.jpg': 'Роджер', 'colormap_31.jpg': 'Диджитал',
    'colormap_26.jpg': 'Хохлома', 'colormap_28.jpg': 'Прибой', 'colormap_37.jpg': 'Урбан',
    'colormap_7.jpg': 'Пустыня', 'colormap_6.jpg': 'Ржавчина', 'colormap_45.jpg': 'Лава',
    'colormap_11.jpg': 'Ирбис', 'colormap_30.jpg': 'Ягуар', 'colormap_16.jpg': 'Механик',
}

HOLIDAY_NAMES = {
    '1000000': '1 000 000 игроков', '2000000': '2 000 000 игроков', 'halloween10': 'Хэллоуин 2010',
    'nationalunityday': 'День народного единства', 'rupremium10': 'Премия Рунета 2010', 'winter': 'Зима',
    'newyeareve': 'Канун Нового года', 'newyear': 'Новый год', 'valentinesday': 'День влюблённых',
    'defenderofthefatherlandday': '23 февраля', 'womensday11': '8 Марта 2011',
    'cosmonauticsday': 'День космонавтики 2011', 'victoryday': 'День Победы', 'theninthofmay': '9 Мая',
    '2yearsofto': '2 года ТО', 'tankistsday11': 'День танкиста 2011', 'cnunknown': 'Китайская №1',
    'cnnationalday': 'Китайская: Нац. праздник', 'cnnewyear': 'Китайский Новый год',
    'halloween11': 'Хэллоуин 2011', 'rupremium11': 'Премия Рунета 2011', 'cnwinter': 'Китайская: Зима',
    'tankistsday12': 'День танкиста 2012', 'womensday12': '8 Марта 2012', "aprilfool'sday": '1 апреля',
    'cnvalentinesday': 'Китайская: Валентин', 'cosmonauticsday12': 'День космонавтики 2012',
    "internationalworkers'day": '1 Мая', '3yearsofto': '3 года ТО', 'euro2012': 'Евро 2012',
    'kirpichnaya': 'Кирпичная', 'salatovaya': 'Салатовая', 'cndragonboat': 'Праздник драконьих лодок',
}

MAP_CATS = [
    ('летние карты', 'summer', 'Лето'),
    ('зимние карты', 'winter', 'Зима'),
    ('с тестового сервера', 'test', 'Тестовый сервер'),
    ('test', 'misc', 'Прочие'),
]


# ----------------------------------------------------------------------------
# map xml -> json
# ----------------------------------------------------------------------------
def parse_xml_bytes(data):
    try:
        return ET.fromstring(data)
    except ET.ParseError:
        txt = data.decode('utf-8', errors='replace')
        txt = re.sub(r'<(/?)([^\s>/]*[^\x00-\x7f][^\s>/]*)', lambda m: '<' + m.group(1) + fname(m.group(2)), txt)
        txt = re.sub(r'&(?!amp;|lt;|gt;|quot;|apos;|#)', '&amp;', txt)
        return ET.fromstring(txt.encode('utf-8'))


def vec(el, tag, default=(0.0, 0.0, 0.0)):
    if el is None:
        return list(default)
    e = el.find(tag) if tag else el
    if e is None:
        return list(default)
    return [num(e.findtext('x'), default[0]), num(e.findtext('y'), default[1]), num(e.findtext('z'), default[2])]


def convert_map(root, libs):
    types = []
    tindex = {}
    props = []
    missing = {}
    resolved = 0
    xs, ys, zs = [], [], []
    sg = root.find('static-geometry')
    for p in (sg.findall('prop') if sg is not None else []):
        lib = p.get('library-name', '')
        grp = p.get('group-name', '')
        nm = p.get('name', '')
        tex = (p.findtext('texture-name') or '').strip()
        key = (lib, grp, nm, tex)
        if key not in tindex:
            ok = bool(libs.get(lib, {}).get('groups', {}).get(grp, {}).get(nm))
            tindex[key] = len(types)
            types.append({'lib': lib, 'group': grp, 'name': nm, 'tex': tex, 'ok': ok})
        ti = tindex[key]
        if types[ti]['ok']:
            resolved += 1
        else:
            missing['%s / %s / %s' % (lib, grp, nm)] = missing.get('%s / %s / %s' % (lib, grp, nm), 0) + 1
        pos = vec(p, 'position')
        rot = vec(p, 'rotation')
        props.append([ti, r3(pos[0]), r3(pos[1]), r3(pos[2]), r6(rot[0]), r6(rot[1]), r6(rot[2])])
        xs.append(pos[0]); ys.append(pos[1]); zs.append(pos[2])
    planes, boxes, tris = [], [], []
    cg = root.find('collision-geometry')
    if cg is not None:
        for c in cg:
            pos = vec(c, 'position')
            rot = vec(c, 'rotation')
            if c.tag == 'collision-plane':
                planes.append([r3(num(c.findtext('width'))), r3(num(c.findtext('length')))] +
                              [r3(v) for v in pos] + [r6(v) for v in rot])
            elif c.tag == 'collision-box':
                boxes.append([r3(v) for v in vec(c, 'size')] + [r3(v) for v in pos] + [r6(v) for v in rot])
            elif c.tag == 'collision-triangle':
                vv = vec(c, 'v0') + vec(c, 'v1') + vec(c, 'v2')
                tris.append([r3(v) for v in vv] + [r3(v) for v in pos] + [r6(v) for v in rot])
    spawns = []
    sp = root.find('spawn-points')
    if sp is not None:
        for s in sp.findall('spawn-point'):
            pos = vec(s, 'position')
            rz = num((s.find('rotation').findtext('z') if s.find('rotation') is not None else 0))
            spawns.append([s.get('type', 'dm'), r3(pos[0]), r3(pos[1]), r3(pos[2]), r6(rz)])
    bonuses = []
    br = root.find('bonus-regions')
    if br is not None:
        for b in br.findall('bonus-region'):
            ts = [t.text.strip() for t in b.findall('bonus-type') if t.text]
            bonuses.append({'t': ts, 'min': [r3(v) for v in vec(b, 'min')], 'max': [r3(v) for v in vec(b, 'max')]})
    flags = None
    cf = root.find('ctf-flags')
    if cf is not None and cf.find('flag-red') is not None and cf.find('flag-blue') is not None:
        flags = {'red': [r3(v) for v in vec(cf, 'flag-red')], 'blue': [r3(v) for v in vec(cf, 'flag-blue')]}
    dom = []
    dk = root.find('dom-keypoints')
    if dk is not None:
        for k in dk.findall('dom-keypoint'):
            dom.append([r3(v) for v in vec(k, 'position')])
    bounds = None
    if xs:
        bounds = [r3(min(xs)), r3(min(ys)), r3(min(zs)), r3(max(xs)), r3(max(ys)), r3(max(zs))]
    data = {'types': types, 'props': props, 'planes': planes, 'boxes': boxes, 'tris': tris,
            'spawns': spawns, 'bonuses': bonuses, 'flags': flags, 'dom': dom, 'bounds': bounds}
    stats = {'props': len(props), 'resolved': resolved, 'missing': missing}
    return data, stats


# ----------------------------------------------------------------------------
# main import
# ----------------------------------------------------------------------------
def write_json(path, obj, pretty=False):
    with open(path, 'w', encoding='utf-8') as fh:
        if pretty:
            json.dump(obj, fh, ensure_ascii=False, indent=1)
        else:
            json.dump(obj, fh, ensure_ascii=False, separators=(',', ':'))


def run(src_path, out_dir):
    t0 = time.time()
    progress(1, 'Открываю архив')
    src = open_source(src_path)
    base = find_ttt(src)
    if base is None:
        raise SystemExit('В архиве не найдена папка TanksTestingTool (config.xml + data/tanks + library).')
    log('TTT:', base or '(корень)')
    ttt = Tree(src, base)

    tmp = out_dir.rstrip('/\\') + '.tmp'
    if os.path.exists(tmp):
        shutil.rmtree(tmp)
    for d in ('tanks', 'tanks/paints', 'tanks/holiday', 'fx', 'sky', 'lib', 'maps', 'ui', 'ui/shots'):
        os.makedirs(os.path.join(tmp, d), exist_ok=True)
    report = []

    def copy_rel(tree, rel, dst_rel):
        rp = tree.find(rel)
        if not rp:
            return False
        dst = os.path.join(tmp, dst_rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        src.copy(rp, dst)
        return True

    # ---- config / tanks -------------------------------------------------
    progress(3, 'Корпуса и пушки')
    cfg_rp = ttt.find('config.xml')
    cfg = parse_config(src.read(cfg_rp).decode('utf-8', errors='replace'))
    tanks = Tree(src, (base + '/' if base else '') + 'data/tanks')

    def tank_file(name):
        if not name:
            return None
        fn = fname(name)
        if copy_rel(tanks, name, 'tanks/' + fn):
            return fn
        report.append('нет файла танка: ' + name)
        return None

    hulls = []
    hl = [h for h in cfg['hulls'] if h['model'] and not h['model'].lower().startswith('hull_8')]
    for i, (hid, ru, en) in enumerate(HULLS):
        mods = []
        for m in range(4):
            k = i * 4 + m
            if k >= len(hl):
                break
            h = hl[k]
            mods.append({'model': tank_file(h['model']), 'lightmap': tank_file(h['lightmap']),
                         'details': tank_file(h['details']), 'physics': h['physics']})
        if mods:
            hulls.append({'id': hid, 'ru': ru, 'en': en, 'mods': mods})
    turrets = []
    special = []
    tl = cfg['turrets']
    for i, (tid, ru, en) in enumerate(TURRETS):
        mods = []
        for m in range(4):
            k = i * 4 + m
            if k >= len(tl):
                break
            t = tl[k]
            mods.append({'model': tank_file(t['model']), 'lightmap': tank_file(t['lightmap']),
                         'details': tank_file(t['details'])})
        if mods:
            turrets.append({'id': tid, 'ru': ru, 'en': en, 'mods': mods})
    for t in tl[len(TURRETS) * 4:]:
        key = re.sub(r'[^a-z]', '', os.path.splitext(os.path.basename(t['model'] or ''))[0].lower())
        for k2, (sid, ru, en) in SPECIAL_TURRETS.items():
            if k2 in key:
                special.append({'id': sid, 'ru': ru, 'en': en, 'model': tank_file(t['model']),
                                'lightmap': tank_file(t['lightmap']), 'details': tank_file(t['details'])})
    paints = []
    for i, f in enumerate(cfg['colormaps']):
        if not f or f.lower().startswith('texture('):
            continue
        fn = fname(f)
        if copy_rel(tanks, f, 'tanks/paints/' + fn):
            paints.append({'id': os.path.splitext(fn)[0], 'file': 'tanks/paints/' + fn,
                           'name': PAINT_NAMES.get(f.lower(), 'Краска №%d' % (i + 1))})
    holiday = []
    for rel, rp in sorted(tanks.list('holidaycolormaps')):
        b = os.path.basename(rel)
        if not b.lower().endswith(('.jpg', '.png')):
            continue
        stem = os.path.splitext(b)[0]
        mm = re.match(r'(\d+)_(.*)', stem)
        order = int(mm.group(1)) if mm else 99
        key = (mm.group(2) if mm else stem).lower()
        fn = fname(b)
        src.copy(rp, os.path.join(tmp, 'tanks/holiday', fn))
        holiday.append({'id': 'h_' + os.path.splitext(fn)[0], 'file': 'tanks/holiday/' + fn,
                        'name': HOLIDAY_NAMES.get(key, stem), 'order': order})
    holiday.sort(key=lambda h: (h['order'], h['name']))

    # ---- fx / images ------------------------------------------------------
    progress(8, 'Эффекты и небо')
    images = Tree(src, (base + '/' if base else '') + 'data/images')
    fx = {}
    wmap = {'smoky': 'smoky', 'thunder': 'thunder', 'shaft': 'shaft', 'ricochet': 'ricochet',
            'plasma': 'twins', 'flamethrower': 'firebird', 'freeze': 'freeze'}
    for rel, rp in images.list('shots'):
        parts = rel.split('/')
        if len(parts) != 4:
            continue
        w = wmap.get(parts[1])
        if not w:
            continue
        mods = [int(d) for d in re.findall(r'[mм]\s*(\d)', parts[2])]
        f = parts[3]
        if not f.endswith('.png') or 'test' in f:
            continue
        stem = os.path.splitext(f)[0]
        for pre in ('smoky_', 'shaft_'):
            if stem.startswith(pre):
                stem = stem[len(pre):]
        for m in mods:
            dst = 'fx/%s/m%d/%s.png' % (w, m, stem)
            os.makedirs(os.path.dirname(os.path.join(tmp, dst)), exist_ok=True)
            src.copy(rp, os.path.join(tmp, dst))
            fx.setdefault(w, {}).setdefault('m%d' % m, []).append(stem)
    for rel in ('smoky_shot.png', 'smoky_explosion.png', 'plasma/shot.png', 'plasma/charge.png',
                'plasma/fade.png', 'plasma/explosion.png', 'flamethrower/fireball.png', 'red_flag.png',
                'blue_flag.png', 'red_marker.gif', 'blue_marker.gif', 'yellow_marker.gif', 'green_triangle.gif'):
        if copy_rel(images, rel, 'fx/base/' + rel.replace('/', '_')):
            fx.setdefault('base', []).append(rel.replace('/', '_'))
    skies = []
    sky_main = images.find('skybox.jpg')
    if sky_main:
        src.copy(sky_main, os.path.join(tmp, 'sky/sky0.jpg'))
        skies.append({'id': 'sky0', 'name': 'Стандартное небо', 'file': 'sky/sky0.jpg', 'thumb': None})
    for rel, rp in sorted(images.list('skyboxs')):
        b = os.path.basename(rel)
        if not b.endswith('.jpg'):
            continue
        mm = re.search(r'(\d+)', b)
        n = int(mm.group(1)) if mm else len(skies)
        v2 = '(2,0)' in b
        sid = ('sky2_%d' if v2 else 'sky%d') % n
        src.copy(rp, os.path.join(tmp, 'sky', sid + '.jpg'))
        th = images.find(rel[:-4] + '.png')
        if th:
            src.copy(th, os.path.join(tmp, 'sky', sid + '_thumb.png'))
        skies.append({'id': sid, 'name': ('Небо №%d (2.0)' if v2 else 'Небо №%d') % n,
                      'file': 'sky/%s.jpg' % sid, 'thumb': ('sky/%s_thumb.png' % sid) if th else None})

    # ---- prop libraries ---------------------------------------------------
    progress(12, 'Библиотеки пропов')
    library = Tree(src, (base + '/' if base else '') + 'library')
    libs = {}
    lib_xmls = [(rel, rp) for rel, rp in library.idx.items() if rel.endswith('library.xml')]
    lib_xmls.sort()
    n_mesh = 0
    for li, (rel, rp) in enumerate(lib_xmls):
        progress(12 + 30 * li / max(1, len(lib_xmls)), 'Библиотека %d/%d' % (li + 1, len(lib_xmls)))
        root = parse_xml_bytes(src.read(rp))
        lname = root.get('name') or os.path.dirname(rel)
        lslug = slug(lname)
        ldir = os.path.dirname(rel)
        files = {}
        for k, v in library.idx.items():
            if os.path.dirname(k) == ldir:
                files[os.path.basename(k)] = v
        outd = os.path.join(tmp, 'lib', lslug)
        os.makedirs(outd, exist_ok=True)
        copied = {}

        def need(lowname):
            if lowname in copied:
                return copied[lowname]
            rp2 = files.get(lowname)
            if not rp2:
                return None
            fn = fname(lowname)
            src.copy(rp2, os.path.join(outd, fn))
            copied[lowname] = fn
            return fn

        groups = {}
        for g in root.findall('prop-group'):
            gd = groups.setdefault(g.get('name', ''), {})
            for p in g.findall('prop'):
                entry = None
                me = p.find('mesh')
                se = p.find('sprite')
                if me is not None and me.get('file'):
                    mf = need(me.get('file').lower())
                    if mf:
                        data = src.read(files[me.get('file').lower()])
                        mats, used = read_3ds_materials(data)
                        mres = {}
                        for mn, mt in mats.items():
                            tf = resolve_tex(library, ldir, mt, files)
                            if tf:
                                mres[mn] = need(tf)
                            else:
                                mres[mn] = None
                                if mt:
                                    report.append('нет текстуры %s (%s / %s)' % (mt, lname, p.get('name')))
                        tex = {}
                        for t in me.findall('texture'):
                            dm = t.get('diffuse-map')
                            tf = resolve_tex(library, ldir, dm, files)
                            if tf:
                                tex[t.get('name', '')] = need(tf)
                        entry = {'mesh': mf, 'mats': mres}
                        if tex:
                            entry['tex'] = tex
                        n_mesh += 1
                elif se is not None and se.get('file'):
                    sf = need(se.get('file').lower())
                    if sf:
                        entry = {'sprite': sf, 'ox': num(se.get('origin-x'), 0.5), 'oy': num(se.get('origin-y'), 0.5),
                                 'scale': num(se.get('scale'), 1.0)}
                if entry:
                    gd[p.get('name', '')] = entry
                else:
                    report.append('проп без файла: %s / %s / %s' % (lname, g.get('name'), p.get('name')))
        libs[lname] = {'dir': lslug, 'groups': groups}
    write_json(os.path.join(tmp, 'lib', 'libs.json'), libs)

    # ---- maps -------------------------------------------------------------
    maps_meta = {}
    for rp in src.files:
        if rp.lower().endswith('карты_2012.csv'):
            txt = src.read(rp).decode('utf-8-sig', errors='replace')
            for line in txt.splitlines()[1:]:
                c = line.split(';')
                if len(c) >= 3:
                    maps_meta[c[0].strip().lower()] = {'players': int(num(c[1], 0)), 'modes': c[2].split(),
                                                       'rank': c[3].strip() if len(c) > 3 else ''}
    tmaps = Tree(src, (base + '/' if base else '') + 'tanksmaps')
    xmls = sorted([(rel, rp) for rel, rp in tmaps.idx.items() if rel.endswith('.xml')])
    maps = []
    for mi, (rel, rp) in enumerate(xmls):
        progress(42 + 50 * mi / max(1, len(xmls)), 'Карты %d/%d' % (mi + 1, len(xmls)))
        parts = rp.replace('\\', '/').split('/')
        catdir = os.path.dirname(rel)
        cat = None
        for key, cid, cname in MAP_CATS:
            if catdir == key:
                cat = (cid, cname)
        if not cat:
            cat = ('misc', 'Прочие')
        stem = os.path.splitext(parts[-1])[0]
        mid = cat[0] + '_' + slug(stem)
        try:
            root = parse_xml_bytes(src.read(rp))
            data, st = convert_map(root, libs)
        except Exception as e:
            report.append('карта %s: ошибка %s' % (stem, e))
            continue
        write_json(os.path.join(tmp, 'maps', mid + '.json'), data)
        prev = None
        jp = tmaps.find(rel[:-4] + '.jpg')
        if jp:
            src.copy(jp, os.path.join(tmp, 'maps', mid + '.jpg'))
            prev = 'maps/' + mid + '.jpg'
        space = None
        sp = tmaps.find(rel[:-4] + ' (космос).jpg')
        if sp:
            src.copy(sp, os.path.join(tmp, 'maps', mid + '_space.jpg'))
            space = 'maps/' + mid + '_space.jpg'
        ratio = st['resolved'] / st['props'] if st['props'] else 0
        types_sp = set(s[0] for s in data['spawns'])
        modes = ['DM']
        if 'red' in types_sp and 'blue' in types_sp:
            modes.append('TDM')
            if data['flags']:
                modes.append('CTF')
        b = data['bounds'] or [0, 0, 0, 0, 0, 0]
        meta = maps_meta.get(stem.lower(), {})
        libs_used = sorted(set(t['lib'] for t in data['types']))
        maps.append({'id': mid, 'name': stem, 'cat': cat[0], 'catName': cat[1], 'file': 'maps/' + mid + '.json',
                     'preview': prev, 'previewSpace': space, 'ok': ratio >= 0.97 and len(data['spawns']) > 0,
                     'props': st['props'], 'resolved': round(ratio, 4), 'spawns': len(data['spawns']),
                     'modes': modes, 'bonusRegions': len(data['bonuses']),
                     'size': [round((b[3] - b[0]) / 100), round((b[4] - b[1]) / 100)], 'libs': libs_used,
                     'players': meta.get('players'), 'rank': meta.get('rank'),
                     'space': stem.lower().startswith('безумие')})
        if st['missing'] and ratio < 1:
            top = sorted(st['missing'].items(), key=lambda kv: -kv[1])[:5]
            report.append('карта %s/%s: %.1f%% пропов найдено; нет: %s' % (cat[0], stem, ratio * 100,
                                                                           ', '.join('%s×%d' % kv for kv in top)))

    # ---- garage texts (2012 wiki snapshot + csv tables from the archive) --
    progress(92, 'Описания предметов')
    texts = {'hulls': {}, 'turrets': {}, 'paints': {}, 'supplies': {}}

    def clean_md(t):
        t = re.sub(r'\[!\[[^\]]*\]\]', '', t)
        t = re.sub(r'!\[[^\]]*\]\([^)]*\)', '', t)
        t = re.sub(r'\[([^\]]+)\]\([^)]*\)', r'\1', t)
        t = re.sub(r'\[([^\]]+)\]', r'\1', t)
        t = t.replace('**', '').replace('__', '')
        return re.sub(r'[ \t]+', ' ', t).strip()

    def wiki_desc(md):
        lines = md.splitlines()
        for i, ln in enumerate(lines):
            if re.match(r'#+\s*Описание (в|из) гараж', ln):
                out = []
                for l2 in lines[i + 1:]:
                    if l2.startswith('#') or l2.startswith('|'):
                        break
                    if l2.strip():
                        out.append(clean_md(l2))
                if out:
                    return ' '.join(out)
        for ln in lines:  # fallback: first paragraph of the article
            if ln.strip() and not ln.startswith(('#', '>', '|', '*', '[')):
                c = clean_md(ln)
                if len(c) > 60:
                    return c
        return None

    wiki = {}
    for rp in src.files:
        low = rp.replace('\\', '/')
        if '/до_06.09.2012/' in low and low.endswith('.md') and '_исходники' not in low:
            wiki[os.path.splitext(os.path.basename(low))[0]] = rp
    for kind, items in (('hulls', hulls), ('turrets', turrets)):
        for it in items:
            rp = wiki.get(it.get('ru', ''))
            if rp:
                d = wiki_desc(src.read(rp).decode('utf-8', errors='replace'))
                if d:
                    texts[kind][it['id']] = d
    for rp in src.files:
        b = os.path.basename(rp.replace('\\', '/')).lower()
        key = 'paints' if b == 'краски_2012.csv' else 'supplies' if b == 'припасы_2012.csv' else None
        if not key:
            continue
        rows = src.read(rp).decode('utf-8-sig', errors='replace').splitlines()
        head = rows[0].split(';') if rows else []
        di = next((i for i, h in enumerate(head) if h.startswith('Описание')), -1)
        if di < 0:
            continue
        for line in rows[1:]:
            c = line.split(';')
            if len(c) > di and c[di].strip():
                texts[key][c[0].strip()] = clean_md(';'.join(c[di:]))
    write_json(os.path.join(tmp, 'texts.json'), texts)

    # ---- press kit (logo, screenshots) -----------------------------------
    progress(93, 'Логотип и скриншоты')
    ui = {'logo': None, 'art': None, 'shots': []}
    for rp in src.files:
        low = rp.lower()
        if 'presskit' not in low:
            continue
        b = os.path.basename(low)
        if b == 'tanki_logo_small.png':
            src.copy(rp, os.path.join(tmp, 'ui', 'logo.png'))
            ui['logo'] = 'ui/logo.png'
        elif b.startswith('tank_ill_logo') and b.endswith('.jpg'):
            src.copy(rp, os.path.join(tmp, 'ui', 'art.jpg'))
            ui['art'] = 'ui/art.jpg'
        elif '/images/' in low and re.match(r'\d+\.jpg$', b):
            src.copy(rp, os.path.join(tmp, 'ui', 'shots', b))
            ui['shots'].append('ui/shots/' + b)
    ui['shots'].sort()

    manifest = {
        'version': IMPORTER_VERSION, 'generated': time.strftime('%Y-%m-%d %H:%M:%S'),
        'source': os.path.basename(src.desc), 'hulls': hulls, 'turrets': turrets, 'specialTurrets': special,
        'paints': paints, 'holidayPaints': holiday, 'skies': skies, 'fx': fx, 'maps': maps,
        'libs': sorted(libs.keys()), 'ui': ui, 'texts': 'texts.json',
    }
    write_json(os.path.join(tmp, 'manifest.json'), manifest, pretty=True)
    with open(os.path.join(tmp, 'import_report.txt'), 'w', encoding='utf-8') as fh:
        fh.write('Импорт %s\nисточник: %s\nTTT: %s\n\n' % (manifest['generated'], src.desc, base))
        fh.write('корпусов %d, пушек %d (+%d особых), красок %d (+%d праздничных), небес %d, карт %d (годных %d), библиотек %d, мешей %d\n\n' % (
            len(hulls), len(turrets), len(special), len(paints), len(holiday), len(skies), len(maps),
            sum(1 for m in maps if m['ok']), len(libs), n_mesh))
        fh.write('\n'.join(report))
    progress(97, 'Завершение')
    if os.path.exists(out_dir):
        old = out_dir.rstrip('/\\') + '.old'
        if os.path.exists(old):
            shutil.rmtree(old)
        os.rename(out_dir, old)
        os.rename(tmp, out_dir)
        shutil.rmtree(old, ignore_errors=True)
    else:
        os.rename(tmp, out_dir)
    progress(100, 'Готово: %d карт, %d корпусов, %d пушек, %d красок за %.0f с' % (
        sum(1 for m in maps if m['ok']), len(hulls), len(turrets), len(paints), time.time() - t0))
    return manifest


def main():
    ap = argparse.ArgumentParser(description='Импорт ассетов ТО 2011–2012 из архива пользователя')
    ap.add_argument('source', help='zip-архив или распакованная папка')
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument('--out', default=os.path.join(here, '..', 'game', 'orig'))
    a = ap.parse_args()
    run(a.source, os.path.abspath(a.out))


if __name__ == '__main__':
    main()
