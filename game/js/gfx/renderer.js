// One WebGL renderer for the whole game (battle + hangar). v3: every graphics option is separate (see core/settings.js):
// render scale, MSAA, SMAA/FXAA, ambient occlusion (GTAO/SAO), bloom, tone mapping (Neutral/AgX/ACES/Reinhard),
// exposure, colour grading, vignette, contrast-adaptive sharpening (AMD CAS), shadow quality.
// Chain: geometry/AO → opaque HDR → optional GI/rail light → transparent → Bloom → Output → AA → Final.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { installShaderPatches } from './texquality.js';
import { battleSunCascades, installBattleSunChunks } from './shadowCoverage.js';
import { AOPrePass, NormalDepthPass, SSAO, installSSAOChunks, hookLitMaterials } from './ssao.js';
import { ContactOcclusionPass, DiffuseBouncePass, SceneLayerPass } from './screenLighting.js';
import { RailLightPass } from './railLight.js';

export const TONE = {
  off: THREE.NoToneMapping, neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping,
  aces: THREE.ACESFilmicToneMapping, reinhard: THREE.ReinhardToneMapping,
};

const FinalShader = {
  name: 'FinalShader',
  uniforms: {
    tDiffuse: { value: null }, texel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
    sharp: { value: 0 }, sat: { value: 1 }, con: { value: 1 }, vig: { value: 0 }, frame: { value: 0 },
    speed: { value: 0 }, nitro: { value: 0 },
  },
  vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform vec2 texel; uniform float sharp, sat, con, vig, frame, speed, nitro;
    varying vec2 vUv;
    void main() {
      vec4 src = texture2D(tDiffuse, vUv);
      vec3 c = src.rgb;
      if (sharp > 0.001) {
        // AMD FidelityFX CAS (contrast adaptive sharpening), 5-tap version
        vec3 a = texture2D(tDiffuse, vUv + vec2(0.0, -texel.y)).rgb;
        vec3 b = texture2D(tDiffuse, vUv + vec2(-texel.x, 0.0)).rgb;
        vec3 d = texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb;
        vec3 e = texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb;
        vec3 mn = min(c, min(min(a, b), min(d, e)));
        vec3 mx = max(c, max(max(a, b), max(d, e)));
        vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
        vec3 w = amp * (-1.0 / mix(8.0, 4.6, clamp(sharp, 0.0, 1.0)));
        c = clamp((c + (a + b + d + e) * w) / (1.0 + 4.0 * w), 0.0, 1.0);
      }
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, sat);
      c = (c - 0.5) * con + 0.5;
      vec2 q = vUv - 0.5;
      c *= 1.0 - vig * smoothstep(0.18, 0.75, dot(q, q) * 1.9);
      // T-060: a stationary peripheral cue. No UV displacement, blur, rotating
      // patterns or flashing; the reticle and the central half remain unchanged.
      float edge = smoothstep(0.55, 1.0, max(abs(q.x), abs(q.y)) * 2.0);
      c += vec3(0.16, 0.36, 0.54) * edge * (0.018 * speed + 0.05 * nitro);
      // blue-noise-ish dither against banding in the sky gradients
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy + frame * 7.0, vec2(0.06711056, 0.00583715))));
      c += (n - 0.5) / 255.0;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    installShaderPatches(); installSSAOChunks(); installBattleSunChunks(THREE.ShaderChunk); hookLitMaterials();
    this.r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.r.outputColorSpace = THREE.SRGBColorSpace;
    this.r.toneMapping = THREE.NoToneMapping;
    this.r.shadowMap.enabled = true;
    this.r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.maxAniso = this.r.capabilities.getMaxAnisotropy();
    this.maxSamples = this.r.capabilities.maxSamples || 4;
    this.onRestore = null; this.losses = [];
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      const t = performance.now(); this.losses = this.losses.filter(x => t - x < 60000); this.losses.push(t);
      console.warn('WebGL: контекст потерян (сбой или сброс видеодрайвера)');
    });
    canvas.addEventListener('webglcontextrestored', () => setTimeout(() => { this._rebuild = true; if (this.onRestore) this.onRestore(); }, 0));
    this.g = {}; this.qName = 'lit'; this.q = { shadows: 2048 };
    this.composer = null; this.scene = null; this.camera = null;
    this.size = new THREE.Vector2(); this.extraScale = 1; this.frameNo = 0;
    this.speedFx = 0; this.nitroFx = 0;
    this.passes = {};
  }
  recentLosses(ms = 30000) { const t = performance.now(); return this.losses.filter(x => t - x < ms).length; }

  // g = settings.gfx(); extraScale: automatic resolution drop on software GPUs
  configure(g, extraScale = 1) {
    const prev = this.g;
    const oldScale = this.extraScale;
    this.g = { ...g }; this.extraScale = extraScale;
    if (this.passes.rail) this.passes.rail.lightsEnabled = !!g.gLit && g.gDynLights !== false;
    this.qName = g.gLit ? 'lit' : 'classic';
    this.q = { shadows: g.gLit ? Math.min(4096, g.gShadows | 0) : 0 };
    const sm = this.r.shadowMap;
    sm.enabled = this.q.shadows > 0;
    // At radius 1, PCF has the narrower edge; PCFSoft interpolates it and ignores radius in r180.
    const type = g.gShadowSoft === 'hard' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    if (sm.type !== type) { sm.type = type; this.shadowTypeChanged = true; }
    this.r.toneMapping = TONE[g.gTone] ?? THREE.NoToneMapping;
    const postKeys = ['gScale', 'gMSAA', 'gPostAA', 'gLit', 'gAO', 'gAOStrength', 'gBloom', 'gBloomStrength',
      'gContactShadows', 'gGI', 'gSharpen', 'gVignette', 'gSaturation', 'gContrast'];
    if (oldScale !== extraScale || postKeys.some(k => prev[k] !== g[k])) this._rebuild = true;
    return prev;
  }
  get pixelRatio() {
    const g = this.g;
    return Math.min(window.devicePixelRatio || 1, 2) * (g.gScale || 1) * this.extraScale;
  }
  get usePost() {
    // Even minimum graphics needs one linear blend target followed by one sRGB output.
    // Encoding individual transparent particles before blending gives a different colour.
    return true;
  }

  _dispose() {
    if (this.composer) {
      for (const p of this.composer.passes) p.dispose && p.dispose();
      this.composer.dispose();
      this.composer = null;
    }
    this.passes = {}; SSAO.ssaoOn.value = 0; SSAO.tSSAO.value = null;
    SSAO.contactOn.value = 0; SSAO.tContact.value = null;
  }
  releaseScene(scene) {
    if (scene !== this.scene) return;
    this._dispose(); this.scene = null; this.camera = null; this.size.set(0, 0);
    this.speedFx = 0; this.nitroFx = 0; this._rebuild = true;
  }
  _build(scene, camera) {
    this._dispose();
    const g = this.g;
    const w = this.canvas.clientWidth || 1280, h = this.canvas.clientHeight || 720;
    const pr = this.pixelRatio;
    this.r.setPixelRatio(pr);
    this.r.setSize(w, h, false);
    this.scene = scene; this.camera = camera; this._rebuild = false; this.size.set(w, h);
    if (!this.usePost) return;
    const W = Math.max(1, Math.round(w * pr)), H = Math.max(1, Math.round(h * pr));
    const samples = Math.min(this.maxSamples, g.gMSAA | 0);
    const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples });
    const c = new EffectComposer(this.r, rt);
    c.setSize(w, h);
    SSAO.ssaoTexel.value.set(1 / W, 1 / H);
    let geometry = null;
    // v7: AO is computed BEFORE the scene (alpha-aware prepass) and applied inside lit materials (gfx/ssao.js).
    // 'gtao' = full quality (0.6 res, 12 samples), 'sao' (legacy name) = fast (0.45 res, 8 samples).
    if (g.gLit && (g.gAO === 'gtao' || g.gAO === 'sao')) {
      const fast = g.gAO === 'sao', rs = fast ? 0.45 : 0.6;
      const ao = new AOPrePass(scene, camera, Math.max(1, Math.round(W * rs)), Math.max(1, Math.round(H * rs)));
      const resizeAO = ao.setSize.bind(ao);
      ao.setSize = (w, h) => resizeAO(Math.max(1, Math.round(w * rs)), Math.max(1, Math.round(h * rs)));
      const k = g.gAOStrength ?? 0.7;
      ao.updateGtaoMaterial({ radius: 1.4 + 1.4 * k, distanceExponent: 1.3, thickness: 2.0, scale: 1.0 + 0.5 * k, samples: fast ? 8 : 12, distanceFallOff: 1.0 });
      ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: fast ? 4 : 5, rings: 2, samples: fast ? 6 : 8 });
      c.addPass(ao); this.passes.ao = ao; geometry = ao;
      SSAO.ssaoTexel.value.set(1 / W, 1 / H); SSAO.ssaoStrength.value = Math.min(1, 0.55 + 0.5 * k); SSAO.ssaoDirect.value = 0;
      SSAO.ssaoOn.value = 1;
    }
    if (g.gLit && (g.gContactShadows || g.gGI === 'ssgi')) {
      if (!geometry) { geometry = new NormalDepthPass(scene, camera); c.addPass(geometry); }
      if (g.gContactShadows) {
        const contact = new ContactOcclusionPass(geometry, camera, g.gContactStrength ?? 0.65);
        c.addPass(contact); this.passes.contact = contact;
      }
    }
    // AO-only also owns a usable G-buffer. Rail lighting never creates one itself.
    if (geometry) this.passes.geometry = geometry;
    const hasGI = g.gLit && g.gGI === 'ssgi';
    const railLight = g.gLit && geometry ? new RailLightPass(geometry, camera, scene) : null;
    if (railLight) {
      railLight.lightsEnabled = g.gDynLights !== false; this.passes.rail = railLight;
      if (!hasGI) {
        // With no live rail, keep the original one-scene draw path, including
        // transparent casters. Enabling dynamic lights costs no draws by itself.
        const full = new RenderPass(scene, camera); c.addPass(full); this.passes.scene = full;
      }
    }
    const opaque = hasGI || railLight ? new SceneLayerPass(scene, camera) : new RenderPass(scene, camera);
    opaque.enabled = !railLight || !!hasGI; c.addPass(opaque); this.passes.opaque = opaque;
    if (hasGI) {
      const gi = new DiffuseBouncePass(geometry, camera, g.gGIStrength ?? 0.35);
      c.addPass(gi); this.passes.gi = gi;
    }
    if (railLight) c.addPass(railLight);
    if (hasGI || railLight) {
      const transparent = new SceneLayerPass(scene, camera, true); transparent.enabled = !!hasGI;
      c.addPass(transparent); this.passes.transparent = transparent;
    }
    if (g.gLit && g.gBloom) {
      const b = new UnrealBloomPass(new THREE.Vector2(w, h), g.gBloomStrength ?? 0.3, 0.45, 0.92);
      c.addPass(b); this.passes.bloom = b;
    }
    const output = new OutputPass();
    output.uniforms.unmappedExposure = { value: 1 };
    output.material.fragmentShader = 'uniform highp float unmappedExposure;\n' + output.material.fragmentShader.replace(
      'gl_FragColor = texture2D( tDiffuse, vUv );',
      'gl_FragColor = texture2D( tDiffuse, vUv );\n gl_FragColor.rgb *= unmappedExposure;');
    this.passes.output = output; c.addPass(output);
    if (g.gPostAA === 'smaa') { const s = new SMAAPass(); c.addPass(s); this.passes.aa = s; }
    else if (g.gPostAA === 'fxaa') { const f = new FXAAPass(); c.addPass(f); this.passes.aa = f; }
    const needFinal = g.gSharpen > 0.001 || g.gVignette > 0.001 || Math.abs((g.gSaturation ?? 1) - 1) > 0.001 || Math.abs((g.gContrast ?? 1) - 1) > 0.001 ||
      (this.speedFx || 0) > 0.001 || (this.nitroFx || 0) > 0.001;
    // Keep the final pass available when movement begins after a still frame.
    // Disabled passes cost no draw calls and do not require a composer rebuild.
    {
      const f = new ShaderPass(FinalShader);
      const u = f.material.uniforms;
      u.texel.value.set(1 / W, 1 / H); u.sharp.value = g.gSharpen || 0; u.sat.value = g.gSaturation ?? 1; u.con.value = g.gContrast ?? 1; u.vig.value = g.gVignette || 0;
      u.speed.value = this.speedFx || 0; u.nitro.value = this.nitroFx || 0;
      f.enabled = needFinal; c.addPass(f); this.passes.final = f;
    }
    this.composer = c;
    if (this.passes.rail && scene.userData.railFX) this.passes.rail.warm(this.r);
  }
  prepare(scene, camera) {
    // Called behind the battle loading screen; render() also handles later rebuilds.
    if (this._rebuild || scene !== this.scene || camera !== this.camera ||
        this.size.x !== this.canvas.clientWidth || this.size.y !== this.canvas.clientHeight) {
      camera.aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
      camera.updateProjectionMatrix(); this._build(scene, camera);
    }
  }
  // per-scene exposure (scene.userData.exposure) times the user's exposure
  render(scene, camera) {
    battleSunCascades.value = scene.userData.battleSunCascades === true;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const mapped = this.r.toneMapping !== THREE.NoToneMapping;
    const userExposure = this.g.gExposure ?? 1;
    const exp = mapped ? (scene.userData.exposure || 1) * userExposure : 1;
    if (this.r.toneMappingExposure !== exp) this.r.toneMappingExposure = exp;
    if (this._rebuild || !this.size.x || scene !== this.scene || camera !== this.camera || w !== this.size.x || h !== this.size.y || !!this.composer !== !!this.usePost) {
      camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
      this._build(scene, camera);
    }
    if (this.shadowTypeChanged) { this.shadowTypeChanged = false; this.invalidate(scene); }
    this.frameNo++;
    if (this.composer) {
      this.passes.output.uniforms.unmappedExposure.value = mapped ? 1 : userExposure;
      if (this.passes.final) {
        const u = this.passes.final.material.uniforms;
        const g = this.g;
        this.passes.final.enabled = g.gSharpen > 0.001 || g.gVignette > 0.001 ||
          Math.abs((g.gSaturation ?? 1) - 1) > 0.001 || Math.abs((g.gContrast ?? 1) - 1) > 0.001 ||
          (this.speedFx || 0) > 0.001 || (this.nitroFx || 0) > 0.001;
        u.frame.value = this.frameNo % 64;
        u.speed.value = this.speedFx || 0; u.nitro.value = this.nitroFx || 0;
      }
      if (this.passes.contact) this.passes.contact.strength = Math.max(0, Math.min(1, this.g.gContactStrength ?? 0.65));
      if (this.passes.gi) this.passes.gi.strength = Math.max(0, Math.min(1, this.g.gGIStrength ?? 0.35));
      if (this.passes.rail) {
        const rail = this.passes.rail;
        rail.lightsEnabled = !!this.g.gLit && this.g.gDynLights !== false; rail.update();
        if (this.passes.scene) {
          const split = rail.activeCount > 0;
          this.passes.scene.enabled = !split; this.passes.opaque.enabled = split; this.passes.transparent.enabled = split;
        }
      }
      this.composer.render();
    } else this.r.render(scene, camera);
  }
  // force all materials of a scene to recompile (shadow type / mip bias changed)
  invalidate(scene) {
    if (!scene) return;
    scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
  }
}
