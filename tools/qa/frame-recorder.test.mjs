import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const snippet=readFileSync(new URL('./frame-recorder.js',import.meta.url),'utf8');
// Known counts, no browser or GPU: this fixture tests the observer, not the game's limiter.
function fixture() {
  const b={state:'play',meta:{id:'fixture'},scene:{},cam:{},netTick:0,frame(){this.netTick+=2;}};
  const R={g:{},render(){}}, hud={fps:30,update(){}};
  const proto={loop(t){if(Math.round(t*120/1000)%4===0){b.frame();R.render(b.scene,b.cam);hud.update();}}};
  const app=Object.assign(Object.create(proto),{mode:'battle',settings:{get:()=>30},canvas:{width:1,height:1},R,hud,battle:b});
  const ctx={__app:app,document:{hidden:false},performance,setTimeout,clearTimeout};vm.runInNewContext(snippet,ctx);
  return {app,b,ctx,proto};
}
test('raw callbacks, submitted frames and simulation ticks are independent, hooks restored',async()=>{
  const {app,b,ctx,proto}=fixture(), initial=b.frame, pending=ctx.recordTankiFrames(1);
  for(let i=0;i<=120;i++)app.loop(i*1000/120);
  const s=(await pending).summary;
  assert.equal(s.rafHz,120);assert.equal(s.drawHz,30);assert.equal(s.simHz,60);assert.equal(s.callbacksWithoutDraw,90);
  assert.equal(s.drawIntervalMs.n,30);assert.equal(b.frame,initial);assert.equal(app.loop,proto.loop);assert.equal(Object.hasOwn(app,'loop'),false);
});
test('interrupted or manual measurement is not reported as a valid session',async()=>{
  const {app,b,ctx,proto}=fixture(), initial=app.R.render, pending=ctx.recordTankiFrames(1);
  await assert.rejects(ctx.recordTankiFrames(1),/One recording/);
  b.uiPaused=true;app.loop(0);await assert.rejects(pending,/pause/);
  assert.equal(app.R.render,initial);assert.equal(app.loop,proto.loop);
  app.manual=true;await assert.rejects(ctx.recordTankiFrames(1),/normal App.loop/);
});
