"""Seal a successful local live-gfx pass with the JS/tuning bytes actually served.

python tools/qa/t063-freeze-live.py <unique-label> <packet-name>
Both arguments are short names, not paths. No browser, network, destructive replace or original assets.
"""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

if not __debug__: raise SystemExit('Assertions required')
label, name=sys.argv[1:];assert all(re.fullmatch(r'[a-zA-Z0-9_-]+',s) for s in (label,name))
root=Path(__file__).resolve().parents[2];raw=root/'qa/out/t060'/label;out=root/'docs/plans/T-063/evidence'/name
r=json.loads((raw/'live-gfx.json').read_bytes());assert r['label']==label and r['ok'] and len(r['checks'])==81 and all(c['pass'] for c in r['checks'])
assert not any(r[k] for k in ('errors','missing','requestFailures')) and all('ApplyFXAA' in w for w in r['warnings'])
s=r['safety'];assert all(s[k] for k in ('headless','browserClosed','serverClosed')) and not any(s[k] for k in ('sound','nativeInput','personalProfile'))
assert all(r['environment'][k] for k in ('audioMuted','pointerLockMock','fullscreenBlocked'))
out.mkdir(parents=True,exist_ok=True);files={}
def keep(n,data):
    p=out/n
    if p.exists():assert p.read_bytes()==data,'Different immutable evidence: '+str(p)
    else:p.write_bytes(data)
    files[n]=sha256(data).hexdigest()
archive=BytesIO()
with ZipFile(archive,'w') as z:
    for n,h in sorted(r['codeSHA256'].items()):
        assert n.startswith(('game/js/','game/assets/tuning/','tools/qa/')) and '..' not in Path(n).parts
        data=(root/n).read_bytes();assert sha256(data).hexdigest()==h,'Input changed after live run: '+n
        z.writestr(ZipInfo(n),data,compress_type=ZIP_DEFLATED)
keep('.gitattributes',b'*.json -text\n*.zip binary\n*.png binary\n');keep('inputs.zip',archive.getvalue());keep('live-gfx.json',(raw/'live-gfx.json').read_bytes())
for shot in r['shots']:
    assert Path(shot).name==shot and shot.endswith('.png');keep(shot,(raw/shot).read_bytes())
keep('inventory.json',(json.dumps({'label':label,'files':files},indent=2)+'\n').encode());print('PASS: 81/81; archived',len(r['codeSHA256']),'input hashes and',len(r['shots']),'frames')
