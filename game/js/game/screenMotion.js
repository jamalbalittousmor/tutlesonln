// T-060 presentation envelope in seconds; independent of simulation and frame rate.
// No moving pattern, camera rotation or image-space displacement.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export class ScreenMotion {
  constructor() { this.reset(); }
  reset() { this.speed = 0; this.nitro = 0; }
  step(dt, { speed = 0, maxSpeed = 10, speedStrength = 0.2, nitroStrength = 0, aim = 0, active = true } = {}) {
    if (!(dt > 0) || ![dt, speed, maxSpeed, speedStrength, nitroStrength, aim].every(Number.isFinite)) return;
    const ratio = clamp((speed / Math.max(4, maxSpeed) - 0.25) / 0.75, 0, 1);
    const visibility = active ? ratio * ratio * (1 - clamp(aim, 0, 1)) : 0;
    for (const [key, target] of [['speed', visibility * clamp(speedStrength, 0, 1)], ['nitro', visibility * clamp(nitroStrength, 0, 1)]]) {
      const response = target > this[key] ? 0.25 : 0.6;
      this[key] += (target - this[key]) * (1 - Math.exp(-dt / response));
      if (this[key] < 0.0001) this[key] = 0;
    }
    // Explicitly disabled settings and aiming suppress the cue immediately.
    if (speedStrength <= 0 || aim >= 1 || !active) this.speed = 0;
    if (nitroStrength <= 0 && this.nitro < 0.0001 || aim >= 1 || !active) this.nitro = 0;
  }
}
