// T-062: raw steering on one static plane, no DOM/camera/RAF. Readouts are not 2011 targets.
// From the demo root: node tools/qa/arc-study.mjs [--reverse]. Output: JSON on stdout.
import { createHash } from 'node:crypto';
import { THREE as T, Physics, chassis } from './gameModules.mjs';
// gameModules registers the browser import map for Node; resolve the game import after registration.
const { applyPhysicsTuning } = await import('../../game/js/game/tank.js');
await applyPhysicsTuning();
const dt=1/60, deg=180/Math.PI, wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
const reversal=process.argv.includes('--reverse');
async function run(hull,sign,boost){
  const ph=new Physics(10);
  try {
    ph.addMap({ tris:new Float32Array(), boxes:[{center:new T.Vector3(0,-1,0),half:new T.Vector3(500,1,500),quat:new T.Quaternion()}] });
    const t=await chassis(ph,hull,3), trace=[];
    t.effects.nitro=boost?60:0;
    const advance=(n,gas,steer)=>{const sub=[];t.input.throttle=gas;t.input.steer=steer;
      for(let k=0;k<n;k++){t.physicsStep(dt);ph.step(dt);t.postStep();
        const vel=t.body.linvel(),forward=new T.Vector3(0,0,-1).applyQuaternion(t.curQuat),course=Math.atan2(-vel.x,-vel.z),heading=Math.atan2(-forward.x,-forward.z);
        const r={x:t.curPos.x,z:t.curPos.z,course,heading,speed:Math.hypot(vel.x,vel.z),yaw:t.body.angvel().y,slip:wrap(course-heading),grounded:t.grounded};sub.push(r);trace.push(Object.values(r));}
      return sub;};
    advance(120,0,0);const straight=advance(240,1,0),turn=advance(180,1,sign);
    if(reversal){
      const reversed=advance(120,1,-sign);
      // Require three consecutive opposite samples so noise around zero is not counted as a reversal.
      const crossing=key=>{const i=reversed.findIndex((_,k)=>k+2<reversed.length && reversed.slice(k,k+3).every(r=>r[key]*sign<0));return i<0?null:i+1;};
      let lastHeading=turn.at(-1).heading,lastCourse=turn.at(-1).course,angle=0,overshoot=0;
      for(const r of reversed){angle+=wrap(r.heading-lastHeading)*sign;overshoot=Math.max(overshoot,angle);
        r.courseRate=wrap(r.course-lastCourse)/dt; lastCourse=r.course;lastHeading=r.heading;}
      return {hull,mod:3,sign,boost,entrySpeed:turn.at(-1).speed,flipToYawTicks:crossing('yaw'),flipToCourseTicks:crossing('courseRate'),
        overshootDeg:overshoot*deg,minGrounded:Math.min(...reversed.map(r=>r.grounded)),traceSHA256:createHash('sha256').update(JSON.stringify(trace)).digest('hex')};
    }
    const release=advance(30,1,0);
    const tail=turn.slice(-61);let travel=0,courseTurn=0;
    for(let i=1;i<tail.length;i++){travel+=Math.hypot(tail[i].x-tail[i-1].x,tail[i].z-tail[i-1].z);courseTurn+=wrap(tail[i].course-tail[i-1].course);}
    let after=0,head=turn.at(-1).heading;for(const r of release){after+=wrap(r.heading-head);head=r.heading;}
    return {hull,mod:3,sign,boost,entrySpeed:straight.at(-1).speed,turnSpeed:mean(tail.map(x=>x.speed)),
      pathRadius:Math.abs(courseTurn)>1e-4?travel/Math.abs(courseTurn):null, meanYawDeg:mean(tail.map(x=>x.yaw))*deg,
      avgAbsSlipDeg:mean(tail.map(x=>Math.abs(x.slip)))*deg, minGrounded:Math.min(...turn.map(x=>x.grounded)),
      afterReleaseDeg:after*deg,traceSHA256:createHash('sha256').update(JSON.stringify(trace)).digest('hex')};
  }finally{ph.dispose();}
}
const rows=[];for(const hull of ['hornet','wasp','viking'])for(const boost of (hull==='hornet'?[false,true]:[false]))for(const sign of [-1,1])rows.push(await run(hull,sign,boost));
const repeat=await run('hornet',1,false),stable=repeat.traceSHA256===rows.find(x=>x.hull==='hornet'&&!x.boost&&x.sign===1).traceSHA256;
const scenario=reversal?'2s settle, 4s full gas, 3s full gas+steer, 2s full gas+opposite steer; crossing=first of 3 consecutive opposite yaw/course-rate samples, one-based tick after switch':'2s settle, 4s full gas, 3s full gas+steer, 0.5s full gas after steering release; radius over last 1s=path length/abs(change of velocity heading)';
console.log(JSON.stringify({step:dt,gravity:10,scenario,rows,repeat,stable},null,2));
if(!stable || rows.some(r=>reversal ? !(r.flipToYawTicks>0 && r.flipToCourseTicks>0) : !Number.isFinite(r.pathRadius)))process.exitCode=1;
