import { register } from 'node:module';
import { readFile } from 'node:fs/promises';
register('./game-loader.mjs', { parentURL: import.meta.url, data: { baseline: process.argv.includes('--baseline') } });
// Asset requests remain read-only and local, independent of a dev server.
const game = new URL('../../game/', import.meta.url);
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (typeof input !== 'string' || /^(https?:|data:)/.test(input)) return nativeFetch(input, init);
  const url = new URL(input, game);
  if (!url.href.startsWith(game.href)) throw new Error('QA asset request outside game: ' + input);
  try { return new Response(await readFile(url)); }
  catch (error) { if (error.code === 'ENOENT') return new Response('', { status: 404 }); throw error; }
};
export const THREE = await import('../../game/lib/three/three.module.js');
export const { Physics, initPhysics, RAPIER } = await import('../../game/js/game/physics.js');
export const { Tank, SHOT_QUERY_MAT } = await import('../../game/js/game/tank.js');
export const stats = await import('../../game/js/data/stats.js');
export const { loadTankPart } = await import('../../game/js/gfx/models.js');
export const { buildMapCollision } = await import('../../game/js/gfx/mapbuild.js');
export const manifest = await (await fetch('orig/manifest.json')).json();
await initPhysics();

export async function chassis(physics, hull = 'wasp', mod = 3, position = new THREE.Vector3(0, .3, 0), yaw = 0) {
  const tank = new Tank({ physics, stats, gravity: -physics.world.gravity.y },
    { loadout: { hull, hullMod: mod, turret: 'smoky', turretMod: 3 } });
  const meta = manifest.hulls.find(h => h.id === hull).mods[mod];
  tank.prepareChassis(await loadTankPart(meta.model, 'hull'));
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  Object.assign(tank, physics.createTankBody(tank, position, rotation, tank.shape));
  tank.alive = true; tank.curPos.copy(position); tank.curQuat.copy(rotation);
  return tank;
}
