// RAF timestamps/deadlines are in milliseconds. This gate never reads a clock,
// schedules callbacks, or supplies simulation dt; the caller keeps its actual last.
// A >1 s callback gap starts a new cadence phase, avoiding an almost-immediate
// follow-up frame when the old grid happens to end inside the early allowance.
const EARLY_MS = 1.5, EPSILON_MS = 1e-7, PAUSE_MS = 1000;

export class FrameLimiter {
  constructor() { this.lastTimestamp = null; this.reset(); }
  // Reset only the cadence, retaining the monotonic RAF-clock guard. Create a new
  // limiter for a new time origin. Used on manual-mode transitions and cap changes.
  reset() { this.limit = null; this.deadline = null; }
  accept(now, limit = 0) {
    if (!Number.isFinite(now) || now < 0 || (this.lastTimestamp !== null && now <= this.lastTimestamp)) return false;
    const resumed = this.lastTimestamp !== null && now - this.lastTimestamp > PAUSE_MS;
    this.lastTimestamp = now;
    const cap = Number.isFinite(limit) && limit > 0 ? limit : 0;
    if (cap !== this.limit || resumed) {
      this.limit = cap; this.deadline = cap > 0 ? now + 1000 / cap : null;
      return true;
    }
    if (cap === 0) return true;
    const period = 1000 / cap;
    // Keep the existing small RAF-jitter allowance, bounded below one period.
    // An early acceptance still advances the ORIGINAL deadline: its timing error
    // is carried forward instead of allowing a permanently faster cadence.
    const tolerance = Math.min(EARLY_MS, period / 4);
    if (now + tolerance + EPSILON_MS < this.deadline) return false;
    // Skip only deadlines already passed at actual now, not future slots within
    // the early allowance. A delayed callback admits one frame, never a burst.
    this.deadline += Math.max(1, Math.floor((now - this.deadline + EPSILON_MS) / period) + 1) * period;
    return true;
  }
}
