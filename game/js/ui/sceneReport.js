// Opt-in diagnostic only. Enumerate fields: never serialize an App/Scene,
// the full battle config, settings store, player profile, or network session.
import { GFX_KEYS } from '../core/settings.js';

export function sceneCard(app) {
  const b=app.battle,p=b?.player,c=b?.cam,R=app.R;
  if(!c || !p || !R || b.disposed || b.cfg.net) return null;
  const xyz=q=>q?.toArray()??null,mat=m=>m?.elements.slice()??null;
  const lod=p.loadout, tod=b.light?.tod||{},gfx=Object.fromEntries(GFX_KEYS.map(k=>[k,R.g[k]]));
  return {schema:'to2011.scene-view.v1',map:b.meta.id,sky:b.skyId,preset:app.settings.get('gPreset'),gfx,
    tod:Object.fromEntries(['preset','elev','az','sun','amb','fog','tint'].map(k=>[k,tod[k]])),
    sun:{direction:xyz(b.sunDir),nearMap:b.sun?.castShadow?xyz(b.sun.shadow.mapSize):null,farMap:b.sunFar?.castShadow?xyz(b.sunFar.shadow.mapSize):null},
    framebuffer:[app.canvas.width,app.canvas.height],fpsLimit:app.settings.get('gFpsLimit'),tick:b.netTick??0,
    camera:{mode:b.tcam.mode,fov:c.fov,near:c.near,far:c.far,world:mat(c.matrixWorld),projection:mat(c.projectionMatrix)},
    player:{hull:lod.hull,hullMod:lod.hullMod,turret:lod.turret,turretMod:lod.turretMod,paint:lod.paint,skin:lod.skin??null,
      renderedPosition:xyz(p.root.position),renderedQuaternion:xyz(p.root.quaternion),yaw:p.turretYaw,pitch:p.gunPitch,
      headlights:!!p.headlights,spotIntensity:p.headlight?.intensity??0}};
}
