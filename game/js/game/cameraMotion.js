// Numeric camera response, independent of rendering and the input device.
export const CAMERA_DEFAULTS = Object.freeze({ speedFov: 8, accelFov: 2, fovResponse: 3, nitroFov: 3,
  bumpScale: 0.0025, bumpLimit: 0.065, spring: 14, focusZoom: 1.75, focusResponse: 12 });
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export class CameraMotion {
  constructor(tuning = CAMERA_DEFAULTS) { this.tuning = { ...CAMERA_DEFAULTS, ...tuning }; this.reset(); }
  reset() { this.lastSpeed = null; this.lastVertical = null; this.fov = 0; this.offset = 0; this.velocity = 0; this.kick = 0; this.kickVelocity = 0; }
  impulse(strength) { this.kickVelocity = clamp(this.kickVelocity + strength * 6, 0, 5); }
  step(dt, { speed = 0, vertical = 0, maxSpeed = 10, grounded = 0, active = true, aim = 0, fovStrength = 1, rideStrength = 1, nitro = 0 } = {}) {
    if (!(dt > 0) || ![speed, vertical, maxSpeed].every(Number.isFinite)) return;
    if (dt > 0.25) { this.reset(); return; }
    aim = clamp(aim, 0, 1);
    if (!Number.isFinite(aim)) return;
    const t = this.tuning, acceleration = this.lastSpeed == null ? 0 : (speed - this.lastSpeed) / dt;
    const verticalAcceleration = this.lastVertical == null ? 0 : (vertical - this.lastVertical) / dt;
    this.lastSpeed = speed; this.lastVertical = vertical;
    const ratio = clamp(speed / Math.max(4, maxSpeed), 0, 1);
    const n = clamp(nitro, 0, 1);
    const targetFov = active ? ((t.speedFov * ratio * ratio + t.accelFov * clamp(acceleration / 6, 0, 1)) * clamp(fovStrength, 0, 1) + t.nitroFov * n) * (1 - aim) : 0;
    this.fov += (targetFov - this.fov) * (1 - Math.exp(-t.fovResponse * dt));
    const moving = speed > 0.5 || vertical < -1;
    const target = active && moving && grounded > 0 ? -clamp(verticalAcceleration * t.bumpScale, -t.bumpLimit, t.bumpLimit) *
      clamp(rideStrength, 0, 1) * (1 - aim * 0.85) * (1 + 0.45 * n) : 0;
    // Exact critically damped spring for a constant target over this frame.
    const delta = this.offset - target, j = this.velocity + t.spring * delta, decay = Math.exp(-t.spring * dt);
    this.offset = target + (delta + j * dt) * decay;
    this.velocity = (this.velocity - t.spring * j * dt) * decay;
    this.offset = clamp(this.offset, -t.bumpLimit, t.bumpLimit);
    const spring = 16, jolt = this.kickVelocity + spring * this.kick, fade = Math.exp(-spring * dt);
    this.kick = clamp((this.kick + jolt * dt) * fade, 0, .14);
    this.kickVelocity = (this.kickVelocity - spring * jolt * dt) * fade;
  }
}
