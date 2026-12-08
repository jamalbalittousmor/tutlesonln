// Optional DevTools Snippet, also used by the headless cadence probe. No work until called.
// In an active battle: const log = await recordTankiFrames(10); console.table(log.summary).
// Records JS submissions, NOT displayed frames or GPU execution time. No network, input or storage writes.
(() => {
  let busy = false;
  const ms = n => Math.round(n * 1000) / 1000;
  function distribution(samples) {
    if (!samples.length) return null;
    const a = [...samples].sort((x, y) => x-y), q = p => a[Math.ceil(a.length*p)-1];
    return { n:a.length, p50:ms(q(.5)), p95:ms(q(.95)), p99:ms(q(.99)), max:ms(a[a.length-1]) };
  }
  globalThis.recordTankiFrames = async function recordTankiFrames(seconds = 10) {
    if (busy || !Number.isFinite(seconds) || seconds < 1 || seconds > 30) throw Error('One recording at a time, 1–30 seconds');
    const app = globalThis.__app, b = app?.battle;
    if (!b || b.state !== 'play' || app.manual || app.mode !== 'battle' || document.hidden) throw Error('Start a visible battle with the normal App.loop');
    const cap = app.settings.get('gFpsLimit'), graphics = {...app.R.g}, canvas = [app.canvas.width, app.canvas.height];
    const columns = ['tMs','renders','simSteps','updateMs','submitMs','hudMs','loopMs'];
    const rows = [], restore = []; let slot, first, timer;
    function wrap(obj, name, make) {
      const desc = Object.getOwnPropertyDescriptor(obj, name), fn = make(obj[name]); obj[name] = fn;
      restore.push(() => { if (obj[name] === fn) { if (desc) Object.defineProperty(obj, name, desc); else delete obj[name]; } });
    }
    busy = true;
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('No timely animation callbacks (hidden/stalled?)')), seconds*1000 + 4000);
        for (const [obj, name, index] of [[b,'frame',3],[app.R,'render',4],[app.hud,'update',5]]) {
          wrap(obj, name, original => function(...args) {
            if (!slot || (index === 4 && (args[0] !== b.scene || args[1] !== b.cam))) return original.apply(this,args);
            const t = performance.now(); const result = original.apply(this,args);
            slot[index] += performance.now()-t; if (index === 4) slot[1]++;
            return result;
          });
        }
        wrap(app, 'loop', original => function(now) {
          first ??= now;
          const row = [ms(now-first),0,0,0,0,0,0], before = b.netTick || 0, t = performance.now(); slot = row;
          try { return original.call(this,now); }
          finally {
            slot = null; row[2] = b.netClient ? null : (b.netTick || 0)-before; row[6] = performance.now()-t;
            for (let i=3;i<=6;i++) row[i]=ms(row[i]); rows.push(row);
            if (app.battle !== b || b.state!=='play' || app.mode!=='battle' || app.manual || b.paused || b.uiPaused || document.hidden || app.settings.get('gFpsLimit') !== cap)
              reject(Error('Match, visibility, pause or limit changed during capture'));
            else if (rows.length >= 32768) reject(Error('Sample budget exceeded'));
            else if (now-first >= seconds*1000) resolve();
          }
        });
      });
    } finally { clearTimeout(timer); for (const undo of restore.reverse()) undo(); busy = false; }
    const drawn = rows.filter(r=>r[1] > 0);
    if (drawn.length < 2) throw Error('Fewer than two rendered frames');
    const intervals = a => a.slice(1).map((r,i)=>r[0]-a[i][0]);
    const hz = a => ms((a.length-1)*1000/(a.at(-1)[0]-a[0][0]));
    const elapsed = rows.at(-1)[0], deltas = intervals(drawn);
    return { schema:'to2011.frame-log.v1', map:b.meta.id, limit:cap, graphics, canvas, renderer:app.gpuName, columns, rows,
      summary:{ elapsedMs:elapsed, callbacks:rows.length, drawn:drawn.length, callbacksWithoutDraw:rows.length-drawn.length,
        rafHz:hz(rows), drawHz:hz(drawn), simHz:b.netClient ? null : ms(rows.slice(1).reduce((n,r)=>n+r[2],0)*1000/elapsed),
        hudFPS:Math.round(app.hud.fps), rafIntervalMs:distribution(intervals(rows)), drawIntervalMs:distribution(deltas),
        above25ms:deltas.filter(x=>x>25).length, above33_34ms:deltas.filter(x=>x>33.34).length,
        cpuOnDrawMs:distribution(drawn.map(r=>r[6])), updateMs:distribution(drawn.map(r=>r[3])), submitMs:distribution(drawn.map(r=>r[4])), hudMs:distribution(drawn.map(r=>r[5])) } };
  };
})();
