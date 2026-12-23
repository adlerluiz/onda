import type {
  AudioFrame,
  PlayerSnapshot,
  VisualSceneInstance,
} from '@music-visualizer/protocol';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string, fallback: Rgb): Rgb {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  } else if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  return fallback;
}

function lerpRgb(current: Rgb, target: Rgb, t: number): void {
  current.r += (target.r - current.r) * t;
  current.g += (target.g - current.g) * t;
  current.b += (target.b - current.b) * t;
}

function rgba(c: Rgb, a: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${a})`;
}

const MAX_BANDS = 96;
const FREQ_LABELS = ['32 Hz', '64 Hz', '125 Hz', '250 Hz', '500 Hz', '1 kHz', '2 kHz', '4 kHz', '8 kHz', '16 kHz'];

export class SpectrometerScene implements VisualSceneInstance {
  private container: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private rafId = 0;
  private lastTime = 0;

  // Audio state
  private rawBins: number[] = new Array(64).fill(0);
  private smoothBars = new Float32Array(MAX_BANDS);
  private peakBars = new Float32Array(MAX_BANDS);
  private peakHoldTimers = new Float32Array(MAX_BANDS);
  private smoothBass = 0;
  private targetBass = 0;
  private beatImpulse = 0;

  // Params
  private barCount = 64;
  private showPeaks = true;
  private mirrorFloor = true;

  // Palette
  private targetVibrant: Rgb = { r: 124, g: 92, b: 255 };
  private targetDominant: Rgb = { r: 255, g: 77, b: 148 };
  private targetMuted: Rgb = { r: 30, g: 38, b: 68 };
  private currentVibrant: Rgb = { r: 124, g: 92, b: 255 };
  private currentDominant: Rgb = { r: 255, g: 77, b: 148 };
  private currentMuted: Rgb = { r: 30, g: 38, b: 68 };

  // Track HUD
  private trackTitle = '';
  private trackArtist = '';

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    this.container = container;
    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    container.appendChild(canvas);

    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onResize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight,
    );
    this.onStateChange(initialState);

    this.lastTime = performance.now();
    this.animate(this.lastTime);
  }

  onStateChange(state: PlayerSnapshot): void {
    const params = state.scene.params;
    if (typeof params.barCount === 'number') {
      this.barCount = Math.max(24, Math.min(MAX_BANDS, Math.round(params.barCount)));
    }
    if (typeof params.showPeaks === 'boolean') {
      this.showPeaks = params.showPeaks;
    }
    if (typeof params.mirrorFloor === 'boolean') {
      this.mirrorFloor = params.mirrorFloor;
    }

    const track = state.track;
    this.trackTitle = track?.title ?? '';
    this.trackArtist = track?.artist ?? '';

    if (track?.palette) {
      this.targetVibrant = hexToRgb(track.palette.vibrant, this.targetVibrant);
      this.targetDominant = hexToRgb(track.palette.dominant, this.targetDominant);
      this.targetMuted = hexToRgb(track.palette.muted, this.targetMuted);
    }
  }

  onAudioFrame(frame: AudioFrame): void {
    this.targetBass = frame.bass;
    if (frame.isBeat) {
      this.beatImpulse = 1.0;
    }
    if (frame.bins.length > 0) {
      this.rawBins = frame.bins;
    }
  }

  onResize(width: number, height: number): void {
    if (!this.canvas || width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
  }

  destroy(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
    }
    this.ctx = null;
    this.container = null;
  }

  private sampleBin(normIndex: number): number {
    const len = this.rawBins.length;
    if (len === 0) return 0;
    const pos = normIndex * (len - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(len - 1, i0 + 1);
    const frac = pos - i0;
    return (this.rawBins[i0] ?? 0) * (1 - frac) + (this.rawBins[i1] ?? 0) * frac;
  }

  private animate = (now: number): void => {
    this.rafId = requestAnimationFrame(this.animate);
    if (!this.canvas || !this.ctx) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.smoothBass += (this.targetBass - this.smoothBass) * 0.22;
    this.beatImpulse *= 0.88;

    const colorLerp = Math.min(1, dt * 4);
    lerpRgb(this.currentVibrant, this.targetVibrant, colorLerp);
    lerpRgb(this.currentDominant, this.targetDominant, colorLerp);
    lerpRgb(this.currentMuted, this.targetMuted, colorLerp);

    // Update smoothed bars & peak hold
    const count = this.barCount;
    for (let i = 0; i < count; i++) {
      const norm = count > 1 ? i / (count - 1) : 0;
      const target = Math.min(1, this.sampleBin(norm));
      const cur = this.smoothBars[i];
      const speed = target > cur ? 0.42 : 0.16;
      const next = cur + (target - cur) * speed;
      this.smoothBars[i] = next;

      if (next >= this.peakBars[i]) {
        this.peakBars[i] = next;
        this.peakHoldTimers[i] = 0.35;
      } else if (this.peakHoldTimers[i] > 0) {
        this.peakHoldTimers[i] -= dt;
      } else {
        this.peakBars[i] = Math.max(next, this.peakBars[i] - dt * 0.65);
      }
    }

    // Background
    ctx.clearRect(0, 0, w, h);
    const bgGrad = ctx.createRadialGradient(
      w * 0.5,
      h * 0.55,
      w * 0.05,
      w * 0.5,
      h * 0.55,
      Math.max(w, h) * 0.78,
    );
    bgGrad.addColorStop(0, rgba(this.currentMuted, 0.32 + this.smoothBass * 0.14));
    bgGrad.addColorStop(0.55, '#070910');
    bgGrad.addColorStop(1, '#030408');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Layout
    const padX = Math.max(48 * dpr, w * 0.06);
    const plotW = w - padX * 2;
    const baselineY = this.mirrorFloor ? h * 0.64 : h * 0.8;
    const maxBarH = this.mirrorFloor ? h * 0.42 : h * 0.56;
    const reflectH = maxBarH * 0.34;

    // Subtle dB & frequency grid
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = Math.max(1, dpr);
    const hLines = 4;
    for (let g = 1; g <= hLines; g++) {
      const y = baselineY - (maxBarH * g) / hLines;
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(padX + plotW, y);
      ctx.stroke();
    }

    // Baseline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.moveTo(padX, baselineY);
    ctx.lineTo(padX + plotW, baselineY);
    ctx.stroke();

    // Frequency axis labels
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.font = `${Math.round(11 * dpr)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    for (let l = 0; l < FREQ_LABELS.length; l++) {
      const lx = padX + (plotW * l) / (FREQ_LABELS.length - 1);
      ctx.fillText(FREQ_LABELS[l], lx, baselineY + (this.mirrorFloor ? reflectH + 22 * dpr : 22 * dpr));
    }
    ctx.restore();

    // Bars + reflection + peak caps
    const step = plotW / count;
    const barW = Math.max(2 * dpr, step * 0.68);
    const barOffset = (step - barW) * 0.5;

    const mainGrad = ctx.createLinearGradient(0, baselineY - maxBarH, 0, baselineY);
    mainGrad.addColorStop(0, '#ffffff');
    mainGrad.addColorStop(0.2, rgba(this.currentVibrant, 0.98));
    mainGrad.addColorStop(0.65, rgba(this.currentDominant, 0.86));
    mainGrad.addColorStop(1, rgba(this.currentMuted, 0.65));

    const reflectGrad = ctx.createLinearGradient(0, baselineY, 0, baselineY + reflectH);
    reflectGrad.addColorStop(0, rgba(this.currentDominant, 0.32));
    reflectGrad.addColorStop(1, rgba(this.currentMuted, 0));

    for (let i = 0; i < count; i++) {
      const val = this.smoothBars[i];
      const barH = Math.max(2 * dpr, val * maxBarH);
      const x = padX + i * step + barOffset;

      ctx.fillStyle = mainGrad;
      ctx.beginPath();
      ctx.roundRect(x, baselineY - barH, barW, barH, [3 * dpr, 3 * dpr, 0, 0]);
      ctx.fill();

      if (this.mirrorFloor) {
        const rH = Math.max(1 * dpr, val * reflectH);
        ctx.fillStyle = reflectGrad;
        ctx.fillRect(x, baselineY + 1 * dpr, barW, rH);
      }

      if (this.showPeaks) {
        const peakY = baselineY - Math.max(3 * dpr, this.peakBars[i] * maxBarH) - 4 * dpr;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(x, peakY, barW, Math.max(1.5 * dpr, 2 * dpr));
      }
    }

    // Smooth spectral contour curve on top
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const x = padX + i * step + step * 0.5;
      const y = baselineY - this.smoothBars[i] * maxBarH;
      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        const prevX = padX + (i - 1) * step + step * 0.5;
        const prevY = baselineY - this.smoothBars[i - 1] * maxBarH;
        const midX = (prevX + x) * 0.5;
        ctx.quadraticCurveTo(prevX, prevY, midX, (prevY + y) * 0.5);
      }
    }
    ctx.strokeStyle = rgba(this.currentVibrant, 0.55 + this.beatImpulse * 0.25);
    ctx.lineWidth = Math.max(1.5, 2 * dpr);
    ctx.shadowColor = rgba(this.currentVibrant, 0.7);
    ctx.shadowBlur = 12 * dpr;
    ctx.stroke();
    ctx.restore();

    // Subtle track title HUD at top-left
    if (this.trackTitle) {
      ctx.save();
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.font = `600 ${Math.round(18 * dpr)}px Inter, system-ui, sans-serif`;
      ctx.fillText(this.trackTitle, padX, 76 * dpr);
      if (this.trackArtist) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
        ctx.font = `400 ${Math.round(13 * dpr)}px Inter, system-ui, sans-serif`;
        ctx.fillText(this.trackArtist, padX, 98 * dpr);
      }
      ctx.restore();
    }
  };
}
