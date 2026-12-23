/**
 * Fundo interativo de onda visto de cima (simulação 2D de superfície líquida).
 * Ao passar o mouse sobre a tela, cria marolas e esteiras circulares vistas de cima.
 */
export class InteractiveWaveBackground {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private offscreen: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D | null;
  private imgData: ImageData | null = null;

  private container: HTMLElement;
  private rafId: number | null = null;
  private active = false;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private time = 0;

  // Grade 2D da simulação de onda vista de cima
  private cols = 144;
  private rows = 84;
  private bufA = new Float32Array(this.cols * this.rows);
  private bufB = new Float32Array(this.cols * this.rows);

  private pointerActive = false;
  private prevX = -1;
  private prevY = -1;
  private lastAmbientAt = 0;

  private readonly onResizeBound = () => this.resize();
  private readonly onPointerMoveBound = (e: PointerEvent) => this.handlePointerMove(e);
  private readonly onPointerLeaveBound = () => {
    this.pointerActive = false;
    this.prevX = -1;
    this.prevY = -1;
  };

  constructor(container: HTMLElement) {
    this.container = container;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ui-picker-wave-canvas';
    this.ctx = this.canvas.getContext('2d');

    this.offscreen = document.createElement('canvas');
    this.offscreen.width = this.cols;
    this.offscreen.height = this.rows;
    this.offCtx = this.offscreen.getContext('2d');
    if (this.offCtx) {
      this.imgData = this.offCtx.createImageData(this.cols, this.rows);
    }

    this.container.prepend(this.canvas);
    window.addEventListener('resize', this.onResizeBound);
    this.container.addEventListener('pointermove', this.onPointerMoveBound, { passive: true });
    this.container.addEventListener('pointerleave', this.onPointerLeaveBound, { passive: true });
    this.resize();
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.resize();
      if (this.rafId === null) {
        this.rafId = requestAnimationFrame(() => this.loop());
      }
    } else if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  destroy(): void {
    this.setActive(false);
    window.removeEventListener('resize', this.onResizeBound);
    this.container.removeEventListener('pointermove', this.onPointerMoveBound);
    this.container.removeEventListener('pointerleave', this.onPointerLeaveBound);
    this.canvas.remove();
  }

  private resize(): void {
    const rect = this.container.getBoundingClientRect();
    this.width = Math.max(1, rect.width || window.innerWidth);
    this.height = Math.max(1, rect.height || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
    }
  }

  private disturb(cx: number, cy: number, radius: number, strength: number): void {
    const r2 = radius * radius;
    const minX = Math.max(1, Math.floor(cx - radius));
    const maxX = Math.min(this.cols - 2, Math.ceil(cx + radius));
    const minY = Math.max(1, Math.floor(cy - radius));
    const maxY = Math.min(this.rows - 2, Math.ceil(cy + radius));

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2) {
          const falloff = 1 - Math.sqrt(d2) / radius;
          this.bufA[y * this.cols + x] += strength * falloff * falloff;
        }
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.active || this.width <= 0 || this.height <= 0) return;
    const rect = this.container.getBoundingClientRect();
    const gx = ((e.clientX - rect.left) / this.width) * (this.cols - 1);
    const gy = ((e.clientY - rect.top) / this.height) * (this.rows - 1);

    if (!this.pointerActive || this.prevX < 0) {
      this.pointerActive = true;
      this.prevX = gx;
      this.prevY = gy;
      this.disturb(gx, gy, 3.8, 28);
      return;
    }

    const dx = gx - this.prevX;
    const dy = gy - this.prevY;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.min(6, Math.ceil(dist / 2)));
    const strength = Math.min(36, 12 + dist * 4.5);

    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      this.disturb(this.prevX + dx * t, this.prevY + dy * t, 3.8, strength / steps);
    }

    this.prevX = gx;
    this.prevY = gy;
  }

  private stepSimulation(): void {
    const cols = this.cols;
    const rows = this.rows;
    const damping = 0.958;

    for (let y = 1; y < rows - 1; y++) {
      const row = y * cols;
      for (let x = 1; x < cols - 1; x++) {
        const i = row + x;
        const avg =
          (this.bufA[i - 1] + this.bufA[i + 1] + this.bufA[i - cols] + this.bufA[i + cols]) *
          0.5;
        let next = (avg - this.bufB[i]) * damping;
        if (next > 255) next = 255;
        else if (next < -255) next = -255;
        this.bufB[i] = next;
      }
    }

    // Troca buffers
    const tmp = this.bufA;
    this.bufA = this.bufB;
    this.bufB = tmp;
  }

  private renderField(): void {
    const ctx = this.ctx;
    const offCtx = this.offCtx;
    const imgData = this.imgData;
    if (!ctx || !offCtx || !imgData) return;

    const data = imgData.data;
    const cols = this.cols;
    const rows = this.rows;

    for (let y = 0; y < rows; y++) {
      const yPrev = Math.max(0, y - 1) * cols;
      const yNext = Math.min(rows - 1, y + 1) * cols;
      const row = y * cols;

      for (let x = 0; x < cols; x++) {
        const xPrev = Math.max(0, x - 1);
        const xNext = Math.min(cols - 1, x + 1);

        const nx = this.bufA[row + xPrev] - this.bufA[row + xNext];
        const ny = this.bufA[yPrev + x] - this.bufA[yNext + x];
        const slope = Math.hypot(nx, ny);
        const crest = Math.max(0, (nx + ny) * 0.5);

        // Transparente em repouso (o fundo da página aparece); só a luz das ondulações é pintada
        const waveWeight = Math.min(1, slope * 0.0055);
        const highlight = Math.min(1, crest * 0.0045 + slope * 0.003);

        const r = waveWeight * 36 + highlight * 68;
        const g = waveWeight * 8 + highlight * 36;
        const b = waveWeight * 20 + highlight * 52;
        const alpha = Math.max(r, g, b) / 255;
        const scale = alpha > 0 ? 1 / alpha : 0;

        const p = (row + x) * 4;
        data[p] = r * scale;
        data[p + 1] = g * scale;
        data[p + 2] = b * scale;
        data[p + 3] = alpha * 255;
      }
    }

    offCtx.putImageData(imgData, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this.offscreen, 0, 0, this.width, this.height);
  }

  private loop(): void {
    if (!this.active) return;
    this.time += 0.016;

    // Ondulações sutis e esparsas para manter a superfície viva
    const now = performance.now();
    if (now - this.lastAmbientAt > 3200) {
      this.lastAmbientAt = now;
      const ax = 12 + ((Math.sin(this.time * 0.7) * 0.5 + 0.5) * (this.cols - 24));
      const ay = 10 + ((Math.cos(this.time * 0.5) * 0.5 + 0.5) * (this.rows - 20));
      this.disturb(ax, ay, 4.5, 18);
    }

    this.stepSimulation();
    this.renderField();
    this.rafId = requestAnimationFrame(() => this.loop());
  }
}
