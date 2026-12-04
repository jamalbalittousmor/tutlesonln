import * as THREE from 'three';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const rand = (a, b) => a + Math.random() * (b - a);
export const randInt = (a, b) => Math.floor(rand(a, b + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const DEG = Math.PI / 180;
export function wrapAngle(a) { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; }
export function approach(v, target, maxStep) { const d = target - v; return Math.abs(d) <= maxStep ? target : v + Math.sign(d) * maxStep; }
export function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
export function parseRange(s) {
  if (s == null || s === '') return null;
  const m = String(s).replace(',', '.').split('-').map(Number);
  return m.length === 2 ? [m[0], m[1]] : [m[0], m[0]];
}
export function fmtTime(sec) { sec = Math.max(0, Math.floor(sec)); const m = Math.floor(sec / 60), s = sec % 60; return m + ':' + String(s).padStart(2, '0'); }
export function fmtNum(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }

// --- Tanki Online space: centimetres, Z up, +Y forward. Game space: metres, Y up, forward = -Z.
export const TO = 0.01;
export function toVec(x, y, z, out = new THREE.Vector3()) { return out.set(x * TO, z * TO, -y * TO); }
const _C = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
const _S = new THREE.Matrix4().makeScale(TO, TO, TO);
const _e = new THREE.Euler(), _m = new THREE.Matrix4();
// matrix taking TO-local vertices (cm) of an object placed at TO pos/rot (R = Rz*Ry*Rx) into game world (m)
export function toMatrix(px, py, pz, rx, ry, rz, out = new THREE.Matrix4()) {
  _e.set(rx || 0, ry || 0, rz || 0, 'ZYX');
  _m.makeRotationFromEuler(_e); _m.setPosition(px, py, pz);
  return out.multiplyMatrices(_S, _C).multiply(_m);
}
// rotation-only version (for directions/normals), returns quaternion in game space
export function toQuat(rx, ry, rz, out = new THREE.Quaternion()) {
  _e.set(rx || 0, ry || 0, rz || 0, 'ZYX');
  _m.makeRotationFromEuler(_e);
  const m = new THREE.Matrix4().multiplyMatrices(_C, _m).multiply(_C.clone().transpose());
  return out.setFromRotationMatrix(m);
}
// TO heading (rotation about TO Z, 0 = facing +Y) -> game yaw about +Y (0 = facing -Z)
export const toYaw = (rz) => rz;

export class Rng {
  constructor(seed = 1) { this.s = seed >>> 0 || 1; }
  next() { let x = this.s; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.s = x >>> 0; return this.s / 4294967296; }
  range(a, b) { return a + this.next() * (b - a); }
}

export class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= []).push(fn); return () => this.off(ev, fn); }
  off(ev, fn) { const a = this._h[ev]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } }
  emit(ev, ...args) { const a = this._h[ev]; if (a) for (const fn of a.slice()) fn(...args); }
}

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
