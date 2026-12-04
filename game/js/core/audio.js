// Sound v3. Everything is synthesised by default (the 2011 archive has no audio): one-shots are pre-rendered with
// OfflineAudioContext from layered recipes (transient + body + sub thump + metal ring + room tail), loops are rendered
// seamless buffers, engines are live voices. Your own / original sound files can replace any sound: put them into
// game/sounds/ (see README.txt there) — files are listed by launcher.py (sounds/index.json) or by a static index.json.
// Mixer: master (volume) → compressor → limiter; buses sfx (vSfx), engines (vEngine), ui (vUi); shared room reverb send;
// positional sounds get a distance low-pass and more reverb far away.
import { settings } from './settings.js';

const SR = 44100;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);
let noiseBuf = null;
function noise(ctx, dur) {
  if (!noiseBuf || noiseBuf.sampleRate !== ctx.sampleRate) {
    noiseBuf = new AudioBuffer({ length: ctx.sampleRate * 3, numberOfChannels: 1, sampleRate: ctx.sampleRate });
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const b = new AudioBuffer({ length: Math.max(1, Math.ceil(dur * ctx.sampleRate)), numberOfChannels: 1, sampleRate: ctx.sampleRate });
  const off = Math.floor(Math.random() * Math.max(1, noiseBuf.length - b.length));
  b.copyToChannel(noiseBuf.getChannelData(0).subarray(off, off + b.length), 0);
  return new AudioBufferSourceNode(ctx, { buffer: b });
}
function env(p, pts) { p.setValueAtTime(pts[0][1], pts[0][0]); for (let i = 1; i < pts.length; i++) { const [t, v, k] = pts[i]; if (k === 'lin') p.linearRampToValueAtTime(v, t); else p.exponentialRampToValueAtTime(Math.max(1e-4, v), t); } }
function gain(ctx, v = 1) { return new GainNode(ctx, { gain: v }); }
function filt(ctx, type, f, Q = 0.7) { return new BiquadFilterNode(ctx, { type, frequency: f, Q }); }
function osc(ctx, type, f) { return new OscillatorNode(ctx, { type, frequency: f }); }
function shaper(ctx, amt = 4) {
  const n = 1024, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(x * amt) / Math.tanh(amt); }
  return new WaveShaperNode(ctx, { curve: c, oversample: '2x' });
}
const chain = (...n) => { for (let i = 0; i < n.length - 1; i++) n[i].connect(n[i + 1]); return n[n.length - 1]; };
// room impulse response: decaying filtered noise (early reflections + diffuse tail)
function makeIR(ctx, len = 1.6, decay = 3.2, ch = 1) {
  const n = Math.ceil(len * ctx.sampleRate), b = new AudioBuffer({ length: n, numberOfChannels: ch, sampleRate: ctx.sampleRate });
  for (let c = 0; c < ch; c++) {
    const d = b.getChannelData(c); let lp = 0;
    for (let i = 0; i < n; i++) { const t = i / n; lp += (Math.random() * 2 - 1 - lp) * (0.55 - 0.4 * t); d[i] = lp * Math.pow(1 - t, decay); }
    for (let k = 0; k < 7; k++) { const at = Math.floor(rnd(0.008, 0.07) * ctx.sampleRate); d[at] += rnd(-0.6, 0.6); }
  }
  return b;
}

// ---- layer recipes for the offline renderer: (c = context, o = output, t = start time, options)
const L = {
  // sharp transient (the "crack" of a shot)
  click(c, o, t, { f = 4500, dur = 0.012, v = 0.6 } = {}) {
    const n = noise(c, dur + 0.01), hf = filt(c, 'highpass', f, 0.8), g = gain(c, 0);
    env(g.gain, [[t, 0.0001], [t + 0.0008, v, 'lin'], [t + dur, 0.0001]]); chain(n, hf, g, o); n.start(t);
  },
  // low pitch-drop thump (the "punch")
  thump(c, o, t, { f0 = 140, f1 = 40, dur = 0.35, v = 1, drive = 0 } = {}) {
    const s = osc(c, 'sine', f0), g = gain(c, 0);
    env(s.frequency, [[t, f0], [t + dur * 0.8, f1]]); env(g.gain, [[t, 0.0001], [t + 0.004, v, 'lin'], [t + dur, 0.0001]]);
    if (drive) chain(s, shaper(c, drive), g, o); else chain(s, g, o); s.start(t); s.stop(t + dur + 0.02);
  },
  // filtered noise body with a falling cutoff
  body(c, o, t, { type = 'lowpass', f0 = 4000, f1 = 300, q = 0.7, dur = 0.5, v = 0.8, attack = 0.002, drive = 0, hold = 0.04 } = {}) {
    const n = noise(c, dur + 0.05), f = filt(c, type, f0, q), g = gain(c, 0);
    env(f.frequency, [[t, f0], [t + dur * 0.9, f1]]);
    env(g.gain, [[t, 0.0001], [t + attack, v, 'lin'], [t + attack + hold, v * 0.7], [t + dur, 0.0001]]);
    if (drive) chain(n, f, shaper(c, drive), g, o); else chain(n, f, g, o); n.start(t);
  },
  // inharmonic metal ring (armour, barrel)
  metal(c, o, t, { f = 900, dur = 0.4, v = 0.3, parts = [1, 2.76, 5.4, 8.93], dec = 1 } = {}) {
    parts.forEach((m, i) => {
      const s = osc(c, 'sine', f * m * rnd(0.985, 1.015)), g = gain(c, 0), d = dur / (1 + i * 0.6 * dec);
      env(g.gain, [[t, 0.0001], [t + 0.002, v / (1 + i * 0.7), 'lin'], [t + d, 0.0001]]); chain(s, g, o); s.start(t); s.stop(t + d + 0.02);
    });
  },
  // tonal sweep
  tone(c, o, t, { type = 'sine', f0 = 800, f1 = 400, dur = 0.2, v = 0.3, attack = 0.003, lp = 0 } = {}) {
    const s = osc(c, type, f0), g = gain(c, 0);
    env(s.frequency, [[t, f0], [t + dur, f1]]); env(g.gain, [[t, 0.0001], [t + attack, v, 'lin'], [t + dur, 0.0001]]);
    if (lp) chain(s, filt(c, 'lowpass', lp), g, o); else chain(s, g, o); s.start(t); s.stop(t + dur + 0.02);
  },
  // random short crackles (debris, burning)
  crackle(c, o, t, { n = 10, span = 0.6, v = 0.35, f0 = 600, f1 = 3500 } = {}) {
    for (let i = 0; i < n; i++) {
      const at = t + Math.pow(Math.random(), 1.6) * span, k = noise(c, 0.05), bf = filt(c, 'bandpass', rnd(f0, f1), 2.5), g = gain(c, 0);
      env(g.gain, [[at, 0.0001], [at + 0.002, v * rnd(0.3, 1), 'lin'], [at + rnd(0.01, 0.045), 0.0001]]); chain(k, bf, g, o); k.start(at);
    }
  },
  // room tail: returns an input node that is mixed dry + reverberated
  verb(c, o, wet = 0.3, len = 1.4, decay = 3) {
    const inp = gain(c, 1), cv = new ConvolverNode(c, { buffer: makeIR(c, len, decay) }), wg = gain(c, wet);
    inp.connect(o); chain(inp, cv, wg, o); return inp;
  },
};

// ---- sound definitions: name → [duration s, (ctx, out) => void]
const DEF = {
  // Смоки: compact cannon — crack + punch + powder blast + barrel ring
  smoky: [1.4, (c, o0) => {
    const o = L.verb(c, o0, 0.22, 1.2);
    L.click(c, o, 0, { f: 3500, dur: 0.014, v: 0.75 });
    L.thump(c, o, 0, { f0: 165, f1: 42, dur: 0.32, v: 1.05, drive: 2 });
    L.body(c, o, 0, { f0: 5200, f1: 260, dur: 0.6, v: 0.85, drive: 3, hold: 0.03 });
    L.body(c, o, 0.02, { type: 'bandpass', f0: 900, f1: 250, q: 1.2, dur: 0.35, v: 0.35 });
    L.metal(c, o, 0.004, { f: 1180, dur: 0.22, v: 0.07 });
  }],
  // Гром: heavy artillery — deeper, longer, rolling tail
  thunder: [2.4, (c, o0) => {
    const o = L.verb(c, o0, 0.32, 1.8, 2.6);
    L.click(c, o, 0, { f: 2800, dur: 0.02, v: 0.8 });
    L.thump(c, o, 0, { f0: 120, f1: 28, dur: 0.75, v: 1.3, drive: 2.5 });
    L.body(c, o, 0, { f0: 3800, f1: 140, dur: 1.5, v: 1.0, drive: 4, hold: 0.08 });
    L.body(c, o, 0.05, { type: 'bandpass', f0: 600, f1: 120, q: 0.9, dur: 1.2, v: 0.4 });
    L.crackle(c, o, 0.04, { n: 8, span: 0.4, v: 0.25, f0: 400, f1: 2200 });
  }],
  // generic explosion (Гром shell, mine)
  boom: [2.0, (c, o0) => {
    const o = L.verb(c, o0, 0.3, 1.6, 2.8);
    L.click(c, o, 0, { f: 2000, dur: 0.02, v: 0.6 });
    L.thump(c, o, 0, { f0: 100, f1: 26, dur: 0.7, v: 1.25, drive: 2 });
    L.body(c, o, 0, { f0: 2800, f1: 110, dur: 1.4, v: 0.95, drive: 3.5, hold: 0.1 });
    L.crackle(c, o, 0.03, { n: 14, span: 0.9, v: 0.3 });
  }],
  // tank destroyed: explosion + metal debris + burning crackle
  tankBoom: [3.4, (c, o0) => {
    const o = L.verb(c, o0, 0.34, 2.0, 2.4);
    L.click(c, o, 0, { f: 1800, dur: 0.03, v: 0.7 });
    L.thump(c, o, 0, { f0: 85, f1: 22, dur: 1.4, v: 1.4, drive: 2.5 });
    L.body(c, o, 0, { f0: 2600, f1: 100, dur: 2.8, v: 1.1, drive: 5, hold: 0.15 });
    L.metal(c, o, 0.05, { f: 420, dur: 0.9, v: 0.2 });
    L.metal(c, o, 0.45, { f: 760, dur: 0.4, v: 0.08 });
    L.metal(c, o, 0.8, { f: 1100, dur: 0.3, v: 0.06 });
    L.crackle(c, o, 0.1, { n: 26, span: 2.4, v: 0.32, f0: 500, f1: 3000 });
  }],
  // Рельса: rising electric charge
  railCharge: [1.15, (c, o) => {
    const s = osc(c, 'sawtooth', 170), f = filt(c, 'bandpass', 500, 7), g = gain(c, 0);
    env(s.frequency, [[0, 150], [1.1, 1150]]); env(f.frequency, [[0, 380], [1.1, 3600]]); env(g.gain, [[0, 0.03], [1.02, 0.5], [1.15, 0.0001]]); chain(s, f, g, o); s.start();
    const s2 = osc(c, 'sine', 300), g2 = gain(c, 0); env(s2.frequency, [[0, 280], [1.1, 2300]]); env(g2.gain, [[0, 0.02], [1.02, 0.22], [1.15, 0.0001]]); chain(s2, g2, o); s2.start();
    const lfo = osc(c, 'sine', 14), lg = gain(c, 0.25); env(lfo.frequency, [[0, 9], [1.1, 38]]); lfo.connect(lg); lg.connect(g.gain); lfo.start();
    L.body(c, o, 0, { type: 'bandpass', f0: 1500, f1: 7000, q: 3, dur: 1.15, v: 0.05, attack: 0.9, hold: 0.1 });
  }],
  // Рельса: shot — crack, zap, punch, electric afterglow
  railShot: [1.6, (c, o0) => {
    const o = L.verb(c, o0, 0.3, 1.5);
    L.click(c, o, 0, { f: 5000, dur: 0.03, v: 0.9 });
    L.body(c, o, 0, { type: 'highpass', f0: 2600, f1: 1200, dur: 0.25, v: 0.8 });
    L.tone(c, o, 0, { type: 'sawtooth', f0: 3200, f1: 110, dur: 0.42, v: 0.42, lp: 6000 });
    L.thump(c, o, 0, { f0: 110, f1: 30, dur: 0.9, v: 1.05, drive: 1.5 });
    const n = noise(c, 1.2), bf = filt(c, 'bandpass', 2200, 4), g = gain(c, 0), am = osc(c, 'square', 46), ag = gain(c, 0.12);
    env(g.gain, [[0.05, 0.0001], [0.08, 0.16, 'lin'], [1.2, 0.0001]]); am.connect(ag); ag.connect(g.gain); chain(n, bf, g, o); n.start(0.05); am.start(0.05);
  }],
  // Твинс: plasma blip
  twins: [0.45, (c, o0) => {
    const o = L.verb(c, o0, 0.15, 0.8);
    L.tone(c, o, 0, { type: 'square', f0: 1350, f1: 170, dur: 0.18, v: 0.3, lp: 3200 });
    L.tone(c, o, 0, { type: 'sine', f0: 620, f1: 120, dur: 0.16, v: 0.4 });
    L.body(c, o, 0, { type: 'bandpass', f0: 2400, f1: 900, q: 1.4, dur: 0.12, v: 0.4 });
  }],
  plasmaHit: [0.5, (c, o0) => {
    const o = L.verb(c, o0, 0.18, 0.8);
    L.body(c, o, 0, { type: 'bandpass', f0: 1800, f1: 500, q: 1.2, dur: 0.32, v: 0.55 });
    L.thump(c, o, 0, { f0: 180, f1: 60, dur: 0.18, v: 0.5 });
    L.crackle(c, o, 0.01, { n: 5, span: 0.2, v: 0.15, f0: 2000, f1: 5000 });
  }],
  // Рикошет: energetic "pew" with a metallic edge
  ricochet: [0.5, (c, o0) => {
    const o = L.verb(c, o0, 0.18, 0.9);
    L.tone(c, o, 0, { type: 'triangle', f0: 700, f1: 2100, dur: 0.07, v: 0.35 });
    L.tone(c, o, 0.06, { type: 'triangle', f0: 2100, f1: 480, dur: 0.22, v: 0.3 });
    L.body(c, o, 0, { type: 'bandpass', f0: 3000, f1: 1200, q: 2, dur: 0.18, v: 0.35 });
  }],
  bounce: [0.45, (c, o0) => {
    const o = L.verb(c, o0, 0.2, 0.8);
    L.tone(c, o, 0, { type: 'sine', f0: 2100, f1: 1250, dur: 0.18, v: 0.3 });
    L.metal(c, o, 0, { f: 1500, dur: 0.2, v: 0.08 });
    L.click(c, o, 0, { f: 3000, dur: 0.01, v: 0.35 });
  }],
  // Шафт: heavy sniper shot — long crack and a rolling echo
  shaftShot: [2.4, (c, o0) => {
    const o = L.verb(c, o0, 0.42, 2.0, 2.2);
    L.click(c, o, 0, { f: 6000, dur: 0.018, v: 0.95 });
    L.thump(c, o, 0, { f0: 130, f1: 32, dur: 0.6, v: 1.25, drive: 2.5 });
    L.body(c, o, 0, { f0: 6500, f1: 180, dur: 1.0, v: 0.95, drive: 3.5, hold: 0.03 });
    L.metal(c, o, 0.003, { f: 860, dur: 0.5, v: 0.09 });
  }],
  // shell hits a tank (positional): armour clank
  hit: [0.6, (c, o0) => {
    const o = L.verb(c, o0, 0.16, 0.7);
    L.click(c, o, 0, { f: 2500, dur: 0.012, v: 0.7 });
    L.metal(c, o, 0, { f: rnd(560, 760), dur: 0.42, v: 0.32 });
    L.body(c, o, 0, { f0: 3200, f1: 350, dur: 0.16, v: 0.5, drive: 2 });
  }],
  // the player's tank is hit (not positional): heavy close clang
  hitTaken: [0.9, (c, o0) => {
    const o = L.verb(c, o0, 0.2, 0.8);
    L.click(c, o, 0, { f: 1800, dur: 0.018, v: 0.8 });
    L.thump(c, o, 0, { f0: 210, f1: 55, dur: 0.22, v: 0.95, drive: 2 });
    L.metal(c, o, 0, { f: 410, dur: 0.75, v: 0.34, dec: 0.7 });
    L.body(c, o, 0, { f0: 2400, f1: 200, dur: 0.3, v: 0.55, drive: 2.5 });
  }],
  // UI: your shot hit somebody / destroyed somebody
  hitMark: [0.12, (c, o) => {
    L.tone(c, o, 0, { type: 'sine', f0: 2350, f1: 2200, dur: 0.07, v: 0.28, attack: 0.001 });
    L.tone(c, o, 0, { type: 'sine', f0: 3520, f1: 3400, dur: 0.05, v: 0.1, attack: 0.001 });
    L.click(c, o, 0, { f: 6000, dur: 0.006, v: 0.2 });
  }],
  killMark: [0.55, (c, o) => {
    L.tone(c, o, 0, { type: 'triangle', f0: 1320, f1: 1310, dur: 0.12, v: 0.3, attack: 0.002 });
    L.tone(c, o, 0.09, { type: 'triangle', f0: 1980, f1: 1960, dur: 0.32, v: 0.3, attack: 0.002 });
    L.thump(c, o, 0, { f0: 160, f1: 70, dur: 0.2, v: 0.35 });
  }],
  pickup: [0.5, (c, o) => {
    [[0, 1046], [0.07, 1318], [0.14, 1568]].forEach(([t, f0]) => { const s = osc(c, 'triangle', f0); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.01, 0.35], [t + 0.3, 0.001]]); chain(s, g, o); s.start(t); s.stop(t + 0.32); });
  }],
  supply: [0.7, (c, o) => {
    const n = noise(c, 0.7); const bf = filt(c, 'bandpass', 500, 2); const g = gain(c); env(bf.frequency, [[0, 300], [0.6, 4000]]); env(g.gain, [[0, 0.05], [0.3, 0.45], [0.7, 0.001]]); chain(n, bf, g, o); n.start();
    const s = osc(c, 'sine', 300); const g2 = gain(c); env(s.frequency, [[0, 300], [0.5, 900]]); env(g2.gain, [[0, 0.001], [0.25, 0.25], [0.65, 0.001]]); chain(s, g2, o); s.start(); s.stop(0.7);
  }],
  medkit: [0.9, (c, o) => {
    [[0, 523], [0.1, 659], [0.2, 784], [0.3, 1046]].forEach(([t, f0]) => { const s = osc(c, 'sine', f0); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.02, 0.25], [t + 0.5, 0.001]]); chain(s, g, o); s.start(t); s.stop(t + 0.55); });
  }],
  flagTake: [0.8, (c, o) => {
    [[0, 440], [0.18, 660]].forEach(([t, f0]) => { const s = osc(c, 'square', f0); const f = filt(c, 'lowpass', 2000); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.02, 0.25], [t + 0.45, 0.001]]); chain(s, f, g, o); s.start(t); s.stop(t + 0.5); });
  }],
  flagCapture: [1.6, (c, o) => {
    [[0, 523], [0.14, 659], [0.28, 784], [0.42, 1046], [0.62, 784], [0.76, 1046]].forEach(([t, f0], i) => { const s = osc(c, 'square', f0); const f = filt(c, 'lowpass', 2600); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.02, 0.22], [t + (i === 5 ? 0.8 : 0.16), 0.001]]); chain(s, f, g, o); s.start(t); s.stop(t + 0.85); });
  }],
  flagReturn: [0.8, (c, o) => {
    [[0, 784], [0.16, 523]].forEach(([t, f0]) => { const s = osc(c, 'triangle', f0); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.02, 0.3], [t + 0.4, 0.001]]); chain(s, g, o); s.start(t); s.stop(t + 0.45); });
  }],
  flagLost: [0.9, (c, o) => {
    [[0, 392], [0.2, 330], [0.4, 262]].forEach(([t, f0]) => { const s = osc(c, 'sawtooth', f0); const f = filt(c, 'lowpass', 1200); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.02, 0.2], [t + 0.35, 0.001]]); chain(s, f, g, o); s.start(t); s.stop(t + 0.4); });
  }],
  mineSet: [0.4, (c, o) => {
    [[0, 1200], [0.15, 1200]].forEach(([t, f0]) => { const s = osc(c, 'sine', f0); const g = gain(c); env(g.gain, [[t, 0.0001], [t + 0.005, 0.3], [t + 0.08, 0.001]]); chain(s, g, o); s.start(t); s.stop(t + 0.1); });
  }],
  click: [0.05, (c, o) => {
    const n = noise(c, 0.02); const hf = filt(c, 'highpass', 4000); const g = gain(c); env(g.gain, [[0, 0.4], [0.02, 0.001]]); chain(n, hf, g, o); n.start();
    const s = osc(c, 'sine', 2200); const g2 = gain(c); env(g2.gain, [[0, 0.15], [0.03, 0.001]]); chain(s, g2, o); s.start(); s.stop(0.04);
  }],
  tick: [0.03, (c, o) => { const s = osc(c, 'sine', 3000); const g = gain(c); env(g.gain, [[0, 0.06], [0.02, 0.001]]); chain(s, g, o); s.start(); s.stop(0.03); }],
  beep: [0.15, (c, o) => { const s = osc(c, 'sine', 880); const g = gain(c); env(g.gain, [[0, 0.001], [0.01, 0.3], [0.14, 0.001]]); chain(s, g, o); s.start(); s.stop(0.15); }],
  spawn: [0.8, (c, o) => {
    const s = osc(c, 'sine', 220); const g = gain(c); env(s.frequency, [[0, 180], [0.6, 520]]); env(g.gain, [[0, 0.001], [0.2, 0.25], [0.75, 0.001]]); chain(s, g, o); s.start(); s.stop(0.8);
    const n = noise(c, 0.8); const bf = filt(c, 'bandpass', 900, 1.5); const g2 = gain(c); env(bf.frequency, [[0, 400], [0.7, 2500]]); env(g2.gain, [[0, 0.001], [0.3, 0.15], [0.8, 0.001]]); chain(n, bf, g2, o); n.start();
  }],
  dry: [0.15, (c, o) => { const s = osc(c, 'square', 220); const f = filt(c, 'lowpass', 900); const g = gain(c); env(g.gain, [[0, 0.15], [0.12, 0.001]]); chain(s, f, g, o); s.start(); s.stop(0.14); }],
};
// loop buffers (made seamless by a crossfade): flame, frost, isida, shaft scope hum, tracks
const LOOPS = {
  flame: [2.1, (c, o) => {
    const n = noise(c, 2.1), lp = filt(c, 'lowpass', 1100, 0.6), g = gain(c, 0.7); chain(n, lp, shaper(c, 2), g, o); n.start();
    const n2 = noise(c, 2.1), bp = filt(c, 'bandpass', 2600, 0.8), g2 = gain(c, 0.16); chain(n2, bp, g2, o); n2.start();
    const lfo = osc(c, 'sine', 7.3), lg = gain(c, 0.22); lfo.connect(lg); lg.connect(g.gain); lfo.start();
    L.crackle(c, o, 0, { n: 40, span: 2.0, v: 0.28, f0: 900, f1: 4200 });
  }],
  frost: [2.1, (c, o) => {
    const n = noise(c, 2.1), hp = filt(c, 'bandpass', 4200, 0.6), g = gain(c, 0.5); chain(n, hp, g, o); n.start();
    const n2 = noise(c, 2.1), lp = filt(c, 'lowpass', 700), g2 = gain(c, 0.35); chain(n2, lp, g2, o); n2.start();
    const lfo = osc(c, 'sine', 3.1), lg = gain(c, 0.12); lfo.connect(lg); lg.connect(g.gain); lfo.start();
    for (let i = 0; i < 12; i++) L.tone(c, o, rnd(0, 1.9), { f0: rnd(5000, 8000), f1: rnd(4000, 7000), dur: 0.05, v: 0.03 });
  }],
  isida: [2.0, (c, o) => {
    const s = osc(c, 'sawtooth', 110), s2 = osc(c, 'sawtooth', 165.5), f = filt(c, 'lowpass', 1400, 3), g = gain(c, 0.22);
    s.connect(f); s2.connect(f); chain(f, g, o); s.start(); s2.start();
    const am = osc(c, 'sine', 31), ag = gain(c, 0.1); am.connect(ag); ag.connect(g.gain); am.start();
    const fl = osc(c, 'sine', 0.5), fg = gain(c, 500); fl.connect(fg); fg.connect(f.frequency); fl.start();
    const n = noise(c, 2.0), bp = filt(c, 'bandpass', 3200, 3), g2 = gain(c, 0.08); chain(n, bp, g2, o); n.start();
  }],
  hum: [2.0, (c, o) => {
    const s = osc(c, 'sine', 92), s2 = osc(c, 'sine', 184.3), s3 = osc(c, 'triangle', 552), g = gain(c, 0.3), g3 = gain(c, 0.04);
    s.connect(g); s2.connect(g); s3.connect(g3); g.connect(o); g3.connect(o); s.start(); s2.start(); s3.start();
    const am = osc(c, 'sine', 2.5), ag = gain(c, 0.06); am.connect(ag); ag.connect(g.gain); am.start();
  }],
  noise: [2.0, (c, o) => { const n = noise(c, 2.0); n.connect(o); n.start(); }],
};
// names a sound file may use instead of ours (lower case) — e.g. sounds from the original client
const ALIASES = {
  smoky_shot: 'smoky', smokyshot: 'smoky', thunder_shot: 'thunder', thundershot: 'thunder', explosion: 'boom', explode: 'boom',
  tank_explosion: 'tankBoom', tankexplosion: 'tankBoom', destroy: 'tankBoom', rail_charge: 'railCharge', railgun_charge: 'railCharge',
  rail_shot: 'railShot', railgun_shot: 'railShot', railgun: 'rail', twins_shot: 'twins', plasma_hit: 'plasmaHit',
  ricochet_shot: 'ricochet', ricochet_bounce: 'bounce', shaft_shot: 'shaftShot', shaft: 'shaftShot', shaft_aim: 'shaftAim',
  flamethrower: 'flame', firebird: 'flame', freeze: 'frost', isida_loop: 'isida', hit_tank: 'hit', hit_taken: 'hitTaken',
  hitmarker: 'hitMark', hit_mark: 'hitMark', kill_mark: 'killMark', bonus: 'pickup', bonus_take: 'pickup', supply_use: 'supply',
  mine_set: 'mineSet', flag_take: 'flagTake', flag_capture: 'flagCapture', flag_return: 'flagReturn', flag_lost: 'flagLost',
  respawn: 'spawn', engine_loop: 'engine', motor: 'engine', ui_click: 'click', button: 'click',
  thunder_fire: 'thunderHit', thunder_hit: 'thunderHit', smoky_exp: 'smokyHit', ricochet_explosion: 'ricochetHit', ricochet_ricochet: 'bounce',
  plazma_shot: 'twins', twins_hit: 'twinsHit', targetingsound: 'shaftAim', targeting: 'shaftAim', zoommode: 'shaftZoom', zoom: 'shaftZoom',
  engine_idle: 'engineIdle', engine_moving: 'engine', engine_start: 'engineStart', engine_start_moving: 'engineAccel',
  engine_stop_moving: 'engineStop', turret_rotation: 'turret', mine_activate: 'mineSet', mine_deactivate: 'mineOff',
  mine_explosion: 'mineBoom', gold: 'goldDrop', rank_up: 'rankUp', rank_up_sound: 'rankUp', battle_end: 'battleEnd',
};
// sounds that exist only as files (built-in pack or your own); if missing, the fallback plays (null = silence)
// rail = the whole railgun sound (charge + shot); without it railCharge/railShot are synthesised separately
const EXTRA = {
  smokyHit: 'boom', thunderHit: 'boom', mineBoom: 'boom', mineOff: null, shaftHit: 'boom', shaftZoom: null, shaftAim: 'hum',
  twinsHit: 'plasmaHit', ricochetHit: 'plasmaHit', rail: null, engineIdle: null, engineStart: null, engineAccel: null,
  engineStop: null, turret: null, battleEnd: null, rankUp: null, goldDrop: null, ambient: null,
};
// v9: max simultaneous copies of one sound; the oldest copy is faded out in ~12 ms (no pile-up / clipping on rapid fire)
const VOICE_LIMIT = { twins: 4, ricochet: 4, smoky: 5, isida: 3, freeze: 3, firebird: 3, hit: 6, ricochetHit: 4, twinsHit: 4, bonus_take: 3 };
const SOUND_EXT = /\.(ogg|mp3|wav|m4a|flac|opus|webm|aac)$/i;

async function renderDef([dur, fn]) {
  const ctx = new OfflineAudioContext(1, Math.ceil(dur * SR), SR);
  fn(ctx, ctx.destination);
  return master(await ctx.startRendering());
}
// loud layered sounds: bring the peak to ~1.25 and round it off with a soft knee (keeps the punch, no clipping)
function master(buf) {
  const d = buf.getChannelData(0); let pk = 0;
  for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > pk) pk = v; }
  if (pk <= 1) return buf;
  const k = 1.25 / pk, T = 0.75, R = 1 - T;
  for (let i = 0; i < d.length; i++) { const x = d[i] * k, a = Math.abs(x); d[i] = a <= T ? x : Math.sign(x) * (T + R * Math.tanh((a - T) / R)); }
  return buf;
}
function crossfadeLoop(buf) {
  // seamless: blend the last 0.1 s into the start
  const d = buf.getChannelData(0), n = Math.floor(0.1 * buf.sampleRate), L0 = d.length;
  for (let i = 0; i < n; i++) { const t = i / n; d[i] = d[i] * t + d[L0 - n + i] * (1 - t); }
  const out = new AudioBuffer({ length: L0 - n, numberOfChannels: 1, sampleRate: buf.sampleRate }); out.copyToChannel(d.subarray(0, L0 - n), 0); return out;
}
// a buzzy diesel tone for the live engine voice
function dieselWave(c) {
  const amp = [0, 1, 0.75, 0.55, 0.42, 0.3, 0.24, 0.17, 0.12, 0.09, 0.06, 0.04];
  const re = new Float32Array(amp.length), im = new Float32Array(amp.length);
  for (let i = 1; i < amp.length; i++) { im[i] = amp[i] * (i % 2 ? 1 : 0.8); re[i] = amp[i] * 0.2 * ((i * 7) % 3 - 1); }
  return c.createPeriodicWave(re, im);
}

class AudioSystem {
  constructor() {
    this.ctx = null; this.buffers = {}; this.samples = {}; this.ready = false; this.voices = 0;
    this.listenerPos = { x: 0, y: 0, z: 0 }; this.muted = false; this.lastPlay = {}; this.active = {}; this.sampleNames = [];
  }
  async init() {
    if (this.ctx || this._initP) return this._initP;
    this._initP = this._init(); return this._initP;
  }
  async _init() {
    let c;
    try { c = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); } catch (e) { return; }
    this.master = new GainNode(c, { gain: this.muted ? 0 : settings.get('volume') });
    this.comp = new DynamicsCompressorNode(c, { threshold: -16, knee: 10, ratio: 4, attack: 0.004, release: 0.25 });
    this.limit = new DynamicsCompressorNode(c, { threshold: -2, knee: 0, ratio: 20, attack: 0.001, release: 0.1 });
    this.master.connect(this.comp).connect(this.limit).connect(c.destination);
    this.sfx = new GainNode(c, { gain: 1 }); this.sfx.connect(this.master);
    this.eng = new GainNode(c, { gain: 1 }); this.eng.connect(this.master);
    this.ui = new GainNode(c, { gain: 1 }); this.ui.connect(this.master);
    this.verbIn = new GainNode(c, { gain: 1 });
    this.verb = new ConvolverNode(c, { buffer: makeIR(c, 2.2, 3.4, 2) });
    this.verbOut = new GainNode(c, { gain: 0.9 });
    this.verbIn.connect(this.verb).connect(this.verbOut).connect(this.sfx);
    this.applyVolumes();
    const keys = new Set(['volume', 'vSfx', 'vEngine', 'vUi', 'sReverb', 'vMusic', '*']);
    settings.on('change', (k) => { if (keys.has(k)) this.applyVolumes(); if (k === 'music') this.playMusic(this._musicWant, true); if (k === 'sAmbient' && this._amb !== undefined) this.ambience(!!this._amb && settings.get('sAmbient') !== false); });
    settings.on('changeMany', (ks) => { if (!ks || ks.some(k => keys.has(k))) this.applyVolumes(); });
    const jobs = Object.entries(DEF).map(([k, d]) => renderDef(d).then(b => { this.buffers[k] = b; }).catch(e => console.warn('sound', k, e)));
    const loops = Object.entries(LOOPS).map(([k, d]) => renderDef(d).then(b => { this.buffers['loop:' + k] = crossfadeLoop(b); }).catch(e => console.warn('loop', k, e)));
    await Promise.all([...jobs, ...loops]);
    this.ready = true;
    this.loadSamples().catch(e => console.warn('sounds', e));
  }
  applyVolumes() {
    if (!this.ctx) return; const t = this.ctx.currentTime, S = (k, d) => { const v = settings.get(k); return v == null ? d : +v; };
    this.master.gain.setTargetAtTime(this.muted ? 0 : S('volume', 0.7), t, 0.05);
    this.sfx.gain.setTargetAtTime(S('vSfx', 1), t, 0.05);
    this.eng.gain.setTargetAtTime(S('vEngine', 0.7), t, 0.05);
    this.ui.gain.setTargetAtTime(S('vUi', 0.8), t, 0.05);
    this.verbOut.gain.setTargetAtTime(settings.get('sReverb') === false ? 0 : 0.9, t, 0.05);
    if (this.mus) this.mus.gain.setTargetAtTime(S('vMusic', 0.4), t, 0.05);
  }
  // 1) built-in pack: game/assets/sounds/pack.json (made by tools/build_content.py from content/manifest/sounds.json)
  // 2) your own sounds: game/sounds/<name>.ogg|mp3|wav (variants: name_2.ogg …); list from sounds/index.json — replace a name entirely
  async loadSamples() {
    const dec = async (url) => this.ctx.decodeAudioData(await (await fetch(url)).arrayBuffer());
    this.svol = {}; this.music = []; this.loopStart = {}; this.at = {};
    try {
      const r = await fetch('assets/sounds/pack.json', { cache: 'no-store' });
      if (r.ok) {
        const pk = await r.json();
        this.music = pk.music || [];
        Object.assign(this.svol, pk.vol || {});
        Object.assign(this.loopStart, pk.loopStart || {});
        Object.assign(this.at, pk.at || {});
        await Promise.all(Object.entries(pk.sounds || {}).map(async ([name, files]) => {
          const bufs = (await Promise.all(files.map(f => dec('assets/sounds/' + f).catch(e => { console.warn('pack sound', f, e && e.message); return null; })))).filter(Boolean);
          if (bufs.length) this.samples[name] = bufs;
        }));
        this.packNames = Object.keys(this.samples);
      }
    } catch (e) { console.warn('sound pack', e); }
    let list = null;
    try { const r = await fetch('sounds/index.json', { cache: 'no-store' }); if (r.ok) list = await r.json(); } catch (e) { /* no folder */ }
    if (list) {
      const files = Array.isArray(list) ? list : (list.files || []);
      const map = { ...(list.map || {}) };
      try { const r = await fetch('sounds/map.json', { cache: 'no-store' }); if (r.ok) Object.assign(map, await r.json()); } catch (e) { /* optional */ }
      const known = new Map([...Object.keys(DEF), ...Object.keys(LOOPS), ...Object.keys(EXTRA), 'engine'].map(k => [k.toLowerCase(), k]));
      const user = {};
      await Promise.all(files.filter(f => SOUND_EXT.test(f)).map(async (f) => {
        const base = f.replace(/^.*[\\/]/, '').replace(SOUND_EXT, '');
        let nm = map[f] || map[base] || base.replace(/[_\- ]\d+$/, '');
        nm = String(nm).toLowerCase(); nm = (ALIASES[nm] || nm).toLowerCase();
        const name = known.get(nm); if (!name) return;
        try { (user[name] || (user[name] = [])).push(await dec('sounds/' + f.split('/').map(encodeURIComponent).join('/'))); } catch (e) { console.warn('sound file', f, e && e.message); }
      }));
      for (const [k, v] of Object.entries(user)) { this.samples[k] = v; delete this.svol[k]; delete this.loopStart[k]; delete this.at[k]; }
      this.sampleNames = Object.keys(user);
      if (this.sampleNames.length) console.info('Свои звуки: ' + this.sampleNames.join(', '));
    }
    this.samplesReady = true;
    if (this._musicWant) this.playMusic(this._musicWant, true);
  }
  buffer(name) {
    const s = this.samples[name]; if (s && s.length) return s[(Math.random() * s.length) | 0];
    if (this.buffers[name]) return this.buffers[name];
    return name in EXTRA && EXTRA[name] ? this.buffer(EXTRA[name]) : null;
  }
  loopBuffer(name) {
    const s = this.samples[name]; if (s && s.length) return s[0];
    if (this.buffers['loop:' + name]) return this.buffers['loop:' + name];
    return name in EXTRA && EXTRA[name] ? this.loopBuffer(EXTRA[name]) : null;
  }
  has(name) { return !!(this.samples[name] && this.samples[name].length); }
  sv(name) { return (this.svol && this.svol[name]) ?? 1; }
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); }
  setMuted(m) { this.muted = m; this.applyVolumes(); }
  setListener(pos, fwd, up) {
    if (!this.ctx) return; const L0 = this.ctx.listener; const t = this.ctx.currentTime;
    this.listenerPos = { x: pos.x, y: pos.y, z: pos.z };
    if (L0.positionX) {
      L0.positionX.setValueAtTime(pos.x, t); L0.positionY.setValueAtTime(pos.y, t); L0.positionZ.setValueAtTime(pos.z, t);
      L0.forwardX.setValueAtTime(fwd.x, t); L0.forwardY.setValueAtTime(fwd.y, t); L0.forwardZ.setValueAtTime(fwd.z, t);
      L0.upX.setValueAtTime(up.x, t); L0.upY.setValueAtTime(up.y, t); L0.upZ.setValueAtTime(up.z, t);
    } else { L0.setPosition(pos.x, pos.y, pos.z); L0.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z); }
  }
  dist(pos) { const dx = pos.x - this.listenerPos.x, dy = pos.y - this.listenerPos.y, dz = pos.z - this.listenerPos.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }
  _panner(pos, ref = 10) {
    return new PannerNode(this.ctx, { panningModel: 'equalpower', distanceModel: 'inverse', refDistance: ref, maxDistance: 500, rolloffFactor: 1.05, positionX: pos.x, positionY: pos.y, positionZ: pos.z });
  }
  // positional chain: distance low-pass → panner → bus, plus a reverb send that grows with distance
  _spatial(node, pos, ref, bus, d) {
    const c = this.ctx;
    const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: clamp(20000 * Math.exp(-d / 75), 1600, 20000), Q: 0.5 });
    const p = this._panner(pos, ref);
    node.connect(lp).connect(p).connect(bus);
    const send = new GainNode(c, { gain: 0.05 + 0.28 * clamp(d / 140, 0, 1) }); lp.connect(send).connect(this.verbIn);
    return { lp, p, send };
  }
  // one-shot; opts: {pos, vol, rate, ui, ref, vary, bus, offset (s into the file), delay (s)}
  // returns a handle {src, stop(fade)} or null
  play(name, opts = {}) {
    if (!this.ready || !this.ctx || this.ctx.state !== 'running') return null;
    if (this.voices > 48) return null;
    const buf = this.buffer(name); if (!buf) return null;
    const c = this.ctx, now = c.currentTime;
    let d = 0;
    if (opts.pos) { d = this.dist(opts.pos); if (d > 300) return null; }
    // the same sound many times in the same instant (several bots, splash) — keep the loudest only
    const key = name + (opts.pos ? ((opts.pos.x / 6) | 0) + ':' + ((opts.pos.z / 6) | 0) : '');
    if (this.lastPlay[key] && now - this.lastPlay[key] < 0.03) return null;
    this.lastPlay[key] = now;
    const act = (this.active[name] ||= []);
    const lim = opts.maxVoices ?? VOICE_LIMIT[name] ?? 8;
    while (act.length >= lim) act.shift().stop(0.012);
    const vary = opts.vary ?? (opts.ui ? 0 : 0.04);
    const src = new AudioBufferSourceNode(c, { buffer: buf, playbackRate: (opts.rate || 1) * (1 + (Math.random() * 2 - 1) * vary) });
    const g = new GainNode(c, { gain: (opts.vol ?? 1) * this.sv(name) });
    src.connect(g);
    let sp = null;
    if (opts.pos) sp = this._spatial(g, opts.pos, opts.ref, this.sfx, d);
    else if (opts.ui) g.connect(this.ui);
    else if (opts.bus === 'eng') g.connect(this.eng);
    else { g.connect(this.sfx); const s = new GainNode(c, { gain: 0.06 }); g.connect(s).connect(this.verbIn); sp = { send: s }; }
    this.voices++;
    let ended = false;
    src.onended = () => { ended = true; this.voices--; const ai = act.indexOf(h); if (ai >= 0) act.splice(ai, 1); src.disconnect(); g.disconnect(); if (sp) { sp.lp && sp.lp.disconnect(); sp.p && sp.p.disconnect(); sp.send && sp.send.disconnect(); } };
    const off = clamp(opts.offset || 0, 0, Math.max(0, buf.duration - 0.01));
    const t0 = now + Math.max(0, opts.delay || 0);
    // v9: start inside a sample (offset / aligned rail) gets a 6 ms fade-in — no click at the cut
    if (off > 0.001) { const v0 = g.gain.value; g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(v0, t0 + 0.006); }
    src.start(t0, off);
    const h = {
      src, duration: buf.duration,
      stop(fade = 0.05) {
        if (ended) return; const t = c.currentTime;
        g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.setTargetAtTime(0, t, Math.max(0.005, fade));
        try { src.stop(t + fade * 6 + 0.02); } catch (e) { /* not started */ }
      },
    };
    act.push(h);
    return h;
  }
  // looping voice; returns handle {setPos, setVol, setRate, stop}
  loop(name, opts = {}) {
    if (!this.ready || !this.ctx) return null;
    const c = this.ctx, buf = this.loopBuffer(name); if (!buf) return null;
    const src = new AudioBufferSourceNode(c, { buffer: buf, loop: true });
    const g = new GainNode(c, { gain: 0 });
    src.connect(g);
    let sp = null;
    if (opts.pos) sp = this._spatial(g, opts.pos, opts.ref, opts.bus === 'eng' ? this.eng : this.sfx, this.dist(opts.pos));
    else g.connect(opts.bus === 'eng' ? this.eng : this.sfx);
    const ls = this.samples[name] && this.loopStart[name];
    if (ls && ls < buf.duration - 0.2) { src.loopStart = ls; src.loopEnd = buf.duration; src.start(0, 0); }   // intro once, then loop the body
    else src.start(0, opts.fromStart ? 0 : Math.random() * buf.duration);
    const sv = this.sv(name);
    if (opts.attack === 0) g.gain.value = (opts.vol ?? 1) * sv;
    g.gain.setTargetAtTime((opts.vol ?? 1) * sv, c.currentTime, 0.03);
    const self = this;
    return {
      setPos(v) {
        if (!sp) return; const t = c.currentTime;
        sp.p.positionX.setTargetAtTime(v.x, t, 0.02); sp.p.positionY.setTargetAtTime(v.y, t, 0.02); sp.p.positionZ.setTargetAtTime(v.z, t, 0.02);
        const d = self.dist(v); sp.lp.frequency.setTargetAtTime(clamp(20000 * Math.exp(-d / 75), 1600, 20000), t, 0.1); sp.send.gain.setTargetAtTime(0.05 + 0.28 * clamp(d / 140, 0, 1), t, 0.1);
      },
      setVol(v) { g.gain.setTargetAtTime(v * sv, c.currentTime, 0.05); },
      setRate(r) { src.playbackRate.setTargetAtTime(r, c.currentTime, 0.05); },
      stop(fade = 0.05) { g.gain.cancelScheduledValues(c.currentTime); g.gain.setTargetAtTime(0, c.currentTime, fade); setTimeout(() => { try { src.stop(); } catch (e) { /* already */ } src.disconnect(); g.disconnect(); if (sp) { sp.lp.disconnect(); sp.p.disconnect(); sp.send.disconnect(); } }, Math.max(300, fade * 7000)); },
    };
  }
  // tank engine: live diesel voice (harmonic tone + cylinder pulses + sub) and track clatter; pitch follows rpm.
  // With a file sounds/engine.* that loop is used instead (pitch and volume still follow rpm).
  engine(pos) {
    if (!this.ready || !this.ctx) return null;
    const c = this.ctx;
    const out = new GainNode(c, { gain: 0 });
    let sp = null;
    if (pos) sp = this._spatial(out, pos, 6, this.eng, this.dist(pos)); else out.connect(this.eng);
    const nodes = [];
    const sample = this.samples.engine && this.samples.engine[0];
    const idle = this.samples.engineIdle && this.samples.engineIdle[0];
    const accel = this.samples.engineAccel && this.samples.engineAccel[0];
    const stopB = this.samples.engineStop && this.samples.engineStop[0];
    let set;
    if (sample && idle && accel) {
      // Tanki Online behaviour: idle loop; pressing a movement key plays the "pulling away" recording, which
      // hands over to the movement loop; releasing plays the "stopping" recording and the idle comes back.
      const mk = (buf, loop, g0) => { const s = new AudioBufferSourceNode(c, { buffer: buf, loop }); const g = new GainNode(c, { gain: g0 }); s.connect(g).connect(out); return { s, g }; };
      const to = (g, v, t, k) => { const a = g.gain; if (a.cancelAndHoldAtTime) a.cancelAndHoldAtTime(t); else { a.cancelScheduledValues(t); a.setValueAtTime(a.value, t); } a.setTargetAtTime(v, t, k); };
      const vi = this.sv('engineIdle'), vm = this.sv('engine'), va = this.sv('engineAccel'), vs = this.sv('engineStop');
      const I = mk(idle, true, vi), M = mk(sample, true, 0);
      I.s.start(0, Math.random() * idle.duration); M.s.start(0, Math.random() * sample.duration); nodes.push(I.s, M.s);
      let st = 'idle', since = -9, want = false, pend = -1, shot = null;
      const kill = (t, k) => { if (!shot) return; const o = shot; shot = null; to(o.g, 0, t, k); try { o.s.stop(t + k * 7 + 0.02); } catch (e) { /* */ } };
      const fire = (buf, v, t) => { const o = mk(buf, false, v); o.s.onended = () => { o.s.disconnect(); o.g.disconnect(); }; o.s.start(t); shot = o; };
      const go = (drive, t) => {
        if (drive) {
          if (st === 'stop' && t - since < 0.5) { kill(t, 0.04); st = 'move'; to(M.g, vm, t, 0.07); to(I.g, 0, t, 0.06); }   // quick re-press
          else { kill(t, 0.04); st = 'accel'; fire(accel, va, t); to(I.g, 0, t, 0.1); to(M.g, 0, t, 0.05); }
        } else {
          const tap = st === 'accel' ? clamp((t - since) / 0.9 + 0.35, 0.35, 1) : 1;
          kill(t, st === 'accel' ? 0.06 : 0.04); to(M.g, 0, t, 0.06);
          if (stopB) fire(stopB, vs * tap, t);
          st = 'stop'; to(I.g, vi, t + (stopB ? 0.3 : 0.05), 0.18);
        }
        since = t;
      };
      set = (rpm, vol, t, speed, drive) => {
        drive = drive ?? rpm > 0.32;
        // debounce key flicker (70 ms)
        if (drive !== want) { if (pend < 0) pend = t; if (t - pend > 0.07) { want = drive; pend = -1; go(drive, t); } } else pend = -1;
        if (st === 'accel' && t - since > accel.duration - 0.5) { st = 'move'; to(M.g, vm, t, 0.12); kill(t, 0.14); }
        if (st === 'stop' && t - since > (stopB ? stopB.duration : 0.1)) st = 'idle';
        M.s.playbackRate.setTargetAtTime(0.95 + clamp(speed || 0, 0, 1.2) * 0.09, t, 0.15);
        out.gain.setTargetAtTime(vol, t, 0.08);
      };
      nodes.stopShot = () => kill(c.currentTime, 0.05);
    } else if (sample) {
      const src = new AudioBufferSourceNode(c, { buffer: sample, loop: true }), gm = new GainNode(c, { gain: idle ? 0 : 1 });
      src.connect(gm).connect(out); src.start(0, Math.random() * sample.duration); nodes.push(src);
      let si = null, gi = null;
      if (idle) { si = new AudioBufferSourceNode(c, { buffer: idle, loop: true }); gi = new GainNode(c, { gain: 1 }); si.connect(gi).connect(out); si.start(0, Math.random() * idle.duration); nodes.push(si); }
      const ve = this.sv('engine'), vi = this.sv('engineIdle');
      set = (rpm, vol, t, speed) => {
        // idle → movement crossfade (equal power) by load; pitch rises with rpm
        const m = idle ? clamp((rpm - 0.18) * 1.6 + (speed || 0) * 0.6, 0, 1) : 1;
        src.playbackRate.setTargetAtTime(0.78 + rpm * 0.55, t, 0.1);
        gm.gain.setTargetAtTime(Math.sin(m * Math.PI / 2) * ve, t, 0.12);
        if (si) { si.playbackRate.setTargetAtTime(0.92 + rpm * 0.35, t, 0.1); gi.gain.setTargetAtTime(Math.cos(m * Math.PI / 2) * vi, t, 0.12); }
        out.gain.setTargetAtTime(vol * (0.6 + rpm * 0.4), t, 0.08);
      };
    } else {
      if (!this._wave) this._wave = dieselWave(c);
      const o1 = new OscillatorNode(c, { frequency: 30 }); o1.setPeriodicWave(this._wave);
      const sub = new OscillatorNode(c, { type: 'sine', frequency: 15 });
      const pulse = new OscillatorNode(c, { type: 'sine', frequency: 15 });           // cylinder firing → amplitude pulses
      const pg = new GainNode(c, { gain: 0.32 }), body = new GainNode(c, { gain: 0.62 });
      const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: 320, Q: 1.6 });
      const sg = new GainNode(c, { gain: 0.42 });
      o1.connect(body); pulse.connect(pg); pg.connect(body.gain); body.connect(lp); sub.connect(sg).connect(lp);
      // tracks: band-passed noise with a clatter rhythm, louder with speed
      const tn = new AudioBufferSourceNode(c, { buffer: this.buffers['loop:noise'], loop: true, playbackRate: 1 });
      const tb = new BiquadFilterNode(c, { type: 'bandpass', frequency: 700, Q: 0.9 }), tg = new GainNode(c, { gain: 0 });
      const cl = new OscillatorNode(c, { type: 'square', frequency: 6 }), cg = new GainNode(c, { gain: 0 });
      tn.connect(tb).connect(tg); cl.connect(cg); cg.connect(tg.gain);
      const mix = new GainNode(c, { gain: 1 }); lp.connect(mix); tg.connect(mix); mix.connect(out);
      for (const n of [o1, sub, pulse, tn, cl]) { n.start(); nodes.push(n); }
      set = (rpm, vol, t, speed) => {
        const f = 30 + rpm * 50;
        o1.frequency.setTargetAtTime(f, t, 0.09); sub.frequency.setTargetAtTime(f / 2, t, 0.09); pulse.frequency.setTargetAtTime(f / 2, t, 0.09);
        lp.frequency.setTargetAtTime(240 + rpm * 1150, t, 0.1);
        out.gain.setTargetAtTime(vol * (0.2 + rpm * 0.17), t, 0.08);
        const sp2 = clamp(speed || 0, 0, 1.3);
        tg.gain.setTargetAtTime(sp2 * 0.22, t, 0.1); cg.gain.setTargetAtTime(sp2 * 0.12, t, 0.1);
        cl.frequency.setTargetAtTime(4 + sp2 * 16, t, 0.1); tb.frequency.setTargetAtTime(500 + sp2 * 700, t, 0.1);
      };
    }
    const self = this;
    return {
      set(rpm, vol, posv, speed, drive) {
        const t = c.currentTime; set(rpm, vol, t, speed, drive);
        if (sp && posv) {
          sp.p.positionX.setTargetAtTime(posv.x, t, 0.02); sp.p.positionY.setTargetAtTime(posv.y, t, 0.02); sp.p.positionZ.setTargetAtTime(posv.z, t, 0.02);
          const d = self.dist(posv); sp.lp.frequency.setTargetAtTime(clamp(20000 * Math.exp(-d / 75), 1600, 20000), t, 0.15);
        }
      },
      stop() {
        out.gain.setTargetAtTime(0, c.currentTime, 0.05); if (nodes.stopShot) nodes.stopShot();
        setTimeout(() => { for (const x of nodes) { try { x.stop(); } catch (e) { /* */ } x.disconnect(); } out.disconnect(); if (sp) { sp.lp.disconnect(); sp.p.disconnect(); sp.send.disconnect(); } }, 300);
      },
    };
  }
  // background music (game/assets/sounds/music, list in pack.json; use = menu | battle). Streams, doesn't decode whole tracks.
  playMusic(use, force) {
    this._musicWant = use;
    if (!this.ctx || !this.samplesReady) return;
    if (!force && this._musicUse === use && this._musicEl) return;
    this._musicUse = use;
    this.stopMusic();
    if (settings.get('music') === false || !use) return;
    const list = (this.music || []).filter(m => m.use === use);
    if (!list.length) return;
    const c = this.ctx;
    if (!this.mus) { this.mus = new GainNode(c, { gain: 1 }); this.mus.connect(this.master); }
    this.mus.gain.setTargetAtTime(settings.get('vMusic') ?? 0.4, c.currentTime, 0.05);
    let i = (Math.random() * list.length) | 0;
    const el = new Audio(); el.preload = 'auto'; el.crossOrigin = 'anonymous';
    const node = c.createMediaElementSource(el), g = new GainNode(c, { gain: 0 });
    node.connect(g).connect(this.mus);
    const next = () => { const m = list[i++ % list.length]; el.src = 'assets/sounds/' + m.file; el.play().catch(() => { /* autoplay */ }); this.musicTitle = m.title; };
    el.onended = next; next();
    g.gain.setTargetAtTime(1, c.currentTime, 0.8);
    this._musicEl = { el, node, g };
  }
  stopMusic() {
    const m = this._musicEl; this._musicEl = null; if (!m || !this.ctx) return;
    m.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.4);
    setTimeout(() => { m.el.pause(); m.el.src = ''; m.node.disconnect(); m.g.disconnect(); }, 1600);
  }
  ambience(on) {
    if (this._amb) { this._amb.stop(); this._amb = null; }
    if (on && this.has('ambient') && settings.get('sAmbient') !== false) this._amb = this.loop('ambient', { vol: 0.35 });
  }
}
export const audio = new AudioSystem();
