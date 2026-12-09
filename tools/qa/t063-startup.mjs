import { start as startHigh } from '/__qa/light-study.mjs';
const app=window.__app;
export async function start(){const t=performance.now(),result=await startHigh();return {...result,readyMs:performance.now()-t,warmMs:app.battle.warmMs,load:app.battle.loadTimes};}
export async function run(){
  const b=app.battle,gl=app.R.r.getContext(),orig=gl.linkProgram,render=app.R.render,log=[];let count=0;
  const cap=app.settings.get('gFpsLimit');
  try{gl.linkProgram=function(...args){count++;return orig.apply(this,args);};
    let known=new Set(app.R.r.info.programs);
    app.R.render=function(...args){const t=performance.now(),pre=count;const result=render.apply(this,args);
      if(args[0]===b.scene && (log.length<15||count!==pre)){const submitMs=performance.now()-t,added=app.R.r.info.programs.filter(p=>!known.has(p));
        const owner=new Set();if(added.length)b.scene.traverseVisible(o=>{for(const m of [].concat(o.material||[]))if(added.includes(app.R.r.properties.get(m).currentProgram))owner.add(m.type+':'+(m.name||o.name||'unnamed'));});
        log.push({submitMs,newLinks:count-pre,added:added.map(p=>p.name),owners:[...owner],tick:b.netTick??0});known=new Set(app.R.r.info.programs);}return result;};
    app.settings.set('gFpsLimit',0);app.manual=false;const r=await recordTankiFrames(4);
    if(!log.length||!r.rows[0][1])throw Error('First battle frame not recorded');return {first:log,frameLog:r};
  }finally{app.manual=true;app.settings.set('gFpsLimit',cap);gl.linkProgram=orig;app.R.render=render;}
}
