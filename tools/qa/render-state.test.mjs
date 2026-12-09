import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./game-loader.mjs', { parentURL: import.meta.url });
const T = await import('../../game/lib/three/three.module.js');
const { renderNormalDepth, clearAOMaterials, hookLitMaterials, warmOpacityVariant } = await import('../../game/js/gfx/ssao.js');
const { SceneLayerPass } = await import('../../game/js/gfx/screenLighting.js');
const { tankMaterial, SKIN } = await import('../../game/js/gfx/tankskin.js');

test('painted lit materials scale only direct and indirect specular, including the warm-up clone variant', () => {
  const tex=new T.Texture();tex.userData.normalMap=new T.Texture();tex.userData.roughnessMap=new T.Texture();
  const previous={...SKIN};SKIN.lit=true;SKIN.style='modern';SKIN.pbr='full';
  try{
    const m=tankMaterial(tex,'lit'), strength=m.userData.paintSpecularStrength;
    assert.deepEqual(strength,{value:.25});
    const shader={uniforms:{},fragmentShader:'#include <aomap_fragment>\n#include <opaque_fragment>'};m.onBeforeCompile(shader);
    assert.equal(shader.uniforms.paintSpecularStrength.value,.25);
    assert.match(shader.fragmentShader,/reflectedLight\.directSpecular \*= paintSpecularStrength/);
    assert.match(shader.fragmentShader,/reflectedLight\.indirectSpecular \*= paintSpecularStrength/);
    assert.ok(!shader.fragmentShader.includes('reflectedLight.directDiffuse *='));
    // Three's clone deliberately omits compile hooks; warmShaders copies them.
    const clone=warmOpacityVariant(m,m.transparent),next={uniforms:{},fragmentShader:'#include <aomap_fragment>\n#include <opaque_fragment>'};
    clone.onBeforeCompile(next);assert.equal(next.uniforms.paintSpecularStrength.value,.25);
    clone.dispose();m.dispose();
  }finally{Object.assign(SKIN,previous);tex.dispose();tex.userData.normalMap.dispose();tex.userData.roughnessMap.dispose();}
});

test('warm protected and active painted variants have exactly the live shader source, defines and cache key',()=>{
  hookLitMaterials();const tex=new T.Texture(),m=tankMaterial(tex,'lit');
  const compile=mat=>{const s={uniforms:{},fragmentShader:'#include <aomap_fragment>\n#include <opaque_fragment>'};mat.onBeforeCompile(s);return {source:s.fragmentShader,key:mat.customProgramCacheKey(),paint:s.uniforms.paintSpecularStrength.value};};
  try{for(const initial of [true,false])for(const wanted of [false,true]){
    m.transparent=initial;const clone=warmOpacityVariant(m,wanted),actual=compile(clone);m.transparent=wanted;
    assert.deepEqual(actual,compile(m));assert.equal((actual.source.match(/#define NO_SSAO\b/g)||[]).length,wanted?1:0);
    clone.dispose();
  }}finally{m.dispose();tex.dispose();}
});

test('transparent, explicit opt-out and cloned materials compile with one AO exclusion', () => {
  hookLitMaterials();
  for (const flags of [undefined,false,0,1,true]) {
    const m=new T.MeshStandardMaterial({transparent:true});
    if(flags!==undefined)m.defines={NO_SSAO:flags};
    const sh={fragmentShader:'void main(){}',uniforms:{}};
    m.onBeforeCompile(sh);
    const explicit=flags!==undefined&&flags!==false ? '#define NO_SSAO '+flags+'\n' : '';
    assert.equal((explicit+sh.fragmentShader).match(/#define NO_SSAO\b/g)?.length,1);
    const clone=m.clone(), compiled={fragmentShader:'void main(){}',uniforms:{}};clone.onBeforeCompile(compiled);
    const cloneFlag=clone.defines?.NO_SSAO;
    const cloneExplicit=cloneFlag!==undefined&&cloneFlag!==false ? '#define NO_SSAO '+cloneFlag+'\n' : '';
    assert.equal((cloneExplicit+compiled.fragmentShader).match(/#define NO_SSAO\b/g)?.length,1);
    m.dispose();clone.dispose();
  }
  const m=new T.MeshStandardMaterial(), original=m.customProgramCacheKey();m.transparent=true;
  assert.notEqual(m.customProgramCacheKey(),original,'new program after a fading material is introduced');
  m.alphaTest=.5;
  const sh={fragmentShader:'void main(){}',uniforms:{}};m.onBeforeCompile(sh);assert.ok(!sh.fragmentShader.includes('#define NO_SSAO'));
  m.dispose();
});

function renderer(onRender) {
  const r = {
    target: { id: 'original' }, color: new T.Color(0x123456), alpha: 0.4, autoClear: true,
    shadowMap: { autoUpdate: true, needsUpdate: true, enabled: true, render() {} },
    getRenderTarget() { return this.target; }, setRenderTarget(t) { this.target = t; },
    getClearColor(out) { return out.copy(this.color); }, getClearAlpha() { return this.alpha; },
    setClearColor(color, alpha = this.alpha) { this.color.set(color); this.alpha = alpha; },
    setClearAlpha(alpha) { this.alpha = alpha; }, clear() {}, render: onRender,
  };
  return r;
}
test('normal/depth retains opaque material groups and children of excluded meshes', () => {
  const scene = new T.Scene(), source = [new T.MeshStandardMaterial(), new T.MeshBasicMaterial({ transparent: true, depthWrite: false })];
  const parent = new T.Mesh(new T.BoxGeometry(), source), child = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  parent.add(child); scene.add(parent);
  const r = renderer(() => {
    assert.equal(parent.material[0].isShaderMaterial, true);
    assert.equal(parent.material[1].visible, false);
    assert.equal(parent.visible, true); assert.equal(child.material.isShaderMaterial, true);
  });
  renderNormalDepth(r, scene, new T.PerspectiveCamera(), {});
  assert.strictEqual(parent.material, source); assert.equal(child.material.isMeshStandardMaterial, true);
  clearAOMaterials(); parent.geometry.dispose(); child.geometry.dispose(); source.forEach(m => m.dispose()); child.material.dispose();
});
test('normal/depth failure restores all material, environment and renderer state', () => {
  const scene = new T.Scene(), mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial()); scene.add(mesh);
  scene.background = new T.Color(0xff0000); scene.environment = new T.Texture(); scene.fog = new T.Fog(0xff00ff);
  scene.overrideMaterial = new T.MeshBasicMaterial();
  const original = { material: mesh.material, bg: scene.background, env: scene.environment, fog: scene.fog, override: scene.overrideMaterial };
  const r = renderer(() => { throw new Error('shader failed'); }), target = r.target, color = r.color.clone();
  assert.throws(() => renderNormalDepth(r, scene, new T.PerspectiveCamera(), {}), /shader failed/);
  assert.strictEqual(mesh.material, original.material); assert.strictEqual(scene.background, original.bg);
  assert.strictEqual(scene.environment, original.env); assert.strictEqual(scene.fog, original.fog); assert.strictEqual(scene.overrideMaterial, original.override);
  assert.strictEqual(r.target, target); assert.equal(r.autoClear, true); assert.ok(r.color.equals(color)); assert.equal(r.alpha, .4);
  assert.equal(r.shadowMap.autoUpdate, true); assert.equal(r.shadowMap.needsUpdate, true);
  clearAOMaterials(); mesh.geometry.dispose(); mesh.material.dispose(); original.env.dispose(); original.override.dispose();
});
test('GI preserves shadow properties of transparent casters and keeps radiance geometry consistent', () => {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera();
  const opaque = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
  const glass = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ transparent: true, opacity: .5 })); glass.castShadow = true;
  const excluded = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial()); excluded.userData.noAO = true;
  scene.add(opaque, glass, excluded, new T.DirectionalLight());
  const sources = [opaque.material, glass.material, excluded.material];
  const r = renderer(() => {
    assert.equal(opaque.material.visible, true);
    assert.equal(glass.material.visible, true); assert.equal(glass.material.colorWrite, false); assert.equal(glass.material.depthWrite, false);
    assert.equal(glass.material.map, sources[1].map); assert.equal(glass.material.side, sources[1].side);
    assert.equal(excluded.material.visible, false);
  });
  const opaquePass = new SceneLayerPass(scene, camera); opaquePass.render(r, {}, {});
  assert.deepEqual([opaque.material, glass.material, excluded.material], sources);
  r.render = () => {
    assert.equal(opaque.material.visible, false); assert.strictEqual(glass.material, sources[1]); assert.strictEqual(excluded.material, sources[2]);
    assert.equal(r.shadowMap.autoUpdate, false);
  };
  new SceneLayerPass(scene, camera, true).render(r, {}, {});
  assert.deepEqual([opaque.material, glass.material, excluded.material], sources); opaquePass.dispose();
  for (const m of [opaque, glass, excluded]) { m.geometry.dispose(); m.material.dispose(); }
});
