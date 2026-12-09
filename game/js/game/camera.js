// Battle camera.
//  • keyboard style (2011): behind the turret, height with Q/E (PgUp/PgDn, [ ]), smooth follow;
//  • mouse style (like World of Tanks): the mouse orbits the camera around the tank directly (no inertia), the wheel
//    zooms, Shift (or zooming in all the way) = sniper view from the gun; the turret turns towards the point under the
//    crosshair at its own speed; holding the right button = free look (the turret keeps its aim).
// Also: wall collision, respawn "swoop", death view, Shaft scope, camera shake.
import * as THREE from 'three';
import { clamp, damp, lerp, wrapAngle, DEG } from '../core/util.js';
import { settings } from '../core/settings.js';
import { tuning } from '../core/content.js';
import { CameraMotion } from './cameraMotion.js';

const _v = new THREE.Vector3(), _t = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Quaternion();
const _pos = new THREE.Vector3(), _look = new THREE.Vector3(), _sa = new THREE.Vector3(), _sb = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
export const ZOOMS = [2, 4, 8];

export function viewDir(yaw, pitch, out = new THREE.Vector3()) {
  return out.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}

export class TankCamera {
  constructor(battle, cam) {
    this.b = battle; this.cam = cam;
    this.elev = 17 * DEG;  // keyboard style: elevation angle around the target
    this.yaw = 0; this.pitch = 0;
    this.dist = 7.2; this.curDist = 7.2;
    this.target = new THREE.Vector3();
    this.mode = 'follow'; // follow | scope | dead | swoop | free | fixed
    this.swoopT = 1;
    this.swoopFrom = new THREE.Vector3(); this.swoopFromLook = new THREE.Vector3();
    this.shake = 0;
    this.fovBase = settings.get('fov');
    this.free = { pos: new THREE.Vector3(), yaw: 0, pitch: -0.3 };
    this.lookAt = new THREE.Vector3();
    this.zoom = 1;
    // mouse style (orbit)
    this.oYaw = 0; this.oPitch = -0.2; this.oDist = settings.get('cCamDist') || 9;
    this.sniper = false; this.zoomI = 0;
    this.focus = new THREE.Vector3(); this.view = new THREE.Vector3(0, 0, -1);
    this.motion = new CameraMotion(tuning('camera') || undefined); this.focusAim = false; this.focusBlend = 0; this.sourceFocusBlend = 0;
  }
  get mouseStyle() { return settings.get('cMode') === 'mouse'; }
  snap(tank) {
    this.resetPhysicsResponse(); this.focusAim = false; this.focusBlend = 0;
    this.yaw = tank.aimYaw(); this.oYaw = this.yaw; this.oPitch = -0.2; this.curDist = this.mouseStyle ? this.oDist : this.dist;
    this.sniper = false; this.update(0, tank, true);
  }
  startSwoop(tank) {
    this.resetPhysicsResponse(); this.focusAim = false; this.focusBlend = 0;
    this.mode = 'swoop'; this.swoopT = 0; this.sniper = false;
    this.swoopFrom.copy(this.cam.position);
    this.swoopFromLook.copy(this.lookAt);
    this.yaw = tank.aimYaw(); this.oYaw = this.yaw; this.oPitch = -0.2;
  }
  addShake(a) { this.shake = Math.min(1, this.shake + a); }
  // mouse wheel: + = zoom in. Zooming in past the closest distance enters the sniper view
  zoomStep(dir) {
    if (this.sniper) {
      if (dir > 0) this.zoomI = Math.min(ZOOMS.length - 1, this.zoomI + 1);
      else if (this.zoomI > 0) this.zoomI--;
      else { this.sniper = false; this.oDist = 4; }
      return;
    }
    if (dir > 0 && this.oDist <= 3.6) { this.sniper = true; this.zoomI = 0; return; }
    this.oDist = clamp(this.oDist * Math.pow(1.15, -dir), 3.5, 24);
  }
  toggleSniper() { this.sniper = !this.sniper; this.zoomI = 0; }

  samplePhysics(tank, dt) {
    const velocity = tank?.body?.linvel() || tank?.velocity;
    if (!velocity) return;
    if (this.sampleBody !== tank.body || this.sampleTank !== tank) {
      this.resetPhysicsResponse(); this.sampleBody = tank.body; this.sampleTank = tank;
    }
    const focusing = this.focusAim && this.mode === 'follow' && !this.sniper && tank.alive;
    this.sourceFocusBlend = damp(this.sourceFocusBlend, focusing ? 1 : 0, this.motion.tuning.focusResponse, dt);
    this.motion.sample(dt, { speed: Math.hypot(velocity.x, velocity.z), vertical: velocity.y,
      maxSpeed: tank.hs.speed, grounded: tank.grounded,
      active: tank.alive && this.mode === 'follow' && !this.sniper,
      aim: this.sourceFocusBlend, fovStrength: settings.get('cSpeedFov') ?? 1,
      rideStrength: settings.get('cRideMotion') ?? 0.65,
      nitro: tank.effects?.nitro > 0 ? (settings.get('cNitroFov') ?? 0) : 0 });
  }
  rebasePhysics(tank) {
    const velocity = tank?.body?.linvel() || tank?.velocity;
    this.sampleBody = tank?.body; this.sampleTank = tank;
    this.motion.rebase(velocity ? Math.hypot(velocity.x, velocity.z) : NaN, velocity?.y);
  }
  resetPhysicsResponse() { this.motion.reset(); this.sourceFocusBlend = 0; this.sampleBody = null; this.sampleTank = null; }

  // keyboard style: desired follow pose behind the turret
  pose(tank, outPos, outLook, dt, instant) {
    const size = tank.radius || 2.5;
    const tyaw = tank.aimYaw();
    if (instant) this.yaw = tyaw;
    else this.yaw += wrapAngle(tyaw - this.yaw) * (1 - Math.exp(-7 * dt));
    this.target.copy(tank.root.position); this.target.y += 1.35 + size * 0.12;
    let pitch = 0;
    if (settings.get('camFollowPitch')) {
      const f = tank.forward(_d); const tilt = Math.asin(clamp(f.y, -1, 1));
      const hy = Math.atan2(-f.x, -f.z); const al = Math.cos(wrapAngle(hy - this.yaw));
      pitch = tilt * al;
    }
    this.pitch = instant ? pitch : damp(this.pitch, pitch, 4, dt);
    const dist = (this.dist + size * 0.9) * (0.92 + 0.35 * Math.sin(this.elev));
    const e = this.elev + this.pitch * 0.85;
    const back = _d.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    outPos.copy(this.target).addScaledVector(back, Math.cos(e) * dist).addScaledVector(UP, Math.sin(e) * dist + 0.4);
    const dir = _v.subVectors(outPos, this.target); const L = dir.length(); dir.divideScalar(L);
    const hit = this.b.physics.cast(this.target, dir, L + 0.4, { staticOnly: true });
    let want = L;
    if (hit) want = Math.max(0.6, hit.dist - 0.4);
    if (instant || want < this.curDist) this.curDist = want; else this.curDist = damp(this.curDist, want, 3, dt);
    outPos.copy(this.target).addScaledVector(dir, this.curDist);
    const ahead = 5 + 6 * Math.cos(this.elev);
    outLook.copy(this.target).addScaledVector(back, -ahead);
    outLook.y += -0.3 - Math.sin(this.elev) * 1.6 + Math.sin(this.pitch) * ahead;
    this.view.subVectors(outLook, outPos).normalize();
    this.focus.copy(this.target);
  }
  // mouse style: orbit pose. The aim ray (focus point above the tank along the orbit direction) is shown slightly above the
  // screen centre: the camera looks a few degrees lower, so the tank sits lower in the frame and does not cover the target.
  orbitPose(tank, outPos, outLook, dt, instant) {
    const size = tank.radius || 2.5;
    const V = viewDir(this.oYaw, this.oPitch, this.view);
    if (this.sniper && this.mode !== 'dead') {
      const eye = tank.worldMuzzle(0, _t); eye.y += 0.45;
      outPos.copy(eye).addScaledVector(V, 0.6);
      outLook.copy(outPos).addScaledVector(V, 10);
      this.focus.copy(outPos); this.curDist = 0; this.zDist = 3.5;
      return;
    }
    if (instant || this.zDist == null) this.zDist = this.oDist;
    else this.zDist = damp(this.zDist, this.oDist, 12, dt);
    const dist = this.zDist + (this.mode === 'dead' ? 4 : 0);
    const f = this.focus.copy(tank.root.position); f.y += 1.7 + size * 0.12 + dist * 0.09;
    const back = _d.copy(V).negate();
    const hit = this.b.physics.cast(f, back, dist + 0.35, { staticOnly: true });
    const want = hit ? Math.max(0.9, hit.dist - 0.35) : dist;
    if (instant || want < this.curDist) this.curDist = want; else this.curDist = damp(this.curDist, want, 6, dt);
    outPos.copy(f).addScaledVector(back, this.curDist);
    const fovV = (this.cam.fov || 70) * DEG;
    const off = Math.atan(0.2 * Math.tan(fovV / 2));
    const L = viewDir(this.oYaw, this.oPitch - off, _sa);
    outLook.copy(outPos).addScaledVector(L, 10);
  }
  targetPose(tank, pos, look, dt, instant) {
    if (this.mouseStyle) this.orbitPose(tank, pos, look, dt, instant); else this.pose(tank, pos, look, dt, instant);
  }

  update(dt, tank, instant = false) {
    const cam = this.cam;
    let fov = this.fovBase;
    if (this.mode === 'free' || this.mode === 'fixed') return this.updateFree(dt);
    if (!tank) return;
    if (this.shake > 0) { this.motion.impulse(this.shake); this.shake = 0; }
    const focusing = this.focusAim && this.mode === 'follow' && !this.sniper && tank.alive;
    this.focusBlend = damp(this.focusBlend, focusing ? 1 : 0, this.motion.tuning.focusResponse, dt);
    this.motion.render(dt, this.b.cameraAlpha ?? 1);
    if (this.mode === 'scope') {
      // Shaft: eye just above the muzzle, looking along the scope direction
      const w = tank.weapon;
      const dir = w.scopeDir(_d);
      const eye = w.eyePos(_t);
      cam.position.copy(eye);
      this.lookAt.copy(eye).addScaledVector(dir, 50);
      this.view.copy(dir); this.focus.copy(eye);
      cam.up.copy(UP);
      cam.lookAt(this.lookAt);
      const z = w.zoom ? w.zoom() : 1;
      this.zoom = z;
      cam.fov = clamp(fov / z, 6, fov);
      cam.updateProjectionMatrix();
      return;
    }
    const pos = _pos.set(0, 0, 0), look = _look.set(0, 0, 0);
    if (this.mode === 'dead' && !this.mouseStyle) this.elev = clamp(this.elev + dt * 0.08, 0, 50 * DEG);
    this.targetPose(tank, pos, look, dt, instant);
    if (this.mode === 'follow' && !this.sniper) {
      // Move eye and look target together: bumps never steer the aim ray or roll the horizon.
      pos.y += this.motion.offset; look.y += this.motion.offset;
    }
    if (this.mode === 'swoop') {
      this.swoopT = Math.min(1, this.swoopT + dt / 1.3);
      const k = this.swoopT; const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const mid = _t.lerpVectors(this.swoopFrom, pos, 0.5); mid.y = Math.max(this.swoopFrom.y, pos.y) + 28;
      const a = _sa.lerpVectors(this.swoopFrom, mid, e), b = _sb.lerpVectors(mid, pos, e);
      pos.lerpVectors(a, b, e);
      look.lerpVectors(this.swoopFromLook, look, Math.min(1, e * 1.4));
      if (this.swoopT >= 1) this.mode = 'follow';
    }
    const jolt = this.motion.kick * (settings.get('pCamShake') ?? 1) * (this.sniper ? .2 : 1 - this.focusBlend * .65);
    // A brief damped recoil, no random camera noise and no alteration of aim angles.
    _v.copy(this.view).multiplyScalar(-jolt); _v.y += jolt * .25;
    pos.add(_v); look.add(_v);
    cam.position.copy(pos); this.lookAt.copy(look);
    cam.up.copy(UP);
    cam.lookAt(look);
    if (this.mouseStyle && this.sniper && this.mode === 'follow') fov = fov / ZOOMS[this.zoomI];
    // A dead guest takes no more physics samples. Don't keep projecting the
    // last live response: let the existing projection filter return to base.
    else if (this.mode === 'follow' && tank.alive) {
      const focusZoom = clamp(settings.get('cFocusZoom') || this.motion.tuning.focusZoom, 1.1, 2.5);
      const focusedFov = 2 * Math.atan(Math.tan(this.fovBase * DEG / 2) / focusZoom) / DEG;
      fov = lerp(this.fovBase, focusedFov, this.focusBlend) + this.motion.fov;
    }
    this.zoom = Math.tan(this.fovBase * DEG / 2) / Math.tan(cam.fov * DEG / 2);
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = lerp(cam.fov, fov, instant ? 1 : 1 - Math.exp(-14 * dt)); cam.updateProjectionMatrix(); }
  }
  // keyboard style height control (Q/E): positive = up
  changeHeight(d) { this.elev = clamp(this.elev + d, -4 * DEG, 62 * DEG); }

  updateFree(dt) {
    const f = this.free, cam = this.cam;
    cam.position.copy(f.pos);
    _q.setFromEuler(new THREE.Euler(f.pitch, f.yaw, 0, 'YXZ'));
    cam.quaternion.copy(_q);
    viewDir(f.yaw, f.pitch, this.view); this.focus.copy(f.pos);
  }
}
