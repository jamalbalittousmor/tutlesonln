"""Freeze/check T-062 diagnostics. Default: verify the portable evidence, without starting a browser.
--raw additionally compares the original local output and working production file hashes.
--collect only builds the packet from the named *existing* raw runs; never overwrites different evidence.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import zipfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT/'docs/plans/T-062/evidence/light-study'
RAW = ROOT/'qa/out/t061'
NUM = ROOT/'qa/out/t062/light-research'
LABELS = ('high-study-01', 'high-optics-02', 'under-bridge-03', 'under-bridge-04', 'frame-light-05', 'prop-output-06')
FX_RUN = 'weapon-fx-07'
NUMBERS = ('arc', 'arc-reverse', 'camera-cues', 'fx-origin', 'proto-comparison')
# Tiles in reading order; 800x450 each, no resampling, labels or colour adjustment.
SHEETS = {
    'glint': ('high-optics-02', 2, ('low-side-beauty', 'low-side-noSpec', 'oblique-beauty', 'oblique-noSpec')),
    'rail': ('high-optics-02', 2, ('rail-as-shipped', 'rail-strip-control')),
    'bridge': ('under-bridge-04', 2, ('bridge-contact-zero', 'bridge-contact-on')),
    'lamp': ('under-bridge-04', 2, ('lamp-dark', 'lamp-shipped', 'lamp-test-shadow', 'lamp-test-moved')),
}

def require(condition, message):
    if not condition:
        raise ValueError(message)

def digest(data):
    return sha256(data).hexdigest()

def keep(name, data):
    path = DEST/name
    if path.exists():
        require(path.read_bytes() == data, f'Not replacing different evidence: {name}')
    else:
        path.write_bytes(data)
    return digest(data)

def qa_zip(labels):
    buf = BytesIO()
    with zipfile.ZipFile(buf, 'w') as archive:
        for label in labels:
            for src in sorted((RAW/label/'source').glob('*.mjs')):
                archive.writestr(zipfile.ZipInfo(label+'/'+src.name), src.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    return buf.getvalue()

def collect():
    DEST.mkdir(parents=True, exist_ok=True)
    files, tiles = {}, {}
    for label in LABELS:
        files[label+'.json'] = keep(label+'.json', (RAW/label/'report.json').read_bytes())
    for name in NUMBERS:
        files[name+'.json'] = keep(name+'.json', (NUM/(name+'.json')).read_bytes())
    files['qa-sources.zip'] = keep('qa-sources.zip', qa_zip(LABELS))
    for name, (label, cols, shots) in SHEETS.items():
        sheet = Image.new('RGB', (800*cols, 450*((len(shots)+cols-1)//cols)))
        tiles[name] = []
        for i, shot in enumerate(shots):
            raw = (RAW/label/(shot+'.png')).read_bytes()
            with Image.open(BytesIO(raw)) as original:
                require(original.size == (800,450), f'Unexpected {label}/{shot} dimensions')
                im = original.convert('RGB')
            sheet.paste(im, ((i%cols)*800, (i//cols)*450))
            tiles[name].append(dict(run=label, shot=shot, pngSHA256=digest(raw), rgbSHA256=digest(im.tobytes())))
        out = BytesIO(); sheet.save(out, 'WEBP', lossless=True, method=4)
        files[name+'.webp'] = keep(name+'.webp', out.getvalue())
    keep('inventory.json', (json.dumps(dict(files=files, tiles=tiles), indent=2)+'\n').encode())
    # Supplement rather than rewriting the sealed optics/pacing inventory.
    supplement = {FX_RUN+'.json':keep(FX_RUN+'.json',(RAW/FX_RUN/'report.json').read_bytes()),
                  'fx-qa-source.zip':keep('fx-qa-source.zip',qa_zip([FX_RUN]))}
    keep('fx-inventory.json',(json.dumps(supplement,indent=2)+'\n').encode())

def verify(raw):
    inv = json.loads((DEST/'inventory.json').read_bytes())
    expected = {n+'.json' for n in (*LABELS,*NUMBERS)} | {n+'.webp' for n in SHEETS} | {'qa-sources.zip'}
    require(set(inv['files']) == expected, 'Incomplete file inventory')
    supplement = json.loads((DEST/'fx-inventory.json').read_bytes())
    require(set(supplement)=={FX_RUN+'.json','fx-qa-source.zip'},'Incomplete FX supplement')
    for name, check in (inv['files']|supplement).items():
        require(digest((DEST/name).read_bytes()) == check, name)
    qa_count = 0
    with zipfile.ZipFile(DEST/'qa-sources.zip') as optics, zipfile.ZipFile(DEST/'fx-qa-source.zip') as fx:
        require(optics.testzip() is None and fx.testzip() is None, 'Damaged QA archive')
        for label in (*LABELS,FX_RUN):
            archive=fx if label==FX_RUN else optics
            data = (DEST/(label+'.json')).read_bytes(); report = json.loads(data); safety = report['safety']
            require(report['label']==label and report['runtimeClean'] and not report['warnings'], label)
            require(safety['headless'] and safety['browserClosed'] and safety['serverClosed'] and not safety['personalProfile'] and not safety['nativeInput'] and not safety['sound'], label+' safety')
            require(report['captureComplete'] == (label != 'high-study-01'), label+' capture status')
            require(not report['start']['differences'] and not report['start']['missing'], label+' setup')
            if label=='under-bridge-03':
                require(report['underBridge']['sets']['normal']['near']['at65']['mean'] is None, 'Expected rejected readback')
            if label==FX_RUN:
                rows=report['arsenalTrace']['rows']
                require(len({r['weapon'] for r in rows})==9 and len(rows)==11 and all(r['sprites'] and not r['missing'] for r in rows),'Incomplete runtime FX trace')
            if raw:
                require((RAW/label/'report.json').read_bytes()==data, label+' changed JSON')
            for path, check in report['sourceHashes'].items():
                if path.startswith('tools/qa/'):
                    require(digest(archive.read(label+'/'+Path(path).name))==check, label+' '+path); qa_count+=1
                elif raw:
                    require(digest((ROOT/path).read_bytes())==check, 'Changed production input '+path)
    count=0
    for name,(label,cols,shots) in SHEETS.items():
        parts=inv['tiles'][name]
        require([p['shot'] for p in parts]==list(shots), name+' tile list')
        with Image.open(DEST/(name+'.webp')) as im:
            require(im.size==(cols*800,450*((len(parts)+cols-1)//cols)),name+' size')
            for i,part in enumerate(parts):
                x=(i%cols)*800; y=(i//cols)*450
                tile=im.crop((x,y,x+800,y+450)).convert('RGB')
                require(part['run']==label and digest(tile.tobytes())==part['rgbSHA256'],name+' RGB'); count+=1
                if raw:
                    data=(RAW/label/(part['shot']+'.png')).read_bytes()
                    require(digest(data)==part['pngSHA256'] and Image.open(BytesIO(data)).convert('RGB').tobytes()==tile.tobytes(), name+' raw PNG')
    if raw:
        for name in NUMBERS:
            require((DEST/(name+'.json')).read_bytes()==(NUM/(name+'.json')).read_bytes(),name+' raw')
    print(f'PASS: {len(LABELS)+1} browser reports, {qa_count} versioned QA source entries, {count} exact RGB tiles, {len(NUMBERS)} numerical/source datasets. Raw comparison: {raw}.')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--collect',action='store_true');p.add_argument('--raw',action='store_true');options=p.parse_args()
    if options.collect: collect()
    verify(options.raw)
