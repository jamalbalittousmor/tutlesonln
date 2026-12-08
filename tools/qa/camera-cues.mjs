// T-062: drive the production response classes with a specified speed history.
// This is the motion envelope, not an image of the full camera or a comfort verdict.
import { readFileSync } from 'node:fs';
import { CameraMotion } from '../../game/js/game/cameraMotion.js';
import { ScreenMotion } from '../../game/js/game/screenMotion.js';

const tuning=JSON.parse(readFileSync(new URL('../../game/assets/tuning/camera.json',import.meta.url)));
const variants={current:{fov:1,speed:.2,nitro:.35,nitroFov:0},periphery:{fov:1,speed:.2,nitro:.55,nitroFov:0},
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
console.log(JSON.stringify({variants,scenario:'m/s: 0..10 over 2s, hold to 6s, boost 10..13 over 1s, hold to 12s, stationary to 15s; full focus 10..12s. No pitch/roll or native input.',rows},null,2));
if(rows.some(r=>Object.values(r.samples).some(s=>!Number.isFinite(s.fovEnvelopeDeg)||!Number.isFinite(s.maxBlueDelta255)||r.variant==='off'&&(s.fovEnvelopeDeg!==0||s.maxBlueDelta255!==0))))process.exitCode=1;
