// The suspension must take small steps before tilted helper boxes touch them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THREE as T, Physics, RAPIER, chassis, stats } from './gameModules.mjs';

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
