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

const MAX_STARS = 18000;
const BG_STARS = 3000;

interface PaletteSet {
  hot: THREE.Color;
  core: THREE.Color;
  rim: THREE.Color;
  accent: THREE.Color;
  outerTint: THREE.Color;
}

function gaussianRand(): number {
  return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
}

const DISK_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DISK_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uBass;
  uniform float uMid;
  uniform float uTreble;
  uniform float uBeat;
  uniform float uArmTightness;
  uniform float uBulgeGlow;
  uniform float uDiskOpacity;
  uniform float uArmContrast;
  uniform vec3 uHot;
  uniform vec3 uCore;
  uniform vec3 uRim;
  uniform vec3 uAccent;
  uniform vec3 uOuterTint;

  varying vec2 vUv;

  float hash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += amp * noise(p);
      p = rot * p * 2.06 + vec2(11.3, 5.7);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r > 1.0) discard;

    float angle = atan(p.y, p.x);

    // Logarithmic spiral coordinates (2 major + 2 secondary arms)
    float logR = log(r + 0.08);
    float armCoord2 = angle * 2.0 + logR * uArmTightness - uTime * 0.24;
    float armCoord4 = angle * 4.0 + logR * (uArmTightness * 1.53) - uTime * 0.21;

    vec2 warpIn = vec2(cos(angle + logR * 2.3), sin(angle + logR * 2.3)) * (r * 3.6);
    vec2 q = vec2(
      fbm(warpIn + vec2(0.0, uTime * 0.04)),
      fbm(warpIn + vec2(4.1, 2.7 - uTime * 0.03))
    );
    float neb = fbm(warpIn + 1.9 * q);
    float fineDust = fbm(warpIn * 3.1 - 1.5 * q);
    float clumps = pow(fbm(warpIn * 4.5 + q), 1.6);

    float majorArms = pow(0.5 + 0.5 * cos(armCoord2 + (neb - 0.5) * 2.2), uArmContrast);
    float minorArms = pow(0.5 + 0.5 * cos(armCoord4 + (fineDust - 0.5) * 1.8), uArmContrast + 0.7) * 0.48;
    float spiral = clamp(majorArms + minorArms, 0.0, 1.0);

    // Deep dark interstellar dust lanes between arms
    float dustRift = smoothstep(0.24, 0.68, fineDust) * (1.0 - majorArms * 0.78);
    float dustOcclusion = mix(1.0, 0.08, dustRift * smoothstep(0.04, 0.35, r));

    // Radial falloff & small crisp galactic bulge (no white blowout)
    float diskFade = smoothstep(1.0, 0.14, r) * exp(-r * 1.35);
    float bulge = exp(-r * r * (75.0 - uBass * 12.0 - uBeat * 8.0));
    float innerHalo = exp(-r * r * 18.0) * (0.28 + uBass * 0.18);

    // Rich crimson / rose / wine / outer blue-violet palette
    vec3 gasCol = mix(uAccent, uCore, spiral * 0.8 + clumps * 0.25);
    gasCol = mix(gasCol, uRim, pow(spiral, 1.8) * 0.55);
    gasCol = mix(gasCol, uOuterTint, smoothstep(0.45, 0.92, r) * 0.38);

    float armWave = 0.85 + 0.35 * sin(r * 15.0 - uTime * 3.5) * (uBass * 0.5 + uMid * 0.8 + uTreble * 0.4 + uBeat * 0.35);
    float gasIntensity = (spiral * 0.75 + clumps * 0.22) * diskFade * dustOcclusion * (0.72 + uMid * 0.42) * armWave * uDiskOpacity;

    vec3 col = gasCol * gasIntensity;
    col += mix(uAccent, uCore, 0.65) * innerHalo * uDiskOpacity;
    col += uHot * bulge * (uBulgeGlow + uBass * 0.25 + uBeat * 0.2);

    float edgeAlpha = smoothstep(1.0, 0.70, r);
    gl_FragColor = vec4(col * edgeAlpha, edgeAlpha);
  }
`;

const STAR_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aSoftness;
  attribute float aSeed;
  attribute vec3 aColor;

  uniform float uTime;
  uniform float uTreble;
  uniform float uBeat;

  varying vec3 vColor;
  varying float vSoftness;
  varying float vTwinkle;

  void main() {
    vColor = aColor;
    vSoftness = aSoftness;

    float isKnot = 1.0 - smoothstep(0.15, 0.50, aSoftness);
    float twinkle = 0.78 + 0.22 * sin(uTime * 3.4 + aSeed * 57.0);
    vTwinkle = twinkle * (1.0 + isKnot * (uTreble * 0.9 + uBeat * 0.5));

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float sizeBoost = 1.0 + isKnot * (uTreble * 0.3 + uBeat * 0.2);
    gl_PointSize = aSize * sizeBoost * (255.0 / max(1.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const STAR_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vSoftness;
  varying float vTwinkle;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    if (d > 1.0) discard;

    float sharp = exp(-d * d * 16.0);
    float bokeh = pow(1.0 - d * d, 2.1) * 0.52;
    float alpha = mix(sharp, bokeh, vSoftness);

    gl_FragColor = vec4(vColor * alpha * vTwinkle, alpha);
  }
`;

export class Galaxy3DScene implements VisualSceneInstance {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;

  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;

  private diskMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private galaxyPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private bgStarPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;

  private starRadialFactors: Float32Array | null = null;
  private starBasePos: Float32Array | null = null;
  private starUnitXZ: Float32Array | null = null;
  private starAngle: Float32Array | null = null;
  private starKnotFlag: Uint8Array | null = null;
  private starBinIdx: Uint8Array | null = null;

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
  private starDensity = 0.75;
  private reactToBass = true;
  private colorMode = 'palette';
  private rotationSpeed = 0.45;
  private armTightness = 3.4;
  private bulgeGlow = 0.68;
  private diskOpacity = 1.0;
  private armContrast = 2.85;
  private armMotion = 1.0;
  private starBrightness = 1.0;
  private bloomStrength = 0.48;
  private bloomThreshold = 0.58;
  private cameraDistance = 36;

  // Saturated crimson / rose / wine / outer blue-violet palette
  private targetPalette: PaletteSet = {
    hot: new THREE.Color('#ffd6e4'),
    core: new THREE.Color('#ff2b6d'),
    rim: new THREE.Color('#d81b60'),
    accent: new THREE.Color('#7a103b'),
    outerTint: new THREE.Color('#4f46e5'),
  };
  private currentPalette: PaletteSet = {
    hot: new THREE.Color('#ffd6e4'),
    core: new THREE.Color('#ff2b6d'),
    rim: new THREE.Color('#d81b60'),
    accent: new THREE.Color('#7a103b'),
    outerTint: new THREE.Color('#4f46e5'),
  };

  private readonly tmpColor = new THREE.Color();

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    this.container = container;
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#050408');

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 240);
    this.camera.position.set(0, 28.5, 36);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    container.appendChild(this.renderer.domElement);

    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    this.composer = new EffectComposer(this.renderer, this.renderTarget);
    const renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.48,
      0.42,
      0.58,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.buildGalacticDisk();
    this.buildSpiralStars();
    this.buildBackgroundStars();

    this.onStateChange(initialState);
    this.clock.start();
    this.animate();
  }

  onStateChange(state: PlayerSnapshot): void {
    const params = state.scene.params;
    if (typeof params.starDensity === 'number') {
      this.starDensity = Math.max(0.2, Math.min(1.0, params.starDensity));
      if (this.galaxyPoints) {
        this.galaxyPoints.geometry.setDrawRange(0, Math.floor(MAX_STARS * this.starDensity));
      }
    }
    if (typeof params.reactToBass === 'boolean') {
      this.reactToBass = params.reactToBass;
    }
    if (typeof params.colorMode === 'string') {
      this.colorMode = params.colorMode;
    }
    if (typeof params.rotationSpeed === 'number') {
      this.rotationSpeed = Math.max(0, Math.min(2.0, params.rotationSpeed));
    }
    if (typeof params.armTightness === 'number') {
      this.armTightness = Math.max(2.0, Math.min(5.0, params.armTightness));
    }
    if (typeof params.bulgeGlow === 'number') {
      this.bulgeGlow = Math.max(0.1, Math.min(1.8, params.bulgeGlow));
    }
    if (typeof params.diskOpacity === 'number') {
      this.diskOpacity = Math.max(0.1, Math.min(1.8, params.diskOpacity));
    }
    if (typeof params.armContrast === 'number') {
      this.armContrast = Math.max(1.0, Math.min(5.0, params.armContrast));
    }
    if (typeof params.armMotion === 'number') {
      this.armMotion = Math.max(0.0, Math.min(2.5, params.armMotion));
    }
    if (typeof params.starBrightness === 'number') {
      this.starBrightness = Math.max(0.2, Math.min(2.0, params.starBrightness));
    }
    if (typeof params.bloomStrength === 'number') {
      this.bloomStrength = Math.max(0.0, Math.min(1.5, params.bloomStrength));
    }
    if (typeof params.bloomThreshold === 'number') {
      this.bloomThreshold = Math.max(0.1, Math.min(0.95, params.bloomThreshold));
    }
    if (typeof params.cameraDistance === 'number') {
      this.cameraDistance = Math.max(18, Math.min(50, params.cameraDistance));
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

    if (this.diskMesh) {
      this.diskMesh.geometry.dispose();
      this.diskMesh.material.dispose();
      this.diskMesh = null;
    }
    if (this.galaxyPoints) {
      this.galaxyPoints.geometry.dispose();
      this.galaxyPoints.material.dispose();
      this.galaxyPoints = null;
    }
    if (this.bgStarPoints) {
      this.bgStarPoints.geometry.dispose();
      this.bgStarPoints.material.dispose();
      this.bgStarPoints = null;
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
    if (this.colorMode === 'cosmic') {
      this.targetPalette.hot.set('#e0e7ff');
      this.targetPalette.core.set('#7c5cff');
      this.targetPalette.rim.set('#e11d74');
      this.targetPalette.accent.set('#312e81');
      this.targetPalette.outerTint.set('#2563eb');
      return;
    }

    if (this.colorMode === 'solar') {
      this.targetPalette.hot.set('#ffedd5');
      this.targetPalette.core.set('#f43f5e');
      this.targetPalette.rim.set('#fb923c');
      this.targetPalette.accent.set('#881337');
      this.targetPalette.outerTint.set('#be185d');
      return;
    }

    // Keep rich saturated crimson/rose/wine tones even if cover palette is muted/neutral
    const palette = state.track?.palette;
    if (palette && state.track?.title) {
      this.targetPalette.hot.set('#ffd6e4');
      this.targetPalette.core.set(palette.vibrant || '#ff2b6d');
      this.targetPalette.rim.set(palette.dominant || '#d81b60');
      this.targetPalette.accent.set(palette.muted || '#7a103b');
      this.targetPalette.outerTint.set('#4f46e5');
      return;
    }

    this.targetPalette.hot.set('#ffd6e4');
    this.targetPalette.core.set('#ff2b6d');
    this.targetPalette.rim.set('#d81b60');
    this.targetPalette.accent.set('#7a103b');
    this.targetPalette.outerTint.set('#4f46e5');
  }

  private buildGalacticDisk(): void {
    if (!this.scene) return;
    const geo = new THREE.PlaneGeometry(72, 72, 1, 1);
    const mat = new THREE.ShaderMaterial({
      vertexShader: DISK_VERT,
      fragmentShader: DISK_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uBass: { value: 0 },
        uMid: { value: 0 },
        uTreble: { value: 0 },
        uBeat: { value: 0 },
        uArmTightness: { value: 3.4 },
        uBulgeGlow: { value: 0.68 },
        uDiskOpacity: { value: 1.0 },
        uArmContrast: { value: 2.85 },
        uHot: { value: this.currentPalette.hot },
        uCore: { value: this.currentPalette.core },
        uRim: { value: this.currentPalette.rim },
        uAccent: { value: this.currentPalette.accent },
        uOuterTint: { value: this.currentPalette.outerTint },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.diskMesh = new THREE.Mesh(geo, mat);
    this.diskMesh.rotation.x = -Math.PI * 0.5;
    this.scene.add(this.diskMesh);
  }

  private buildSpiralStars(): void {
    if (!this.scene) return;

    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(MAX_STARS * 3);
    const colors = new Float32Array(MAX_STARS * 3);
    const sizes = new Float32Array(MAX_STARS);
    const softness = new Float32Array(MAX_STARS);
    const seeds = new Float32Array(MAX_STARS);

    this.starRadialFactors = new Float32Array(MAX_STARS);
    this.starBasePos = new Float32Array(MAX_STARS * 3);
    this.starUnitXZ = new Float32Array(MAX_STARS * 2);
    this.starAngle = new Float32Array(MAX_STARS);
    this.starKnotFlag = new Uint8Array(MAX_STARS);
    this.starBinIdx = new Uint8Array(MAX_STARS);

    const maxRadius = 34;

    for (let i = 0; i < MAX_STARS; i++) {
      const p3 = i * 3;
      const u = Math.random();
      let x = 0;
      let y = 0;
      let z = 0;
      let radialNorm = 0;
      let isKnot = 0;

      if (u < 0.05) {
        // Small, restrained central bulge
        const r = Math.pow(Math.random(), 1.7) * 2.8;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        x = r * Math.sin(phi) * Math.cos(theta);
        y = r * Math.cos(phi) * 0.35;
        z = r * Math.sin(phi) * Math.sin(theta);
        radialNorm = r / maxRadius;
        sizes[i] = 0.25 + Math.random() * 0.45;
        softness[i] = 0.45 + Math.random() * 0.4;
      } else if (u < 0.92) {
        // Granular logarithmic spiral arms (2 major + 2 secondary) + bright star knots
        const isMajor = i % 3 !== 0;
        const armIdx = isMajor ? i % 2 : (i % 2) + 0.5;
        const r = 1.6 + Math.pow(Math.random(), 1.02) * (maxRadius - 1.6);
        radialNorm = r / maxRadius;

        const baseAngle = armIdx * Math.PI + Math.log(r * 0.28 + 0.15) * 3.0;
        const knotRoll = Math.random();
        isKnot = knotRoll < 0.055 ? 1 : 0;
        const armSpread = isMajor ? 0.36 : 0.28;
        const scatter = (isKnot ? 0.14 : armSpread) * gaussianRand() * (0.4 + radialNorm * 0.85);
        const theta = baseAngle + scatter;

        x = Math.cos(theta) * r;
        z = Math.sin(theta) * r;
        y = gaussianRand() * (0.45 + (1 - radialNorm) * 0.7);

        if (isKnot) {
          sizes[i] = 1.2 + Math.random() * 1.65;
          softness[i] = 0.06 + Math.random() * 0.14;
        } else {
          sizes[i] = 0.35 + Math.random() * 0.95;
          softness[i] = 0.3 + Math.random() * 0.55;
        }
      } else {
        // Outer halo & wispy edge grains
        const r = 8 + Math.random() * maxRadius;
        const theta = Math.random() * Math.PI * 2;
        x = Math.cos(theta) * r;
        z = Math.sin(theta) * r;
        y = gaussianRand() * 2.4;
        radialNorm = Math.min(1, r / maxRadius);
        sizes[i] = 0.28 + Math.random() * 0.65;
        softness[i] = 0.25 + Math.random() * 0.5;
      }

      positions[p3] = x;
      positions[p3 + 1] = y;
      positions[p3 + 2] = z;

      this.starBasePos[p3] = x;
      this.starBasePos[p3 + 1] = y;
      this.starBasePos[p3 + 2] = z;

      const xzLen = Math.hypot(x, z) || 1;
      this.starUnitXZ[i * 2] = x / xzLen;
      this.starUnitXZ[i * 2 + 1] = z / xzLen;
      this.starAngle[i] = Math.atan2(z, x);
      this.starRadialFactors[i] = radialNorm;
      this.starKnotFlag[i] = isKnot;
      this.starBinIdx[i] = Math.min(63, Math.floor(radialNorm * 63));

      seeds[i] = Math.random();
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aSoftness', new THREE.BufferAttribute(softness, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geo.setDrawRange(0, Math.floor(MAX_STARS * this.starDensity));

    const mat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uTreble: { value: 0 },
        uBeat: { value: 0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.galaxyPoints = new THREE.Points(geo, mat);
    this.scene.add(this.galaxyPoints);
  }

  private buildBackgroundStars(): void {
    if (!this.scene) return;

    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(BG_STARS * 3);
    const colors = new Float32Array(BG_STARS * 3);
    const sizes = new Float32Array(BG_STARS);
    const softness = new Float32Array(BG_STARS);
    const seeds = new Float32Array(BG_STARS);

    for (let i = 0; i < BG_STARS; i++) {
      const r = 55 + Math.random() * 85;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);

      const p3 = i * 3;
      positions[p3] = r * Math.sin(phi) * Math.cos(theta);
      positions[p3 + 1] = r * Math.cos(phi);
      positions[p3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const bright = 0.35 + Math.random() * 0.65;
      colors[p3] = bright;
      colors[p3 + 1] = bright * (0.85 + Math.random() * 0.15);
      colors[p3 + 2] = bright * (0.9 + Math.random() * 0.1);

      sizes[i] = 0.32 + Math.random() * 0.8;
      softness[i] = 0.22 + Math.random() * 0.35;
      seeds[i] = Math.random();
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aSoftness', new THREE.BufferAttribute(softness, 1));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    const mat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uTreble: { value: 0 },
        uBeat: { value: 0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.bgStarPoints = new THREE.Points(geo, mat);
    this.scene.add(this.bgStarPoints);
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
    this.currentPalette.core.lerp(this.targetPalette.core, colorLerp);
    this.currentPalette.rim.lerp(this.targetPalette.rim, colorLerp);
    this.currentPalette.accent.lerp(this.targetPalette.accent, colorLerp);
    this.currentPalette.outerTint.lerp(this.targetPalette.outerTint, colorLerp);

    const bassVal = this.reactToBass ? this.smoothBass : 0;
    const rotRate = 0.14 + this.rotationSpeed * 0.35 + this.smoothRms * 0.18;
    this.elapsed += dt * rotRate;
    const t = this.elapsed;

    if (this.bloomPass) {
      this.bloomPass.strength = this.bloomStrength + bassVal * 0.12 + this.beatImpulse * 0.1;
      this.bloomPass.threshold = this.bloomThreshold;
    }

    if (this.diskMesh) {
      const u = this.diskMesh.material.uniforms;
      u.uTime.value = t;
      u.uBass.value = bassVal;
      u.uMid.value = this.smoothMid;
      u.uTreble.value = this.smoothTreble;
      u.uBeat.value = this.beatImpulse;
      u.uArmTightness.value = this.armTightness;
      u.uBulgeGlow.value = this.bulgeGlow;
      u.uDiskOpacity.value = this.diskOpacity;
      u.uArmContrast.value = this.armContrast;
      this.diskMesh.rotation.z = -t * 0.12;
    }

    if (
      this.galaxyPoints &&
      this.starBasePos &&
      this.starUnitXZ &&
      this.starRadialFactors &&
      this.starAngle &&
      this.starKnotFlag &&
      this.starBinIdx
    ) {
      const u = this.galaxyPoints.material.uniforms;
      u.uTime.value = t;
      u.uTreble.value = this.smoothTreble;
      u.uBeat.value = this.beatImpulse;

      const posAttr = this.galaxyPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
      const colAttr = this.galaxyPoints.geometry.getAttribute('aColor') as THREE.BufferAttribute;
      const posArr = posAttr.array as Float32Array;
      const colArr = colAttr.array as Float32Array;

      const activeCount = Math.floor(MAX_STARS * this.starDensity);
      const rotOffset = t * 0.12;

      for (let i = 0; i < activeCount; i++) {
        const p3 = i * 3;
        const rNorm = this.starRadialFactors[i];
        const binEnergy = this.smoothBins[this.starBinIdx[i]];
        const isKnot = this.starKnotFlag[i] === 1;

        const bx = this.starBasePos[p3];
        const by = this.starBasePos[p3 + 1];
        const bz = this.starBasePos[p3 + 2];

        const radialPush =
          (bassVal * (0.7 + rNorm * 1.45) * 2.1 +
            binEnergy * 2.8 +
            this.beatImpulse * 1.15 * (0.35 + rNorm)) *
          (0.45 + rNorm * 0.75) *
          this.armMotion;
        const ux = this.starUnitXZ[i * 2];
        const uz = this.starUnitXZ[i * 2 + 1];

        const rx = bx + ux * radialPush;
        const rz = bz + uz * radialPush;

        const twistDelta = (this.armTightness - 3.4) * Math.log(rNorm * 34 * 0.28 + 0.15) * 0.45;
        const totalRot = rotOffset + twistDelta;
        const cosTotal = Math.cos(totalRot);
        const sinTotal = Math.sin(totalRot);

        const armWaveY =
          (Math.sin(rNorm * 13.0 - t * 3.6 + this.starAngle[i] * 2.0) *
            (0.4 + this.smoothMid * 2.2 + binEnergy * 2.9) +
            Math.cos(rNorm * 6.5 - t * 2.2) * (bassVal * 1.5 + this.beatImpulse * 1.0) * (0.3 + rNorm) +
            Math.sin(t * 9.0 + i * 0.7) * this.smoothTreble * 0.45 * (0.25 + rNorm)) *
          this.armMotion;

        posArr[p3] = rx * cosTotal - rz * sinTotal;
        posArr[p3 + 1] = by + armWaveY;
        posArr[p3 + 2] = rx * sinTotal + rz * cosTotal;

        // Saturated crimson/rose/wine grains + bright pink-white star knots
        const coreMix = Math.exp(-rNorm * rNorm * 28.0);
        this.tmpColor
          .copy(this.currentPalette.core)
          .lerp(this.currentPalette.rim, Math.min(1, rNorm * 1.15))
          .lerp(this.currentPalette.accent, Math.max(0, (rNorm - 0.3) * 0.65))
          .lerp(this.currentPalette.outerTint, Math.max(0, (rNorm - 0.62) * 0.9));

        if (isKnot) {
          this.tmpColor.lerp(this.currentPalette.hot, 0.72);
        } else {
          this.tmpColor.lerp(this.currentPalette.hot, coreMix * 0.35);
        }

        const intensity =
          (isKnot ? 1.15 + binEnergy * 0.95 + this.smoothTreble * 0.4 : 0.75 + binEnergy * 0.65) *
          this.starBrightness;
        colArr[p3] = this.tmpColor.r * intensity;
        colArr[p3 + 1] = this.tmpColor.g * intensity;
        colArr[p3 + 2] = this.tmpColor.b * intensity;
      }

      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
    }

    if (this.bgStarPoints) {
      this.bgStarPoints.material.uniforms.uTime.value = t;
      this.bgStarPoints.material.uniforms.uTreble.value = this.smoothTreble;
      this.bgStarPoints.material.uniforms.uBeat.value = this.beatImpulse;
    }

    if (this.camera) {
      this.camera.position.x = Math.sin(t * 0.18) * 3.5;
      this.camera.position.y = this.cameraDistance * 0.79 + Math.cos(t * 0.14) * 2.0;
      this.camera.position.z = this.cameraDistance - bassVal * 2.2;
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
