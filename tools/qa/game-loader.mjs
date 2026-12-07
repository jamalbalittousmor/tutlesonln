// Resolve the same vendored modules as game/index.html's import map, in Node.
const three = new URL('../../game/lib/three/', import.meta.url);
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
let baseline = false;
export function initialize(data) { baseline = !!data?.baseline; }
export function resolve(specifier, context, nextResolve) {
  if (specifier === 'three') return { url: new URL('three.module.js', three).href, shortCircuit: true };
  if (specifier.startsWith('three/addons/')) return { url: new URL(specifier.slice(6), three).href, shortCircuit: true };
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (baseline && url.endsWith('/game/js/game/tank.js')) {
    const root = new URL('../../', import.meta.url);
    const old = execFileSync('git', ['show', 'e00d4a6:game/js/game/tank.js'], { cwd: root, encoding: 'utf8' });
    let source = await readFile(new URL(url), 'utf8');
    const shapeStart = old.indexOf('    // physics shape from the hull'), shapeEnd = old.indexOf('    this.height = bb.max.y');
    const prepare = source.indexOf('  prepareChassis(hp) {'), prepareEnd = source.indexOf('\n  get hs()', prepare);
    if (shapeStart < 0 || shapeEnd < 0 || prepare < 0 || prepareEnd < 0) throw new Error('Baseline chassis source markers changed');
    source = source.slice(0, prepare) + '  prepareChassis(hp) {\n    this.hullPart = hp;\n' +
      old.slice(shapeStart, shapeEnd).replaceAll('CHASSIS[L.hull]', 'CHASSIS[this.loadout.hull]') + '  }\n' + source.slice(prepareEnd);
    const start = '  physicsStep(dt) {', end = '  // after world.step:';
    return { format: 'module', shortCircuit: true, source: source.slice(0, source.indexOf(start)) +
      old.slice(old.indexOf(start), old.indexOf(end)) + source.slice(source.indexOf(end)) };
  }
  return nextLoad(url, context);
}
