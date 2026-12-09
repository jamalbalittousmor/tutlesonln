import {start as startHigh} from '/__qa/light-study.mjs';
export async function start(){const s=await startHigh();window.__app.battle.bonuses.timer=4;return s;}
export async function run(){
  const app=window.__app,b=app.battle;if(app.softGpu||b.bots.length!==3)throw Error('Hardware and 3 AI required');
  const rows=[],events=[],off=['pickup','kill','respawn'].map(key=>b.on(key,()=>events.push([key,b.netTick]))),was=app.settings.get('gFpsLimit');
  try{app.settings.set('gFpsLimit',0);app.manual=false;
    for(let i=0;i<3;i++){
      const s=await recordTankiFrames(30);if(s.canvas.join('x')!=='1920x1080'||s.summary.drawn<30)throw Error('Invalid full-HD measurement');
      const drawn=s.rows.filter(r=>r[1]);let run=0,worst=0;for(let j=1;j<drawn.length;j++){run=drawn[j][0]-drawn[j-1][0]>25?run+1:0;worst=Math.max(worst,run);}
      rows.push({...s,worstSequenceAbove25:worst});
    }
    return {windows:rows,events,positions:b.tanks.map(t=>t.curPos.toArray()),note:'90 s actual High/3 active AI; same seed but not paired identical paths. No input, readback, screenshot or second animation loop in the intervals.'};
  }finally{app.manual=true;app.settings.set('gFpsLimit',was);off.forEach(f=>f());}
}
