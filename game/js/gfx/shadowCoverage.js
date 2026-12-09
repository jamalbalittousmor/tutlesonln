// Two orthographic depth maps represent one sun, not two independent lights.
// Scoped to the explicit battle rig. Other scenes/light counts use stock Three.
export const battleSunCascades = {value:false};

const dirStart = '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )';
const dirEnd = '#if ( NUM_RECT_AREA_LIGHTS > 0 )';
const pair = 'defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS == 2 && NUM_DIR_LIGHTS == 2 && defined(RE_Direct)';

export function installBattleSunChunks(C) {
  if (C.shadowmap_pars_fragment.includes('bool battleSunCascades;')) return;
  const begin=C.lights_fragment_begin.indexOf(dirStart), end=C.lights_fragment_begin.indexOf(dirEnd,begin);
  if (begin<0 || end<0) throw Error('Unrecognized directional light shader layout');
  const original=C.lights_fragment_begin.slice(begin,end);
  C.shadowmap_pars_fragment+=`
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS == 2 && NUM_DIR_LIGHTS == 2
uniform bool battleSunCascades;
// Stop before filtering across the outside texel. Fade over the last 5% of
// the map (3 m at the default 60 m near coverage), including depth end planes.
float battleMapCoverage(vec4 coord, vec2 mapSize) {
  vec3 p=coord.xyz/coord.w;
  vec3 edge=min(p,1.0-p);
  vec2 margin=edge.xy-2.0/mapSize;
  return smoothstep(0.0,0.05,min(min(margin.x,margin.y),edge.z));
}
#endif`;
  const sample=i=>`getShadow(directionalShadowMap[${i}], directionalLightShadows[${i}].shadowMapSize,
    directionalLightShadows[${i}].shadowIntensity,directionalLightShadows[${i}].shadowBias,
    directionalLightShadows[${i}].shadowRadius,vDirectionalShadowCoord[${i}])`;
  C.lights_fragment_begin=C.lights_fragment_begin.slice(0,begin)+`
#if ${pair}
  if (battleSunCascades) {
    getDirectionalLightInfo(directionalLights[0], directLight);
    if (receiveShadow) {
      float nearW=battleMapCoverage(vDirectionalShadowCoord[0],directionalLightShadows[0].shadowMapSize);
      float vis=1.0;
      if (nearW<1.0) {
        float farW=battleMapCoverage(vDirectionalShadowCoord[1],directionalLightShadows[1].shadowMapSize);
        if (farW>0.0) vis=mix(1.0,${sample(1)},farW);
      }
      if (nearW>0.0) vis=mix(vis,${sample(0)},nearW);
      directLight.color*=vis;
    }
    RE_Direct(directLight,geometryPosition,geometryNormal,geometryViewDir,geometryClearcoatNormal,material,reflectedLight);
  } else
#endif
  {
${original}
  }
`+C.lights_fragment_begin.slice(end);
}
