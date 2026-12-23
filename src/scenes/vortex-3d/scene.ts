import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type {
  AudioFrame,
  PlayerSnapshot,
  VisualSceneInstance,
} from '@music-visualizer/protocol';

const RIBBON_COUNT = 11;
const RIBBON_SEGMENTS = 200;
const PARTICLE_COUNT = 9200;

interface VortexPalette {
  hot: THREE.Color;
  crimson: THREE.Color;
  pink: THREE.Color;
  magenta: THREE.Color;
}

interface RibbonLayer {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  centerline: Float32Array;
  energies: Float32Array;
  baseY: number;
  baseZ: number;
  phase: number;
  freq: number;
  ampScale: number;
  width: number;
  twistSign: number;
  colorMix: number;
}

const NEBULA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const NEBULA_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  uniform float uTreble;
  uniform float uBeat;
  uniform float uIntensity;
  uniform float uGlow;
  uniform float uNebulaOpacity;
  uniform float uCoreGlow;
  uniform vec3 uHot;
  uniform vec3 uCrimson;
  uniform vec3 uPink;
  uniform vec3 uMagenta;

  varying vec2 vUv;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += amp * noise(p);
      p = rot * p * 2.04 + vec2(13.7, 7.3);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    // Aspect-corrected centered coords
    vec2 p = (vUv - 0.5) * vec2(2.4, 1.5);
    float r = length(p);
    float angle = atan(p.y, p.x);

    // Spiral domain warping around vortex center
    float swirl = 2.6 + uBass * 0.7 * uIntensity;
    float spiralAngle = angle + swirl / (r + 0.35) - uTime * 0.38;
    vec2 spiralCoord = vec2(cos(spiralAngle), sin(spiralAngle)) * (r * 2.2);

    // Horizontal stream elongation
    vec2 streamCoord = vec2(p.x * 1.4 - uTime * 0.16, p.y * 2.1);
    vec2 warpBase = mix(streamCoord, spiralCoord, exp(-r * r * 1.35));

    vec2 q = vec2(
      fbm(warpBase + vec2(0.0, uTime * 0.12)),
      fbm(warpBase + vec2(5.2, 1.3 - uTime * 0.10))
    );
    vec2 w = vec2(
      fbm(warpBase + 2.4 * q + vec2(1.7, 9.2) + uTime * 0.08),
      fbm(warpBase + 2.4 * q + vec2(8.3, 2.8) - uTime * 0.07)
    );

    float f = fbm(warpBase + 2.1 * w);
    float filaments = pow(clamp(1.0 - abs(f - 0.5) * 2.4, 0.0, 1.0), 2.2);

    // Tight radial & stream masks so ~70% of the screen stays deep #08060c black
    float radialMask = exp(-r * r * (3.8 - uBass * 0.45));
    float wingMask = exp(-(p.y * p.y) * (6.2 - uMid * 0.8)) * exp(-(p.x * p.x) * 1.15);
    float mask = clamp(radialMask * 0.75 + wingMask * 0.35, 0.0, 1.0);

    // Dark voids between spiral filaments
    float voidCut = smoothstep(0.22, 0.78, f);
    float filamentMask = pow(filaments, 1.8) * voidCut;

    // Small, controlled hot vortex core eye (no giant white wash)
    float coreEye = exp(-r * r * (26.0 - uBeat * 4.0)) * (uCoreGlow + uBass * 0.22 + uBeat * 0.18);

    vec3 plasmaCol = mix(uMagenta, uCrimson, smoothstep(0.25, 0.75, f));
    plasmaCol = mix(plasmaCol, uPink, filamentMask * 0.55);

    vec3 col = plasmaCol * (f * 0.45 + filamentMask * 0.95) * mask * (0.85 + uMid * 0.35) * uNebulaOpacity;
    col += uHot * coreEye;
    col *= uGlow;

    // Smooth edge fade to zero at plane bounds
    float borderFade = smoothstep(0.0, 0.15, vUv.x) * smoothstep(1.0, 0.85, vUv.x) *
                       smoothstep(0.0, 0.15, vUv.y) * smoothstep(1.0, 0.85, vUv.y);

    gl_FragColor = vec4(col * borderFade, 1.0);
  }
`;

const RIBBON_VERT = /* glsl */ `
  attribute float aEnergy;
  attribute float aMix;
  varying vec2 vUv;
  varying float vEnergy;
  varying float vMix;

  void main() {
    vUv = uv;
    vEnergy = aEnergy;
    vMix = aMix;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RIBBON_FRAG = /* glsl */ `
  uniform float uGlow;
  uniform float uBass;
  uniform float uTreble;
  uniform vec3 uHot;
  uniform vec3 uCrimson;
  uniform vec3 uPink;
  uniform vec3 uMagenta;

  varying vec2 vUv;
  varying float vEnergy;
  varying float vMix;

  void main() {
    float d = abs(vUv.y - 0.5) * 2.0;

    // Thin, crisp luminous filament with saturated crimson/magenta halo
    float core = exp(-d * d * 32.0);
    float innerHalo = exp(-d * d * 7.5);
    float outerHalo = exp(-d * d * 2.4);

    // Organic fade at left and right ends
    float edgeFade = smoothstep(0.0, 0.16, vUv.x) * smoothstep(1.0, 0.84, vUv.x);

    // Subtle boost near central vortex twist without blowing out to white
    float centerBoost = exp(-pow((vUv.x - 0.5) * 4.2, 2.0));

    vec3 baseCol = mix(uCrimson, uMagenta, vMix * 0.85);
    baseCol = mix(baseCol, uPink, 0.3 + vEnergy * 0.35);

    float coreIntensity = 0.42 + vEnergy * 0.55 + centerBoost * (0.38 + uBass * 0.25) + uTreble * 0.18;
    vec3 col = baseCol * (outerHalo * 0.14 + innerHalo * 0.58) + uHot * core * coreIntensity;
    col *= edgeFade * uGlow;

    float alpha = clamp((outerHalo * 0.42 + core * 0.9) * edgeFade, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

const PARTICLE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aSoftness;
  attribute float aSeed;
  attribute vec3 aColor;

  uniform float uTime;
  uniform float uTreble;
  uniform float uBeat;
  uniform float uGlow;

  varying vec3 vColor;
  varying float vSoftness;
  varying float vTwinkle;

  void main() {
    vColor = aColor;
    vSoftness = aSoftness;

    float isSpark = 1.0 - smoothstep(0.2, 0.6, aSoftness);
    float twinkle = 0.72 + 0.28 * sin(uTime * 3.5 + aSeed * 43.0);
    vTwinkle = twinkle * (1.0 + isSpark * (uTreble * 1.4 + uBeat * 0.8)) * uGlow;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float sizeScale = 1.0 + isSpark * (uTreble * 0.45 + uBeat * 0.25);
    gl_PointSize = aSize * sizeScale * (260.0 / max(1.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vSoftness;
  varying float vTwinkle;
  uniform float uParticleBrightness;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;

    // Soft bokeh vs sharp micro-spark (restrained alpha to preserve black background)
    float sharp = exp(-d * d * 16.0);
    float bokeh = pow(1.0 - d * d, 2.0) * 0.22;
    float alpha = mix(sharp, bokeh, vSoftness);

    vec3 col = vColor * alpha * vTwinkle * uParticleBrightness;
    gl_FragColor = vec4(col, alpha);
  }
`;

export class Vortex3DScene implements VisualSceneInstance {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;

  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;

  private nebulaPlane: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private ribbons: RibbonLayer[] = [];
  private particles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;

  private particleMeta: Float32Array | null = null; // [baseX, baseY, baseZ, phase, streamIdx, mode(0=vortex,1=stream)]
  private particleVortex: Float32Array | null = null; // [radius, angle, zOffset, speed]

  private rafId = 0;
  private clock = new THREE.Clock();
  private elapsed = 0;

  // Audio state
  private targetBass = 0;
  private targetMid = 0;
  private targetTreble = 0;
  private targetRms = 0;
  private beatImpulse = 0;
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothTreble = 0;
  private smoothRms = 0;
  private latestBins: number[] = new Array(64).fill(0);
  private smoothBins = new Float32Array(64);

  // Scene params
  private intensity = 1.0;
  private filamentGlow = 1.0;
  private swirlSpeed = 0.7;
  private ribbonWidth = 0.08;
  private nebulaOpacity = 0.35;
  private coreGlow = 0.42;
  private particleBrightness = 0.7;
  private bloomStrength = 0.45;
  private bloomThreshold = 0.62;
  private exposure = 0.92;
  private paletteMode = 'onda';

  private targetPalette: VortexPalette = {
    hot: new THREE.Color('#fff0f6'),
    crimson: new THREE.Color('#ff1f5a'),
    pink: new THREE.Color('#ff3d8b'),
    magenta: new THREE.Color('#d816b8'),
  };

  private currentPalette: VortexPalette = {
    hot: new THREE.Color('#fff0f6'),
    crimson: new THREE.Color('#ff1f5a'),
    pink: new THREE.Color('#ff3d8b'),
    magenta: new THREE.Color('#d816b8'),
  };

  private readonly tmpColor = new THREE.Color();

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    this.container = container;
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#08060c');

    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 200);
    this.camera.position.set(0, 0.4, 34);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    container.appendChild(this.renderer.domElement);

    // HDR EffectComposer with HalfFloatType render target + UnrealBloomPass
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    const renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.45,
      0.40,
      0.62,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.buildNebula();
    this.buildRibbons();
    this.buildParticles();

    this.onStateChange(initialState);
    this.clock.start();
    this.animate();
  }

  onStateChange(state: PlayerSnapshot): void {
    const params = state.scene.params;
    if (typeof params.intensity === 'number') {
      this.intensity = Math.max(0.3, Math.min(1.8, params.intensity));
    }
    if (typeof params.filamentGlow === 'number') {
      this.filamentGlow = Math.max(0.4, Math.min(1.6, params.filamentGlow));
    }
    if (typeof params.swirlSpeed === 'number') {
      this.swirlSpeed = Math.max(0, Math.min(2.0, params.swirlSpeed));
    }
    if (typeof params.ribbonWidth === 'number') {
      this.ribbonWidth = Math.max(0.02, Math.min(0.25, params.ribbonWidth));
    }
    if (typeof params.nebulaOpacity === 'number') {
      this.nebulaOpacity = Math.max(0, Math.min(1.2, params.nebulaOpacity));
    }
    if (typeof params.coreGlow === 'number') {
      this.coreGlow = Math.max(0, Math.min(1.5, params.coreGlow));
    }
    if (typeof params.particleBrightness === 'number') {
      this.particleBrightness = Math.max(0.1, Math.min(2.0, params.particleBrightness));
    }
    if (typeof params.bloomStrength === 'number') {
      this.bloomStrength = Math.max(0, Math.min(1.5, params.bloomStrength));
    }
    if (typeof params.bloomThreshold === 'number') {
      this.bloomThreshold = Math.max(0.1, Math.min(0.95, params.bloomThreshold));
    }
    if (typeof params.exposure === 'number') {
      this.exposure = Math.max(0.4, Math.min(1.6, params.exposure));
    }
    if (typeof params.paletteMode === 'string') {
      this.paletteMode = params.paletteMode;
    }

    this.updateTargetPalette(state);
  }

  onAudioFrame(frame: AudioFrame): void {
    this.targetBass = frame.bass;
    this.targetMid = frame.mid;
    this.targetTreble = frame.treble;
    this.targetRms = frame.rms;
    if (frame.isBeat) {
      this.beatImpulse = 1.0;
    }
    if (frame.bins.length > 0) {
      this.latestBins = frame.bins;
    }
  }

  onResize(width: number, height: number): void {
    if (!this.renderer || !this.camera || width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer?.setSize(width, height);
    this.bloomPass?.resolution.set(width, height);
  }

  destroy(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }

    if (this.nebulaPlane) {
      this.nebulaPlane.geometry.dispose();
      this.nebulaPlane.material.dispose();
      this.nebulaPlane = null;
    }

    for (const r of this.ribbons) {
      r.mesh.geometry.dispose();
      r.mesh.material.dispose();
    }
    this.ribbons = [];

    if (this.particles) {
      this.particles.geometry.dispose();
      this.particles.material.dispose();
      this.particles = null;
    }

    this.bloomPass?.dispose();
    this.outputPass?.dispose();
    this.composer?.dispose();
    this.renderTarget?.dispose();

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
    }

    this.bloomPass = null;
    this.outputPass = null;
    this.composer = null;
    this.renderTarget = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.container = null;
  }

  private updateTargetPalette(state: PlayerSnapshot): void {
    const palette = state.track?.palette;
    if (this.paletteMode === 'palette' && palette) {
      this.targetPalette.hot.set('#fff0f6');
      this.targetPalette.crimson.set(palette.vibrant || '#ff1f5a');
      this.targetPalette.pink.set(palette.dominant || '#ff3d8b');
      this.targetPalette.magenta.set(palette.muted || '#d816b8');
      return;
    }

    if (this.paletteMode === 'crimson') {
      this.targetPalette.hot.set('#ffe6ee');
      this.targetPalette.crimson.set('#ff1444');
      this.targetPalette.pink.set('#ff4778');
      this.targetPalette.magenta.set('#b80c4a');
      return;
    }

    this.targetPalette.hot.set('#fff0f6');
    this.targetPalette.crimson.set('#ff1f5a');
    this.targetPalette.pink.set('#ff3d8b');
    this.targetPalette.magenta.set('#d816b8');
  }

  private buildNebula(): void {
    if (!this.scene) return;
    const geo = new THREE.PlaneGeometry(66, 40, 1, 1);
    const mat = new THREE.ShaderMaterial({
      vertexShader: NEBULA_VERT,
      fragmentShader: NEBULA_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uBass: { value: 0 },
        uMid: { value: 0 },
        uTreble: { value: 0 },
        uBeat: { value: 0 },
        uIntensity: { value: 1 },
        uGlow: { value: 1 },
        uNebulaOpacity: { value: 0.35 },
        uCoreGlow: { value: 0.42 },
        uHot: { value: this.currentPalette.hot },
        uCrimson: { value: this.currentPalette.crimson },
        uPink: { value: this.currentPalette.pink },
        uMagenta: { value: this.currentPalette.magenta },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.nebulaPlane = new THREE.Mesh(geo, mat);
    this.nebulaPlane.position.set(0, 0, -3.5);
    this.scene.add(this.nebulaPlane);
  }

  private buildRibbons(): void {
    if (!this.scene) return;

    for (let i = 0; i < RIBBON_COUNT; i++) {
      const t = i / (RIBBON_COUNT - 1);
      const centered = t - 0.5;
      const vertCount = RIBBON_SEGMENTS * 2;

      const positions = new Float32Array(vertCount * 3);
      const uvs = new Float32Array(vertCount * 2);
      const energies = new Float32Array(vertCount);
      const mixes = new Float32Array(vertCount);
      const indices: number[] = [];

      for (let s = 0; s < RIBBON_SEGMENTS; s++) {
        const u = s / (RIBBON_SEGMENTS - 1);
        const v0 = s * 2;
        const v1 = s * 2 + 1;

        uvs[v0 * 2] = u;
        uvs[v0 * 2 + 1] = 0;
        uvs[v1 * 2] = u;
        uvs[v1 * 2 + 1] = 1;

        mixes[v0] = t;
        mixes[v1] = t;

        if (s < RIBBON_SEGMENTS - 1) {
          const a = v0;
          const b = v1;
          const c = v0 + 2;
          const d = v1 + 2;
          indices.push(a, b, c, b, d, c);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('aEnergy', new THREE.BufferAttribute(energies, 1));
      geo.setAttribute('aMix', new THREE.BufferAttribute(mixes, 1));
      geo.setIndex(indices);

      const mat = new THREE.ShaderMaterial({
        vertexShader: RIBBON_VERT,
        fragmentShader: RIBBON_FRAG,
        uniforms: {
          uGlow: { value: 1 },
          uBass: { value: 0 },
          uTreble: { value: 0 },
          uHot: { value: this.currentPalette.hot },
          uCrimson: { value: this.currentPalette.crimson },
          uPink: { value: this.currentPalette.pink },
          uMagenta: { value: this.currentPalette.magenta },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(geo, mat);
      this.scene.add(mesh);

      this.ribbons.push({
        mesh,
        centerline: new Float32Array(RIBBON_SEGMENTS * 3),
        energies: new Float32Array(RIBBON_SEGMENTS),
        baseY: centered * 4.4,
        baseZ: Math.sin(i * 1.45) * 2.2,
        phase: i * 0.72,
        freq: 0.21 + (i % 4) * 0.055,
        ampScale: 0.72 + (1 - Math.abs(centered) * 1.35) * 0.65,
        width: 0.055 + (1 - Math.abs(centered) * 1.2) * 0.055,
        twistSign: i % 2 === 0 ? 1 : -1,
        colorMix: t,
      });
    }
  }

  private buildParticles(): void {
    if (!this.scene) return;

    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(PARTICLE_COUNT * 3);
    const colors = new Float32Array(PARTICLE_COUNT * 3);
    const sizes = new Float32Array(PARTICLE_COUNT);
    const softness = new Float32Array(PARTICLE_COUNT);
    const seeds = new Float32Array(PARTICLE_COUNT);

    this.particleMeta = new Float32Array(PARTICLE_COUNT * 6);
    this.particleVortex = new Float32Array(PARTICLE_COUNT * 4);

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const isVortex = i < PARTICLE_COUNT * 0.45;
      const isSpark = Math.random() < 0.32;
      seeds[i] = Math.random();
      softness[i] = isSpark ? 0.08 + Math.random() * 0.16 : 0.65 + Math.random() * 0.35;
      sizes[i] = isSpark ? 0.28 + Math.random() * 0.42 : 0.55 + Math.random() * 0.85;

      const m6 = i * 6;
      const v4 = i * 4;

      if (isVortex) {
        // Clustered along 3 logarithmic spiral arms
        const arm = i % 3;
        const u = Math.random();
        const radius = 0.5 + Math.pow(u, 1.45) * 14.5;
        const clump = (Math.random() + Math.random() - 1) * 0.75;
        const angle = (arm * Math.PI * 2) / 3 + radius * 0.44 + clump;
        const zOffset = (Math.random() - 0.5) * (2.2 + radius * 0.18);

        this.particleVortex[v4] = radius;
        this.particleVortex[v4 + 1] = angle;
        this.particleVortex[v4 + 2] = zOffset;
        this.particleVortex[v4 + 3] = 0.55 + Math.random() * 0.9;
        this.particleMeta[m6 + 5] = 0;
      } else {
        // Clustered organically along the horizontal wave streams
        const streamIdx = i % RIBBON_COUNT;
        const x = (Math.random() - 0.5) * 66;
        const spread = (Math.random() + Math.random() + Math.random() - 1.5) * 2.6;
        const y = ((streamIdx / (RIBBON_COUNT - 1)) - 0.5) * 4.4 + spread;
        const z = (Math.random() - 0.5) * 6.5;

        this.particleMeta[m6] = x;
        this.particleMeta[m6 + 1] = y;
        this.particleMeta[m6 + 2] = z;
        this.particleMeta[m6 + 3] = Math.random() * Math.PI * 2;
        this.particleMeta[m6 + 4] = streamIdx;
        this.particleMeta[m6 + 5] = 1;
      }
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aSoftness', new THREE.BufferAttribute(softness, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uTreble: { value: 0 },
        uBeat: { value: 0 },
        uGlow: { value: 1 },
        uParticleBrightness: { value: 0.7 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.particles = new THREE.Points(geo, mat);
    this.scene.add(this.particles);
  }

  private sampleBin(norm: number): number {
    const idx = Math.min(63, Math.max(0, Math.floor(norm * 63)));
    return this.smoothBins[idx];
  }

  private updateScene(dt: number): void {
    const lerpRate = Math.min(1, dt * 10);
    this.smoothBass += (this.targetBass - this.smoothBass) * lerpRate;
    this.smoothMid += (this.targetMid - this.smoothMid) * lerpRate;
    this.smoothTreble += (this.targetTreble - this.smoothTreble) * lerpRate;
    this.smoothRms += (this.targetRms - this.smoothRms) * lerpRate;
    this.beatImpulse = Math.max(0, this.beatImpulse - dt * 2.8);

    const binCount = Math.min(64, this.latestBins.length);
    for (let i = 0; i < binCount; i++) {
      this.smoothBins[i] += (this.latestBins[i] - this.smoothBins[i]) * Math.min(1, dt * 14);
    }

    const colorLerp = Math.min(1, dt * 4);
    this.currentPalette.hot.lerp(this.targetPalette.hot, colorLerp);
    this.currentPalette.crimson.lerp(this.targetPalette.crimson, colorLerp);
    this.currentPalette.pink.lerp(this.targetPalette.pink, colorLerp);
    this.currentPalette.magenta.lerp(this.targetPalette.magenta, colorLerp);

    const speed = 0.4 + this.swirlSpeed * 0.85;
    this.elapsed += dt * speed;
    const t = this.elapsed;

    if (this.renderer) {
      this.renderer.toneMappingExposure = this.exposure;
    }

    // Update BloomPass subtly with beat/glow
    if (this.bloomPass) {
      this.bloomPass.strength = (this.bloomStrength + this.smoothBass * 0.12 + this.beatImpulse * 0.1) * this.filamentGlow;
      this.bloomPass.threshold = this.bloomThreshold;
    }

    // Update volumetric FBM nebula plane
    if (this.nebulaPlane) {
      const u = this.nebulaPlane.material.uniforms;
      u.uTime.value = t;
      u.uBass.value = this.smoothBass;
      u.uMid.value = this.smoothMid;
      u.uTreble.value = this.smoothTreble;
      u.uBeat.value = this.beatImpulse;
      u.uIntensity.value = this.intensity;
      u.uGlow.value = this.filamentGlow;
      u.uNebulaOpacity.value = this.nebulaOpacity;
      u.uCoreGlow.value = this.coreGlow;
    }

    // Update 3D volumetric wave ribbon meshes
    const halfSpan = 35;
    for (let rIdx = 0; rIdx < this.ribbons.length; rIdx++) {
      const r = this.ribbons[rIdx];
      const u = r.mesh.material.uniforms;
      u.uGlow.value = this.filamentGlow;
      u.uBass.value = this.smoothBass;
      u.uTreble.value = this.smoothTreble;

      const cl = r.centerline;
      for (let s = 0; s < RIBBON_SEGMENTS; s++) {
        const norm = s / (RIBBON_SEGMENTS - 1);
        const xBase = (norm - 0.5) * halfSpan * 2;
        const centerProx = Math.exp(-(xBase * xBase) / 92);
        const binVal = this.sampleBin(Math.abs(norm - 0.5) * 2);

        const audioAmp =
          (0.65 + binVal * 3.9 + this.smoothBass * 1.9 * centerProx + this.smoothMid * 1.25) *
          this.intensity *
          r.ampScale;

        const wave1 = Math.sin(xBase * r.freq - t * 2.1 + r.phase) * audioAmp;
        const wave2 =
          Math.cos(xBase * (r.freq * 1.85) + t * 1.4 + r.phase * 1.7) *
          (0.45 + this.smoothTreble * 1.65) *
          this.intensity;

        const twistAngle =
          centerProx * (2.75 + this.smoothBass * 1.45 + Math.sin(t * 0.9) * 0.35) * r.twistSign;
        const rawY = r.baseY * (1 - centerProx * 0.55) + wave1 + wave2;
        const rawZ = r.baseZ + Math.cos(xBase * 0.18 + t * 1.3 + r.phase) * (1.2 + binVal * 2.1);

        const cosA = Math.cos(twistAngle);
        const sinA = Math.sin(twistAngle);

        const p3 = s * 3;
        cl[p3] = xBase + Math.sin(twistAngle) * 1.35 * centerProx;
        cl[p3 + 1] = rawY * cosA - rawZ * sinA * 0.55;
        cl[p3 + 2] = rawY * sinA * 0.65 + rawZ * cosA;
        r.energies[s] = Math.min(1.5, binVal * 1.2 + centerProx * this.smoothBass * 0.6);
      }

      // Extrude ribbon triangle-strip perpendicular to tangent in XY view plane
      const posAttr = r.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const energyAttr = r.mesh.geometry.getAttribute('aEnergy') as THREE.BufferAttribute;
      const posArr = posAttr.array as Float32Array;
      const energyArr = energyAttr.array as Float32Array;

      for (let s = 0; s < RIBBON_SEGMENTS; s++) {
        const sPrev = Math.max(0, s - 1) * 3;
        const sNext = Math.min(RIBBON_SEGMENTS - 1, s + 1) * 3;
        const p3 = s * 3;

        const tx = cl[sNext] - cl[sPrev];
        const ty = cl[sNext + 1] - cl[sPrev + 1];
        const len = Math.hypot(tx, ty) || 1;
        const nx = -ty / len;
        const ny = tx / len;

        const norm = s / (RIBBON_SEGMENTS - 1);
        const taper = 0.65 + 0.55 * Math.sin(norm * Math.PI);
        const ribbonScale = this.ribbonWidth / 0.08;
        const halfW = r.width * ribbonScale * taper * (1 + r.energies[s] * 0.45);

        const v0 = s * 2;
        const v1 = s * 2 + 1;

        posArr[v0 * 3] = cl[p3] - nx * halfW;
        posArr[v0 * 3 + 1] = cl[p3 + 1] - ny * halfW;
        posArr[v0 * 3 + 2] = cl[p3 + 2];

        posArr[v1 * 3] = cl[p3] + nx * halfW;
        posArr[v1 * 3 + 1] = cl[p3 + 1] + ny * halfW;
        posArr[v1 * 3 + 2] = cl[p3 + 2];

        energyArr[v0] = r.energies[s];
        energyArr[v1] = r.energies[s];
      }

      posAttr.needsUpdate = true;
      energyAttr.needsUpdate = true;
    }

    // Update multi-scale cosmic particles
    if (this.particles && this.particleMeta && this.particleVortex) {
      const u = this.particles.material.uniforms;
      u.uTime.value = t;
      u.uTreble.value = this.smoothTreble;
      u.uBeat.value = this.beatImpulse;
      u.uGlow.value = this.filamentGlow;
      u.uParticleBrightness.value = this.particleBrightness;

      const posAttr = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.particles.geometry.getAttribute('aColor') as THREE.BufferAttribute;
      const posArr = posAttr.array as Float32Array;
      const colArr = colAttr.array as Float32Array;

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const p3 = i * 3;
        const m6 = i * 6;
        const mode = this.particleMeta[m6 + 5];

        if (mode < 0.5) {
          // Spiral vortex arm particle
          const v4 = i * 4;
          const baseR = this.particleVortex[v4];
          const baseA = this.particleVortex[v4 + 1];
          const baseZ = this.particleVortex[v4 + 2];
          const spd = this.particleVortex[v4 + 3];

          const r = baseR * (1 + this.smoothBass * 0.24 * this.intensity);
          const angle = baseA - t * (2.7 / (baseR + 1.2)) * spd;

          posArr[p3] = Math.cos(angle) * r;
          posArr[p3 + 1] = Math.sin(angle) * r * 0.76;
          posArr[p3 + 2] = baseZ + Math.cos(angle * 2 + t) * (0.45 + this.smoothMid * 0.85);

          const coreFactor = Math.max(0, 1 - baseR / 10.5);
          this.tmpColor
            .copy(this.currentPalette.magenta)
            .lerp(this.currentPalette.crimson, 0.55)
            .lerp(this.currentPalette.hot, coreFactor * 0.85);
        } else {
          // Horizontal wave stream dust & sparks
          const bx = this.particleMeta[m6];
          const by = this.particleMeta[m6 + 1];
          const bz = this.particleMeta[m6 + 2];
          const phase = this.particleMeta[m6 + 3];

          const driftX = ((bx + t * 1.6 + 33) % 66) - 33;
          const centerProx = Math.exp(-(driftX * driftX) / 100);
          const binVal = this.sampleBin(Math.abs(driftX) / 33);

          const waveOffset =
            Math.sin(driftX * 0.24 - t * 1.7 + phase) *
            (0.95 + binVal * 2.5 + this.smoothMid * 1.3) *
            this.intensity;

          posArr[p3] = driftX + Math.sin(t + phase) * centerProx * 1.2;
          posArr[p3 + 1] = by * (1 + this.smoothBass * 0.25) + waveOffset;
          posArr[p3 + 2] = bz + Math.cos(driftX * 0.2 + t + phase) * (0.8 + this.smoothTreble * 1.4);

          this.tmpColor
            .copy(this.currentPalette.crimson)
            .lerp(this.currentPalette.magenta, (i % 7) / 6)
            .lerp(this.currentPalette.pink, binVal * 0.65)
            .lerp(this.currentPalette.hot, centerProx * 0.55);
        }

        colArr[p3] = this.tmpColor.r;
        colArr[p3 + 1] = this.tmpColor.g;
        colArr[p3 + 2] = this.tmpColor.b;
      }

      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    }

    // Subtle 3D camera breathing / orbital sway
    if (this.camera) {
      this.camera.position.x = Math.sin(t * 0.22) * 2.2;
      this.camera.position.y = 0.4 + Math.cos(t * 0.17) * 1.1;
      this.camera.position.z = 34 - this.smoothBass * 1.9 * this.intensity;
      this.camera.lookAt(0, 0, 0);
    }
  }

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.updateScene(dt);
    if (this.composer) {
      this.composer.render();
    } else if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  };
}
