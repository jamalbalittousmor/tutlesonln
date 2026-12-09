"""Freeze a completed headless run together with its exact QA and current game inputs.

Usage: python tools/qa/freeze-iteration.py <label> <evidence-directory>
No browser, no collection from the network; different existing evidence is never replaced.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]


def freeze(label, destination):
    raw = ROOT / 'qa/out/t061' / label
    target = ROOT / destination
    report_bytes = (raw / 'report.json').read_bytes()
    report = json.loads(report_bytes)
    assert report['captureComplete'] and report['runtimeClean'], 'Rejected or incomplete run'
    assert not any(report[k] for k in ('errors', 'warnings', 'missing', 'requestFailures', 'harnessErrors')), 'Run has errors'
    safety = report['safety']
    assert safety['headless'] and safety['browserClosed'] and safety['serverClosed']
    assert not any(safety[k] for k in ('personalProfile', 'nativeInput', 'sound'))
    target.mkdir(parents=True, exist_ok=True)

    def keep(name, data):
        path = target / name
        if path.exists():
            assert path.read_bytes() == data, 'Not replacing different evidence: ' + str(path)
        else:
            path.write_bytes(data)
        return sha256(data).hexdigest()

    files = {'report.json': keep('report.json', report_bytes)}
    buffers = {'qa-source.zip': BytesIO(), 'game-source.zip': BytesIO()}
    with ZipFile(buffers['qa-source.zip'], 'w') as qa, ZipFile(buffers['game-source.zip'], 'w') as game:
        for relative, digest in sorted(report['sourceHashes'].items()):
            is_qa = relative.startswith('tools/qa/')
            captured = raw / 'source' / relative
            source = raw / 'source' / Path(relative).name if is_qa else captured if captured.exists() else ROOT / relative
            data = source.read_bytes()
            assert sha256(data).hexdigest() == digest, 'Changed input: ' + relative
            archive = qa if is_qa else game
            archive.writestr(ZipInfo(relative), data, compress_type=ZIP_DEFLATED)
    for name, buf in buffers.items():
        with ZipFile(BytesIO(buf.getvalue())) as archive:
            assert archive.testzip() is None
        files[name] = keep(name, buf.getvalue())
    for shot in report['shots']:
        name = shot['file']
        assert Path(name).name == name, 'Unsafe screenshot name'
        files[name] = keep(name, (raw / name).read_bytes())
    files['.gitattributes'] = keep('.gitattributes', b'*.json -text\n*.zip binary\n*.png binary\n*.tap -text\n')
    if (raw / 'node.tap').exists():
        files['node.tap'] = keep('node.tap', (raw / 'node.tap').read_bytes())
    keep('inventory.json', (json.dumps({'label': label, 'files': files}, indent=2) + '\n').encode())
    print('PASS:', label, len(report['sourceHashes']), 'source SHA-256;', len(report['shots']), 'screenshots;', target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('label')
    parser.add_argument('destination')
    args = parser.parse_args()
    freeze(args.label, args.destination)
