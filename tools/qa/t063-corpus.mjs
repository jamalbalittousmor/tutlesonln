// Cross-map High validation, including the player's minimum moon-intensity case.
import * as T from 'three';
import {GFX_PRESETS} from '/js/core/settings.js';
import {camera} from '/__qa/audit-page.mjs';
const a=window.__app,W=800,H=450;
export function start(){a.settings.applyPreset('high');return {kind:'cold battles in one disposable profile; colour samples, not timings'};}
function snap(b){a.R.frameNo=32;a.R.render(b.scene,b.cam);const gl=a.R.r.getContext();if(gl.drawingBufferWidth!==W||gl.drawingBufferHeight!==H)throw Error('Unexpected capture size');
  const p=new Uint8Array(4*W*H);gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,p);if(gl.getError())throw Error('GL readback failed');return p;}
const luma=(p,i)=>.2126*p[4*i]+.7152*p[4*i+1]+.0722*p[4*i+2];
export async function run(){
  const rows=[],images={};let moon;
  for(const [name,mapId,preset,sun] of [['summer','summer_kungur','day',1],['moon','winter_2042','night',1],['moon-zero','winter_2042','night',0],['dusk','summer_sandal','evening',1]]){
    window.__qaSeed=6301;const b=await a.startBattle({mapId,mode:'DM',bots:0,timeLimit:0,gold:false,tod:{preset,sun},
      playerLoadout:{hull:'hornet',hullMod:3,turret:'twins',turretMod:2,paint:'colormap_11',skin:null}});
    if(!b||b.meta.id!==mapId||b.state!=='play'||Object.entries(GFX_PRESETS.high.v).some(([k,v])=>a.R.g[k]!==v))throw Error('Incorrect cold High battle');
    const textures=new Set(),sprites=b.map.group.children.filter(x=>x.userData.spritePath);
    b.scene.traverse(o=>{for(const m of [].concat(o.material||[]))for(const t of [m.map,m.normalMap,m.roughnessMap])if(t)textures.add(t);});
    await Promise.all([...textures].map(t=>t.userData.ready));if([...textures].some(t=>!t.image||t.userData.missing))throw Error('Missing visible material inputs');
    if(!sprites.length||sprites.some(s=>!s.receiveShadow||!s.material.isMeshLambertMaterial))throw Error('Missing optically active foliage');
    b.player.spawn(b.map.spawns[0].pos,b.map.spawns[0].yaw);b.player.activate();b.player.update(0,1);
    const s=sprites.find(x=>/wood|tree/i.test(x.userData.spritePath))||sprites[0];s.geometry.computeBoundingBox();
    let eye,target,index=-1;const mx=new T.Matrix4();
    for(let i=0;i<s.count&&index<0;i++){
      s.getMatrixAt(i,mx);target=s.geometry.boundingBox.getCenter(new T.Vector3()).applyMatrix4(mx);
      const d=Math.max(8,(s.geometry.boundingBox.max.y-s.geometry.boundingBox.min.y)*mx.elements[5]*1.75);
      for(const [x,z] of [[.7,1],[-.7,1],[.7,-1],[-.7,-1]]){eye=target.clone().add(new T.Vector3(x*d,.3*d,z*d));if(b.physics.visible(target,eye)){index=i;break;}}
    }
    if(index<0)throw Error('No unobstructed foliage camera: '+name);camera(eye.toArray(),target.toArray(),55);
    const full=snap(b);images[name]=a.canvas.toDataURL().split(',')[1];const em=s.material.emissive.clone();s.material.emissive.setRGB(0,4,0);const id=snap(b);s.material.emissive.copy(em);
    const back=snap(b),roi=[];for(let y=2;y<H-2;y+=2)for(let x=2;x<W-2;x+=2){const i=y*W+x;if([i,i-1,i+1,i-W,i+W].every(j=>id[4*j+1]-full[4*j+1]>80))roi.push(i);}
    if(roi.length<100||roi.some(i=>Math.abs(luma(back,i)-luma(full,i))>1))throw Error('Invalid real foliage mask: '+name);
    const row={name,mapId,tod:b.light.tod,eye:eye.toArray(),target:target.toArray(),source:s.userData.spritePath,index,fb:[W,H],textureCount:textures.size,
      mapBatches:b.map.group.children.length,spriteInstances:sprites.reduce((n,o)=>n+o.count,0),roi:roi.length,near:b.sun.shadow.mapSize.x,far:b.sunFar.shadow.mapSize.x,
      sunIntensity:b.sun.intensity,leafMean:roi.reduce((n,i)=>n+luma(full,i),0)/roi.length};
    if(name==='moon')moon={roi:new Set(roi),full,eye:eye.toArray(),target:target.toArray()};
    if(name==='moon-zero'){
      if(JSON.stringify([row.eye,row.target])!==JSON.stringify([moon.eye,moon.target])||b.sun.intensity!==0)throw Error('Cold moon pair diverged');
      const common=roi.filter(i=>moon.roi.has(i));row.commonSamples=common.length;row.moonSignal=common.reduce((n,i)=>n+luma(moon.full,i)-luma(full,i),0)/common.length;
      if(common.length<100||row.moonSignal<=1)throw Error('No visible moon response: '+JSON.stringify(row));
    }rows.push(row);
  }return {rows,images,note:'Mask from reversible emissive material ID, excludes cutout edges. Same world/eye for both winter values. No claim of GPU timing from readbacks.'};
}
