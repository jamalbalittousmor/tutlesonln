// T-062/5: normal App.loop pacing and fixed camera alternatives. Local QA only.
import * as T from 'three';
import { input } from '/js/core/input.js';
import { CameraMotion } from '/js/game/cameraMotion.js';
import { ScreenMotion } from '/js/game/screenMotion.js';
import { camera, equip, renderSample } from '/__qa/audit-page.mjs';
export { start } from '/__qa/light-study.mjs';
const app=window.__app,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const insist=(ok,message)=>{if(!ok)throw Error(message);};
const hash=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(v=>v.toString(16).padStart(2,'0')).join('');
function recordImage(){app.R.frameNo=32;app.R.render(app.battle.scene,app.battle.cam);return app.canvas.toDataURL().split(',')[1];}
function splitRuns(rows,period){let longest=0,current=0;for(let i=1;i<rows.length;i++){
  current=rows[i][0]-rows[i-1][0]>period*1.5?current+1:0;longest=Math.max(longest,current);}return longest;}
function settled(){
  const b=app.battle;b.bots.length=0;b.bonuses.timer=1e6;b.cfg.gold=false;b.fx.clear();b.projectiles.clear();input.clear();
  for(let i=0;i<b.tanks.length;i++){
    const t=b.tanks[i];t.spawn(new T.Vector3(-17.5+i*10,9,-17.5),0);t.activate();
    t.effects.dd=t.effects.da=t.effects.nitro=0;t.supplyCd={};Object.assign(t.input,{throttle:0,steer:0,fire:false});
  }
  for(let i=0;i<120;i++)b.step(1/60);
  for(const t of b.tanks)t.update(0,1);
  b.tcam.mode='follow';b.tcam.snap(b.player);app.hud.root.style.visibility='';
  return b;
}
export async function framePacing(){
  if(app.softGpu)return {skipped:'software GPU, no hardware pacing claim'};
  const b=app.battle,originalStep=b.step,originalManual=app.manual,originalCap=app.settings.get('gFpsLimit');
  const trials=[],preparedShotRenders=[],gpu=[];let scenario=null;
  const commandAt=tick=>({steer:tick>=300&&tick<480?.7:tick>=480&&tick<600?-.7:0,throttle:tick<840?1:0});
  // Tick-addressed script keeps commanded motion identical while normal App.loop
  // owns rendering, HUD and the physics accumulator. No second RAF driver.
  b.step=function(dt){
    if(scenario){
      const tick=this.netTick-scenario.from,{steer,throttle}=commandAt(tick);
      for(const t of this.tanks){
        Object.assign(t.input,{throttle,steer,fire:false});
        // Old pinned revisions have no fixed filter. In stage 5, make the
        // existing filter apply this tick-addressed command without smoothing.
        if(t===this.player&&this.steering?.setTarget)this.steering.setTarget(steer,0);
      }
      if(tick===360){const ok=this.bonuses.useSupply(this.player,'nitro');scenario.events.push({tick,nitro:ok});}
      if(tick===60||tick===420)this.player.weapon.shoot();
    }
    const result=originalStep.call(this,dt);
    if(scenario){
      const tick=this.netTick-scenario.from;
      scenario.applied.push({tick,steer:this.player.input.steer,throttle:this.player.input.throttle});
      if(tick%30===0)scenario.positions.push({tick,p:this.player.curPos.toArray(),nitro:this.player.effects.nitro});
    }
    return result;
  };
  try{
    app.settings.set('gFpsLimit',0);app.settings.set('cMode','keyboard');app.manual=true;
    for(let trial=0;trial<3;trial++){
      window.__qaSeed=6201;settled();app.manual=false;
      await wait(700);
      b.acc=0;
      scenario={from:b.netTick,events:[],positions:[{tick:0,p:b.player.curPos.toArray(),nitro:b.player.effects.nitro}],applied:[]};
      const measured=await recordTankiFrames(18);const route=scenario;scenario=null;app.manual=true;
      insist(measured.summary.drawn>=1000,'Fewer than1000 warm frames, increase the bounded duration');
      insist(route.events.length===1&&route.events[0].nitro===true,'Nitro must activate in every trial');
      insist(route.applied.length>=840&&route.applied.every(({tick,steer,throttle},i)=>{
        const expected=commandAt(i);return tick===i+1&&steer===expected.steer&&throttle===expected.throttle;
      }),'Applied steering/throttle schedule differs from the tick script');
      const drawn=measured.rows.filter(r=>r[1]>0);
      trials.push({trial,...measured,events:route.events,positions:route.positions,applied:route.applied,
        commandedScript:'full gas0..14s, steer+.7 at5..8s/-.7 at8..10s, supply nitro6s, shots1s/7s',
        longestSlowRun:splitRuns(drawn,1000/60),routeHash:await hash(JSON.stringify(route.positions)),appliedHash:await hash(JSON.stringify(route.applied))});
    }
    // Separate prepared-scene shot samples from RAF. This scene is already
    // warmed; these are not cold startup or display presentation times.
    settled();b.fx.clear();app.R.prepare?.(b.scene,b.cam);
    for(const phase of ['first-after-clear','repeat-after-clear']){
      b.fx.clear();b.player.weapon.shoot();b.fx.update(0);
      const metrics=await renderSample();preparedShotRenders.push({phase,...metrics});
    }
    for(let i=0;i<6;i++){gpu.push(await renderSample());await wait(30);}
    return {trials,preparedShotRenders,gpu,conditions:{mode:'production App.loop, cap0, four real tanks with tick-addressed driving, HUD, High800x450',
      syntheticInput:true,displayLatency:false,steeringMode:b.steering?.setTarget?'fixed target with smoothing0':'legacy direct command',repeatRoute:'same applied tick commands, recorded after the production step; compare positions/hashes, render-root and shared RNG U-02 paths can still change the world route'},
      note:'Three18s windows; no readback/GPU query/screenshots inside timing. Additional callbacks may be~60Hz under headless. Frame tails include OS/driver scheduling.'};
  }finally{scenario=null;b.step=originalStep;app.manual=originalManual;app.settings.set('gFpsLimit',originalCap);input.clear();}
}

export async function cameraChoices(){
  const b=settled(),R=app.R,images={},rows=[];
  camera([-10,15,-7],[-17.5,11,-22],75);
  const originalFov=b.cam.fov;
  const variants={A:{speed:.2,nitro:.35,lens:0},Bspeed:{speed:.55,nitro:.35,lens:0},Bnitro:{speed:.2,nitro:.55,lens:0},C:{speed:.2,nitro:.35,lens:.5},Z:{speed:0,nitro:0,lens:0}};
  try{
    for(const [id,strength] of Object.entries(variants))for(const boosted of [false,true])for(const aim of [0,1]){
      const motion=new CameraMotion(),screen=new ScreenMotion();
      for(let i=0;i<600;i++){
        motion.step(1/60,{speed:boosted?13:10,maxSpeed:10,grounded:1,active:true,aim,fovStrength:id==='Z'?0:1,rideStrength:0,nitro:boosted?strength.lens:0});
        screen.step(1/60,{speed:boosted?13:10,maxSpeed:10,active:true,aim,speedStrength:strength.speed,nitroStrength:boosted?strength.nitro:0});
      }
      b.cam.fov=originalFov+motion.fov;b.cam.updateProjectionMatrix();R.speedFx=screen.speed;R.nitroFx=screen.nitro;
      const key=`camera-${id}-${boosted?'nitro':'cruise'}-${aim?'focus':'view'}`;images[key]=recordImage();
      rows.push({id,boosted,aim,fovExtra:motion.fov,speedCue:screen.speed,nitroCue:screen.nitro});
      if(aim===1)insist(Math.abs(motion.fov)<1e-5&&screen.speed===0&&screen.nitro===0,'Focus kept an optional movement cue');
    }
    return {rows,variants,images,note:'Fixed frozen map/pose; actual production CameraMotion/ScreenMotion envelopes at a stated constant speed. Human comfort and dynamic turns are not proved by static screenshots. Candidate defaults remain unchanged.'};
  }finally{b.cam.fov=originalFov;b.cam.updateProjectionMatrix();R.speedFx=R.nitroFx=0;}
}

export async function realFocus(){
  const b=settled(),tc=b.tcam,rows=[],images={},modes={},step=1/60;
  const saved=Object.fromEntries(['cMode','cNitroFov','cSpeedFov','cRideMotion','cSpeedFx','cNitroFx','pCamShake'].map(k=>[k,app.settings.get(k)]));
  let p=b.player;
  try{
    app.settings.setMany({cMode:'mouse',cSpeedFov:1,cRideMotion:0,pCamShake:0});
    for(const hz of [30,60,144])for(const focus of [false,true])for(const nitroFov of [0,.5]){
      insist(typeof tc.samplePhysics==='function'&&typeof tc.motion.sample==='function'&&typeof tc.motion.render==='function','D-035 physical camera sample API is unavailable');
      app.settings.set('cNitroFov',nitroFov);tc.mode='follow';tc.sniper=false;tc.focusAim=false;tc.focusBlend=0;tc.resetPhysicsResponse();
      p.effects.nitro=30;p.grounded=1;p.body.setLinvel({x:0,y:0,z:-13},true);
      input.clear();input.enabled=true;input.mouse.locked=true;input.mouse.buttons=focus?4:0;
      let acc=0;const rdt=1/hz,ticks=8*60;
      for(let i=0;i<8*hz;i++){
        b.readPlayerInput(rdt);acc+=rdt;
        while(acc+1e-12>=1/60){tc.samplePhysics(p,1/60);acc=Math.max(0,acc-1/60);}
        b.cameraAlpha=acc/(1/60);tc.update(rdt,p);input.endFrame();
      }
      rows.push({hz,focus,nitroFov,ticks,sourceSamples:tc.motion.sampleCount,focusBlend:tc.focusBlend,sourceFov:tc.motion.currentResponse.fov,motionFov:tc.motion.fov,actualFov:b.cam.fov});
      insist(tc.motion.sampleCount===ticks,'Camera source did not receive every fixed physical sample at '+hz+'Hz');
      if(focus)insist(tc.motion.fov<1e-7,'Actual MMB focus retained nitro/speed FOV');
    }
    for(const hz of [30,60,144]){
      const a=rows.find(r=>r.hz===hz&&r.focus&&r.nitroFov===0),c=rows.find(r=>r.hz===hz&&r.focus&&r.nitroFov===.5);
      insist(Math.abs(a.actualFov-c.actualFov)<.011,'MMB actual projection differs after optional nitro setting');
    }
    for(const focus of [false,true])for(const nitroFov of [0,.5]){
      const samples=[30,60,144].map(hz=>rows.find(r=>r.hz===hz&&r.focus===focus&&r.nitroFov===nitroFov));
      insist(Math.max(...samples.map(r=>r.sourceFov))-Math.min(...samples.map(r=>r.sourceFov))<1e-12,
        `D-035 fixed-source response depends on render cadence (focus=${focus}, nitroFov=${nitroFov})`);
    }
    const resetLens=()=>{input.clear();input.enabled=true;tc.mode='follow';tc.sniper=false;tc.focusAim=false;tc.focusBlend=0;tc.resetPhysicsResponse();b.cameraAlpha=1;
      p.effects.nitro=30;p.grounded=1;p.body.setLinvel({x:0,y:0,z:-13},true);};
    const sampleLens=frames=>{for(let i=0;i<frames;i++){b.readPlayerInput(step);tc.samplePhysics(p,step);tc.update(step,p);b.updateScreenFx(step);input.endFrame();}};
    resetLens();app.settings.setMany({cSpeedFov:0,cNitroFov:0,cSpeedFx:0,cNitroFx:0});sampleLens(480);
    modes.zero={fov:b.cam.fov,base:tc.fovBase,fovExtra:tc.motion.fov,ride:tc.motion.offset,speedCue:app.R.speedFx,nitroCue:app.R.nitroFx};
    insist(Math.abs(modes.zero.fov-modes.zero.base)<.011&&['fovExtra','ride','speedCue','nitroCue'].every(k=>modes.zero[k]===0),'Zero motion settings changed the projection or cues');

    app.settings.setMany({cSpeedFov:1,cNitroFov:.5,cSpeedFx:.2,cNitroFx:.35});resetLens();sampleLens(120);
    const mouseBefore=tc.motion.fov;
    input.pressed.add('ShiftLeft');sampleLens(120);
    modes.mouseSniper={followExtraBefore:mouseBefore,fov:b.cam.fov,wanted:tc.fovBase/2,sniper:tc.sniper,speedCue:app.R.speedFx,nitroCue:app.R.nitroFx};
    insist(mouseBefore>8&&tc.sniper&&Math.abs(modes.mouseSniper.fov-modes.mouseSniper.wanted)<.011&&modes.mouseSniper.speedCue===0&&modes.mouseSniper.nitroCue===0,'Mouse sniper retained the movement lens or cues');
    images['mouse-sniper']=recordImage();
    input.pressed.add('ShiftLeft');sampleLens(1);insist(!tc.sniper,'Mouse sniper did not release');

    await equip('shaft');p=b.player;resetLens();sampleLens(120);
    const shaftBefore=tc.motion.fov;
    input.down.add('Space');input.mouse.locked=true;input.mouse.buttons=4;
    for(let i=0;i<42;i++){b.frame(step);input.endFrame();}
    const wanted=Math.min(tc.fovBase,Math.max(6,tc.fovBase/p.weapon.zoom()));
    modes.shaft={followExtraBefore:shaftBefore,fov:b.cam.fov,wanted,state:p.weapon.state,mode:tc.mode,focusAim:tc.focusAim,
      speedCue:app.R.speedFx,nitroCue:app.R.nitroFx,nitroRemaining:p.effects.nitro};
    insist(shaftBefore>8&&modes.shaft.mode==='scope'&&p.weapon.scoping&&b.cam.fov===wanted&&!tc.focusAim&&modes.shaft.nitroRemaining>0&&modes.shaft.speedCue===0&&modes.shaft.nitroCue===0,
      'Shaft scope projection mixed with movement or MMB focus');
    images['shaft-scope']=recordImage();
    input.down.delete('Space');input.mouse.buttons=0;b.frame(step);input.endFrame();
    modes.shaft.exited=tc.mode==='follow'&&!p.weapon.scoping;insist(modes.shaft.exited,'Shaft did not exit scope on release');
    return {rows,modes,images,note:'MMB: actual Battle.readPlayerInput bit4, 480 source samples of constant 13 m/s for each view/focus case, and the TankCamera projection. Scope: actual Shift and Shaft hold/release through browser game input and fixed steps. No OS input or human comfort claim.'};
  }finally{input.clear();input.mouse.locked=false;b.cameraAlpha=1;tc.focusAim=false;tc.resetPhysicsResponse();app.settings.setMany(saved);p.body?.setLinvel({x:0,y:0,z:0},true);p.effects.nitro=0;}
}
