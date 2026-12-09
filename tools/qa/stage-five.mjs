// T-062/5: normal App.loop pacing and fixed camera alternatives. Local QA only.
import * as T from 'three';
import { input } from '/js/core/input.js';
import { CameraMotion } from '/js/game/cameraMotion.js';
import { ScreenMotion } from '/js/game/screenMotion.js';
import { camera, renderSample } from '/__qa/audit-page.mjs';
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
    t.effects.dd=t.effects.da=t.effects.nitro=0;Object.assign(t.input,{throttle:0,steer:0,fire:false});
  }
  for(let i=0;i<120;i++)b.step(1/60);
  for(const t of b.tanks)t.update(0,1);
  b.tcam.mode='follow';b.tcam.snap(b.player);app.hud.root.style.visibility='';
  return b;
}
export async function framePacing(){
  if(app.softGpu)return {skipped:'software GPU, no hardware pacing claim'};
  const b=app.battle,originalStep=b.step,originalManual=app.manual,originalCap=app.settings.get('gFpsLimit');
  const trials=[],cold=[],gpu=[];let scenario=null;
  // Tick-addressed script keeps commanded motion identical while normal App.loop
  // owns rendering, HUD and the physics accumulator. No second RAF driver.
  b.step=function(dt){
    if(scenario){
      const tick=this.netTick-scenario.from,time=tick/60;
      for(const t of this.tanks)Object.assign(t.input,{throttle:time<14?1:0,steer:time>=5&&time<8?.7:time>=8&&time<10?-.7:0,fire:false});
      if(tick===360){const ok=this.bonuses.useSupply(this.player,'nitro');scenario.events.push({tick,nitro:ok});}
      if(tick===60||tick===420)this.player.weapon.shoot();
      if(tick%30===0)scenario.positions.push({tick,p:this.player.curPos.toArray(),nitro:this.player.effects.nitro});
    }
    return originalStep.call(this,dt);
  };
  try{
    app.settings.set('gFpsLimit',0);app.settings.set('cMode','keyboard');app.manual=true;
    for(let trial=0;trial<3;trial++){
      settled();window.__qaSeed=6201;app.manual=false;
      await wait(700);
      scenario={from:b.netTick,events:[],positions:[]};
      const measured=await recordTankiFrames(18);const route=scenario;scenario=null;app.manual=true;
      insist(measured.summary.drawn>=1000,'Fewer than1000 warm frames, increase the bounded duration');
      const drawn=measured.rows.filter(r=>r[1]>0);
      trials.push({trial,...measured,events:route.events,positions:route.positions,
        commandedScript:'full gas0..14s, steer+.7 at5..8s/-.7 at8..10s, supply nitro6s, shots1s/7s',
        longestSlowRun:splitRuns(drawn,1000/60),routeHash:await hash(JSON.stringify(route.positions))});
    }
    // Separate a prepared first-use render from the RAF series. The pipeline is
    // explicitly warmed during loading/rebuild; these are not presentation times.
    settled();b.fx.clear();app.R.prepare?.(b.scene,b.cam);
    for(const phase of ['first-active','warm-active']){
      b.fx.clear();b.player.weapon.shoot();b.fx.update(0);
      const metrics=await renderSample();cold.push({phase,...metrics});
    }
    for(let i=0;i<6;i++){gpu.push(await renderSample());await wait(30);}
    return {trials,cold,gpu,conditions:{mode:'production App.loop, cap0, four real tanks with tick-addressed driving, HUD, High800x450',
      syntheticInput:true,displayLatency:false,repeatRoute:'same tick script; compare recorded positions rather than assume equal render-interpolated state'},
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
  const b=settled(),p=b.player,tc=b.tcam,rows=[],saved=Object.fromEntries(['cMode','cNitroFov','cSpeedFov','cRideMotion','pCamShake'].map(k=>[k,app.settings.get(k)]));
  try{
    app.settings.setMany({cMode:'mouse',cSpeedFov:1,cRideMotion:0,pCamShake:0});
    for(const hz of [30,60,144])for(const focus of [false,true])for(const nitroFov of [0,.5]){
      app.settings.set('cNitroFov',nitroFov);tc.mode='follow';tc.sniper=false;tc.focusBlend=0;tc.motion.reset();
      p.effects.nitro=30;p.grounded=1;p.body.setLinvel({x:0,y:0,z:-13},true);
      input.clear();input.enabled=true;input.mouse.locked=true;input.mouse.buttons=focus?4:0;
      for(let i=0;i<8*hz;i++){b.readPlayerInput(1/hz);tc.update(1/hz,p);input.endFrame();}
      rows.push({hz,focus,nitroFov,focusBlend:tc.focusBlend,motionFov:tc.motion.fov,actualFov:b.cam.fov});
      if(focus)insist(tc.motion.fov<1e-7,'Actual MMB focus retained nitro/speed FOV');
    }
    for(const hz of [30,60,144]){
      const a=rows.find(r=>r.hz===hz&&r.focus&&r.nitroFov===0),c=rows.find(r=>r.hz===hz&&r.focus&&r.nitroFov===.5);
      insist(Math.abs(a.actualFov-c.actualFov)<.011,'MMB actual projection differs after optional nitro setting');
    }
    return {rows,note:'Actual Battle.readPlayerInput MMB bit4 -> TankCamera.update at constant body velocity13m/s; no OS input or physics retuning. Eight seconds to settle existing filters; neither dynamic comfort nor Shaft complete acceptance.'};
  }finally{input.clear();input.mouse.locked=false;app.settings.setMany(saved);p.body.setLinvel({x:0,y:0,z:0},true);p.effects.nitro=0;}
}
