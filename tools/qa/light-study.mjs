// T-062, page-side diagnostics only; see docs/plans/T-062/light-study.md.
import * as T from 'three';
import { getImage } from '/js/core/assets.js';
import { TQ, upscaleImage } from '/js/gfx/texquality.js';
import { GFX_PRESETS } from '/js/core/settings.js';
import { input } from '/js/core/input.js';
import { FX } from '/js/gfx/effects.js';
import { camera, equip, beginShot, advance, renderSample } from '/__qa/audit-page.mjs';

const app = window.__app, step = 1 / 60, v = (...a) => new T.Vector3(...a);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
const summary = arr => { const a = [...arr].sort((x,y) => x-y); return { n:a.length, p50:percentile(a,.5), p95:percentile(a,.95), p99:percentile(a,.99), max:a.at(-1) }; };
const luma = (pix, i) => .2126*pix[i] + .7152*pix[i+1] + .0722*pix[i+2];
function shot(scene, cam, png = false) {
  const R = app.R, r = R.r, gl = r.getContext();
  const auto = r.info.autoReset; r.info.autoReset = false;
  try {
    r.info.reset(); R.frameNo = 32; R.render(scene, cam);
    const w=gl.drawingBufferWidth, h=gl.drawingBufferHeight;
    if(w!==800 || h!==450)throw Error(`Unexpected framebuffer after render: ${w}x${h}`);
    const pix = new Uint8Array(w*h*4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
    if (gl.getError() !== gl.NO_ERROR) throw Error('GL readback error');
    return { pix, w, h, calls:r.info.render.calls, png:png ? app.canvas.toDataURL().split(',')[1] : undefined };
  } finally { r.info.autoReset = auto; }
}

export async function start() {
  app.settings.applyPreset('high');
  // Restore normal player/camera controls after the baseline harness's boot defaults. No OS input.
  app.settings.setMany({ cMode:'mouse', cSpeedFov:1, cSpeedFx:.2, cNitroFx:.35, cRideMotion:.65, pCamShake:1, pOutlines:'contour' });
  const b = await app.startBattle({ mapId:'summer_2042', mode:'TDM', bots:3, maxPlayers:4, timeLimit:15,
    botLevel:'easy', botTier:'mixed', gold:false, playerLoadout:{ hull:'viking', hullMod:3, turret:'thunder', turretMod:3, paint:'colormap', skin:null } });
  if (!b || b.state !== 'play') throw Error('No playable battle');
  const missing = new Set(), ready = new Set();
  b.scene.traverse(o => { for (const m of [].concat(o.material || [])) for (const t of [m.map,m.normalMap,m.roughnessMap]) if(t) ready.add(t); });
  await Promise.all([...ready].map(t=>t.userData.ready));
  for(const t of ready) if(!t.image || t.userData.missing) missing.add(t.uuid);
  const mismatches = Object.entries(GFX_PRESETS.high.v).filter(([key,value])=>app.R.g[key]!==value);
  if(missing.size || mismatches.length) throw Error(`Fixture not ready: ${missing.size} missing textures, overrides ${JSON.stringify(mismatches)}`);
  // Do not spawn random pickup meshes in a timing run (known red baseline belongs to a different test).
  b.bonuses.timer = 1e6;
  return { map:b.meta.id, roster:b.tanks.map(t=>t.loadout), gfx:app.R.g, seed:6201, mapsReady:ready.size,
    missing:missing.size, differences:mismatches, shadowResolution:b.sun.shadow.mapSize.x, exposure:b.scene.userData.exposure,
    sceneEnvironment:b.scene.environmentIntensity, tankMaterialEnvironment:b.player.hullMat.envMapIntensity, explicitTankEnv:!!b.player.hullMat.envMap };
}

// No gl.finish, readbacks or GPU timers in the RAF series. Headless RAF interval is not monitor latency.
export async function pacing(driving=false) {
  if(app.softGpu) return {skipped:'software GPU, no hardware pacing claim'};
  const b=app.battle, rows=[],events=[]; let prev=null,maxSpeed=0,maxFov=0;
  input.clear();input.enabled=true;
  for(let f=0;f<265;f++) {
    const now=await new Promise(requestAnimationFrame), dt=prev==null?1/60:Math.min(.1,(now-prev)/1000);
    if(driving){if(f===25)input.down.add('KeyW');if(f===105)input.down.add('KeyA');if(f===150)events.push({frame:f,nitroApplied:b.bonuses.useSupply(b.player,'nitro')});if(f===165)input.down.delete('KeyA');}
    const t0=performance.now(); b.frame(dt); const t1=performance.now(); app.R.render(b.scene,b.cam);
    const t2=performance.now(); app.hud.update(dt); input.endFrame(); const t3=performance.now();
    if(f>=25){rows.push({interval:now-prev, update:t1-t0, renderSubmit:t2-t1, hud:t3-t2, cpu:t3-t0});maxSpeed=Math.max(maxSpeed,Math.hypot(b.player.velocity.x,b.player.velocity.z));maxFov=Math.max(maxFov,b.cam.fov);} prev=now;
  }
  input.clear();
  const stats=Object.fromEntries(Object.keys(rows[0]).map(k=>[k,summary(rows.map(r=>r[k]))]));
  return {warm:25, driving, events, maxSpeed, maxFov, rows, stats, above25ms:rows.filter(r=>r.interval>25).length, above33_34ms:rows.filter(r=>r.interval>33.34).length};
}
export const drivingPacing=()=>pacing(true);

// Unlike pacing(), do NOT manually step or render. Observe the single existing scheduled App.loop.
export async function liveCadence() {
  if(app.softGpu) return {skipped:'software renderer; not used for a display-rate diagnosis'};
  const original=app.settings.get('gFpsLimit'), manual=app.manual, variants=[];
  try {
    app.manual=false;
    for(const limit of [30,0,60,120,144,240]) {
      const win=app.openSettings('gfx'), label=limit ? String(limit) : 'монитор';
      try {
        const row=[...win.body.querySelectorAll('.srow')].find(el=>el.querySelector('.st')?.textContent==='Ограничение FPS');
        const button=[...row.querySelectorAll('.seg button')].find(el=>el.textContent===label);
        button.click(); // DOM only, never native input; temporary isolated profile.
        if(!button.classList.contains('on') || app.settings.get('gFpsLimit')!==limit || JSON.parse(localStorage.getItem('tanki2011.settings.v3')).gFpsLimit!==limit)
          throw Error('FPS selection not committed by settings UI: '+label);
      } finally { win.close(); }
      await wait(700); // Let HUD/normal rendering settle after closing the panel; not sampled.
      variants.push(await globalThis.recordTankiFrames(2));
    }
    return {variants, controls:'Real settings row and production App.loop. Per-callback JS wall times. No GPU finish, second RAF driver or presentation timestamps.'};
  } finally { app.manual=manual; app.settings.set('gFpsLimit',original); }
}

function park() {
  const b=app.battle, p=b.player; b.fx.clear(); b.bonuses.clear(); b.projectiles.clear();
  for(const t of b.tanks) if(t!==p){t.root.visible=false;if(t.contactShadow)t.contactShadow.visible=false;}
  input.clear(); input.enabled=false; p.spawn(v(-17.5,9,-17.5),0);p.activate();
  for(let i=0;i<90;i++){p.physicsStep(step); b.physics.step(step); p.postStep();}
  p.update(0,1); p.hitFlash=0; p.hullMat.emissive.set(0);p.turretMat.emissive.set(0);
  app.R.speedFx=app.R.nitroFx=0;app.hud.root.style.visibility='hidden';
  return b;
}

// One variable in the *composition*: keep projected details/paint and baked occlusion;
// optionally remove just the bright half of the baked lightmap. Full reconstruction is the null control.
async function rebuiltPaint(meta, file, reference, cutHighlights) {
  const [lm,det,paint]=await Promise.all([getImage('tanks/'+meta.lightmap),getImage('tanks/'+meta.details),getImage(file)]);
  const W=lm.width,H=lm.height;
  const make=()=>{const c=document.createElement('canvas');c.width=W;c.height=H;return c;};
  const tex=make(),ctx=tex.getContext('2d',{willReadFrequently:true}), map=make(),mx=map.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle=ctx.createPattern(paint,'repeat');ctx.fillRect(0,0,W,H);mx.drawImage(lm,0,0,W,H);
  const im=mx.getImageData(0,0,W,H), data=im.data;
  for(let i=0;i<data.length;i+=4)for(let k=0;k<3;k++){
    const n=data[i+k]/255;data[i+k]=Math.round(255*(n<.5?.5-(.5-n)*.92:.5+(n-.5)*(cutHighlights?0:.5)));
  }
  mx.putImageData(im,0,0);ctx.globalCompositeOperation='hard-light';ctx.drawImage(map,0,0);
  ctx.globalCompositeOperation='source-over';ctx.drawImage(det,0,0,W,H);
  const scale=TQ.up>=2?(Math.max(W,H)<=280?4:2):1;
  const out=new T.CanvasTexture(scale>1?upscaleImage(tex,{scale,sharpen:TQ.sharpen,repeat:false,maxOut:2048})||tex:tex);
  for(const k of ['colorSpace','anisotropy','minFilter','magFilter','flipY','wrapS','wrapT','generateMipmaps'])out[k]=reference[k];
  return out;
}
function addModes(material, kind, mode, specScale = {value: 1}) {
  const clone=material.clone(), hook=material.onBeforeCompile, cache=material.customProgramCacheKey();
  clone.onBeforeCompile=function(shader,r){
    hook.call(material,shader,r);shader.uniforms.qaMode=mode;shader.uniforms.qaKind={value:kind};shader.uniforms.qaSpecScale=specScale;
    const marker='#include <opaque_fragment>';
    if(!shader.fragmentShader.includes('vec3 totalSpecular =')||!shader.fragmentShader.includes(marker))throw Error('Unknown standard shader');
    shader.fragmentShader='uniform int qaMode; uniform int qaKind; uniform float qaSpecScale;\n'+shader.fragmentShader.replace(marker,`
      if(qaMode==1) outgoingLight=vec3(0.0);
      if(qaMode==2) outgoingLight=qaKind==1?vec3(1.,0.,0.):vec3(0.,1.,0.);
      if(qaMode==3) outgoingLight-=reflectedLight.directSpecular;
      if(qaMode==4) outgoingLight-=reflectedLight.indirectSpecular;
      if(qaMode==5) outgoingLight-=totalSpecular;
      if(qaMode==6) outgoingLight-=reflectedLight.directDiffuse;
      if(qaMode==7 && qaKind==1) outgoingLight-=(1.0-qaSpecScale)*(reflectedLight.directSpecular+reflectedLight.indirectSpecular);
      ${marker}`);
  };
  clone.customProgramCacheKey=()=>cache+'|qa-components-v1';return clone;
}
function masks(a,b,w,h){
  const cls=new Uint8Array(w*h), result={tank:[],map:[]};
  for(let i=0;i<cls.length;i++){const k=i*4;cls[i]=b[k]-a[k]>160?1:b[k+1]-a[k+1]>160?2:0;}
  // Exclude the silhouette/AA boundary and take every other pixel in x/y.
  for(let y=2;y<h-2;y+=2)for(let x=2;x<w-2;x+=2){const i=y*w+x,c=cls[i];if(c&&[i+1,i-1,i+w,i-w].every(j=>cls[j]===c))result[c===1?'tank':'map'].push(i*4);}
  if(result.tank.length<100 || result.map.length<100)throw Error('Insufficient visible surface mask');
  return result;
}
function diff(base,test,roi){
  let sum=0,max=0,changed=0;const ds=[];
  for(const i of roi){const d=luma(base,i)-luma(test,i);sum+=d;ds.push(d);
    const m=Math.max(...[0,1,2].map(k=>Math.abs(base[i+k]-test[i+k])));max=Math.max(max,m);if(m>2)changed++;}
  ds.sort((a,b)=>a-b);return {n:roi.length,meanDrop:sum/roi.length,p95Drop:percentile(ds,.95),maxAbsRGB:max,changedAbove2:changed};
}
export async function materials(withTankSpecCandidate=false){
  const b=park(),p=b.player,links=[],cache=new Map(),tmp=[],mode={value:0},specScale={value:1};
  const productionStrength=[p.hullMesh,p.turretMesh].map(o=>o.material.userData.paintSpecularStrength).filter(Boolean);
  const savedStrength=productionStrength.map(u=>u.value);
  if(withTankSpecCandidate)for(const u of productionStrength)u.value=1;
  const swap=(o,kind)=>{const src=o.material;if(!src?.isMeshStandardMaterial||src.transparent||!src.visible)return;
    let variants=cache.get(src);if(!variants)cache.set(src,variants=new Map());
    if(!variants.has(kind))variants.set(kind,addModes(src,kind,mode,specScale));
    links.push([o,src]);o.material=variants.get(kind);};
  const pairs=[[p.hullMesh,p.hullMeta],[p.turretMesh,p.turretMeta]], td=[];
  for(const [mesh,meta] of pairs){const m=mesh.material, normal=m.normalScale.clone();
    const control=await rebuiltPaint(meta,p.paintFile,m.map,false), noHi=await rebuiltPaint(meta,p.paintFile,m.map,true);
    tmp.push(control,noHi);td.push({mesh,map:m.map,env:m.envMapIntensity,normal,control,noHi});}
  const target=p.curPos.clone().add(v(0,1.05,0)); const views=[['low-side',[5.8,.8,2.7]],['oblique',[5.2,1.5,-3.2]],['higher',[-3.8,3.5,5.6]]];
  const measurements=[],images={};let native;
  try{
    for(const [id,offset] of views){
      const alternatives=[0,25,-25,50,-50,75,-75,100,-100,125,-125,150,-150,180];
      const eye=alternatives.map(a=>target.clone().add(v(...offset).applyAxisAngle(v(0,1,0),a*Math.PI/180))).find(q=>b.physics.visible(target,q));
      if(!eye)throw Error('No clear angle at requested height: '+id);
      camera(eye.toArray(),target.toArray(),58);
      if(!links.length){native=shot(b.scene,b.cam).pix;swap(p.hullMesh,1);swap(p.turretMesh,1);b.map.group.traverse(o=>swap(o,2));}
      const frame=m=>{mode.value=m;return shot(b.scene,b.cam);};
      const full=frame(0), mask=masks(frame(1).pix,frame(2).pix,full.w,full.h);
      const upper={};for(const [key,indices] of Object.entries(mask)){
        const sorted=[...indices].sort((i,j)=>luma(full.pix,j)-luma(full.pix,i));upper[key]=sorted.slice(0,Math.max(1,Math.ceil(sorted.length/10)));}
      const fields={};const measure=(name,other)=>{fields[name]={};for(const key of ['tank','map'])fields[name][key]=diff(full.pix,other,upper[key]);};
      if(!measurements.length){measure('hookIdentity',native);if(fields.hookIdentity.tank.maxAbsRGB>2||fields.hookIdentity.map.maxAbsRGB>2)throw Error('Diagnostic shader changed beauty');}
      for(const [name,m] of [['noDirectSpec',3],['noIndirectSpec',4],['noSpec',5],['noDirectDiffuse',6]])measure(name,frame(m).pix);
      for(const t of td)t.mesh.material.normalScale.set(0,0);measure('noTankNormal',frame(0).pix);
      for(const t of td){t.mesh.material.normalScale.copy(t.normal);t.mesh.material.envMapIntensity=0;}measure('tankMaterialEnvZero',frame(0).pix);
      for(const t of td){t.mesh.material.envMapIntensity=t.env;t.mesh.material.map=t.control;}measure('paintRebuildControl',frame(0).pix);
      if(fields.paintRebuildControl.tank.maxAbsRGB>2)throw Error('Paint reconstruction not pixel-equivalent');
       for(const t of td)t.mesh.material.map=t.noHi;measure('noBakedBrightTank',frame(0).pix);
       for(const t of td)t.mesh.material.map=t.map;
       const si=b.scene.environmentIntensity;b.scene.environmentIntensity=0;measure('sceneEnvZero',frame(0).pix);b.scene.environmentIntensity=si;
       if(withTankSpecCandidate){
         const luminance = (pix,indices) => {const a=indices.map(i=>luma(pix,i)).sort((x,y)=>x-y);return {p50:percentile(a,.5),p95:percentile(a,.95),p99:percentile(a,.99)};};
         const readings=[];
         for(const factor of [1,.5,.4,.25]){
           specScale.value=factor;const pix=frame(7).pix;
           readings.push({factor,tank:diff(full.pix,pix,upper.tank),map:diff(full.pix,pix,upper.map),
             baseY:luminance(full.pix,upper.tank),candidateY:luminance(pix,upper.tank)});
           if(productionStrength.length){
             for(const u of productionStrength)u.value=factor;
             const actual=frame(0).pix;
             readings.at(-1).production={tank:diff(pix,actual,mask.tank),map:diff(pix,actual,mask.map)};
             for(const u of productionStrength)u.value=1;
           }
           if(id==='oblique'&&factor===.25){mode.value=7;images['oblique-specular-quarter']=shot(b.scene,b.cam,true).png;}
         }
         specScale.value=1;
         fields.specCandidateControl={identityTankMax:readings[0].tank.maxAbsRGB,identityMapMax:readings[0].map.maxAbsRGB,
           mapMaxByFactor:readings.map(x=>({factor:x.factor,maxAbsRGB:x.map.maxAbsRGB,changedAbove2:x.map.changedAbove2}))};
         // The final 5-tap sharpener can propagate a one-level rounding difference
         // across the tank silhouette. Whole-map specular changes are rejected.
         if(readings[0].tank.maxAbsRGB>1||readings[0].map.maxAbsRGB>1||readings.some(x=>x.map.maxAbsRGB>1 ||
           (x.production && (x.production.tank.maxAbsRGB>1||x.production.map.maxAbsRGB>1))))throw Error('Specular production/control mismatch');
         fields.tankSpecularScale=readings;
       }
      measure('roundTrip',frame(0).pix);
      for(const key of ['tank','map'])if(fields.roundTrip[key].maxAbsRGB>2)throw Error('Round-trip changed frame');
      const lum={};for(const k of ['tank','map']){const sorted=mask[k].map(i=>luma(full.pix,i)).sort((a,b)=>a-b); lum[k]={samples:sorted.length,p50:percentile(sorted,.5),p95:percentile(sorted,.95),p99:percentile(sorted,.99),anyChannel250:mask[k].filter(i=>Math.max(...full.pix.subarray(i,i+3))>=250).length};}
      measurements.push({id,eye:eye.toArray(),target:target.toArray(),fov:58,lum,fields});
      if(id!=='higher')for(const [name,m] of [['beauty',0],['noSpec',5]]){mode.value=m;images[id+'-'+name]=shot(b.scene,b.cam,true).png;}
      mode.value=0; await wait(45);
    }
  }finally{for(const [o,m] of links)o.material=m;productionStrength.forEach((u,i)=>u.value=savedStrength[i]);for(const m of [...cache.values()].flatMap(v=>[...v.values()]).concat(tmp))m.dispose();}
  return {measurements,images};
}
export const stage3spec=()=>materials(true);

// Isolate the actual hull-mounted SpotLight's parameters from daylight. The moving caster lies
// between lamp and receiver but behind the camera: it cannot cover the measured patch on screen.
export function headlamp(acceptStage3=false){
  const b=app.battle,p=b.player,src=p.headlight;const scene=new T.Scene(),cam=new T.PerspectiveCamera(44,800/450,.1,50);
  p.setHeadlights(true);const l=src.clone();p.setHeadlights(false);scene.add(l,l.target);
  const actualShadow=l.castShadow,actualMap=l.shadow.mapSize.toArray();
  l.castShadow=false; // Deliberate unshadowed negative control, never a production policy.
  const origin=l.position.clone(),d=l.target.position.clone().sub(origin).normalize(),mid=origin.clone().addScaledVector(d,4),end=origin.clone().addScaledVector(d,8);
  const geom=new T.PlaneGeometry(9,6),solid=new T.BoxGeometry(.7,1.7,.5),mat=new T.MeshStandardMaterial({color:0xb0b0b0,roughness:1});
  const receiver=new T.Mesh(geom,mat),caster=new T.Mesh(solid,mat);receiver.position.copy(end);receiver.receiveShadow=true;caster.position.copy(mid);caster.castShadow=true;
  scene.add(receiver,caster,new T.HemisphereLight(0xffffff,0xffffff,.08));
  cam.position.copy(end).add(v(2.8,2.1,3.5));cam.lookAt(end);cam.updateMatrixWorld(true);
  const points=[end,end.clone().add(v(2,0,0))], uv=points.map(pt=>pt.clone().project(cam));const results=[],images={};
  const record=(name)=>{const {pix,w,h,calls,png}=shot(scene,cam,true);images[name]=png;
    const means=uv.map(pt=>{const x=Math.floor((pt.x*.5+.5)*w),y=Math.floor((pt.y*.5+.5)*h);let sum=0;for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++)sum+=luma(pix,4*((y+j)*w+x+i));return sum/49;});
    results.push({name,meanDisplayY:means,calls,shadow:l.castShadow,intensity:l.intensity,casterX:caster.position.x});};
  try{
    const power=l.intensity;l.intensity=0;record('lamp-dark');l.intensity=power;record('lamp-shipped');
    l.shadow.mapSize.set(512,512);l.castShadow=true;record('lamp-test-shadow');caster.position.x+=1;record('lamp-test-moved');
    if(results[1].meanDisplayY[0]-results[0].meanDisplayY[0]<3 || results[1].meanDisplayY[0]-results[2].meanDisplayY[0]<3 || results[3].meanDisplayY[0]-results[2].meanDisplayY[0]<3 || results[1].meanDisplayY[1]-results[3].meanDisplayY[1]<3)throw Error('Headlamp ROI control failed');
    if(acceptStage3){
      if(!actualShadow || actualMap.some(x=>x!==512))throw Error('Production light has no bounded shadow map');
      caster.scale.set(20,10,1);record('lamp-opaque-wall');
      if(results[4].meanDisplayY.some((y,i)=>Math.abs(y-results[0].meanDisplayY[i])>1))throw Error('Headlamp leaked through opaque wall');
      l.intensity=0;l.castShadow=false;record('lamp-off-return');
      if(results[5].meanDisplayY.some((y,i)=>Math.abs(y-results[0].meanDisplayY[i])>1))throw Error('Headlamp off did not return to dark control');
    }
    return {results,actualShadow,actualMap,origin:origin.toArray(),direction:d.toArray(),receiver:points.map(v=>v.toArray()),camera:cam.position.toArray(),images};
  }finally{app.R.releaseScene(scene);l.shadow.dispose();geom.dispose();solid.dispose();mat.dispose();}
}
export function stage3lamp(){
  const b=app.battle,p=b.player,base=app.settings.gfx(),rows=[];
  const state=name=>{const l=p.headlight;rows.push({name,on:p.headlights,power:l.intensity,shadow:l.castShadow,map:l.shadow.mapSize.toArray()});};
  try {
    p.setHeadlights(true);state('high');
    app.settings.setGfx('gShadows',0);state('shadows off');
    app.settings.setGfx('gShadows',base.gShadows);state('shadows restored');
    app.settings.setGfx('gDynLights',false);state('dynamic off');
    app.settings.setGfx('gDynLights',base.gDynLights);state('dynamic restored');
    app.settings.set('pHeadlights',false);state('feature disabled');
    app.settings.set('pHeadlights',true);p.setHeadlights(true);state('feature restored');
    app.settings.setGfx('gLit',false);state('unlit');
    app.settings.setGfx('gLit',true);state('lit restored');
    for(const row of rows)if((['high','shadows restored','dynamic restored','feature restored','lit restored'].includes(row.name)) !== (row.power>0 && row.shadow))throw Error('Headlight policy '+JSON.stringify(row));
    p.setHeadlights(false);
    return {...headlamp(true),policy:rows};
  }finally{app.settings.setMany(base);app.settings.set('pHeadlights',true);p.setHeadlights(false);}
}

export async function rail() {
  // In one frozen *actual shot*, assess the RGB contribution of the pack bitmap, not just its presence in a batch.
  await equip('railgun'); beginShot(); advance(70);
  const b=app.battle, batches=[...b.fx.batches.entries()], pack=b.fx.batches.get('pack:rail/beam/m3+');
  if(!pack || pack.geo.instanceCount!==1 || !b.physics.visible(b.player.centerWorld(), b.cam.position)) throw Error('No visible rail fixture');
  const side=pack.mat.side, original=batches.map(([,x])=>x.mesh.visible), images={},results=[];
  const render=()=>shot(b.scene,b.cam,true);
  const layers=(on)=>{for(const [key,x] of batches)x.mesh.visible=on(key);};
  const stats=(base,s)=>{let changed=0,max=0;for(let i=0;i<s.pix.length;i+=4){const m=Math.max(...[0,1,2].map(k=>Math.abs(s.pix[i+k]-base.pix[i+k])));if(m>2)changed++;max=Math.max(m,max);}return {changed,max};};
  try {
    const full=render();images['rail-as-shipped']=full.png;
    layers(()=>false);const none=render();
    layers(k=>k==='pack:rail/beam/m3+'); const ordinary=render();results.push({layer:'pack only; shipped FrontSide',...stats(none,ordinary)});
    pack.mat.side=T.BackSide;pack.mat.needsUpdate=true;
    const reversed=render();images['rail-strip-control']=reversed.png;results.push({layer:'same pack only; BackSide control',...stats(none,reversed)});
    pack.mat.side=side;pack.mat.needsUpdate=true;
    const again=render();results.push({layer:'FrontSide restored',...stats(none,again)});
    layers(k=>k==='proc:glow+');results.push({layer:'procedural glow only',...stats(none,render())});
    if(results[0].changed<=100 || results[1].changed!==0 || results[0].changed!==results[2].changed) throw Error('Front-facing strip regression');
    return {results,images,note:'Non-FX scene and transient muzzle light retained in every frame; no sim steps between variants.', position:b.cam.position.toArray(), shot:{ origin:pack.list[0].pos.toArray(), axis:pack.list[0].axis.toArray(),age:pack.list[0].t }, side, packedImage:!!pack.mat.uniforms.map.value.image};
  } finally {pack.mat.side=side;pack.mat.needsUpdate=true;batches.forEach(([,x],i)=>x.mesh.visible=original[i]);}
}

export function underBridge(acceptStage3=false){
  const b=park(), p=b.player,down=v(0,-1,0),up=v(0,1,0);
  const candidates=[];
  for(const z of [-17.5,-20,-15,-12.5,-22.5,-10,-25]) for(const x of [-17.5,-16,-19,-14,-21]) {
    const h=b.physics.cast(v(x,8,z),down,25,{staticOnly:true,solid:false});
    if(!h || h.dist<3 || h.normal.y<.95)continue;
    const pt=h.point.clone().addScaledVector(up,.05), roof=b.physics.cast(pt,up,15,{staticOnly:true});
    if(!roof || roof.dist<3 || !b.physics.cast(pt,b.sunDir,150,{staticOnly:true}))continue;
    const to=pt.clone().add(v(0,1.1,0));
    const eyes=[[-4,3.1,5],[4,3.1,5],[-4,2.8,-5],[4,2.8,-5],[-5,2.2,0],[5,2.2,0]];
    const eye=eyes.map(a=>to.clone().add(v(...a))).find(e=>b.physics.visible(to,e));
    if(eye)candidates.push({pt,eye,to});
  }
  if(!candidates.length)throw Error('Could not place tank under actual bridge');
  const {pt,eye,to}=candidates[0];p.spawn(pt,0);p.activate();
  for(let i=0;i<100;i++){p.physicsStep(step);b.physics.step(step);p.postStep();}p.update(0,1);
  b.skyBox?.follow(b.cam);camera(eye.toArray(),to.toArray(),55);b.scene.updateMatrixWorld(true);
  const pts={near:[],far:[]},g=b.map.group.children.filter(o=>o.isMesh&&o.visible&&o.material.isMeshStandardMaterial&&!o.material.transparent);
  for(const group of ['near','far'])for(const sgn of [-1,1])for(const gap of (group==='near'?[.06,.15,.3,.48]:[1.5,1.8,2.2,2.7])) for(let iz=-5;iz<=5;iz++){
    const query=v(sgn*(p.halfSize.x+gap),0,p.halfSize.z*iz/6).applyQuaternion(p.curQuat).add(p.curPos);query.y+=1.2;
    const floor=b.physics.cast(query,down,2.5,{staticOnly:true}); if(!floor || floor.normal.y<.95)continue;
    const floorP=floor.point, sunBlocked=b.physics.cast(floorP.clone().addScaledVector(up,.05),b.sunDir,150,{staticOnly:true});if(!sunBlocked)continue;
    const ray=new T.Raycaster(eye.clone(),floorP.clone().sub(eye).normalize());const hit=ray.intersectObjects([...g,p.hullMesh,p.turretMesh],false)[0];
    if(!hit||hit.object.userData.tank||hit.point.distanceTo(floorP)>.13)continue;
    const ndc=floorP.clone().project(b.cam); if(Math.abs(ndc.x)>.98||Math.abs(ndc.y)>.98||Math.abs(ndc.z)>1)continue;
    const pixel=Math.floor((ndc.y*.5+.5)*450)*800+Math.floor((ndc.x*.5+.5)*800);
    if(!pts[group].includes(pixel))pts[group].push(pixel);
  }
  if(pts.near.length<5||pts.far.length<3)throw Error('Insufficient visible shade receivers '+pts.near.length+'/'+pts.far.length);
  const base=app.R.g,images={},sets={};
  try {
    for(const [noTank,key] of [[false,'normal'],[true,'omitTankFromGBuffer']]){
      p.hullMesh.userData.noAO=p.turretMesh.userData.noAO=noTank;const frames=[];
      for(const k of [0,.65,1,0]){
        app.R.configure({...base,gContactStrength:k});const it=shot(b.scene,b.cam,!noTank && (frames.length===0||k===.65));frames.push(it.pix);
        if(it.png)images[k?'bridge-contact-on':'bridge-contact-zero']=it.png;
      }
      const compare=(i,zone)=>{const d=pts[zone].map(id=>luma(frames[0],id*4)-luma(frames[i],id*4));return {N:d.length,mean:d.reduce((a,b)=>a+b,0)/d.length,quantiles:summary(d)};};
      sets[key]=Object.fromEntries(['near','far'].map(zone=>[zone,{zeroMean:pts[zone].reduce((q,id)=>q+luma(frames[0],4*id),0)/pts[zone].length,at65:compare(1,zone),at100:compare(2,zone),returnToZero:compare(3,zone)}]));
      for(const s of Object.values(sets[key]))if(![s.zeroMean,s.at65.mean,s.at100.mean,s.returnToZero.mean].every(Number.isFinite)||Math.abs(s.returnToZero.mean)>1)throw Error('Invalid or unstable shade ROI');
    }
    if(acceptStage3){
      const near=sets.normal.near.at65.mean,far=sets.normal.far.at65;
      if(near<4||near>10||Math.abs(far.mean)>1||Math.abs(sets.omitTankFromGBuffer.near.at65.mean)>1)throw Error('Bridge contact calibration failed '+JSON.stringify(sets));
    }
    return {tank:p.curPos.toArray(),eye:eye.toArray(),target:to.toArray(),sun:b.sunDir.toArray(),samplePixelIDsBottomUp:pts,sets,images,
      conditions:'Real summer_2042 floor; static physics ray occludes sun, first closest visible opaque ground mesh corroborates sampled point. GTAO on throughout; no blob, fixed exposure.'};
  }finally{delete p.hullMesh.userData.noAO;delete p.turretMesh.userData.noAO;app.R.configure(base);}
}
export const stage3contact=()=>underBridge(true);

// Same parked map, lights, models and camera, with the headlamp lit in both cases.
export async function lampBudget(){
  const b=park(),p=b.player,l=p.headlight;p.setHeadlights(true);
  camera([-21,15,-10],[-17.5,10.4,-22],55);
  const samples={off:[],on:[]},counts={};
  try {
    for(const on of [false,true,true,false]){
      const key=on?'on':'off'; l.castShadow=on; l.shadow.mapSize.set(512,512);
      for(let i=0;i<3;i++) { app.R.render(b.scene,b.cam);await wait(25); }
      counts[key]=shot(b.scene,b.cam).calls;
      if(!app.softGpu) for(let i=0;i<6;i++){samples[key].push(await renderSample());await wait(50);}
    }
    const result={};for(const k of Object.keys(samples)){const gpu=samples[k].filter(s=>!s.disjoint&&Number.isFinite(s.gpuMs)).map(s=>s.gpuMs);result[k]=gpu.length?summary(gpu):null;}
    return {samples,gpu:result,calls:counts,cam:b.cam.position.toArray(),note:'512x512 local shadow control, one visible tank, high preset, camera fixed; warm GPU times only.'};
  }finally{p.setHeadlights(false);l.castShadow=false;}
}

// A single triangle in the foreground prop, not the brightest decile of the whole map.
// Probe centres in framebuffer coordinates (origin bottom left); graphic ID pass
// independently rejects pixels whose visible material is not the selected batch.
export function propFace() {
  const b = park(), p = b.player, target = p.curPos.clone().add(v(0, 1.05, 0));
  camera([-14.139587481722822, 11.563745307922364, -22.597769361990792], target.toArray(), 58);
  b.scene.updateMatrixWorld(true);
  const objects = [...b.map.group.children.filter(o => o.isMesh && o.visible && !o.isInstancedMesh), p.hullMesh, p.turretMesh];
  const ray = new T.Raycaster(), ndc = new T.Vector2(), groups = new Map();
  for (let y = 226; y <= 282; y += 4) for (let x = 70; x <= 138; x += 4) {
    ndc.set(2*(x+.5)/800-1, 2*(y+.5)/450-1); ray.setFromCamera(ndc, b.cam);
    const h = ray.intersectObjects(objects, false)[0];
    if (!h?.object.userData.prop?.tex || h.object.material.transparent || h.object.material.alphaTest > 0) continue;
    const key = h.object.name + ':' + h.faceIndex;
    if (!groups.has(key)) groups.set(key, { mesh:h.object, face:h.faceIndex, hit:h.point.toArray(), indices:[] });
    groups.get(key).indices.push(4*(y*800+x));
  }
  const facet = [...groups.values()].sort((a,b)=>b.indices.length-a.indices.length)[0];
  if (!facet || facet.indices.length < 25) throw Error('Too few samples on one opaque prop face');
  const {mesh, face, hit} = facet, src = mesh.material, mode = {value:0}, m = addModes(src, 2, mode);
  const frame = n => { mode.value = n; return shot(b.scene, b.cam).pix; };
  const native = frame(0); mesh.material = m;
  try {
    const base = frame(0), black = frame(1), green = frame(2);
    const roi = facet.indices.filter(i=>green[i+1]-black[i+1]>180);
    if (roi.length < 25) throw Error('Prop ID control failed');
    const fields = {hookIdentity:diff(base,native,roi)};
    for (const [name,n] of [['noDirectSpec',3],['noIndirectSpec',4],['noDirectDiffuse',6]]) fields[name] = diff(base,frame(n),roi);
    const I = b.scene.environmentIntensity;
    try { b.scene.environmentIntensity = 0; fields.sceneEnvZero = diff(base,frame(0),roi); }
    finally { b.scene.environmentIntensity = I; }
    fields.roundTrip = diff(base,frame(0),roi);
    if (fields.hookIdentity.maxAbsRGB || fields.roundTrip.maxAbsRGB) throw Error('Prop reference is not pixel stable');
    return {batch:mesh.name, triangle:face, firstHit:hit, eye:b.cam.position.toArray(), target:target.toArray(), fov:b.cam.fov,
      roiBottomUp:roi.map(i=>i/4), beautyY:summary(roi.map(i=>luma(base,i))), fields};
  } finally { mesh.material=src; m.dispose(); }
}

// Same opaque grey texel both in a stock MeshBasicMaterial and in the game's
// billboard shader, with the only setting changed between frames being MSAA.
export function outputPaths() {
  const R=app.R, original=R.g, scene=new T.Scene(), cam=new T.OrthographicCamera(-2,2,1,-1,.1,10);
  scene.background=new T.Color(0); cam.position.z=3;cam.updateMatrixWorld(true);
  const tex=new T.DataTexture(new Uint8Array([128,128,128,255]),1,1);
  tex.colorSpace=T.SRGBColorSpace;tex.needsUpdate=true;
  const geometry=new T.PlaneGeometry(1,1), material=new T.MeshBasicMaterial({map:tex});
  const card=new T.Mesh(geometry,material);card.position.x=-1;scene.add(card);
  const fx=new FX(scene,app.man,'classic');fx.spawn('proc:glow',{pos:v(1,0,0),size:1,life:1,fade:false});
  const batch=fx.batches.get('proc:glow+'), savedTexture=batch.mat.uniforms.map.value;
  batch.mat.uniforms.map.value=tex;batch.update(0);
  const g={...original,gAO:'off',gContactShadows:false,gGI:'off',gBloom:false,gMSAA:0,gSharpen:0,gVignette:0,gContrast:1,gSaturation:1,gPostAA:'off',gTone:'off',gExposure:1};
  const pixel=(a,x)=>[...a.slice((225*800+x)*4,(225*800+x)*4+3)], rows=[];
  const decode = x => x<=.04045 ? x/12.92 : ((x+.055)/1.055)**2.4;
  const encode = x => x<=.0031308 ? 12.92*x : 1.055*x**(1/2.4)-.055;
  try {
    for(const bg of [0,128])for(const alpha of [1,.5])for(const additive of [false,true])for(const exposure of [1,1.8])for(const gMSAA of [0,4,0]) {
      scene.background.setRGB(decode(bg/255),decode(bg/255),decode(bg/255));
      batch.mat.blending=additive?T.AdditiveBlending:T.NormalBlending;
      batch.list[0].alpha=alpha; batch.update(0);
      R.configure({...g,gMSAA,gExposure:exposure}); const s=shot(scene,cam);
      const lin=decode(128/255),back=decode(bg/255), expected=Math.round(255*encode(exposure*(lin*alpha+(additive?back:back*(1-alpha)))));
      const fxRGB=pixel(s.pix,600), basic=pixel(s.pix,200);
      rows.push({bg,alpha,additive,exposure,gMSAA,composer:!!R.composer,basic,fx:fxRGB,expected});
      if(fxRGB.some(c=>Math.abs(c-Math.min(255,expected))>1) || !R.composer)throw Error('Invalid linear blend/output '+JSON.stringify(rows.at(-1)));
    }
    return {inputSRGB:[128,128,128,255], rows};
  } finally { R.releaseScene(scene); R.configure(original); batch.mat.uniforms.map.value=savedTexture; fx.dispose();material.dispose(); geometry.dispose();tex.dispose(); }
}

export async function stageTwo() {
  const output=outputPaths();
  const skin=await (await import('/__qa/audit-page.mjs')).skinComparison();
  if(skin.changedPixels!==0 || skin.liveRetainedModernTexture) throw Error('Live/fresh skin differs: '+JSON.stringify(skin));
  // Probe both camera sides against a known black clear frame. Collinear cases must remain finite.
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(50,800/450,.1,100),fx=new FX(scene,app.man,'classic');
  scene.background=new T.Color(0); fx.spawn('proc:beam',{pos:v(0,0,1),axis:v(0,0,-8),size:.5,life:1,fade:false});fx.update(0);
  const angles=[];
  try {
    for(const eye of [[4,2,0],[-4,2,0],[0,0,3],[0,0,-3]]) {
      cam.position.fromArray(eye);cam.lookAt(0,0,-3);cam.updateMatrixWorld(true);
      const s=shot(scene,cam),n=s.pix.reduce((n,x,i)=>n+(i%4!==3&&x>5),0);angles.push({eye,litChannels:n});
    }
    if(angles[0].litChannels<100 || angles[1].litChannels<100)throw Error('Axis hidden from a side');
  }finally{app.R.releaseScene(scene);fx.dispose();}
  return {output,skin,angles};
}

// Record only actual spawn/flash/scorch calls in Battle.frame. Preloaded but unused assets do not count.
export async function arsenalTrace() {
  const b=park(), target=b.tanks[1], rows=[];
  app.settings.set('cMode','keyboard');
  async function fire(weapon,phase,hold,tail){
    const sprites={},lights={},marks={},sheets=new Set(); let tick=0,lockedTicks=0;
    const fx=b.fx, spawn=fx.spawn,flash=fx.flash,scorch=fx.scorch;
    const tally=(table,key)=>{const entry=table[key]??={n:0,first:tick,last:tick};entry.n++;entry.last=tick;return entry;};
    fx.spawn=function(path,opts,additive=true){
      const canonical=path.startsWith('fx/')?'orig:'+path:path;
      const entry=tally(sprites,canonical);entry.axisCalls=(entry.axisCalls||0)+(opts.axis?1:0);
      const p=spawn.call(this,path,opts,additive);sheets.add(path+(additive?'+':''));return p;
    };
    fx.flash=function(...a){const owner=a[5];const kind=owner&&b.projectiles.list.includes(owner)?'projectile':owner?'owned':'burst';
      tally(lights,`${kind}:${a[1]}:${a[2]}:${a[4]}`);return flash.apply(this,a);};
    fx.scorch=function(pos,normal,size,mark){tally(marks,mark?'pack:'+mark:'proc:scorch');return scorch.call(this,pos,normal,size,mark);};
    try {
      input.clear();input.enabled=true;
      for(tick=1;tick<=hold+tail;tick++){
        if(tick===1)input.down.add('Space');if(tick===hold+1)input.down.delete('Space');
        b.frame(step);input.endFrame();if(b.player.weapon.target===target)lockedTicks++;
      }
      await Promise.all([...sheets].map(k=>fx.batches.get(k)?.ready));
      const missing=[...sheets].filter(k=>{const t=fx.batches.get(k)?.mat?.uniforms.map.value;return !t?.image||t.userData.missing;});
      if(missing.length||!Object.keys(sprites).length)throw Error('Empty or missing runtime sprite: '+weapon+' '+missing.join(','));
      if(weapon==='isida' && ((phase!=='idle')!==!!lockedTicks || !Object.keys(sprites).some(p=>p.startsWith('pack:isida/'+(phase==='idle'?'idle_spark':phase+'_shaft')))))throw Error('Isida lock or mode not reproduced: '+phase);
      shot(b.scene,b.cam); // One real render per block; counts above are calls, NOT inferred pixel contributions.
      rows.push({weapon,mod:b.player.weapon.fxMod,phase,hold,tail,lockedTicks,sprites,lights,marks,missing});
    } finally {input.clear();delete fx.spawn;delete fx.flash;delete fx.scorch;}
  }
  for(const [weapon,hold,tail] of [['smoky',1,12],['thunder',1,12],['twins',1,100],['ricochet',1,100],
      ['firebird',20,8],['freeze',20,8],['railgun',1,78],['shaft',24,9],['isida',8,2]]){
    await equip(weapon);await fire(weapon,weapon==='isida'?'idle':weapon==='shaft'?'scope-release':'fire',hold,tail);
    if(weapon==='isida'){
      b.player.team='red'; target.team='blue'; b.tanks.push(target);
      target.spawn(b.player.curPos.clone().addScaledVector(b.player.turretDir(),9),0);target.activate();target.update(0,1);
      await fire(weapon,'damage',14,3); target.team='red';target.hp=Math.max(1,target.maxHp*.65);await fire(weapon,'heal',14,3);
    }
    await wait(40);
  }
  return {rows,conditions:'Local real weapon steps; 1/60 s, M3. Keyboard state in the page only; projectile flight and one geometry render per block, no head-to-head client or visibility oracle.'};
}
