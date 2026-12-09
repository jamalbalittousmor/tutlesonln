import test from 'node:test';import assert from 'node:assert/strict';import {register} from 'node:module';
register('./game-loader.mjs',{parentURL:import.meta.url});const T=await import('../../game/lib/three/three.module.js');
const {installBattleSunChunks}=await import('../../game/js/gfx/shadowCoverage.js');
const {needsTwoSidedShadow}=await import('../../game/js/gfx/models.js');
test('paired cascade patch is idempotent, keeps unrelated directional and spot paths, refuses unknown layout',()=>{
 const stock=T.ShaderChunk.lights_fragment_begin,c={lights_fragment_begin:stock,shadowmap_pars_fragment:T.ShaderChunk.shadowmap_pars_fragment};
 installBattleSunChunks(c);const shader=c.lights_fragment_begin;installBattleSunChunks(c);assert.equal(c.lights_fragment_begin,shader);
 const start=stock.indexOf('#if ( NUM_DIR_LIGHTS > 0 )'),end=stock.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )',start);
 assert.ok(shader.startsWith(stock.slice(0,start)));assert.ok(shader.includes(stock.slice(start,end)));assert.ok(shader.endsWith(stock.slice(end)));
 assert.match(shader,/if \(battleSunCascades\)/);assert.throws(()=>installBattleSunChunks({lights_fragment_begin:'bad',shadowmap_pars_fragment:''}));
});
test('shadow classification uses exact welded positions and directed edges, not smoothing or UV seams',()=>{
 const geometry=new T.BoxGeometry().toNonIndexed(),p=geometry.attributes.position.array;
 assert.equal(needsTwoSidedShadow(p),false);assert.equal(needsTwoSidedShadow(p.slice(9)),true);
 const crack=p.slice();crack[0]+=.0001;assert.equal(needsTwoSidedShadow(crack),true);
 const face=p.slice(0,9);assert.equal(needsTwoSidedShadow(new Float32Array([...face,...face])),true);geometry.dispose();
});
