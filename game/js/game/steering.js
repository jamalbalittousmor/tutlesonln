// Local command presentation is sampled per frame; this filter advances per physics tick.
// Remote host commands and prediction replay already contain applied steer values.
import { approach } from '../core/util.js';

export class SteeringFilter {
  constructor() { this.reset(); }
  reset() { this.target = 0; this.value = 0; this.smoothing = .5; }
  setTarget(target, smoothing = .5) { this.target = target; this.smoothing = smoothing; }
  advance(dt) {
    const st = this.target, sm = this.smoothing;
    if (!(sm > 0)) return this.value = st;
    if (st !== 0 && Math.sign(st) !== Math.sign(this.value)) this.value = 0;
    const duration = Math.abs(st) > Math.abs(this.value) ? .02 + .3 * sm : .02 + .16 * sm;
    return this.value = approach(this.value, st, dt / duration);
  }
}

export function resetLocalSteering(battle, tank = battle.player) {
  if (tank && tank !== battle.player && tank !== battle.steeringTank) return;
  battle.steering?.reset(); battle.steerS = 0;
  if (tank?.input) tank.input.steer = 0;
}

export function setSteeringTarget(battle, target, smoothing = .5, mode = battle.steeringMode ?? null) {
  const tank = battle.player;
  if (!battle.steering) battle.steering = new SteeringFilter();
  if (battle.steeringTank !== tank || battle.steeringMode !== mode) {
    resetLocalSteering(battle); battle.steeringTank = tank; battle.steeringMode = mode;
  }
  battle.steering.setTarget(target, smoothing);
  return battle.steering;
}

// Public for isolated chassis studies too: no app, DOM, camera or render coordinates.
export function advanceLocalSteering(battle, dt) {
  if (!battle.steering) return battle.player?.input?.steer ?? 0;
  const tank = battle.player;
  if (tank !== battle.steeringTank || !tank?.alive || battle.paused || battle.uiPaused || battle.state !== 'play') {
    resetLocalSteering(battle); return 0;
  }
  battle.steerS = battle.steering.advance(dt);
  tank.input.steer = battle.steerS;
  return battle.steerS;
}
