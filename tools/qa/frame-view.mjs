// One or two JSON inputs (headless report or DevTools frame-log); static HTML next to the first input.
import fs from 'node:fs';
import path from 'node:path';

const files = process.argv.slice(2);
if (!files.length || files.length > 2) throw Error('Usage: node tools/qa/frame-view.mjs before.json [after.json]');
const esc = s => String(s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const captures = files.flatMap(file => {
  const doc = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if ('captureComplete' in doc && (!doc.captureComplete || !doc.runtimeClean)) throw Error('Rejected browser run: '+file);
  return (doc.liveCadence?.variants || [doc]).map(log => {
    if (log.schema !== 'to2011.frame-log.v1' || !Array.isArray(log.rows) || log.rows.length < 2) throw Error('Missing frame log in '+file);
    const col = key => {const i=log.columns.indexOf(key); if(i<0)throw Error('Missing column: '+key); return i;};
    const t=col('tMs'), drawn=col('renders'), cpu=col('loopMs');
    const deltas=a=>a.slice(1).map((row,i)=>[row[t],row[t]-a[i][t]]), frames=log.rows.filter(r=>r[drawn]>0);
    const series=[deltas(log.rows),deltas(frames),frames.map(r=>[r[t],r[cpu]])];
    if(series.some(a=>!a.length || a.some(p=>p.some(n=>!Number.isFinite(n)||n<0))))throw Error('Invalid timing series: '+file);
    return {name:doc.label || path.basename(file), log, series};
  });
});
const maxY=Math.ceil(Math.max(40,...captures.map(c=>Math.max(...c.series.map(a=>a.reduce((m,p)=>Math.max(m,p[1]),0)))))/10)*10;
const maxX=Math.max(...captures.map(c=>c.log.rows.at(-1)[c.log.columns.indexOf('tMs')]));
const x = t=>42+690*t/maxX, y = v=>155-140*v/maxY;
const points=a=>a.map(p=>x(p[0]).toFixed(1)+','+y(p[1]).toFixed(1)).join(' ');
const cards=captures.map(({name,log,series})=>{
  const s=log.summary;
  const guides=[0,1000/60,1000/30,maxY].map(v=>`<path d="M42 ${y(v)}h690" stroke="#465360"/><text x="2" y="${y(v)+3}">${v.toFixed(1)}</text>`).join('');
  const curves=series.map((a,i)=>`<polyline fill="none" stroke="${['#80baff','#ffd068','#68d6ae'][i]}" stroke-width="${[2,1.4,1.2][i]}" points="${points(a)}"/>`).join('');
  return `<section><h2>${esc(name)} · ${log.limit===0?'монитор':esc(log.limit)+' FPS'}</h2><p>${esc(log.map)} · ${esc(log.canvas.join('×'))} · ${esc(s.callbacks)} RAF / ${esc(s.drawn)} кадров</p>
  <svg viewBox="0 0 745 178" role="img" aria-label="Интервалы кадров и время CPU">${guides}${curves}<text x="42" y="174">0 c</text><text x="688" y="174">${(maxX/1000).toFixed(2)} c</text></svg>
  <p>RAF ${s.rafHz.toFixed(1)} Гц · рендер ${s.drawHz.toFixed(1)} кадр/с · шаги мира ${s.simHz?.toFixed(1)??'—'}/с · HUD ${esc(s.hudFPS)} FPS<br>Интервал рендера p50 / p95 / p99 / max: ${['p50','p95','p99','max'].map(k=>s.drawIntervalMs[k].toFixed(1)).join(' / ')} мс</p></section>`;
}).join('');
const html=`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Запись игрового цикла</title>
<style>html{color-scheme:dark}body{max-width:980px;margin:2em auto;padding:0 1em;background:#14181d;color:#ecf0f4;font:16px/1.45 system-ui}h2{font-size:19px}section{border-top:1px solid #647182}svg{width:100%;background:#19222a}text{fill:#cdd5dd;font:10px sans-serif}</style>
<h1>Запись игрового цикла</h1><p>Вертикаль — миллисекунды, горизонталь — время записи, шкалы общие. <b style="color:#80baff">Синий</b> — интервал вызовов RAF; <b style="color:#ffd068">жёлтый</b> — интервал отрисовок; <b style="color:#68d6ae">зелёный</b> — CPU внутри цикла для отрисованного кадра. Совпадающие кривые накладываются. Это не время GPU и не счётчик физических показов дисплея.</p>${cards}</html>\n`;
const output=path.join(path.dirname(files[0]),files.length===1?'frame-times.html':'frame-compare.html');
fs.writeFileSync(output,html);console.log(output,`(${captures.length} series)`);
