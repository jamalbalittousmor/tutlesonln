// T-058: deterministic cutout diagnostics. No app loop, native input, or source-file writes.
// CHROME_EXE='C:\Program Files\Google\Chrome\Application\chrome.exe' node tools/qa/alpha-probe.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const out = path.join(root, 'qa/out/t058/alpha-probe');
fs.mkdirSync(out, { recursive: true });
const html = `<!doctype html><html><head><link rel="icon" href="data:,">
<script type="importmap">{"imports":{"three":"./lib/three/three.module.js","three/addons/":"./lib/three/addons/"}}</script>
<style>html,body{margin:0}canvas{width:800px;height:450px;display:block}</style></head><body><canvas id="view"></canvas></body></html>`;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.3ds': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const tail = decodeURIComponent(url.pathname).replace(/^\//, '');
  if (tail === '__alpha_probe.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return; }
  const file = path.resolve(root, 'game', tail);
  if (!file.startsWith(path.join(root, 'game') + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if (tail === 'js/gfx/mapbuild.js' && url.searchParams.has('rawNormals')) {
    // A read-only baseline module: disable only the production repair call, retaining all other current work.
    res.end(fs.readFileSync(file, 'utf8')
      .replace('    repairPropNormals(pos, nrm);', '    // Diagnostic baseline: imported normals.')
      .replace('      tex = cutoutTexture(tex); params.map = tex;', '      // Diagnostic baseline: original PNG RGB.'));
    return;
  }
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const report = { errors: [], measurements: [], checks: [], artifacts: [] };
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => {
    let seed = 1; Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'high', gMSAA: 4, gShadows: 2048, gAO: 'gtao' }));
  });
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.stack));
  page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
  page.on('response', r => { if (r.status() >= 400) report.errors.push(`${r.status()} ${r.url()}`); });
  page.on('requestfailed', r => report.errors.push(`${r.url()}: ${r.failure()?.errorText}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/__alpha_probe.html`);
  report.setup = await page.evaluate(async () => {
    const T = await import('three');
    const { Renderer } = await import('./js/gfx/renderer.js');
    const { propMaterial, repairPropNormals } = await import('./js/gfx/mapbuild.js');
    const { loadPropMesh, makeGeometry } = await import('./js/gfx/models.js');
    const { setTexQuality, setTexRenderer, cutoutTexture } = await import('./js/gfx/texquality.js');
    const { getTexture } = await import('./js/core/assets.js');
    const { SSAO } = await import('./js/gfx/ssao.js');
    const R = new Renderer(document.querySelector('canvas'));
    const g = { gLit: true, gScale: 1, gMSAA: 4, gPostAA: 'off', gShadows: 2048, gShadowSoft: 'hard',
      gTone: 'off', gAO: 'gtao', gAOStrength: .5, gBloom: false, gSharpen: 0, gVignette: 0, gExposure: 1, gSaturation: 1, gContrast: 1 };
    setTexRenderer(R.r); setTexQuality({ aniso: 16, bias: 0, up: 0, alphaToCoverage: true });
    const scene = new T.Scene(); scene.background = new T.Color(0x506070);
    const cam = new T.PerspectiveCamera(52, 800 / 450, .1, 500);
    cam.position.set(12, 10, 17); cam.lookAt(0, 2, 0); cam.updateMatrixWorld();
    const sun = new T.DirectionalLight(0xffffff, 3.5); sun.position.set(180, 220, 120); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 100, far: 500 });
    sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -.00004; sun.shadow.normalBias = 80 / 2048 * .35;
    const hemi = new T.HemisphereLight(0xffffff, 0x909090, .5); scene.add(sun, sun.target, hemi);
    const floor = new T.Mesh(new T.PlaneGeometry(80, 80), new T.MeshStandardMaterial({ color: 0x909090, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    const objects = new T.Group(); scene.add(objects);
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#909090'; ctx.fillRect(0, 0, 128, 128);
    for (let y = 8; y < 128; y += 24) for (let x = 8; x < 128; x += 24) ctx.clearRect(x, y, 13, 13);
    // Exercise a PNG upload, with no source black/white texels on opaque areas.
    const image = new Image(); image.src = cv.toDataURL('image/png'); await image.decode();
    const tex = new T.Texture(image); tex.colorSpace = T.SRGBColorSpace; tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.anisotropy = 16; tex.needsUpdate = true;
    function material() { const m = new T.MeshStandardMaterial({ map: tex, side: T.DoubleSide, shadowSide: T.DoubleSide, alphaTest: .5, roughness: .92 }); m.defines = { NO_SSAO: 1 }; return m; }
    function mesh(geo, mat, name, pos, rot = [0, 0, 0]) {
      const m = new T.Mesh(geo.index ? geo.toNonIndexed() : geo, mat); m.name = name; m.position.set(...pos); m.rotation.set(...rot);
      m.castShadow = m.receiveShadow = true; objects.add(m); return m;
    }
    mesh(new T.PlaneGeometry(3, 4, 5, 5), material(), 'plane-front', [-6, 2.2, 0], [0, .25, 0]);
    mesh(new T.PlaneGeometry(3, 4, 5, 5), material(), 'plane-back', [-2, 2.2, 0], [0, Math.PI + .25, 0]);
    mesh(new T.PlaneGeometry(3, 4, 5, 5), material(), 'plane-tilted', [2, 2.2, 0], [-.7, -.3, .3]);
    mesh(new T.BoxGeometry(3, 4, 3), material(), 'box', [6, 2.2, 0], [0, -.25, 0]);
    // A coplanar overlay over a white solid surface: white underlay visibility is measurable.
    const base = mesh(new T.PlaneGeometry(5, 3, 5, 5), new T.MeshBasicMaterial({ color: 0xffffff, side: T.DoubleSide }), 'overlay-underlay', [0, .06, 5], [-Math.PI / 2, 0, 0]);
    const overlay = mesh(new T.PlaneGeometry(5, 3, 4, 4), material(), 'overlay', [0, .06, 5], [-Math.PI / 2, 0, 0]);
    const synthetic = [...objects.children];
    const libs = await (await fetch('./orig/lib/libs.json')).json();
    const normalStats = [], textureChecks=[];
    let textureNegativeControl = null;
    function readRGBA(image) {
      const width = image?.naturalWidth || image?.width, height = image?.naturalHeight || image?.height;
      if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error('Texture has no readable image dimensions');
      let data = image.data;
      if (!data) {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
        data = ctx.getImageData(0, 0, width, height).data;
      }
      if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) throw new Error('Texture must contain RGBA bytes for every pixel');
      return { width, height, data };
    }
    function compareRGBA(src, dst) {
      if (src.width !== dst.width || src.height !== dst.height) throw new Error('Prepared texture dimensions differ from source');
      let alphaChanged = 0, visibleRGBChanged = 0, visiblePixels = 0;
      for (let i = 0; i < src.data.length; i += 4) {
        if (src.data[i + 3] !== dst.data[i + 3]) alphaChanged++;
        if (src.data[i + 3] >= 128) {
          visiblePixels++;
          if (src.data[i] !== dst.data[i] || src.data[i + 1] !== dst.data[i + 1] || src.data[i + 2] !== dst.data[i + 2]) visibleRGBChanged++;
        }
      }
      return { compared: true, pixels: src.width * src.height, visiblePixels, alphaChanged, visibleRGBChanged, pass: alphaChanged === 0 && visibleRGBChanged === 0 };
    }
    for (const [lib, group, name, x] of [['Elements v1', 'Bridge', 'Bridge 1', -6], ['Buildings v1', 'Unbroken houses', 'Steel tower', 6]]) {
      const L = libs[lib], entry = L.groups[group][name], parts = await loadPropMesh(L.dir, entry.mesh, entry.mats);
      const prop = new T.Group(); prop.name = name; objects.add(prop);
      for (const part of parts) {
        const geo = makeGeometry({ pos: part.pos, nrm: part.nrm, uv: part.uv }, null);
        const mat = propMaterial(part.tex, part.color, 'high'); if (mat.map) await mat.map.userData.ready;
        if (part.tex) { mat.map = getTexture(part.tex); await mat.map.userData.ready; }
        if (mat.map) {
          const prepared = cutoutTexture(mat.map); await prepared.userData.ready;
          const src = readRGBA(mat.map.image), dst = readRGBA(prepared.image);
          const comparison = compareRGBA(src, dst);
          textureChecks.push({ texture: part.tex, ...comparison, prepared: prepared !== mat.map });
          if (!textureNegativeControl && comparison.visiblePixels > 0) {
            const visibleIndex = src.data.findIndex((value, i) => i % 4 === 3 && value >= 128) - 3;
            // Corrupt independent copies only; cached source/prepared textures remain untouched.
            const alphaCopy = { ...dst, data: new Uint8Array(dst.data) };
            alphaCopy.data[visibleIndex + 3] ^= 1;
            const rgbCopy = { ...dst, data: new Uint8Array(dst.data) };
            rgbCopy.data[visibleIndex] ^= 1;
            textureNegativeControl = { texture: part.tex, alpha: compareRGBA(src, alphaCopy), visibleRGB: compareRGBA(src, rgbCopy) };
          }
        }
        const m = new T.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; m.name = name + ':' + part.tex; prop.add(m);
        const n = geo.attributes.normal.array; let zero = 0, tiny = 0, wrong = 0;
        const p = geo.attributes.position.array, a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), fn = new T.Vector3();
        const triangles=new Map();let oppositeDuplicates=0;
        for (let i = 0; i < n.length; i += 3) { const len = Math.hypot(n[i], n[i+1], n[i+2]); if (len === 0) zero++; if (len < .1) tiny++; }
        for (let i = 0; i < p.length; i += 9) { a.fromArray(p,i); b.fromArray(p,i+3); c.fromArray(p,i+6); fn.crossVectors(b.sub(a),c.sub(a)).normalize(); if (fn.dot(a.fromArray(n,i)) < -.1) wrong++;
          const key=[0,3,6].map(j=>Array.from(p.slice(i+j,i+j+3)).map(v=>v.toFixed(5)).join(',')).sort().join('|');
          if(triangles.has(key)&&triangles.get(key).dot(fn)<-.99)oppositeDuplicates++;else triangles.set(key,fn.clone());
        }
        const repaired=n.slice(),repairedVertices=repairPropNormals(p,repaired);
        normalStats.push({ name: m.name, vertices: n.length / 3, zero, tiny, wrongFacingTriangles: wrong, oppositeDuplicates, repairedVertices });
      }
      const box = new T.Box3().setFromObject(prop), size = box.getSize(new T.Vector3()), center = box.getCenter(new T.Vector3());
      prop.scale.setScalar(8 / Math.max(size.x, size.y, size.z)); prop.position.set(x-center.x*prop.scale.x, -box.min.y*prop.scale.x, -center.z*prop.scale.x);
      prop.userData.originalScale = prop.scale.x; prop.visible = false;
    }
    const originals = objects.children.filter(o => !synthetic.includes(o));
    const all = []; objects.traverse(o => { if (o.isMesh) all.push(o); });
    for (const o of all) { o.userData.originalNormals = o.geometry.attributes.normal.array.slice(); o.userData.initial = { cast: o.castShadow, receive: o.receiveShadow, defines: { ...o.material.defines }, map: o.material.map }; }
    const gl = R.r.getContext();
    function pixels() { const p = new Uint8Array(800*450*4); gl.readPixels(0,0,800,450,gl.RGBA,gl.UNSIGNED_BYTE,p); return p; }
    function encoded(p) { const c = document.createElement('canvas'); c.width=800;c.height=450; const x=c.getContext('2d'), im=x.createImageData(800,450); for(let y=0;y<450;y++) im.data.set(p.subarray((449-y)*3200,(450-y)*3200),y*3200); x.putImageData(im,0,0); return c.toDataURL('image/png').split(',')[1]; }
    const masks = new Map(), frames = new Map();
    // Render unlit ID masks separately, retaining depth and texture alpha. Keep only full-coverage pixels.
    function makeMasks() {
      const oldBg = scene.background; scene.background = new T.Color(0); const swaps=[];
      let id=1;
      for(const o of [floor,...all]) { swaps.push([o,o.material]); const src=o.material; const m=new T.ShaderMaterial({
        uniforms:{map:{value:src.map},cut:{value:src.alphaTest},useMap:{value:!!src.map},id:{value:o===floor||o===base?0:id/255}},side:src.side,
        vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
        fragmentShader:'uniform sampler2D map;uniform float cut,id;uniform bool useMap;varying vec2 vUv;void main(){if(useMap&&texture2D(map,vUv).a<cut)discard;gl_FragColor=vec4(id,0.0,0.0,1.0);}' });
        m.polygonOffset = o===overlay; m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-2; o.material=m; if(o!==floor&&o!==base){o.userData.maskId=id++;} }
      const shadow = R.r.shadowMap.enabled; R.r.shadowMap.enabled=false; R.r.setRenderTarget(null); R.r.render(scene,cam); const p=pixels();
      const result=[];
      for(const o of all) { if(o===base||!o.visible||!o.parent.visible)continue; const indices=[]; for(let i=0;i<p.length;i+=4) if(p[i]===o.userData.maskId&&p[i+1]===0&&p[i+2]===0) indices.push(i); if(indices.length)result.push({name:o.name,indices}); }
      for(const [o,m]of swaps){o.material.dispose();o.material=m;} R.r.shadowMap.enabled=shadow;scene.background=oldBg;return result;
    }
    function stats(p,indices,ref) { let black=0,white=0,bright=0,sum=0,changed=0,abs=0;const hist=new Array(256).fill(0);
      for(const i of indices){const r=p[i],g=p[i+1],b=p[i+2],v=(r+g+b)/3;hist[Math.round(v)]++;sum+=v;if(Math.max(r,g,b)<=8)black++;if(Math.min(r,g,b)>=247)white++;if(Math.min(r,g,b)>=180)bright++;
        if(ref){let d=Math.max(Math.abs(r-ref[i]),Math.abs(g-ref[i+1]),Math.abs(b-ref[i+2]));if(d>8)changed++;abs+=(Math.abs(r-ref[i])+Math.abs(g-ref[i+1])+Math.abs(b-ref[i+2]))/3;}}
      let k=0,p01=0,p50=0; for(let i=0;i<256;i++){k+=hist[i];if(k<indices.length*.01)p01=i+1;if(k<indices.length*.5)p50=i+1;}
      return {pixels:indices.length,black,blackPct:black/indices.length*100,white,whitePct:white/indices.length*100,bright,brightPct:bright/indices.length*100,mean:sum/indices.length,p01,p50,changedPct:ref?changed/indices.length*100:null,mae:ref?abs/indices.length:null}; }
    let mapGroup = null;
    function stage(kind) {
      for(const o of synthetic)o.visible=kind==='synthetic';for(const o of originals)o.visible=kind==='originals';
      floor.visible=kind!=='map';if(mapGroup)mapGroup.visible=kind==='map';
      if(kind==='map'){cam.position.set(4,14,-9);cam.lookAt(2.5,11,-17.5);sun.target.position.set(0,10,-40);sun.position.copy(sun.target.position).add(new T.Vector3(180,220,120));}
      else{cam.position.set(kind==='originals'?16:12,kind==='originals'?12:10,kind==='originals'?22:17);cam.lookAt(0,kind==='originals'?3:2,0);sun.target.position.set(0,0,0);sun.position.set(180,220,120);}
      cam.updateMatrixWorld();
    }
    async function loadMap() {
      const { buildMap }=await import('./js/gfx/mapbuild.js?rawNormals=1');
      const manifest=await(await fetch('./orig/manifest.json')).json(),meta=manifest.maps.find(m=>m.id==='summer_2042');
      const map=await buildMap(meta);mapGroup=map.group;scene.add(mapGroup);
      const pending=[];mapGroup.traverse(o=>{if(!o.isMesh)return;if(o.isInstancedMesh){o.visible=false;return;}if(o.material.map)pending.push(o.material.map.userData.ready);o.userData.originalNormals=o.geometry.attributes.normal.array.slice();o.userData.initial={cast:o.castShadow,receive:o.receiveShadow,defines:{...o.material.defines},map:o.material.map};all.push(o);});await Promise.all(pending);
      const fixed=await(await import('./js/gfx/mapbuild.js')).buildMap(meta);let maxDelta=0,repaired=0,nonFinite=0,vertices=0,cutoutMaps=0,preparedMaps=0;
      await Promise.all(fixed.group.children.map(o=>o.material?.map?.userData.ready));
      for(const o of fixed.group.children){if(!o.isMesh||o.isInstancedMesh)continue;const raw=mapGroup.children.find(m=>m.name===o.name),expected=raw.geometry.attributes.normal.array.slice();repaired+=repairPropNormals(raw.geometry.attributes.position.array,expected);const actual=o.geometry.attributes.normal.array;vertices+=actual.length/3;for(let i=0;i<actual.length;i++){if(!Number.isFinite(actual[i]))nonFinite++;maxDelta=Math.max(maxDelta,Math.abs(actual[i]-expected[i]));}if(o.material.userData.cutout){cutoutMaps++;if(o.material.map?.isDataTexture)preparedMaps++;}o.geometry.dispose();o.material.dispose();}
      return {id:meta.id,meshes:mapGroup.children.length,productionNormals:{vertices,repaired,nonFinite,maxDelta,matchesRepair:maxDelta===0&&nonFinite===0},productionTextures:{cutoutMaps,preparedMaps}};
    }
    async function capture(kind, variant) {
      let seed=1;Math.random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
      stage(kind); R.configure({...g,gAO:variant.noAO?'off':'gtao',gMSAA:variant.msaa??4,gShadows:variant.noShadows?0:2048});
      R._rebuild=true; // Recreate AO noise from the same seed for every variant.
      hemi.intensity=variant.ambient??.5; sun.shadow.normalBias=variant.normalBias??80/2048*.35;sun.shadow.bias=variant.bias??-.00004;
      for(const o of all){const m=o.material, initial=o.userData.initial;
        m.map=variant.dilateRGB&&initial.map&&m.alphaTest>0?cutoutTexture(initial.map):initial.map;
        if(variant.dilateRGB&&m.map?.userData.ready)await m.map.userData.ready;
        m.shadowSide=variant.shadowSide??T.DoubleSide;m.polygonOffset=!!variant.offset&&o!==base&&(variant.offset!=='overlay'||o===overlay);m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-2;
        m.alphaToCoverage=!!variant.atoc&&m.alphaTest>0; m.defines={...initial.defines};if(variant.receiveAO)delete m.defines.NO_SSAO;
        m.needsUpdate=true;o.castShadow=initial.cast&&!variant.noShadows;o.receiveShadow=initial.receive&&!variant.noShadows;
        const a=o.geometry.attributes.normal; a.array.set(o.userData.originalNormals); if(variant.flatNormals)o.geometry.computeVertexNormals();
        if(variant.repairZero){const p=o.geometry.attributes.position.array,n=a.array,A=new T.Vector3(),B=new T.Vector3(),C=new T.Vector3(),fn=new T.Vector3();for(let i=0;i<n.length;i+=9){A.fromArray(p,i);B.fromArray(p,i+3);C.fromArray(p,i+6);fn.crossVectors(B.sub(A),C.sub(A)).normalize();for(let j=i;j<i+9;j+=3)if(Math.hypot(n[j],n[j+1],n[j+2])<1e-5){n[j]=fn.x;n[j+1]=fn.y;n[j+2]=fn.z;}}}
        if(variant.repairInvalid)repairPropNormals(o.geometry.attributes.position.array,a.array);
        a.needsUpdate=true;
      }
      floor.receiveShadow=!variant.noShadows;sun.castShadow=!variant.noShadows;
      R.render(scene,cam);
      let restoreOverride;
      if(variant.solidNormals&&R.passes.ao){const ao=R.passes.ao,orig=ao._renderOverride;restoreOverride=()=>{ao._renderOverride=orig;};ao._renderOverride=function(...args){const src=[];for(const o of all)if(o.material.alphaTest>0){src.push([o.material,o.material.alphaTest]);o.material.alphaTest=0;}try{return orig.apply(this,args);}finally{for(const[m,a]of src)m.alphaTest=a;}};}
      R.render(scene,cam);const p=pixels();
      if(!masks.has(kind))masks.set(kind,makeMasks());
      const ref=frames.get(kind+':'+(variant.reference??'high'));frames.set(kind+':'+variant.name,p);
      const metric={stage:kind,variant:variant.name,options:variant,objects:masks.get(kind).map(({name,indices})=>({name,...stats(p,indices,ref)}))};
      if(variant.dilateRGB){const current=makeMasks();metric.coverageDifferencePixels=0;for(const {name,indices}of masks.get(kind)){const now=new Set(current.find(o=>o.name===name)?.indices||[]),old=new Set(indices);for(const i of old)if(!now.has(i))metric.coverageDifferencePixels++;for(const i of now)if(!old.has(i))metric.coverageDifferencePixels++;}}
      if(kind!=='synthetic'&&R.composer&&['high','noAO-noShadows','repairInvalidNormals','repairInvalidNormals-noAO-noShadows','repairInvalidNormals-dilatedRGB'].includes(variant.name)){
        // The final OutputPass renders to the screen and swaps: writeBuffer retains its linear HDR input.
        const hdr=new Uint16Array(800*450*4);R.r.readRenderTargetPixels(R.composer.writeBuffer,0,0,800,450,hdr);
        metric.hdr=masks.get(kind).map(({name,indices})=>{let nan=0,infinite=0;for(const i of indices){const c=[hdr[i]&0x7fff,hdr[i+1]&0x7fff,hdr[i+2]&0x7fff];if(c.some(v=>v>0x7c00))nan++;if(c.some(v=>v===0x7c00))infinite++;}return{name,pixels:indices.length,nan,nanPct:nan/indices.length*100,infinite};});
      }
      R.render(scene,cam);restoreOverride?.();return {metric,png:encoded(p)};
    }
    window.__probe={capture,loadMap,normalStats,frames,masks,objects,all,R,scene,cam,T,SSAO,stage};
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    return {renderer:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),width:800,height:450,seed:1,maxSamples:R.maxSamples,
      shadowMap:2048,shadowWidth:80,shadowBias:sun.shadow.bias,shadowNormalBias:sun.shadow.normalBias,normalStats,textureChecks,textureNegativeControl,
      mapLimitations:'Map validation uses the same camera as alpha-props screenshots, neutral floor/lighting, no sky environment, and excludes instanced billboards.',
      thresholds:{black:'max(R,G,B) <= 8',white:'min(R,G,B) >= 247',bright:'min(R,G,B) >= 180',changed:'max RGB channel difference > 8'},
      masks:'Single-sample ID pass, same camera and alphaTest; floor and transparent holes excluded. Coplanar overlay mask pulled forward to represent intended coverage.'};
  });
  const variants = [
    { name: 'high' }, { name: 'noAO', noAO: true }, { name: 'noShadows', noShadows: true }, { name: 'noAO-noShadows', noAO: true, noShadows: true },
    { name: 'shadow-front', shadowSide: 0 }, { name: 'shadow-back', shadowSide: 1 },
    { name: 'normalBias-zero', normalBias: 0 }, { name: 'normalBias-025', normalBias: .025 }, { name: 'normalBias-065', normalBias: .065 },
    { name: 'bias-positive', bias: .0001 }, { name: 'polygonOffset', offset: true },
    { name: 'overlayOffsetOnly', offset: 'overlay' },
    { name: 'receiveAO', receiveAO: true }, { name: 'solidNormalPrepass', receiveAO: true, solidNormals: true },
    { name: 'alphaToCoverage-4x', atoc: true }, { name: 'MSAA-off', msaa: 0 }, { name: 'alphaToCoverage-noMSAA', atoc: true, msaa: 0 },
    { name: 'flatNormals', flatNormals: true }, { name: 'flatNormals-noAO-noShadows', flatNormals: true, noAO: true, noShadows: true },
    { name: 'repairZeroNormals', repairZero: true }, { name: 'repairZeroNormals-noAO-noShadows', repairZero: true, noAO: true, noShadows: true },
    { name: 'repairInvalidNormals', repairInvalid: true }, { name: 'repairInvalidNormals-noAO-noShadows', repairInvalid: true, noAO: true, noShadows: true },
    { name: 'repairInvalidNormals-shadow-front', repairInvalid: true, shadowSide: 0 },
    { name: 'repairInvalidNormals-shadow-back', repairInvalid: true, shadowSide: 1 },
    { name: 'repairInvalidNormals-normalBias-zero', repairInvalid: true, normalBias: 0 },
    { name: 'repairInvalidNormals-normalBias-065', repairInvalid: true, normalBias: .065 },
    { name: 'repairInvalidNormals-dilatedRGB', repairInvalid: true, dilateRGB: true, reference: 'repairInvalidNormals' },
  ];
  for (const stage of ['synthetic', 'originals']) for (const variant of variants) {
    const { metric, png } = await page.evaluate(async ({ stage, variant }) => __probe.capture(stage, variant), { stage, variant });
    report.measurements.push(metric); const name=`${stage}-${variant.name}.png`;fs.writeFileSync(path.join(out,name),Buffer.from(png,'base64'));report.artifacts.push(name);
    console.log(stage, variant.name, metric.objects.map(o => `${o.name}: black=${o.blackPct.toFixed(3)}% white=${o.whitePct.toFixed(3)}% mean=${o.mean.toFixed(2)} Δ=${o.changedPct?.toFixed(2)??'-'}%`).join('; '));
  }
  report.map=await page.evaluate(()=>__probe.loadMap());
  for(const variant of [{name:'high'},{name:'noAO-noShadows',noAO:true,noShadows:true},
    {name:'repairInvalidNormals',repairInvalid:true},{name:'repairInvalidNormals-noAO-noShadows',repairInvalid:true,noAO:true,noShadows:true},
    {name:'repairInvalidNormals-dilatedRGB',repairInvalid:true,dilateRGB:true,reference:'repairInvalidNormals'}]){
    const {metric,png}=await page.evaluate(variant=>__probe.capture('map',variant),variant);report.measurements.push(metric);
    const name=`map-${variant.name}.png`;fs.writeFileSync(path.join(out,name),Buffer.from(png,'base64'));report.artifacts.push(name);
    console.log('map',variant.name,metric.objects.filter(o=>/\.png/.test(o.name)).map(o=>`${o.name}: black=${o.blackPct.toFixed(3)}% white=${o.whitePct.toFixed(3)}%`).join('; '));
  }
  const get=(stage,variant,name)=>report.measurements.find(m=>m.stage===stage&&m.variant===variant)?.objects.find(o=>o.name.includes(name));
  const check=(name,pass,detail)=>report.checks.push({name,pass:!!pass,detail});
  check('bridge black defect reproduced and repaired without disabling AO/shadows',get('originals','high','Bridge').blackPct>95&&get('originals','repairInvalidNormals','Bridge').blackPct<3);
  check('tower black defect reproduced and repaired',get('originals','high','Steel').blackPct>50&&get('originals','repairInvalidNormals','Steel').blackPct<.1);
  check('repaired objects contain no almost-black pixels without AO/shadows',['Bridge','Steel'].every(n=>get('originals','repairInvalidNormals-noAO-noShadows',n).black===0));
  check('coplanar white underlay leakage reproduced and eliminated by targeted offset',get('synthetic','high','overlay').whitePct>30&&get('synthetic','overlayOffsetOnly','overlay').white===0);
  check('repair preserves valid synthetic normals',['plane-front','plane-back','plane-tilted','box','overlay'].every(n=>get('synthetic','repairInvalidNormals',n).changedPct===0));
  check('AO or shadows alone do not fix imported zero normals',['noAO','noShadows','noAO-noShadows'].every(v=>get('originals',v,'Bridge').blackPct>95));
  check('production buildMap applies the same repair',report.map.productionNormals.matchesRepair,report.map.productionNormals);
  check('raw map baseline reproduces black bridge and production prepares white-matte cutouts only',get('map','high','brid_1.png').blackPct>95&&report.map.productionTextures.cutoutMaps>0&&report.map.productionTextures.preparedMaps>0&&report.map.productionTextures.preparedMaps<=report.map.productionTextures.cutoutMaps,report.map.productionTextures);
  check('cutout RGB preparation preserves alpha and every visible source texel',report.setup.textureChecks.length>0&&report.setup.textureChecks.every(t=>t.compared&&t.pixels>0&&t.pass),report.setup.textureChecks);
  const negative = report.setup.textureNegativeControl;
  check('cutout pixel comparison rejects corrupted alpha and visible RGB copies',negative&&!negative.alpha.pass&&negative.alpha.alphaChanged===1&&negative.alpha.visibleRGBChanged===0&&!negative.visibleRGB.pass&&negative.visibleRGB.alphaChanged===0&&negative.visibleRGB.visibleRGBChanged===1,negative);
  check('white matte contribution removed on the bridge',get('originals','repairInvalidNormals','Bridge').bright>0&&get('originals','repairInvalidNormals-dilatedRGB','Bridge').bright===0);
  // The synthetic overlay has no white matte, so it is intentionally not copied.
  check('RGB dilation preserves rendered cutout coverage on imported props and the map',report.measurements.filter(m=>m.options.dilateRGB&&m.stage!=='synthetic').every(m=>m.coverageDifferencePixels===0));
  check('combined production fixes leave no NaN or infinity in HDR objects',report.measurements.filter(m=>m.options.dilateRGB&&m.hdr).every(m=>m.hdr.every(o=>o.nan===0&&o.infinite===0)));
  report.textureLifecycle=await page.evaluate(async()=>{
    const {cutoutTexture}=await import('./js/gfx/texquality.js'),T=__probe.T,source=new T.Texture();let ready;source.userData.ready=new Promise(r=>{ready=r;});
    const prepared=cutoutTexture(source);let disposals=0;prepared.addEventListener('dispose',()=>disposals++);const cached=cutoutTexture(source)===prepared;
    source.dispose();ready();await prepared.userData.ready;return{cached,disposals,pendingLoadCancelled:prepared.image.width===1};
  });
  check('prepared textures reuse cache, dispose with source, and cancel pending preparation',report.textureLifecycle.cached&&report.textureLifecycle.disposals===1&&report.textureLifecycle.pendingLoadCancelled,report.textureLifecycle);
} catch (e) { report.errors.push(e.stack); console.error(e); }
finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
report.ok = !report.errors.length && report.measurements.length > 0 && report.checks.every(c=>c.pass);
fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
console.log('Report:',path.join(out,'report.json'),'ok=',report.ok);
if(!report.ok)process.exitCode=1;
