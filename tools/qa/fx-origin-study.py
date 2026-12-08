"""Read-only comparison, not an importer. Default: entirely offline; --proto opts into 4 pinned HTTPS requests."""
import argparse
import hashlib
import json
from io import BytesIO
from pathlib import Path
import sys
from PIL import Image

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('hub',nargs='?',type=Path,default=root.parent/'Танки онлайн/archive/TO1-0-hub')
checks = parser.add_mutually_exclusive_group()
checks.add_argument('--proto',action='store_true'); checks.add_argument('--ttt-tags',action='store_true')
args = parser.parse_args(); hub = args.hub
ttt = hub / 'TankiOnline_2011-2012_Archive/04_TanksTestingTool/TTT_Old_1.0.8.3/data/images/Shots'
rail = hub / 'Дополнительные ассеты (важно)/Tanki_Online_nostalgia/01_effects_old_collection/Turrets/railgun/old'
assert ttt.is_dir() and rail.is_dir()
sha = lambda b: hashlib.sha256(b).hexdigest()
if args.proto:
    from urllib.request import urlopen
    rows = []
    for i in range(4):
        url = f'https://raw.githubusercontent.com/Colly001/ProtoTanks/9a14edecbdf86e29d38381fd9e7e2174421652d6/client/data/images/railgun/{i}/railgun.png'
        with urlopen(url,timeout=8) as response: raw = response.read(2_000_001)
        if len(raw)>2_000_000: raise ValueError('Unexpected size for a sprite')
        with Image.open(rail/f'm{i}/railgun.png') as src, Image.open(BytesIO(raw)) as other:
            a,b=src.convert('RGBA'),other.convert('RGBA'); alpha=a.getchannel('A').tobytes()
            rows.append(dict(mod=i,url=url,localAlphaHash=sha(alpha),bytes=len(raw),size=b.size,sha256=sha(raw),
                samePixels=a.size==b.size and a.tobytes()==b.tobytes(),sameAlpha=a.size==b.size and alpha==b.getchannel('A').tobytes()))
    print(json.dumps(rows,indent=2)); sys.exit(0)
if args.ttt_tags:
    import struct, zlib
    from collections import Counter
    raw=(ttt.parents[2]/'TanksTestingTool.swf').read_bytes()
    if raw[:3] not in (b'CWS', b'FWS'): raise ValueError('Unknown SWF header')
    body=zlib.decompress(raw[8:]) if raw[:3]==b'CWS' else raw[8:]
    if len(body)+8 != int.from_bytes(raw[4:8],'little'): raise ValueError('Truncated SWF')
    at=(5+4*(body[0]>>3)+7)//8+4; counts=Counter()
    while at+2<=len(body):
        tag=struct.unpack_from('<H',body,at)[0]; at+=2; code=tag>>6; length=tag&63
        if length==63: length=struct.unpack_from('<I',body,at)[0];at+=4
        at+=length
        if at>len(body): raise ValueError('Truncated SWF tag')
        counts[code]+=1
        if code==0: break
    print(json.dumps(dict(bytes=len(raw),sha256=sha(raw),topLevel=dict(sorted(counts.items())),total=sum(counts.values()))))
    sys.exit(0 if counts[0] else 1)
index = {}
for f in sorted(ttt.rglob('*.png')):
    index.setdefault(sha(f.read_bytes()), []).append(f.relative_to(ttt).as_posix())
families = {}
for key in ('smoky', 'thunder', 'shaft', 'twins', 'ricochet', 'firebird', 'freeze'):
    records = []
    for f in sorted((root/'game/orig/fx'/key).rglob('*.png')):
        h = sha(f.read_bytes())
        records.append({'path': f.relative_to(root).as_posix(), 'sha256': h, 'tttMatches': index.get(h, [])})
    families[key] = records
lin = lambda c: c/12.92 if c <= .04045 else ((c+.055)/1.055)**2.4
rails = []
for f in sorted(rail.rglob('*.png')):
    raw = f.read_bytes()
    with Image.open(f) as src:
        im = src.convert('RGBA'); total = sum(a for *_, a in im.getdata())
        rgb = [sum(lin(px[c]/255)*px[3] for px in im.getdata()) / total for c in range(3)]
        info = { 'source': f.relative_to(rail).as_posix(), 'size': im.size, 'sha256': sha(raw),
                 'gitBlob': hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest(),
                 'alphaWeightedLinearRGB': rgb, 'text': {k:v for k,v in src.info.items() if isinstance(v,str)} }
        if f.name == 'railgun.png':
            with Image.open(root/'game/assets/fx'/('rail__beam__'+f.parent.name+'.png')) as result:
                rotated = im.transpose(Image.Transpose.ROTATE_90)
                info['sameRGBAAfter90deg'] = im.size == (23, 500) and rotated.size == result.size and rotated.tobytes() == result.convert('RGBA').tobytes()
        rails.append(info)
print(json.dumps({'tttShots':ttt.relative_to(hub).as_posix(), 'railSource':rail.relative_to(hub).as_posix(), 'families':families, 'rails':rails},ensure_ascii=True,indent=1))
expected = {'smoky':8,'thunder':8,'shaft':8,'twins':16,'ricochet':16,'firebird':4,'freeze':4}
beams = {r['source']:r['sameRGBAAfter90deg'] for r in rails if 'sameRGBAAfter90deg' in r}
if any(len(v)!=expected[k] or any(not r['tttMatches'] for r in v) for k,v in families.items()) or beams != {f'm{i}/railgun.png':True for i in range(4)}: sys.exit(1)
