// Actual map materials in a real High scene + a controlled light/occluder fixture.
// No timing with readPixels, no OS input. Pixel indices are bottom-up framebuffer indices.
import * as T from 'three';
import { camera } from '/__qa/audit-page.mjs';
import { billboardMaterial } from '/js/gfx/mapbuild.js';
import { propFace } from '/__qa/light-study.mjs';
export { start } from '/__qa/light-study.mjs';

const app=window.__app, W=800,H=450,v=(x,y,z)=>new T.Vector3(x,y,z);
const yAt=(a,i)=>.2126*a[4*i]+.7152*a[4*i+1]+.0722*a[4*i+2];
function shot(scene,cam,png=false){
  const R=app.R; R.frameNo=32; R.render(scene,cam);
  const gl=R.r.getContext(); if(gl.drawingBufferWidth!==W||gl.drawingBufferHeight!==H) throw Error('Unexpected buffer');
  const p=new Uint8Array(W*H*4);gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,p);
  if(gl.getError()!==gl.NO_ERROR)throw Error('GL read failed');return {p,png:png?app.canvas.toDataURL().split(',')[1]:null};
}
function measure(a,b,roi){
  let sum=0,abs=0,max=0;const values=[];for(const i of roi){const d=yAt(a,i)-yAt(b,i);sum+=d;abs+=Math.abs(d);values.push(d);max=Math.max(max,Math.abs(d));}
  if(roi.length<25)throw Error('Insufficient receiver pixels: '+roi.length);values.sort((x,y)=>x-y);
  return {n:roi.length,mean:sum/roi.length,meanAbs:abs/roi.length,p50:values[values.length>>1],max};
}
function mask(scene,cam,tree){
  const src=tree.material, id=billboardMaterial(src.map,false);id.alphaToCoverage=src.alphaToCoverage;tree.material=id;
  try{
    id.color.setRGB(0,0,0);const lo=shot(scene,cam).p;id.color.setRGB(1,1,1);
    // Ignore albedo for object-ID only; preserve texture alpha/cutout and camera-facing projection.
    const hook=id.onBeforeCompile;id.onBeforeCompile=(s,r)=>{hook.call(id,s,r);s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>','outgoingLight=vec3(1.0);\n#include <opaque_fragment>');};
    id.customProgramCacheKey=()=> 'id-white-t063';id.needsUpdate=true;
    const hi=shot(scene,cam).p,roi=[];for(let y=2;y<H-2;y+=2)for(let x=2;x<W-2;x+=2){const i=y*W+x;
      if([i,i-1,i+1,i-W,i+W].every(j=>hi[4*j]-lo[4*j]>200))roi.push(i);}
    if(roi.length<32)throw Error('Foliage ID mask empty');return roi;
  }finally{tree.material=src;id.dispose();}
}
function realTree(b,src,images){
  const m=new T.Matrix4();src.getMatrixAt(0,m);const origin=v(0,0,0).setFromMatrixPosition(m);
  src.geometry.computeBoundingBox();const local=src.geometry.boundingBox,center=local.getCenter(v(0,0,0)).applyMatrix4(m),size=local.getSize(v(0,0,0));
  const height=size.y*m.elements[5],eye=center.clone().add(v(height*1.25,height*.32,height*1.6));camera(eye.toArray(),center.toArray(),55);
  const native=shot(b.scene,b.cam,true);images['map-tree-day']=native.png;
  const roi=mask(b.scene,b.cam,src),near=b.sun.intensity,far=b.sunFar.intensity;
  try{b.sun.intensity=b.sunFar.intensity=0;const dark=shot(b.scene,b.cam,true);images['map-tree-direct-off']=dark.png;
    return {texture:src.userData.spritePath,instances:src.count,material:src.material.type,receives:src.receiveShadow,origin:origin.toArray(),eye:eye.toArray(),target:center.toArray(),directContribution:measure(native.p,dark.p,roi)};
  } finally {b.sun.intensity=near;b.sunFar.intensity=far;}
}
function foliageFixture(src,images){
  const scene=new T.Scene(),cam=new T.OrthographicCamera(-5*W/H,5*W/H,5,-5,.1,60),center=v(0,2,0);
  scene.background=new T.Color(0x292939);
  const geo=new T.PlaneGeometry(1,1), tree=new T.InstancedMesh(geo,src.material,1);
  tree.setMatrixAt(0,new T.Matrix4().makeScale(7,7,1).setPosition(center));tree.receiveShadow=src.receiveShadow;tree.frustumCulled=false;tree.userData.noAO=true;scene.add(tree);
  const hemi=new T.HemisphereLight(0xffffff,0xffffff,.25),sun=new T.DirectionalLight(0xffffff,2.5),spot=new T.SpotLight(0xffd091,60,30,Math.PI/3,.12,2);
  sun.position.set(3,9,4);sun.target.position.copy(center);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);
  spot.position.set(3,5,4);spot.target.position.copy(center);spot.castShadow=true;spot.shadow.mapSize.set(512,512);scene.add(hemi,sun,sun.target,spot,spot.target);
  // A roof at y=6 (above every leaf), never a colour occluder, but part of the real shadow map.
  const roofGeometry=new T.BoxGeometry(32,.2,32),roofMat=new T.MeshBasicMaterial({colorWrite:false,depthWrite:false}),roof=new T.Mesh(roofGeometry,roofMat);
  roof.position.set(0,6,0);roof.castShadow=true;roof.userData.noAO=true;scene.add(roof);
  const classic=billboardMaterial(src.material.map,false);classic.alphaToCoverage=src.material.alphaToCoverage;
  const results=[];
  try{
    for(const [type,material,receive] of [['map',src.material,src.receiveShadow],['classic',classic,false]])for(const yaw of [0,90]){
      tree.material=material;tree.receiveShadow=receive;cam.position.copy(center).add(v(yaw?14:0,0,yaw?0:14));cam.lookAt(center);cam.updateMatrixWorld(true);
      roof.position.set(40,6,0);sun.intensity=2.5;spot.intensity=0;const roi=mask(scene,cam,tree);
      const capture=(name,save=false)=>{const s=shot(scene,cam,save&&yaw===0&&type==='map');if(s.png)images[name]=s.png;return s.p;};
      const on=capture('tree-lit',true);sun.intensity=0;const amb=capture('tree-ambient');sun.intensity=2.5;
      roof.position.x=0;const shade=capture('tree-in-shadow',true);roof.position.x=40;const restored=capture('tree-restored');sun.intensity=0;
      spot.position.set(1.5,8,3.5);spot.intensity=170;const lampOn=capture('tree-spot');roof.position.x=0;const lampBlocked=capture('tree-spot-blocked');
      const control=measure(on,restored,roi);if(control.max>1)throw Error('Non-repeatable leaf controls');
      // Place one edge of the roof across the crown. The two views have the same
      // sprite UVs but different world planes. Classify each pixel by a WORLD
      // ray to the sun, not by rereading the renderer's shadow coordinates.
      spot.intensity=0;sun.intensity=2.5;
      const right=v(0,0,0).setFromMatrixColumn(cam.matrixWorld,0),L=sun.position.clone().sub(sun.target.position),slope=L.dot(right)/L.y;
      const edge=(6-center.y)*slope;roof.rotation.y=yaw*Math.PI/180;roof.position.copy(right).multiplyScalar(16+edge);roof.position.y=6;
      const cut=capture('tree-half-shadow',true),covered=[],open=[];
      for(const i of roi){const x=((i%W+.5)/W*2-1)*5*W/H,y=((Math.floor(i/W)+.5)/H*2-1)*5;
        const distance=x+(6-center.y-y)*slope-edge;if(distance>.55)covered.push(i);else if(distance<-.55)open.push(i);}
      results.push({type,yaw,visibleSamples:roi.length,sun:measure(on,amb,roi),shadow:measure(on,shade,roi),spot:measure(lampOn,amb,roi),
        spotShadow:measure(lampOn,lampBlocked,roi),returnControl:control,
        split:{coveredVsAmbient:measure(cut,amb,covered),openVsSun:measure(cut,on,open),shadowSignal:measure(on,cut,covered)}});
      roof.rotation.y=0;
    }
  }finally{tree.material=src.material;app.R.releaseScene(scene);tree.dispose();classic.dispose();geo.dispose();roofGeometry.dispose();roofMat.dispose();sun.shadow.dispose();spot.shadow.dispose();}
  return results;
}

// Same original dry wall texture, same world point and normal; only the eye moves.
// Explicitly turn off the map's direct+indirect specular lobes, not its diffuse environment.
function wallFixture(src){
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(38,W/H,.1,50),geom=new T.PlaneGeometry(10,10),mesh=new T.Mesh(geom,src);scene.add(mesh);
  const sun=new T.DirectionalLight(0xffffff,3.75);sun.position.set(-.92,0,.39);scene.add(sun,sun.target,new T.HemisphereLight(0xffffff,0xffffff,.3));
  const ref=src.clone(),hook=src.onBeforeCompile;ref.onBeforeCompile=(s,r)=>{hook.call(src,s,r);s.fragmentShader=s.fragmentShader.replace('#include <opaque_fragment>',
    'outgoingLight=totalDiffuse+totalEmissiveRadiance;\n#include <opaque_fragment>');};ref.customProgramCacheKey=()=>src.customProgramCacheKey()+'|t063-wall-matte';
  const rows=[];try{
    for(const deg of [0,45,68,80]){const rad=deg*Math.PI/180;cam.position.set(10*Math.sin(rad),0,10*Math.cos(rad));cam.lookAt(0,0,0);cam.updateMatrixWorld(true);
      mesh.material=src;const on=shot(scene,cam).p;mesh.material=ref;const matte=shot(scene,cam).p;
      const roi=[];for(let y=-5;y<6;y++)for(let x=-5;x<6;x++)roi.push((H/2+y)*W+W/2+x);
      rows.push({eyeDegrees:deg,luma:roi.reduce((a,i)=>a+yAt(on,i),0)/roi.length,withoutSpec:roi.reduce((a,i)=>a+yAt(matte,i),0)/roi.length,
        specular:measure(on,matte,roi)});}
  }finally{app.R.releaseScene(scene);ref.dispose();geom.dispose();}return rows;
}
export async function run(){
  const b=app.battle,src=b.map.group.children.find(o=>o.userData.spritePath?.endsWith('wood1.png')),images={};if(!src)throw Error('Expected a real wood1 tree');
  const tree=realTree(b,src,images),foliage=foliageFixture(src,images),wall=b.map.group.children.find(o=>o.name.endsWith('ow_2.jpg'));
  if(!wall)throw Error('Expected a real ow_2 wall');const wallAngles=wallFixture(wall.material),mapFace=propFace();
  images['tank-and-wall']=shot(b.scene,b.cam,true).png;
  const eye=b.cam.position.toArray(),fov=b.cam.fov,cloned=b.cam.clone(),ready=async()=>Promise.all(b.tanks.map(t=>t.skinReady));
  const {sun,sunFar}=b,lights=[sun.intensity,sunFar.intensity];
  camera(tree.eye,tree.target,55);const initial=shot(b.scene,b.cam).p,roi=mask(b.scene,b.cam,src);
  app.settings.setGfx('gLit',false);await ready();const classic=src.material.type;
  app.settings.setGfx('gLit',true);await ready();const replay=shot(b.scene,b.cam).p;
  const rebuild={classic,restored:src.material.type,receive:src.receiveShadow,treeDelta:measure(initial,replay,roi),
    mapBatches:b.map.group.children.length,worldIntensities:[...lights,sun.intensity,sunFar.intensity]};
  return {tree,foliage,wallAngles,mapFace,rebuild,images,notes:'Y-prime /255, bottom-up ID masks. Map-tree direct-off holds TOD tint fixed; not a new midnight map. Synthetic roof hides only direct light. No FPS claims.'};
}
