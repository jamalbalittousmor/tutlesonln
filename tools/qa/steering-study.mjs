// T-062: production keyboard smoothing -> fixed-step chassis on a static plane.
// No browser, render tree, native input, network or historical handling claim.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE as T, Physics, chassis, manifest } from './gameModules.mjs';

globalThis.window={addEventListener(){},performance:globalThis.performance};
globalThis.document={addEventListener(){}};
const { Battle }=await import('../../game/js/game/battle.js');
const { input }=await import('../../game/js/core/input.js');
const { settings }=await import('../../game/js/core/settings.js');
const { applyPhysicsTuning }=await import('../../game/js/game/tank.js');
const { advanceLocalSteering }=await import('../../game/js/game/steering.js');
await applyPhysicsTuning();
const root=fileURLToPath(new URL('../../',import.meta.url)),args=process.argv.slice(2);
const output=args.includes('--out')?args[args.indexOf('--out')+1]:'qa/out/t062/steering-input-after-fixed.json';
const destination=path.resolve(root,output);
if(fs.existsSync(destination))throw Error('Choose a new output; steering evidence is immutable');
const DT=1/60,wrap=x=>Math.atan2(Math.sin(x),Math.cos(x)),savedSmooth=settings.get('cSteerSmooth');
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const codeFiles=fs.readdirSync(path.join(root,'game/js'),{recursive:true}).filter(f=>f.endsWith('.js')).map(f=>'game/js/'+f.replaceAll('\\','/'));
const sourceFiles=[...new Set(['tools/qa/steering-study.mjs','tools/qa/gameModules.mjs','tools/qa/game-loader.mjs',
  ...codeFiles,'game/lib/three/three.module.js','game/lib/rapier/rapier.js','game/assets/tuning/physics.json','game/orig/manifest.json',
  ...manifest.hulls.filter(h=>['hornet','wasp','viking'].includes(h.id)).flatMap(h=>h.mods.map(m=>'game/orig/tanks/'+m.model))])].sort();
const sourceHashes=Object.fromEntries(sourceFiles.map(f=>[f,createHash('sha256').update(fs.readFileSync(path.join(root,f))).digest('hex')]));
async function run(hull,mod,hz,sign,boost,smooth){
  const ph=new Physics(10),trace=[];let failure;
  try{
    ph.addMap({tris:new Float32Array(),boxes:[{center:new T.Vector3(0,-1,0),half:new T.Vector3(500,1,500),quat:new T.Quaternion()}]});
    const t=await chassis(ph,hull,mod);t.effects.nitro=boost?60:0;t.weapon={scoping:false};
    const b={player:t,tcam:{mouseStyle:false,sniper:false,mode:'fixed'},state:'play',steerS:0,steering:null,steeringTank:t,paused:false,uiPaused:false};
    settings.v.cSteerSmooth=smooth;input.clear();input.enabled=true;
    let acc=0,ticks=0,previousHeading=0,previousCourse=0,unwrappedHeading=0;
    for(let frame=0;frame<11*hz;frame++){
      const at=frame/hz;input.down.clear();
      if(at>=2)input.down.add('KeyW');
      if(at>=6)input.down.add((at<9?sign:-sign)>0?'KeyA':'KeyD');
      Battle.prototype.readPlayerInput.call(b,1/hz);
      acc+=1/hz;
      while(acc>=DT-1e-12){
        advanceLocalSteering(b,DT);t.physicsStep(DT);ph.step(DT);t.postStep();ticks++;acc-=DT;
        const vel=t.body.linvel(),nose=new T.Vector3(0,0,-1).applyQuaternion(t.curQuat);
        const heading=Math.atan2(-nose.x,-nose.z),course=Math.atan2(-vel.x,-vel.z);
        unwrappedHeading+=wrap(heading-previousHeading);
        trace.push({tick:ticks,time:ticks*DT,steer:t.input.steer,speed:Math.hypot(vel.x,vel.z),yaw:t.body.angvel().y,
          courseRate:wrap(course-previousCourse)/DT,heading:unwrappedHeading,slip:wrap(course-heading),grounded:t.grounded});
        previousHeading=heading;previousCourse=course;
      }
      input.endFrame();
    }
    const reverse=trace.filter(r=>r.tick>540),turn=trace.filter(r=>r.tick>480&&r.tick<=540);
    const crossing=key=>{const i=reverse.findIndex((_,j)=>j+2<reverse.length&&reverse.slice(j,j+3).every(r=>r[key]*sign<0));return i<0?null:i+1;};
    const headingBefore=trace.find(r=>r.tick===540).heading;
    return {hull,mod,hz,sign,boost,smoothing:smooth,ticks,flipInputTicks:crossing('steer'),flipYawTicks:crossing('yaw'),
      flipCourseTicks:crossing('courseRate'),overshootDeg:Math.max(...reverse.map(r=>(r.heading-headingBefore)*sign))*180/Math.PI,
      meanTurnSpeed:mean(turn.map(r=>r.speed)),meanTurnSlipDeg:mean(turn.map(r=>Math.abs(r.slip)))*180/Math.PI,
      minimumGrounded:Math.min(...trace.filter(r=>r.tick>120).map(r=>r.grounded)),
      traceSHA256:createHash('sha256').update(JSON.stringify(trace)).digest('hex'),trace};
  }catch(error){failure=error;console.error(`Steering fixture ${hull}/M${mod}/${hz}Hz:`,error.stack);throw error;}
  finally{try{ph.dispose();}catch(error){if(!failure)throw error;console.error('Cleanup after fixture failure:',error.message);}input.clear();}
}
const rows=[];
try{
  for(const [hull,mods,boosts] of [['hornet',[0,3],[false,true]],['wasp',[3],[false]],['viking',[3],[false]]])
    for(const mod of mods)for(const boost of boosts)for(const sign of [-1,1])for(const hz of [30,60,144])
      rows.push(await run(hull,mod,hz,sign,boost,savedSmooth));
  const direct=await run('hornet',3,60,1,false,0),repeat=await run('hornet',3,60,1,false,savedSmooth);
  const matching=rows.find(r=>r.hull==='hornet'&&r.mod===3&&r.hz===60&&r.sign===1&&!r.boost);
  for(const [file,digest] of Object.entries(sourceHashes))if(createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')!==digest)throw Error('Steering source changed during run: '+file);
  const report={label:'after-fixed-steering-production-helper',step:DT,gravity:10,scenario:'2s settle, 4s full throttle, 3s full throttle+steer, 2s opposite steer; real Battle.readPlayerInput once/render frame followed by advanceLocalSteering once per fixed physics tick',
    limitations:'Post-change measurements; immutable steering-before evidence is a separate baseline and is not overwritten. Static plane and isolated chassis. No renderer, camera, DOM keyboard events, seam/slope or dynamic support. Measurements do not define correct 2011 handling.',
    sourceInventory:sourceFiles,sourceScope:'All game JS (including unused modules), harness/loader, tuning, Rapier/Three entry modules, manifest and the three chassis model assets; hashes checked before and after the run.',sourceHashes,rows,direct,repeatMatches:repeat.traceSHA256===matching.traceSHA256};
  if(!report.repeatMatches||rows.some(r=>r.ticks!==660||!Number.isFinite(r.overshootDeg)||r.flipYawTicks==null||r.flipCourseTicks==null))throw Error('Steering fixture invalid');
  fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({output:destination,repeatMatches:report.repeatMatches,rows:rows.map(({trace,...r})=>r),direct:((({trace,...r})=>r)(direct))},null,2));
}finally{settings.v.cSteerSmooth=savedSmooth;}
