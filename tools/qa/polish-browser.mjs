// T-058: fixed-camera visual/integration acceptance. One page; no native pointer/input.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness } from './browserHarness.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const baseline = process.argv.includes('--baseline'), tag = baseline ? 'before' : 'after';
const out = path.join(root, 'qa/out/t058'); fs.mkdirSync(out, { recursive: true });
const report = { tag, errors: [], missing: [], checks: [], shots: [], metrics: {} };
const check = (name, pass, detail) => { report.checks.push({ name, pass: !!pass, detail }); console.log(pass ? 'PASS' : 'FAIL', name, detail ?? ''); };
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const changed = new Set(execFileSync('git', ['diff', '--name-only', 'e00d4a6', '--', 'game'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/));
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\//, '') || 'index.html';
  if (tail === 'favicon.ico') { res.writeHead(204); res.end(); return; }
  const rel = 'game/' + tail, file = path.resolve(root, rel);
  if (!file.startsWith(path.join(root, 'game') + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  if (baseline && changed.has(rel) && /\.(js|css|json)$/.test(rel)) res.end(execFileSync('git', ['show', `e00d4a6:${rel}`], { cwd: root }));
  else fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
await installBrowserHarness(context);
await context.addInitScript(baseline => {
  let seed = 1; Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  localStorage.setItem('tanki2011.dataVersion', 't058');
  localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'high', gLit: true, gScale: 1, gMSAA: 4,
    gPostAA: 'off', gAniso: 16, gMipBias: 0, gTexUp: 0,
    // Historical --baseline shots keep their fixture. The working tree reads its real shadow defaults.
    ...(baseline ? { gShadows: 2048, gShadowDist: 80, gShadowSoft: 'hard' } : {}),
    gAO: 'gtao', gAOStrength: .5, gBloom: false, gSharpen: 0, gVignette: 0, gEnv: true,
    gFog: 'off', gDynLights: true, gTankStyle: 'modern', gPBR: 'full', gDetail: 0,
    gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1, gFpsLimit: 10, music: false, volume: 0 }));
  localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Проверка', rank: 12, xp: 0, created: 1,
    equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
    stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
}, baseline);
const page = await context.newPage();
page.on('pageerror', e => report.errors.push(e.stack));
page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
page.on('response', r => { if (r.status() >= 400) report.missing.push(r.url() + ': ' + r.status()); });
page.on('requestfailed', r => report.errors.push(r.url() + ': ' + r.failure()?.errorText));
try {
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.man && __app.play, null, { timeout: 45000 });
  check('pointer lock replaced before application load', await page.evaluate(() =>
    !Object.getOwnPropertyDescriptor(Element.prototype, 'requestPointerLock').writable));
  const scroll = await page.evaluate(async () => {
    __app.manual = true; const { closeTopWindow } = await import('./js/ui/windows.js'); while (closeTopWindow()) {}
    __app.goPlay(); const p = __app.play; p.todOpen = true; p.renderPanel();
    const details = p.panel.querySelector('details.tod'); details.open = true;
    const scrollParent=p.panel.querySelector('.opts');
    scrollParent.scrollTop = scrollParent.scrollHeight; const before = scrollParent.scrollTop;
    const slider = details.querySelector('input[type=range]'); slider.value = +slider.value + +slider.step;
    slider.dispatchEvent(new Event('input', { bubbles: true })); slider.dispatchEvent(new Event('change', { bubbles: true }));
    return { before, after: scrollParent.scrollTop, sameSlider: slider.isConnected, class:scrollParent.className };
  });
  if (!baseline) check('battle light slider preserves scroll and its DOM element', scroll.before > 0 && scroll.before === scroll.after && scroll.sameSlider, scroll);
  await page.evaluate(async () => {
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0,
      tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
    __app.manual = true;
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  report.metrics = await page.evaluate(async () => {
    const a = __app, b = a.battle, p = b.player, V = p.curPos.constructor;
    p.spawn(new V(-17.5, 9, -17.5), 0); p.activate(); p.setOpacity(1);
    for (let i = 0; i < 180; i++) { p.physicsStep(1/60); b.physics.step(1/60); p.postStep(); }
    p.update(0,1); b.fx.clear(); b.tcam.mode = 'fixed';
    const target=new V(-17.5,10,-17.5), offsets=[[6,4,7],[-6,4,7],[6,4,-7],[-6,4,-7]];
    const camera=offsets.map(o=>target.clone().add(new V(...o))).find(c=>b.physics.visible(target,c));
    if(!camera)throw new Error('Fixed tank camera is obstructed');
    b.tcam.free.pos.copy(camera); b.tcam.focus.copy(target); b.updateCamera(1/60);
    b.cam.position.copy(camera); b.cam.lookAt(target); b.cam.updateMatrixWorld();
    a.hud.root.style.visibility='hidden';
    const r = a.R.r; r.info.autoReset = false; r.info.reset(); a.R.render(b.scene, b.cam);
    const T = await import('three');
    const first = { calls: r.info.render.calls, triangles: r.info.render.triangles, geometries: r.info.memory.geometries,
      textures: r.info.memory.textures, programs: r.info.programs.length, shadowWidth: b.shadowExtent*2,
      shadowSize: b.sun.shadow.map?.width, texel: b.shadowExtent*2/b.sun.shadow.mapSize.x,
      shadowMode: a.R.g.gShadowSoft, shadowFilter: ['PCFSoftShadowMap', 'PCFShadowMap'].find(name => r.shadowMap.type === T[name]),
      shadowBias: b.sun.shadow.bias, normalBias: b.sun.shadow.normalBias };
    r.info.reset(); const gl = r.getContext(), original = gl.bufferSubData; let bytes = 0, uploads = 0;
    gl.bufferSubData = function(...args) { uploads++; bytes += args[2]?.byteLength || 0; return original.apply(this,args); };
    for (let i = 0; i < 5; i++) { b.fx.update(1/60); a.R.render(b.scene,b.cam); }
    gl.bufferSubData = original; r.info.autoReset = true;
    return { ...first, idleUploadCalls: uploads, idleUploadBytes: bytes, renderer: a.gpuName,
      tankPosition: p.curPos.toArray(), camera: b.cam.position.toArray(), shadowCamera: [b.sun.shadow.camera.near,b.sun.shadow.camera.far] };
  });
  if (!baseline) {
    const m = report.metrics;
    check('battle default: soft PCFSoft, 2048 over 60 m, tuned depth and bias', m.shadowMode === 'soft' &&
      m.shadowFilter === 'PCFSoftShadowMap' && m.shadowSize === 2048 && m.shadowWidth === 60 &&
      m.shadowCamera[0] === 100 && m.shadowCamera[1] === 500 && m.shadowBias === -.00004 && m.normalBias === .008);
  }
  await page.screenshot({ path: path.join(out, `tank-shadow-${tag}.png`) }); report.shots.push(`tank-shadow-${tag}.png`);
  await page.evaluate(async () => {
    const T=await import('three'), b=__app.battle;
    b.map.group.visible=false;
    const floor=new T.Mesh(new T.PlaneGeometry(100,100),new T.MeshStandardMaterial({color:0x909090,roughness:1}));
    floor.rotation.x=-Math.PI/2; floor.position.set(-17.5,9,-17.5); floor.receiveShadow=true;
    b.scene.add(floor); window.__qaFloor=floor;
    b.sun.target.position.set(-17.5,9,-17.5); b.sun.position.copy(b.sun.target.position).add(new T.Vector3(180,220,120));
    b.scene.environment=null; b.hemi.intensity=.3;
    b.cam.position.set(-24,14,-10); b.cam.lookAt(-17.5,9.5,-17.5); b.cam.updateMatrixWorld();
    __app.R.render(b.scene,b.cam);
  });
  await page.screenshot({ path: path.join(out, `shadow-stage-${tag}.png`) }); report.shots.push(`shadow-stage-${tag}.png`);
  report.alphaDiagnostics=await page.evaluate(async () => {
    const b = __app.battle; b.map.group.visible=true; b.scene.remove(__qaFloor);
    __qaFloor.geometry.dispose();__qaFloor.material.dispose();delete window.__qaFloor;
    b.scene.environment=b.skyBox?.envRT?.texture||null; b.hemi.intensity=b.light.hemiEnv;
    b.sun.position.copy(b.sun.target.position).addScaledVector(b.sunDir,300);
    b.cam.position.set(4,14,-9); b.cam.lookAt(2.5,11,-17.5); b.cam.updateMatrixWorld();
    __app.R.render(b.scene,b.cam);
    const T=await import('three'),ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(.095,.218),b.cam);const h=ray.intersectObject(b.map.group,true)[0];
    return h?{mesh:h.object.name,point:h.point.toArray(),normal:h.face.normal.toArray(),material:{type:h.object.material.type,
      color:h.object.material.color.toArray(),defines:h.object.material.defines,map:h.object.material.map?.image?.src,
      side:h.object.material.side,shadow:b.sun.castShadow,intensity:b.sun.intensity}}:null;
  });
  await page.screenshot({ path: path.join(out, `alpha-props-${tag}.png`) }); report.shots.push(`alpha-props-${tag}.png`);
  if(!baseline){
    const modes = await page.evaluate(async () => {
      const T = await import('three'), a = __app, b = a.battle, shadow = b.sun.shadow, map = shadow.map;
      const select = mode => {
        a.settings.setGfx('gShadowSoft', mode); a.R.render(b.scene, b.cam);
        return { type: a.R.r.shadowMap.type, radius: shadow.radius, reusedMap: shadow.map === map };
      };
      const hard = select('hard'), soft = select('soft');
      return { hardPCF: hard.type === T.PCFShadowMap, softPCFSoft: soft.type === T.PCFSoftShadowMap,
        hardRadius: hard.radius, sameMap: hard.reusedMap && soft.reusedMap };
    });
    check('live hard/soft switch uses PCF r=1 / PCFSoft on the same map',
      modes.hardPCF && modes.softPCFSoft && modes.hardRadius === 1 && modes.sameMap, modes);
    await page.evaluate(()=>{__app.settings.setGfx('gAO','off');__app.R.render(__app.battle.scene,__app.battle.cam);});
    await page.screenshot({path:path.join(out,'alpha-noAO.png')});
    await page.evaluate(()=>{__app.settings.setGfx('gShadows',0);__app.R.render(__app.battle.scene,__app.battle.cam);});
    await page.screenshot({path:path.join(out,'alpha-noShadow.png')});
  }
  if (!baseline) {
    const impacts = await page.evaluate(() => {
      const b=__app.battle, V=b.player.curPos.constructor, point=new V(-17.5,10,-17.5), normal=new V(0,1,0), weaponLike={fxMod:0};
      const before=b.fx.decals.length;
      b.impact(point,normal,'smoky',weaponLike,true); const tank=b.fx.decals.length;
      b.impact(point,normal,'smoky',weaponLike,false); const surface=b.fx.decals.length;
      b.fx.clear(); return {before,tank,surface};
    });
    check('tank impacts leave no decal while surface impacts do',impacts.tank===impacts.before && impacts.surface===impacts.before+1,impacts);
    const pickup = await page.evaluate(() => {
      const b=__app.battle, V=b.player.curPos.constructor, n=b.fx.extra.length;
      b.bonuses.pickupVisual('armorup',new V(-17.5,9,-10)); const mesh=b.scene.children.at(-1), y=mesh.position.y;
      b.fx.update(1.1); const mid={rise:mesh.position.y-y,opacity:mesh.material.opacity,rotation:mesh.rotation.y};
      b.fx.update(1.2); return {mid,removed:!mesh.parent,extra:b.fx.extra.length-n};
    });
    check('picked box rises, rotates, fades and releases its material',pickup.mid.rise>3 && pickup.mid.rise<6 && pickup.mid.opacity>0 && pickup.mid.opacity<1 && pickup.mid.rotation>0 && pickup.removed && pickup.extra===0,pickup);
    const configure = await page.evaluate(() => {
      const R=__app.R, previous=R.composer; __app.settings.setGfx('gDynLights',false); R.render(__app.battle.scene,__app.battle.cam);
      return {sameComposer:previous===R.composer,lights:__app.battle.fx.lights.every(l=>l.intensity===0)};
    });
    check('changing dynamic lights reuses postprocessing and extinguishes lights',configure.sameComposer&&configure.lights,configure);
  }
  check('no console errors or failed assets',!report.errors.length&&!report.missing.length,{errors:report.errors,missing:report.missing});
} catch(error) { report.errors.push(error.stack); console.error(error); }
finally {
  report.ok=report.checks.every(c=>c.pass)&&!report.errors.length&&!report.missing.length;
  fs.writeFileSync(path.join(out,`browser-${tag}.json`),JSON.stringify(report,null,2));
  await browser.close(); await new Promise(resolve=>server.close(resolve));
}
console.log(JSON.stringify(report,null,2)); if(!report.ok)process.exitCode=1;
