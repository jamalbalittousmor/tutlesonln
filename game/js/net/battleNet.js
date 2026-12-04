// Связка «сеть ↔ бой». Хост считает мир и рассылает снапшоты, клиент мир НЕ считает:
// он только применяет то, что пришло. Это осознанный выбор: клиент-симуляция в прошлой сборке
// расходилась с хостом (разные сиды, разный дроп), а тут истина одна.
//
// Цена: задержка собственного танка ≈ задержка до хоста + период снапшота. Для «покататься с друзьями»
// это приемлемо; предсказание своего танка — следующий шаг, а не v1.
import * as THREE from 'three';
import { MSG } from './session.js';

export const SNAP_HZ = 15;      // 15 снапшотов в секунду — компромисс между гладкостью и трафиком
const SNAP_PERIOD = 1 / SNAP_HZ;

// Позиции — сантиметры, углы — 0.1°, чтобы снапшот на 10 танков оставался < 2 КБ JSON.
const q2 = (v) => Math.round(v * 100) / 100;
const q3 = (v) => Math.round(v * 1000) / 1000;

export function netIdOf(battle, tank) {
  return tank && tank.netId != null ? tank.netId : -1;
}

// ------------------------------------------------------------------ хост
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
    k: tanks,   // внимательно: поле 	 в сообщении занято типом, танки идут под k`n    s: battle.state,
    sc: [battle.score ? battle.score.red | 0 : 0, battle.score ? battle.score.blue | 0 : 0],
    tl: battle.timeLeft == null ? null : Math.round(battle.timeLeft * 10) / 10,
  };
}

export function installHost(battle, session) {
  battle.netClient = false;
  battle.netSession = session;
  session.attachBattle(battle);
  let acc = 0;
  battle.on('kill', (victim, killer, weaponId) => {
    session.sendEvent({ k: 'kill', v: netIdOf(battle, victim), n: netIdOf(battle, killer), w: weaponId || null });
  });
  battle.on('feed', (m) => {
    if (m && m.kind === 'kill') return; // дублировать не нужно: клиент собирает фид из события kill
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

// Догрузка игрока, который зашёл уже после старта: хост создаёт ему танк на ходу.
export async function addPlayerTank(battle, session, player) {
  const { Tank } = await import('../game/tank.js');
  const { createWeapon } = await import('../game/weapons.js');
  const loadout = player.loadout || { hull: 'viking', hullMod: 3, turret: 'thunder', turretMod: 3, paint: 'colormap', skin: null };
  const tank = new Tank(battle, { name: player.name, loadout, team: player.team || null });
  tank.netPeer = player.peerId;
  tank.netId = battle.nextNetId++;
  await tank.build(battle.man, battle.quality);
  tank.weapon = createWeapon(tank, battle);
  battle.scene.add(tank.root);
  battle.tanks.push(tank);
  const spawn = battle.pickSpawn ? battle.pickSpawn(tank) : null;
  tank.spawn(spawn ? spawn.pos : new THREE.Vector3(0, 0, 0), spawn ? spawn.yaw : 0);
  session.sendEvent({ k: 'joined', id: tank.netId, name: player.name, loadout, team: tank.team });
  return tank;
}

// ------------------------------------------------------------------ клиент
export function installClient(battle, session) {
  battle.netClient = true;
  battle.netSession = session;
  battle.state = 'play'; // до первого снапшота мир уже «идёт»: иначе ввод обнуляется
  session.attachBattle(battle);
  const tmp = new THREE.Vector3(), tq = new THREE.Quaternion();
  const api = {
    apply(snap, dt) {
      if (!snap) return;
      battle.state = snap.s || battle.state;
      if (battle.score && snap.sc) { battle.score.red = snap.sc[0]; battle.score.blue = snap.sc[1]; }
      if (snap.tl !== null && snap.tl !== undefined) battle.netTimeLeft = snap.tl;
      const list = snap.k || [];
      for (let i = 0; i < battle.tanks.length; i++) {
        const t = battle.tanks[i], s = list[i];
        if (!s) continue;
        const target = tmp.set(s[0], s[1], s[2]);
        const jump = t.root.position.distanceToSquared(target) > 64; // >8 м — это респаун, не «догоняем плавно»
        if (jump) t.root.position.copy(target);
        else t.root.position.lerp(target, 1 - Math.exp(-dt * 14));
        tq.set(s[3], s[4], s[5], s[6]);
        if (jump) t.root.quaternion.copy(tq);
        else t.root.quaternion.slerp(tq, 1 - Math.exp(-dt * 14));
        t.curPos.copy(t.root.position);
        t.prevPos.copy(t.root.position);
        t.curQuat.copy(t.root.quaternion);
        t.prevQuat.copy(t.root.quaternion);
        t.turretYaw = s[7];
        if (t.turretPivot) t.turretPivot.rotation.y = s[7];
        t.gunPitch = s[8];
        if (t.hp !== s[9] && t.isPlayer) battle.emit('netHp', s[9], s[10]);
        t.hp = s[9]; t.maxHp = s[10] || t.maxHp;
        const alive = !!s[11];
        if (t.alive !== alive) { t.alive = alive; if (!alive) t.setBurnt(true); else t.setBurnt(false); }
        t.ghost = s[12] ? 1 : 0;
      }
    },
  };
  session.clientTick = (b, dt) => api.apply(session.snap, dt);
  return api;
}
