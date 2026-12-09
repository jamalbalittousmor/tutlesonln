// Local CPU checks: real game modules and PNG dimensions, no browser or WebGL.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { THREE as T, manifest, stats } from './gameModules.mjs';

const game = new URL('../../game/', import.meta.url), images = new Set();
globalThis.Image = class {
  set src(path) {
    images.add(path);
    readFile(new URL(path, game)).then(bytes => {
      assert.equal(bytes.subarray(1, 4).toString(), 'PNG', path);
      this.width = bytes.readUInt32BE(16); this.height = bytes.readUInt32BE(20);
      this.onload?.();
    }).catch(error => this.onerror?.(error));
  }
};
const context = {
  createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }),
  fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, closePath() {},
};
globalThis.window = { addEventListener() {} };
globalThis.document = { addEventListener() {}, createElement: () => ({ getContext: () => context }) };

const { FX, loadFxPack, fxPack } = await import('../../game/js/gfx/effects.js');
const { createWeapon, Projectiles } = await import('../../game/js/game/weapons.js');
const { BattleSync, makeSnapshot } = await import('../../game/js/net/battleNet.js');
const { validSnapshot } = await import('../../game/js/net/snapshot.js');
const { validEvent } = await import('../../game/js/net/protocol.js');
const { audio } = await import('../../game/js/core/audio.js');
const { railEnvelope } = await import('../../game/js/gfx/railFX.js');
const measuredFX = JSON.parse(await readFile(new URL('../../docs/plans/T-062/evidence/stage-4/fx-colors.json', import.meta.url)));
await loadFxPack();
const dt = 1 / 60, gfx = { gDynLights: true, gFx: 'high', gDecals: false };
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} != ${b}`);

function effects(quality = 'modern') {
  const fx = new FX(new T.Scene(), manifest, quality); fx.configure(gfx); return fx;
}
function fixture(id, mod, skin = null) {
  const fx = effects(), muzzle = new T.Vector3(0, 1, 0);
  const tank = { ts: { ...stats.turret(id, mod), skin }, netId: 'tank:1', spawnTime: 0, alive: true, ghost: 0,
    loadout: { hull: 'hornet', hullMod: 3, turret: id, turretMod: mod, paint: 'colormap', skin: null },
    input: {}, body: {}, velocity: new T.Vector3(), turretPart: { muzzles: [{}, {}] },
    turretPivot: { getWorldPosition: out => out.copy(muzzle) },
    worldMuzzle: (i, out = new T.Vector3()) => out.copy(muzzle),
    turretDir: () => new T.Vector3(0, 0, -1), turretRight: out => out.set(1, 0, 0), applyRecoil() {},
  };
  const b = { fx, cfg: {}, netSync: { host: true }, tanks: [tank], events: [], damageCalls: [], healCalls: [],
    physics: { cast: () => null, castAll: () => [], visible: () => true },
    canDamage: (a, o) => !!o.enemy, isAlly: (a, o) => !!o.ally,
    emit(name, event) { if (name === 'netEffect') this.events.push(event); },
    damage(...args) { this.damageCalls.push(args); }, healBy(...args) { this.healCalls.push(args); },
  };
  b.projectiles = new Projectiles(b); tank.weapon = createWeapon(tank, b);
  return { b, tank, w: tank.weapon, fx, muzzle };
}
function target(enemy = true) {
  return { alive: true, ghost: 0, enemy, ally: !enemy, hp: 50, maxHp: 100, radius: 1,
    position: new T.Vector3(0, 1, -6), centerWorld(out) { return out.copy(this.position); } };
}
const live = fx => [...fx.batches.values()].flatMap(b => b.list);
const paths = fx => [...fx.batches.keys()].map(k => k.replace(/\+$/, ''));

// Real network adapter methods and real FX; only the unrelated rigid body/audio/HUD are inert.
function clientFixture(id, mod) {
  const f = fixture(id, mod), { b, tank } = f, zero = new T.Vector3();
  tank.root = new T.Group(); tank.turretPivot = new T.Group(); tank.turretMesh = new T.Group(); tank.root.add(tank.turretPivot);
  tank.turretPart.muzzles = [new T.Vector3(0, 1, 0)];
  tank.worldMuzzle = (i, out = new T.Vector3()) => {
    tank.turretPivot.updateWorldMatrix(true, false); return out.copy(tank.turretPart.muzzles[0]).applyMatrix4(tank.turretPivot.matrixWorld);
  };
  Object.assign(tank, { name: 'QA', team: null, rankIdx: 0, netSpawnTime: 0, isPlayer: true,
    curPos: new T.Vector3(), prevPos: new T.Vector3(), curQuat: new T.Quaternion(), prevQuat: new T.Quaternion(),
    turretYaw: 0, gunPitch: 0, hp: 100, maxHp: 100, deadTime: 0, respawnAt: 0, selfDestructAt: 0,
    input: { throttle: 0, steer: 0, turret: 0, fire: false },
    stats: { kills: 0, deaths: 0, score: 0, flags: 0, returns: 0, damage: 0 }, effects: { dd: 0, da: 0, nitro: 0 }, supplyCd: {}, freeze: 0, burn: 0,
    physicsStep() {}, postStep() {}, setBurnt() {}, setOpacity() {}, setHeadlights() {} });
  tank.body = { linvel: () => zero, angvel: () => zero, setTranslation() {}, setRotation() {}, setLinvel() {}, setAngvel() {},
    setNextKinematicTranslation() {}, setNextKinematicRotation() {} };
  Object.assign(b.physics, { step() {}, setTankGhost() {}, setTankWreck() {} });
  Object.assign(b, { player: tank, netClient: true, netTick: 0, time: 0, roundStart: 0, roundNo: 1, state: 'play', paused: false, timeLeft: null,
    netBoxNo: 0, netMineNo: 0, netProjectileNo: 0, score: { red: 0, blue: 0 }, bonuses: { boxes: [], mines: [] },
    tcam: { mode: 'follow', addShake() {} }, updateAudio() {} });
  const sync = Object.assign(Object.create(BattleSync.prototype), { b, host: false, disposed: false, off: [], replacements: [],
    acc: 0, sendAcc: 0, ownSeq: 0, latest: null, builds: new Map(), correction: new T.Vector3(), boxes: new Map(), mines: new Map(),
    projectiles: new Map(), retiredProjectiles: new Set(), streamSounds: new Map(),
    session: { seq: 0, sendInput() {} }, buffer: { push() {}, pair: () => null },
    history: { add() {}, clear() {}, acknowledge: () => [] } });
  b.netSync = sync;
  return { ...f, sync };
}
const worldSample = (f, projectiles = []) => ({ ...makeSnapshot(f.b, {}, 1), projectiles });
const sourceLight = (fx, owner) => fx.lights.find(l => l.userData.owner === owner && l.intensity > 0);
const litState = fx => fx.lights.filter(l => l.intensity > 0).map(l => ({ pos: l.position.toArray(), color: l.color.toArray(),
  intensity: l.intensity, life: l.userData.life, age: l.userData.t, radius: l.distance }));
function shotState(fx) {
  return { particles: [...fx.batches].flatMap(([path, batch]) => batch.list.map(p => ({ path, pos: p.pos.toArray(), axis: p.axis?.toArray(),
    life: p.life, age: p.t, size: p.size, color: p.color, alpha: p.alpha, frame: p.frame, fadeStart: p.fadeStart }))),
    lights: litState(fx), segments: fx.rail.segments.filter(s => s.age < s.life).map(s => ({ start: s.start.toArray(), end: s.end.toArray(),
      color: s.color.toArray(), age: s.age, life: s.life, key: s.key, radius: s.radius, intensity: s.intensity })) };
}

test('all 36 weapon variants produce valid snapshots through charge, release and idle, including short reload tuning', () => {
  for(const id of stats.TURRETS)for(let mod=0;mod<4;mod++)for(const short of [false,true]){
    const {b,tank,w,fx}=fixture(id,mod), zero=new T.Vector3();
    Object.assign(tank,{name:'QA',team:null,rankIdx:12,loadout:{hull:'hornet',hullMod:3,turret:id,turretMod:mod,paint:'colormap',skin:null},
      curPos:zero,curQuat:new T.Quaternion(),velocity:zero,body:{linvel:()=>zero,angvel:()=>zero},turretYaw:0,gunPitch:0,hp:100,maxHp:100,
      root:{visible:true},spawnTime:0,deadTime:0,respawnAt:0,selfDestructAt:0,stats:{kills:0,deaths:0,score:0,flags:0,returns:0,damage:0},
      effects:{dd:0,da:0,nitro:0},supplyCd:{},freeze:0,burn:0,aimYaw:()=>0,input:{throttle:0,steer:0,turret:0,fire:false}});
    Object.assign(b,{netTick:0,time:0,roundStart:0,roundNo:1,restartAt:0,netBoxNo:0,netMineNo:0,netProjectileNo:0,state:'play',paused:false,timeLeft:null,score:{red:0,blue:0},bonuses:{boxes:[],mines:[]}});
    if(short)w.s={...w.s,reload:.037};
    try {
      for(let i=0;i<1000;i++){
        tank.input.fire=i<150 || i>=300&&i<330; b.netTick++; b.time+=dt;
        w.step(dt,tank.input.fire); w.frame(dt); b.projectiles.step(dt);fx.update(dt);
        assert.ok(Number.isFinite(w.energy()),`${id} m${mod} finite energy at ${i}`);
        assert.ok(validSnapshot(makeSnapshot(b,{},i+1)),`${id} m${mod} short=${short} tick=${i} reload=${w.reload}`);
      }
    }finally{w.dispose();fx.dispose();}
  }
});

test('Rail countdown zero crossing keeps its firing tick and charge does not shorten for tuned cycles',()=>{
  const {w,fx,b}=fixture('railgun',3);
  try{
    w.reload=dt*.25;w.step(dt,true);
    assert.equal(w.reload,0);assert.equal(w.charge,-1,'finishing a timer does not start a new charge in the same tick');
    w.step(dt,true);assert.equal(w.charge,0);w.s={...w.s,reload:.02,charge:.1};
    for(let i=0;i<5;i++)w.step(dt,true);
    assert.equal(b.events.length,0,'no early shot');
    for(let i=0;i<3;i++)w.step(dt,true);
    assert.equal(b.events.length,1);assert.equal(w.reload,0);assert.ok(Number.isFinite(w.energy()));
  }finally{w.dispose();fx.dispose();}
});

test('original single images keep the full UV and aspect; strips still animate', async () => {
  const fx = effects();
  try {
    for (let mod = 0; mod < 4; mod++) {
      for (const [weapon, name, aspect] of [
        ['smoky', 'shot', 105 / 30], ['thunder', 'shot', 130 / 115], ['shaft', 'shot', 60 / 53],
        ['twins', 'shot', 1], ['ricochet', 'shot', 1], ['ricochet', 'fade', 10],
      ]) {
        const path = `fx/${weapon}/m${mod}/${name}.png`, batch = fx.sheet(path);
        await batch.ready;
        assert.equal(batch.frames, 1, path);
        assert.deepEqual(batch.mat.uniforms.uGrid.value.toArray(), [1, 1], path);
        near(batch.aspect, aspect, path + ' aspect');
        fx.spawn(path, { pos: new T.Vector3(), size: 2, life: 1 }); batch.update(.25);
        near(batch.aSize.getX(0), 2 * aspect, path + ' rendered width');
        assert.equal(batch.aFrame.getX(0), 0, path);
      }
    }
    for (const [path, count] of [
      ['fx/smoky/m0/explosion.png', 17], ['fx/thunder/m3/explosion.png', 29],
      ['fx/twins/m1/charge.png', 10], ['fx/twins/m2/fade.png', 12],
      ['fx/ricochet/m3/explosion.png', 20], ['fx/firebird/m1/fireball.png', 10],
      ['fx/freeze/m2/fireball.png', 13],
    ]) {
      const batch = fx.sheet(path); await batch.ready;
      assert.equal(batch.frames, count, path); near(batch.aspect, 1, path + ' frame aspect');
      fx.spawn(path, { pos: new T.Vector3(), size: 1, life: 1 }); batch.update(.25);
      assert.equal(batch.aFrame.getX(0), Math.floor(count * .25), path + ' animation');
    }
  } finally { fx.dispose(); }
});

test('preload covers each used modification of Rail, Shaft and all seven Isida components', async () => {
  for (let mod = 0; mod < 4; mod++) {
    for (const id of ['railgun', 'shaft', 'isida', 'firebird', 'freeze']) {
      const { fx, w } = fixture(id, mod);
      try {
        const files = w.fxFiles().filter(Boolean);
        const required = id === 'railgun' ? ['rail/beam', 'rail/charge1', 'rail/charge2', 'rail/charge3'] :
          id === 'shaft' ? ['shaft/trail'] : id === 'isida' ?
            ['damage_shaft', 'heal_shaft', 'damage_start', 'heal_start', 'damage_end', 'heal_end', 'idle_spark'].map(n => 'isida/' + n) : [];
        for (const part of required) assert.ok(files.includes(`pack:${part}/m${mod}`), `${id} m${mod}: ${part}`);
        if (id === 'shaft' || id === 'firebird') assert.ok(files.includes('pack:' + (id === 'shaft' ? 'shaft/muzzle' : 'flame/muzzle')));
        assert.ok(!files.includes('pack:flame/fire')); assert.ok(!files.includes('pack:freeze/particle'));
        await fx.preload(files);
        for (const file of files) assert.ok(fx.sheet(file).mat.uniforms.map.value.image, file + ' loaded');
      } finally { fx.dispose(); }
    }
  }
  assert.ok(!images.has('assets/fx/' + fxPack()['flame/fire'].file));
  assert.ok(!images.has('assets/fx/' + fxPack()['freeze/particle'].file));
});

test('Twins hits and Ricochet hits/bounces emit their own weapon and fxMod', () => {
  for (const id of ['twins', 'ricochet']) for (let mod = 0; mod < 4; mod++) {
    const { b, w, fx } = fixture(id, mod);
    try {
      w.shoot();
      const shot = b.events.find(e => e.kind === 'shot');
      assert.equal(shot.mod, mod); assert.equal(shot.weapon, id); assert.ok(validEvent(shot));
      const projectile = b.projectiles.list[0], victim = target();
      const hit = { point: victim.position.clone(), normal: new T.Vector3(0, 1, 0) };
      if (id === 'ricochet') projectile.onBounce(projectile, hit);
      projectile.onHit(projectile, hit, victim);
      const impacts = b.events.filter(e => e.kind === 'impact');
      assert.equal(impacts.length, id === 'ricochet' ? 2 : 1);
      for (const event of impacts) { assert.equal(event.weapon, id); assert.equal(event.mod, mod); assert.ok(validEvent(event)); }
      assert.equal(b.damageCalls.length, 1); assert.equal(b.damageCalls[0][3], id);
      assert.ok(b.damageCalls[0][1] >= w.s.dmg[0] && b.damageCalls[0][1] <= w.s.dmg[1]);
    } finally { b.projectiles.clear(); fx.dispose(); }
  }
});

test('network shots select original muzzles and matching pack beams, including legacy events and skins', async () => {
  for (const id of ['smoky', 'thunder', 'twins', 'ricochet', 'railgun', 'shaft']) for (let mod = 0; mod < 4; mod++) {
    const { b, tank, fx } = fixture(id, mod);
    try {
      await fx.preload(tank.weapon.fxFiles().filter(Boolean));
      const sync = { b, find: key => key === tank.netId ? tank : null };
      const event = { kind: 'shot', id: tank.netId, weapon: id, p: [0, 1, 0], d: [0, 0, -1], end: [0, 1, -30] };
      assert.ok(validEvent(event)); BattleSync.prototype.effect.call(sync, event);
      const expected = id === 'railgun' ? `pack:rail/beam/m${mod}` : `fx/${id}/m${mod}/${['twins', 'ricochet'].includes(id) ? 'charge' : 'shot'}.png`;
      assert.ok(fx.sheet(expected).list.length, 'legacy ' + expected);
      if (id === 'railgun' || id === 'shaft') {
        const beamPath = `pack:${id === 'railgun' ? 'rail/beam' : 'shaft/trail'}/m${mod}`;
        const beam = fx.sheet(beamPath).list[0]; assert.ok(beam, beamPath);
        assert.deepEqual(beam.axis.toArray(), [0, 0, -30]);
      }
      fx.clear(); BattleSync.prototype.effect.call(sync, { ...event, mod: 3 });
      const explicit = expected.replace(`/m${mod}`, '/m3'); assert.ok(fx.sheet(explicit).list.length, 'explicit ' + explicit);
    } finally { fx.dispose(); }
  }
  const { b, tank, fx } = fixture('smoky', 0, 'snowman');
  try {
    BattleSync.prototype.effect.call({ b, find: id => id === tank.netId ? tank : null },
      { kind: 'shot', id: tank.netId, weapon: 'smoky', p: [0, 1, 0], d: [0, 0, -1] });
    assert.ok(fx.sheet('fx/smoky/m3/shot.png').list.length, 'skin uses M3 FX');
    fx.clear();
    BattleSync.prototype.effect.call({ b, find: () => null },
      { kind: 'shot', id: 'unknown', weapon: 'smoky', p: [0, 1, 0], d: [0, 0, -1] });
    assert.ok(fx.sheet('fx/smoky/m0/shot.png').list.length, 'missing tank defaults to M0');
  } finally { fx.dispose(); }
});

test('Isida uses mode/mod textures while retaining damage, healing, lock range and spark motion', async () => {
  for (let mod = 0; mod < 4; mod++) for (const enemy of [true, false]) {
    const { b, w, tank, fx } = fixture('isida', mod), victim = target(enemy);
    try {
      b.tanks.push(victim); await fx.preload(w.fxFiles());
      w.step(.1, true); assert.equal(w.target, victim); assert.equal(w.healMode, !enemy);
      near(w.fuel, 1 - .1 / w.s.fuel, 'fuel');
      assert.equal(b.damageCalls.length, enemy ? 1 : 0); assert.equal(b.healCalls.length, enemy ? 0 : 1);
      near((enemy ? b.damageCalls : b.healCalls)[0][1], (enemy ? w.s.dps : w.s.heal) * .1, 'tick');
      w.frame(dt);
      const mode = enemy ? 'damage' : 'heal', base = `pack:isida/${mode}`;
      const sparks = fx.sheet(`${base}_start/m${mod}`).list;
      assert.ok(sparks.some(p => p.update), 'textured moving spark');
      assert.ok(sparks.some(p => !p.update), 'textured muzzle');
      const axis = fx.sheet(`${base}_shaft/m${mod}`).list[0];
      assert.deepEqual(axis.pos.clone().add(axis.axis).toArray(), victim.position.toArray());
      assert.ok(fx.sheet(`${base}_end/m${mod}`).list.length, 'textured contact');
      assert.ok(!paths(fx).includes('proc:glow'), 'pack covers the complete active effect');
      const moving = sparks.find(p => p.update), initial = moving.pos.clone();
      victim.position.x = 1; fx.update(.1);
      assert.ok(moving.pos.distanceTo(initial) > .1, 'existing moving spark update still runs');
      assert.ok(live(fx).every(p => p.pos.toArray().every(Number.isFinite)));
      assert.equal(b.damageCalls.length + b.healCalls.length, 1, 'frame never applies combat');
      // Existing lock has the wider 1.15 * maxDist + radius range, then releases.
      victim.position.set(0, 1, -(w.s.maxDist * 1.1)); w.step(.1, true); assert.equal(w.target, victim);
      victim.position.z = -(w.s.maxDist * 1.15 + victim.radius + .1); w.step(.1, true); assert.equal(w.target, null);
      fx.clear(); w.spray = 0; w.frame(dt);
      assert.ok(fx.sheet(`pack:isida/idle_spark/m${mod}`).list.length, 'idle uses its own texture');
      w.step(.1, false); const count = live(fx).length; w.frame(dt); assert.equal(live(fx).length, count);
      fx.update(1); assert.equal(live(fx).length, 0);
      assert.equal(tank.weapon, w);
    } finally { fx.dispose(); }
  }
});

test('Isida axis, muzzle and contact opacity stay bounded from 30 to 240 FPS', () => {
  for (const fps of [30, 60, 144, 240]) {
    const { w, fx } = fixture('isida', 0);
    try {
      w.active = true; w.target = target();
      for (let i = 0; i < fps / 2; i++) { w.frame(1 / fps); fx.update(1 / fps); }
      const opacity = path => fx.sheet(path).list.filter(p => !p.update).reduce((sum, p) => sum + p.alpha, 0);
      for (const path of ['pack:isida/damage_shaft/m0', 'pack:isida/damage_start/m0']) {
        const alpha = opacity(path); assert.ok(alpha > .6 && alpha <= .81, `${path} at ${fps} FPS: ${alpha}`);
      }
      const contact = opacity('pack:isida/damage_end/m0');
      assert.ok(contact > .375 && contact <= .51, `contact at ${fps} FPS: ${contact}`);
    } finally { fx.dispose(); }
  }
});

test('Isida-only axis transform and V wrapping leave rail, trail and ordinary sprites unchanged', async () => {
  const fx = effects();
  try {
    for (let mod = 0; mod < 4; mod++) for (const mode of ['heal', 'damage']) {
      const batch = fx.sheet(`pack:isida/${mode}_shaft/m${mod}`); await batch.ready;
      assert.equal(batch.mat.uniforms.uAxisVAspect.value, fxPack()[`isida/${mode}_shaft/m${mod}`].aspect);
      assert.equal(batch.mat.uniforms.map.value.wrapT, T.RepeatWrapping);
      assert.deepEqual(batch.mat.uniforms.uGrid.value.toArray(), [1, 1]);
    }
    for (const path of ['pack:rail/beam/m0', 'pack:shaft/trail/m2', 'pack:isida/heal_start/m3', 'fx/smoky/m1/shot.png', 'proc:beam']) {
      const batch = fx.sheet(path); await batch.ready;
      assert.equal(batch.mat.uniforms.uAxisVAspect.value, 0, path);
      assert.equal(batch.mat.uniforms.map.value.wrapT, T.ClampToEdgeWrapping, path);
    }
  } finally { fx.dispose(); }
});

test('missing pack keeps procedural Isida sparks and network beam fallbacks usable', () => {
  for (const id of ['isida', 'railgun', 'shaft']) {
    const { b, tank, w, fx } = fixture(id, 2);
    try {
      fx.has = () => false;
      if (id === 'isida') {
        b.tanks.push(target()); w.step(.1, true); w.frame(dt);
        assert.deepEqual(paths(fx), ['proc:glow']);
        assert.ok(live(fx).some(p => p.update));
      } else {
        BattleSync.prototype.effect.call({ b, find: key => key === tank.netId ? tank : null },
          { kind: 'shot', id: tank.netId, weapon: id, p: [0, 1, 0], d: [0, 0, -1], end: [0, 1, -20] });
        assert.ok(fx.sheet('proc:beam').list.length);
        assert.ok(!paths(fx).some(p => p.startsWith('pack:')));
      }
      fx.update(dt); assert.ok(live(fx).every(p => p.pos.toArray().every(Number.isFinite)));
    } finally { fx.dispose(); }
  }
});

test('flame lights retain two centroids and a twelve-light pool; disabling is immediate and reversible', () => {
  const fx = effects(), owner = {};
  try {
    assert.equal(fx.lights.length, 12);
    for (const [x, age] of [[2, .1], [4, .1], [10, .6], [14, .6]]) {
      const p = fx.spawn('proc:glow', { pos: new T.Vector3(x, 1, 0), vel: new T.Vector3(1, 0, 0), size: 1, life: 1, lightGroup: owner }); p.t = age;
    }
    fx.update(.05);
    const group = fx.flames.get(owner), lights = group.owners.map(o => fx.lights.find(l => l.userData.owner === o));
    assert.ok(lights.every(l => l.intensity > 0)); near(lights[0].position.x, 3.05, 'young centroid'); near(lights[1].position.x, 12.05, 'old centroid');
    assert.equal(fx.lights.filter(l => l.intensity > 0).length, 2);
    const burstOwner = {}; fx.flash(new T.Vector3(), 0xffffff, 100, .5, 10, burstOwner);
    fx.configure({ ...gfx, gDynLights: false });
    assert.ok(fx.lights.every(l => l.intensity === 0 && l.userData.t >= l.userData.life), 'off before update');
    fx.update(.02); assert.ok(fx.lights.every(l => l.intensity === 0), 'centroids cannot relight while disabled');
    assert.equal(fx.flames.get(owner).particles.length, 4, 'live particles survive the switch');
    fx.configure(gfx); fx.update(.02);
    assert.equal(fx.lights.filter(l => l.intensity > 0).length, 2, 'only living flame sources resume');
    assert.ok(!fx.lights.some(l => l.userData.owner === burstOwner), 'old burst cannot resume');
    for (let i = 0; i < 30; i++) fx.flash(new T.Vector3(i, 0, 0), 0xffffff, 10, .1, 10, {});
    assert.equal(fx.lights.length, 12); assert.equal(fx.scene.children.filter(o => o.isPointLight).length, 12);
    for (let i = 0; i < 125; i++) fx.update(dt);
    assert.equal(fx.flames.size, 0); assert.ok(fx.lights.every(l => l.intensity === 0));
    fx.clear(); assert.equal(live(fx).length, 0);
  } finally { fx.dispose(); }
  const classic = effects('classic');
  try {
    assert.equal(classic.lights.length, 0); classic.lit = true;
    assert.doesNotThrow(() => classic.flash(new T.Vector3()), 'empty pool is safe even when lighting flags change');
  } finally { classic.dispose(); }
});

test('Rail M0-M3 share identical offline, host and guest presentation and complete shot metadata', async () => {
  for (let mod = 0; mod < 4; mod++) {
    const host = fixture('railgun', mod), offline = fixture('railgun', mod), guest = clientFixture('railgun', mod);
    try {
      for (const f of [host, offline, guest]) { f.b.netTick = 420; f.tank.spawnTime = 3.25; await f.fx.preload(f.w.fxFiles()); }
      offline.b.netSync = null;
      host.w.shoot(); offline.w.shoot();
      const event = host.b.events.find(e => e.kind === 'shot');
      assert.ok(validEvent(event));
      assert.deepEqual([event.fxV, event.generation, event.shotSeq, event.tick, event.mod], [1, 3.25, 1, 420, mod]);
      assert.deepEqual(event.end, [0, 1, -host.w.s.maxDist]);
      guest.sync.latest = { tick: 420 }; guest.sync.effect(event);
      assert.deepEqual(shotState(host.fx), shotState(offline.fx), 'offline uses the host presenter');
      assert.deepEqual(shotState(host.fx), shotState(guest.fx), 'guest consumes the computed host endpoints');
      assert.deepEqual(shotState(host.fx).segments[0].color, measuredFX.railBeam[mod].normalized);
      assert.equal(live(host.fx).length, 3, 'one straight strip, one core, one muzzle burst');
      assert.equal(litState(host.fx).length, 1, 'one strong muzzle peak');
      near(litState(host.fx)[0].intensity, 34, 'peak');
      assert.equal(offline.b.events.length, 0, 'offline needs no transport');
      const endpoints = shotState(host.fx).segments.map(s => [s.start, s.end]);
      host.muzzle.set(20, 4, 5); host.fx.update(.1);
      assert.deepEqual(shotState(host.fx).segments.map(s => [s.start, s.end]), endpoints, 'old shot does not follow its tank');
      host.w.reset(); host.tank.spawnTime = 7; host.b.netTick++; host.w.shoot();
      const next = host.b.events.filter(e => e.kind === 'shot')[1];
      assert.equal(next.shotSeq, 2, 'reset/spawn does not reuse the weapon sequence'); assert.equal(next.generation, 7);
    } finally { for (const f of [host, offline, guest]) { f.w.dispose(); f.fx.dispose(); } }
  }
});

test('tagged shots are atomic and strictly validated while legacy payloads stay compatible', () => {
  const legacy = { kind: 'shot', id: 'tank:1', weapon: 'railgun', p: [0, 1, 0], d: [0, 0, -1], end: [0, 1, -30] };
  const event = { ...legacy, fxV: 1, generation: 12.375, shotSeq: 0, tick: 0 };
  assert.ok(validEvent(legacy)); assert.ok(validEvent(event));
  assert.ok(validEvent({ ...event, generation: 'spawn:2_m3' }));
  for (const field of ['fxV', 'generation', 'shotSeq', 'tick', 'end']) {
    const partial = { ...event }; delete partial[field]; assert.equal(validEvent(partial), false, 'missing ' + field);
  }
  for (const partial of [{ fxV: 1 }, { generation: 0 }, { shotSeq: 1 }, { tick: 1 }, { fxV: undefined }]) {
    assert.equal(validEvent({ ...legacy, ...partial }), false, JSON.stringify(partial));
  }
  for (const change of [
    { fxV: 0 }, { fxV: 2 }, { fxV: '1' }, { generation: Infinity }, { generation: NaN }, { generation: null },
    { generation: -.01 }, { generation: 1e9 + 1 },
    { generation: '' }, { generation: 'x'.repeat(101) }, { generation: 'bad\nspawn' }, { generation: [] },
    { shotSeq: -.1 }, { shotSeq: -1 }, { shotSeq: .5 }, { shotSeq: Number.MAX_SAFE_INTEGER + 1 },
    { tick: -1 }, { tick: .5 }, { tick: Infinity }, { tick: Number.MAX_SAFE_INTEGER + 1 },
    { end: [0, NaN, 0] }, { p: [1, 2] }, { d: [0, 0, Infinity] }, { mod: 4 },
  ]) assert.equal(validEvent({ ...event, ...change }), false, JSON.stringify(change));
  const twins = { ...event, weapon: 'twins' };
  assert.ok(validEvent(twins)); delete twins.end; assert.equal(validEvent(twins), false, 'tagged endpoints are mandatory for every shot');
  const impact = { kind: 'impact', weapon: 'twins', mod: 3, p: [0, 1, 0], n: [0, 1, 0], projectileId: 'projectile:7' };
  assert.ok(validEvent(impact)); assert.equal(validEvent({ ...impact, projectileId: '' }), false);
});

test('offline Rail assigns stable distinct tank identities without a network adapter', () => {
  const { b, tank, w, fx } = fixture('railgun', 0);
  try {
    w.dispose(); delete tank.netId; b.netSync = null;
    const first = createWeapon(tank, b), secondTank = { ...tank, fxId: undefined }, second = createWeapon(secondTank, b);
    tank.weapon = first; secondTank.weapon = second; first.shoot(); second.shoot();
    const segments = fx.rail.segments.filter(s => s.age < s.life);
    assert.equal(segments.length, 2); assert.notEqual(segments[0].key, segments[1].key);
    assert.ok(validEvent(first.networkShot(tank.worldMuzzle(0), tank.turretDir(), new T.Vector3(0, 1, -30))));
    const recreated = createWeapon(tank, b); assert.equal(recreated.fxId, first.fxId, 'identity belongs to the tank');
    first.dispose(); second.dispose(); recreated.dispose();
  } finally { fx.dispose(); }
});

test('Rail duplicates and late packets retain event age without restarting flash, audio or recoil', t => {
  const f = clientFixture('railgun', 3), { sync, fx, tank, b } = f, sounds = [];
  t.mock.method(audio, 'play', (...args) => sounds.push(args));
  const event = { kind: 'shot', id: tank.netId, weapon: 'railgun', mod: 3, fxV: 1, generation: 0, shotSeq: 1, tick: 100,
    p: [0, 1, 0], d: [0, 0, -1], end: [0, 1, -45] };
  try {
    b.netTick = 999999; sync.latest = { tick: 112 }; sync.effect(event);
    const beam = fx.sheet('pack:rail/beam/m3').list[0], core = fx.sheet('proc:beam').list[0];
    near(beam.t, .2, 'latest snapshot gives age'); near(core.t, .2, 'late core phase');
    assert.equal(litState(fx).length, 0, 'a .2s-late packet has no muzzle flash');
    assert.equal(live(fx).length, 2); assert.equal(sounds.length, 1);
    const count = live(fx).length; tank.kick = 0; sync.effect(event);
    assert.equal(live(fx).length, count); assert.equal(sounds.length, 1); assert.equal(tank.kick, 0, 'duplicate gives no new recoil');
    fx.update(.22); assert.equal(fx.sheet('proc:beam').list.length, 0, 'core ends at .42s event age');
    assert.equal(fx.sheet('pack:rail/beam/m3').list.length, 1);
    fx.update(.38); assert.equal(live(fx).length, 0); assert.ok(fx.rail.segments.every(s => s.age >= s.life));
    sync.latest = { tick: 148 }; sync.effect({ ...event, shotSeq: 2 });
    assert.equal(live(fx).length, 0, 'age .8 does not create anything'); assert.equal(sounds.length, 1);
    sync.latest = { tick: 100 }; sync.effect({ ...event, shotSeq: 2 });
    assert.equal(live(fx).length, 0, 'even a changed timeline cannot revive a seen expired event');
    sync.latest = { tick: 106 }; sync.effect({ ...event, shotSeq: 3 });
    const flash = fx.lights.find(l => l.intensity > 0);
    assert.ok(flash); near(flash.userData.t, .1, 'partly late flash retains original age');
    assert.ok(flash.intensity < 34 && flash.intensity > 0); fx.update(.06);
    assert.equal(flash.intensity, 0, 'flash ends at .16s, without a new full lifetime');
    fx.clear(); sync.latest = null; sync.effect({ ...event, shotSeq: 4 });
    near(fx.sheet('pack:rail/beam/m3').list[0].t, 0, 'no snapshot means age zero');
    fx.clear(); const { fxV, generation, shotSeq, tick, ...legacy } = event;
    sync.effect(legacy); sync.effect(legacy); assert.equal(fx.sheet('pack:rail/beam/m3').list.length, 2, 'legacy still plays without promised deduplication');
  } finally { fx.dispose(); }
});

test('Rail segment pool is fixed, tuple identities do not collide and degenerate endpoints remain finite', () => {
  const fx = effects(), pool = fx.rail.segments, entries = pool.slice();
  const event = { id: 'tank:1', mod: 1, fxV: 1, generation: 1, shotSeq: 1, tick: 10, p: [2, 3, 4], end: [2, 3, 4] };
  try {
    assert.ok(fx.rail.shot(event)); assert.ok(fx.rail.shot({ ...event, generation: '1' }), 'string generation differs from number');
    assert.ok(fx.rail.shot({ ...event, id: 'tank', generation: '1:1' }));
    for (let i = 2; i < 30; i++) fx.rail.shot({ ...event, shotSeq: i, end: [2, 3, 4 - i * 20] });
    assert.equal(fx.rail.segments, pool); assert.equal(pool.length, 8);
    assert.ok(pool.every((s, i) => s === entries[i] && s.life === .8 && s.radius === 4.2 && s.intensity === 1.25));
    assert.ok(pool.every(s => [...s.start, ...s.end, ...s.color].every(Number.isFinite)));
    assert.ok(live(fx).every(p => [...p.pos, ...(p.axis || [])].every(Number.isFinite)));
    let last = 1;
    for (const age of [0, .05, .2, .42, .79, .8, 1]) { const value = railEnvelope(age); assert.ok(value >= 0 && value <= last); last = value; }
    near(railEnvelope(0), 1, 'initial envelope'); near(railEnvelope(.8), 0, 'expired envelope');
    fx.clear(); assert.ok(pool.every(s => s.age >= s.life)); assert.equal(live(fx).length, 0); assert.equal(litState(fx).length, 0);
    assert.equal(fx.scene.userData.railFX, fx);
  } finally { fx.dispose(); }
  assert.equal(fx.scene.userData.railFX, undefined);
});

test('Rail M0-M3 charge restores snapshot phase, advances between samples and follows the guest muzzle', () => {
  for (let mod = 0; mod < 4; mod++) {
    const f = clientFixture('railgun', mod), { b, sync, w, tank, fx } = f;
    const sample = (tick, phase, x = 0) => {
      const s = worldSample(f); s.tick = tick; s.tanks[0].w.charge = phase; s.tanks[0].p[0] = x;
      sync.latest = s; sync.applyTank(tank, s.tanks[0]);
    };
    try {
      sample(118, .3); sync.clientFrame(dt); fx.update(dt);
      const q = fx.rail.charges.get(w), initial = live(fx).slice(), light = sourceLight(fx, q.owner);
      assert.ok(light); assert.deepEqual(light.color.toArray(), measuredFX.railCharge[mod].normalized);
      assert.equal(initial.length, 4, 'one persistent set of charge layers'); near(q.age, .3 + dt, 'restored phase');
      const phase = q.age, firstIntensity = light.intensity;
      for (let i = 0; i < 3; i++) { sync.clientFrame(dt); fx.update(dt); }
      assert.ok(q.age > phase); assert.ok(light.intensity !== firstIntensity, 'charge advances between snapshots');
      const beforeSample = q.age; sample(122, 22 * dt, 2); sync.clientFrame(dt); fx.update(dt);
      assert.equal(fx.rail.charges.get(w), q); assert.ok(q.age >= beforeSample, 'sample never rewinds presentation');
      assert.deepEqual(live(fx), initial, 'new snapshot does not respawn layers');
      const muzzle = tank.worldMuzzle(0);
      assert.ok(muzzle.x > 0 && muzzle.x < 2, 'client correction moves the muzzle smoothly');
      for (const p of initial) assert.deepEqual(p.pos.toArray(), muzzle.toArray(), 'charge and light follow the same muzzle');
      assert.deepEqual(light.position.toArray(), muzzle.toArray());
      assert.ok(light.intensity >= 0 && light.intensity <= 2.86, 'bounded oscillation');
      assert.equal(b.damageCalls.length, 0); assert.equal(b.events.length, 0, 'guest frame cannot invent a shot');
      const beforeCancel = light.intensity;
      sample(126, -1); sync.clientFrame(.02); fx.update(.02);
      assert.equal(fx.rail.charges.size, 0); assert.ok(initial.some(p => p.alpha > 0), 'cancel uses a soft tail');
      assert.ok(light.intensity > 0 && light.intensity < beforeCancel);
      fx.update(.04); assert.ok(initial.every(p => p.t >= p.life)); assert.equal(sourceLight(fx, q.owner), undefined);
      assert.equal(live(fx).length, 0, 'cancellation ends within .06s');
    } finally { w.dispose(); fx.dispose(); }
  }
});

test('Rail death, replacement, reset and disposal release charge ownership within their lifetime', () => {
  for (const action of ['death', 'replacement', 'reset', 'dispose', 'clear']) {
    const { tank, w, fx } = fixture('railgun', 3);
    try {
      w.charge = w.s.charge * .7; w.frame(dt); fx.update(dt);
      const q = fx.rail.charges.get(w), particles = live(fx).slice(), light = sourceLight(fx, q.owner);
      assert.ok(light);
      if (action === 'death') tank.alive = false;
      if (action === 'replacement') tank.weapon = {};
      if (action === 'reset') w.reset();
      if (action === 'dispose') w.dispose();
      if (action === 'clear') fx.clear();
      if (action === 'dispose' || action === 'clear') {
        assert.equal(sourceLight(fx, q.owner), undefined, action + ' releases immediately');
        assert.ok(particles.every(p => p.t >= p.life));
      } else {
        fx.update(.02); assert.ok(light.intensity > 0 && particles.some(p => p.alpha > 0), action + ' soft tail');
        const mid = light.intensity; fx.update(.02); assert.ok(light.intensity < mid);
        fx.update(.02); assert.equal(sourceLight(fx, q.owner), undefined); assert.ok(particles.every(p => p.t >= p.life));
      }
      assert.equal(fx.rail.charges.size, 0); assert.equal(fx.rail.tails.size, 0);
    } finally { w.dispose(); fx.dispose(); }
  }
});

test('remote Rail follows interpolated snapshots; receive rejects stale samples and a loadout change cancels charge', t => {
  const f = clientFixture('railgun', 1), { sync, tank, w, fx } = f;
  tank.isPlayer = false;
  const sample = (seq, tick, phase, x) => {
    const s = worldSample(f); s.seq = seq; s.tick = tick; s.tanks[0].w.charge = phase; s.tanks[0].p[0] = x;
    assert.ok(validSnapshot(s)); return s;
  };
  try {
    const a = sample(1, 100, .2, 0), b = sample(2, 104, .2 + 4 * dt, 4);
    sync.receive(a); sync.receive(b);
    const pair = { a, b, alpha: .5 }; sync.buffer.pair = () => pair;
    sync.clientFrame(dt); fx.update(dt);
    const q = fx.rail.charges.get(w), light = sourceLight(fx, q.owner);
    near(light.position.x, 2, 'halfway muzzle'); near(q.pos.x, 2, 'halfway charge');
    pair.alpha = .75; sync.clientFrame(dt); fx.update(dt);
    assert.equal(fx.rail.charges.get(w), q); near(light.position.x, 3, 'three-quarter muzzle');
    sync.receive(a); assert.equal(sync.latest, b, 'older sequence is ignored');
    sync.receive(sample(3, 99, .1, 10)); assert.equal(sync.latest, b, 'new sequence cannot rewind tick');
    const c = sample(3, 108, -1, 4); sync.receive(c); fx.update(.03);
    assert.equal(fx.rail.charges.size, 0); assert.ok(light.intensity > 0);
    fx.update(.03); assert.equal(sourceLight(fx, q.owner), undefined);
    const next = sample(4, 200, .2, 4); sync.receive(next); sync.buffer.pair = () => null; sync.clientFrame(dt); fx.update(dt);
    assert.equal(fx.rail.charges.size, 1);
    let rebuilds = 0; t.mock.method(sync, 'prepareRebuild', () => { rebuilds++; return true; });
    const changed = sample(5, 204, .2 + 4 * dt, 4); changed.tanks[0].card.loadout.turret = 'twins';
    sync.receive(changed); sync.clientFrame(dt); fx.update(.06);
    assert.equal(rebuilds, 1); assert.equal(fx.rail.charges.size, 0); assert.equal(fx.rail.tails.size, 0);
  } finally { w.dispose(); fx.dispose(); }
});

test('a shot and stale charge samples cannot restart the old charge, and a newer charge still works', () => {
  const f = clientFixture('railgun', 2), { sync, fx, w, tank } = f;
  const sample = (tick, phase, alive = true) => {
    const s = worldSample(f); s.tick = tick; s.tanks[0].w.charge = phase; s.tanks[0].alive = alive;
    sync.latest = s; sync.applyTank(tank, s.tanks[0]);
  };
  try {
    sample(130, .5); sync.clientFrame(dt); fx.update(dt); assert.equal(fx.rail.charges.size, 1);
    const event = { kind: 'shot', id: tank.netId, weapon: 'railgun', fxV: 1, generation: 0, shotSeq: 1, tick: 166, mod: 2,
      p: [0, 1, 0], d: [0, 0, -1], end: [0, 1, -45] };
    sync.latest = { tick: 166 }; sync.effect(event); assert.equal(fx.rail.charges.size, 0);
    sample(150, 50 * dt); sync.clientFrame(dt); fx.update(dt);
    assert.equal(fx.rail.charges.size, 0, 'old positive sample cannot relight after shot');
    sample(200, .2); sync.clientFrame(dt); fx.update(dt); assert.equal(fx.rail.charges.size, 1, 'newer start tick can charge');
    sample(204, .2 + 4 * dt, false); sync.clientFrame(dt); fx.update(.06);
    assert.equal(fx.rail.charges.size, 0); assert.equal(fx.rail.tails.size, 0, 'death snapshot stops presentation');
    sample(240, .4); sync.clientFrame(dt); fx.update(dt);
    sync.dispose(); assert.equal(fx.rail.charges.size, 0); assert.equal(fx.rail.tails.size, 0, 'leaving network battle releases immediately');
  } finally { w.dispose(); fx.dispose(); }
});

test('new Rail presentation consumes no RNG after resource prewarm', async t => {
  const f = fixture('railgun', 3), fx = f.fx;
  try {
    await fx.preload([...f.w.fxFiles(), 'proc:glow', 'proc:beam']);
    let calls = 0; t.mock.method(Math, 'random', () => { calls++; return .25; });
    f.w.charge = .3; f.w.frame(dt); fx.update(dt); f.w.stopLoops(); fx.update(.06);
    const event = { id: f.tank.netId, mod: 3, fxV: 1, generation: 0, shotSeq: 1, tick: 100, p: [0, 1, 0], end: [0, 1, -500] };
    fx.rail.shot(event); fx.rail.shot(event); fx.rail.shot({ ...event, shotSeq: 2 }, .2); fx.rail.shot({ ...event, shotSeq: 3 }, .8);
    fx.update(.8); fx.clear();
    assert.equal(calls, 0, 'charge, cancellation, every shot age and clear consume no RNG');
  } finally { f.w.dispose(); fx.dispose(); }
});

test('Rail keeps raycast endpoints, one damage roll, penetration, allies, recoil and sound', async t => {
  const { b, tank, w, fx } = fixture('railgun', 2), first = target(), ally = target(false), second = target(), behind = target();
  const hit = (target, z) => ({ point: new T.Vector3(0, 1, z), normal: new T.Vector3(0, 0, 1), owner: target ? { tank: target } : { kind: 'static' } });
  const wall = hit(null, -20), casts = [], impacts = [], recoils = [], sounds = [];
  b.physics.castAll = (...args) => { casts.push(args); return [hit(first, -5), hit(ally, -8), hit(first, -9), hit(second, -12), wall, hit(behind, -25)]; };
  b.impact = (...args) => impacts.push(args); tank.applyRecoil = (...args) => recoils.push(args);
  try {
    await fx.preload([...w.fxFiles(), 'proc:glow', 'proc:beam']);
    let rolls = 0; t.mock.method(Math, 'random', () => { rolls++; return .25; });
    t.mock.method(audio, 'has', () => false); t.mock.method(audio, 'play', (...args) => sounds.push(args));
    w.shoot();
    const base = w.s.dmg[0] + .25 * (w.s.dmg[1] - w.s.dmg[0]);
    assert.equal(rolls, 1, 'same single combat damage roll'); assert.equal(casts.length, 1);
    assert.equal(casts[0][2], w.s.maxDist); assert.equal(casts[0][3].exclude, tank.body); assert.equal(casts[0][3].shot, true);
    assert.deepEqual(b.damageCalls.map(c => c[0]), [first, second], 'duplicates, allies and targets behind the wall receive no damage');
    near(b.damageCalls[0][1], base, 'first damage'); near(b.damageCalls[1][1], base * w.s.penetration, 'penetration after ally');
    near(b.damageCalls[0][4].impulse, w.s.impulse, 'first impulse'); near(b.damageCalls[1][4].impulse, w.s.impulse * w.s.penetration, 'second impulse');
    assert.equal(impacts.length, 1); assert.equal(impacts[0][2], 'rail'); assert.equal(recoils.length, 1); assert.equal(recoils[0][1], w.s.recoil);
    assert.deepEqual(b.events[0].end, wall.point.toArray()); assert.equal(sounds[0][0], 'railShot');
    const damageCount = b.damageCalls.length; w.frame(dt); fx.update(.1); assert.equal(b.damageCalls.length, damageCount);
    b.physics.cast = () => wall; w.shoot(); assert.equal(casts.length, 1, 'muzzle obstruction still bypasses castAll');
    assert.equal(b.damageCalls.length, damageCount); assert.deepEqual(b.events[1].end, wall.point.toArray()); assert.equal(rolls, 2);
  } finally { w.dispose(); fx.dispose(); }
});

test('Twins M0-M3 light follows host projectile and stops on hit, expiry and clear without repainting PNGs', async t => {
  t.mock.method(audio, 'play', () => null);
  for (let mod = 0; mod < 4; mod++) {
    const { b, w, fx } = fixture('twins', mod);
    try {
      await fx.preload(w.fxFiles()); w.shoot();
      const p = b.projectiles.list[0], light = sourceLight(fx, p), original = p.vis[0];
      assert.ok(light); assert.deepEqual(light.color.toArray(), measuredFX.twinsProjectile[mod].normalized);
      assert.equal(original.color, undefined, 'original PNG is unmodified');
      assert.deepEqual(sourceLight(fx, w).color.toArray(), light.color.toArray(), 'muzzle uses the same hue');
      const start = light.position.clone(); b.projectiles.step(dt); fx.update(dt);
      assert.equal(sourceLight(fx, p), light); assert.ok(light.position.distanceTo(start) > 0);
      assert.deepEqual(light.position.toArray(), p.pos.toArray()); assert.deepEqual(original.pos.toArray(), p.pos.toArray());
      const victim = target(), point = p.pos.clone(), normal = new T.Vector3(0, 1, 0);
      b.physics.cast = () => ({ point, normal, owner: { tank: victim } }); b.projectiles.step(dt);
      assert.equal(sourceLight(fx, p), undefined); assert.equal(b.projectiles.list.length, 0); assert.equal(original.life, original.t);
      const impact = b.events.find(e => e.kind === 'impact'); assert.equal(impact.projectileId, p.netId); assert.ok(validEvent(impact));
      const burst = fx.lights.find(l => l.intensity > 0 && !l.userData.owner && l.userData.i0 === 10);
      assert.deepEqual(burst.color.toArray(), measuredFX.twinsProjectile[mod].normalized); assert.equal(b.damageCalls.length, 1);
      b.physics.cast = () => null; w.shoot(); const expired = b.projectiles.list[0]; expired.maxDist = .01; b.projectiles.step(dt);
      assert.equal(sourceLight(fx, expired), undefined); assert.equal(b.projectiles.list.length, 0);
      w.shoot(); const cleared = b.projectiles.list[0]; b.projectiles.clear(); assert.equal(sourceLight(fx, cleared), undefined);
      assert.equal(fx.lights.length, 12); assert.equal(fx.scene.children.filter(o => o.isPointLight).length, 12);
    } finally { b.projectiles.clear(); fx.dispose(); }
  }
});

test('Twins guest uses snapshot mod and one moving position; impact/removal/stale snapshot/exit release owner light', () => {
  for (let mod = 0; mod < 4; mod++) {
    const f = clientFixture('twins', mod), { sync, fx } = f;
    const data = { id: 'projectile:7', weapon: 'twins', mod, p: [1, 2, 3], d: [0, 0, -1], speed: 20 };
    try {
      sync.applyWorld(worldSample(f, [data])); const p = sync.projectiles.get(data.id), light = sourceLight(fx, p);
      assert.ok(light); assert.deepEqual(light.color.toArray(), measuredFX.twinsProjectile[mod].normalized); assert.equal(p.sprite.color, undefined);
      sync.clientFrame(dt); fx.update(dt);
      assert.equal(sourceLight(fx, p), light); near(p.pos.z, 3 - 20 * dt, 'guest extrapolation');
      assert.deepEqual(light.position.toArray(), p.pos.toArray()); assert.deepEqual(p.sprite.pos.toArray(), p.pos.toArray());
      sync.applyWorld(worldSample(f, [{ ...data, p: [2, 3, -1] }])); assert.deepEqual(light.position.toArray(), [2, 3, -1]);
      const event = { kind: 'impact', projectileId: data.id, weapon: 'twins', mod, tank: false, p: [2, 3, -2], n: [0, 1, 0] };
      sync.effect(event); assert.equal(sourceLight(fx, p), undefined); assert.equal(sync.projectiles.size, 0);
      const burst = fx.lights.find(l => l.intensity > 0 && !l.userData.owner && l.userData.i0 === 10);
      assert.deepEqual(burst.color.toArray(), measuredFX.twinsProjectile[mod].normalized);
      sync.applyWorld(worldSample(f, [data])); assert.equal(sync.projectiles.size, 0, 'snapshot from before impact cannot revive it');
      sync.applyWorld(worldSample(f, [{ ...data, id: 'projectile:8' }])); const removed = sync.projectiles.get('projectile:8');
      sync.applyWorld(worldSample(f)); assert.equal(sourceLight(fx, removed), undefined, 'snapshot removal is immediate');
      sync.applyWorld(worldSample(f, [{ ...data, id: 'projectile:9' }])); const stale = sync.projectiles.get('projectile:9');
      sync.clientFrame(.1); sync.clientFrame(.03); assert.equal(sourceLight(fx, stale), undefined, 'no light survives the .12s extrapolation bound');
      sync.applyWorld(worldSample(f, [{ ...data, id: 'projectile:9' }])); assert.ok(sourceLight(fx, stale), 'fresh authoritative position resumes light');
      sync.dispose(); assert.equal(sourceLight(fx, stale), undefined); assert.equal(stale.sprite.life, stale.sprite.t);
      assert.equal(fx.lights.length, 12);
    } finally { fx.dispose(); }
  }
});

test('Twins snapshots preserve the actual FX mod for skins and projectile presentation adds no damage RNG', async t => {
  const f = fixture('twins', 0, 'snowman'), { b, w, fx } = f;
  try {
    await fx.preload(w.fxFiles()); t.mock.method(audio, 'play', () => null);
    let rolls = 0; t.mock.method(Math, 'random', () => { rolls++; return .25; });
    w.shoot(); b.projectiles.step(dt); fx.update(dt); assert.equal(rolls, 0, 'projectile/muzzle light adds no RNG');
    const p = b.projectiles.list[0]; assert.equal(makeSnapshot({ ...b, tanks: [], bonuses: { boxes: [], mines: [] } }, {}, 1).projectiles[0].mod, 3);
    p.dist = (w.s.range[0] + w.s.range[1]) / 2;
    const victim = target(), h = { point: victim.position, normal: new T.Vector3(0, 1, 0) };
    p.onHit(p, h, victim); assert.equal(rolls, 1);
    const base = w.s.dmg[0] + .25 * (w.s.dmg[1] - w.s.dmg[0]);
    near(b.damageCalls[0][1], base * stats.falloff(w.s.range, p.dist), 'same Twins damage and range falloff');
    assert.equal(sourceLight(fx, p), undefined);
  } finally { b.projectiles.clear(); fx.dispose(); }
});

test('Rail and Twins retain sprites/timing with dynamic lights off or classic and never grow the pool', () => {
  for (const mode of ['off', 'classic']) {
    const f = fixture('railgun', 3), { fx, w } = f;
    try {
      if (mode === 'classic') fx.setLit(false); else fx.configure({ ...gfx, gDynLights: false });
      w.charge = .4; w.frame(dt); fx.update(dt); assert.equal(live(fx).length, 4); assert.equal(litState(fx).length, 0);
      w.shoot(); fx.rail.twinsLight(new T.Vector3(), 3, {}); fx.update(.2);
      assert.equal(litState(fx).length, 0); assert.ok(live(fx).some(p => p.axis));
      fx.update(.6); assert.equal(live(fx).length, 0); assert.ok(fx.rail.segments.every(s => s.age >= s.life));
      fx.setLit(true); fx.configure(gfx);
      for (let i = 0; i < 30; i++) fx.rail.twinsLight(new T.Vector3(i, 1, 0), i % 4, {});
      assert.equal(fx.lights.length, 12); assert.equal(fx.scene.children.filter(o => o.isPointLight).length, 12);
      fx.clear(); assert.equal(litState(fx).length, 0);
    } finally { w.dispose(); fx.dispose(); }
  }
});
