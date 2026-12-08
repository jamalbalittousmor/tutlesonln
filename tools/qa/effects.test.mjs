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
await loadFxPack();
const dt = 1 / 60, gfx = { gDynLights: true, gFx: 'high', gDecals: false };
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} != ${b}`);

function effects(quality = 'modern') {
  const fx = new FX(new T.Scene(), manifest, quality); fx.configure(gfx); return fx;
}
function fixture(id, mod, skin = null) {
  const fx = effects(), muzzle = new T.Vector3(0, 1, 0);
  const tank = { ts: { ...stats.turret(id, mod), skin }, netId: 'tank:1', alive: true, ghost: 0,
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
  return { b, tank, w: tank.weapon, fx };
}
function target(enemy = true) {
  return { alive: true, ghost: 0, enemy, ally: !enemy, hp: 50, maxHp: 100, radius: 1,
    position: new T.Vector3(0, 1, -6), centerWorld(out) { return out.copy(this.position); } };
}
const live = fx => [...fx.batches.values()].flatMap(b => b.list);
const paths = fx => [...fx.batches.keys()].map(k => k.replace(/\+$/, ''));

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
