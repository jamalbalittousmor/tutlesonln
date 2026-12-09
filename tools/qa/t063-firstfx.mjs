// T-063 first-FX attribution. Only approved t063-gpu.ps1 focuses may execute it.
// No production edits, no replacement Math.random, no readback in the live series.
import * as T from 'three';
import { input } from '/js/core/input.js';
import { camera } from '/__qa/audit-page.mjs';

const app = window.__app, v = (...a) => new T.Vector3(...a);
// Explicit QA profile; both approved focuses run these exact inputs. Previous
// matched source-preparation controls are frozen with their own QA snapshots.
const PREPARE_BOTH_ARMS = !window.__qaNaturalFirstFX, FRAMEBUFFER = [1920, 1080];
const ensure = (condition, text) => { if (!condition) throw Error(text); };
const round = n => Math.round(n * 1000) / 1000;
const quantiles = values => {
  const a = [...values].sort((x, y) => x - y), at = p => a[Math.max(0, Math.ceil(a.length * p) - 1)];
  return a.length ? { n: a.length, p50: round(at(.5)), p95: round(at(.95)), p99: round(at(.99)), max: round(a.at(-1)) } : null;
};
// Filled only after a cold trace proves first-use uploads and exact owners.
const CONFIRMED = [
  { path: 'pack:tank/smoke', additive: false, kind: 'sheet', coldOwner: 'fx.batch:pack:tank/smoke|blend=1' },
  { path: 'smoky/mark', additive: false, kind: 'mark', coldOwner: 'fx.mark:smoky/mark' },
  { path: 'proc:smoke', additive: false, kind: 'sheet', coldOwner: 'fx.batch:proc:smoke|blend=1' },
  { path: 'proc:chunk', additive: false, kind: 'sheet', coldOwner: 'fx.batch:proc:chunk|blend=1' },
  { path: 'proc:spark', additive: true, kind: 'sheet', coldOwner: 'fx.batch:proc:spark+|blend=2' },
];
let probe, setup;

function instrument() {
  const r = app.R.r, gl = r.getContext(), native = {}, restore = [], handles = new WeakMap(), owners = new Map();
  const textures = new Map(), images = new WeakMap(), bindings = new Map(), calls = [], imageEvents = [];
  let next = 1, unit = gl.getParameter(gl.ACTIVE_TEXTURE), frame = -1, phase = 'load', currentOwner = null;
  const id = handle => {
    if (!handle) return null;
    if (!handles.has(handle)) handles.set(handle, 'gl-texture-' + next++);
    return handles.get(handle);
  };
  const stamp = () => ({ phase, frame, at: round(performance.now()) });
  const source = image => image ? {
    kind: image.constructor?.name || 'unknown', src: image.currentSrc || image.src || null,
    width: image.naturalWidth || image.width, height: image.naturalHeight || image.height,
    complete: image.complete ?? null, decoding: image.decoding || null,
  } : null;
  const register = (tex, owner) => {
    if (!tex?.isTexture) return;
    let row = textures.get(tex.uuid);
    if (!row) { row = { texture: tex, uuid: tex.uuid, owners: new Set() }; textures.set(tex.uuid, row); }
    row.owners.add(owner);
    const image = tex.image;
    if (image && typeof image === 'object') {
      let found = images.get(image); if (!found) images.set(image, found = new Set()); found.add(tex.uuid);
    }
    const handle = r.properties.get(tex).__webglTexture;
    if (handle) {
      const hid = id(handle); row.handle = hid;
      let found = owners.get(hid); if (!found) owners.set(hid, found = new Set()); found.add(tex.uuid);
    }
  };
  const refresh = () => {
    const b = app.battle; if (!b) return;
    for (const [key, batch] of b.fx.batches) register(batch.mat.uniforms.map.value,
      'fx.batch:' + key + '|blend=' + batch.mat.blending);
    for (const [key, tex] of Object.entries(b.fx._marks || {})) register(tex, 'fx.mark:' + key);
    if (b.fx._scorchTex) register(b.fx._scorchTex, 'fx.procedural:scorch');
    for (const [i, decal] of b.fx.decals.entries()) register(decal.m.material.map, 'fx.decal:' + i);
    for (const tank of b.tanks) for (const [part, mat] of [['hull', tank.hullMat], ['turret', tank.turretMat]]) {
      for (const slot of ['map', 'normalMap', 'roughnessMap']) register(mat?.[slot], 'tank:' + tank.id + ':' + part + ':' + slot);
    }
  };
  const wrap = (object, key, fn) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key), old = object[key];
    object[key] = fn(old); restore.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key]);
  };
  for (const key of ['activeTexture', 'bindTexture', 'texImage2D', 'texSubImage2D', 'texStorage2D', 'generateMipmap',
    'linkProgram', 'readPixels', 'finish']) native[key] = gl[key];
  wrap(gl, 'activeTexture', old => function(value) { unit = value; return old.call(this, value); });
  wrap(gl, 'bindTexture', old => function(target, handle) {
    bindings.set(unit + ':' + target, id(handle)); return old.call(this, target, handle);
  });
  for (const key of ['texImage2D', 'texSubImage2D', 'texStorage2D', 'generateMipmap', 'linkProgram', 'readPixels', 'finish']) {
    wrap(gl, key, old => function(...args) {
      const at = performance.now(), target = args[0], hid = bindings.get(unit + ':' + target) || null;
      const candidate = args.find(a => a && typeof a === 'object' && (a instanceof HTMLImageElement ||
        a instanceof HTMLCanvasElement || typeof ImageBitmap !== 'undefined' && a instanceof ImageBitmap));
      const result = old.apply(this, args), duration = performance.now() - at;
      calls.push({ ...stamp(), at: round(at), duration: round(duration), method: key, handle: hid,
        source: source(candidate), sourceTextures: candidate ? [...(images.get(candidate) || [])] : [],
        args: args.filter(a => typeof a === 'number').slice(0, 10), ownerAtCall: currentOwner });
      return result;
    });
  }
  const srcDescriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...srcDescriptor, set(value) {
    imageEvents.push({ ...stamp(), event: 'src', url: String(value) });
    this.addEventListener('load', () => imageEvents.push({ ...stamp(), event: 'load', image: source(this) }), { once: true });
    return srcDescriptor.set.call(this, value);
  } });
  restore.push(() => Object.defineProperty(HTMLImageElement.prototype, 'src', srcDescriptor));
  wrap(HTMLImageElement.prototype, 'decode', old => function(...args) {
    const at = performance.now(), info = source(this), timing = stamp();
    return old.apply(this, args).then(value => {
      imageEvents.push({ ...timing, event: 'decode', image: info, ms: round(performance.now() - at) }); return value;
    });
  });
  if (window.createImageBitmap) wrap(window, 'createImageBitmap', old => async function(...args) {
    const at = performance.now(), timing = stamp(), image = source(args[0]); const result = await old.apply(this, args);
    imageEvents.push({ ...timing, event: 'createImageBitmap', image, ms: round(performance.now() - at) }); return result;
  });
  wrap(HTMLCanvasElement.prototype, 'toDataURL', old => function(...args) {
    if (phase === 'live') calls.push({ ...stamp(), method: 'toDataURL', duration: 0 }); return old.apply(this, args);
  });
  return { gl, calls, imageEvents, refresh, register,
    setFrame(value) { frame = value; }, setPhase(value) { phase = value; },
    setOwner(value) { currentOwner = value; },
    inventory() {
      refresh(); return [...textures.values()].map(row => ({ uuid: row.uuid, handle: row.handle || null,
        owners: [...row.owners], image: source(row.texture.image), version: row.texture.version,
        gpuVersion: r.properties.get(row.texture).__version ?? null, mipmaps: row.texture.generateMipmaps,
        minFilter: row.texture.minFilter, magFilter: row.texture.magFilter }));
    },
    attributed() {
      refresh(); const inventory = this.inventory(), byUUID = new Map(inventory.map(row => [row.uuid, row]));
      return calls.map(call => ({ ...call, textures: [...(owners.get(call.handle) || new Set(call.sourceTextures))]
        .map(uuid => byUUID.get(uuid)).filter(Boolean) }));
    },
    stop() { for (const undo of restore.reverse()) undo(); },
  };
}
function cloneParticle(particle) {
  return Object.fromEntries(Object.entries(particle).filter(([key]) => key !== 't').map(([key, value]) =>
    [key, value?.clone ? value.clone() : Array.isArray(value) ? [...value] : value]));
}
function keyOf(path, additive) { return path + (additive ? '+' : ''); }
async function awaitGPU() {
  const gl = probe.gl, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
  try {
    for (let i = 0; i < 120; i++) {
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return i;
      ensure(status !== gl.WAIT_FAILED, 'FirstFX GPU fence failed');
      await new Promise(requestAnimationFrame);
    }
    throw Error('FirstFX warm GPU fence did not complete');
  } finally { gl.deleteSync(sync); }
}

export async function start() {
  ensure(app.manual, 'FirstFX requires approved manual headless start'); probe = instrument();
  try {
    const initial = await (await import('/__qa/light-study.mjs')).start();
    const b = app.battle, p = b.player;
    const canvasStyle = { width: app.canvas.style.width, height: app.canvas.style.height };
    app.canvas.style.width = FRAMEBUFFER[0] + 'px'; app.canvas.style.height = FRAMEBUFFER[1] + 'px';
    b.bots.length = 0; b.cfg.gold = false; b.bonuses.timer = 1e6;
    for (const t of b.tanks) { t.input.fire = false; if (t !== p) { t.root.visible = false; if (t.contactShadow) t.contactShadow.visible = false; } }
    b.outlines.update(0); input.clear(); input.enabled = false;
    p.spawn(v(-17.5, 9, -17.5), 0); p.activate();
    for (let i = 0; i < 120; i++) { p.physicsStep(1 / 60); b.physics.step(1 / 60); p.postStep(); }
    p.update(0, 1); b.fx.clear(); p.setHeadlights(false);
    camera([-10, 15, -7], [-17.5, 10.5, -17.5], 55);
    app.R.render(b.scene, b.cam); probe.refresh();
    const before = probe.inventory(), warm = [], prepared = [], early = window.__qaEarlyFX === true;
    // Both arms create/decode the same confirmed textures in the same order.
    // Only initTexture is conditional; procedural RNG consumption never differs by arm.
    ensure(CONFIRMED.length, 'FirstFX warm list needs confirmed cold sheet/owner uploads first');
    probe.setPhase('prepare-confirmed');
    for (const item of PREPARE_BOTH_ARMS || early ? CONFIRMED : []) {
        const beforeCall = probe.calls.length, at = performance.now();
        probe.setOwner('prepare:' + keyOf(item.path, item.additive));
        const batch = item.kind === 'sheet' ? b.fx.sheet(item.path, item.additive) : null;
        if (batch) { await batch.ready; batch.mesh.visible = false; }
        const texture = batch ? batch.mat.uniforms.map.value : b.fx.markTex(item.path);
        if (!texture.image) {
          for (let n = 0; n < 120 && !texture.image; n++) await new Promise(requestAnimationFrame);
          ensure(texture.image, 'Confirmed firstFX image not ready');
        }
        probe.register(texture, 'confirmed.' + item.kind + ':' + keyOf(item.path, item.additive));
        const decodeAt = performance.now(); if (texture.image instanceof HTMLImageElement) await texture.image.decode();
        const decodeMs = performance.now() - decodeAt;
        prepared.push({ ...item, key: keyOf(item.path, item.additive), blend: batch?.mat.blending ?? T.NormalBlending,
          ms: round(performance.now() - at), decodeMs: round(decodeMs), calls: probe.calls.slice(beforeCall).map(c => c.method) });
    }
    if (early) {
      probe.setPhase('warm');
      for (const item of CONFIRMED) {
        const batch = item.kind === 'sheet' ? b.fx.sheet(item.path, item.additive) : null;
        const texture = batch ? batch.mat.uniforms.map.value : b.fx.markTex(item.path);
        const beforeCall = probe.calls.length, at = performance.now();
        probe.setOwner('warm:' + keyOf(item.path, item.additive));
        app.R.r.initTexture(texture); probe.refresh();
        warm.push({ ...item, blend: batch?.mat.blending ?? T.NormalBlending,
          ms: round(performance.now() - at), calls: probe.calls.slice(beforeCall).map(c => c.method) });
      }
      await awaitGPU();
    }
    probe.setOwner(null); probe.setPhase('settle');
    setup = { initial, early, warm, prepared, before, after: probe.inventory(), settledPose: p.curPos.toArray(),
      viewport: [window.innerWidth, window.innerHeight], framebuffer: FRAMEBUFFER, canvasStyle,
      preparationControl: PREPARE_BOTH_ARMS, fxKeys: [...b.fx.batches.keys()] };
    return setup;
  } catch (error) { probe?.stop(); throw error; }
}

export async function run() {
  const b = app.battle, fx = b.fx, p = b.player, original = { loop: app.loop, frame: b.frame,
    render: app.R.render, spawn: fx.spawn, flash: fx.flash, scorch: fx.scorch, sheet: fx.sheet,
    cap: app.settings.get('gFpsLimit') };
  const rows = [], events = [], spawned = [], flashes = [], longTasks = [], recipes = [];
  const center = p.centerWorld(v()).clone(), ground = b.physics.cast(center.clone().setY(center.y + 3), v(0, -1, 0), 8, { staticOnly: true });
  let firstNow, activeRow, eventNo = 0, recipe, flashRecipe, decalMatrix, slot = -1;
  const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) longTasks.push({ at: entry.startTime, ms: entry.duration }); });
  observer.observe({ type: 'longtask', buffered: false });
  const stateOfBatches = () => [...fx.batches].filter(([, batch]) => batch.list.length || batch.geo.instanceCount)
    .map(([key, batch]) => ({ key, blend: batch.mat.blending, particles: batch.list.length, instances: batch.geo.instanceCount,
      texture: batch.mat.uniforms.map.value.uuid }));
  const fire = () => {
    eventNo++; recipe = []; flashRecipe = [];
    for (const item of CONFIRMED) if (item.kind === 'sheet') {
      const batch = fx.batches.get(keyOf(item.path, item.additive)); if (batch) batch.mesh.visible = true;
    }
    const at = performance.now();
    if (eventNo === 1) {
      fx.bigExplosion(center.clone(), ground);
      recipes.push(recipe.map(item => ({ ...item, particle: cloneParticle(item.particle) })));
      const decal = fx.decals.at(-1); if (decal) decalMatrix = { position: decal.m.position.clone(), quaternion: decal.m.quaternion.clone(), scale: decal.m.scale.clone() };
    } else {
      // Replay the first real production spawn recipe exactly; never replace global RNG.
      for (const item of recipes[0]) fx.spawn(item.path, cloneParticle(item.particle), item.additive);
      for (const item of flashes) original.flash.call(fx, ...item.map(value => value?.clone ? value.clone() : value));
      if (ground) {
        // Reuse the actual pooled decal with the first effect's texture and transform.
        const decal = fx.decals.at(-1);
        if (decal && decalMatrix) { decal.m.position.copy(decalMatrix.position); decal.m.quaternion.copy(decalMatrix.quaternion);
          decal.m.scale.copy(decalMatrix.scale); decal.m.updateMatrix(); decal.t = 0; decal.m.visible = true; decal.m.material.opacity = decal.base; }
      }
    }
    probe.refresh();
    events.push({ event: eventNo, frame: slot, at: round(at), triggerMs: round(performance.now() - at),
      pos: center.toArray(), ground: ground ? { point: ground.point.toArray(), normal: ground.normal.toArray() } : null,
      recipeCount: eventNo === 1 ? recipe.length : recipes[0].length, batches: stateOfBatches() });
  };
  try {
    app.settings.set('gFpsLimit', 0); performance.clearResourceTimings(); probe.setPhase('live');
    fx.sheet = function(path, additive = true) {
      const batch = original.sheet.call(this, path, additive); probe.register(batch.mat.uniforms.map.value,
        'fx.batch:' + keyOf(path, additive) + '|blend=' + batch.mat.blending);
      batch.ready.then(() => probe.register(batch.mat.uniforms.map.value,
        'fx.batch:' + keyOf(path, additive) + '|blend=' + batch.mat.blending)); return batch;
    };
    fx.spawn = function(path, particle, additive = true) {
      if (eventNo === 1) recipe.push({ path, additive, particle: cloneParticle(particle) });
      spawned.push({ frame: slot, path, additive, event: eventNo });
      return original.spawn.call(this, path, particle, additive);
    };
    fx.flash = function(...args) {
      if (eventNo === 1) flashes.push(args.map(value => value?.clone ? value.clone() : value));
      return original.flash.apply(this, args);
    };
    fx.scorch = function(...args) { return original.scorch.apply(this, args); };
    b.frame = function(dt) {
      const at = performance.now(), elapsed = (activeRow.now - firstNow) / 1000;
      if (eventNo === 0 && elapsed >= 2 || eventNo === 1 && elapsed >= 7) fire();
      const result = original.frame.call(this, dt); probe.refresh();
      activeRow.updateMs = round(performance.now() - at); return result;
    };
    app.R.render = function(...args) {
      const at = performance.now(); const result = original.render.apply(this, args);
      if (activeRow) activeRow.submitMs = round(performance.now() - at); probe.refresh(); return result;
    };
    const result = await new Promise((resolve, reject) => {
      let timeout = setTimeout(() => reject(Error('FirstFX no timely callbacks')), 22000);
      app.loop = function(now) {
        slot++; firstNow ??= now; probe.setFrame(slot);
        activeRow = { frame: slot, now, elapsed: round(now - firstNow) };
        const at = performance.now(), callsBefore = probe.calls.length, tick = b.netTick || 0;
        try { return original.loop.call(this, now); }
        catch (error) { clearTimeout(timeout); reject(error); }
        finally {
          activeRow.loopMs = round(performance.now() - at); activeRow.steps = (b.netTick || 0) - tick;
          activeRow.glCalls = probe.calls.length - callsBefore; rows.push(activeRow); activeRow = null;
          if (now - firstNow >= 12000) { clearTimeout(timeout); app.manual = true; resolve(true); }
        }
      };
      app.manual = false;
    });
    ensure(result && eventNo === 2, 'FirstFX requires two effects');
    probe.setPhase('after');
    const allCalls = probe.attributed(), liveCalls = allCalls.filter(call => call.phase === 'live');
    ensure(!liveCalls.some(call => ['finish', 'readPixels', 'toDataURL'].includes(call.method)), 'Readback/sync contaminated live timing');
    const withGaps = rows.map((row, i) => ({ ...row, interval: i ? round(row.now - rows[i - 1].now) : null }));
    const metrics = events.map(event => {
      const nearby = withGaps.filter(row => row.frame >= event.frame && row.frame <= event.frame + 12);
      const until = withGaps.filter(row => row.elapsed >= withGaps[event.frame].elapsed && row.elapsed <= withGaps[event.frame].elapsed + 1700);
      const calls = liveCalls.filter(call => call.frame >= event.frame && call.frame <= event.frame + 12);
      return { ...event, followingGaps: nearby.slice(1).map(row => row.interval), window: nearby,
        next1700ms: { intervals: quantiles(until.slice(1).map(row => row.interval)), update: quantiles(until.map(row => row.updateMs || 0)),
          submit: quantiles(until.map(row => row.submitMs || 0)), above33: until.filter(row => row.interval > 33.34).length,
          above80: until.filter(row => row.interval > 80).length },
        calls, links: calls.filter(call => call.method === 'linkProgram').length };
    });
    const resources = performance.getEntriesByType('resource').filter(entry => entry.startTime >= rows[0].now)
      .map(entry => ({ path: new URL(entry.name).pathname, at: round(entry.startTime), ms: round(entry.duration) }));
    return { early: setup.early, viewport: [app.canvas.width, app.canvas.height], seed: 6201,
      setup, effectComparison: 'First actual FX.bigExplosion; second exact spawn recipe replay, same position/blends/flash/decal transform. No global RNG override.',
      recipes: recipes[0].map(item => ({ path: item.path, additive: item.additive,
        particle: Object.fromEntries(Object.entries(item.particle).map(([key, value]) => [key, value?.toArray ? value.toArray() : typeof value === 'function' ? 'production update' : value])) })),
      events: metrics, liveGL: liveCalls, warmGL: allCalls.filter(call => call.phase === 'warm'),
      imageEvents: probe.imageEvents, inventory: probe.inventory(), resources,
      stats: { callbacks: rows.length, intervals: quantiles(withGaps.slice(1).map(row => row.interval)),
        links: liveCalls.filter(call => call.method === 'linkProgram').length, uploads: liveCalls.filter(call => /texImage|texSubImage|texStorage|generateMipmap/.test(call.method)).length,
        readbacks: 0, durationMs: withGaps.at(-1).elapsed },
      longTasks: longTasks.filter(entry => entry.at >= rows[0].now),
      rows: withGaps.filter(row => row.interval > 40 || events.some(event => Math.abs(row.frame - event.frame) <= 12)),
      limitations: 'RAF intervals and GL CPU submission are not display timestamps/GPU durations. Internal driver decode may be deferred and unobservable to HTMLImage.decode instrumentation.' };
  } finally {
    app.manual = true; app.loop = original.loop; b.frame = original.frame; app.R.render = original.render;
    fx.spawn = original.spawn; fx.flash = original.flash; fx.scorch = original.scorch; fx.sheet = original.sheet;
    for (const item of CONFIRMED) if (item.kind === 'sheet') {
      const batch = fx.batches.get(keyOf(item.path, item.additive)); if (batch) batch.mesh.visible = true;
    }
    if (setup?.canvasStyle) Object.assign(app.canvas.style, setup.canvasStyle);
    app.settings.set('gFpsLimit', original.cap); observer.disconnect(); probe.stop(); input.clear();
  }
}
