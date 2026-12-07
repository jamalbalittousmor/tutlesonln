// The suspension must take small steps before tilted helper boxes touch them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE as T, Physics, RAPIER, chassis, stats, buildMapCollision } from './gameModules.mjs';
const { toMatrix } = await import('../../game/js/core/util.js');

test('plane boxes preserve every source top corner under translation, yaw and slope; walls stay triangles', () => {
  for (const rotation of [[0, 0, 0], [0, 0, 1.1], [.2, 0, .7]]) {
    const plane = [400, 700, 123, 456, 600, ...rotation];
    const col = buildMapCollision({ boxes: [], tris: [], planes: [plane] });
    assert.equal(col.boxes.length, 1);
    assert.equal(col.tris.length, 0);
    const b = col.boxes[0], matrix = toMatrix(...plane.slice(2));
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const actual = new T.Vector3(x * b.half.x, b.half.y, z * b.half.z).applyQuaternion(b.quat).add(b.center);
      const source = new T.Vector3(x * 200, -z * 350, 0).applyMatrix4(matrix);
      assert.ok(actual.distanceTo(source) < 1e-6, `${rotation}: box top moved ${actual.distanceTo(source)}m`);
    }
  }
  for (const rx of [-Math.PI / 2, Math.PI / 2]) {
    const col = buildMapCollision({ boxes: [], tris: [], planes: [[400, 700, 0, 0, 0, rx, 0, 0]] });
    assert.equal(col.boxes.length, 0, 'a wall must not become a horizontal platform');
    assert.equal(col.tris.length / 9, 2);
  }
});

test('rest friction uses the measured Rapier gravity contribution to position', () => {
  for(const count of [2,4,8]) {
    const ph=new Physics(10); ph.world.numSolverIterations=count;
    try {
      const body=ph.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setAdditionalMass(1000));
      ph.step(1/60);
      assert.ok(Math.abs(-body.translation().y/(10/3600)-ph.gravityPositionFraction)<1e-6);
    } finally {ph.dispose();}
  }
});

test('all 28 hulls leave the intended clearance below their actual physical colliders', async () => {
  for (const hull of stats.HULLS) for (let mod=0; mod<4; mod++) {
    const ph=new Physics(0);
    try {
      const tank=await chassis(ph,hull,mod,new T.Vector3()); ph.step(1/60);
      assert.ok(tank.colliders.length>0,`${hull} M${mod}: missing collision shape`);
      for(const z of [-2,-1,0,1,2]) {
        const hit=ph.cast(new T.Vector3(10,.29,z),new T.Vector3(-1,0,0),20);
        assert.equal(hit,null,`${hull} M${mod}: collider catches a 29 cm step at z=${z}`);
      }
      assert.ok(Math.abs(tank.body.mass()/tank.hs.mass-1)<1e-6,'clipping must not change the mass beyond float32 rounding');
    } finally {ph.dispose();}
  }
});

test('floor consolidation preserves a gap and an L shape while joining complete shared edges', () => {
  const plane = (x, y) => [500,500,x,y,0,0,0,0];
  const group = planes => buildMapCollision({ boxes: [], tris: [], planes });
  const rectangle = group([plane(0,0),plane(500,0),plane(0,500),plane(500,500)]);
  assert.equal(rectangle.counts.floorPieces,4); assert.equal(rectangle.counts.mergedFloors,1);
  const gap = group([plane(0,0),plane(501,0)]);
  assert.equal(gap.counts.mergedFloors,2,'one centimetre gap must stay open');
  const shape = group([plane(0,0),plane(500,0),plane(0,500)]);
  assert.equal(shape.counts.mergedFloors,2);
  const ph=new Physics();ph.addMap(shape);
  try {
    assert.equal(ph.cast(new T.Vector3(5,2,-5),new T.Vector3(0,-1,0),5,{staticOnly:true}),null,
      'missing corner of L shape cannot acquire a floor');
    assert.ok(ph.cast(new T.Vector3(0,2,-5),new T.Vector3(0,-1,0),5,{staticOnly:true}));
  } finally {ph.dispose();}
});

const dt = 1 / 60;
const flat = () => ({ tris: new Float32Array(), boxes: [{ center: new T.Vector3(0, -1, 0),
  half: new T.Vector3(100, 1, 100), quat: new T.Quaternion() }] });
const triangles = () => ({ boxes: [], tris: new Float32Array([-100,0,-100, -100,0,100, 100,0,100,
  -100,0,-100, 100,0,100, 100,0,-100]) });
function trackClearance(tank, height = () => 0) {
  const bb = tank.hullPart.bbox, a = tank.hullPart.geometry.attributes.position;
  const width = Math.max(Math.abs(bb.min.x), Math.abs(bb.max.x));
  let min = Infinity;
  for (let i = 0; i < a.count; i++) {
    const p = new T.Vector3().fromBufferAttribute(a, i);
    if (p.y > bb.min.y + .05 || Math.abs(p.x) < width * .55) continue;
    p.applyQuaternion(tank.curQuat).add(tank.curPos);
    min = Math.min(min, p.y - height(p.x, p.z));
  }
  return min;
}

test('support recovery measures top normals and signed distance on solids and triangle floors', () => {
  for (const col of [flat(), triangles()]) {
    const ph = new Physics(); ph.addMap(col);
    try {
      for (const y of [.1, -.1]) {
        const hit = ph.castSupport(new T.Vector3(0,y,0), new T.Vector3(0,-1,0), .6, .25);
        assert.ok(hit && Math.abs(hit.dist-y)<1e-5);
        assert.ok(hit.normal.distanceTo(new T.Vector3(0,1,0))<1e-5);
        assert.equal(hit.owner.kind,'static');
        assert.ok(Math.abs(hit.point.y)<1e-5);
      }
      assert.equal(ph.castSupport(new T.Vector3(0,-.4,0),new T.Vector3(0,-1,0),.6,.25),null,
        'recovery must be bounded, not reach through arbitrarily deep geometry');
    } finally {ph.dispose();}
  }
});

test('support recovery retains a dynamic owner and rejects side/ceiling/unknown normals', () => {
  const ph=new Physics(0);
  try {
    const body=ph.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0,-1,0));
    const col=ph.world.createCollider(RAPIER.ColliderDesc.cuboid(10,1,10),body);
    const owner={kind:'tank',tank:{id:'support'}};ph.owners.set(col.handle,owner);ph.step(dt);
    const hit=ph.castSupport(new T.Vector3(0,-.1,0),new T.Vector3(0,-1,0),.6,.25);
    assert.strictEqual(hit.owner,owner);assert.strictEqual(hit.collider.parent(),body);
    assert.equal(ph.castSupport(new T.Vector3(10.1,-1,0),new T.Vector3(-1,0,0),.6,.25),null,'side face');
    assert.equal(ph.castSupport(new T.Vector3(0,-2.1,0),new T.Vector3(0,1,0),.6,.25),null,'underside');
    assert.equal(ph.castSupport(new T.Vector3(0,-1,0),new T.Vector3(0,-1,0),.6,.25),null,'inside lifted origin has no valid normal');
  } finally {ph.dispose();}
});

test('full-compression impulses exchange momentum with a dynamic support',async()=>{
  const ph=new Physics(0);
  try{
    const support=ph.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0,-1,0));
    const col=ph.world.createCollider(RAPIER.ColliderDesc.cuboid(10,1,10).setMass(2000),support);
    ph.owners.set(col.handle,{kind:'tank',tank:{id:'moving-support'}});
    const tank=await chassis(ph,'wasp',3,new T.Vector3(0,.1,0));ph.step(dt);tank.postStep();
    tank.body.setLinvel({x:0,y:-10,z:0},true);
    const before=tank.body.mass()*tank.body.linvel().y+support.mass()*support.linvel().y;
    tank.physicsStep(dt);
    const after=tank.body.mass()*tank.body.linvel().y+support.mass()*support.linvel().y;
    assert.ok(tank.stopImpulse>0,'must exercise the dynamic stop');
    assert.ok(Math.abs(after-before)<.02,`unbalanced normal momentum ${after-before}`);
    assert.ok(support.linvel().y<0,'support receives opposite impulse');
  }finally{ph.dispose();}
});

test('all 28 model preloads balance weight and torque without leaning below the visual support plane',async()=>{
  for(const hull of stats.HULLS)for(let mod=0;mod<4;mod++){
    const ph=new Physics();ph.addMap(flat());
    try{
      const tank=await chassis(ph,hull,mod),rays=[...tank.suspension.left,...tank.suspension.right];
      const sum=f=>rays.reduce((a,s)=>a+f(s),0);
      assert.ok(Math.abs(sum(s=>s.staticWeight)-rays.length)<1e-6);
      assert.ok(Math.abs(sum(s=>s.staticWeight*s.origin.x))<1e-5);
      assert.ok(Math.abs(sum(s=>s.staticWeight*s.origin.z))<1e-5);
      for(let i=0;i<360;i++){tank.physicsStep(dt);ph.step(dt);tank.postStep();}
      assert.ok(trackClearance(tank)>=-.005,`${hull}${mod}: static track below floor`);
      const up=new T.Vector3(0,1,0).applyQuaternion(tank.curQuat);
      assert.ok(up.y>.9999,`${hull}${mod}: static lean ${up.toArray()}`);
    }finally{ph.dispose();}
  }
});

test('a pitched hull on a flat floor receives no uncommanded tangential spring force',async()=>{
  const ph=new Physics();ph.addMap(flat());
  try{
    const tank=await chassis(ph,'viking',3,new T.Vector3(0,.2,0));
    const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),.03);
    tank.body.setRotation(q,true);tank.curQuat.copy(q);ph.step(dt);
    tank.body.setLinvel({x:0,y:0,z:0},true);tank.body.setAngvel({x:0,y:0,z:0},true);
    tank.physicsStep(dt);
    const v=tank.body.linvel();
    assert.ok(Math.hypot(v.x,v.z)<1e-6,`springs introduced tangential speed ${Math.hypot(v.x,v.z)}`);
  }finally{ph.dispose();}
});

test('full-compression impulse keeps drops above the floor on real triangles, without coordinate writes',async()=>{
  for(const hull of ['wasp','hornet','mammoth']){
    const ph=new Physics();ph.addMap(triangles());
    try{
      const tank=await chassis(ph,hull,3,new T.Vector3(0,20,0));
      tank.body.setTranslation=()=>{throw new Error('suspension must not teleport');};
      let minimum=Infinity,impulse=0;
      for(let i=0;i<480;i++){
        tank.physicsStep(dt);ph.step(dt);tank.postStep();
        minimum=Math.min(minimum,trackClearance(tank));impulse+=tank.stopImpulse;
      }
      assert.ok(minimum>=-.05,`${hull}: peak track clearance ${minimum}`);
      assert.ok(trackClearance(tank)>=-.05);
      assert.ok(impulse>0,'fixture must actually exercise the stop impulse');
    }finally{ph.dispose();}
  }
});

test('full-compression stop releases above gaps and has no force against walls or when inverted',async()=>{
  for(const [id,col,rotation]of[
    ['air',{boxes:[],tris:new Float32Array()},new T.Quaternion()],
    ['wall',{boxes:[{center:new T.Vector3(3,0,0),half:new T.Vector3(.2,100,100),quat:new T.Quaternion()}],tris:new Float32Array()},new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),Math.PI/2)],
    ['inverted',flat(),new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1),Math.PI)],
  ]){
    const ph=new Physics();ph.addMap(col);
    try{
      const tank=await chassis(ph,'hornet',3,new T.Vector3(0,10,0));
      tank.body.setRotation(rotation,true);tank.curQuat.copy(rotation);
      for(let i=0;i<30;i++){tank.physicsStep(dt);assert.equal(tank.stopImpulse,0,id);ph.step(dt);tank.postStep();}
      assert.ok(tank.curPos.y<9,'must fall freely rather than hang on a support constraint');
    }finally{ph.dispose();}
  }
});

test('a real side collision cannot engage the track stop or cancel gravity',async()=>{
  const ph=new Physics();ph.addMap({boxes:[{center:new T.Vector3(3,0,0),half:new T.Vector3(.2,100,100),quat:new T.Quaternion()}],tris:new Float32Array()});
  try{
    const tank=await chassis(ph,'hornet',3,new T.Vector3(0,10,0));tank.body.setLinvel({x:10,y:0,z:0},true);
    for(let i=0;i<60;i++){tank.physicsStep(dt);assert.equal(tank.stopImpulse,0);ph.step(dt);tank.postStep();}
    assert.ok(tank.curPos.x<2,'must actually hit the wall');
    assert.ok(tank.curPos.y<6,'wall must not act as a suspension floor');
  }finally{ph.dispose();}
});

test('the stop follows a 20 degree floor and releases after driving off a finite platform',async()=>{
  const angle=20*Math.PI/180,q=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),angle);
  const ph=new Physics();ph.addMap({tris:new Float32Array(),boxes:[{center:new T.Vector3(0,-1,0),half:new T.Vector3(100,1,100),quat:q}]});
  try{
    const tank=await chassis(ph,'hornet',3,new T.Vector3(0,10,0));tank.body.setRotation(q,true);tank.curQuat.copy(q);
    let min=Infinity;
    const top=(x,z)=>1/Math.cos(angle)-1-Math.tan(angle)*z;
    for(let i=0;i<480;i++){tank.physicsStep(dt);ph.step(dt);tank.postStep();min=Math.min(min,trackClearance(tank,top));}
    assert.ok(min>=-.05,`slope penetration ${-min}`);
    assert.ok(tank.grounded>.8);
  }finally{ph.dispose();}
  const edge=new Physics();edge.addMap({tris:new Float32Array(),boxes:[{center:new T.Vector3(0,-1,0),half:new T.Vector3(10,1,5),quat:new T.Quaternion()}]});
  try{
    const tank=await chassis(edge,'wasp',3);
    for(let i=0;i<180;i++){tank.physicsStep(dt);edge.step(dt);tank.postStep();}
    tank.body.setLinvel({x:0,y:0,z:-10},true);tank.input.throttle=1;
    for(let i=0;i<180;i++){tank.physicsStep(dt);edge.step(dt);tank.postStep();}
    assert.ok(tank.curPos.z< -8,'must drive past the edge');
    assert.ok(tank.curPos.y< -5,'finite support must not suspend a tank above a gap');
    assert.equal(tank.stopImpulse,0);
  }finally{edge.dispose();}
});

test('screen contact shadows suppress the blob and switching them off restores the fallback',async()=>{
  const ph=new Physics();ph.addMap(flat());
  try{
    const tank=await chassis(ph);tank.battle.quality='high';tank.battle.app={R:{g:{gContactShadows:true}}};
    tank.root.visible=true;tank.contactShadow=new T.Object3D();tank.contactT=10;
    tank.updateContactShadow(0);assert.equal(tank.contactShadow.visible,false);
    tank.battle.app.R.g.gContactShadows=false;tank.updateContactShadow(0);
    assert.equal(tank.contactShadow.visible,true);
  }finally{ph.dispose();}
});
