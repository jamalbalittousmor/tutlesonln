import * as T from 'three';
import {loadPropMesh} from '/js/gfx/models.js';
import {propMaterial} from '/js/gfx/mapbuild.js';
import {toMatrix} from '/js/core/util.js';
export {start} from '/__qa/light-study.mjs';
const app=window.__app,W=800,H=450,v=(...p)=>new T.Vector3(...p);
function frame(s,c){app.R.frameNo=32;app.R.render(s,c);const gl=app.R.r.getContext();if(gl.drawingBufferWidth!==W||gl.drawingBufferHeight!==H)throw Error('Unexpected size');
  const pix=new Uint8Array(W*H*4);gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,pix);if(gl.getError())throw Error('GL readback');return pix;}
function lum(a,i){return .2126*a[i]+.7152*a[i+1]+.0722*a[i+2];}
async function surfaces(){
  const outputs=[],images={};
  for(const [id,file,material,tex,pitch,zMid] of [['bridge','brid_2.3ds','brid_2','brid_2.jpg',5,0],['outer-wall','ow_2.3ds','ow2','ow_2.jpg',10,-2.5]]){
    const [part]=await loadPropMesh('elements_v1',file,{[material]:tex});
    const geometry=new T.BufferGeometry();geometry.setAttribute('position',new T.BufferAttribute(part.pos.slice(),3));geometry.setAttribute('normal',new T.BufferAttribute(part.nrm.slice(),3));
    geometry.setAttribute('uv',new T.BufferAttribute(part.uv.slice(),2));geometry.applyMatrix4(toMatrix(0,0,0,0,0,0,new T.Matrix4()));
    const s=new T.Scene(),c=new T.OrthographicCamera(-5*W/H,5*W/H,5,-5,.1,40);c.position.set(0,11,zMid+2);c.lookAt(0,-1,zMid);c.updateMatrixWorld();
    const a=propMaterial(part.tex,part.color,'high',{specularLevel:part.specularLevel,openShadow:part.openShadow});a.colorWrite=false;a.depthWrite=false;
    const floorMat=new T.MeshStandardMaterial({color:0x999999,roughness:1}),plane=new T.PlaneGeometry(40,40),floor=new T.Mesh(plane,floorMat);floor.receiveShadow=true;floor.position.y=-1;floor.rotation.x=-Math.PI/2;
    const meshes=[0,1].map(()=>{const m=new T.Mesh(geometry,a);m.castShadow=true;m.userData.noAO=true;s.add(m);return m;});
    const light=new T.DirectionalLight(0xffffff,2.5),dir=v(0,1,.15).normalize();light.position.copy(dir).multiplyScalar(16);light.castShadow=true;light.shadow.mapSize.set(1024,1024);
    Object.assign(light.shadow.camera,{left:-12,right:12,top:12,bottom:-12,near:1,far:36});light.shadow.camera.updateProjectionMatrix();light.shadow.bias=-.00004;light.shadow.normalBias=.01;
    s.add(floor,light,light.target,new T.HemisphereLight(0xffffff,0xffffff,.25));const ray=new T.Raycaster(),nativeSide=a.shadowSide;
    try{for(const gap of [0,.8]){
      meshes.forEach((m,i)=>m.position.x=(i-.5)*(pitch+gap));s.updateMatrixWorld(true);
      light.intensity=0;const dark=frame(s,c);light.intensity=2.5;light.castShadow=false;const bright=frame(s,c);light.castShadow=true;
      a.shadowSide=nativeSide;const actual=frame(s,c);images[id+'-'+(gap?'gap':'touch')]=app.canvas.toDataURL().split(',')[1];
      a.shadowSide=T.DoubleSide;const both=frame(s,c);a.shadowSide=nativeSide;
      const side=a.side;a.side=T.DoubleSide;const hits=q=>{ray.set(q,dir);return !!ray.intersectObjects(meshes,false)[0];};
      const sets={covered:[],open:[]};for(let j=-8;j<=8;j++)for(let i=-14;i<=14;i++){
        const q=v(i*.1,-1,zMid+j*.12),hit=hits(q);if(![-.08,.08].every(dx=>hits(q.clone().add(v(dx,0,0)))===hit))continue;
        const t=q.clone().project(c),k=4*(Math.floor((t.y*.5+.5)*H)*W+Math.floor((t.x*.5+.5)*W));const range=lum(bright,k)-lum(dark,k);if(range<30)throw Error('No direct light on reference floor');
        sets[hit?'covered':'open'].push([(lum(actual,k)-lum(dark,k))/range,(lum(both,k)-lum(dark,k))/range]);
      }a.side=side;
      const stats=Object.fromEntries(Object.entries(sets).map(([k,vals])=>[k,{n:vals.length,actual:vals.length?vals.reduce((x,r)=>x+r[0],0)/vals.length:null,both:vals.length?vals.reduce((x,r)=>x+r[1],0)/vals.length:null}]));
      if(!stats.covered.n||gap&&!stats.open.n)throw Error('Invalid geometry controls '+id);
      a.colorWrite=true;a.depthWrite=true;for(const m of meshes){m.userData.noAO=false;m.receiveShadow=true;}
      const selfFrame=frame(s,c);for(const m of meshes)m.castShadow=false;const noSelf=frame(s,c);for(const m of meshes)m.castShadow=true;
      const skin=[],core=[],largest=[];for(let y=120;y<330;y+=5)for(let x=140;x<660;x+=5){
        ray.setFromCamera(new T.Vector2((x+.5)/W*2-1,(y+.5)/H*2-1),c);const h=ray.intersectObjects(meshes,false)[0];
        if(!h||h.face.normal.dot(dir)<.2)continue;ray.set(h.point.clone().addScaledVector(dir,.02),dir);
        if(ray.intersectObjects(meshes,false).length)continue;const k=4*(y*W+x),diff=Math.abs(lum(selfFrame,k)-lum(noSelf,k));skin.push(diff);
        // The source has a real ridge: its PCF penumbra, silhouette/MSAA and
        // the floor beyond it are not isolated same-plane self-shadow samples.
        let samePlane=true;for(const [dx,dy] of [[-4,0],[4,0],[0,-4],[0,4]]){
          ray.setFromCamera(new T.Vector2((x+dx+.5)/W*2-1,(y+dy+.5)/H*2-1),c);const q=ray.intersectObjects(meshes,false)[0];
          if(!q||q.object!==h.object||q.face.normal.dot(h.face.normal)<.999){samePlane=false;break;}}
        if(samePlane){core.push(diff);if(diff>2)largest.push({x,y,point:h.point.toArray(),face:h.faceIndex,diff});}}
      if(core.length<50)throw Error('No lit original face '+id);const stat=a=>({n:a.length,p95:a.sort((x,y)=>x-y)[Math.floor(a.length*.95)],max:a.at(-1),above2:a.filter(z=>z>2).length});
      const self={...stat(skin),core:stat(core),examples:largest.sort((x,y)=>y.diff-x.diff).slice(0,4)};
      a.colorWrite=false;a.depthWrite=false;for(const m of meshes){m.userData.noAO=true;m.receiveShadow=false;}
      outputs.push({id,file,triangles:part.pos.length/9,gap,openShadow:part.openShadow??null,shadowSide:nativeSide,stats,self});
    }}finally{app.R.releaseScene(s);light.shadow.dispose();a.dispose();floorMat.dispose();plane.dispose();geometry.dispose();}
  }return {outputs,images,batches:app.battle.map.group.children.length,note:'Two actual map mesh copies at their grid stride. Independent double-sided ray oracle; signal fractions in display Y, not watts. Caster colour/depth omitted for floor test; included separately for lit-facing self-shadow regression.'};
}
export async function run(){
  const g=app.R.g,soft=await surfaces();try{
    app.R.configure({...g,gShadowSoft:'hard'});const h=await surfaces();
    return {...soft,hard:h.outputs,images:{...soft.images,'hard-open-prop-gap':h.images['outer-wall-gap']}};
  }finally{app.R.configure(g);}
}
