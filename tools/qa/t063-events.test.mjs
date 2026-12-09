import assert from 'node:assert/strict';
import test from 'node:test';
import { THREE as T,Tank } from './gameModules.mjs';
globalThis.window=new EventTarget();globalThis.document=new EventTarget();
const {setModelVisible}=await import('../../game/js/game/tank.js');
const {Bonuses,PICKUP_CUE_SECONDS,loadBox}=await import('../../game/js/game/bonuses.js');
const {BattleSync}=await import('../../game/js/net/battleNet.js');

test('hidden local wreck retains exactly one dark spot; respawn restores the same hull-local mount and target',()=>{
  const scene=new T.Scene(),b={scene,quality:'lit',app:{R:{g:{gLit:true,gDynLights:true,gShadows:2048}},settings:{get:()=>true}}};
  const t=new Tank(b,{});scene.add(t.root);t.root.position.set(5,1,7);t.root.rotation.y=.4;t.alive=true;
  t.headlight=new T.SpotLight();t.headlight.position.set(0,.9,-2);t.headlight.target.position.set(0,.3,-32);t.root.add(t.headlight,t.headlight.target);
  const pose=()=>[t.headlight,t.headlight.target].map(x=>x.getWorldPosition(new T.Vector3()).toArray());const original=pose();
  t.setHeadlights(true);assert.equal(t.headlight.castShadow,true);const count=()=>{let n=0;scene.traverseVisible(o=>n+=o.isSpotLight?1:0);return n;};assert.equal(count(),1);
  for(let i=0;i<2;i++){
    setModelVisible(t,false);setModelVisible(t,false);assert.equal(count(),1);assert.equal(t.headlight.intensity,0);assert.equal(t.headlight.castShadow,false);
    setModelVisible(t,true);assert.deepEqual(pose(),original);assert.equal(count(),1);t.setHeadlights(true);assert.equal(t.headlight.intensity,34);
  }
  setModelVisible(t,false);b.engines=new Map();b.tanks=[t];BattleSync.prototype.destroy.call({b},t);
  assert.equal(count(),0);assert.equal(t.headlight.target.parent,null);
});

test('simultaneous opaque pickup cues share but never dispose (or fade) the gameplay material',async()=>{
  await loadBox();
  const scene=new T.Scene(),owner=new Bonuses({scene,meta:{name:''},cfg:{},fx:{extra:[]}}),m=new T.MeshBasicMaterial();owner.boxW=1.2;owner.mats.set('armorup',m);
  let disposed=0;m.addEventListener('dispose',()=>disposed++);
  const pos=new T.Vector3(1,3,1),t={root:{position:pos},height:2};owner.pickupVisual('armorup',pos,t);owner.pickupVisual('armorup',pos);
  const cues=[...owner.pickupCues];assert.equal(cues.length,2);assert.equal(cues[0].position.y,5);
  const [a,b]=owner.b.fx.extra;for(let i=1;i<=20;i++){
    assert.equal(a.update(1/60),i!==20);assert.equal(cues[0].material,m);assert.equal(m.opacity,1);assert.equal(m.transparent,false);
    if(i===10){assert.ok(cues[0].scale.x<1&&cues[0].scale.x>0);assert.equal(cues[1].scale.x,1);}
  }assert.equal(PICKUP_CUE_SECONDS,1/3);a.dispose();b.dispose();assert.equal(owner.pickupCues.size,0);assert.equal(scene.children.length,0);assert.equal(disposed,0);m.dispose();
});
