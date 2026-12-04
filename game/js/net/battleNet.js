// Связка «сеть ↔ бой».
//
// Модель: хост считает мир и рассылает снапшоты 15 Гц; клиент мир НЕ считает — только применяет.
// Так сделано осознанно: клиент-симуляция в прошлой сборке расходилась с хостом (разные сиды, разный дроп),
// а здесь истина одна. Цена — задержка своего танка ≈ RTT + период снапшота; предсказание — следующий шаг.
import * as THREE from 'three';
import { MSG } from './session.js';

export const SNAP_HZ = 15;
const SNAP_PERIOD = 1 / SNAP_HZ;

const q2 = (v) => Math.round(v * 100) / 100;
const q3 = (v) => Math.round(v * 1000) / 1000;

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
  return {
    k: tanks,   // внимательно: поле `t` в сообщении занято типом, танки идут под `k`
    s: battle.state,
    sc: [battle.score ? battle.score.red | 0 : 0, battle.score ? battle.score.blue | 0 : 0],
    tl: battle.timeLeft == null ? null : Math.round(battle.timeLeft * 10) / 10,
  };
}

// ------------------------------------------------------------------ пересборка танка (смена техники в бою)
// Используется и хостом, и клиентами: меняется лоадаут, меши и оружие, танк остаётся на месте.
export async function rebuildTank(battle, tank, loadout) {
  const { createWeapon } = await import('../game/weapons.js');
  const pos = tank.root.position.clone();
  const yaw = tank.turretYaw || 0;
  // убрать старые меши: корпус лежит в root, башня и ствол — в turretPivot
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
  // эффекты попаданий и смерти — клиентам, иначе у них тихо
  const origImpact = battle.impact.bind(battle);
  battle.impact = (point, normal, kind, weapon) => {
    origImpact(point, normal, kind, weapon);
    session.sendEvent({ k: 'imp', p: [q2(point.x), q2(point.y), q2(point.z)], n: [q3(normal.x), q3(normal.y), q3(normal.z)], w: kind, m: weapon && weapon.fxMod != null ? weapon.fxMod : null });
  };
  battle.on('kill', (victim, killer, weaponId) => {
    session.sendEvent({ k: 'kill', v: netIdOf(battle, victim), n: netIdOf(battle, killer), w: weaponId || null });
  });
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
  battle.state = 'play';            // до первого снапшота мир уже «идёт»: иначе ввод обнуляется
  session.attachBattle(battle);
  const tmp = new THREE.Vector3(), tq = new THREE.Quaternion(), tn = new THREE.Vector3();
  const rebuildQueue = [];
  const api = {
    apply(snap, dt) {
      // отложенные пересборки: меши меняем между кадрами, а не внутри
      while (rebuildQueue.length) {
        const job = rebuildQueue.shift();
        const t = battle.tanks[job.id];
        if (t && job.lo) rebuildTank(battle, t, job.lo).catch((e) => console.warn('[net] rebuild:', e && e.message));
      }
      if (!snap) return;
      battle.state = snap.s || battle.state;
      if (battle.score && snap.sc) { battle.score.red = snap.sc[0]; battle.score.blue = snap.sc[1]; }
      if (snap.tl !== null && snap.tl !== undefined) battle.netTimeLeft = snap.tl;
      const list = snap.k || [];
      for (let i = 0; i < battle.tanks.length; i++) {
        const t = battle.tanks[i], s = list[i];
        if (!s) continue;
        const target = tmp.set(s[0], s[1], s[2]);
        const jump = t.root.position.distanceToSquared(target) > 64;
        if (jump) t.root.position.copy(target); else t.root.position.lerp(target, 1 - Math.exp(-dt * 14));
        tq.set(s[3], s[4], s[5], s[6]);
        if (jump) t.root.quaternion.copy(tq); else t.root.quaternion.slerp(tq, 1 - Math.exp(-dt * 14));
        t.curPos.copy(t.root.position); t.prevPos.copy(t.root.position);
        t.curQuat.copy(t.root.quaternion); t.prevQuat.copy(t.root.quaternion);
        t.turretYaw = s[7];
        if (t.turretPivot) t.turretPivot.rotation.y = s[7];
        t.gunPitch = s[8];
        t.hp = s[9]; t.maxHp = s[10] || t.maxHp;
        const alive = !!s[11];
        if (t.alive !== alive) { t.alive = alive; if (!alive) t.setBurnt(true); else t.setBurnt(false); }
        t.ghost = s[12] ? 1 : 0;
      }
    },
    // события хоста: эффекты и фид
    event(e) {
      if (!e) return;
      if (e.k === 'imp') {
        tn.set(e.n[0], e.n[1], e.n[2]);
        battle.impact(new THREE.Vector3(e.p[0], e.p[1], e.p[2]), tn, e.w, { fxMod: e.m | 0 });
      } else if (e.k === 'kill') {
        const v = battle.tanks[e.v], killer = battle.tanks[e.n];
        if (v) battle.feed({ who: killer || v, text: killer && killer !== v ? 'уничтожил' : 'самоуничтожился', target: killer && killer !== v ? v : null, kind: 'kill', weapon: e.w });
      } else if (e.k === 'joined') {
        // хост догрузил игрока: у нас танка ещё нет — просим полный конфиг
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
