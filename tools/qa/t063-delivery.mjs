import { start } from '/__qa/light-study.mjs';
export {start};
export async function run(){
  const app=window.__app,b=app.battle,saved=app.settings.get('gFpsLimit');
  const input=await import('/js/core/input.js');input.input.clear();
  // The same four-tank High scene, no autonomous route changes in the measured windows.
  b.bots.length=0;b.cfg.gold=false;b.bonuses.timer=1e6;
  const rows=[];app.manual=false;
  try{for(const limit of [30,0,0,30]){
    const win=app.openSettings('gfx');try{
      const row=[...win.body.querySelectorAll('.srow')].find(r=>r.querySelector('.st')?.textContent==='Ограничение FPS');
      const button=[...row.querySelectorAll('.seg button')].find(el=>el._v===limit);button.click();
      if(app.settings.get('gFpsLimit')!==limit||!button.classList.contains('on'))throw Error('Settings not applied');
    }finally{win.close();}
    await new Promise(r=>setTimeout(r,500));const sample=await recordTankiFrames(4);
    if(sample.summary.simHz<53||sample.summary.simHz>67||!sample.rows.length)throw Error('Unexpected time step');
    rows.push(sample);
  }}finally{app.manual=true;app.settings.set('gFpsLimit',saved);}
  return {rows,summary:rows.map(x=>({limit:x.limit,...x.summary})),note:'4 s ABBA, same UI and production loop. Counts JS submissions, not physical displays.'};
}
