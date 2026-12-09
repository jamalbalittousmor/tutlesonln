// T-062: drive the production response classes with a specified speed history.
// This is the motion envelope, not an image of the full camera or a comfort verdict.
import { readFileSync } from 'node:fs';
import { CameraMotion, CAMERA_DEFAULTS } from '../../game/js/game/cameraMotion.js';
import { ScreenMotion } from '../../game/js/game/screenMotion.js';

const tuning=JSON.parse(readFileSync(new URL('../../game/assets/tuning/camera.json',import.meta.url)));
const variants={current:{fov:1,speed:.2,nitro:.35,nitroFov:0},speedPeriphery:{fov:1,speed:.4,nitro:.35,nitroFov:0},
  periphery:{fov:1,speed:.2,nitro:.55,nitroFov:0},
  lens:{fov:1,speed:.2,nitro:.35,nitroFov:.5},off:{fov:0,speed:0,nitro:0,nitroFov:0}};
const rows=[];
for(const [variant,k] of Object.entries(variants))for(const hz of [30,60,144]){
  const motion=new CameraMotion(tuning), screen=new ScreenMotion(), samples={};
  for(let i=1;i<=15*hz;i++){
    const t=i/hz, boosted=t>6&&t<=12, aim=t>10&&t<=12?1:0;
    const speed=t<=2?5*t:t<=6?10:t<=7?10+3*(t-6):t<=12?13:0;
    motion.step(1/hz,{speed,maxSpeed:10,grounded:1,active:true,aim,fovStrength:k.fov,rideStrength:0,nitro:boosted?k.nitroFov:0});
    screen.step(1/hz,{speed,maxSpeed:10,active:true,aim,speedStrength:k.speed,nitroStrength:boosted?k.nitro:0});
    if([6,7,10,12,15].some(s=>i===s*hz))samples[t]={fovEnvelopeDeg:motion.fov,speedEnvelope:screen.speed,nitroEnvelope:screen.nitro,
      // Upper bound at edge=1, before display clamping/dither, from gfx/renderer.js:55-56.
      maxBlueDelta255:255*.54*(.018*screen.speed+.05*screen.nitro)};
  }
  rows.push({variant,hz,samples});
}
// An explicit comparison with the pre-stage-5 equation, not a second production
// camera. Constant speed isolates focus/optional nitro; release keeps nitro active.
const focusComparison=[];
for(const hz of [30,60,144]){
  const motion=new CameraMotion(tuning), samples={};let before=0;
  for(let i=1;i<=6*hz;i++){
    const t=i/hz,aim=t>2&&t<=4?1:0,dt=1/hz;
    motion.step(dt,{speed:13,maxSpeed:10,grounded:1,aim,nitro:.5,rideStrength:0});
    const oldTarget=tuning.speedFov*(1-aim)+CAMERA_DEFAULTS.nitroFov*.5;
    before+=(oldTarget-before)*(1-Math.exp(-tuning.fovResponse*dt));
    if([2,4,6].some(s=>i===s*hz))samples[t]={beforeStage5FovDeg:before,productionFovDeg:motion.fov};
  }
  focusComparison.push({hz,samples});
}
console.log(JSON.stringify({variants,scenario:'m/s: 0..10 over 2s, hold to 6s, boost 10..13 over 1s, hold to 12s, stationary to 15s; full focus 10..12s. No pitch/roll or native input.',
  limitations:'Continuous per-render velocity input, not sampled 60Hz physics, final TankCamera projection, GPU pixels or human comfort. Variants are candidates, not changed defaults.',
  rows,focusComparison:{scenario:'13m/s, nitroFov .5 throughout; normal 0..2s, full focus 2..4s, release 4..6s. Before uses the old numeric target equation.',rows:focusComparison}},null,2));
if(rows.some(r=>Object.values(r.samples).some(s=>!Number.isFinite(s.fovEnvelopeDeg)||!Number.isFinite(s.maxBlueDelta255)||r.variant==='off'&&(s.fovEnvelopeDeg!==0||s.maxBlueDelta255!==0)))||
  focusComparison.some(r=>r.samples[4].productionFovDeg>.025||r.samples[4].beforeStage5FovDeg<1.5||r.samples[6].productionFovDeg<9.45))process.exitCode=1;
