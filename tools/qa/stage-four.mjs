// T-062/4 page-side acceptance. Only the headless localhost harness imports this.
import * as T from 'three';
import { FX } from '/js/gfx/effects.js';
import { RAIL_CHARGE_RGB, RAIL_BEAM_RGB, TWINS_RGB } from '/js/gfx/fxProfiles.js';
import { camera, equip, beginShot, advance, renderSample } from '/__qa/audit-page.mjs';
export { start } from '/__qa/light-study.mjs';

const app=window.__app, STEP=1/60, vector=(...a)=>new T.Vector3(...a);
const insist=(ok,message)=>{if(!ok)throw Error(message);};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const live=fx=>[...fx.batches.values()].flatMap(b=>b.list).filter(p=>p.t<p.life);
const y=(pix,i)=>.2126*pix[i]+.7152*pix[i+1]+.0722*pix[i+2];
function frame(scene,cam,png=false){
  const R=app.R,r=R.r,gl=r.getContext(),reset=r.info.autoReset;
  try{
    r.info.autoReset=false;r.info.reset();R.frameNo=32;R.render(scene,cam);
    const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
    insist(w===800&&h===450,`Framebuffer ${w}x${h}`);
    const pix=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pix);
    insist(gl.getError()===gl.NO_ERROR,'GL error in stage4 readback');
    return {pix,calls:r.info.render.calls,png:png?app.canvas.toDataURL().split(',')[1]:undefined};
  }finally{r.info.autoReset=reset;}
}
function difference(a,b){
  let changed=0,max=0,total=0;
  for(let i=0;i<a.length;i+=4){let m=0;for(let k=0;k<3;k++)m=Math.max(m,Math.abs(b[i+k]-a[i+k]));
    if(m>1)changed++;max=Math.max(max,m);total+=y(b,i)-y(a,i);}
  return {changedPixels:changed,maxRGB:max,meanDeltaY:total/(a.length/4)};
}
function patchMean(pix,point,cam){
  const ndc=point.clone().project(cam),cx=Math.floor((ndc.x*.5+.5)*800),cy=Math.floor((ndc.y*.5+.5)*450);
  insist(cx>=4&&cx<796&&cy>=4&&cy<446&&Math.abs(ndc.z)<1,'Receiver outside framebuffer');
  let sum=0;const pixels=[];
  for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++){const at=4*((cy+j)*800+cx+i);sum+=y(pix,at);pixels.push(at/4);}
  return {mean:sum/49,pixels};
}
const summary=values=>{const a=[...values].sort((x,y)=>x-y),q=p=>a[Math.min(a.length-1,Math.floor(a.length*p))];return {n:a.length,p50:q(.5),p95:q(.95),p99:q(.99),max:a.at(-1)};};

export async function railLine(){
  const R=app.R,settings={...R.g},scene=new T.Scene(),cam=new T.PerspectiveCamera(50,800/450,.1,1200);
  scene.background=new T.Color(.015,.015,.015);
  const mat=new T.MeshStandardMaterial({color:0x999999,roughness:1,metalness:0});
  const floor=new T.Mesh(new T.PlaneGeometry(540,24),mat);floor.rotation.x=-Math.PI/2;floor.position.x=250;
  const wall=new T.Mesh(new T.BoxGeometry(8,4,.24),mat);wall.visible=false;
  scene.add(floor,wall,new T.HemisphereLight(0xffffff,0xffffff,.15));
  const fx=new FX(scene,app.man,'modern');fx.configure(settings);
  await fx.preload(['pack:rail/beam/m3','proc:beam','proc:glow']);
  let seq=0;const images={},readings=[],controls={};
  const pose=(x,z=0)=>{cam.position.set(x,7,10+z);cam.lookAt(x,0,z);cam.updateMatrixWorld(true);};
  const event=(a,b)=>({kind:'shot',weapon:'railgun',id:'qa:line',fxV:1,generation:0,shotSeq:++seq,tick:0,mod:3,p:a.toArray(),end:b.toArray(),d:b.clone().sub(a).normalize().toArray()});
  function create(a,b,age=.2){fx.clear();fx.rail.shot(event(a,b),age);fx.update(0);for(const batch of fx.batches.values())batch.mesh.visible=false;return fx.rail.segments.find(s=>s.age<s.life);}
  function pair(slot,point,save){
    const age=slot.age;slot.age=slot.life;const off=frame(scene,cam,!!save);slot.age=age;
    const on=frame(scene,cam,!!save),pass=R.passes.rail;
    const selected={count:pass?.activeCount??0,keys:pass?.selectedKeys?[...pass.selectedKeys]:[]};
    slot.age=slot.life;const back=frame(scene,cam);slot.age=age;
    const a=patchMean(off.pix,point,cam),b=patchMean(on.pix,point,cam);
    if(save){images[save+'-off']=off.png;images[save+'-on']=on.png;}
    const result={offY:a.mean,onY:b.mean,deltaY:b.mean-a.mean,samplePixels:a.pixels,
      contribution:difference(off.pix,on.pix),returnToOff:difference(off.pix,back.pix),calls:{off:off.calls,on:on.calls},selected};
    insist(result.returnToOff.maxRGB<=1,'Line light retained previous frame');return result;
  }
  try{
    // Keep exact High; the test scene supplies its own fixed neutral lighting.
    for(const length of [5,45,500])for(const s of [.05,.25,.5,.75,.95]){
      const slot=create(vector(0,2,0),vector(length,2,0)),point=vector(length*s,0,1.5);pose(point.x);
      const result=pair(slot,point,s===.5?'rail-line-'+length:null);
      insist(result.selected.count===1&&result.deltaY>2,'No simultaneous line illumination '+JSON.stringify({length,s,result}));
      readings.push({length,s,point:point.toArray(),camera:cam.position.toArray(),...result});
    }
    const slot=create(vector(0,2,0),vector(45,2,0)),point=vector(22.5,0,2.4);pose(point.x);
    controls.open=pair(slot,point);
    wall.position.set(point.x,2,1);wall.visible=true;controls.blocked=pair(slot,point,'rail-wall');
    wall.position.x+=8;controls.moved=pair(slot,point);wall.visible=false;
    insist(controls.open.deltaY>2&&Math.abs(controls.blocked.deltaY)<=1&&controls.moved.deltaY>2,'Visible wall did not block/release rail light '+JSON.stringify(controls));
    controls.degenerate=pair(create(vector(22.5,2,0),vector(22.5,2,0)),vector(22.5,0,1.5));
    insist(Number.isFinite(controls.degenerate.deltaY)&&controls.degenerate.deltaY>2,'Degenerate segment produced no finite light');
    create(vector(20,2,0),vector(25,2,0));
    for(let i=0;i<2;i++)fx.rail.shot(event(vector(20+i,2,.2+i*.2),vector(25+i,2,.2+i*.2)),.2);
    fx.update(0);for(const batch of fx.batches.values())batch.mesh.visible=false;frame(scene,cam);
    controls.quota={activeSlots:fx.rail.segments.filter(s=>s.age<s.life).length,
      rendered:R.passes.rail?.activeCount,keys:[...(R.passes.rail?.selectedKeys||[])],strips:fx.batches.get('pack:rail/beam/m3+')?.list.length};
    insist(controls.quota.activeSlots===3&&controls.quota.rendered===2&&controls.quota.strips===3,'Rail quota removed a strip or exceeded two lights');
    const policy=[];
    for(const [name,override] of [['high',{}],['dynamic-off',{gDynLights:false}],['ao-only',{gContactShadows:false,gGI:'off',gAO:'gtao'}],
      ['no-gbuffer',{gContactShadows:false,gGI:'off',gAO:'off'}],['classic',{gLit:false}],['high-return',{}]]){
      R.configure({...settings,...override});fx.configure({...settings,...override});const it=frame(scene,cam);
      policy.push({name,pass:!!R.passes.rail,count:R.passes.rail?.activeCount??0,calls:it.calls});
    }
    controls.policy=policy;
    for(const row of policy)insist(['high','ao-only','high-return'].includes(row.name)?row.count===2:row.count===0,'Line light graphics policy '+JSON.stringify(row));
    // A valid nearby receiver, while its nearest emitter point lies behind the camera.
    const behind=create(vector(22.5,2,3),vector(22.5,2,3));cam.position.set(22.5,1,2);cam.lookAt(22.5,0,0);cam.updateMatrixWorld(true);
    controls.behindCamera=pair(behind,vector(22.5,0,0));insist(Math.abs(controls.behindCamera.deltaY)<=1,'Emitter behind near plane contributed light');
    // The segment crosses the screen, but the visible receiver's closest Q is
    // offscreen. Keep the gather active so this exercises GPU path visibility.
    pose(0);const partial=create(vector(-30,2,0),vector(0,2,0)),edgePoint=vector(-10.5,0,-2);
    controls.offscreenQ=pair(partial,edgePoint);
    insist(controls.offscreenQ.selected.count===1&&Math.abs(controls.offscreenQ.deltaY)<=1,'Active rail transferred from an offscreen Q');
    const gather=R.passes.rail.material,originalShader=gather.fragmentShader;
    const guard='if (!projectInside(samplePoint, uv)) return 0.0;';
    insist(originalShader.includes(guard),'Unknown visibility guard for negative control');
    try{
      gather.fragmentShader=originalShader.replace(guard,'projectInside(samplePoint, uv); uv = clamp(uv, geometryTexel, 1.0 - geometryTexel);');
      gather.needsUpdate=true;
      controls.offscreenQGuardRemoved=pair(partial,edgePoint);
      insist(controls.offscreenQGuardRemoved.deltaY>2,'Offscreen-Q negative control did not detect the removed shader guard');
    }finally{gather.fragmentShader=originalShader;gather.needsUpdate=true;}
    controls.offscreenQRestored=pair(partial,edgePoint);
    insist(Math.abs(controls.offscreenQRestored.deltaY)<=1,'Offscreen-Q guard did not restore');
    pose(22.5);const fading=create(vector(0,2,0),vector(45,2,0),0),ages=[0,.2,.4,.6,.79,.8];
    controls.fade=[];
    for(const age of ages){fading.age=age;const it=pair(fading,vector(22.5,0,1.5));controls.fade.push({age,deltaY:it.deltaY});}
    insist(controls.fade.at(-1).deltaY===0&&controls.fade.every((x,i,a)=>!i||x.deltaY<=a[i-1].deltaY+1),'Line light did not fade monotonically');
    // Paired warm timing, readbacks/screenshots stay outside timed intervals.
    const b=app.battle,savedScene=b.scene,savedCam=b.cam,samples={off:[],on:[]};b.scene=scene;b.cam=cam;
    try{
      create(vector(0,2,0),vector(45,2,0));fx.rail.shot(event(vector(0,2,1),vector(45,2,1)),.2);fx.update(0);for(const batch of fx.batches.values())batch.mesh.visible=false;
      const slots=fx.rail.segments.filter(s=>s.age<s.life);
      if(!app.softGpu)for(const on of [false,true,true,false]){
        for(const s of slots)s.age=on?.2:s.life;
        for(let i=0;i<3;i++){R.render(scene,cam);await wait(15);}
        for(let i=0;i<6;i++){samples[on?'on':'off'].push(await renderSample());await wait(30);}
      }
    }finally{b.scene=savedScene;b.cam=savedCam;}
    controls.budget={samples,gpu:Object.fromEntries(Object.entries(samples).map(([key,rows])=>[key,rows.length?summary(rows.filter(r=>!r.disjoint&&Number.isFinite(r.gpuMs)).map(r=>r.gpuMs)):null])),note:'Two segments, fixed neutral receiver, warm isolated 800x450; no claim about long battle frame tails.'};
    return {readings,controls,images,conditions:{gfx:settings,receiver:'neutral opaque plane, 49 display pixels per receiver',visibility:'eight screen-depth tests; offscreen hidden geometry remains unproven'}};
  }finally{fx.dispose();R.releaseScene(scene);floor.geometry.dispose();wall.geometry.dispose();mat.dispose();R.configure(settings);}
}

function lightState(fx){return fx.lights.filter(l=>l.intensity>0).map(l=>({power:l.intensity,color:l.color.toArray(),pos:l.position.toArray()}));}
function assertColor(a,b,label){insist(a.length===b.length&&a.every((x,i)=>Math.abs(x-b[i])<1e-6),label+' wrong linear RGB '+JSON.stringify(a));}
export async function railPhases(){
  const rows=[],images={};
  for(let mod=0;mod<4;mod++){
    await equip('railgun',mod);const b=app.battle,w=b.player.weapon,fx=b.fx;let event;
    const present=fx.rail.shot;fx.rail.shot=function(e,age){event=structuredClone(e);return present.call(this,e,age);};
    try{
      beginShot();advance(Math.max(1,Math.floor(w.s.charge*.6/STEP)-1));
      const charge=fx.rail.charges.get(w);insist(charge&&charge.particles.length===4,'No single complete charge set M'+mod);
      assertColor(charge.color.toArray(),RAIL_CHARGE_RGB[mod],'Rail charge M'+mod);
      const chargeLights=lightState(fx),chargeFrame=frame(b.scene,b.cam,true);images['rail-m'+mod+'-charge']=chargeFrame.png;
      const chargePower=Math.max(0,...chargeLights.map(l=>l.power));
      const visibility=[...fx.batches.values()].map(batch=>[batch,batch.mesh.visible]);
      for(const [batch] of visibility)batch.mesh.visible=false;
      const lamp=fx.lights.find(l=>l.userData.owner===charge.owner&&l.intensity>0);
      insist(lamp,'No charge-owned dynamic source M'+mod);
      const power=lamp.intensity;lamp.intensity=0;const unlit=frame(b.scene,b.cam);lamp.intensity=power;
      const charged=frame(b.scene,b.cam),chargeContribution=difference(unlit.pix,charged.pix);
      for(const [batch,visible] of visibility)batch.mesh.visible=visible;
      insist(chargeContribution.changedPixels>0,'Charge did not illuminate opaque map/tank M'+mod);
      for(let i=0;i<Math.ceil(w.s.charge/STEP)+3&&w.charge>=0;i++)advance(1);
      insist(event&&event.fxV===1,'No tagged shot M'+mod);
      const segment=fx.rail.segments.find(s=>s.age<s.life),shotLights=lightState(fx),shotPower=Math.max(0,...shotLights.map(l=>l.power));
      insist(segment&&shotPower>chargePower,'Muzzle burst did not exceed charge M'+mod);assertColor(segment.color.toArray(),RAIL_BEAM_RGB[mod],'Rail beam M'+mod);
      const shotFrame=frame(b.scene,b.cam,true);images['rail-m'+mod+'-shot']=shotFrame.png;
      const before=live(fx).length,accepted=present.call(fx.rail,event,0),after=live(fx).length;
      insist(accepted===false&&before===after,'Duplicate shot restarted M'+mod);
      advance(13);const late=frame(b.scene,b.cam,true);if(mod===3)images['rail-m3-tail']=late.png;
      const active=fx.rail.segments.filter(s=>s.age<s.life).length;
      advance(50);insist(!fx.rail.segments.some(s=>s.age<s.life)&&!fx.rail.charges.has(w),'Rail expired state survived M'+mod);
      rows.push({mod,chargePower,shotPower,chargeContribution,chargeLights,shotLights,event,particlesAtShot:before,duplicate:{accepted,before,after},tailSegments:active,expiredSegments:0});
    }finally{fx.rail.shot=present;}
  }
  return {rows,images,note:'Actual equipment M0-M3 and ordinary charge/firing ticks. Exact world damage equivalence is checked separately by CPU fixtures.'};
}
export async function twinsFlight(){
  const rows=[],images={};
  for(let mod=0;mod<4;mod++){
    await equip('twins',mod);const b=app.battle,p=b.player,fx=b.fx;p.spawn(vector(0,50,0),0);p.activate();p.update(0,1);
    camera([8,55,12],[0,51,-5],55);beginShot();advance(3);
    const projectile=b.projectiles.list[0];insist(projectile,'No Twins projectile M'+mod);
    const lamp=fx.lights.find(l=>l.userData.owner===projectile&&l.intensity>0);insist(lamp,'No projectile-owned Twins lamp M'+mod);
    assertColor(lamp.color.toArray(),TWINS_RGB[mod],'Twins M'+mod);
    const before={pos:projectile.pos.toArray(),light:lamp.position.toArray(),color:lamp.color.toArray()};
    advance(3);insist(lamp.position.distanceTo(projectile.pos)<1e-5,'Twins light separated from projectile');
    const after={pos:projectile.pos.toArray(),light:lamp.position.toArray()};
    if(mod===3)images['twins-m3-flight']=frame(b.scene,b.cam,true).png;
    projectile.dead=true;b.projectiles.step(STEP);fx.update(.12);
    const remaining=fx.lights.filter(l=>l.userData.owner===projectile&&l.intensity>0).length;
    insist(!remaining,'Removed Twins projectile retained light');rows.push({mod,before,after,remainingLights:remaining,pool:fx.lights.length});
  }
  return {rows,images,note:'Ordinary projectile motion at an elevated empty fixture; no camera/physics tuning change.'};
}

export function railWarm(){
  const b=app.battle,R=app.R,r=R.r,rows=[];
  try{
    for(const phase of ['loaded','rebuilt']){
      b.fx.clear();
      if(phase==='rebuilt'){R.configure({...R.g,gMSAA:R.g.gMSAA===4?2:4});R.prepare(b.scene,b.cam);}
      const pass=R.passes.rail;
      const programs=()=>[pass.material,pass.composite].map(m=>r.properties.get(m).currentProgram?.id??null);
      const before=programs(),allocated=!!r.properties.get(pass.signal.texture).__webglTexture;
      insist(pass.warmed&&allocated&&before.every(x=>x!=null),'Rail GPU resources not warm before '+phase+' shot');
      const at=b.player.worldMuzzle(0),end=at.clone().add(vector(0,0,-30));
      b.fx.rail.shot({fxV:1,id:'qa:warm',generation:0,tick:0,shotSeq:phase==='loaded'?1:2,mod:3,p:at.toArray(),end:end.toArray()},.2);
      b.fx.update(0);frame(b.scene,b.cam);
      const after=programs();insist(before.every((x,i)=>x===after[i]),'First rail changed prepared programs');
      rows.push({phase,warmed:pass.warmed,signalAllocatedBeforeShot:allocated,programIDsBefore:before,programIDsAfter:after});
    }
    return {rows,note:'Program identity and GPU target allocation checked before first active shot after load and explicit rebuild. Does not assign an FPS to the driver compilation.'};
  }finally{b.fx.clear();R.configure({...R.g,gMSAA:4});}
}
