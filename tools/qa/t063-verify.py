"""Verify portable T-063 experiment packets and the discriminating controls, without running the game."""
from hashlib import sha256
import argparse
import json
from math import dist
from pathlib import Path
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / 'docs/plans/T-063/evidence'
load = lambda p: json.loads(p.read_bytes())
digest = lambda p: sha256(p.read_bytes()).hexdigest()
def report(folder): return load(BASE / folder / 'report.json')

def verify():
    entries = packets = 0
    for index in BASE.rglob('inventory.json'):
        manifest = load(index)
        for name, h in manifest['files'].items():
            expected = h if isinstance(h, str) else h['sha256']
            assert digest(index.parent/name)==expected,(index,name)
            entries += 1
        packets += 1
    for file in BASE.rglob('report.json'):
        r=load(file)
        assert r['captureComplete'] and r['runtimeClean'],file
        assert not any(r[k] for k in ('errors','missing','warnings','harnessErrors','requestFailures')),file
        safe=r['safety']; assert safe['headless'] and safe['serverClosed'] and safe['browserClosed']
        assert not any(safe[k] for k in ('personalProfile','nativeInput','sound'))
        if (file.parent/'qa-source.zip').exists():
            hashes={}
            for archive in ('qa-source.zip','game-source.zip'):
                with ZipFile(file.parent/archive) as z:
                    for n in z.namelist():
                        assert n.startswith(('tools/qa/','game/js/','game/assets/tuning/')),n
                        hashes[n]=sha256(z.read(n)).hexdigest()
            assert hashes==r['sourceHashes'],file
    a=load(BASE/'aim/pre-integration-index.json'); assert digest(BASE/'aim'/a['archive'])==a['sha256']
    with ZipFile(BASE/'aim'/a['archive']) as z:
        assert {n:sha256(z.read(n)).hexdigest() for n in z.namelist()}==a['files']

    pre,post=(report('shadows/'+k)['run'] for k in ('before','after'))
    assert pre['fixture']['results']['near-only']['footprint']['changedAbove1']>1000
    assert post['coverage'][0]['vsNear']['max']<=1 and post['coverage'][-1]['vsFar']['max']<=1
    assert post['coverage'][0]['disagreement']['changedAbove1']>1000
    assert post['moving']['return']['max']==0 and not post['blobVisible']
    for r in (pre,post):
        lamp=r['actualLamp']; assert lamp['validated']>=100
        for i in range(2):
            assert lamp['peaks'][i]['open']>10 and lamp['peaks'][i]['returnControl']['max']<=1
            assert lamp['regions'][i][i]['max']<=1 and abs(lamp['regions'][1-i][i]['mean']-lamp['peaks'][i]['open'])<=1
    pre,post=(report('seams/'+k)['run'] for k in ('before','after'))
    assert pre['batches']==post['batches']
    for quality in ('outputs','hard'):
        for a,b in zip(pre[quality],post[quality],strict=True):
            assert (a['id'],a['gap'])==(b['id'],b['gap'])
            assert a['stats']['covered']['actual']==(a['id']=='outer-wall') and b['stats']['covered']['actual']==0
            if b['gap']:
                assert b['stats']['open']['n']>=100 and b['stats']['open']['actual']==1
            assert b['self']['core']['n']>2000 and b['self']['core']['max']<=1
    pre,post=(report('events/'+k)['run'] for k in ('published','after'))
    for event in ('pickup1','hide-wreck'):
        old=next(e for e in pre['events'] if e['name']==event);new=next(e for e in post['events'] if e['name']==event)
        assert old['newPrograms']>0 and old['followingGaps'][0]>500 and new['newPrograms']==0 and new['followingGaps'][0]<50
    assert post['boxDelta']==post['applied']==2 and post['cue']['endFrame']==20 and post['cue']['sharesSource'] and not post['cue']['transparent']
    cases=load(BASE/'aim/stock-muzzle.json')['cases']
    for hz in (30,60,144):
        metrics={r['mode']:r['summary']['stableX']['span'] for r in cases if r['hz']==hz}
        assert metrics['baseline']>10 and metrics['production']<1e-6
    for name in ('startup/final-A','startup/final-B'):
        sample=report(name)['run'];assert sample['first'] and not sum(x['newLinks'] for x in sample['first'])
        assert sample['frameLog']['summary']['elapsedMs']>=4000 and sample['frameLog']['summary']['drawIntervalMs']['max']<1000
    for name,high in [('delivery/final-uncapped',True),('delivery/final-vsync',False)]:
        windows=report(name)['run']['summary'];assert [x['limit'] for x in windows]==[30,0,0,30]
        for x in windows:
            assert 55<x['simHz']<65
            if x['limit']==30:assert 28<x['drawHz']<32
            elif high:assert x['drawHz']>65
            else:assert abs(x['drawHz']-x['rafHz'])<1
    for name in ('before','after'):
        j=report('match/'+name);assert len(j['run']['windows'])==3 and j['viewport']==[1920,1080] and not j['software']
        assert all(w['summary']['elapsedMs']>=30000 and w['canvas']==j['viewport'] for w in j['run']['windows'])
    pre,post=[report('route/'+k) for k in ('before','after')]
    qah=lambda r:{p:h for p,h in r['sourceHashes'].items() if p.startswith('tools/qa/')}
    assert qah(pre)==qah(post) and pre['start']['gfx']==post['start']['gfx'] and pre['start']['roster']==post['start']['roster']
    a,b=[r['framePacing']['trials'] for r in (pre,post)];common=min(len(t['applied']) for t in a+b)
    assert common>=1080 and len(a)==len(b)==3
    assert all(t['applied'][:common]==a[0]['applied'][:common] and t['events']==[{'tick':360,'nitro':True}] for t in a+b)
    for aa,bb in zip(a,b):
        positions=[dist(x['p'],y['p']) for x,y in zip(aa['positions'],bb['positions']) if x['tick']==y['tick']];assert len(positions)>=36 and max(positions)<.03
    moon=report('corpus')['run']['rows'][2];assert moon['name']=='moon-zero' and moon['commonSamples']>=100 and moon['moonSignal']>1 and moon['sunIntensity']==0
    for name in ('live','release-live'):
        live=load(BASE/name/'live-gfx.json');assert live['ok'] and len(live['checks'])==81 and all(c['pass'] for c in live['checks'])
        assert not any(live[k] for k in ('errors','missing','requestFailures')) and all('ApplyFXAA' in w for w in live['warnings'])
        with ZipFile(BASE/name/'inputs.zip') as z: assert {n:sha256(z.read(n)).hexdigest() for n in z.namelist()}==live['codeSHA256']
    tap=(BASE/'integration-node.tap').read_bytes();assert b'# pass 236' in tap and b'# fail 0' in tap
    tap=(BASE/'release/node.tap').read_bytes();assert b'# pass 237' in tap and b'# fail 0' in tap
    cold,warm=[report('first-fx/integration-held-'+a) for a in ['cold','warm']]
    assert cold['sourceHashes']==warm['sourceHashes'] and cold['run']['recipes']==warm['run']['recipes'] and len(cold['run']['recipes'])==61
    assert [r['run']['stats']['uploads'] for r in (cold,warm)]==[15,0]
    for name,is_normal in [('preload-before',False),('preload-after-A',True),('preload-after-B',True)]:
        r=report('first-fx/'+name)['run'];assert not r['stats']['readbacks'] and not r['stats']['links']
        assert ('pack:tank/smoke' in r['setup']['fxKeys'])==is_normal and ('pack:tank/smoke+' in r['setup']['fxKeys'])!=is_normal
        ops=[c['method'] for c in r['liveGL'] if any('fx.batch:pack:tank/smoke|blend=1' in t['owners'] for t in c.get('textures',[]))]
        assert ops==([] if is_normal else ['texStorage2D','texSubImage2D','generateMipmap'])
    release=report('release/events')['run'];assert release['applied']==release['boxDelta']==2 and release['cue']['endFrame']==20
    assert all(not e['newPrograms'] and e['followingGaps'][0]<50 for e in release['events'] if e['name'].startswith(('pickup','hide-wreck','respawn')))
    assert [r['style'] for r in report('release/network')['pickups']]==['classic','lit','gi']
    assert len(report('release/match')['run']['windows'])==3
    for name in ('fps-standard','fps-unlocked'):
        cells=report('release/'+name)['run']['summary'];assert all(55<r['simHz']<65 for r in cells)
        assert all(r['drawHz']>65 if name=='fps-unlocked' else abs(r['drawHz']-r['rafHz'])<1 for r in cells if r['limit']==0)
    print(f'PASS: {packets} inventories, {entries} SHA-256 entries; original experiment inputs, near/far, independent lamp, seams, events, real muzzle.')

def compare_git_game(revision,packets):
    def git(*a): return subprocess.check_output(['git','-C',str(ROOT),*a])
    rev=git('rev-parse','--verify','--end-of-options',revision+'^{commit}').decode().strip()
    paths=git('ls-tree','-r','--name-only',rev,'--','game/js','game/assets/tuning').decode().splitlines()
    # Git blobs are LF; source packets contain the exact bytes sent to Chromium
    # from Windows. Only normalize EOL for this additional semantic comparison.
    norm=lambda b:b.replace(b'\r\n',b'\n')
    modules={p:norm(git('show',rev+':'+p)) for p in paths}
    for packet in packets:
        with ZipFile(BASE/packet/'game-source.zip') as z:
            assert set(z.namelist())==set(paths),packet
            for p,h in modules.items(): assert norm(z.read(p))==h,(packet,p)
    print(f'PASS: {len(paths)} JS/tuning inputs in each of {len(packets)} integration runs match {rev} modulo CRLF.')

if __name__=='__main__':
    if not __debug__: raise SystemExit('Do not disable assertions with python -O')
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--game-at',metavar='COMMIT',help='compare the three accepted core snapshots to a Git revision')
    ap.add_argument('--release-at',metavar='COMMIT',help='compare final snapshots including corrected smoke preload to a Git revision')
    opt=ap.parse_args();verify()
    if opt.game_at: compare_git_game(opt.game_at,('match/after','events/integrated','final-network'))
    if opt.release_at: compare_git_game(opt.release_at,('release/match','release/events','release/network','release/fps-unlocked'))
