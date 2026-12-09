// T-063 CONTACT; page-only GPU diagnostics, pure metric helpers are Node-testable.
// Contract: docs/plans/T-063/contact.md. No production settings or source mutation.
export function footprintDistance(x, z, bounds) {
  return Math.hypot(Math.max(bounds.minX-x, 0, x-bounds.maxX), Math.max(bounds.minZ-z, 0, z-bounds.maxZ));
}
export const distanceEdges = [0, .35, .8, 1.35, 2.2, 6];
export function describe(values) {
  if (!values.length) return {n:0,mean:null,p95:null,max:null};
  const a=[...values].sort((x,y)=>x-y);
  return {n:a.length,mean:a.reduce((s,x)=>s+x,0)/a.length,p95:a[Math.ceil(a.length*.95)-1],max:a.at(-1)};
}
export function compare(a,b,indices=null,stride=4) {
  const ds=[];let maxAbs=0,changed=0;
  for(const i of indices||Array.from({length:a.length/stride},(_,i)=>i)) {
    const k=i*stride,d=.2126*(a[k]-b[k])+.7152*(a[k+1]-b[k+1])+.0722*(a[k+2]-b[k+2]);
    const m=Math.max(Math.abs(a[k]-b[k]),Math.abs(a[k+1]-b[k+1]),Math.abs(a[k+2]-b[k+2]));
    maxAbs=Math.max(maxAbs,m);if(m>2)changed++;ds.push(d);
  }
  return {...describe(ds),maxAbs,changedAbove2:changed};
}
export async function start(){return (await import('/__qa/light-study.mjs')).start();}

export async function run() {
  const T=await import('three'),{FullScreenQuad}=await import('three/addons/postprocessing/Pass.js');
  const {SSAO}=await import('/js/gfx/ssao.js');
  const {underBridge}=await import('/__qa/light-study.mjs');
  const {camera}=await import('/__qa/audit-page.mjs');
  const app=window.__app,R=app.R,r=R.r,b=app.battle,p=b.player,W=800,H=450,M=400,N=225;
  const v=(...a)=>new T.Vector3(...a),images={},results=[];
  const initial=underBridge(false),basePos=p.root.position.clone(),baseQuat=p.root.quaternion.clone();
  const high={...R.g},wasHeadlights=p.headlights; p.setHeadlights(true);
  const floorHit=b.physics.cast(basePos.clone().add(v(0,1,0)),v(0,-1,0),5,{staticOnly:true});
  if(!floorHit)throw Error('No bridge floor');
  const vertexShader='varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';
  const u={depth:{value:null},normal:{value:null},invP:{value:b.cam.projectionMatrixInverse},world:{value:b.cam.matrixWorld},
    raw:{value:null},filtered:{value:null},ao:{value:null},mode:{value:0}};
  const mat=new T.ShaderMaterial({vertexShader,uniforms:u,depthTest:false,depthWrite:false,blending:T.NoBlending,
    fragmentShader:`varying vec2 vUv;uniform sampler2D depth,normal,raw,filtered,ao;uniform mat4 invP,world;uniform int mode;
    void main(){if(mode==2){gl_FragColor=texture2D(normal,vUv);return;}
    if(mode==1){gl_FragColor=vec4(texture2D(raw,vUv).r,texture2D(filtered,vUv).r,texture2D(ao,vUv).r,1.);return;}
    float d=texture2D(depth,vUv).r;if(d>.99999){gl_FragColor=vec4(0.,-9999.,0.,0.);return;}
    vec4 q=invP*vec4(vUv*2.-1.,d*2.-1.,1.);vec3 wp=(world*vec4(q.xyz/q.w,1.)).xyz;
    vec3 n=normalize(mat3(world)*(texture2D(normal,vUv).xyz*2.-1.));gl_FragColor=vec4(wp,n.y);}`});
  const rt=new T.WebGLRenderTarget(M,N,{type:T.FloatType,depthBuffer:false,minFilter:T.NearestFilter,magFilter:T.NearestFilter});
  const quad=new FullScreenQuad(mat);
  function probe(mode) {
    const g=R.passes.geometry,c=R.passes.contact;
    if(!g||!c||!R.passes.ao)throw Error('High geometry/contact/GTAO missing');
    u.depth.value=g.depthTexture;u.normal.value=g.normalTexture;u.raw.value=c.raw.texture;u.filtered.value=c.filtered.texture;
    u.ao.value=R.passes.ao.pdRenderTarget.texture;u.mode.value=mode;
    const old=r.getRenderTarget(),clear=r.autoClear;
    try{r.setRenderTarget(rt);r.autoClear=false;quad.render(r);const a=new Float32Array(M*N*4);r.readRenderTargetPixels(rt,0,0,M,N,a);return a;}
    finally{r.autoClear=clear;r.setRenderTarget(old);}
  }
  function frame({contact=true,ao=true,omit=false,blob=null}={}) {
    R.g.gContactStrength=contact?high.gContactStrength:0;
    SSAO.ssaoOn.value=ao?1:0;
    p.hullMesh.userData.noAO=p.turretMesh.userData.noAO=omit;
    p.updateContactShadow(0);
    if(p.contactShadow.visible)throw Error('High policy enabled fallback during rendered movement');
    if(blob!==null)p.contactShadow.visible=blob;
    R.frameNo=32;R.render(b.scene,b.cam);
    const gl=r.getContext();if(gl.drawingBufferWidth!==W||gl.drawingBufferHeight!==H)throw Error('Unexpected framebuffer');
    const pix=new Uint8Array(W*H*4);gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,pix);
    if(gl.getError())throw Error('GL readback failure');
    return {pix,signal:probe(1)};
  }
  function save(id){images[id]=app.canvas.toDataURL().split(',')[1];}
  function signalImage(id,a) {
    const c=document.createElement('canvas');c.width=M*3;c.height=N;
    const ctx=c.getContext('2d'),im=ctx.createImageData(c.width,N);
    for(let y=0;y<N;y++)for(let x=0;x<M;x++)for(let k=0;k<3;k++) {
      const src=4*((N-1-y)*M+x)+k,dst=4*(y*M*3+k*M+x),q=Math.round(255*Math.max(0,Math.min(1,a[src])));
      im.data[dst]=im.data[dst+1]=im.data[dst+2]=q;im.data[dst+3]=255;
    }
    ctx.putImageData(im,0,0);images[id]=c.toDataURL().split(',')[1];
  }
  function diagnosticImage(id,a,mask=null){
    const c=document.createElement('canvas');c.width=M;c.height=N;
    const ctx=c.getContext('2d'),im=ctx.createImageData(M,N);
    const palette=[[230,65,45],[240,180,40],[80,190,80],[45,170,230],[100,90,210]],zones=new Map(mask?.meta.map(q=>[q[0],q[1]])||[]);
    for(let i=0;i<M*N;i++){
      const dst=4*((N-1-Math.floor(i/M))*M+i%M),colour=mask?(zones.has(i)?palette[zones.get(i)]:[35,35,35]):[0,1,2].map(k=>Math.round(255*a[4*i+k]));
      for(let k=0;k<3;k++)im.data[dst+k]=colour[k];im.data[dst+3]=255;
    }
    ctx.putImageData(im,0,0);images[id]=c.toDataURL().split(',')[1];
  }
  function signalsDiff(a,c){return [0,1,2].map(k=>describe(Array.from({length:M*N},(_,i)=>Math.abs(a[4*i+k]-c[4*i+k]))));}
  function worldMask(world,bounds,floorY) {
    const zones=distanceEdges.slice(1).map(()=>[]),silhouette=[],otherSurface=[];
    const meta=[];
    for(let i=0;i<M*N;i++) {
      const q=i*4,x=world[q],y=world[q+1],z=world[q+2],normalY=world[q+3];
      const d=footprintDistance(x,z,bounds);
      if(y< -9000||d>6)continue;
      const isFloor=normalY>.97&&Math.abs(y-floorY)<.08;
      const fx=(i%M)*2+1,fy=Math.floor(i/M)*2+1,pixel=fy*W+fx;
      if(isFloor){const j=distanceEdges.findIndex((e,k)=>k>0&&d<e)-1;if(j>=0){zones[j].push(pixel);meta.push([i,j,d]);}}
      // Finite-difference classification near geometry discontinuities, separate from world-distance bins.
      if(i%M>0&&i%M<M-1&&i>=M&&i<M*(N-1)) {
        const edge=[i-1,i+1,i-M,i+M].some(t=>Math.abs(world[t*4+1]-y)>.18||Math.abs(world[t*4+3]-normalY)>.25);
        if(edge&&isFloor)silhouette.push(pixel);
      }
      if(!isFloor&&normalY<.8&&d<1.35)otherSurface.push(pixel);
    }
    return {zones,silhouette,otherSurface,meta};
  }
  function summarise(base,test,mask) {
    return {zones:mask.zones.map((ids,i)=>({metres:[distanceEdges[i],distanceEdges[i+1]],...compare(base.pix,test.pix,ids)})),
      silhouette:compare(base.pix,test.pix,mask.silhouette),otherSurface:compare(base.pix,test.pix,mask.otherSurface)};
  }
  function tankDisplay(noContact,full,noTankNoContact,noTank,mask){
    const a=new Float32Array(W*H*4),zero=new Float32Array(a.length);
    for(let i=0;i<a.length;i++)a[i]=noContact.pix[i]-full.pix[i]-noTankNoContact.pix[i]+noTank.pix[i];
    return summarise({pix:a},{pix:zero},mask);
  }
  function tankSignal(full,noTank,mask){
    return distanceEdges.slice(1).map((e,j)=>({metres:[distanceEdges[j],e],
      raw:describe(mask.meta.filter(q=>q[1]===j).map(q=>255*(noTank.signal[q[0]*4]-full.signal[q[0]*4]))),
      filtered:describe(mask.meta.filter(q=>q[1]===j).map(q=>255*(noTank.signal[q[0]*4+1]-full.signal[q[0]*4+1])))}));
  }
  function tapStudy(mask) {
    const c=R.passes.contact,src=c.gather.fragmentShader,rows=[],parts=[[],[]];
    const marker='for (int i = 0; i < 16; i++) {';
    if(!src.includes(marker))throw Error('Unknown contact tap loop');
    c.gather.uniforms.qaTap={value:-1};
    c.gather.fragmentShader='uniform int qaTap;\n'+src.replace(marker,marker+' if (qaTap >= 0 && i != qaTap) continue;');
    c.gather.needsUpdate=true;
    function gather(){
      const old=r.getRenderTarget(),clear=r.autoClear;
      try{r.autoClear=false;for(const [m,t] of [[c.gather,c.raw],[c.filter,c.filtered]]){c.quad.material=m;r.setRenderTarget(t);c.quad.render(r);}}
      finally{r.autoClear=clear;r.setRenderTarget(old);}
      return probe(1);
    }
    try{
      frame();c.gather.uniforms.qaTap.value=-1;gather();const identity=probe(1);
      for(const [omit,side] of [[false,0],[true,1]]){
        c.gather.uniforms.qaTap.value=-1;frame({omit});
        for(let tap=0;tap<16;tap++){c.gather.uniforms.qaTap.value=tap;parts[side].push(gather());}
      }
      for(let tap=0;tap<16;tap++){
        rows.push({tap,angleRadians:(tap+.5)*2.39996323,footprintFraction:Math.sqrt((tap+.5)/16),
          zones:distanceEdges.slice(1).map((e,j)=>({metres:[distanceEdges[j],e],
            raw:describe(mask.meta.filter(q=>q[1]===j).map(q=>255*(parts[1][tap][q[0]*4]-parts[0][tap][q[0]*4]))),
            filtered:describe(mask.meta.filter(q=>q[1]===j).map(q=>255*(parts[1][tap][q[0]*4+1]-parts[0][tap][q[0]*4+1])))}))});
      }
      c.gather.uniforms.qaTap.value=-1;frame();return {identityMax:signalsDiff(identity,probe(1)),rows};
    }finally{c.gather.fragmentShader=src;c.gather.needsUpdate=true;delete c.gather.uniforms.qaTap;}
  }
  const locations=[{id:'bridge',pos:basePos.clone(),floorY:floorHit.point.y}];
  // Locate an actual map wall independently of screen-space textures.
  const walls=[];
  for(let i=0;i<32;i++){
    const d=v(Math.cos(i*Math.PI/16),0,Math.sin(i*Math.PI/16));
    const h=b.physics.cast(basePos.clone().add(v(0,.9,0)),d,18,{staticOnly:true});
    if(!h||Math.abs(h.normal.y)>.2)continue;
    const reach=Math.abs(h.normal.x)*p.halfSize.x+Math.abs(h.normal.z)*p.halfSize.z+.25;
    const q=h.point.clone().addScaledVector(h.normal,reach);q.y=basePos.y+2;
    const f=b.physics.cast(q,v(0,-1,0),6,{staticOnly:true});
    if(!f||f.normal.y<.97||Math.abs(f.point.y-floorHit.point.y)>.2)continue;
    q.y=basePos.y;walls.push({id:'wall',pos:q,floorY:f.point.y,wallPoint:h.point.toArray(),wallNormal:h.normal.toArray(),dist:h.dist});
  }
  walls.sort((a,c)=>a.dist-c.dist);if(!walls.length)throw Error('No map wall fixture');locations.push(walls[0]);
  try {
    for(const location of locations) {
      p.root.position.copy(location.pos);p.root.quaternion.copy(baseQuat);b.scene.updateMatrixWorld(true);
      const target=location.pos.clone().add(v(0,.9,0));
      const views=[[-4,3.1,5],[4,3.1,5],[-4,2.8,-5],[4,2.8,-5],[-5,2.2,0],[5,2.2,0]];
      const eyes=views.map(a=>target.clone().add(v(...a))).filter(e=>b.physics.visible(target,e)).slice(0,2);
      if(eyes.length<2)throw Error('Need two unobstructed map cameras '+location.id);
      for(let ci=0;ci<eyes.length;ci++) {
        const id=`${location.id}-cam${ci+1}`;camera(eyes[ci].toArray(),target.toArray(),55);
        const box=new T.Box3().setFromObject(p.hullMesh),bounds={minX:box.min.x,maxX:box.max.x,minZ:box.min.z,maxZ:box.max.z};
        const full=frame();save(id+'-high');signalImage(id+'-signals',full.signal);
        const world=probe(0),mask=worldMask(world,bounds,location.floorY);
        diagnosticImage(id+'-world-floor-mask',world,mask);diagnosticImage(id+'-gbuffer-normal',probe(2));
        if(mask.zones[0].length<5||mask.zones[4].length<20)throw Error('Insufficient visible floor '+id+' '+mask.zones.map(x=>x.length));
        const noContact=frame({contact:false});save(id+'-contact-off');
        const neither=frame({contact:false,ao:false});
        const noAO=frame({ao:false});save(id+'-gtao-off');
        const noTank=frame({omit:true});save(id+'-tank-out-of-gbuffer');
        const noTankNoContact=frame({omit:true,contact:false});
        const row={id,position:location.pos.toArray(),eye:eyes[ci].toArray(),target:target.toArray(),bounds,floorY:location.floorY,
          samples:mask.zones.map(x=>x.length),contact:summarise(noContact,full,mask),gtao:summarise(neither,noContact,mask),
          contactWithoutGTAO:summarise(neither,noAO,mask),combined:summarise(neither,full,mask),
          contactWithoutTank:summarise(noTankNoContact,noTank,mask)};
        // Independent mesh rays at a subset of mask pixels audit receiver classification.
        const ray=new T.Raycaster(),staticMeshes=b.map.group.children.filter(o=>o.isMesh&&o.visible&&!o.material.transparent);
        const audit=mask.meta.filter((q,i)=>i%97===0).map(q=>{
          const px=q[0]%M,py=Math.floor(q[0]/M);ray.setFromCamera(new T.Vector2(2*(px+.5)/M-1,2*(py+.5)/N-1),b.cam);
          const h=ray.intersectObjects([...staticMeshes,p.hullMesh,p.turretMesh],false)[0];
          return {floor:!!h&&Math.abs(h.point.y-location.floorY)<.08,
            delta:h?h.point.distanceTo(v(...world.slice(q[0]*4,q[0]*4+3))):null};
        });
        row.floorRayAudit={n:audit.length,floor:audit.filter(q=>q.floor).length,
          within10cm:audit.filter(q=>q.floor&&q.delta<.1).length,delta:describe(audit.filter(q=>q.delta!==null).map(q=>q.delta))};
        // Isolate the tank's extra contact on the same floor, even next to a wall.
        row.tankContactSignal=tankSignal(full,noTank,mask);
        row.tankContactDisplay=tankDisplay(noContact,full,noTankNoContact,noTank,mask);
        // Investigate finite filter support without altering gather gain/radius or shared SSGI filter.
        const filter=R.passes.contact.filter,originalFilter=filter.fragmentShader;
        const weightMarker='weight *= (x == 0 && y == 0) ? 2.0 : 1.0;';
        if(!originalFilter.includes(weightMarker))throw Error('Unknown contact bilateral filter');
        filter.fragmentShader=originalFilter.replace(weightMarker,
          'weight *= 1.0 - smoothstep(0.12, 0.25, length(delta));\n'+weightMarker);
        filter.needsUpdate=true;
        try{
          const candidate=frame();save(id+'-filter-candidate');signalImage(id+'-candidate-signals',candidate.signal);
          const candidateNoTank=frame({omit:true});
          row.filterCandidate={supportMetres:[.12,.25],contact:summarise(noContact,candidate,mask),
            tankSignal:tankSignal(candidate,candidateNoTank,mask),
            tankDisplay:tankDisplay(noContact,candidate,noTankNoContact,candidateNoTank,mask),
            beautyDifference:summarise(full,candidate,mask)};
        }finally{filter.fragmentShader=originalFilter;filter.needsUpdate=true;}
        // Record strongest distant leak and the 3x3 guide positions that can feed it.
        const distant=mask.meta.filter(q=>q[2]>1.35).sort((a,c)=>
          (noTank.signal[c[0]*4+1]-full.signal[c[0]*4+1])-(noTank.signal[a[0]*4+1]-full.signal[a[0]*4+1])).slice(0,4);
        row.distantFilterProbes=distant.map(q=>({pixelBottomUp:[q[0]%M,Math.floor(q[0]/M)],distance:q[2],
          raw:255*(noTank.signal[q[0]*4]-full.signal[q[0]*4]),filtered:255*(noTank.signal[q[0]*4+1]-full.signal[q[0]*4+1]),
          guide3x3:[-M-1,-M,-M+1,-1,0,1,M-1,M,M+1].map(d=>Array.from(world.slice((q[0]+d)*4,(q[0]+d)*4+4)))}));
        // Exact kinematic rendered poses. No simulation/camera drift between endpoint controls.
        const endpoints=[];
        for(const side of [-1,1]){
          for(const offset of [2,1.5,1,.5,0]){
            p.root.position.copy(location.pos).add(v(side*offset,0,0));
            const f=frame();if(ci===0&&offset===1)save(`${location.id}-approach-${side<0?'left':'right'}`);
            if(offset===0)endpoints.push(f);
          }
        }
        row.temporal={beauty:compare(endpoints[0].pix,endpoints[1].pix),signalChannels:signalsDiff(endpoints[0].signal,endpoints[1].signal)};
        // Verify production High disables blob at the same exact pose. Never change feature settings.
        p.updateContactShadow(0);row.highBlob={visible:p.contactShadow.visible,contactSetting:R.g.gContactShadows};
        if(row.highBlob.visible)throw Error('High unexpectedly enabled fallback blob');
        p.root.position.y+=2;p.updateContactShadow(0);row.highBlob.airborneVisible=p.contactShadow.visible;
        p.root.position.copy(location.pos);
        if(row.highBlob.airborneVisible)throw Error('High airborne fallback visible');
        // Ask the actual fallback policy to place its plane, then restore High before the isolated layer render.
        const prior={position:p.contactShadow.position.clone(),quaternion:p.contactShadow.quaternion.clone(),scale:p.contactShadow.scale.clone()};
        R.g.gContactShadows=false;p.updateContactShadow(.1);R.g.gContactShadows=high.gContactShadows;
        row.fallbackPlacement={position:p.contactShadow.position.toArray(),scale:p.contactShadow.scale.toArray(),
          floorOffset:p.contactShadow.position.y-location.floorY};
        const blob=frame({blob:true});if(ci===0)save(location.id+'-forced-blob');
        row.forcedBlob=summarise(full,blob,mask);
        p.contactShadow.position.copy(prior.position);p.contactShadow.quaternion.copy(prior.quaternion);p.contactShadow.scale.copy(prior.scale);
        const restored=frame();row.roundTrip=compare(full.pix,restored.pix);
        if(row.roundTrip.maxAbs>1||row.temporal.beauty.maxAbs>1||row.temporal.signalChannels.some(q=>q.max>1e-6))throw Error('Unexpected temporal or restoration difference '+id);
        if(ci===0)row.spatialTaps=tapStudy(mask);
        results.push(row);
        await new Promise(resolve=>setTimeout(resolve,20));
      }
    }
    return {results,images,stage3:initial.sets,locations:locations.map(q=>({...q,pos:q.pos.toArray()})),
      settings:high,gbuffer:[R.passes.geometry.normalRenderTarget.width,R.passes.geometry.normalRenderTarget.height],
      conditions:'Real summer_2042 bridge/wall + Viking/Thunder. High, headlamp ON in every factor. Exact rendered kinematic approach poses; no claim about Rapier trajectories. World mask from actual alpha-aware depth/normal, floor y ±.08m and normal.y>.97, sampled 400x225. Signal image panels: contact raw / contact filtered / GTAO. Only blob diagnostic forces existing plane on. Distances from hull world AABB; no rectangular screen ROI.'};
  } finally {
    R.g.gContactStrength=high.gContactStrength;SSAO.ssaoOn.value=1;delete p.hullMesh.userData.noAO;delete p.turretMesh.userData.noAO;
    p.root.position.copy(basePos);p.root.quaternion.copy(baseQuat);p.contactShadow.visible=false;p.setHeadlights(wasHeadlights);
    quad.dispose();mat.dispose();rt.dispose();
  }
}
