import { closeTopWindow } from '/js/ui/windows.js';
export { start } from '/__qa/light-study.mjs';
export async function run(){
  const a=window.__app,b=a.battle,win=a.openSettings('dbg'),tick=b.netTick??0;
  try{const btn=[...win.body.querySelectorAll('button')].find(x=>x.textContent==='Показать параметры');btn.click();
    const field=document.querySelector('textarea[aria-label="Параметры сцены"]'),card=JSON.parse(field.value);
    if(!field.readOnly||card.schema!=='to2011.scene-view.v1'||card.map!==b.meta.id||card.camera.world.length!==16||card.camera.projection.length!==16||card.tick!==tick||JSON.stringify(card.gfx.gShadows)!=='2048')throw Error('Incomplete scene card');
    if('name' in card.player||'cfg' in card||'tanks' in card||'room' in card||'net' in card)throw Error('Forbidden identifying fields');
    closeTopWindow();const {sceneCard}=await import('/js/ui/sceneReport.js');const netDenied=sceneCard({...a,battle:{...b,cfg:{...b.cfg,net:{}}}})===null;
    if(!netDenied||tick!==(b.netTick??0))throw Error('Unsafe capture');return {card,netDenied,readOnly:field.readOnly,tickUnchanged:true};
  }finally{win.close();}
}
