// One adapter owns the lifecycle of a network battle. Protocol never imports this module.
import * as THREE from 'three';
import { Tank, setModelVisible } from '../game/tank.js';
import { createWeapon } from '../game/weapons.js';
import { advanceLocalSteering, resetLocalSteering } from '../game/steering.js';
import { RAPIER } from '../game/physics.js';
import { audio } from '../core/audio.js';
import { input } from '../core/input.js';
import { settings } from '../core/settings.js';
import { STEP, INPUT_HZ, SNAP_HZ, SUPPLIES, emptyInput, clone } from './protocol.js';
import { xyz, xyzw, num, validSnapshot, InputHistory, SnapshotBuffer } from './snapshot.js';

const UP = new THREE.Vector3(0, 1, 0);
const vec = a => new THREE.Vector3().fromArray(a);
const assignVec = (target, a) => target.set(a[0], a[1], a[2]);
const rotation = a => ({ x: a[0], y: a[1], z: a[2], w: a[3] });
const loadoutKey = l => [l.hull, l.hullMod, l.turret, l.turretMod, l.paint, l.skin].join(':');
function cardOf(t) { return { netId: t.netId, peerId: t.netPeer || null, name: t.name, team: t.team, rank: t.rankIdx || 0, loadout: clone(t.loadout) }; }
function weaponState(w) { const out = {}; for (const key of ['reload', 'ammo', 'fuel', 'charge', 'active', 'state', 'pressT', 'scopeT', 'aimPitch', 'reach', 'healMode']) if (['number', 'string', 'boolean'].includes(typeof w[key])) out[key] = w[key]; out.target = w.target?.netId || null; return out; }

export function makeSnapshot(b, session, seq) {
  const tanks = b.tanks.filter(t => !t.left).map(t => ({ id: t.netId, card: cardOf(t),
    p: xyz(t.curPos), q: xyzw(t.curQuat), v: xyz(t.body?.linvel() || t.velocity), av: xyz(t.body?.angvel() || { x: 0, y: 0, z: 0 }),
    ty: num(t.turretYaw), gp: num(t.gunPitch), hp: num(Math.max(0, t.hp)), maxHp: t.maxHp, alive: t.alive, ghost: num(t.ghost), visible: t.root.visible,
    spawnTime: t.spawnTime, deadTime: t.deadTime, respawnAt: t.respawnAt, selfDestructAt: t.selfDestructAt,
    stats: { ...t.stats }, effects: { ...t.effects }, supplyCd: { ...t.supplyCd }, freeze: t.freeze, burn: t.burn,
    w: weaponState(t.weapon), input: { ...t.input }, ack: t.netAppliedSeq || 0 }));
  const bonuses = b.bonuses.boxes.map(x => ({ id: x.netId ||= 'box:' + ++b.netBoxNo, type: x.type, p: xyz(x.pos), landed: x.landed }));
  const mines = b.bonuses.mines.map(m => ({ id: m.netId ||= 'mine:' + ++b.netMineNo, owner: m.owner.netId, team: m.team, p: xyz(m.pos), q: xyzw(m.group.quaternion), t: m.t, armT: m.armT }));
  const flags = b.flags ? Object.values(b.flags.f).map(f => ({ team: f.team, state: f.state, p: xyz(f.pos), carrier: f.carrier?.netId || null })) : [];
  const projectiles = (b.projectiles?.list || []).map(p => ({ id: p.netId ||= 'projectile:' + ++b.netProjectileNo,
    p: xyz(p.pos), d: xyz(p.dir), speed: p.speed, weapon: p.owner?.loadout?.turret || 'smoky',
    mod: p.twinsMod ?? p.owner?.weapon?.fxMod ?? (p.owner?.loadout?.turretMod | 0 || 0) }));
  return { seq, tick: b.netTick || 0, time: num(b.time), roundStart: b.roundStart, roundNo: b.roundNo, restartAt: b.restartAt || 0,
    state: b.state, paused: b.paused, timeLeft: b.timeLeft, score: { ...b.score }, tanks, bonuses, mines, flags, projectiles };
}
export class BattleSync {
  constructor(battle, session) {
    this.b = battle; this.session = session; this.host = session.isHost; this.disposed = false;
    this.off = []; this.builds = new Map(); this.replacements = []; this.history = new InputHistory(); this.buffer = new SnapshotBuffer();
    this.acc = 0; this.sendAcc = 1; this.snapAcc = 0; this.seq = 0; this.latest = null; this.ownSeq = 0;
    this.correction = new THREE.Vector3(); this.boxes = new Map(); this.mines = new Map();
    this.projectiles = new Map(); this.retiredProjectiles = new Set(); this.streamSounds = new Map();
    battle.netSync = this; battle.netClient = !this.host; battle.netSession = session; battle.netBoxNo = 0; battle.netMineNo = 0; battle.netProjectileNo = 0;
    const on = (source, ev, fn) => this.off.push(source.on(ev, fn));
    if (this.host) {
      session.onRequest = (peer, kind, payload) => this.request(peer, kind, payload);
      session.onEnterPlayer = p => this.addPlayer(p);
      on(session, 'playerLeft', peer => this.remove(peer));
      on(session, 'playerDisconnected', peer => { const t = battle.playerByPeer(peer); if (t) {
        Object.assign(t.input, emptyInput()); battle.flags?.dropBy(t); t.netAppliedSeq = 0;
      } });
      on(battle, 'end', () => session.updateSummary(battle.score, battle.timeLeft, false));
      on(battle, 'netEffect', event => session.sendEvent(event));
      on(battle, 'damage', (t, d, src, wid, o) => session.sendEvent({ kind: 'damage', id: t.netId, src: src?.netId, d: num(d), wid, dot: !!o.dot, p: o.point ? xyz(o.point) : null }));
      on(battle, 'kill', (v, k, w) => session.sendEvent({ kind: 'kill', id: v.netId, src: k?.netId, wid: w }));
      on(battle, 'flag', (action, team, t) => session.sendEvent({ kind: 'flag', action, team, id: t?.netId }));
      on(battle, 'pickup', (t, type, box) => session.sendEvent({ kind: 'pickup', id: t.netId, bonus: type, boxId: box?.netId, p: box ? xyz(box.pos) : undefined }));
    } else {
      for (const t of battle.tanks) this.prepareBody(t);
      on(session, 'snapshot', s => this.receive(s));
      on(session, 'event', e => this.effect(e));
      if (session.activeSnapshot) this.receive(session.activeSnapshot);
    }
  }
  prepareBody(t) { if (!this.host && t.body && !t.isPlayer) t.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true); }
  async build(card) {
    const b = this.b, t = new Tank(b, { name: card.name, team: card.team, loadout: card.loadout, isPlayer: card.peerId === this.session.selfId });
    t.netId = card.netId || card.peerId; t.netPeer = card.peerId; t.rankIdx = card.rank || 0;
    await t.build(b.man, b.quality); t.paintName = [...b.man.paints, ...b.man.holidayPaints].find(p => p.id === t.loadout.paint)?.name || '';
    t.weapon = createWeapon(t, b); await b.fx.preload(t.weapon.fxFiles().filter(Boolean));
    if (this.disposed || b.disposed) { t.weapon.dispose(); t.hullMat.dispose(); t.turretMat.dispose(); return null; }
    return t;
  }
  async addPlayer(p) {
    const id = p.netId || p.peerId; if (this.find(id)) return;
    if (this.builds.has(id)) return this.builds.get(id);
    const promise = this.build({ ...p, netId: id }).then(t => {
      if (!t) return;
      if (!this.session.players.get(p.peerId)?.inGame) { this.destroy(t); return; }
      // Commit a complete entity between frames, never a half-built tank.
      this.b.tanks.push(t); this.b.scene.add(t.root); this.b.respawn(t, true); this.prepareBody(t);
      if (t.isPlayer) { this.b.player = t; this.b.tcam.snap(t); this.b.tcam.mode = 'follow'; }
    }).finally(() => this.builds.delete(id)); this.builds.set(id, promise); return promise;
  }
  find(id) { return this.b.tanks.find(t => t.netId === id); }
  remove(peer) {
    const t = this.b.tanks.find(t => t.netPeer === peer); if (!t) return;
    if (this.b.flags) this.b.flags.dropBy(t); this.b.bonuses.removeMinesOf(t); this.destroy(t);
    if (t.isPlayer) { t.alive = false; Object.assign(t.input, emptyInput()); }
  }
  destroy(t) {
    if (t === this.b.player) resetLocalSteering(this.b);
    const b = this.b; if (t.body) b.physics.removeBody(t.body, t.colliders); t.body = null; t.weapon?.dispose();
    t.setHeadlights(false);
    if (t.headlight) { t.headlight.removeFromParent(); t.headlight.target.removeFromParent(); t.headlight.shadow.dispose(); t.headlight.shadow.map = null; }
    b.scene.remove(t.root);
    if (t.contactShadow) {
      b.scene.remove(t.contactShadow);
      t.contactShadow.geometry.dispose(); t.contactShadow.material.dispose(); t.contactShadow = null;
    }
    t.hullMat?.dispose(); t.turretMat?.dispose(); b.tanks = b.tanks.filter(x => x !== t);
    b.engines.get(t)?.stop(); b.engines.delete(t); t.left = true;
  }
  async request(peer, kind, payload) {
    const b = this.b, t = b.playerByPeer(peer);
    if (!t || this.disposed || b.state !== 'play') return { ok: false, reason: 'Танк ещё не готов' };
    if (kind === 'supply') return { ok: b.bonuses.useSupply(t, payload), reason: 'Припас ещё перезаряжается или отключён правилами' };
    if (kind === 'dropFlag') { b.flags?.dropBy(t); return { ok: true }; }
    if (kind === 'selfDestruct') { b.selfDestruct(t); return { ok: true }; }
    if (kind === 'loadout') {
      t.pendingLoadout = payload;
      if (t.alive) b.selfDestruct(t);
      return { ok: true };
    }
    return { ok: false };
  }
  prepareRebuild(t) {
    if (!t.pendingLoadout || t.netRebuilding) return false;
    t.netRebuilding = true; const lo = t.pendingLoadout; t.pendingLoadout = null;
    this.build({ ...cardOf(t), loadout: lo }).then(next => {
      if (next) this.replacements.push({ old: t, next });
    }).catch(e => { t.netRebuilding = false; this.session.emit('notice', 'Техника не загрузилась: ' + e.message); });
    return true;
  }
  commitReplacements() {
    for (const { old, next } of this.replacements.splice(0)) {
      if (this.disposed || !this.b.tanks.includes(old)) { this.destroy(next); continue; }
      const wasPlayer = old.isPlayer, at = this.b.tanks.indexOf(old), stats = old.stats, bot = old.bot;
      this.destroy(old); next.stats = stats; next.bot = bot; if (bot) bot.t = next;
      this.b.tanks.splice(at, 0, next); this.b.scene.add(next.root);
      if (wasPlayer) this.b.player = next;
      this.b.respawn(next); this.prepareBody(next);
      if (!this.host) { const state = this.latest?.tanks.find(x => x.id === next.netId); if (state) this.applyTank(next, state, true); }
    }
  }
  beforeStep() {
    if (!this.host) return;
    for (const t of this.b.tanks) if (t.netPeer && !t.isPlayer) {
      const rec = this.session.inputFor(t.netPeer); Object.assign(t.input, rec.input); t.netAppliedSeq = rec.seq;
    }
  }
  afterFrame(dt) {
    this.commitReplacements(); if (!this.host) return;
    this.snapAcc += dt;
    if (this.snapAcc >= 1 / SNAP_HZ) {
      this.snapAcc %= 1 / SNAP_HZ;
      const snapshot = makeSnapshot(this.b, this.session, ++this.seq);
      if (validSnapshot(snapshot)) {
        this.badSnapshot = false;
        this.session.sendSnapshot(snapshot);
      } else if (!this.badSnapshot) {
        this.badSnapshot = true;
        console.error('Host produced an invalid battle snapshot; not sent', snapshot.seq);
      }
      this.session.updateSummary(this.b.score, this.b.timeLeft, this.b.state === 'play');
    }
  }
  receive(s) {
    if (!validSnapshot(s) || this.disposed) return;
    if (this.latest && (s.seq <= this.latest.seq || s.tick < this.latest.tick)) return;
    this.latest = s; this.buffer.push(s, performance.now());
    const known = new Set(s.tanks.map(t => t.id));
    for (const t of this.b.tanks.slice()) if (!known.has(t.netId) && !t.isPlayer) this.destroy(t);
    const remoteStates = s.tanks.filter(state => !this.find(state.id)?.isPlayer);
    const ownStates = s.tanks.filter(state => this.find(state.id)?.isPlayer);
    for (const state of [...remoteStates, ...ownStates]) {
      let t = this.find(state.id);
      if (!t) {
        if (!this.builds.has(state.id)) {
          const job = this.build(state.card).then(next => {
            if (!next) return;
            if (!this.latest?.tanks.some(x => x.id === state.id)) { this.destroy(next); return; }
            this.b.tanks.push(next); this.b.scene.add(next.root); this.b.respawn(next, true); this.prepareBody(next);
            this.applyTank(next, this.latest.tanks.find(x => x.id === state.id), true);
          }).catch(e => this.session.emit('notice', e.message)).finally(() => this.builds.delete(state.id)); this.builds.set(state.id, job);
        }
        continue;
      }
      if (loadoutKey(t.loadout) !== loadoutKey(state.card.loadout)) {
        if (t === this.b.player) resetLocalSteering(this.b);
        this.b.fx.rail.stopCharge(t.weapon); t.pendingLoadout = state.card.loadout; this.prepareRebuild(t); continue;
      }
      this.applyTank(t, state);
    }
    this.applyWorld(s);
  }
  applyTank(t, s, force = false) {
    const b = this.b, newSpawn = t.netSpawnTime !== s.spawnTime, wasAlive = t.alive, oldPos = t.root.position.clone();
    if (!t.body) t.spawn(vec(s.p).addScaledVector(UP, -0.3), 0);
    const pos = { x: s.p[0], y: s.p[1], z: s.p[2] };
    t.body.setTranslation(pos, true); t.body.setRotation(rotation(s.q), true); t.body.setLinvel({ x: s.v[0], y: s.v[1], z: s.v[2] }, true); t.body.setAngvel({ x: s.av[0], y: s.av[1], z: s.av[2] }, true);
    if (!t.isPlayer) { t.body.setNextKinematicTranslation(pos); t.body.setNextKinematicRotation(rotation(s.q)); }
    t.hp = s.hp; t.maxHp = s.maxHp; t.alive = s.alive; t.ghost = s.ghost; setModelVisible(t, s.visible);
    t.spawnTime = s.spawnTime; t.deadTime = s.deadTime; t.respawnAt = s.respawnAt; t.selfDestructAt = s.selfDestructAt;
    if (t.isPlayer && (newSpawn || !s.alive || force)) resetLocalSteering(b);
    t.stats = { ...s.stats }; t.effects = { ...s.effects }; t.supplyCd = { ...s.supplyCd }; t.freeze = s.freeze; t.burn = s.burn;
    if (!t.isPlayer) Object.assign(t.input, s.input);
    t.turretYaw = s.ty; t.gunPitch = s.gp; assignVec(t.curPos, s.p); t.prevPos.copy(t.curPos); t.curQuat.fromArray(s.q); t.prevQuat.copy(t.curQuat);
    if (!wasAlive && s.alive || newSpawn || force) { t.setBurnt(!s.alive); if (t.isPlayer) { this.history.clear(); this.correction.set(0, 0, 0); b.tcam.mode = 'follow'; } }
    if (t.isPlayer && (newSpawn || force || (!wasAlive && s.alive))) b.tcam?.resetPhysicsResponse?.();
    if (wasAlive && !s.alive) { t.setHeadlights(false); t.setBurnt(true); if (t.isPlayer) b.tcam.mode = 'dead'; }
    t.setOpacity(s.ghost > 0 ? 0.6 : 1);
    b.physics.setTankGhost(t.colliders, s.ghost > 0); if (!s.alive) b.physics.setTankWreck(t.colliders);
    if (s.w) for (const key of ['reload', 'ammo', 'fuel', 'charge', 'active', 'state', 'pressT', 'scopeT', 'aimPitch', 'reach', 'healMode']) if (Object.hasOwn(s.w, key)) t.weapon[key] = s.w[key];
    if (t.weapon.id === 'railgun') {
      if (newSpawn || !s.alive || t.weapon.charge < 0) b.fx.rail.stopCharge(t.weapon, newSpawn);
      // Charge samples describe elapsed fixed ticks, rather than a new animation.
      t.weapon.fxChargeTick = t.weapon.charge >= 0 && Number.isSafeInteger(this.latest?.tick) ?
        this.latest.tick - Math.round(t.weapon.charge / STEP) : null;
    }
    t.weapon.target = s.w?.target ? this.find(s.w.target) : null;
    if (t.isPlayer && s.alive && !newSpawn && !force) {
      const saved = { ...t.input };
      // Replay only unacknowledged movement. Combat is never run on the client.
      for (const f of this.history.acknowledge(s.ack)) {
        Object.assign(t.input, f.input); t.physicsStep(f.dt); b.physics.step(f.dt); t.postStep();
      }
      Object.assign(t.input, saved);
      this.correction.copy(oldPos).sub(t.curPos); if (this.correction.length() > 4) this.correction.set(0, 0, 0);
    }
    if (t.isPlayer && s.alive && !newSpawn && !force) b.tcam?.rebasePhysics?.(t);
    if (force || newSpawn || t.isPlayer) { t.root.position.copy(t.curPos); t.root.quaternion.copy(t.curQuat); t.turretPivot.rotation.y = t.turretYaw; }
    t.netSpawnTime = s.spawnTime;
  }
  applyWorld(s) {
    const b = this.b, previous = b.state, round = b.roundNo;
    b.time = s.time; b.roundStart = s.roundStart; b.roundNo = s.roundNo; b.restartAt = s.restartAt; b.netTimeLeft = s.timeLeft;
    b.state = s.state; b.score = { ...s.score }; b.paused = s.paused;
    if (previous !== 'end' && s.state === 'end') { const res = b.results(); res.me = res.rows.find(r => r.isPlayer); res.win = b.teamMode ? res.winner === b.player.team : res.winner === b.player; b.emit('end', res); }
    if (round !== s.roundNo) b.emit('restart'); b.emit('pause', s.paused);
    for (const t of b.tanks) t.flag = null;
    for (const fs of s.flags || []) {
      const f = b.flags?.f[fs.team]; if (!f) continue; f.state = fs.state; assignVec(f.pos, fs.p); f.carrier = this.find(fs.carrier) || null;
      f.mesh.position.copy(f.pos); if (f.carrier) f.carrier.flag = f;
    }
    this.syncObjects(s.bonuses || [], this.boxes, data => {
      const x = b.bonuses.addAt(data.type, vec(data.p)); x.netId = data.id; return x;
    }, (x, data) => { assignVec(x.pos, data.p); x.group.position.copy(x.pos); }, x => { b.scene.remove(x.group); b.bonuses.boxes = b.bonuses.boxes.filter(v => v !== x); });
    this.syncObjects(s.mines || [], this.mines, data => {
      const g = new THREE.Group(), mesh = new THREE.Mesh(b.bonuses.mineGeo, b.bonuses.mineMat); mesh.position.y = 0.07; g.add(mesh);
      const lamp = new THREE.Mesh(b.bonuses.lampGeo, new THREE.MeshBasicMaterial({ color: data.team === 'blue' ? 0x3388ff : 0xff3322 })); lamp.position.y = 0.17; g.add(lamp); b.scene.add(g);
      return { group: g, lamp };
    }, (m, data) => { assignVec(m.group.position, data.p); m.group.quaternion.fromArray(data.q); }, m => { b.scene.remove(m.group); m.lamp.material.dispose(); });
    this.syncObjects((s.projectiles || []).filter(p => !this.retiredProjectiles.has(p.id)), this.projectiles, data => {
      const pos = vec(data.p), sprite = b.fx.spawn('fx/' + data.weapon + '/m' + data.mod + '/shot.png', { pos, size: 1, life: 99, fade: false, frame: 0 });
      return { sprite, pos, weapon: data.weapon, mod: data.mod };
    }, (p, data) => {
      if (p.weapon !== data.weapon || p.mod !== data.mod) {
        b.fx.releaseLight(p); if (p.sprite) p.sprite.life = p.sprite.t;
        p.sprite = b.fx.spawn('fx/' + data.weapon + '/m' + data.mod + '/shot.png', { pos: p.pos, size: 1, life: 99, fade: false, frame: 0 });
      }
      p.weapon = data.weapon; p.mod = data.mod; p.pos.fromArray(data.p); p.sprite?.pos.copy(p.pos);
      p.dir = vec(data.d); p.speed = data.speed; p.age = 0;
      if (p.weapon === 'twins') b.fx.rail.twinsLight(p.pos, p.mod, p);
    }, p => { b.fx.releaseLight(p); if (p.sprite) p.sprite.life = p.sprite.t; });
  }
  syncObjects(list, map, create, update, remove) {
    const ids = new Set(list.map(x => x.id)); for (const [id, x] of map) if (!ids.has(id)) { remove(x); map.delete(id); }
    for (const data of list) { let x = map.get(data.id); if (!x) { x = create(data); map.set(data.id, x); } update(x, data); }
  }
  clientFrame(dt) {
    const b = this.b; this.commitReplacements(); const t = b.player;
    this.acc += Math.min(dt, 0.1); let count = 0;
    while (this.acc + 1e-12 >= STEP && count++ < 6) {
      const predicting = t.alive && b.state === 'play' && !b.paused && !b.uiPaused && this.latest;
      if (predicting) advanceLocalSteering(b, STEP);
      else resetLocalSteering(b);
      this.sendAcc += STEP;
      if (this.sendAcc >= 1 / INPUT_HZ) { this.sendAcc %= 1 / INPUT_HZ; this.session.sendInput(t.input); this.ownSeq = this.session.seq; }
      if (predicting) {
        this.history.add(this.ownSeq, t.input, STEP); t.physicsStep(STEP); b.physics.step(STEP); t.postStep();
        b.tcam?.samplePhysics?.(t, STEP);
      }
      this.acc = Math.max(0, this.acc - STEP);
    }
    this.correction.multiplyScalar(Math.exp(-dt * 14)); t.root.position.copy(t.curPos).add(this.correction); t.root.quaternion.copy(t.curQuat); t.turretPivot.rotation.y = t.turretYaw;
    const pair = this.buffer.pair(performance.now());
    if (pair) {
      const states = new Map(pair.a.tanks.map(s => [s.id, s]));
      for (const s of pair.b.tanks) {
        const remote = this.find(s.id); if (!remote || remote.isPlayer) continue; const a = states.get(s.id) || s;
        const jump = a.spawnTime !== s.spawnTime || vec(a.p).distanceToSquared(vec(s.p)) > 64;
        const alpha = jump ? 1 : pair.alpha; remote.root.position.lerpVectors(vec(a.p), vec(s.p), alpha);
        remote.root.quaternion.slerpQuaternions(new THREE.Quaternion().fromArray(a.q), new THREE.Quaternion().fromArray(s.q), alpha);
        let angle = Math.atan2(Math.sin(s.ty - a.ty), Math.cos(s.ty - a.ty)); remote.turretYaw = a.ty + angle * alpha;
        remote.turretPivot.rotation.y = remote.turretYaw; remote.gunPitch = a.gp + (s.gp - a.gp) * alpha;
      }
    }
    for (const other of b.tanks) {
      other.updateContactShadow?.(dt);
      const w = other.weapon; if (w) w.frame(dt);
      const loopKey = ({ firebird: 'flame', freeze: 'frost', isida: 'isida' })[other.loadout.turret];
      if (loopKey && w.active && other.alive) {
        if (!this.streamSounds.has(other)) { const snd = audio.loop(loopKey, { pos: other.curPos, vol: 0.5 }); if (snd) this.streamSounds.set(other, snd); }
        this.streamSounds.get(other)?.setPos(other.curPos);
      } else if (this.streamSounds.has(other)) { this.streamSounds.get(other).stop(); this.streamSounds.delete(other); }
      if (other.kick > 0) { other.kick = Math.max(0, other.kick - dt * 6); other.turretMesh.position.z = other.kick * other.kick * 0.14; }
    }
    for (const p of this.projectiles.values()) {
      const advance = Math.max(0, Math.min(dt, .12 - p.age));
      p.age += dt;
      p.pos.addScaledVector(p.dir, p.speed * advance); p.sprite?.pos.copy(p.pos);
      if (p.age >= .12) b.fx.releaseLight(p);
      else if (p.weapon === 'twins') b.fx.rail.twinsLight(p.pos, p.mod, p);
      else if (p.weapon === 'ricochet') b.fx.flash(p.pos, 0xffaa44, 7, 0.1, 6, p);
    }
    if (b.flags) for (const f of Object.values(b.flags.f)) if (f.carrier) {
      const mount = f.carrier.turretPart.flagMount.clone(); f.carrier.turretPivot.localToWorld(mount); f.mesh.position.copy(mount);
    }
    b.updateAudio(dt);
  }
  effect(e) {
    if (!e || this.disposed) return; const b = this.b, t = this.find(e.id), src = this.find(e.src);
    if (e.kind === 'impact') {
      const point = vec(e.p), normal = vec(e.n), onTank = e.tank === true;
      if (e.bounce === true) {
        b.fx.spawn('fx/ricochet/m' + e.mod + '/explosion.png', { pos: point.clone().addScaledVector(normal, 0.2), size: 1.1, life: 0.25, fade: false });
        audio.play('bounce', { pos: point, vol: 0.6 }); return;
      }
      if (onTank) b.fx.tankHit(point, normal.clone().negate(), 0.2);
      if (e.weapon === 'twins') {
        if (e.projectileId) {
          const projectile = this.projectiles.get(e.projectileId);
          if (projectile) { b.fx.releaseLight(projectile); if (projectile.sprite) projectile.sprite.life = projectile.sprite.t; this.projectiles.delete(e.projectileId); }
          this.retiredProjectiles.add(e.projectileId);
          if (this.retiredProjectiles.size > 512) this.retiredProjectiles.delete(this.retiredProjectiles.values().next().value);
        }
        b.fx.spawn('fx/twins/m' + e.mod + '/explosion.png', { pos: point.clone().addScaledVector(normal, .3), size: 2.6, life: .4, fade: false });
        b.fx.rail.twinsLight(point, e.mod, null, 10, .12, 8);
        audio.play('twinsHit', { pos: point, vol: .8 }); return;
      }
      b.impact(point, normal, e.weapon, { fxMod: e.mod }, onTank); return;
    }
    if (e.kind === 'shot') {
      const p = vec(e.p), d = vec(e.d);
      const mod = Math.max(0, Math.min(3, (e.mod ?? t?.weapon?.fxMod ?? 0) | 0));
      if (e.weapon === 'railgun') {
        const age = e.fxV === 1 && Number.isSafeInteger(this.latest?.tick) ? Math.max(0, Math.min(.8, (this.latest.tick - e.tick) * STEP)) : 0;
        if (!b.fx.rail.shot({ ...e, mod }, age)) return;
      }
      if (t) t.kick = 1;
      if (t?.isPlayer) b.tcam.addShake(Math.min(.7, .12 + (t.ts.recoil || 0) * .11));
      const original = name => 'fx/' + e.weapon + '/m' + mod + '/' + name + '.png';
      const pack = id => b.fx.has(id + '/m' + mod) ? 'pack:' + id + '/m' + mod : (b.fx.has(id) ? 'pack:' + id : null);
      if (e.weapon === 'smoky' || e.weapon === 'thunder') {
        const thunder = e.weapon === 'thunder';
        b.fx.spawn(original('shot'), { pos: p, axis: d.clone().multiplyScalar(thunder ? 2.6 : 2), size: thunder ? 1.5 : 0.75, life: 0.09, fade: false, frame: 0 });
        b.fx.muzzleSmoke(p, d, thunder ? 1.4 : 1); b.fx.flash(p, 0xffc070, thunder ? 220 : 140, thunder ? .19 : .15, 12);
        b.fx.spawn('proc:glow', { pos: p.clone().addScaledVector(d, 0.4), size: thunder ? 2.6 : 1.8, life: 0.07, color: [2.2, 1.6, 0.9] });
      } else if (e.weapon === 'twins' || e.weapon === 'ricochet') {
        const twins = e.weapon === 'twins';
        b.fx.spawn(original('charge'), { pos: p.clone().addScaledVector(d, twins ? 0.3 : 0.35), size: twins ? 1.3 : 1.6, life: twins ? 0.16 : 0.18, fade: false });
        if (twins) b.fx.rail.twinsLight(p, mod, t?.weapon || null, 14, .07, 9);
        else b.fx.flash(p, 0xffaa44, 10, .08, 8);
      } else if (e.weapon === 'shaft') {
        const trail = pack('shaft/trail'), muzzle = pack('shaft/muzzle');
        b.fx.spawn(original('shot'), { pos: p.clone().addScaledVector(d, 0.4), size: 1.6, life: 0.12, fade: false, frame: 0 });
        b.fx.spawn(trail || 'proc:beam', { pos: p, axis: vec(e.end).sub(p), size: trail ? 0.35 : 0.12, life: trail ? 0.45 : 0.3, frame: 0, color: trail ? [1.3, 1.1, 1] : [1.6, 0.5, 0.25], fadeStart: 0.1 });
        if (muzzle) b.fx.spawn(muzzle, { pos: p.clone().addScaledVector(d, 0.6), axis: d.clone().multiplyScalar(1.8), size: 1.1, life: 0.12, fade: false });
        b.fx.flash(p, 0xff5533, 25, 0.12, 12); b.fx.muzzleSmoke(p, d, 0.8);
      }
      audio.play(({ railgun: 'railShot', shaft: 'shaftShot' })[e.weapon] || e.weapon, { pos: p, vol: 0.8 }); return;
    }
    if (e.kind === 'damage' && t) { if (t.isPlayer && !e.dot) b.tcam.addShake(Math.min(.9, e.d / 35)); b.emit('damage', t, e.d, src, e.wid, { dot: e.dot, point: e.p ? vec(e.p) : null }); return; }
    if (e.kind === 'kill' && t) { b.fx.rail.stopCharge(t.weapon); b.fx.bigExplosion(t.centerWorld(new THREE.Vector3())); audio.play('tankBoom', { pos: t.curPos, vol: 1 }); b.feed({ who: src || t, target: src && src !== t ? t : null, kind: src && src !== t ? 'kill' : 'self', weapon: e.wid, text: 'самоуничтожился' }); b.emit('kill', t, src, e.wid); if (t.isPlayer) b.emit('death', t, src); }
    if (e.kind === 'flag') { b.feed({ who: t, text: ({ take: 'взял флаг', lose: 'потерял флаг', return: 'вернул флаг', capture: 'захватил флаг' })[e.action] }); audio.play(({ take: 'flagTake', lose: 'flagLost', return: 'flagReturn', capture: 'flagCapture' })[e.action], { ui: true, vol: 0.8 }); }
    if (e.kind === 'pickup') {
      if (t?.isPlayer) audio.play('pickup', { ui: true, vol: 0.8 });
      if (e.p) {
        const box = this.boxes.get(e.boxId);
        if (box) { b.scene.remove(box.group); b.bonuses.boxes = b.bonuses.boxes.filter(x => x !== box); this.boxes.delete(e.boxId); }
        b.bonuses.pickupVisual(e.bonus, vec(e.p), t);
      }
    }
  }
  dispose() {
    if (this.disposed) return; this.disposed = true; for (const off of this.off) off(); this.off = [];
    resetLocalSteering(this.b);
    for (const sound of this.streamSounds.values()) sound.stop(); this.streamSounds.clear();
    for (const t of this.b.tanks) this.b.fx.rail.stopCharge(t.weapon, true);
    for (const p of this.projectiles.values()) { this.b.fx.releaseLight(p); if (p.sprite) p.sprite.life = p.sprite.t; } this.projectiles.clear();
    this.retiredProjectiles.clear();
    for (const mine of this.mines.values()) { this.b.scene.remove(mine.group); mine.lamp.material.dispose(); } this.mines.clear();
    if (this.host) { this.session.onRequest = null; this.session.onEnterPlayer = null; }
    this.b.netSync = null;
  }
}
