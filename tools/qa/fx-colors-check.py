"""Check engineering FX tints against the frozen PNG measurement record; no image imports."""
from hashlib import sha256
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
record = json.loads((ROOT / 'docs/plans/T-062/evidence/stage-4/fx-colors.json').read_bytes())
source = (ROOT / 'game/js/gfx/fxProfiles.js').read_text(encoding='utf-8')
checked = set()
for table, kind in [('RAIL_CHARGE_RGB', 'railCharge'), ('RAIL_BEAM_RGB', 'railBeam'), ('TWINS_RGB', 'twinsProjectile')]:
    match = re.search(r'export const ' + table + r' = Object.freeze\(\[([\s\S]*?)\]\.map', source)
    assert match, table
    rows = [json.loads(re.sub(r'(?<!\d)\.(\d)', r'0.\1', row))
            for row in re.findall(r'\[[^\[\]]+\]', match.group(1))]
    assert len(rows) == 4, table
    for mod, row in enumerate(rows):
        entry = record[kind][str(mod)]
        assert row == entry['normalized'], (table, mod)
        for item in entry.get('layers', [entry.get('source')]):
            file = ROOT / item['path']
            assert sha256(file.read_bytes()).hexdigest() == item['sha256'], str(file)
            checked.add(item['path'])
print('PASS: 12 colour profiles and', len(checked), 'PNG SHA-256 match the measured record')
