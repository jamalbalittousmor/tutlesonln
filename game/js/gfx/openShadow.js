import * as THREE from 'three';

// Open sheets need front depth, but PCF's comparison depth must then follow
// the RECEIVING plane. Keep the baked 3DS surface, casting depth, lookup kernel
// and bias unchanged. Only correct where on this plane each neighbouring texel lies.
const functions = /* glsl */`
#ifdef USE_SHADOWMAP
vec2 sheetDepthGradient(vec4 coord) {
  vec3 p=coord.xyz/(abs(coord.w)>1.e-8?coord.w:1.e-8);
  vec3 x=dFdx(p), y=dFdy(p);
  float det=x.x*y.y-x.y*y.x;
  if(abs(det)<=max(1.e-24,1.e-5*length(x.xy)*length(y.xy)))return vec2(0.);
  return vec2(x.z*y.y-y.z*x.y,x.x*y.z-y.x*x.z)/det;
}
float sheetCompare(vec2 gradient,vec2 originUV,vec2 size,sampler2D depths,vec2 uv,float depth) {
  vec2 center=(clamp(floor(uv*size),vec2(0.),size-1.)+0.5)/size;
  return texture2DCompare(depths,center,depth+dot(gradient,center-originUV));
}
#endif`;

const gradients = /* glsl */`
#ifdef USE_SHADOWMAP
#if NUM_DIR_LIGHT_SHADOWS > 0
  vec2 sheetDirGrad[NUM_DIR_LIGHT_SHADOWS];
  #pragma unroll_loop_start
  for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
    sheetDirGrad[ i ]=sheetDepthGradient(vDirectionalShadowCoord[ i ]);
  }
  #pragma unroll_loop_end
#endif
#if NUM_SPOT_LIGHT_SHADOWS > 0
  vec2 sheetSpotGrad[NUM_SPOT_LIGHT_SHADOWS];
  #pragma unroll_loop_start
  for ( int i = 0; i < NUM_SPOT_LIGHT_SHADOWS; i ++ ) {
    sheetSpotGrad[ i ]=sheetDepthGradient(vSpotLightCoord[ i ]);
  }
  #pragma unroll_loop_end
#endif
#endif`;

// Reuse this exact Three revision's PCF/hard/soft tap layout rather than fork
// its coefficients. Point/cube shadows retain their own path. Gradients are
// computed before the per-light and near/far branches (derivatives require a quad).
export function attachSheetReceiver(m) {
  const previous=m.onBeforeCompile, key=m.customProgramCacheKey.bind(m);
  m.onBeforeCompile=(sh,r)=>{
    previous.call(m,sh,r);
    const C=THREE.ShaderChunk, pars=C.shadowmap_pars_fragment;
    const start=pars.indexOf('float getShadow( sampler2D shadowMap,');
    if(start<0)throw Error('Missing 2D shadow sampler');
    let i=pars.indexOf('{',start)+1,level=1;
    for(;i<pars.length&&level;i++){if(pars[i]==='{')level++;else if(pars[i]==='}')level--;}
    const stock=pars.slice(start,i);
    // The shader's PCF branches sample the nearest depth texel, including the
    // four sub-taps in PCFSoft. Preserve their original bilinear weights.
    const corrected=stock.replace('getShadow( sampler2D', 'sheetShadow( vec2 gradient, sampler2D')
      .replaceAll('texture2DCompare( shadowMap,','sheetCompare( gradient, shadowCoord.xy, shadowMapSize, shadowMap,');
    const lights=C.lights_fragment_begin.replace(/getShadow\(\s*(directionalShadowMap|spotShadowMap)\[\s*(i|0|1)\s*\]\s*,/g,
      (_,name,k)=>`sheetShadow( ${name==='spotShadowMap'?'sheetSpotGrad':'sheetDirGrad'}[ ${k} ], ${name}[ ${k} ],`);
    sh.fragmentShader=sh.fragmentShader.replace('#include <shadowmap_pars_fragment>',
      '#include <shadowmap_pars_fragment>\n'+functions+'\n#ifdef USE_SHADOWMAP\n'+corrected+'\n#endif')
      .replace('#include <lights_fragment_begin>',gradients+'\n'+lights);
  };
  m.customProgramCacheKey=()=>key()+'|open-sheet-receiver-v1';
}
