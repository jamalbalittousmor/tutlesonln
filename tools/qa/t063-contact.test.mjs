import {test} from 'node:test';
import assert from 'node:assert/strict';
import {footprintDistance,describe,compare,distanceEdges} from './t063-contact.mjs';

test('world-distance zones do not misclassify a corner or depend on camera pixels',()=>{
  const b={minX:-1,maxX:1,minZ:-2,maxZ:2};
  assert.equal(footprintDistance(0,0,b),0);
  assert.equal(footprintDistance(1.25,0,b),.25);
  assert.equal(footprintDistance(4,6,b),5);
  const shifted={minX:99,maxX:101,minZ:-42,maxZ:-38};
  assert.equal(footprintDistance(104,-34,shifted),5);
  assert.deepEqual(distanceEdges,[0,.35,.8,1.35,2.2,6]);
});
test('negative control detects spatial tail even when global mean is small',()=>{
  const bright=new Uint8Array(400).fill(100),dark=bright.slice();dark[80]=dark[81]=dark[82]=80;
  assert.ok(compare(bright,dark).mean<1);
  assert.ok(Math.abs(compare(bright,dark,[20]).mean-20)<1e-10);
  assert.equal(compare(bright,dark,[20]).changedAbove2,1);
  assert.equal(compare(bright,bright).maxAbs,0);
  assert.deepEqual(describe([]),{n:0,mean:null,p95:null,max:null});
});
