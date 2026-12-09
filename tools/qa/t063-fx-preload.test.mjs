import test from 'node:test';import assert from 'node:assert/strict';import {register} from 'node:module';
register('./game-loader.mjs',{parentURL:import.meta.url});
const {FX}=await import('../../game/js/gfx/effects.js');
test('preload waits for the specified blend owners in asset order, without an unused additive smoke batch',async()=>{
  const requested=[],ready=[],fx={packReady:Promise.resolve(),sheet(path,additive){requested.push([path,additive]);return {ready:Promise.resolve().then(()=>ready.push(path))};}};
  await FX.prototype.preload.call(fx,['pack:tank/explosion',null,'pack:tank/smoke','pack:tank/shockwave'],['pack:tank/smoke']);
  assert.deepEqual(requested,[['pack:tank/explosion',true],['pack:tank/smoke',false],['pack:tank/shockwave',true]]);
  assert.deepEqual(ready,requested.map(x=>x[0]));await FX.prototype.preload.call(fx,['some-other-pack']);assert.equal(requested.at(-1)[1],true);
});
