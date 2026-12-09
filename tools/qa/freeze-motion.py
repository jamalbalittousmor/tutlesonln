"""Seal a successful CPU motion experiment and its recorded source hashes."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
raw, destination = (ROOT / name for name in sys.argv[1:3])
report = json.loads(raw.read_bytes())
assert report.get('repeatMatches', report.get('stable', False)), 'Experiment did not reproduce'
destination.mkdir(parents=True, exist_ok=True)
files = {}


def keep(name, data):
    file = destination / name
    assert not file.exists() or file.read_bytes() == data, 'Different immutable evidence: ' + str(file)
    file.write_bytes(data)
    files[name] = sha256(data).hexdigest()


buffer = BytesIO()
with ZipFile(buffer, 'w') as archive:
    archive.writestr(ZipInfo(raw.name), raw.read_bytes(), compress_type=ZIP_DEFLATED)
keep('report.zip', buffer.getvalue())
buffer = BytesIO()
with ZipFile(buffer, 'w') as archive:
    for name, digest in sorted(report['sourceHashes'].items()):
        data = (ROOT / name).read_bytes()
        assert sha256(data).hexdigest() == digest, 'Changed input: ' + name
        # Original models and bundled dependencies are identified by hash only.
        if name.startswith(('game/js/', 'game/assets/tuning/', 'tools/qa/')):
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
keep('source.zip', buffer.getvalue())
summary = {key: value for key, value in report.items() if key not in ('rows', 'direct')}
summary['rows'] = [{key: value for key, value in row.items() if key != 'trace'} for row in report['rows']]
if 'direct' in report:
    summary['direct'] = {key: value for key, value in report['direct'].items() if key != 'trace'}
keep('summary.json', (json.dumps(summary, indent=2) + '\n').encode())
keep('.gitattributes', b'*.json -text\n*.zip binary\n')
keep('inventory.json', (json.dumps({'files': files, 'source': raw.relative_to(ROOT).as_posix(),
    'scope': 'Code and numeric tuning archived; original assets and vendor dependencies verified by SHA-256 only.'}, indent=2) + '\n').encode())
print('PASS:', len(report['rows']), 'motion scenarios sealed:', destination)
