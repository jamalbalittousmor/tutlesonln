import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
register('./game-loader.mjs',{parentURL:import.meta.url});
const T=await import('../../game/lib/three/three.module.js');
const {parse3DS}=await import('../../game/js/gfx/parser3ds.js');
const {loadPropMesh}=await import('../../game/js/gfx/models.js');
const {billboardMaterial,propMaterial}=await import('../../game/js/gfx/mapbuild.js');
const U=p=>new URL('../../game/orig/lib/'+p,import.meta.url);
const parsed=buf=>parse3DS(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength));
function chunk(tag,...data){const body=Buffer.concat(data),h=Buffer.alloc(6);h.writeUInt16LE(tag);h.writeUInt32LE(body.length+6,2);return Buffer.concat([h,body]);}
function strength(tag,bytes){
  const children=[chunk(0xa000,Buffer.from('qa\0'))];if(tag)children.push(chunk(0xa041,chunk(tag,bytes)));
  return parsed(chunk(0x4d4d,chunk(0x3d3d,chunk(0xafff,...children)))).materials.get('qa').specularLevel;
}
test('3DS shininess strength is a separate field: explicit zero, 71%, float, missing and truncated',()=>{
  assert.equal(strength(0x30,Buffer.from([0,0])),0);assert.equal(strength(0x30,Buffer.from([71,0])),.71);
  const half=Buffer.alloc(4);half.writeFloatLE(.5);assert.equal(strength(0x31,half),.5);
  assert.equal(strength(),undefined);assert.equal(strength(0x30,Buffer.from([100])),undefined);
  for(const [file,name,want] of [['elements_v1/ow_2.3ds','ow2',0],['water/tileice.3ds','Default',.71]])
    assert.equal(parsed(readFileSync(U(file))).materials.get(name).specularLevel,want);
});
test('prop parts carry the authored level through the actual model loader',async()=>{
  const saved=globalThis.fetch;globalThis.fetch=async url=>new Response(readFileSync(U(String(url).replace(/^orig\/lib\//,''))));
  try{for(const [dir,file,mat,want] of [['elements_v1','ow_2.3ds','ow2',0],['water','tileice.3ds','Default',.71]]){
    const parts=await loadPropMesh(dir,file,{[mat]:'test.jpg'});assert.ok(parts.length);assert.ok(parts.every(p=>p.specularLevel===want));}}
  finally{globalThis.fetch=saved;}
});
test('prop level is a material-specific uniform; diffuse, classic and asset-less fallback keep their path',()=>{
  for(const value of [0,.71,undefined])for(const quality of ['high','classic']){
    const m=propMaterial(null,[.2,.4,.8],quality,{specularLevel:value});const s={uniforms:{},fragmentShader:'#include <aomap_fragment>'};m.onBeforeCompile(s);
    assert.equal(s.uniforms.propSpecularLevel?.value,quality==='high'?value:undefined);assert.doesNotMatch(s.fragmentShader,/directDiffuse \*=/);m.dispose();}
});
test('canopy and unlit cards keep alpha/fade but have distinct lighting and the same world-space projection for colour and shadow',()=>{
  const tex=new T.Texture();for(const lit of [false,true]){const m=billboardMaterial(tex,lit),s={...T.ShaderLib[lit?'lambert':'basic'],uniforms:{}};m.onBeforeCompile(s);
    assert.equal(m.alphaTest,.5);assert.equal(m.isMeshLambertMaterial===true,lit);assert.match(s.vertexShader,/gl_Position = projectionMatrix \* mvPosition/);assert.match(s.fragmentShader,/bbFade/);
    if(lit){assert.match(s.vertexShader,/worldPosition=vec4\(wpos,1.0\)/);assert.match(s.fragmentShader,/0.5 \+ 0.5 \* dot/);assert.equal(m.defines.NO_SSAO,1);}
    m.dispose();}tex.dispose();
});
