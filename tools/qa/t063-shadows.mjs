// T-063: page-side one-variable shadow audit; docs/plans/T-063/shadows.md.
import * as T from 'three';
import { camera } from '/__qa/audit-page.mjs';
import { underBridge } from '/__qa/light-study.mjs';
export { start } from '/__qa/light-study.mjs';

const app = window.__app;
const v = (...a) => new T.Vector3(...a);
function shot(scene, cam) {
  app.R.frameNo = 32; app.R.render(scene, cam);
  const gl = app.R.r.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (w !== 800 || h !== 450) throw Error(`Unexpected framebuffer ${w}x${h}`);
  const pix = new Uint8Array(w*h*4); gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pix);
  if (gl.getError() !== gl.NO_ERROR) throw Error('Shadow readback failed');
  return { pix, png: app.canvas.toDataURL().split(',')[1] };
}
const Y = (p,i) => .2126*p[4*i]+.7152*p[4*i+1]+.0722*p[4*i+2];
function delta(a,b,ids) {
  let sum=0, abs=0, max=0, changed=0;
  for (const id of ids) { const d=Y(b,id)-Y(a,id); sum+=d;abs+=Math.abs(d);max=Math.max(max,Math.abs(d));if(Math.abs(d)>1)changed++; }
  return {n:ids.length,mean:sum/ids.length,meanAbs:abs/ids.length,max,changedAbove1:changed};
}
function patch(cam,point) {
  const q=point.clone().project(cam), x=Math.round((q.x*.5+.5)*800), y=Math.round((q.y*.5+.5)*450), ids=[];
  if(x<6||x>793||y<6||y>443||Math.abs(q.z)>1)throw Error('ROI outside view');
  for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++)ids.push((y+j)*800+x+i);
  return ids;
}
// Real receiver pixels under the actual 2042 roof, not a grey test card. First
// check floor/roof collision and visible rendered triangle. The introduced blocker
// writes only a shadow, so moving it cannot replace the measured floor on screen.
function bridgeLamp(b,images){
  const p=b.player, lamp=p.headlight, start=p.curPos.clone(),look=start.clone().add(v(0,0,-5));
  const eyes=[[4,2.5,-8],[-4,2.5,-8],[3,3,-6],[-3,3,-6]];
  const eye=eyes.map(x=>start.clone().add(v(...x))).find(x=>b.physics.visible(look.clone().add(v(0,.2,0)),x));if(!eye)throw Error('No bridge lamp camera');
  camera(eye.toArray(),look.toArray(),60);const glScene=b.scene,cam=b.cam;
  const sample=(name)=>{const s=shot(glScene,cam);if(name)images['map-shade-lamp-'+name]=s.png;return s.pix;};
  p.setHeadlights(false);const off=sample('off');p.setHeadlights(true);const on=sample('on');
  const lampPos=lamp.getWorldPosition(v()),axes=lamp.target.getWorldPosition(v()).sub(lampPos).setY(0).normalize(),right=v(1,0,0).applyQuaternion(p.curQuat).setY(0).normalize();
  const objects=[...b.map.group.children.filter(o=>o.isMesh&&!o.isInstancedMesh&&o.visible&&!o.material.transparent),p.hullMesh,p.turretMesh];
  const pts=[],ray=new T.Raycaster();for(let z=3;z<=9;z+=.5)for(let x=-2.75;x<=2.75;x+=.25){
    const q=lampPos.clone().addScaledVector(axes,z).addScaledVector(right,x);q.y=start.y+1.4;
    const floor=b.physics.cast(q,v(0,-1,0),2.5,{staticOnly:true});if(!floor||floor.normal.y<.95)continue;
    const point=floor.point,raised=point.clone().add(v(0,.04,0));
    if(!b.physics.cast(raised,b.sunDir,150,{staticOnly:true})||!b.physics.cast(raised,v(0,1,0),15,{staticOnly:true}))continue;
    ray.set(eye,point.clone().sub(eye).normalize());const hit=ray.intersectObjects(objects,false)[0];if(!hit||hit.point.distanceTo(point)>.08||hit.object.userData.tank)continue;
    const ndc=point.clone().project(cam);if(Math.max(Math.abs(ndc.x),Math.abs(ndc.y))>.93||Math.abs(ndc.z)>1)continue;
    const ids=patch(cam,point);pts.push({point,x,z,ids,base:delta(off,on,ids).mean});
  }
  if(pts.length<10)throw Error('Insufficient validated floor receivers: '+pts.length);
  const best=arr=>arr.sort((a,b)=>b.base-a.base)[0],left=best(pts.filter(q=>q.x<=-.9)),rgt=best(pts.filter(q=>q.x>=.9));
  if(!left||!rgt)throw Error('No left/right valid receiver');const peaks=[left,rgt];
  const geo=new T.BoxGeometry(.55,1.4,.5),mat=new T.MeshBasicMaterial({colorWrite:false,depthWrite:false});const caster=new T.Mesh(geo,mat);
  caster.castShadow=true;caster.userData.noAO=true;b.scene.add(caster);const regions=[];
  try{for(const [i,target] of peaks.entries()){
    caster.position.copy(lampPos).lerp(target.point,.5);const yes=sample('block-'+i);p.setHeadlights(false);const no=sample();p.setHeadlights(true);
    regions.push(peaks.map(q=>delta(no,yes,q.ids)));
  }}finally{caster.removeFromParent();geo.dispose();mat.dispose();p.setHeadlights(false);}
  const restored=sample();return {validated:pts.length,camera:eye.toArray(),lamp:lampPos.toArray(),peaks:peaks.map(q=>({point:q.point.toArray(),open:q.base,returnControl:delta(off,restored,q.ids)})),regions};
}
function compareScene(b,scene,cam,points,label,images) {
  const near=b.sun,far=b.sunFar, settings=app.R.g;
  const saved=[near.castShadow,far.castShadow,near.intensity,far.intensity];
  const ids=Object.fromEntries(Object.entries(points).map(([k,p])=>[k,Array.isArray(p)?p:patch(cam,p)]));
  const frames={}, results={};
  const record=name=>{const s=shot(scene,cam);frames[name]=s.pix;images[`${label}-${name}`]=s.png;};
  try {
    record('production');
    // Reference each single map with the FULL sun, not a 35% unshadowed fill.
    near.intensity=saved[2]+saved[3];far.intensity=0;far.castShadow=false;record('near-only');
    near.castShadow=false;far.castShadow=true;near.intensity=0;far.intensity=saved[2]+saved[3];record('far-only');
    near.castShadow=far.castShadow=false;record('sun-maps-off');
    [near.castShadow,far.castShadow,near.intensity,far.intensity]=saved;
    record('return');
    for(const key of Object.keys(frames))results[key]=Object.fromEntries(Object.entries(ids).map(([k,r])=>[k,delta(frames.production,frames[key],r)]));
    return {results,ids};
  } finally { [near.castShadow,far.castShadow,near.intensity,far.intensity]=saved;app.R.configure(settings); }
}

export async function run() {
  const b=app.battle, images={}, base=app.R.g;
  const contact=underBridge(false);
  Object.assign(images,contact.images);
  const bridge=compareScene(b,b.scene,b.cam,contact.samplePixelIDsBottomUp,'real-bridge',images);
  const {SSAO}=await import('/js/gfx/ssao.js');
  const full=shot(b.scene,b.cam), indirect={};
  for(const [name,u] of [['gtao',SSAO.ssaoOn]]){
    const original=u.value;u.value=0;const off=shot(b.scene,b.cam);u.value=original;
    images[`real-bridge-${name}-off`]=off.png;
    indirect[name]=Object.fromEntries(Object.entries(contact.samplePixelIDsBottomUp).map(([k,r])=>[k,delta(full.pix,off.pix,r)]));
  }
  {const g=app.R.g;app.R.configure({...g,gContactStrength:0});const s=shot(b.scene,b.cam);app.R.configure(g);images['real-bridge-contact-off']=s.png;
   indirect.contact=Object.fromEntries(Object.entries(contact.samplePixelIDsBottomUp).map(([k,r])=>[k,delta(full.pix,s.pix,r)]));}
  const actualLamp=bridgeLamp(b,images);
  const scene=new T.Scene(), cam=new T.PerspectiveCamera(48,800/450,.1,700);
  scene.userData.battleSunCascades=true;
  const floorMat=new T.MeshStandardMaterial({color:0x999999,roughness:1});
  const floor=new T.Mesh(new T.PlaneGeometry(480,480),floorMat);floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;
  const cube=new T.Mesh(new T.BoxGeometry(2,3,2),floorMat);cube.position.set(0,1.5,0);cube.castShadow=true;
  scene.add(floor,cube,new T.HemisphereLight(0xffffff,0xffffff,.25));
  const oldParents=[b.sun.parent,b.sun.target.parent,b.sunFar.parent,b.sunFar.target.parent];
  const lights=[b.sun,b.sun.target,b.sunFar,b.sunFar.target];
  const pos=lights.map(l=>l.position.clone());
  scene.add(...lights);
  cam.position.set(13,15,18);cam.lookAt(0,0,0);cam.updateMatrixWorld(true);
  b.updateShadowLight(b.sun,b.shadowExtent,v(0,0,0));b.updateShadowLight(b.sunFar,b.shadowFarExtent,v(0,0,0));
  const projectShadow=pt=>pt.clone().addScaledVector(b.sunDir,-pt.y/b.sunDir.y);
  const analysisPixels=[];for(let y=130;y<300;y++)for(let x=283;x<535;x++)analysisPixels.push(y*800+x);
  const points={shadow:projectShadow(v(0,1.5,0)),lit:v(6,0,4),footprint:analysisPixels};
  let fixture,moving,spot;const coverage=[];
  try {
    fixture=compareScene(b,scene,cam,points,'fixture',images);
    // Shift BOTH snapped frustums while the geometry, direction and eye stay fixed.
    const near=b.sun,far=b.sunFar,power=near.intensity+far.intensity,ni=near.intensity,fi=far.intensity;
    const axis=v(1,0,0).applyQuaternion(near.shadow.camera.quaternion); // right axis of light space
    for(const metres of [0,27,28,28.5,29,29.5,30,32,80]){
      const focus=axis.clone().multiplyScalar(metres);b.updateShadowLight(near,b.shadowExtent,focus);b.updateShadowLight(far,b.shadowFarExtent,focus);
      const prod=shot(scene,cam).pix;far.castShadow=false;near.intensity=power;far.intensity=0;const n=shot(scene,cam).pix;
      far.castShadow=true;near.castShadow=false;near.intensity=0;far.intensity=power;const f=shot(scene,cam).pix;
      near.castShadow=true;near.intensity=ni;far.intensity=fi;
      coverage.push({metres,vsNear:delta(n,prod,analysisPixels),vsFar:delta(f,prod,analysisPixels),disagreement:delta(n,f,analysisPixels)});
    }
    b.updateShadowLight(near,b.shadowExtent,v(0,0,0));b.updateShadowLight(far,b.shadowFarExtent,v(0,0,0));
    const a=shot(scene,cam);cube.position.x=3;const moved=shot(scene,cam);images['fixture-moved']=moved.png;
    cube.position.x=0;const back=shot(scene,cam);images['fixture-return']=back.png;
    const all=Array.from({length:800*450},(_,i)=>i);
    moving={move:delta(a.pix,moved.pix,all),return:delta(a.pix,back.pix,all)};
    // A roof blocks sun at the receiver. The local lamp/caster stay below it.
    const roofMat=new T.MeshBasicMaterial({colorWrite:false,depthWrite:false});
    const roof=new T.Mesh(new T.BoxGeometry(80,.5,80),roofMat);roof.position.set(0,7,0);roof.castShadow=true;roof.userData.noAO=true;scene.add(roof);
    const lamp=b.player.headlight.clone();lamp.position.set(0,2,7);lamp.target.position.set(0,0,0);lamp.intensity=34;lamp.castShadow=true;
    lamp.shadow.mapSize.set(512,512);scene.add(lamp,lamp.target);
    cam.position.set(0,5,-7);cam.lookAt(0,0,0);cam.updateMatrixWorld(true);
    cube.scale.set(.35,1,.35);cube.position.set(0,1.5,3.5);
    const roi={closed:patch(cam,v(0,0,0)),open:patch(cam,v(2,0,0))};
    lamp.intensity=0;const dark=shot(scene,cam);lamp.intensity=34;const blocked=shot(scene,cam);
    lamp.castShadow=false;const unshadowed=shot(scene,cam);lamp.castShadow=true;
    cube.position.x=1;const shift=shot(scene,cam);
    lamp.intensity=0;const darkMoved=shot(scene,cam);
    const stats=s=>Object.fromEntries(Object.entries(roi).map(([k,r])=>[k,delta(dark.pix,s.pix,r)]));
    spot={blocked:stats(blocked),unshadowed:stats(unshadowed),moved:Object.fromEntries(Object.entries(roi).map(([k,r])=>[k,delta(darkMoved.pix,shift.pix,r)])),darkMoved:stats(darkMoved)};
    for(const [k,s] of Object.entries({dark,blocked,unshadowed,shift,darkMoved}))images[`shade-spot-${k}`]=s.png;
    lamp.shadow.dispose();scene.remove(lamp,lamp.target);
    roof.geometry.dispose();roofMat.dispose();
  } finally {
    lights.forEach((l,i)=>{oldParents[i].add(l);l.position.copy(pos[i]);});
    app.R.releaseScene(scene);floor.geometry.dispose();cube.geometry.dispose();floorMat.dispose();app.R.configure(base);
  }
  camera(contact.eye,contact.target,55);
  delete fixture.ids.footprint;
  return {bridge,indirect,fixture,moving,spot,actualLamp,coverage,contact:contact.sets,
    blobVisible:b.tanks.filter(t=>t.contactShadow?.visible).length,
    conditions:'800x450 High; fixed frameNo=32. Map controls change only castShadow; light energy is fixed. Moving cube is rendered, not simulated. Roof fixture shadows receiver from sun; spot independently toggled.',images};
}
