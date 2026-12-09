"""Offline acceptance of the sealed before/after pair, including world-space occlusion controls."""
from hashlib import sha256
import json
from pathlib import Path

d=Path(__file__).resolve().parents[2]/'docs/plans/T-063/evidence/materials'
reports=[]
for name in ['before','after']:
    base=d/name
    for path,digest in json.loads((base/'inventory.json').read_bytes())['files'].items():
        assert sha256((base/path).read_bytes()).hexdigest()==digest, path
    r=json.loads((base/'report.json').read_bytes());reports.append(r)
    assert r['runtimeClean'] and r['captureComplete'] and not r['warnings'] and not r['start']['missing']
    assert not r['start']['differences'] and r['safety']['browserClosed'] and r['safety']['serverClosed']
before,after=reports
assert before['gameRevision'].startswith('b348917')
assert {p:h for p,h in before['sourceHashes'].items() if p.startswith('tools/')} == {p:h for p,h in after['sourceHashes'].items() if p.startswith('tools/')}
assert before['start']['gfx']==after['start']['gfx'] and before['environment']['renderer']==after['environment']['renderer']
a,b=before['run'],after['run']
assert a['tree']['eye']==b['tree']['eye'] and a['tree']['target']==b['tree']['target'] and a['rebuild']['mapBatches']==b['rebuild']['mapBatches']
assert abs(a['tree']['directContribution']['mean'])<1 and b['tree']['directContribution']['mean']>10
assert b['rebuild']['classic']=='MeshBasicMaterial' and b['rebuild']['receive'] and b['rebuild']['treeDelta']['max']<=1
for pre,post in zip(a['foliage'],b['foliage'],strict=True):
    assert [pre[k] for k in ['type','yaw','visibleSamples']]==[post[k] for k in ['type','yaw','visibleSamples']]
    for key in ['sun','shadow','spot','spotShadow']:
        assert pre[key]['max']==0
        if post['type']=='classic': assert post[key]['max']==0
        else: assert post[key]['mean']>10
    assert post['returnControl']['max']==0
    for k in ['coveredVsAmbient','openVsSun']: assert post['split'][k]['max']<=1
    if post['type']=='map': assert post['split']['shadowSignal']['mean']>10
for pre,post in zip(a['wallAngles'],b['wallAngles'],strict=True):
    assert pre['eyeDegrees']==post['eyeDegrees'] and abs(post['luma']-pre['withoutSpec'])<=1 and post['specular']['max']<=1
assert a['wallAngles'][-1]['specular']['mean']>30 and b['mapFace']['fields']['noDirectSpec']['maxAbsRGB']<=1
print('PASS: High, both camera angles, two lights, partial cover, unlit, live rebuild and four material angles')
