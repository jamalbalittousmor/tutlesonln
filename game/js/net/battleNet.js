// Связка «сеть ↔ бой».
//
// Модель: хост считает мир и рассылает снапшоты 20 Гц; клиент мир НЕ считает — только применяет.
// Цена — задержка своего танка ≈ RTT + период снапшота; зато расхождений с хостом нет.
import * as THREE from 'three';
import { MSG } from './session.js';

export const SNAP_HZ = 20;
const SNAP_PERIOD = 1 / SNAP_HZ;

const q2 = (v) => Math.round(v * 100) / 100;
const q3 = (v) => Math.round(v * 1000) / 1000;
const lerpAngle = (a, b, k) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

export function netIdOf(battle, tank) { return tank && tank.netId != null ? tank.netId : -1; }

// ------------------------------------------------------------------ снапшот
export function makeSnapshot(battle) {
  const tanks = battle.tanks.map((t) => {
    const p = t.curPos || t.root.position, q = t.curQuat || t.root.quaternion;
    return [
      q2(p.x), q2(p.y), q2(p.z),
      q3(q.x), q3(q.y), q3(q.z), q3(q.w),
      q3(t.turretYaw || 0), q3(t.gunPitch || 0),
      Math.max(0, Math.round(t.hp || 0)), Math.round(t.maxHp || 0),
      t.alive ? 1 : 0, t.ghost > 0 ? 1 : 0,
    ];
  });
  // CTF: положение флагов и кто несёт
  let fl = null;
  if (battle.flags) {
    fl = ['red', 'blue'].map((team) => {
      const f = battle.flags.f[team];
      return [team, f.state, q2(f.pos.x), q2(f.pos.y), q2(f.pos.z), f.carrier ? netIdOf(battle, f.carrier) : -1];
    });
  }
  // бонусы: тип + позиция; клиент по этому списку строит те же ящики
  let bx = null;
  if (battle.bonuses) bx = battle.bonuses.boxes.map((x) => [x.type, q2(x.pos.x), q2(x.pos.y), q2(x.pos.z), x.landed ? 1 : 0]);
  return {
    k: tanks,   // внимательно: поле `t` в сообщении занято типом, танки идут под `k`
    s: battle.state,
    sc: [battle.score ? battle.score.red | 0 : 0, battle.score ? battle.score.blue | 0 : 0],
    tl: battle.timeLeft == null ? null : Math.round(battle.timeLeft * 10) / 10,
    fl, bx,
  };
}

// ------------------------------------------------------------------ пересборка танка (смена техники в бою)
export async function rebuildTank(battle, tank, loadout) {
  const { createWeapon } = await import('../game/weapons.js');
  const pos = tank.root.position.clone();
  const yaw = tank.turretYaw || 0;
  for (const child of [...tank.root.children]) if (child !== tank.turretPivot) tank.root.remove(child);
  for (const child of [...tank.turretPivot.children]) tank.turretPivot.remove(child);
  tank.loadout = { ...tank.loadout, ...loadout };
  await tank.build(battle.man, battle.quality);
  tank.paintName = (battle.man.paints.find(p => p.id === tank.loadout.paint) || battle.man.holidayPaints.find(p => p.id === tank.loadout.paint) || { name: '' }).name;
  tank.weapon = createWeapon(tank, battle);
  // клиент мир не считает: тело не пересоздаём, иначе пересборка ломает кадр
  if (battle.netClient) tank.root.position.copy(pos); else tank.spawn(pos, 0);
  tank.turretYaw = yaw;
  tank.netLoadout = { ...tank.loadout };
  return tank;
}

// ------------------------------------------------------------------ хост
export function installHost(battle, session) {
  battle.netClient = false;
  battle.netSession = session;
  session.attachBattle(battle);
  let acc = 0;
  // эффекты попаданий — клиентам, иначе у них тихо
  const origImpact = battle.impact.bind(battle);
  battle.impact = (point, normal, kind, weapon) => {
    origImpact(point, normal, kind, weapon);
    session.sendEvent({ k: 'imp', p: [q2(point.x), q2(point.y), q2(point.z)], n: [q3(normal.x), q3(normal.y), q3(normal.z)], w: kind, m: weapon && weapon.fxMod != null ? weapon.fxMod : null });
  };
  // выстрел: звук и вспышка у всех (weapons сами событий не дают, поэтому ловим через recoil-точку)
  battle.on('shot', (tank, from, dir, weaponId) => session.sendEvent({ k: 'shot', id: netIdOf(battle, tank), p: [q2(from.x), q2(from.y), q2(from.z)], d: [q3(dir.x), q3(dir.y), q3(dir.z)], w: weaponId || null }));
  battle.on('kill', (victim, killer, weaponId) => session.sendEvent({ k: 'kill', v: netIdOf(battle, victim), n: netIdOf(battle, killer), w: weaponId || null }));
  battle.on('end', () => session.sendEvent({ k: 'end' }));
  const api = {
    tick(rdt) {
      session.applyRemoteInputs(battle);
      acc += rdt;
      if (acc < SNAP_PERIOD || !session.started) return;
      acc = 0;
      session.sendSnapshot(makeSnapshot(battle));
    },
  };
  session.hostTick = (b, dt) => api.tick(dt);
  return api;
}

// Догрузка игрока, который зашёл уже после старта.
export async function addPlayerTank(battle, session, player) {
  const { Tank } = await import('../game/tank.js');
  const { createWeapon } = await import('../game/weapons.js');
  const loadout = player.loadout || { hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3, paint: 'colormap', skin: null };
  const tank = new Tank(battle, { name: player.name, loadout, team: player.team || null });
  tank.netPeer = player.peerId;
  tank.netId = battle.nextNetId++;
  tank.netLoadout = { ...loadout };
  await tank.build(battle.man, battle.quality);
  tank.weapon = createWeapon(tank, battle);
  battle.scene.add(tank.root);
  battle.tanks.push(tank);
  const spawn = battle.pickSpawn(tank);
  tank.spawn(spawn.pos, spawn.yaw);
  session.sendEvent({ k: 'joined', id: tank.netId, name: player.name, loadout: tank.loadout, team: tank.team });
  return tank;
}

// ------------------------------------------------------------------ клиент
export function installClient(battle, session) {
  battle.netClient = true;
  battle.netSession = session;
  battle.state = 'play';
  session.attachBattle(battle);
  const tmp = new THREE.Vector3(), tq = new THREE.Quaternion(), tn = new THREE.Vector3();
  const _pv = new THREE.Vector3();
  const rebuildQueue = [];
  const boxSeen = new Map();
  const api = {
    apply(snap, dt) {
      while (rebuildQueue.length) {
        const job = rebuildQueue.shift();
        const t = battle.tanks[job.id];
        if (t && job.lo) rebuildTank(battle, t, job.lo).catch((e) => console.warn('[net] rebuild:', e && e.message));
      }
      if (!snap) return;
      battle.state = snap.s || battle.state;
      if (battle.score && snap.sc) { battle.score.red = snap.sc[0]; battle.score.blue = snap.sc[1]; }
      if (snap.tl !== null && snap.tl !== undefined) battle.netTimeLeft = snap.tl;

      const kTurn = 1 - Math.exp(-dt * 18);   // чужие: плавно, но быстрее снапшота
      const kMove = 1 - Math.exp(-dt * 16);
      const list = snap.k || [];
      for (let i = 0; i < battle.tanks.length; i++) {
        const t = battle.tanks[i], s = list[i];
        if (!s) continue;
        if (t.isPlayer) { this.predictOwn(t, s, dt); continue; }
        const target = tmp.set(s[0], s[1], s[2]);
        const jump = t.root.position.distanceToSquared(target) > 64;
        if (jump) t.root.position.copy(target); else t.root.position.lerp(target, kMove);
        tq.set(s[3], s[4], s[5], s[6]);
        if (jump) t.root.quaternion.copy(tq); else t.root.quaternion.slerp(tq, kMove);
        t.curPos.copy(t.root.position); t.prevPos.copy(t.root.position);
        t.curQuat.copy(t.root.quaternion); t.prevQuat.copy(t.root.quaternion);
        // интерполяция башни и пушки: без неё чужие орудия дёргаются на 20 Гц
        if (jump) t.turretYaw = s[7]; else t.turretYaw = lerpAngle(t.turretYaw || 0, s[7], kTurn);
        if (t.turretPivot) t.turretPivot.rotation.y = t.turretYaw;
        t.gunPitch = (t.gunPitch || 0) + ((s[8] || 0) - (t.gunPitch || 0)) * kTurn;
        t.hp = s[9]; t.maxHp = s[10] || t.maxHp;
        const alive = !!s[11];
        if (t.alive !== alive) { t.alive = alive; t.setBurnt(!alive); }
        t.ghost = s[12] ? 1 : 0;
      }
      // CTF: флаги
      if (snap.fl && battle.flags) {
        for (const [team, state, x, y, z, carrier] of snap.fl) {
          const f = battle.flags.f[team]; if (!f) continue;
          f.state = state;
          f.pos.set(x, y, z);
          if (f.mesh) f.mesh.position.copy(f.pos);
          f.carrier = carrier >= 0 ? battle.tanks[carrier] || null : null;
        }
        for (const t of battle.tanks) t.flag = null;
        for (const team of ['red', 'blue']) { const f = battle.flags.f[team]; if (f && f.carrier) f.carrier.flag = team; }
      }
      // бонусы: строим те же ящики, что у хоста
      if (snap.bx && battle.bonuses) {
        const have = battle.bonuses.boxes;
        const rebuild = have.length !== snap.bx.length;
        if (rebuild && battle.bonuses.clearRemote) battle.bonuses.clearRemote();
        snap.bx.forEach((b, i) => {
          if (rebuild || !have[i]) { if (battle.bonuses.addAt) battle.bonuses.addAt(b[0], new THREE.Vector3(b[1], b[2], b[3])); }
          else { have[i].pos.set(b[1], b[2], b[3]); if (have[i].group) have[i].group.position.copy(have[i].pos); }
        });
      }
    },
    // Свой танк считаем локально: иначе «тугой» отклик (RTT + 66 мс). Хост остаётся авторитетом:
    // расхождение больше 2.5 м — мгновенная коррекция, меньше — плавное подтягивание.
    predictOwn(t, s, dt) {
      if (!t.predPos) { t.predPos = new THREE.Vector3().copy(t.root.position); t.predYaw = 0; }
      const snapPos = _pv.set(s[0], s[1], s[2]);
      const err = t.predPos.distanceTo(snapPos);
      if (err > 2.5) { t.predPos.copy(snapPos); }
      else if (err > 0.02) { t.predPos.lerp(snapPos, Math.min(1, dt * 3.5)); }
      // интегрируем ввод: скорость и поворот из ТТХ корпуса
      const h = t.hs || {};
      const maxSpeed = (h.speed || 6) * 1.0;
      const turnRate = ((h.turn || 110) * Math.PI / 180);
      const thr = (t.input && t.input.throttle) || 0;
      const steer = (t.input && t.input.steer) || 0;
      t.predYaw = ((t.predYaw || 0) + steer * turnRate * dt);
      const fwdX = -Math.sin(t.predYaw), fwdZ = -Math.cos(t.predYaw);
      const step = maxSpeed * thr * dt;
      if (Math.abs(step) > 1e-4) { t.predPos.x += fwdX * step; t.predPos.z += fwdZ * step; }
      t.root.position.copy(t.predPos);
      t.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.predYaw);
      t.curPos.copy(t.predPos); t.prevPos.copy(t.predPos);
      t.curQuat.copy(t.root.quaternion); t.prevQuat.copy(t.root.quaternion);
      // башня: доворачиваем локально к точке прицела, снапшот только поправляет явные расхождения
      const ts = t.ts || {};
      const turRate = ((ts.rot || 90) * Math.PI / 180);
      if (t.input && t.input.turretTo != null) {
        t.turretYaw = lerpAngle(t.turretYaw || 0, t.input.turretTo, Math.min(1, dt * Math.max(2, turRate)));
      } else if (Math.abs(lerpAngle(t.turretYaw || 0, s[7], 1)) > 0.35) {
        t.turretYaw = s[7];
      }
      if (t.turretPivot) t.turretPivot.rotation.y = t.turretYaw;
      t.gunPitch = (t.gunPitch || 0) + ((s[8] || 0) - (t.gunPitch || 0)) * Math.min(1, dt * 10);
      t.hp = s[9]; t.maxHp = s[10] || t.maxHp;
      const alive = !!s[11];
      if (t.alive !== alive) { t.alive = alive; t.setBurnt(!alive); if (!alive) t.predPos = null; }
      t.ghost = s[12] ? 1 : 0;
    },    event(e) {
      if (!e) return;
      if (e.k === 'imp') {
        tn.set(e.n[0], e.n[1], e.n[2]);
        battle.impact(new THREE.Vector3(e.p[0], e.p[1], e.p[2]), tn, e.w, { fxMod: e.m | 0 });
      } else if (e.k === 'shot') {
        const p = new THREE.Vector3(e.p[0], e.p[1], e.p[2]);
        if (battle.fx && battle.fx.spawn) battle.fx.spawn('proc:smoke', { pos: p, vel: new THREE.Vector3(0, 0.6, 0), size: 0.8, grow: 2.2, life: 0.35, color: [0.9, 0.85, 0.7], alpha: 0.5 });
        if (battle.emit) battle.emit('remoteShot', e.w);
      } else if (e.k === 'kill') {
        const v = battle.tanks[e.v], killer = battle.tanks[e.n];
        if (v) battle.feed({ who: killer || v, text: killer && killer !== v ? 'уничтожил' : 'самоуничтожился', target: killer && killer !== v ? v : null, kind: 'kill', weapon: e.w });
      } else if (e.k === 'joined') {
        battle.emit('netNeedResync');
      } else if (e.k === 'loadout') {
        rebuildQueue.push({ id: e.id, lo: e.lo });
      }
    },
  };
  session.clientTick = (b, dt) => api.apply(session.snap, dt);
  session.clientEvent = (e) => api.event(e);
  return api;
}
