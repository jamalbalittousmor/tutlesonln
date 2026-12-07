// T-058: real AO material lifetime and hangar prop normals, isolated from the app loop.
// PowerShell: $env:CHROME_EXE='C:\Program Files\Google\Chrome\Application\chrome.exe'; node tools/qa/hangar-probe.mjs
// DOM-only headless browser; no native input, application storage or source-file writes.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const game = path.join(root, 'game');
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const out = path.join(root, 'qa/out/t058/hangar-probe');
fs.mkdirSync(out, { recursive: true });
const html = `<!doctype html><html><head><link rel="icon" href="data:,">
<script type="importmap">{"imports":{"three":"./lib/three/three.module.js","three/addons/":"./lib/three/addons/"}}</script>
<style>html,body{margin:0}canvas{display:block;width:320px;height:180px}</style></head>
<body><div id="host"><canvas></canvas></div></body></html>`;
const mime = { '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://local').pathname).slice(1);
  if (tail === '__hangar_probe.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return; }
  const file = path.resolve(game, tail);
  if (!file.startsWith(game + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const report = { errors: [], consoleErrors: [], pageErrors: [], warnings: [], checks: [], limitations: [
  'Chrome headless / SwiftShader at 320x180 with GTAO; no native input, battle loop, real-GPU performance or heap/GC measurement.',
  'Counts observe actual normal-prepass materials and their dispose events; the probe deliberately retains diagnostic references.',
  'Real hangar uses its full default layout, sky, three rebuilds and ten tank changes; shadows and texture upscaling are disabled.',
] };
const check = (name, pass, detail) => report.checks.push({ name, pass: !!pass, ...(detail === undefined ? {} : { detail }) });
let browser;
try {
  browser = await chromium.launch({ headless: true,
    executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 320, height: 180 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', e => report.pageErrors.push(e.stack || String(e)));
  page.on('console', m => {
    if (m.type() === 'error') report.consoleErrors.push(m.text());
    else if (m.type() === 'warning') report.warnings.push(m.text());
  });
  page.on('response', r => { if (r.status() >= 400) report.errors.push(`${r.status()} ${r.url()}`); });
  page.on('requestfailed', r => report.errors.push(`${r.url()}: ${r.failure()?.errorText}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/__hangar_probe.html`);
  report.setup = await page.evaluate(async () => {
    let seed = 1;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const T = await import('three');
    const { Renderer } = await import('./js/gfx/renderer.js');
    const { clearAOMaterials, SSAO } = await import('./js/gfx/ssao.js');
    const { Hangar } = await import('./js/gfx/hangar.js');
    const { getJSON, loadManifest } = await import('./js/core/assets.js');
    const { loadPropMesh } = await import('./js/gfx/models.js');
    const { setTexQuality, setTexRenderer } = await import('./js/gfx/texquality.js');
    const R = new Renderer(document.querySelector('canvas'));
    R.configure({ gLit: true, gScale: 1, gMSAA: 0, gPostAA: 'off', gShadows: 0, gTone: 'off',
      gAO: 'gtao', gAOStrength: .5, gBloom: false, gSharpen: 0, gVignette: 0,
      gExposure: 1, gSaturation: 1, gContrast: 1 });
    setTexRenderer(R.r); setTexQuality({ aniso: 1, bias: 0, up: 0, detail: 0, alphaToCoverage: false });
    const records = new Map(), render = R.r.render;
    // Observe the real per-source ShaderMaterials while the normal prepass has swapped them in.
    R.r.render = function (scene, camera) {
      scene.traverseVisible(o => {
        for (const m of [].concat(o.material || [])) {
          if (!m.isShaderMaterial || !m.uniforms?.alphaCut || !m.uniforms?.useMap || records.has(m)) continue;
          const rec = { material: m, disposals: 0 };
          records.set(m, rec); m.addEventListener('dispose', () => rec.disposals++);
        }
      });
      return render.call(this, scene, camera);
    };
    const counts = () => ({ created: records.size,
      disposed: [...records.values()].reduce((sum, r) => sum + r.disposals, 0),
      live: [...records.values()].filter(r => r.disposals === 0).length,
      doubleDisposed: [...records.values()].filter(r => r.disposals > 1).length,
      retainedMaps: [...records.values()].filter(r => r.disposals && r.material.uniforms.map.value !== null).length });
    const awaitTextures = async scene => {
      const jobs = [];
      scene.traverse(o => { for (const m of [].concat(o.material || [])) {
        for (const tex of [m.map, m.normalMap, m.roughnessMap]) if (tex?.userData.ready) jobs.push(tex.userData.ready);
      } });
      await Promise.all(jobs);
    };
    const gl = R.r.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    window.__hangarProbe = { T, R, records, counts, awaitTextures, clearAOMaterials, SSAO, Hangar, getJSON, loadPropMesh,
      man: await loadManifest() };
    return { renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      width: 320, height: 180, ao: R.g.gAO };
  });

  report.sourceCycles = await page.evaluate(() => {
    const { T, R, counts, records, clearAOMaterials, SSAO } = __hangarProbe;
    const scene = new T.Scene(), cam = new T.PerspectiveCamera(45, 16 / 9, .1, 50);
    cam.position.set(0, 0, 5);
    scene.add(new T.HemisphereLight(0xffffff, 0x909090, 1));
    const geo = new T.BoxGeometry(1, 1, 1), cycles = [];
    let texturesDisposedByAO = 0, restores = true, aoOn = true;
    for (let i = 0; i < 10; i++) {
      const tex = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); tex.needsUpdate = true;
      let textureDisposals = 0; tex.addEventListener('dispose', () => textureDisposals++);
      const src = new T.MeshStandardMaterial({ map: tex, alphaTest: .5 });
      const array = Array(6).fill(src), a = new T.Mesh(geo, src), b = new T.Mesh(geo, array);
      b.position.x = 1.5; scene.add(a, b);
      R.render(scene, cam); R.render(scene, cam);
      restores &&= a.material === src && b.material === array;
      aoOn &&= !!R.passes.ao && SSAO.ssaoOn.value === 1;
      const before = counts();
      scene.remove(a, b); src.dispose(); src.dispose();
      texturesDisposedByAO += textureDisposals;
      cycles.push({ cycle: i + 1, before, after: counts() });
      tex.dispose();
    }
    const beforeClear = counts(); clearAOMaterials(); clearAOMaterials();
    const afterClear = counts(); geo.dispose();
    return { cycles, beforeClear, afterClear, restores, aoOn, texturesDisposedByAO,
      allDisposedOnce: [...records.values()].every(r => r.disposals === 1) };
  });
  check('10 AO source-dispose cycles create exactly 10 normal materials and leave zero live',
    report.sourceCycles.aoOn && report.sourceCycles.cycles.every((c, i) =>
      c.before.created === i + 1 && c.before.live === 1 && c.after.live === 0 && c.after.disposed === i + 1), report.sourceCycles.beforeClear);
  check('source disposal detaches textures without disposing shared textures, restores single/array materials and is idempotent',
    report.sourceCycles.restores && report.sourceCycles.allDisposedOnce && report.sourceCycles.texturesDisposedByAO === 0 &&
    report.sourceCycles.beforeClear.retainedMaps === 0 && report.sourceCycles.afterClear.disposed === report.sourceCycles.beforeClear.disposed);

  report.clearLifecycle = await page.evaluate(() => {
    const { T, R, records, counts, clearAOMaterials } = __hangarProbe;
    const scene = new T.Scene(), cam = new T.PerspectiveCamera(45, 16 / 9, .1, 50);
    cam.position.z = 5;
    const src = new T.MeshStandardMaterial(), geo = new T.BoxGeometry(), mesh = new T.Mesh(geo, src);
    scene.add(mesh);
    const start = counts(); R.render(scene, cam);
    const first = [...records.keys()].at(-1);
    clearAOMaterials(); clearAOMaterials();
    const cleared = counts();
    R.render(scene, cam); R.render(scene, cam);
    const recreated = counts(), fresh = [...records.keys()].at(-1) !== first;
    scene.remove(mesh); src.dispose(); src.dispose(); clearAOMaterials(); clearAOMaterials();
    const afterRecreateDispose = counts();
    // Also dispose a still-live source after a clear without any intervening render.
    const other = new T.MeshStandardMaterial(); mesh.material = other; scene.add(mesh);
    R.render(scene, cam); scene.remove(mesh); clearAOMaterials();
    other.dispose(); other.dispose(); clearAOMaterials(); geo.dispose();
    return { start, cleared, recreated, fresh, afterRecreateDispose, final: counts() };
  });
  check('clearAOMaterials can repeat, recreate cached materials and dispose their sources in either order',
    report.clearLifecycle.cleared.live === 0 && report.clearLifecycle.recreated.live === 1 && report.clearLifecycle.fresh &&
    report.clearLifecycle.afterRecreateDispose.live === 0 && report.clearLifecycle.final.live === 0 &&
    report.clearLifecycle.final.doubleDisposed === 0);

  report.normals = await page.evaluate(async () => {
    const { Hangar, R, getJSON, loadPropMesh, awaitTextures, counts } = __hangarProbe;
    const h = new Hangar(R, document.querySelector('#host'));
    __hangarProbe.h = h;
    const libs = await getJSON('lib/libs.json'), L = libs['Buildings v1'];
    const entry = L.groups['Unbroken houses']['Steel tower'], parts = await loadPropMesh(L.dir, entry.mesh, entry.mats);
    const stats = arrays => {
      let vertices = 0, zero = 0, nonFinite = 0;
      for (const a of arrays) for (let i = 0; i < a.length; i += 3) {
        vertices++; if (Math.hypot(a[i], a[i + 1], a[i + 2]) < 1e-6) zero++;
        if (![a[i], a[i + 1], a[i + 2]].every(Number.isFinite)) nonFinite++;
      }
      return { vertices, zero, nonFinite };
    };
    const originals = parts.map(p => p.nrm.slice()), before = stats(originals);
    await h.init('high'); await awaitTextures(h.scene);
    const tower = h.scene.children.find(o => o.userData.prop === 'Steel tower');
    if (!tower) throw new Error('Steel tower is missing from the real hangar layout');
    const meshes = []; tower.traverse(o => { if (o.isMesh) meshes.push(o); });
    const after = stats(meshes.map(m => m.geometry.attributes.normal.array));
    // Classify valid source normals independently using each triangle's face normal.
    let valid = 0, validChanged = 0, changed = 0, sourceChanged = 0;
    const a = new __hangarProbe.T.Vector3(), b = a.clone(), face = a.clone();
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k].pos, n = originals[k], actual = meshes[k].geometry.attributes.normal.array;
      for (let i = 0; i < p.length; i += 9) {
        a.fromArray(p, i + 3).sub(b.fromArray(p, i));
        b.fromArray(p, i + 6).sub(face.fromArray(p, i)); face.crossVectors(a, b).normalize();
        for (let j = i; j < i + 9; j += 3) {
          // propObject's existing applyMatrix4 rotates TO (x,y,z) to game (x,z,-y)
          // and normalizes; compare the repair against that unchanged baseline.
          const len = Math.hypot(n[j], n[j + 1], n[j + 2]) || 1;
          const expected = [n[j] / len, n[j + 2] / len, -n[j + 1] / len];
          const delta = Math.max(...expected.map((value, c) => Math.abs(actual[j + c] - value)));
          if (delta > 1e-6) changed++;
          if (face.x * n[j] + face.y * n[j + 1] + face.z * n[j + 2] > 1e-6) {
            valid++; if (delta > 1e-6) validChanged++;
          }
        }
      }
      for (let i = 0; i < n.length; i++) if (n[i] !== parts[k].nrm[i]) sourceChanged++;
    }
    await awaitTextures(h.scene); h.frame(0);
    return { before, after, valid, validChanged, changed, sourceChanged, ao: counts() };
  });
  check('Steel tower in the real hangar has 12/120 zero source normals and zero invalid normals after build',
    report.normals.before.vertices === 120 && report.normals.before.zero === 12 &&
    report.normals.after.vertices === 120 && report.normals.after.zero === 0 && report.normals.after.nonFinite === 0, report.normals);
  check('hangar repair preserves valid source normals and cached originals',
    report.normals.valid > 0 && report.normals.validChanged === 0 && report.normals.sourceChanged === 0);

  report.tankChanges = [];
  for (let i = 0; i < 10; i++) {
    const cycle = await page.evaluate(async i => {
      const { h, man, counts, records, awaitTextures } = __hangarProbe;
      const oldNormals = new Set([...records].filter(([, r]) => r.disposals === 0).map(([m]) => m));
      await h.setTank(man, { hull: i % 2 ? 'viking' : 'hunter', hullMod: 0, turret: 'smoky', turretMod: 0, paint: 'colormap', skin: null });
      await awaitTextures(h.scene); h.frame(0); h.frame(0);
      return { cycle: i + 1, ...counts(), oldDisposed: [...oldNormals].filter(m => records.get(m).disposals === 1).length };
    }, i);
    report.tankChanges.push(cycle);
  }
  check('ten real tank changes keep a constant AO material count and dispose both old tank materials',
    report.tankChanges.every(c => c.live === report.tankChanges[0].live && c.doubleDisposed === 0) &&
    report.tankChanges.slice(1).every(c => c.oldDisposed === 2), report.tankChanges);

  report.rebuilds = [];
  for (let i = 0; i < 3; i++) {
    report.rebuilds.push(await page.evaluate(async i => {
      const { h, counts, awaitTextures } = __hangarProbe;
      await h.init('high'); const afterCleanup = counts();
      await awaitTextures(h.scene); h.frame(0); h.frame(0);
      return { cycle: i + 1, afterCleanup, afterRender: counts() };
    }, i));
  }
  check('real hangar rebuild releases all old normal materials before rendering and stays bounded',
    report.rebuilds.every(c => c.afterCleanup.live === 0 && c.afterRender.live === report.rebuilds[0].afterRender.live &&
      c.afterRender.doubleDisposed === 0), report.rebuilds);
  report.final = await page.evaluate(() => {
    const { h, counts, clearAOMaterials, R } = __hangarProbe;
    h.dispose(); h.dispose(); const afterHangarDispose = counts();
    clearAOMaterials(); clearAOMaterials(); const afterClear = counts();
    R._dispose(); R.r.dispose();
    return { afterHangarDispose, afterClear };
  });
  check('Hangar.dispose leaves zero live normal materials without a battle or global clear',
    report.final.afterHangarDispose.live === 0 && report.final.afterHangarDispose.doubleDisposed === 0 &&
    report.final.afterHangarDispose.retainedMaps === 0, report.final);
} catch (e) { report.errors.push(e.stack || String(e)); console.error(e); }
finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
check('no console.error or pageerror', report.consoleErrors.length === 0 && report.pageErrors.length === 0,
  { consoleErrors: report.consoleErrors, pageErrors: report.pageErrors });
// Chrome emits this performance diagnostic for SwiftShader readbacks. Retain it
// in the report while still failing on any application or other driver warning.
report.driverWarnings = report.warnings.filter(w => w.includes('GL Driver Message (OpenGL, Performance, GL_CLOSE_PATH_NV, High): GPU stall due to ReadPixels'));
check('no application warnings (driver readback warnings recorded)', report.warnings.length === report.driverWarnings.length, report.warnings);
report.ok = report.errors.length === 0 && report.checks.length >= 10 && report.checks.every(c => c.pass);
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
for (const c of report.checks) console.log(`${c.pass ? 'PASS' : 'FAIL'} ${c.name}`);
console.log('AO source cycles:', JSON.stringify(report.sourceCycles?.beforeClear));
console.log('Steel tower:', JSON.stringify({ before: report.normals?.before, after: report.normals?.after }));
console.log('Report:', path.join(out, 'report.json'), 'ok=', report.ok);
if (!report.ok) process.exitCode = 1;
