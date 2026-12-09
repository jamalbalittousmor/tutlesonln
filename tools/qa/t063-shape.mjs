// Page-side T-063 shape experiment. Only t063-gpu.ps1 --focus t063shape may run it.
// Frozen real map; reversible texture-only A/B. No production mutation or input.
import * as T from 'three';
import { getImage } from '/js/core/assets.js';
import { GFX_PRESETS } from '/js/core/settings.js';
import { input } from '/js/core/input.js';
import { TQ, upscaleImage } from '/js/gfx/texquality.js';
import { camera } from '/__qa/audit-page.mjs';

const app = window.__app, STEP = 1 / 60, W = 800, H = 450;
const v = (...a) => new T.Vector3(...a), UP = v(0, 1, 0), DOWN = v(0, -1, 0);
const luma = (p, i) => .2126 * p[i * 4] + .7152 * p[i * 4 + 1] + .0722 * p[i * 4 + 2];
const invariant = (ok, text) => { if (!ok) throw Error(text); };
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const q = values => {
  if (!values.length) return { n: 0 };
  const a = [...values].sort((x, y) => x - y), at = p => a[Math.max(0, Math.ceil(p * a.length) - 1)];
  return { n: a.length, min: a[0], p10: at(.1), p50: at(.5), p90: at(.9), max: a.at(-1) };
};
const sampleY = (p, i) => {
  let sum = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += luma(p, i + dy * W + dx);
  return sum / 9;
};
const rgbDelta = (a, b, i) => Math.max(...[0, 1, 2].map(k => Math.abs(a[i * 4 + k] - b[i * 4 + k])));
function pixelCanvas(pixels, w = W, h = H) {
  const c = canvas(w, h), ctx = c.getContext('2d'), image = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) image.data.set(pixels.subarray(y * w * 4, (y + 1) * w * 4), (h - y - 1) * w * 4);
  ctx.putImageData(image, 0, 0); return c;
}
const png = c => c.toDataURL('image/png').split(',')[1];
function capture() {
  app.R.frameNo = 32; app.R.render(app.battle.scene, app.battle.cam);
  const gl = app.R.r.getContext();
  invariant(gl.drawingBufferWidth === W && gl.drawingBufferHeight === H, 'Shape framebuffer must be 800x450');
  const pixels = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  invariant(gl.getError() === gl.NO_ERROR, 'Shape GL readback error'); return pixels;
}
function difference(base, other, indices) {
  const delta = [], signed = []; let above0 = 0, above1 = 0, above2 = 0, maxRGB = 0;
  for (const i of indices) {
    const d = rgbDelta(base, other, i); delta.push(d); signed.push(luma(other, i) - luma(base, i));
    maxRGB = Math.max(maxRGB, d); if (d > 0) above0++; if (d > 1) above1++; if (d > 2) above2++;
  }
  return { maxRGB, changedAny: above0, changedAbove1: above1, changedAbove2: above2,
    absRGB: q(delta), signedY: q(signed) };
}
function texturePixels(image) {
  const c = canvas(image.width, image.height), ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0); return ctx.getImageData(0, 0, c.width, c.height).data;
}
function compareTexture(a, b) {
  invariant(a.width === b.width && a.height === b.height, 'Reconstructed texture dimensions changed');
  const A = texturePixels(a), B = texturePixels(b); let maxRGB = 0, above1 = 0;
  for (let i = 0; i < A.length; i += 4) {
    const d = Math.max(...[0, 1, 2].map(k => Math.abs(A[i + k] - B[i + k])));
    maxRGB = Math.max(maxRGB, d); if (d > 1) above1++;
  }
  return { size: [a.width, a.height], maxRGB, changedAbove1: above1 };
}

async function rebuiltPaint(meta, paint, reference, dark) {
  const [lm, details] = await Promise.all([getImage('tanks/' + meta.lightmap), getImage('tanks/' + meta.details)]);
  invariant(!/\.jpe?g$/i.test(meta.details), 'Shape fixture requires the original transparent details layer');
  const tex = canvas(lm.width, lm.height), ctx = tex.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = ctx.createPattern(paint, 'repeat'); ctx.fillRect(0, 0, tex.width, tex.height);
  const map = canvas(lm.width, lm.height), mx = map.getContext('2d', { willReadFrequently: true });
  mx.drawImage(lm, 0, 0); const im = mx.getImageData(0, 0, map.width, map.height);
  for (let i = 0; i < im.data.length; i += 4) for (let k = 0; k < 3; k++) {
    const n = im.data[i + k] / 255;
    im.data[i + k] = Math.round(255 * (n < .5 ? .5 - (.5 - n) * dark : .5 + (n - .5) * .5));
  }
  mx.putImageData(im, 0, 0); ctx.globalCompositeOperation = 'hard-light'; ctx.drawImage(map, 0, 0);
  ctx.globalCompositeOperation = 'source-over'; ctx.drawImage(details, 0, 0, tex.width, tex.height);
  const scale = TQ.up >= 2 ? (Math.max(tex.width, tex.height) <= 280 ? 4 : 2) : 1;
  const image = scale > 1 ? upscaleImage(tex, { scale, sharpen: TQ.sharpen, repeat: false, maxOut: 2048 }) || tex : tex;
  const result = new T.CanvasTexture(image);
  for (const key of ['colorSpace', 'anisotropy', 'minFilter', 'magFilter', 'flipY', 'wrapS', 'wrapT', 'generateMipmaps']) result[key] = reference[key];
  result.offset.copy(reference.offset); result.repeat.copy(reference.repeat); result.center.copy(reference.center);
  result.rotation = reference.rotation; return result;
}

export async function start() {
  invariant(app.manual, 'Shape requires manual headless harness');
  app.settings.applyPreset('high');
  const b = await app.startBattle({ mapId: 'summer_2042', mode: 'DM', bots: 0, maxPlayers: 1,
    timeLimit: 0, gold: false,
    playerLoadout: { hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3, paint: 'colormap', skin: null },
    tod: { preset: 'map', elev: 36, az: 0, sun: 1, amb: 1, fog: 1, tint: 0, sky: 'auto' } });
  invariant(b?.state === 'play', 'Shape battle did not start');
  const textures = new Set(); b.scene.traverse(o => {
    for (const m of [].concat(o.material || [])) for (const key of ['map', 'normalMap', 'roughnessMap', 'alphaMap']) if (m[key]) textures.add(m[key]);
  });
  await Promise.all([...textures].map(t => t.userData.ready));
  invariant([...textures].every(t => t.image && !t.userData.missing), 'Shape resources not ready');
  const mismatch = Object.entries(GFX_PRESETS.high.v).filter(([key, val]) => app.R.g[key] !== val);
  invariant(!mismatch.length, 'Shape is not High: ' + JSON.stringify(mismatch));
  input.clear(); input.enabled = false; b.bonuses.timer = 1e6; b.cfg.gold = false;
  b.fx.clear(); b.bonuses.clear(); b.projectiles.clear(); app.hud.root.style.visibility = 'hidden';
  app.R.speedFx = app.R.nitroFx = 0; b.player.setHeadlights(false);
  return { map: b.meta.id, loadout: b.player.loadout, paintFile: b.player.paintFile, gfx: app.R.g,
    seed: 6201, textures: textures.size, missing: 0, highDifferences: mismatch,
    viewport: [W, H], TQ: { ...TQ }, sun: b.sunDir.toArray(), shaderLightCount: b.scene.children.filter(o => o.isLight).length };
}

function place(kind, requiredOffset = null) {
  const b = app.battle, p = b.player, candidates = [];
  const coordinates = kind === 'bridge' ?
    [-17.5, -20, -15, -12.5, -22.5, -10, -25].flatMap(z => [-17.5, -16, -19, -14, -21].map(x => [x, z])) :
    [-32.5, -25, -40, -10, 5, 20, 35].flatMap(z => [-32.5, -25, -40, -10, 5, 20, 35].map(x => [x, z]));
  for (const [x, z] of coordinates) {
    const floor = b.physics.cast(v(x, kind === 'bridge' ? 8 : 50, z), DOWN, 100, { staticOnly: true, solid: false });
    if (!floor || floor.normal.y < .98 || floor.point.y < -10 || kind === 'open' && floor.point.y > 4) continue;
    const pt = floor.point.clone().addScaledVector(UP, .05), roof = b.physics.cast(pt, UP, 20, { staticOnly: true });
    const shade = b.physics.cast(pt, b.sunDir, 150, { staticOnly: true });
    if (kind === 'bridge' ? !roof || roof.dist < 3 || !shade : !!roof || !!shade) continue;
    const target = pt.clone().add(v(0, 1.1, 0));
    const offsets = [[-4, 3.1, 5], [4, 3.1, 5], [-4, 2.8, -5], [4, 2.8, -5], [-5, 2.2, 0], [5, 2.2, 0]];
    const eye = offsets.map(a => target.clone().add(v(...a))).find(e => b.physics.visible(target, e));
    if (eye) candidates.push({ pt, eye, target, roof: roof?.dist ?? null, sunHit: shade?.dist ?? null });
    if (candidates.length) break;
  }
  invariant(candidates.length, 'No real ' + kind + ' pose found');
  const chosen = candidates[0]; p.spawn(chosen.pt, 0); p.activate();
  for (let i = 0; i < 120; i++) { p.physicsStep(STEP); b.physics.step(STEP); p.postStep(); }
  p.update(0, 1); p.hitFlash = 0; p.hullMat.emissive.set(0); p.turretMat.emissive.set(0);
  p.setHeadlights(false); app.R.speedFx = app.R.nitroFx = 0;
  const target = p.curPos.clone().add(v(0, 1.1, 0));
  const visibilityPoints = [];
  for (const part of [p.hullPart, p.turretPart]) {
    const box = part.bbox;
    for (const x of [box.min.x * .85, 0, box.max.x * .85]) for (const z of [box.min.z * .85, 0, box.max.z * .85]) {
      const at = v(x, (box.min.y + box.max.y) * .5 + .15, z);
      if (part === p.turretPart) at.add(p.hullPart.mount);
      visibilityPoints.push(at.applyQuaternion(p.curQuat).add(p.curPos));
    }
  }
  const eyes = (requiredOffset ? [requiredOffset] :
    [[-4, 3.1, 5], [4, 3.1, 5], [-4, 2.8, -5], [4, 2.8, -5], [-5, 2.2, 0], [5, 2.2, 0]])
    .map(a => target.clone().add(v(...a)));
  const eye = eyes.find(e => b.physics.visible(target, e) && visibilityPoints.every(at => b.physics.visible(at, e)));
  invariant(eye, 'No full-volume clear camera for ' + kind);
  camera(eye.toArray(), target.toArray(), 55); b.scene.updateMatrixWorld(true);
  invariant(b.physics.visible(target, eye), 'Settled shape camera obstructed');
  const sunSamples = [[0, 1.8, 0], [-.7, 1.3, -.8], [.7, 1.3, -.8], [-.7, 1.3, .8], [.7, 1.3, .8]]
    .map(a => { const at = v(...a).applyQuaternion(p.curQuat).add(p.curPos);
      const hit = b.physics.cast(at, b.sunDir, 150, { staticOnly: true });
      return { at: at.toArray(), blocked: !!hit, distance: hit?.dist ?? null }; });
  invariant(sunSamples.filter(s => s.blocked).length === (kind === 'bridge' ? sunSamples.length : 0),
    'Shape sun visibility does not match ' + kind);
  return { kind, position: p.curPos.toArray(), quaternion: p.curQuat.toArray(), turretYaw: p.turretYaw,
    camera: eye.toArray(), target: target.toArray(), cameraOffset: eye.clone().sub(target).toArray(), fov: 55, roofDistanceFromGround: chosen.roof,
    sunOccluderFromGround: chosen.sunHit, sunSamples, floor: chosen.pt.toArray(),
    clearVolumeRayCount: visibilityPoints.length, visibilityPoints: visibilityPoints.map(at => at.toArray()) };
}

// Preserve each source vertex/alpha shader (including billboard transforms).
// Replace only its final display output, while actual depth determines visibility.
function geometryMask() {
  const b = app.battle, p = b.player, r = app.R.r, links = [], hidden = [], clones = new Map();
  const rt = new T.WebGLRenderTarget(W, H, { type: T.UnsignedByteType, depthBuffer: true, samples: 0 });
  const original = { target: r.getRenderTarget(), background: b.scene.background, auto: r.autoClear,
    shadows: r.shadowMap.autoUpdate, clear: r.getClearColor(new T.Color()), alpha: r.getClearAlpha() };
  try {
    b.scene.traverse(o => {
      if (!o.material || !o.visible) return;
      if (o.isPoints || o.isLine || o.isSprite || [].concat(o.material).some(m => m.transparent)) {
        hidden.push([o, o.visible]); o.visible = false; return;
      }
      const id = o === p.hullMesh ? 1 : o === p.turretMesh ? 2 : 0;
      const convert = src => {
        let variants = clones.get(src); if (!variants) clones.set(src, variants = new Map());
        if (!variants.has(id)) {
          const m = src.clone(), sourceHook = src.onBeforeCompile, key = src.customProgramCacheKey();
          m.onBeforeCompile = function(shader, renderer) {
            sourceHook.call(src, shader, renderer);
            const at = shader.fragmentShader.lastIndexOf('}');
            invariant(at > 0, 'No geometry mask fragment end');
            shader.fragmentShader = shader.fragmentShader.slice(0, at) +
              `gl_FragColor=vec4(${id === 1 ? '1.,0.,0.' : id === 2 ? '0.,1.,0.' : '0.,0.,0.'},1.);\n` + shader.fragmentShader.slice(at);
          };
          m.customProgramCacheKey = () => key + '|shape-mask-' + id; variants.set(id, m);
        }
        return variants.get(id);
      };
      links.push([o, o.material]); o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    });
    b.scene.background = new T.Color(0); r.shadowMap.autoUpdate = false; r.autoClear = true;
    r.setRenderTarget(rt); r.setClearColor(0, 1); r.clear(); r.render(b.scene, b.cam);
    const pixels = new Uint8Array(W * H * 4); r.readRenderTargetPixels(rt, 0, 0, W, H, pixels);
    const ids = new Uint8Array(W * H);
    for (let i = 0; i < ids.length; i++) ids[i] = pixels[i * 4] > 127 ? 1 : pixels[i * 4 + 1] > 127 ? 2 : 0;
    invariant(ids.filter(x => x === 1).length > 500 && ids.filter(x => x === 2).length > 150, 'Shape tank mask too small');
    return { ids, pixels };
  } finally {
    for (const [o, m] of links) o.material = m;
    for (const [o, visible] of hidden) o.visible = visible;
    b.scene.background = original.background; r.shadowMap.autoUpdate = original.shadows; r.autoClear = original.auto;
    r.setRenderTarget(original.target); r.setClearColor(original.clear, original.alpha);
    for (const variants of clones.values()) for (const m of variants.values()) m.dispose(); rt.dispose();
  }
}
function sampleSets(ids) {
  const near = new Uint8Array(W * H), hull = [], turret = [], background = [], ring = [], far = [], boundary = [];
  let minX = W, maxX = 0, minY = H, maxY = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (!ids[i]) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    if ([i - 1, i + 1, i - W, i + W].some(j => !ids[j])) boundary.push(i);
    for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
      if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H) near[i + dy * W + dx] = 1;
    }
    let interior = true;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (ids[i + dy * W + dx] !== ids[i]) interior = false;
    if (interior) (ids[i] === 1 ? hull : turret).push(i);
  }
  for (let i = 0; i < ids.length; i++) if (!ids[i]) { background.push(i); (near[i] ? ring : far).push(i); }
  const pairs = [], cells = new Set(), cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const solid = (x, y, inside) => {
    if (x < 2 || x >= W - 2 || y < 2 || y >= H - 2) return false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!!ids[(y + dy) * W + x + dx] !== inside) return false;
    return true;
  };
  for (const i of boundary) {
    const x = i % W, y = Math.floor(i / W), cell = Math.floor(x / 4) + ',' + Math.floor(y / 4);
    if (cells.has(cell)) continue;
    let best;
    for (const [nx, ny] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const len = Math.hypot(nx, ny);
      for (const distance of [4, 5, 6]) {
        const dx = Math.round(nx * distance / len), dy = Math.round(ny * distance / len);
        const fx = x - dx, fy = y - dy, bx = x + dx, by = y + dy;
        if (!solid(fx, fy, true) || !solid(bx, by, false)) continue;
        const score = (nx * (x - cx) + ny * (y - cy)) / len - distance * 2;
        if (!best || score > best.score) best = { f: fy * W + fx, b: by * W + bx, score, fx, fy, bx, by };
      }
    }
    if (best) {
      const sector = Math.abs(x - cx) > Math.abs(y - cy) ? (x < cx ? 'left' : 'right') : (y < cy ? 'bottom' : 'top');
      pairs.push({ f: best.f, b: best.b, part: ids[best.f] === 1 ? 'hull' : 'turret', sector,
        // Pixel coordinates in the saved PNG (top-left origin), not GL bottom-up.
        fg: [best.fx, H - best.fy - 1], bg: [best.bx, H - best.by - 1] }); cells.add(cell);
    }
  }
  invariant(pairs.length >= 40, 'Too few silhouette pairs: ' + pairs.length);
  return { hull, turret, background, ring, far, pairs,
    bbox: { x: minX, y: H - maxY - 1, w: maxX - minX + 1, h: maxY - minY + 1 }, boundaryPixels: boundary.length };
}
function contrast(pix, pairs) {
  const fg = pairs.map(p => sampleY(pix, p.f)), bg = pairs.map(p => sampleY(pix, p.b));
  const signed = fg.map((f, i) => f - bg[i]), abs = signed.map(Math.abs);
  return { pairs: pairs.length, foreground: q(fg), background: q(bg), signedY: q(signed), absoluteY: q(abs),
    normalized: q(abs.map((d, i) => d / (fg[i] + bg[i] + 1))),
    weakBelow8: abs.filter(d => d < 8).length, weakFraction: abs.filter(d => d < 8).length / Math.max(1, abs.length),
    fgBrighter: signed.filter(d => d > 0).length };
}
function readings(pixels, sets) {
  return { interior: { hull: q(sets.hull.map(i => luma(pixels, i))), turret: q(sets.turret.map(i => luma(pixels, i))) },
    silhouette: contrast(pixels, sets.pairs),
    sectors: Object.fromEntries(['left', 'right', 'bottom', 'top'].map(key =>
      [key, contrast(pixels, sets.pairs.filter(p => p.sector === key))])) };
}
function backgroundChange(base, other, sets) {
  return Object.fromEntries(['background', 'ring', 'far'].map(key => [key, difference(base, other, sets[key])]));
}
function pairChange(base, other, sets) {
  const old = sets.pairs.map(p => Math.abs(sampleY(base, p.f) - sampleY(base, p.b)));
  const newer = sets.pairs.map(p => Math.abs(sampleY(other, p.f) - sampleY(other, p.b)));
  const delta = old.map((value, i) => newer[i] - value);
  return { absoluteContrastDelta: q(delta), improvedAbove1: delta.filter(x => x > 1).length,
    worsenedAbove1: delta.filter(x => x < -1).length, within1: delta.filter(x => Math.abs(x) <= 1).length,
    pairedBackgroundYDelta: q(sets.pairs.map(p => sampleY(other, p.b) - sampleY(base, p.b))) };
}
function crop(source, bbox, pad = 14) {
  const x = Math.max(0, bbox.x - pad), y = Math.max(0, bbox.y - pad);
  const w = Math.min(W - x, bbox.w + pad * 2), h = Math.min(H - y, bbox.h + pad * 2);
  const c = canvas(w, h); c.getContext('2d').drawImage(source, x, y, w, h, 0, 0, w, h); return c;
}
function paintSheet(items, bbox, labels=['dark .92','dark .5']) {
  const crops = items.map(item => [crop(pixelCanvas(item.base), bbox), crop(pixelCanvas(item.test), bbox)]);
  const w = crops[0][0].width, h = crops[0][0].height, c = canvas(w * 2, (h + 22) * items.length), ctx = c.getContext('2d');
  ctx.fillStyle = '#171a1d'; ctx.fillRect(0, 0, c.width, c.height); ctx.font = '12px sans-serif';
  for (let row = 0; row < items.length; row++) for (let col = 0; col < 2; col++) {
    ctx.fillStyle = '#ffffff'; ctx.fillText(items[row].name + ' | '+labels[col], col * w + 5, row * (h + 22) + 15);
    ctx.drawImage(crops[row][col], col * w, row * (h + 22) + 22);
  }
  return c;
}

export async function environmentShape(){
  const b=app.battle,p=b.player,images={},poses=[],owned=[],u={value:.25};
  const pieces=[[p.hullMesh,p.hullMeta],[p.turretMesh,p.turretMeta]].map(([mesh,meta])=>{
    const src=mesh.material,clone=src.clone(),prior=src.onBeforeCompile;
    clone.onBeforeCompile=(s,r)=>{prior.call(src,s,r);const marker='reflectedLight.indirectSpecular *= paintSpecularStrength;';
      invariant(s.fragmentShader.includes(marker),'No isolated indirect paint lobe');s.uniforms.qaSkyLevel=u;
      s.fragmentShader='uniform float qaSkyLevel;\n'+s.fragmentShader.replace(marker,'reflectedLight.indirectSpecular *= qaSkyLevel;');};
    clone.customProgramCacheKey=()=>src.customProgramCacheKey()+'|t063-sky-lobe';return {mesh,meta,src,clone};});
  const paints=[];let offset;
  try{
    for(const id of ['colormap','colormap_11','colormap_29']){const item=app.man.paints.find(x=>x.id===id),im=await getImage(item.file);
      const maps=id==='colormap'?pieces.map(q=>q.src.map):await Promise.all(pieces.map(q=>rebuiltPaint(q.meta,im,q.src.map,.92)));
      if(id!=='colormap')owned.push(...maps);paints.push({id,maps});}
    const all=Array.from({length:W*H},(_,i)=>i);
    for(const kind of ['bridge','open']){
      pieces.forEach(q=>{q.mesh.material=q.src;});const pose=place(kind,offset);offset=pose.cameraOffset;
      const native=capture(),sets=sampleSets(geometryMask().ids),rows=[],sheet=[];
      // The clones were allocated while the player was still spawn-protected.
      // Match the actual post-activate material (opaque, live tint, no flash).
      pieces.forEach(q=>{q.clone.transparent=q.src.transparent;q.clone.depthWrite=q.src.depthWrite;q.clone.opacity=q.src.opacity;
        q.clone.color.copy(q.src.color);q.clone.emissive.copy(q.src.emissive);q.mesh.material=q.clone;});
      for(const paint of paints){pieces.forEach((q,i)=>q.clone.map=paint.maps[i]);u.value=.25;const A=capture();
        if(paint.id==='colormap'){const identity=difference(native,A,all);invariant(identity.maxRGB<=1,'Diagnostic hook changed the native frame: '+JSON.stringify(identity));}
        u.value=1;const B=capture();u.value=.25;invariant(difference(A,capture(),all).maxRGB===0,'Sky lobe did not return');
        const fg=[...sets.hull,...sets.turret],row={paint:paint.id,A:readings(A,sets),B:readings(B,sets),pairs:pairChange(A,B,sets),
          background:backgroundChange(A,B,sets).far.maxRGB,highLuma:q(fg.map(i=>luma(B,i)-luma(A,i))),
          clipA:fg.filter(i=>Math.max(A[4*i],A[4*i+1],A[4*i+2])>=250).length,clipB:fg.filter(i=>Math.max(B[4*i],B[4*i+1],B[4*i+2])>=250).length};
        invariant(row.background<=1,'Distant background changed in tank-only A/B');rows.push(row);sheet.push({name:paint.id,base:A,test:B});
      }
      images[kind+'-indirect-spec']=png(paintSheet(sheet,sets.bbox,['sky .25','sky 1']));poses.push({pose,rows});
    }
  }finally{for(const q of pieces){q.mesh.material=q.src;q.clone.dispose();}for(const t of owned)t.dispose();}
  return {poses,images,note:'Candidate only; direct specular remains .25, only indirect response differs. Actual green/light/dark pack paints. No production writes.'};
}

export async function run() {
  const b = app.battle, p = b.player, baseGraphics = { ...app.R.g }, images = {}, results = [], owned = [];
  const parts = [[p.hullMesh, p.hullMeta], [p.turretMesh, p.turretMeta]].map(([mesh, meta]) => ({
    mesh, meta, map: mesh.material.map, normal: mesh.material.normalMap, roughness: mesh.material.roughnessMap,
    normalScale: mesh.material.normalScale.clone(), rough: mesh.material.roughness, metal: mesh.material.metalness,
  }));
  const paint = await getImage(p.paintFile);
  const solid = rgb => { const c = canvas(paint.width, paint.height), ctx = c.getContext('2d');
    ctx.fillStyle = `rgb(${rgb.join(',')})`; ctx.fillRect(0, 0, c.width, c.height); return c; };
  const paints = [{ id: 'green', source: paint, file: p.paintFile },
    { id: 'light', source: solid([198, 198, 189]), rgb: [198, 198, 189] },
    { id: 'dark', source: solid([48, 52, 44]), rgb: [48, 52, 44] }];
  const textureControl = [], variants = new Map();
  const use = (id, key) => { const maps = variants.get(id)[key]; parts.forEach((part, i) => { part.mesh.material.map = maps[i]; }); };
  const assertRetained = () => invariant(parts.every(part => part.mesh.material.normalMap === part.normal &&
    part.mesh.material.roughnessMap === part.roughness && part.mesh.material.normalScale.equals(part.normalScale) &&
    part.mesh.material.roughness === part.rough && part.mesh.material.metalness === part.metal), 'Shape changed normal/roughness/material parameters');
  try {
    // Compile base first; GPU texture upscaler and ID diagnostics must round-trip to it.
    let sharedOffset;
    for (const kind of ['bridge', 'open']) {
      app.R.configure(baseGraphics); parts.forEach(part => { part.mesh.material.map = part.map; });
      const pose = place(kind, sharedOffset); sharedOffset ||= pose.cameraOffset;
      const native = capture(), mask = geometryMask(), sets = sampleSets(mask.ids), identity = capture();
      const all = Array.from({ length: W * H }, (_, i) => i), hookControl = difference(native, identity, all);
      invariant(hookControl.maxRGB <= 1, 'Shape mask pass changed the frozen beauty');
      images[kind + '-geometry-mask'] = png(pixelCanvas(mask.pixels));
      const sampleImage = pixelCanvas(native), sx = sampleImage.getContext('2d'); sx.lineWidth = 1;
      for (const pair of sets.pairs) {
        sx.strokeStyle = '#ff00ff'; sx.beginPath(); sx.moveTo(...pair.fg); sx.lineTo(...pair.bg); sx.stroke();
        sx.fillStyle = '#ff3030'; sx.fillRect(pair.fg[0] - 1, pair.fg[1] - 1, 2, 2);
        sx.fillStyle = '#00e5ff'; sx.fillRect(pair.bg[0] - 1, pair.bg[1] - 1, 2, 2);
      }
      images[kind + '-sampling'] = png(crop(sampleImage, sets.bbox));
      if (!variants.size) for (const item of paints) {
        const maps = { base: [], test: [] };
        for (const part of parts) {
          const control = await rebuiltPaint(part.meta, item.source, part.map, .92);
          const test = await rebuiltPaint(part.meta, item.source, part.map, .5); owned.push(control, test);
          maps.base.push(control); maps.test.push(test);
          if (item.id === 'green') {
            const compare = compareTexture(part.map.image, control.image); textureControl.push(compare);
            invariant(compare.maxRGB <= 1, 'Shape texture reconstruction exceeds 1 level: ' + JSON.stringify(compare));
          }
        }
        variants.set(item.id, maps);
      }
      use('green', 'base'); const reconstructed = capture(), reconstructControl = difference(native, reconstructed, all);
      invariant(reconstructControl.maxRGB <= 1, 'Shape rendered reconstruction exceeds 1 level');
      const rows = [], sheet = [];
      for (const item of paints) {
        use(item.id, 'base'); assertRetained(); const base = capture();
        use(item.id, 'test'); assertRetained(); const test = capture();
        use(item.id, 'base'); const restore = capture(), roundTrip = difference(base, restore, all);
        invariant(roundTrip.maxRGB <= 1, 'Shape map round-trip exceeds 1 level');
        rows.push({ paint: item.id, source: item.file || { rgb: item.rgb, tile: [paint.width, paint.height] },
          original: readings(base, sets), candidate: readings(test, sets),
          contrastChange: pairChange(base, test, sets), backgroundChange: backgroundChange(base, test, sets),
          tankChange: { hull: difference(base, test, sets.hull), turret: difference(base, test, sets.turret) }, roundTrip });
        sheet.push({ name: item.id, base, test });
        if (item.id === 'green') {
          images[kind + '-green-high'] = png(pixelCanvas(base)); images[kind + '-green-baked05'] = png(pixelCanvas(test));
        }
      }
      images[kind + '-paint-pairs'] = png(paintSheet(sheet, sets.bbox));
      use('green', 'base'); app.R.configure(baseGraphics); const contactOn = capture();
      app.R.configure({ ...baseGraphics, gContactStrength: 0 }); const contactOff = capture();
      app.R.configure(baseGraphics); const contactReturn = capture(), contactRoundTrip = difference(contactOn, contactReturn, all);
      invariant(contactRoundTrip.maxRGB <= 1, 'Shape contact round-trip exceeds 1 level');
      images[kind + '-contact-zero'] = png(pixelCanvas(contactOff));
      results.push({ pose, mask: { hullInterior: sets.hull.length, turretInterior: sets.turret.length,
        boundaryPixels: sets.boundaryPixels, bbox: sets.bbox, pairs: sets.pairs.map(({ fg, bg, part, sector }) => ({ fg, bg, part, sector })),
        method: 'Single-sample geometry IDs, production vertex/alpha shader, actual depth, no lighting/post in ID output; 2px erosion, 3x3 FG/BG samples 4-6px from boundary.' },
        hookControl, reconstructControl, paints: rows,
        contact: { on: baseGraphics.gContactStrength, off: 0, sharedPassRetained: true,
          onReadings: readings(contactOn, sets), offReadings: readings(contactOff, sets),
          onToOff: pairChange(contactOn, contactOff, sets), backgroundChange: backgroundChange(contactOn, contactOff, sets),
          hullChange: difference(contactOn, contactOff, sets.hull), roundTrip: contactRoundTrip } });
    }
    return { contract: 'docs/plans/T-063/shape.md', units: 'display Y-prime 0..255; RGB differences are 8-bit levels',
      experiment: 'Only dark half of baked lightmap .92 -> .5, bright half .5 and source-over details unchanged.',
      textureControl, preserved: { details: 'same source-over layer in both compositions', normalMap: true, roughnessMap: true,
        normalScale: true, roughness: true, metalness: true, lightingExposureCamera: true },
      results, images, decision: 'Brightness and boundary contrast are measured separately; artistic acceptance remains open.' };
  } finally {
    parts.forEach(part => { part.mesh.material.map = part.map; }); app.R.configure(baseGraphics);
    for (const texture of owned) texture.dispose(); input.clear();
  }
}
