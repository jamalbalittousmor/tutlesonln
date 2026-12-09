// QA event clock: sample the real renderer once per App.loop, attribute the first
// subsequent RAF gap, never gl.finish/readPixels inside the timing interval.
import * as T from 'three';
import { input } from '/js/core/input.js';
import { camera } from '/__qa/audit-page.mjs';
export {start} from '/__qa/light-study.mjs';
const app=window.__app,wait=ms=>new Promise(r=>setTimeout(r,ms));
export async function run(){
  const b=app.battle,p=b.player,bonus=b.bonuses,gl=app.R.r.getContext(),driver=app.loop,link=gl.linkProgram;
  const initialCap=app.settings.get('gFpsLimit'),step=1/60,from=b.netTick||0;let index=0,links=0,off,box;
  const events=[],rows=[],add=name=>events.push({name,index,tick:b.netTick-from,time:b.time});
  const frame=b.frame,draw=app.R.render,triggers=[[30,'box1'],[75,'pickup1'],[200,'box2'],[245,'pickup2'],[340,'death1'],[850,'death2']];
  const startWorld=()=>{p.spawn(new T.Vector3(-17.5,9,-17.5),0);p.activate();p.update(0,1);};
  b.bots.length=0;b.cfg.gold=false;bonus.timer=1e6;input.clear();startWorld();camera([-10,15,-7],[-17.5,10.5,-17.5]);
  b.pickSpawn=()=>({pos:new T.Vector3(-17.5,9,-17.5),yaw:0}); // identical location after each death
  for(const t of b.tanks) t.input.fire=false;
  app.settings.set('gFpsLimit',0);const startBoxes=p.boxes||0;let row,previousVisible=p.root.visible,applied=0;
  try{
    gl.linkProgram=function(...args){links++;return link.apply(this,args);};
    off=b.on('pickup',t=>{if(t===p){applied++;add('awarded'+applied);}});
    b.frame=function(dt){const pre=performance.now();const relative=(b.netTick||0)-from;
      if(triggers.length && relative>=triggers[0][0]){const [,action]=triggers.shift();add(action);
        if(action.startsWith('box')) box=bonus.addAt('armorup',p.curPos.clone().add(new T.Vector3(4,0,0)));
        if(action.startsWith('pickup')){box.pos.copy(p.root.position);box.pos.y+=.1;box.ground=box.pos.y;box.group.position.copy(box.pos);}
        if(action.startsWith('death'))b.kill(p,p,'self');
      }const result=frame.call(this,dt);if(previousVisible!==p.root.visible){add(p.root.visible?'respawn':'hide-wreck');previousVisible=p.root.visible;}
      if(row)row.updateMs=performance.now()-pre;return result;};
    app.R.render=function(...args){const pre=performance.now();const res=draw.apply(this,args);if(row)row.submitMs=performance.now()-pre;return res;};
    app.loop=function(now){row={index,now,tick:b.netTick-from};const linksBefore=links;try{return driver.call(this,now);}finally{
      row.links=links-linksBefore;row.spotInScene=false;for(let n=p.headlight;n;n=n.parent){if(!n.visible)break;if(n===b.scene)row.spotInScene=true;}
      row.programs=app.R.r.info.programs.length;rows.push(row);row=null;index++;}};
    app.manual=false;const summary=await recordTankiFrames(28);app.manual=true;
    if(triggers.length||applied!==2||!p.alive||events.filter(e=>e.name==='respawn').length!==2)throw Error('Incomplete event route at tick '+b.netTick+': '+JSON.stringify(events));
    for(const e of events){const seq=rows.slice(e.index,e.index+4);e.submit=seq[0].submitMs;e.update=seq[0].updateMs;e.newPrograms=seq[0].links;e.spot=seq[0].spotInScene;
      e.followingGaps=seq.slice(1).map((r,i)=>r.now-seq[i].now);}
    const resources=performance.getEntriesByType('resource').filter(x=>x.startTime>=rows[0].now).map(x=>({path:new URL(x.name,location.href).pathname,ms:x.duration,start:x.startTime-rows[0].now}));
    // Separate visual/lifetime test. Controlled pickup near the player; not in performance sample.
    startWorld();camera([-10,15,-7],[-17.5,10.5,-17.5]);const pre=new Set(b.scene.children);
    bonus.pickupVisual('armorup',p.root.position,p);const cue=b.scene.children.find(o=>!pre.has(o)&&o.isMesh);if(!cue)throw Error('No pickup mesh');
    const trail=[],images={};for(let i=0;i<150;i++){
      if([0,6,12].includes(i)){app.R.frameNo=32;app.R.render(b.scene,b.cam);images['pickup-'+i]=app.canvas.toDataURL().split(',')[1];}
      trail.push({i,y:cue.position.y,scale:cue.scale.x,opacity:cue.material.opacity,attached:!!cue.parent});if(!cue.parent)break;b.fx.update(step);}
    return {events,resources,rows,frameSummary:summary.summary,trail,images,applied,boxDelta:p.boxes-startBoxes,
      cue:{sharesSource:cue.material===bonus.mats.get('armorup'),transparent:cue.material.transparent,endFrame:trail.at(-1).i,activeAtEnd:!!cue.parent},
      note:'Two natural lifecycles in one prepared session; current game/first event, not a cold shader-disk cache. Rays/input/audio kept local. Respawn location pinned.'};
  }finally{app.manual=true;app.loop=driver;gl.linkProgram=link;app.R.render=draw;b.frame=frame;off?.();delete b.pickSpawn;app.settings.set('gFpsLimit',initialCap);}
}
