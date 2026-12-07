// Isolated T-058 shadow bench. Runtime scene changes only; no application edits.
// Usage: node tools/qa/shadow-probe.mjs [--quick]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installBrowserHarness } from './browserHarness.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(process.env.TO2011_QA_DEPS || path.join(root, '../to2011-agent'), 'package.json'));
const { chromium } = require('playwright-core');
const out = path.join(root, 'qa/out/t058');
fs.mkdirSync(out, { recursive: true });
const report = { version: 1, errors: [], variants: [], screenshots: {}, limitations: [
  'One stationary Viking M3 / Smoky M3, one view, flat receiver and one sun direction; no moving camera, terrain, foliage or other hulls.',
  'sRGB luminance metrics are image-space proxies, not physical penumbra measurements. Edge regularity excludes the best-fit straight slope.',
  'Acne counts sharp, shadow-induced dark runs on geometrically sun-facing hull pixels; real occlusion by the turret may also contribute.',
  'Contact samples the first two visible ground pixels below low hull geometry; subpixel world gaps cannot be ruled out at 800x450.',
  'AO disabled to isolate shadow-map defects. No real-GPU performance or temporal-shimmer measurement; SwiftShader timings are not FPS evidence.',
  'PCF and PCFSoft may have different shader sampling cost even with the same 2048 map and draw counts.',
] };
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const game = path.join(root, 'game');
const server = http.createServer((req, res) => {
  const tail = decodeURIComponent(new URL(req.url, 'http://local').pathname).slice(1) || 'index.html';
  const file = path.resolve(game, tail);
  if (!file.startsWith(game + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXE || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 800, height: 450 }, deviceScaleFactor: 1 });
  await installBrowserHarness(context);
  await context.addInitScript(() => {
    let seed = 1;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    localStorage.setItem('tanki2011.dataVersion', 't058');
    localStorage.setItem('tanki2011.settings.v3', JSON.stringify({ gPreset: 'high', gLit: true, gScale: 1,
      // Leave shadows unset: the baseline must exercise the game's high defaults.
      gMSAA: 4, gPostAA: 'off', gAniso: 16, gMipBias: 0, gTexUp: 0,
      gAO: 'off', gBloom: false, gSharpen: 0, gVignette: 0, gEnv: true,
      gFog: 'off', gDynLights: false, gTankStyle: 'modern', gPBR: 'full', gDetail: 0,
      gTone: 'off', gExposure: 1, gSaturation: 1, gContrast: 1, gFpsLimit: 10, music: false, volume: 0 }));
    localStorage.setItem('tanki2011.profile.v3', JSON.stringify({ name: 'Shadow probe', rank: 12, xp: 0, created: 1,
      equip: { hull: 'viking', hullMod: 3, turret: 'smoky', turretMod: 3, paint: 'colormap', skin: null },
      stats: { battles: 0, wins: 0, kills: 0, deaths: 0, playTime: 0, best: 0 } }));
  });
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.stack));
  page.on('console', m => { if (m.type() === 'error') report.errors.push(m.text()); });
  page.on('requestfailed', req => report.errors.push(`${req.url()}: ${req.failure()?.errorText}`));
  page.on('response', res => { if (res.status() >= 400) report.errors.push(`${res.status()} ${res.url()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.__app?.man && __app.play, null, { timeout: 45000 });
  await page.evaluate(async () => {
    __app.manual = true;
    const { closeTopWindow } = await import('./js/ui/windows.js');
    while (closeTopWindow()) {}
    await __app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, timeLimit: 0,
      tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
  });
  await page.waitForFunction(() => __app.battle?.state === 'play', null, { timeout: 60000 });
  report.stage = await page.evaluate(async () => {
    const T = await import('three'), a = __app, b = a.battle, p = b.player, R = a.R, r = R.r;
    a.manual = true;
    // Explicitly override automatic software-GPU render scaling.
    R.configure(R.g, 1);
    p.spawn(new T.Vector3(0, 0, 0), 0); p.activate(); p.setOpacity(1);
    p.root.quaternion.identity();
    p.hullMesh.geometry.computeBoundingBox();
    const bb = p.hullMesh.geometry.boundingBox;
    p.root.position.set(0, -bb.min.y, 0);
    p.prevPos.copy(p.root.position); p.curPos.copy(p.root.position);
    b.fx.clear();
    // Hide every unrelated scene object, retaining the tank and the two lights.
    for (const child of b.scene.children) if (![p.root, b.sun, b.sun.target, b.hemi].includes(child)) child.visible = false;
    b.map.group.visible = false;
    const floor = new T.Mesh(new T.PlaneGeometry(100, 100), new T.MeshStandardMaterial({ color: 0x909090, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; b.scene.add(floor);
    b.scene.environment = null; b.scene.fog = null; b.scene.background = new T.Color(0x7a8290);
    b.hemi.intensity = .3;
    b.sun.target.position.set(0, 0, 0); b.sun.position.set(180, 220, 120);
    b.sunDir.copy(b.sun.position).normalize();
    b.cam.position.set(-6.5, 4.2, 7.5); b.cam.lookAt(-.45, .6, -.3);
    b.cam.fov = 38; b.cam.aspect = 800 / 450; b.cam.updateProjectionMatrix(); b.cam.updateMatrixWorld();
    a.hud.root.style.visibility = 'hidden';
    b.scene.updateMatrixWorld(true);
    const W = 800, H = 450, gl = r.getContext();
    const mean = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
    const quantile = (xs, q) => xs.length ? xs.slice().sort((x, y) => x - y)[Math.floor(q * (xs.length - 1))] : null;
    const project = v => { const q = v.clone().project(b.cam); return { x: (q.x + 1) * W / 2, y: (1 - q.y) * H / 2 }; };
    r.info.autoReset = false;
    const capture = () => {
      r.info.reset();
      R.render(b.scene, b.cam);
      if (gl.drawingBufferWidth !== W || gl.drawingBufferHeight !== H) throw new Error(`Unexpected render size ${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`);
      const bytes = new Uint8Array(W * H * 4), lum = new Float32Array(W * H);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = ((H - y - 1) * W + x) * 4;
        lum[y * W + x] = .2126 * bytes[i] + .7152 * bytes[i + 1] + .0722 * bytes[i + 2];
      }
      return lum;
    };
    const apply = cfg => {
      const shadow = b.sun.shadow, type = T[cfg.type], changed = r.shadowMap.type !== type;
      r.shadowMap.type = type; r.shadowMap.enabled = true;
      b.shadowExtent = cfg.extent / 2;
      shadow.mapSize.set(2048, 2048); shadow.map?.dispose(); shadow.map = null;
      shadow.camera = new T.OrthographicCamera(-cfg.extent / 2, cfg.extent / 2, cfg.extent / 2, -cfg.extent / 2, 100, 500);
      shadow.camera.updateProjectionMatrix();
      shadow.bias = cfg.bias; shadow.normalBias = cfg.normalBias; shadow.radius = cfg.radius;
      shadow.needsUpdate = true;
      if (changed) b.scene.traverse(o => { for (const m of [].concat(o.material || [])) m.needsUpdate = true; });
    };
    const shadow = b.sun.shadow, camera = shadow.camera;
    const current = { id: 'current', extent: camera.right - camera.left,
      type: ['PCFSoftShadowMap', 'PCFShadowMap'].find(name => T[name] === r.shadowMap.type),
      bias: shadow.bias, normalBias: shadow.normalBias, radius: shadow.radius };
    if (!r.shadowMap.enabled || !b.sun.castShadow || shadow.mapSize.x !== 2048 || shadow.mapSize.y !== 2048 ||
        camera.near !== 100 || camera.far !== 500 || R.g.gShadowSoft !== 'soft' || current.extent !== 60 || current.type !== 'PCFSoftShadowMap') {
      throw new Error(`Unexpected production default: ${JSON.stringify(current)}, size=${shadow.mapSize.toArray()}, depth=${camera.near}/${camera.far}`);
    }
    b.sun.castShadow = false;
    const reference = capture();
    b.sun.castShadow = true;
    const baseline = capture();
    // Geometry-based, configuration-independent pixel masks. Cast only inside the tank's projected bounds.
    const ray = new T.Raycaster(), ndc = new T.Vector2();
    const allVertices = [], shadowVertices = [];
    p.root.traverse(o => {
      if (!o.isMesh || !o.visible) return;
      const pos = o.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const v = new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        allVertices.push(project(v));
        v.x -= v.y * 180 / 220; v.z -= v.y * 120 / 220; v.y = .001;
        shadowVertices.push(project(v));
      }
    });
    const bounds = { x0: Math.max(1, Math.floor(Math.min(...allVertices.map(v => v.x))) - 2),
      x1: Math.min(W - 2, Math.ceil(Math.max(...allVertices.map(v => v.x))) + 2),
      y0: Math.max(1, Math.floor(Math.min(...allVertices.map(v => v.y))) - 2),
      y1: Math.min(H - 3, Math.ceil(Math.max(...allVertices.map(v => v.y))) + 2) };
    const hull = [], dark = [], lit = [], ground = new Uint8Array(W * H), lowBottom = new Map();
    const sunDir = b.sunDir, normalMatrix = new T.Matrix3().getNormalMatrix(p.hullMesh.matrixWorld);
    const masks = new Uint8Array(W * H), flatFace = new Int32Array(W * H).fill(-1);
    for (let y = bounds.y0; y <= bounds.y1; y++) for (let x = bounds.x0; x <= bounds.x1; x++) {
      ndc.set((x + .5) / W * 2 - 1, 1 - (y + .5) / H * 2); ray.setFromCamera(ndc, b.cam);
      const hit = ray.intersectObjects([p.hullMesh, p.turretMesh], false)[0], i = y * W + x;
      if (!hit) { ground[i] = 1; continue; }
      masks[i] = 1;
      if (hit.object !== p.hullMesh) continue;
      hull.push(i);
      const n = hit.face.normal.clone().applyNormalMatrix(normalMatrix), dot = n.dot(sunDir);
      if (dot < -.15 && Math.abs(n.y) < .65) dark.push(i);
      if (dot > .3 && reference[i] > 35) { lit.push(i); flatFace[i] = hit.faceIndex; }
      if (hit.point.y < .16) lowBottom.set(x, Math.max(y, lowBottom.get(x) ?? 0));
    }
    // Also label ground outside the projected tank bounding box.
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < bounds.x0 || x > bounds.x1 || y < bounds.y0 || y > bounds.y1) ground[y * W + x] = 1;
    const contact = [];
    for (const [x, bottom] of lowBottom) for (let dy = 1; dy <= 2; dy++) {
      const i = (bottom + dy) * W + x;
      if (ground[i] && reference[i] > 35) contact.push(i);
    }
    const cross = (o, a, c) => (a.x - o.x) * (c.y - o.y) - (a.y - o.y) * (c.x - o.x);
    const points = shadowVertices.sort((a, c) => a.x - c.x || a.y - c.y);
    const lower = [], upper = [];
    for (const v of points) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), v) <= 0) lower.pop(); lower.push(v); }
    for (const v of points.slice().reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), v) <= 0) upper.pop(); upper.push(v); }
    const polygon = lower.slice(0, -1).concat(upper.slice(0, -1));
    const bilinear = (image, x, y) => {
      // Projected pixel positions correspond to pixel centers, rather than top-left corners.
      x -= .5; y -= .5;
      const ix = Math.floor(x), iy = Math.floor(y), u = x - ix, v = y - iy;
      if (ix < 0 || iy < 0 || ix >= W - 1 || iy >= H - 1) return NaN;
      return image[iy * W + ix] * (1 - u) * (1 - v) + image[iy * W + ix + 1] * u * (1 - v)
        + image[(iy + 1) * W + ix] * (1 - u) * v + image[(iy + 1) * W + ix + 1] * u * v;
    };
    const floorShadow = quantile(Array.from(baseline, (v, i) => ground[i] && reference[i] > 35 ? v / reference[i] : 1), .01);
    const darkness = (image, x, y) => Math.max(0, Math.min(1, (1 - bilinear(image, x, y) / bilinear(reference, x, y)) / (1 - floorShadow)));
    const profile = (image, edge, t) => {
      const x = edge.a.x + edge.dx * t, y = edge.a.y + edge.dy * t;
      const samples = [];
      for (let d = -24; d <= 24; d += .25) {
        const px = x + edge.nx * d, py = y + edge.ny * d, ix = Math.floor(px), iy = Math.floor(py);
        // Keep wide filters measurable, while ignoring an occasional tank pixel far inside the shadow.
        const valid = ix >= 0 && ix < W && iy >= 0 && iy < H && ground[iy * W + ix] && !masks[iy * W + ix];
        samples.push({ d, v: valid ? darkness(image, px, py) : NaN });
      }
      // Normal points outside the convex polygon; darkness decreases towards positive d.
      const inside = samples.filter(s => s.d < -10 && Number.isFinite(s.v));
      const outside = samples.filter(s => s.d > 10 && Number.isFinite(s.v));
      if (inside.length < 8 || outside.length < 8 || mean(inside.map(s => s.v)) < .8 || mean(outside.map(s => s.v)) > .2) return null;
      const crossing = level => {
        const candidates = [];
        for (let i = 1; i < samples.length; i++) if (samples[i - 1].v >= level && samples[i].v < level) {
          const a = samples[i - 1], c = samples[i]; candidates.push(a.d + (level - a.v) / (c.v - a.v) * .25);
        }
        return candidates.sort((a, c) => Math.abs(a) - Math.abs(c))[0];
      };
      const d10 = crossing(.1), d50 = crossing(.5), d90 = crossing(.9);
      return [d10, d50, d90].every(Number.isFinite) && d10 > d50 && d50 > d90 ? { t, d50, width: d10 - d90 } : null;
    };
    const candidates = [];
    for (let j = 0; j < polygon.length; j++) {
      const a = polygon[j], c = polygon[(j + 1) % polygon.length], dx = c.x - a.x, dy = c.y - a.y, len = Math.hypot(dx, dy);
      if (len < 30) continue;
      const edge = { a, c, dx, dy, len, nx: dy / len, ny: -dx / len };
      const valid = [];
      for (let k = Math.ceil(len * .1); k < len * .9; k++) { const s = profile(baseline, edge, k / len); if (s) valid.push(s); }
      candidates.push({ ...edge, samples: valid.length, ts: valid.map(s => s.t) });
    }
    candidates.sort((a, c) => c.samples - a.samples);
    const edge = candidates[0];
    if (!edge || edge.samples < 15 || hull.length < 100 || dark.length < 30 || contact.length < 8) throw new Error(`Insufficient masks: ${JSON.stringify({ candidates, hull: hull.length, dark: dark.length, contact: contact.length })}`);
    const measure = image => {
      const profiles = edge.ts.map(t => profile(image, edge, t)).filter(Boolean);
      const xs = profiles.map(s => s.t * edge.len), ys = profiles.map(s => s.d50), mx = mean(xs), my = mean(ys);
      const denom = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
      const slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / denom;
      const residuals = ys.map((y, i) => y - my - slope * (xs[i] - mx));
      let steps = 0, previousSign = 0;
      for (let i = 1; i < residuals.length; i++) {
        const d = residuals[i] - residuals[i - 1];
        if (Math.abs(d) < .025) continue;
        const sign = Math.sign(d); if (previousSign && previousSign !== sign) steps++; previousSign = sign;
      }
      // Count sharp, narrow dark runs in rows on sun-facing geometry. Compare with no-shadow reference to remove paint texture.
      let acne = 0, acnePixels = 0;
      for (let y = bounds.y0; y <= bounds.y1; y += 2) {
        let run = 0, start = 0;
        for (let x = bounds.x0; x <= bounds.x1 + 1; x++) {
          const i = y * W + x, isDark = flatFace[i] >= 0 && image[i] / reference[i] < .68;
          if (isDark) { if (!run) start = x; run++; }
          else if (run) {
            const left = y * W + start - 1, right = i;
            if (run <= 10 && flatFace[left] >= 0 && flatFace[right] >= 0 && image[left] / reference[left] > .83 && image[right] / reference[right] > .83) { acne++; acnePixels += run; }
            run = 0;
          }
        }
      }
      const contactRatios = contact.map(i => image[i] / reference[i]);
      return { edgePx: mean(profiles.map(s => s.width)), edgeP90: quantile(profiles.map(s => s.width), .9), edgeSamples: profiles.length,
        regularityPx: residuals.length ? Math.sqrt(mean(residuals.map(x => x * x))) : null, alternatingSteps: steps,
        boundaryOffsetPx: my, contactLuma: mean(contact.map(i => image[i])), contactRatio: mean(contactRatios),
        contactBrightPct: contactRatios.filter(v => v > .8).length / contactRatios.length * 100,
        darkSideLuma: mean(dark.map(i => image[i])), darkSideRatio: mean(dark.map(i => image[i])) / mean(dark.map(i => reference[i])),
        litSideLuma: mean(lit.map(i => image[i])), acneRuns: acne, acnePixels,
        hullBlackPct: hull.filter(i => image[i] < 12).length / hull.length * 100,
        shadowIntroducedBlackPct: hull.filter(i => image[i] < 12 && reference[i] >= 12).length / hull.length * 100,
        hullLuma: mean(hull.map(i => image[i])) };
    };
    const stats = () => ({ calls: r.info.render.calls, triangles: r.info.render.triangles, textures: r.info.memory.textures,
      shadowSize: b.sun.shadow.map ? [b.sun.shadow.map.width, b.sun.shadow.map.height] : null,
      shadowLightCount: b.scene.children.filter(o => o.isLight && o.castShadow && o.visible).length });
    window.__shadowProbe = { apply, capture, measure, stats, current, baseline, reference };
    return { resolution: [W, H], renderer: a.gpuName, threeRevision: T.REVISION, settings: R.g, seed: 1,
      camera: b.cam.position.toArray(), cameraTarget: [-.45, .6, -.3], tankPosition: p.root.position.toArray(), hullBounds: [bb.min.toArray(), bb.max.toArray()],
      sunPosition: b.sun.position.toArray(), sunIntensity: b.sun.intensity, shadowIntensity: b.sun.shadow.intensity,
      hemiIntensity: b.hemi.intensity, environment: null, nearFar: [camera.near, camera.far], floorShadowRatio: floorShadow,
      maskCounts: { hull: hull.length, darkSide: dark.length, litSide: lit.length, contact: contact.length },
      edge, candidates: candidates.map(({ ts, ...rest }) => rest), current,
      baselineMetrics: measure(baseline), noShadowMetrics: measure(reference), stats: stats() };
  });
  console.log('STAGE', JSON.stringify({ resolution: report.stage.resolution, renderer: report.stage.renderer,
    maskCounts: report.stage.maskCounts, baselineMetrics: report.stage.baselineMetrics, noShadowMetrics: report.stage.noShadowMetrics }));
  const current = report.stage.current;
  const previous = { id: 'previous80', extent: 80, type: 'PCFSoftShadowMap', bias: -.00004, normalBias: 80 / 2048 * .35, radius: 1 };
  const configs = [current, previous];
  const quick = process.argv.includes('--quick');
  for (const extent of [80, 60, 100]) for (const type of ['PCFSoftShadowMap', 'PCFShadowMap'])
    for (const bias of quick ? [-.00004] : [-.00004, -.0001, -.00015])
      for (const normalBias of quick ? [.008, .025] : [.008, .015, .025, .04])
        for (const radius of type === 'PCFSoftShadowMap' ? [1] : [1, 2, 3]) {
          if (extent === current.extent && type === current.type && bias === current.bias && normalBias === current.normalBias && radius === current.radius) continue;
          configs.push({ id: `e${extent}-${type === 'PCFShadowMap' ? 'pcf' : 'soft'}-b${bias}-n${normalBias}-r${radius}`, extent, type, bias, normalBias, radius });
        }
  report.coverage = { quick, measuredVariants: configs.length, equivalentSoftRadiusValues: [1, 2, 3],
    note: 'PCFSoft ignores radius; its radii 2 and 3 are represented by radius 1. current is read from battle setup; previous80 is the historical comparison.' };
  for (let i = 0; i < configs.length; i++) {
    const cfg = configs[i];
    const result = await page.evaluate(cfg => {
      const q = __shadowProbe; q.apply(cfg); const image = q.capture();
      return { ...cfg, ...q.measure(image), render: q.stats() };
    }, cfg);
    // Separate measurable shadow improvements from absolute body-lighting acceptance.
    result.eligible = result.edgeSamples >= report.stage.edge.samples * .8 && result.contactBrightPct <= 5;
    result.bodyAcceptable = result.hullBlackPct <= 1 && result.darkSideLuma > 20;
    result.score = result.edgeSamples < 15 ? 1e6 : result.regularityPx * 10 + Math.abs(result.edgePx - 1.5) * .2 + result.acneRuns * .05
      + result.contactBrightPct * .2 + result.shadowIntroducedBlackPct + Math.abs(result.boundaryOffsetPx) * .05;
    report.variants.push(result);
    if (i % 8 === 0 || i === configs.length - 1) console.log(`VARIANT ${i + 1}/${configs.length}`, JSON.stringify(result));
    // Partial results survive an interrupted long software-rendering run.
    fs.writeFileSync(path.join(out, 'shadow-probe.json'), JSON.stringify(report, null, 2));
  }
  const ranked = report.variants.slice().sort((a, b) => (Number(b.eligible) - Number(a.eligible)) || a.score - b.score);
  report.bestQuality = ranked[0];
  // Keep the production filtering shader for the recommendation: same passes, map and sample budget.
  report.best = ranked.find(v => v.eligible && v.type === current.type) || ranked[0];
  [report.current, report.previous80] = report.variants; report.worst = ranked.at(-1);
  const hard = report.variants.find(v => v.extent === current.extent && v.type === 'PCFShadowMap' && v.bias === current.bias && v.normalBias === current.normalBias && v.radius === 1);
  const soft = report.current;
  report.edgeModes = { hard: hard?.id, soft: soft.id, hardNarrower: hard?.edgePx < soft.edgePx,
    softSmoother: soft.regularityPx < hard?.regularityPx, bothEligible: soft.eligible && !!hard?.eligible,
    sameBudget: [soft, hard].every(v => v?.render.shadowLightCount === 1 && v.render.shadowSize?.join('x') === '2048x2048' && v.render.calls === soft.render.calls) };
  report.performance = { realGpuTested: false, timingClaim: null, shadowMapCount: 1, shadowMapSize: [2048, 2048],
    shaderTextureCompareCalls: { PCFSoftShadowMap: 16, PCFShadowMap: 17 },
    recommendationUsesCurrentFilter: report.best.type === current.type,
    note: 'Counts inspected in the bundled Three r180 shadowmap_pars_fragment, not measured GPU timings. Same filtering shader and map avoids increasing its static budget; real frame-time equivalence remains unverified.' };
  for (const [label, cfg] of Object.entries({ best: report.best, current: report.current, worst: report.worst })) {
    const data = await page.evaluate(cfg => { __shadowProbe.apply(cfg); __shadowProbe.capture(); return __app.R.r.domElement.toDataURL('image/png'); }, cfg);
    const name = `shadow-probe-${label}.png`;
    fs.writeFileSync(path.join(out, name), Buffer.from(data.split(',')[1], 'base64')); report.screenshots[label] = name;
  }
  report.ranking = 'Eligible first: >=80% common edge profiles and <=5% bright contact pixels. Score = 10*edge residual RMS + .2*abs(width-1.5) + .05*acneRuns + .2*brightContactPct + shadowIntroducedBlackPct + .05*abs(boundaryOffset). Missing edge gets 1e6. bestQuality is the overall score winner; best is the best eligible configuration using the current filtering shader. Body acceptance is reported separately (<=1% hull <12/255, dark side >20/255).';
  report.fullVisualAcceptance = report.best.eligible && report.best.bodyAcceptable;
  report.recommendation = { config: { extent: report.best.extent, halfExtent: report.best.extent / 2,
    mapSize: 2048, near: 100, far: 500, type: report.best.type, bias: report.best.bias,
    normalBias: report.best.normalBias, radius: report.best.radius },
    comparison: previous.id,
    edgeWidthImprovementPct: (1 - report.best.edgePx / report.previous80.edgePx) * 100,
    regularityImprovementPct: (1 - report.best.regularityPx / report.previous80.regularityPx) * 100,
    fullVisualAcceptance: report.fullVisualAcceptance,
    qualification: 'Best tested edge/contact compromise with unchanged filter and map budget; no configuration meets the black-body criterion in this prescribed lighting. Smaller coverage risks missing distant casters. Contact has isolated bright samples, so a strict zero-gap guarantee is not established.' };
  const representative = [report.current, report.previous80, report.best,
    ...[60, 80, 100].flatMap(extent => ['PCFSoftShadowMap', 'PCFShadowMap'].map(type =>
      report.variants.find(v => v.extent === extent && v.type === type && v.bias === -.00004 && v.normalBias === .008 && v.radius === 1))),
    ...[2, 3].map(radius => report.variants.find(v => v.extent === 80 && v.type === 'PCFShadowMap' && v.bias === -.00004 && v.normalBias === .008 && v.radius === radius)),
    report.worst].filter((v, i, xs) => v && xs.findIndex(x => x?.id === v.id) === i);
  report.table = representative.map(v => ({ config: v.id, edgePx: v.edgePx, regRmsPx: v.regularityPx,
    alternatingSteps: v.alternatingSteps, contactLuma: v.contactLuma, contactBrightPct: v.contactBrightPct,
    darkSideLuma: v.darkSideLuma, acneRuns: v.acneRuns, hullBlackPct: v.hullBlackPct }));
  console.table(report.table);
  report.ok = !report.errors.length && report.variants.length === configs.length && report.edgeModes.bothEligible &&
    report.edgeModes.hardNarrower && report.edgeModes.softSmoother && report.edgeModes.sameBudget;
} catch (error) {
  report.errors.push(error.stack); report.ok = false; console.error(error);
} finally {
  fs.writeFileSync(path.join(out, 'shadow-probe.json'), JSON.stringify(report, null, 2));
  await browser?.close(); await new Promise(resolve => server.close(resolve));
}
console.log(JSON.stringify({ ok: report.ok, variants: report.variants.length, best: report.best, current: report.current, worst: report.worst, errors: report.errors }, null, 2));
if (!report.ok) process.exitCode = 1;
