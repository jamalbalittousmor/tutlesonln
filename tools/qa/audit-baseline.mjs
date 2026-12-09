// T-061 diagnostic baseline. HEADLESS ONLY; no native input or personal profile.
// node tools/qa/audit-baseline.mjs --label baseline-01 [--software]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { installBrowserHarness } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2), value = key => args[args.indexOf(key) + 1];
const label = args.includes('--label') ? value('--label') : 'baseline-01';
const focus = args.includes('--focus') ? value('--focus') : 'full';
const gameRevision = args.includes('--game-revision') ? value('--game-revision') : null;
// Explicit registry: no arbitrary paths from CLI or page content.
const audit63 = {t063shadows:'t063-shadows.mjs', t063events:'t063-events.mjs',
  t063aim:'t063-aim.mjs', t063materials:'t063-materials.mjs', t063delivery:'t063-delivery.mjs',
  t063seams:'t063-seams.mjs', t063match:'t063-match.mjs', t063shape:'t063-shape.mjs',
  t063contact:'t063-contact.mjs', t063startup:'t063-startup.mjs', t063card:'t063-card.mjs',
  t063firstfx:'t063-firstfx.mjs',t063firstfxwarm:'t063-firstfx.mjs',t063firstfxnatural:'t063-firstfx.mjs',
  t063corpus:'t063-corpus.mjs',t063shapeenv:'t063-shape.mjs'};
const module63 = Object.hasOwn(audit63,focus) ? audit63[focus] : null;
const studyBlocks = {
  ...(module63 ? {[focus]:[focus==='t063shapeenv'?'environmentShape':'run']} : {}),
  materials: ['pacing', 'headlamp', 'materials', 'rail'], optics: ['headlamp', 'materials', 'rail'],
  bridge: ['underBridge', 'headlamp'], budget: ['drivingPacing', 'lampBudget'], surface: ['outputPaths', 'propFace'],
  arsenal: ['arsenalTrace'],
  cadence: ['liveCadence'],
  stage2: ['stageTwo'],
  stage3spec: ['stage3spec'],
  stage3contact: ['stage3contact'],
  stage3lamp: ['stage3lamp'],
  stage3budget: ['lampBudget'],
  stage3final: ['stage3spec','stage3contact','stage3lamp','lampBudget'],
  stage4line: ['railLine'],
  stage4fx: ['railPhases','twinsFlight'],
  stage4: ['railLine','railPhases','twinsFlight'],
  stage4warm: ['railWarm'],
  stage5pacing: ['framePacing'],
  stage5camera: ['cameraChoices'],
  stage5focus: ['realFocus'],
};
const study = Object.hasOwn(studyBlocks, focus);
const stage4 = focus.startsWith('stage4');
const stage5 = focus.startsWith('stage5');
const stage1 = ['stage1','stage1net','stage3net'].includes(focus);
if (!study && !stage1 && !['full', 'visual', 'lighting','stage4net','stage5net'].includes(focus)) throw Error('Unknown focus');
if (!/^[a-zA-Z0-9_-]+$/.test(label)) throw Error('Invalid label');
const out = path.join(root, 'qa/out/t061', label);
if (fs.existsSync(path.join(out, 'report.json'))) throw Error('Choose a new label; existing evidence is immutable.');
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(out, 'source'), { recursive: true });
const qaSourceFiles=['audit-page.mjs','audit-baseline.mjs','browserHarness.mjs',
   ...(study?['light-study.mjs']:[]),
   ...(module63?[module63]:[]),
  ...(stage4?['stage-four.mjs','effects.test.mjs','rail-light.test.mjs','gameModules.mjs','game-loader.mjs']:[]),
  ...(stage5?['stage-five.mjs','stage-five-network.test.mjs','camera-physics-samples.test.mjs','gameModules.mjs','game-loader.mjs']:[]),
   ...(focus==='cadence'||(stage5&&study)||module63?['frame-recorder.js']:[])];
for(const file of qaSourceFiles)fs.copyFileSync(path.join(root,'tools/qa',file),path.join(out,'source',file));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const pinnedRevision=gameRevision?execFileSync('git',['rev-parse','--verify',gameRevision+'^{commit}'],{cwd:root,encoding:'utf8'}).trim():null;
const sourceFiles = execFileSync('git', pinnedRevision?['ls-tree','-r','--name-only',pinnedRevision,'--','game/js','game/assets/tuning']:
  ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'game/js', 'game/assets/tuning'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
// Hash the copied QA bytes, which are also the ones served for this run.
const sourceHashes = Object.fromEntries(qaSourceFiles.map(f=>['tools/qa/'+f,createHash('sha256').update(fs.readFileSync(path.join(out,'source',f))).digest('hex')]));
const gameInputs=new Map();
// Serve a coherent in-memory snapshot for this run, even while another worker
// edits the checkout. A pinned revision permits paired before/after experiments.
for(const relative of [...new Set(sourceFiles)]){
  const bytes=pinnedRevision?execFileSync('git',['show',pinnedRevision+':'+relative],{cwd:root,maxBuffer:10*1024*1024}):fs.readFileSync(path.join(root,relative));
  gameInputs.set(relative,bytes);sourceHashes[relative]=createHash('sha256').update(bytes).digest('hex');
  const saved=path.join(out,'source',relative);fs.mkdirSync(path.dirname(saved),{recursive:true});fs.writeFileSync(saved,bytes);
}
const report = { label, focus, revision, started: new Date().toISOString(), node: process.version,
  gameRevision:pinnedRevision,sourceSnapshot:true,
  sourceInventory:{game:[...gameInputs.keys()],qa:qaSourceFiles.map(f=>'tools/qa/'+f),scope:'Game JS/tuning and listed QA files; original assets and bundled libraries remain local checkout inputs.'},
  os: { platform: os.platform(), release: os.release(), cpu: os.cpus()[0]?.model, cores: os.cpus().length },
   viewport: focus==='t063match'?[1920,1080]:[800,450], dpr: 1, seed: 6201, sourceHashes,
  safety: { headless: true, personalProfile: false, nativeInput: false, sound: false, maxPages: 1,
    renderSamplesPerVariant: 10, pauseBetweenSamplesMs: 80 },
  errors: [], warnings: [], errorStages: [], missing: [], requestFailures: [], harnessErrors: [], observations: [], shots: [], loads: [], renders: [] };
let stage = 'boot';
const save = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
const note = (name, data) => { report.observations.push({ name, data }); console.log(`[audit] ${name} ${JSON.stringify(data).slice(0, 600)}`); save(); };
const quantiles = samples => {
  const a = samples.filter(Number.isFinite).sort((a, b) => a - b);
  const q = p => a[Math.min(a.length - 1, Math.floor(p * a.length))] ?? null;
  return { n: a.length, min: a[0] ?? null, p50: q(.5), p95: q(.95), max: a.at(-1) ?? null };
};
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.3ds': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  try {
    let tail = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    if (tail === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    let file;
    if (tail === '/__qa/audit-page.mjs') file = path.join(root, 'tools/qa/audit-page.mjs');
    else if (study && tail === '/__qa/light-study.mjs') file=path.join(root,'tools/qa/light-study.mjs');
    else if (stage4 && tail === '/__qa/stage-four.mjs') file=path.join(root,'tools/qa/stage-four.mjs');
    else if (stage5 && tail === '/__qa/stage-five.mjs') file=path.join(root,'tools/qa/stage-five.mjs');
    else if (module63 && tail === '/__qa/'+module63) file=path.join(root,'tools/qa',module63);
    else {
      if (tail.endsWith('/')) tail += 'index.html';
      file = path.resolve(root, 'game', '.' + tail);
      if (!file.startsWith(path.join(root, 'game') + path.sep)) { res.writeHead(403); res.end(); return; }
    }
    const relative=path.relative(root,file).split(path.sep).join('/');
    if(relative.startsWith('game/js/')||relative.startsWith('game/assets/tuning/')){
      const bytes=gameInputs.get(relative);if(!bytes){res.writeHead(404);res.end();return;}
      res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(bytes);return;
    }
    if(relative.startsWith('tools/qa/'))file=path.join(out,'source',path.basename(file));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(500); res.end(); }
});
let browser, page, watchdog;
const qa = (pg, method, ...args) => pg.evaluate(async ({ method, args }) => await window.qa[method](...args), { method, args });
async function call(method, ...args) { return qa(page, method, ...args); }
async function shot(name, pg = page) {
  stage = name;
  const { png, metrics } = await qa(pg, 'capture', name), file = `${name}.png`;
  fs.writeFileSync(path.join(out, file), Buffer.from(png, 'base64'));
  report.shots.push({ name, file, metrics }); save(); return metrics;
}
async function load(map, bots = 0, classic = false) {
  const result = await call('load', map, bots, classic); report.loads.push(result);
  note('load', { map, bots, classic, readyMs: result.readyMs, navMs: result.nav.ms, navCasts: result.navCasts,
    texturesWithoutImageAtPlay: result.texturesWithoutImageAtPlay });
}
function insist(condition, message) { if (!condition) throw Error(message); }
async function stageOne(context, init) {
  if(!['stage1net','stage3net'].includes(focus)) {
  stage = 'stage1-nav';
  for (let i=0;i<3;i++) await load('summer_2042',0,true);
  insist(report.loads.every(x=>x.navCasts===0 && !x.spans.some(s=>s.name==='NavGrid.build')), 'Nav built without bots');
  stage = 'stage1-sun';
  await load('summer_2042'); await call('bridgePose');
  const initial=await call('lightDirections'); await shot('sun-no-shadows-initial');
  await call('graphics',{gShadows:1024}); await shot('sun-shadows-on');
  await call('graphics',{gShadows:0}); await shot('sun-no-shadows-return');
  const restored=await call('lightDirections'), diff=await call('compare','sun-no-shadows-initial','sun-no-shadows-return');
  note('sun-stage1',report.lightDirection={initial,restored,diff});
  insist(initial.sun.every((x,i)=>Math.abs(x-initial.intended[i])<1e-6) && diff.changedPixels===0,'Sun depends on shadow history');
  report.pickups=[];
  for(const style of ['classic','lit','gi']) {
    await call('pickupStart',style); const peak=await call('advance',(await call('pickupPeakFrame'))-1), pixels=await call('pickupVisibility');
    await shot('pickup-'+style+'-peak'); const end=await call('advance',67); await call('pickupEnd');
    report.pickups.push({style,peak,pixels,end}); note('pickup-stage1',{style,pixels,peak});
    insist(peak.events.length===1 && peak.taken && peak.originalRemoved && pixels.changedPixels>1000 && !end.attached,'Offline pickup: '+style);
  }
  report.reload=[];
  for(const turret of ['ricochet','railgun']) {
    stage='reload-'+turret; await call('graphics'); await call('equip',turret); await call('beginShot'); await call('advance',turret==='railgun'?70:10);
    const r=await call('snapshotSequence',turret==='railgun'?360:150);report.reload.push(r);note('reload-stage1', r);
    insist(!r.invalid && r.minReload===0,'Invalid weapon snapshot: '+turret);
  }
  await page.evaluate(()=>__app.leaveBattle(true,true,true));
  }
  stage='stage1-local-session';
  // Open the guest only for the local transport portion; no simultaneous automatic renders.
  const guest=await context.newPage(); report.safety.maxPages=2;
  await init(guest,'guest');
  for(const pg of [page,guest]) {
    await pg.evaluate(async()=>{window.qa ||= await import('/__qa/audit-page.mjs'); qa.graphics({gMSAA:2}); __app.goNet();});
    const env=await qa(pg,'info'); insist(env.manual && env.fullscreenBlocked && env.harnessLocked && env.audioVolume===0,'Network harness safety');
  }
  const code=await page.evaluate(async()=>{
    __net.setIdentity({name:'QA host',loadout:{hull:'hornet',hullMod:3,turret:'ricochet',turretMod:3,paint:'colormap',skin:null},rank:12});
    await __net.host('QA host',{transport:'local',mapId:'summer_2042',mode:'DM',bots:1,timeLimit:10,supplies:'all'}); return __net.code;
  });
  await guest.evaluate(code=>__net.join(code,'QA guest'),code);
  await page.waitForFunction(()=>__net.players.size===2);
  await page.evaluate(()=>__net.startMatch());
  const playing=pg=>pg.waitForFunction(()=>__app.battle?.netSync && __net.localJoined && __app.battle.state==='play');
  await playing(page);
  await guest.evaluate(()=>__net.enterMatch()); await playing(guest);
  const hostNav=await call('navState'), guestNav=await qa(guest,'navState');
  note('local-nav',report.localNav={host:hostNav,guest:guestNav});
  insist(hostNav.bots===1 && hostNav.navReady && guestNav.bots===0 && guestNav.replicas===1 && !guestNav.nav && !guestNav.navCalls && !guestNav.navCasts,'Nav ownership for local network');
  await page.evaluate(async()=>{const b=__app.battle; b.bonuses.timer=1e6; b.cfg.gold=false; await qa.advanceNetwork(30); b.bots.length=0; qa.bridgePose();});
  await call('pickupWatch'); await qa(guest,'pickupWatch'); await call('placePickup','armorup');
  const pickupPeak=await call('pickupPeakFrame');await call('advanceNetwork',pickupPeak);
  note('host-before-pickup-wait',await page.evaluate(()=>({effect:qa.pickupState(),frame:__app.battle.frameNo, paused:__app.battle.paused,uiPaused:__app.battle.uiPaused,tanks:__app.battle.tanks.map(t=>({id:t.netId,p:t.root.position.toArray(),ghost:t.ghost,da:t.effects.da})),seq:__app.battle.netSync.seq})));
  try { await guest.waitForFunction(()=>qa.pickupState().meshes===1 && __net.activeSnapshot?.tanks.some(t=>t.effects.da>0),null,{timeout:5000}); }
  catch(e){note('guest-pickup-timeout',await guest.evaluate(()=>({effect:qa.pickupState(),state:__net.state,joined:__net.localJoined,entering:__net.entering,snapshot:__net.activeSnapshot})));throw e;}
  const view=await page.evaluate(()=>({eye:__app.battle.cam.position.toArray(), at:__app.battle.tcam.focus.toArray(),fov:__app.battle.cam.fov}));
  await qa(guest,'camera',view.eye,view.at,view.fov);
  await qa(guest,'advance',pickupPeak);
  report.localPickup={};
  for(const [role,pg] of [['host',page],['guest',guest]]) {
    const peak=await qa(pg,'pickupState'), pixels=await qa(pg,'pickupVisibility');
    await shot('pickup-'+role+'-peak',pg);
    const end=await qa(pg,'advance',67); report.localPickup[role]={peak,pixels,end}; save();
    insist(peak.meshes===1 && pixels.changedPixels>1000 && !end.attached,'Network pickup: '+role+' '+JSON.stringify(pixels));
  }
  insist(report.localPickup.host.peak.events.length===1 && report.localPickup.guest.peak.events.length===0,'Pickup ran as gameplay on the guest');
  // Use the ordinary host weapon and snapshot pipeline through at least one full reload.
  const from=await guest.evaluate(()=>__net.activeSnapshot.tick);
  const done=await page.evaluate(async()=>{
    const b=__app.battle, w=b.player.weapon, seq=b.netSync.seq;
    if(w.id!=='ricochet') throw Error('Expected Ricochet on the wire, got '+w.id);
    qa.beginShot(); const armed=w.reload>0;
    await qa.advanceNetwork(180);
    return {armed,reload:w.reload,tick:b.netTick,frames:b.netSync.seq-seq};
  });
  await guest.waitForFunction(tick=>__net.activeSnapshot.tick>=tick-4,done.tick);
  const end=await guest.evaluate(()=>({tick:__net.activeSnapshot.tick,reload:__net.activeSnapshot.tanks.find(t=>t.id===__net.hostId)?.w.reload ?? __net.activeSnapshot.tanks.find(t=>t.card.peerId===__net.hostId)?.w.reload}));
  note('local-reload',report.localReload={from,done,end});
  insist(done.armed && done.frames>20 && done.reload===0 && end.reload===0 && end.tick>from,'Reload did not replicate');
  if(focus==='stage3net'){
    report.localHeadlight={};
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const state=await pg.evaluate(async()=>{
        const b=__app.battle,p=b.player;
        qa.graphics({gLit:true,gShadows:512,gDynLights:true});
        p.setHeadlights(true);
        __app.R.frameNo=32;__app.R.render(b.scene,b.cam);
        const enabled={on:p.headlights,power:p.headlight.intensity,shadow:p.headlight.castShadow,
          map:p.headlight.shadow.mapSize.toArray(),allocated:!!p.headlight.shadow.map,
          spots:b.tanks.filter(t=>t.headlight?.intensity>0).length};
        __app.settings.set('pHeadlights',false);
        const disabled={power:p.headlight.intensity,shadow:p.headlight.castShadow};
        __app.settings.set('pHeadlights',true);p.setHeadlights(true);
        return {enabled,disabled};
      });
      report.localHeadlight[role]=state;
      insist(state.enabled.shadow && state.enabled.power>0 && state.enabled.allocated && state.enabled.spots===1 && state.enabled.map.every(x=>x===512) && state.disabled.power===0 && !state.disabled.shadow,'Network local headlight policy: '+role);
    }
    await page.evaluate(async()=>{
      const b=__app.battle;for(const t of b.tanks.filter(t=>t.netPeer))b.kill(t,t,'smoky');
      await qa.advanceNetwork(12);
    });
    await guest.waitForFunction(()=>__net.activeSnapshot?.tanks.some(t=>t.card.peerId===__net.selfId && !t.alive));
    await qa(guest,'advance',1);
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const death=await pg.evaluate(()=>{const p=__app.battle.player;return {alive:p.alive,power:p.headlight.intensity,shadow:p.headlight.castShadow,requested:p.headlights};});
      report.localHeadlight[role].death=death;
      insist(!death.alive && !death.requested && death.power===0 && !death.shadow,'Headlight remains after death: '+role);
    }
    note('local-headlight',report.localHeadlight);
  }
  await guest.evaluate(()=>__net.leave()); await guest.close(); await page.evaluate(()=>__net.leave());
}
async function stageFourNetwork(context,init){
  stage='stage4-local-session';const guest=await context.newPage();report.safety.maxPages=2;
  try{
    await init(guest);
    for(const pg of [page,guest])await pg.evaluate(()=>{
      qa.graphics({gLit:true,gAO:'gtao',gContactShadows:true,gDynLights:true,gFx:'high'});__app.goNet();
    });
    const code=await page.evaluate(async()=>{
      __net.setIdentity({name:'QA rail host',loadout:{hull:'hornet',hullMod:3,turret:'railgun',turretMod:3,paint:'colormap',skin:null},rank:12});
      await __net.host('QA rail host',{transport:'local',mapId:'summer_2042',mode:'DM',bots:0,timeLimit:10,supplies:'all'});return __net.code;
    });
    await guest.evaluate(async code=>{
      __net.setIdentity({name:'QA twins guest',loadout:{hull:'hornet',hullMod:3,turret:'twins',turretMod:3,paint:'colormap',skin:null},rank:12});
      await __net.join(code,'QA twins guest');
    },code);
    await page.waitForFunction(()=>__net.players.size===2);await page.evaluate(()=>__net.startMatch());
    const playing=pg=>pg.waitForFunction(()=>__app.battle?.netSync&&__net.localJoined&&__app.battle.state==='play');
    await playing(page);await guest.evaluate(()=>__net.enterMatch());await playing(guest);
    for(const pg of [page,guest])await pg.evaluate(()=>{
      const b=__app.battle;b.bonuses.timer=1e6;b.cfg.gold=false;window.__stage4Shots=[];
      const rail=b.fx.rail,original=rail.shot;rail.shot=function(event,age=0){
        const accepted=original.call(this,event,age);__stage4Shots.push({event:structuredClone(event),age,accepted});return accepted;
      };
    });
    const advanceBoth=async frames=>{
      for(let left=frames;left>0;left-=4){const n=Math.min(left,4);await call('advanceNetwork',n);await qa(guest,'advance',n);}
    };
    await advanceBoth(20);
    await page.evaluate(()=>{
      const b=__app.battle;for(const [i,t] of b.tanks.entries()){
        t.spawn(new t.curPos.constructor(i*10,45,0),0);t.activate();t.update(0,1);
      }b.fx.clear();qa.camera([8,51,12],[0,46,-5],55);
    });
    await advanceBoth(8);
    const duration=await page.evaluate(()=>__app.battle.player.weapon.s.charge);
    await call('beginShot');await advanceBoth(Math.floor(duration*.6*60));
    report.localRail={charge:{}};
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const state=await pg.evaluate(()=>{
        const b=__app.battle,t=b.tanks.find(t=>t.loadout.turret==='railgun'),q=t&&b.fx.rail.charges.get(t.weapon);
        return {phase:t?.weapon.charge,present:!!q,particles:q?.particles.length,color:q?.color.toArray(),
          lights:b.fx.lights.filter(l=>l.intensity>0).map(l=>({power:l.intensity,color:l.color.toArray()}))};
      });report.localRail.charge[role]=state;
      insist(state.present&&state.particles===4,'Network charge not restored on '+role+' '+JSON.stringify(state));
    }
    await advanceBoth(Math.ceil(duration*.4*60)+4);
    await guest.waitForFunction(()=>__stage4Shots.some(x=>x.accepted));
    report.localRail.shots={};
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const row=await pg.evaluate(()=>{
        const b=__app.battle,records=__stage4Shots.filter(x=>x.accepted),record=records[0];
        const count=()=>[...b.fx.batches.values()].reduce((n,q)=>n+q.list.filter(p=>p.t<p.life).length,0);
        const before=count();b.netSync.effect(record.event);const after=count();
        const late={...record.event,shotSeq:record.event.shotSeq+10000,tick:Math.max(0,(b.netSync.latest?.tick??b.netTick)-60)};
        // Only the guest has a snapshot timeline. Host dedup is still tested above.
        let expired=null;if(b.netClient){const n=count();b.netSync.effect(late);expired={before:n,after:count()};}
        return {record,acceptedBeforeReplay:records.length,duplicate:{before,after},expired,
          activeSegments:b.fx.rail.segments.filter(s=>s.age<s.life).map(s=>({key:s.key,start:s.start.toArray(),end:s.end.toArray(),color:s.color.toArray(),age:s.age}))};
      });
      report.localRail.shots[role]=row;
      insist(row.acceptedBeforeReplay===1&&row.duplicate.before===row.duplicate.after&&(!row.expired||row.expired.before===row.expired.after),'Network shot duplicate/expiry '+role);
      await shot('rail-network-'+role,pg);
    }
    insist(JSON.stringify(report.localRail.shots.host.record.event)===JSON.stringify(report.localRail.shots.guest.record.event),'Host/guest rail payload differs');
    note('local-rail-stage4',report.localRail);
    // Hold the guest trigger through actual input delivery, then release it.
    await guest.evaluate(()=>{__input.enabled=true;__input.down.add('Space');qa.advance(1);});
    await advanceBoth(12);
    report.localTwins={};
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const state=await pg.evaluate(()=>{
        const b=__app.battle,projectiles=b.netClient?[...b.netSync.projectiles.values()]:b.projectiles.list;
        return {projectiles:projectiles.filter(p=>p.weapon==='twins'||p.owner?.loadout.turret==='twins').map(p=>{
          const lamp=b.fx.lights.find(l=>l.userData.owner===p&&l.intensity>0);
          return {pos:(p.sprite?.pos??p.pos).toArray(),light:lamp?.position.toArray(),color:lamp?.color.toArray(),power:lamp?.intensity};
        }),pool:b.fx.lights.length};
      });report.localTwins[role]=state;
      insist(state.projectiles.length>0&&state.projectiles.every(p=>p.power>0&&p.light.every((x,i)=>Math.abs(x-p.pos[i])<1e-4)),'Guest Twins projectile light '+role+' '+JSON.stringify(state));
    }
    await guest.evaluate(()=>{__input.down.delete('Space');qa.advance(1);});
    await advanceBoth(100);
    for(const [role,pg] of [['host',page],['guest',guest]]){
      const expired=await pg.evaluate(()=>{
        const b=__app.battle;return {segments:b.fx.rail.segments.filter(s=>s.age<s.life).length,
          projectiles:b.netClient?b.netSync.projectiles.size:b.projectiles.list.length};
      });report.localTwins[role].expired=expired;insist(!expired.segments&&!expired.projectiles,'Network transient not removed '+role);
    }
    note('local-twins-stage4',report.localTwins);
  }finally{
    await guest.evaluate(()=>__net.leave()).catch(()=>{});await guest.close();await page.evaluate(()=>__net.leave());
  }
}
async function stageFiveNetwork(context,init){
  stage='stage5-local-session';const guest=await context.newPage();report.safety.maxPages=2;
  try{
    await init(guest);
    for(const pg of [page,guest])await pg.evaluate(()=>{qa.graphics({gLit:true,gDynLights:true});__app.goNet();});
    const code=await page.evaluate(async()=>{
      __net.setIdentity({name:'QA fixed host',loadout:{hull:'hornet',hullMod:3,turret:'ricochet',turretMod:3,paint:'colormap',skin:null},rank:12});
      await __net.host('QA fixed host',{transport:'local',mapId:'summer_2042',mode:'DM',bots:0,timeLimit:10,supplies:'all'});return __net.code;
    });
    await guest.evaluate(async code=>{__net.setIdentity({name:'QA fixed guest',loadout:{hull:'hornet',hullMod:3,turret:'ricochet',turretMod:3,paint:'colormap',skin:null},rank:12});await __net.join(code,'QA fixed guest');},code);
    await page.waitForFunction(()=>__net.players.size===2);await page.evaluate(()=>__net.startMatch());
    const playing=pg=>pg.waitForFunction(()=>__app.battle?.netSync&&__net.localJoined&&__app.battle.state==='play');
    await playing(page);await guest.evaluate(()=>__net.enterMatch());await playing(guest);
    for(const pg of [page,guest])await pg.evaluate(()=>{const b=__app.battle;b.bonuses.timer=1e6;b.cfg.gold=false;__input.clear();});
    await page.waitForFunction(()=>__app.battle.tanks.filter(t=>t.netPeer).length===2);
    await call('advanceNetwork',24);
    await guest.waitForFunction(()=>__app.battle.tanks.length===2&&__app.battle.netSync.latest?.tick>=24);
    // Keep the host still while collecting unacknowledged predicted ticks.
    // Corrections below travel through the real snapshot channel, including replay.
    const publish=()=>page.evaluate(()=>{const s=__app.battle.netSync;s.snapAcc=1;s.afterFrame(0);return s.seq;});
    const receive=seq=>guest.waitForFunction(seq=>__app.battle.netSync.latest?.seq>=seq,seq);
    report.stage5Network={transport:'LocalTransport / BroadcastChannel',cases:[],limitations:'Controlled manual frames and localhost delivery; no packet-loss/WAN latency or human handling claim. Snapshots are sent through the production producer/session/transport; only phase timing and short initial supply durations are fixture controlled.'};
    for(const duration of [.01,.02]){
      await page.evaluate(duration=>{const b=__app.battle,t=b.tanks.find(t=>t.netPeer&&!t.isPlayer);Object.assign(t.effects,{dd:duration,da:duration,nitro:duration});t.netAppliedSeq=0;},duration);
      await receive(await publish());
      await guest.evaluate(async()=>{
        const b=__app.battle,s=b.netSync,t=b.player;__input.enabled=true;__input.down.add('KeyA');
        b.app.settings.set('cSteerSmooth',.5);if(b.steering)b.steering.reset();s.acc=0;s.sendAcc=1;s.history.clear();
        window.__s5={phase:'predict',filterTicks:0,applied:[],sent:[],aged:0,cameraStart:b.tcam.motion.sampleCount};
        b.frame(0);__input.endFrame();
        if(!b.__s5Wrapped){
          const advance=b.steering.advance.bind(b.steering);b.steering.advance=dt=>{__s5.filterTicks++;return advance(dt);};
          const physical=t.physicsStep.bind(t);t.physicsStep=dt=>{__s5.applied.push({phase:__s5.phase,steer:t.input.steer,effects:{...t.effects}});return physical(dt);};
          const age=t.ageSupplyEffects.bind(t);t.ageSupplyEffects=dt=>{__s5.aged++;return age(dt);};
          const send=s.session.sendInput.bind(s.session);s.session.sendInput=command=>{const result=send(command);__s5.sent.push({seq:s.session.seq,input:{...command}});return result;};
          b.__s5Wrapped=true;
        }
        // A synchronous multi-tick burst intentionally drops volatile writes
        // while LocalTransport's previous Promise is still in flight. Yield
        // between these manually delivered frames like the normal RAF driver.
        for(let i=0;i<3;i++){b.frame(1/60);__input.endFrame();await new Promise(resolve=>setTimeout(resolve,0));}
        __s5.history=s.history.frames.map(f=>({seq:f.seq,input:{...f.input}}));__s5.value=b.steering.value;__s5.predictedEffects={...t.effects};
        __s5.cameraSamples=b.tcam.motion.sampleCount-__s5.cameraStart;
        __s5.phase='replay';t.effects.nitro=99;
      });
      const predicted=await guest.evaluate(()=>structuredClone(__s5));
      report.stage5Network.lastPrediction=predicted;save();
      const last=predicted.sent.at(-1);
      insist(last&&predicted.history.length===3&&predicted.filterTicks===3,'Guest prediction did not advance/store exactly three filter ticks');
      insist(predicted.cameraSamples===3,'Guest prediction did not sample the camera exactly three times');
      insist(predicted.history.every((f,i)=>f.input.steer===predicted.applied[i].steer),'Guest history stores target instead of applied input');
      insist(predicted.sent.every(f=>predicted.applied.some(row=>row.steer===f.input.steer)),'Wire input differs from the applied guest command');
      insist(Object.values(predicted.predictedEffects).every(v=>v===duration),'Guest prediction aged replicated timers');
      await page.waitForFunction(({seq})=>[...__net.remoteInputs.values()].some(f=>f.seq===seq),{seq:last.seq});
      // Host has received input but has not applied/acked it: this snapshot must
      // restore the remaining duration and replay all three stored commands.
      await receive(await publish());
      const replay=await guest.evaluate(()=>{const b=__app.battle;return {trace:structuredClone(__s5),value:b.steering.value,
        effects:{...b.player.effects},cameraSamples:b.tcam.motion.sampleCount-__s5.cameraStart};});
      const replayRows=replay.trace.applied.filter(r=>r.phase==='replay');
      insist(replayRows.length===3&&replayRows.every((r,i)=>r.steer===predicted.history[i].input.steer),'Snapshot replay changed or omitted stored applied commands');
      insist(replay.trace.filterTicks===3&&replay.value===predicted.value&&replay.trace.aged===0,'Replay advanced the filter or supply clock');
      insist(replay.cameraSamples===predicted.cameraSamples,'Replay advanced or reset the camera response');
      insist(Object.values(replay.effects).every(v=>v===duration),'Local snapshot failed to restore remaining supplies');
      const host=await page.evaluate(()=>{
        const b=__app.battle,t=b.tanks.find(t=>t.netPeer&&!t.isPlayer),rows=[];
        const physical=t.physicsStep;t.physicsStep=function(dt){rows.push({seq:this.netAppliedSeq,steer:this.input.steer,effects:{...this.effects}});return physical.call(this,dt);};
        const cameraStart=b.tcam.motion.sampleCount;
        try{for(let i=0;i<3;i++)b.step(1/60);}finally{t.physicsStep=physical;}
        return {rows,effects:{...t.effects},cameraSamples:b.tcam.motion.sampleCount-cameraStart};
      });
      insist(host.rows.length===3&&host.rows.every(r=>r.seq===last.seq&&r.steer===last.input.steer),'Host filtered the applied remote command again');
      insist(host.cameraSamples===3,'Host did not sample the local camera exactly three times');
      for(const key of ['dd','da','nitro'])insist(host.rows.filter(r=>r.effects[key]>0).length===(duration===.01?1:2)&&host.effects[key]===0,'Wrong host expiry entry ticks: '+key);
      await receive(await publish());
      const expired=await guest.evaluate(()=>({effects:{...__app.battle.player.effects},filterTicks:__s5.filterTicks,aged:__s5.aged,history:__app.battle.netSync.history.frames.length}));
      insist(Object.values(expired.effects).every(v=>v===0)&&expired.filterTicks===3&&expired.aged===0&&expired.history===0,'Expired snapshot/replay changed filter, timers or ack history');
      report.stage5Network.cases.push({duration,predicted,replay,host,expired});delete report.stage5Network.lastPrediction;save();
    }
    note('local-stage5-fixed-input',report.stage5Network);
  }finally{await guest.evaluate(()=>__net.leave()).catch(()=>{});await guest.close();await page.evaluate(()=>__net.leave());}
}
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const flags = ['--mute-audio', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--num-raster-threads=1'];
  if(args.includes('--uncapped-compositor')) {
    if(focus!=='t063delivery')throw Error('Compositor experiment is restricted to delivery diagnostics');
    flags.push('--disable-frame-rate-limit','--disable-gpu-vsync');
  }
  if (args.includes('--software')) flags.push('--use-angle=swiftshader', '--enable-unsafe-swiftshader');
  report.launchArgs = flags;
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: flags, timeout: 30000 });
  report.browserVersion = browser.version();
  watchdog = setTimeout(() => { report.harnessErrors.push('12-minute watchdog'); save(); browser?.close().catch(() => {}); }, 12 * 60 * 1000);
  const context = await browser.newContext({ viewport: { width: report.viewport[0], height: report.viewport[1] }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  {
    const origin=`http://127.0.0.1:${server.address().port}/`;
    await context.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
  }
  await installBrowserHarness(context);
  await context.addInitScript(() => {
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: () => Promise.reject(new DOMException('Disabled in QA', 'NotAllowedError')), writable: false, configurable: false });
    window.__qaSeed = 6201;
    Math.random = () => { window.__qaSeed = (Math.imul(window.__qaSeed, 1664525) + 1013904223) >>> 0; return window.__qaSeed / 4294967296; };
    let app;
    Object.defineProperty(window, '__app', { get: () => app, set: value => { app = value; value.manual = true; }, configurable: false });
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'custom', gLit: false, gScale: 1,
      gMSAA: 0, gPostAA: 'off', gTexUp: 0, gShadows: 0, gAO: 'off', gContactShadows: false, gGI: 'off', gBloom: false,
      gSharpen: 0, gEnv: false, gFog: 'off', gFpsLimit: 10, gTone: 'off', music: false, volume: 0, sAmbient: false,
      cSpeedFx: 0, cNitroFx: 0, cSpeedFov: 0, cRideMotion: 0, pCamShake: 0, pOutlines: 'off', cMode: 'keyboard' }));
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'QA', rank: 12, xp: 0,
      equip: { hull: 'hornet', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
  });
  const init = async pg => {
    pg.setDefaultTimeout(20000);
    pg.on('console', m => { if (m.type() === 'error') { report.errors.push(m.text()); report.errorStages.push({ stage, message: m.text() }); } else if (m.type() === 'warning') report.warnings.push(m.text()); });
    pg.on('pageerror', e => report.errors.push(e.stack || String(e)));
    pg.on('response', r => { if (r.status() >= 400) report.missing.push({ url: r.url(), status: r.status() }); });
    pg.on('requestfailed', r => report.requestFailures.push({ url: r.url(), error: r.failure()?.errorText }));
    await pg.goto(`http://127.0.0.1:${server.address().port}/`);
    await pg.waitForFunction(() => window.__app?.play && __app.man);
    await pg.evaluate(async () => { window.qa = await import('/__qa/audit-page.mjs'); });
  };
  page = await context.newPage(); await init(page);
  report.environment = await call('info');
  report.software = /swiftshader|llvmpipe|software|basic render/i.test(report.environment.renderer);
  note('environment', report.environment);
  if (!report.environment.harnessLocked || !report.environment.fullscreenBlocked || !report.environment.manual) throw Error('Safety invariant failed');
  if(stage1) {
    await stageOne(context,init);
  } else if(focus==='stage4net') {
    await stageFourNetwork(context,init);
  } else if(focus==='stage5net') {
    await stageFiveNetwork(context,init);
  } else if(study) {
    // Sequential; no visible browser, external navigation, native input or screenshots while timing.
    delete report.safety.renderSamplesPerVariant; delete report.safety.pauseBetweenSamplesMs;
    if (focus === 'cadence' || stage5 || module63) await page.addScriptTag({path:path.join(out, 'source/frame-recorder.js')});
    const module=module63 || (stage4?'stage-four.mjs':stage5?'stage-five.mjs':'light-study.mjs');
    if (focus==='t063firstfxwarm') await page.evaluate(()=>{window.__qaEarlyFX=true;});
    if (focus==='t063firstfxnatural') await page.evaluate(()=>{window.__qaNaturalFirstFX=true;});
    await page.evaluate(async name=>{window.study=await import('/__qa/'+name);},module);
    for(const name of ['start', ...studyBlocks[focus]]) {
      stage=name;const part=await page.evaluate(async k=>await window.study[k](),name);
      for(const [id,png] of Object.entries(part.images||{})){if(!/^[\w-]+$/.test(id))throw Error('Invalid shot id');fs.writeFileSync(path.join(out,id+'.png'),Buffer.from(png,'base64'));report.shots.push({name:id,file:id+'.png'});}
      delete part.images;report[name]=part;save();console.log('[study]',name,JSON.stringify(part.stats||part.results||part.measurements?.map(v=>[v.id,v.lum])||part).slice(0,900));
    }
  } else {
  await page.screenshot({ path: path.join(out, 'ui-menu.png') });
  if (focus === 'full') {
    for (let i = 0; i < 3; i++) await load('summer_2042', 0, true);
    report.collision = await call('collisionProfile'); note('collision-builder', report.collision);
  }
  await load('summer_2042', 0, false); await call('bridgePose');
  await shot('map-lit-baseline');
  if (focus === 'lighting') {
    const initial = await call('lightDirections'); await shot('sun-no-shadows-initial');
    await call('graphics', { gShadows: 1024 });
    const on = await call('lightDirections'); await shot('sun-shadows-on');
    await call('graphics', { gShadows: 0 });
    const restored = await call('lightDirections'); await shot('sun-no-shadows-return');
    const diff = await call('compare', 'sun-no-shadows-initial', 'sun-no-shadows-return');
    report.lightDirection = { initial, on, restored, diff }; note('sun-direction', report.lightDirection);
  }
  if (focus !== 'lighting') {
  if (focus === 'full') {
    report.cpuIdle = await call('cpuFrames', 240);
    note('cpu-idle', { ms: quantiles(report.cpuIdle.samples), casts: report.cpuIdle.casts });
  }
  const renderVariants = [
    ['lit', {}], ['near-shadow', { gShadows: 1024 }], ['two-shadows', { gShadows: 1024, gShadowFar: true }],
    ['ao', { gAO: 'gtao' }], ['contact', { gContactShadows: true }],
    ['ao-contact', { gAO: 'gtao', gContactShadows: true }], ['gi', { gGI: 'ssgi' }],
    ['high-fixed-resolution', { gShadows: 2048, gShadowFar: true, gAO: 'gtao', gContactShadows: true, gMSAA: 4, gEnv: true }],
  ];
  for (const [name, overrides] of renderVariants) {
    await call('graphics', overrides); await call('renderSample'); await call('renderSample');
    const samples = [];
    for (let i = 0; i < 10; i++) { samples.push(await call('renderSample')); await page.waitForTimeout(80); }
    const metrics = await shot(`render-${name}`);
    const row = { name, overrides, samples, submit: quantiles(samples.map(s => s.submitMs)),
      completed: quantiles(samples.map(s => s.completedMs)), gpu: quantiles(samples.map(s => s.gpuMs)), metrics };
    report.renders.push(row); note('render', { name, calls: metrics.calls, triangles: metrics.triangles, submit: row.submit, completed: row.completed, gpu: row.gpu });
  }
  if (focus === 'full') {
  await call('graphics', { gMSAA: 2 }); await shot('exposure-1');
  await call('graphics', { gMSAA: 2, gExposure: 1.8 }); await shot('exposure-18');
  report.exposure = await call('compare', 'exposure-1', 'exposure-18'); note('exposure-off-tone', report.exposure);
  report.skin = await call('skinComparison'); note('live-skin', report.skin);
  }
  report.pickups = [];
  for (const style of ['classic', 'lit', 'gi']) {
    const frames = [{ state: await call('pickupStart', style), frame: 1 }];
    await shot(`pickup-${style}-001`);
    const shortCue=(await call('pickupPeakFrame'))===6;
    for (const [count, at] of (shortCue?[[5,6],[6,12],[9,21]]:[[29,30],[36,66],[67,133]])) {
      const s = await call('advance', count), visibility = await call('pickupVisibility');
      frames.push({ state: s, frame: at, visibility }); await shot(`pickup-${style}-${String(at).padStart(3, '0')}`);
    }
    report.pickups.push({ style, frames }); await call('pickupEnd'); note('pickup', { style, frames });
  }
  if (focus === 'visual') {
    report.pickupControls = [];
    for (const style of ['lit', 'gi']) {
      stage = `control-${style}-setup`;
      await call('pickupStart', style); await call('advance',(await call('pickupPeakFrame'))-1);
      await shot(`control-${style}-before`);
      const before = await call('pickupVisibility');
      const intervention = await call('pickupShaderControl');
      const errorCountBefore = report.errors.length;
      await shot(`control-${style}-after`);
      const after = await call('pickupVisibility');
      await page.waitForTimeout(100);
      report.pickupControls.push({ style, before, intervention, after, newErrorsAfter: report.errors.length - errorCountBefore });
      await call('pickupEnd'); note('pickup-control', report.pickupControls.at(-1));
    }
    stage = 'shadow-fixture';
    await call('graphics'); await call('bridgePose');
    const fixture = await call('shadowFixture');
    for (const frame of fixture.frames) {
      fs.writeFileSync(path.join(out, `${frame.name}.png`), Buffer.from(frame.png, 'base64'));
      report.shots.push({ name: frame.name, file: `${frame.name}.png`, metrics: frame.metrics });
      delete frame.png;
    }
    report.contactFixture = fixture; note('contact-fixture', { roi: fixture.roi, conditions: fixture.conditions });
    report.weaponVisuals = [];
    for (const turret of ['twins', 'ricochet', 'railgun']) {
      await call('graphics'); await call('equip', turret); await call('beginShot');
      await call('advance', turret === 'railgun' ? 70 : 10);
      const state = await call('shotState'); await shot(`weapon-${turret}`);
      report.weaponVisuals.push({ turret, state }); note('weapon-visual', { turret, state });
    }
  }
  if (focus === 'full') {
  await call('graphics'); report.weapons = [];
  for (const turret of ['twins', 'ricochet', 'railgun']) {
    await call('equip', turret);
    const first = await call('beginShot'); await call('advance', turret === 'railgun' ? 70 : 10);
    const flight = await call('shotState'); await shot(`weapon-${turret}`);
    const snapshot = await call('snapshotSequence', turret === 'railgun' ? 360 : 150);
    report.weapons.push({ turret, first, flight, snapshot }); note('weapon', { turret, flight, snapshot });
  }
  await load('summer_2042', 3, true);
  report.cpuBots = await call('cpuFrames', 240); note('cpu-bots', { ms: quantiles(report.cpuBots.samples), casts: report.cpuBots.casts });
  for (const map of ['summer_sandal', 'winter_2042']) {
    await load(map, 0, true); await shot(map);
  }
  }
  }
  }
  report.finalEnvironment = await call('info');
  await call('cleanup');
} catch (e) {
  report.harnessErrors.push(e.stack || String(e)); console.error(e);
} finally {
  clearTimeout(watchdog);
  if (browser) { try { await browser.close(); report.safety.browserClosed = true; } catch (e) { report.harnessErrors.push(String(e)); } }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); report.safety.serverClosed = true;
  report.finished = new Date().toISOString();
  report.captureComplete = !report.harnessErrors.length && (focus !== 'stage5net' || !report.warnings.length);
  report.runtimeClean = !report.errors.length && !report.missing.length && !report.requestFailures.length &&
    (focus !== 'stage5net' || !report.warnings.length);
  save();
}
console.log(JSON.stringify({ out, captureComplete: report.captureComplete, runtimeClean: report.runtimeClean,
  errors: report.errors, warnings:report.warnings,harnessErrors: report.harnessErrors, missing: report.missing, renderer: report.environment?.renderer }));
if (!report.captureComplete || !report.runtimeClean) process.exitCode = 1;
