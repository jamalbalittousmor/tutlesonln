// One WebGL renderer for the whole game (battle + hangar). v3: every graphics option is separate (see core/settings.js):
// render scale, MSAA, SMAA/FXAA, ambient occlusion (GTAO/SAO), bloom, tone mapping (Neutral/AgX/ACES/Reinhard),
// exposure, colour grading, vignette, contrast-adaptive sharpening (AMD CAS), shadow quality.
// Chain: Render (MSAA, HDR half-float) → AO → Bloom → Output (tone map + sRGB) → SMAA/FXAA → Final (CAS + grading + vignette + dither).
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { installShaderPatches } from './texquality.js';
import { AOPrePass, SSAO, installSSAOChunks, hookLitMaterials } from './ssao.js';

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
      // T-059: speed/nitro radial smear. It is a screen-space cue only; the simulation and
      // the aim angles are untouched. Seven taps keep it cheap on integrated GPUs.
      if (speed > 0.001) {
        vec2 sd = vUv - 0.5;
        vec3 acc = c; float wsum = 1.0;
        for (int i = 1; i < 8; i++) {
          float t = float(i) / 7.0;
          vec2 uv = vUv - sd * t * (0.010 + 0.026 * nitro) * speed;
          float w = 1.0 - t;
          acc += texture2D(tDiffuse, uv).rgb * w; wsum += w;
        }
        c = acc / wsum;
      }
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
      // Nitro: faint radial streaks and a touch of edge brightness, like the old arcade speed cue.
      if (nitro > 0.001) {
        float r = length(q) * 2.0;
        float ang = atan(q.y, q.x);
        float streak = smoothstep(0.55, 1.0, sin(ang * 22.0 + frame * 0.7) * 0.5 + 0.5);
        c += vec3(0.10, 0.14, 0.18) * streak * nitro * smoothstep(0.25, 0.9, r) * speed;
        c *= 1.0 + 0.08 * nitro * smoothstep(0.2, 0.8, r);
      }
      // blue-noise-ish dither against banding in the sky gradients
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy + frame * 7.0, vec2(0.06711056, 0.00583715))));
      c += (n - 0.5) / 255.0;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    installShaderPatches(); installSSAOChunks(); hookLitMaterials();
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
    this.qName = g.gLit ? 'lit' : 'classic';
    this.q = { shadows: g.gLit ? Math.min(4096, g.gShadows | 0) : 0 };
    const sm = this.r.shadowMap;
    sm.enabled = this.q.shadows > 0;
    // At radius 1, PCF has the narrower edge; PCFSoft interpolates it and ignores radius in r180.
    const type = g.gShadowSoft === 'hard' ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    if (sm.type !== type) { sm.type = type; this.shadowTypeChanged = true; }
    this.r.toneMapping = TONE[g.gTone] ?? THREE.NoToneMapping;
    const postKeys = ['gScale', 'gMSAA', 'gPostAA', 'gLit', 'gAO', 'gAOStrength', 'gBloom', 'gBloomStrength',
      'gSharpen', 'gVignette', 'gSaturation', 'gContrast'];
    if (oldScale !== extraScale || postKeys.some(k => prev[k] !== g[k])) this._rebuild = true;
    return prev;
  }
  get pixelRatio() {
    const g = this.g;
    return Math.min(window.devicePixelRatio || 1, 2) * (g.gScale || 1) * this.extraScale;
  }
  get usePost() {
    const g = this.g;
    return (g.gMSAA | 0) > 0 || (g.gPostAA && g.gPostAA !== 'off') || (g.gLit && (g.gAO !== 'off' || g.gBloom)) ||
      g.gSharpen > 0.001 || g.gVignette > 0.001 || Math.abs((g.gSaturation ?? 1) - 1) > 0.001 || Math.abs((g.gContrast ?? 1) - 1) > 0.001 ||
      (this.speedFx || 0) > 0.001 || (this.nitroFx || 0) > 0.001;
  }

  _dispose() {
    if (this.composer) {
      for (const p of this.composer.passes) p.dispose && p.dispose();
      this.composer.renderTarget1.dispose(); this.composer.renderTarget2.dispose();
      this.composer = null;
    }
    this.passes = {}; SSAO.ssaoOn.value = 0;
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
    const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples });
    const c = new EffectComposer(this.r, rt);
    c.setPixelRatio(pr); c.setSize(w, h);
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
      c.addPass(ao); this.passes.ao = ao;
      SSAO.ssaoTexel.value.set(1 / W, 1 / H); SSAO.ssaoStrength.value = Math.min(1, 0.55 + 0.5 * k); SSAO.ssaoDirect.value = 0;
      SSAO.ssaoOn.value = 1;
    }
    c.addPass(new RenderPass(scene, camera));
    if (g.gLit && g.gBloom) {
      const b = new UnrealBloomPass(new THREE.Vector2(w, h), g.gBloomStrength ?? 0.3, 0.45, 0.92);
      c.addPass(b); this.passes.bloom = b;
    }
    c.addPass(new OutputPass());
    if (g.gPostAA === 'smaa') { const s = new SMAAPass(); c.addPass(s); this.passes.aa = s; }
    else if (g.gPostAA === 'fxaa') { const f = new FXAAPass(); c.addPass(f); this.passes.aa = f; }
    const needFinal = g.gSharpen > 0.001 || g.gVignette > 0.001 || Math.abs((g.gSaturation ?? 1) - 1) > 0.001 || Math.abs((g.gContrast ?? 1) - 1) > 0.001 ||
      (this.speedFx || 0) > 0.001 || (this.nitroFx || 0) > 0.001;
    if (needFinal) {
      const f = new ShaderPass(FinalShader);
      const u = f.material.uniforms;
      u.texel.value.set(1 / W, 1 / H); u.sharp.value = g.gSharpen || 0; u.sat.value = g.gSaturation ?? 1; u.con.value = g.gContrast ?? 1; u.vig.value = g.gVignette || 0;
      u.speed.value = this.speedFx || 0; u.nitro.value = this.nitroFx || 0;
      c.addPass(f); this.passes.final = f;
    }
    this.composer = c;
  }
  // per-scene exposure (scene.userData.exposure) times the user's exposure
  render(scene, camera) {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const exp = (scene.userData.exposure || 1) * (this.g.gExposure || 1);
    if (this.r.toneMappingExposure !== exp) this.r.toneMappingExposure = exp;
    if (this._rebuild || !this.size.x || scene !== this.scene || camera !== this.camera || w !== this.size.x || h !== this.size.y) {
      camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix();
      this._build(scene, camera);
    }
    if (this.shadowTypeChanged) { this.shadowTypeChanged = false; this.invalidate(scene); }
    this.frameNo++;
    if (this.composer) {
      if (this.passes.final) {
        const u = this.passes.final.material.uniforms;
        u.frame.value = this.frameNo % 64;
        u.speed.value = this.speedFx || 0; u.nitro.value = this.nitroFx || 0;
      }
      this.composer.render();
    } else if ((this.speedFx || 0) > 0.001 || (this.nitroFx || 0) > 0.001) {
      // the screen-space cue needs the final pass; rebuild once when it starts
      this._rebuild = true;
    } else this.r.render(scene, camera);
  }
  // force all materials of a scene to recompile (shadow type / mip bias changed)
  invalidate(scene) {
    if (!scene) return;
    scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
  }
}
