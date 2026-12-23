import type {
  AudioFrame,
  LyricLine,
  PlayerSnapshot,
  VisualSceneInstance,
} from '@music-visualizer/protocol';
import { bridge } from '../../core/bridge';
import { onLocaleChange, t } from '../../core/i18n';
import { interpolatePositionMs } from '../../core/store';

export class EditorialScene implements VisualSceneInstance {
  private container: HTMLElement | null = null;
  private rootEl: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private contentEl: HTMLDivElement | null = null;
  private coverImg: HTMLImageElement | null = null;
  private titleEl: HTMLHeadingElement | null = null;
  private artistEl: HTMLParagraphElement | null = null;
  private albumEl: HTMLParagraphElement | null = null;
  private lyricsColumnEl: HTMLDivElement | null = null;
  private lyricsListEl: HTMLDivElement | null = null;
  private lyricLineEls: HTMLDivElement[] = [];

  private currentSnapshot: PlayerSnapshot | null = null;
  private currentTrackId: string | null = null;
  private currentLyricsCount = -1;
  private activeLyricIndex = -1;
  private rafId = 0;
  private stopLocaleListener: (() => void) | null = null;

  // Audio smoothing
  private smoothBass = 0;
  private smoothRms = 0;
  private targetBass = 0;
  private targetRms = 0;

  // Params
  private showLyrics = true;
  private fluidIntensity = 0.85;
  private typographyScale = 1.0;

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    this.container = container;

    const root = document.createElement('div');
    root.className = 'editorial-scene';

    const canvas = document.createElement('canvas');
    canvas.className = 'editorial-backdrop';
    root.appendChild(canvas);

    const content = document.createElement('div');
    content.className = 'editorial-content';

    const artCol = document.createElement('div');
    artCol.className = 'editorial-art-column';

    const coverWrap = document.createElement('div');
    coverWrap.className = 'editorial-cover-wrap';
    const coverImg = document.createElement('img');
    coverImg.className = 'editorial-cover';
    coverImg.alt = 'Album Cover';
    coverWrap.appendChild(coverImg);

    const meta = document.createElement('div');
    meta.className = 'editorial-meta';
    const titleEl = document.createElement('h1');
    titleEl.className = 'editorial-title';
    const artistEl = document.createElement('p');
    artistEl.className = 'editorial-artist';
    const albumEl = document.createElement('p');
    albumEl.className = 'editorial-album';
    meta.append(titleEl, artistEl, albumEl);

    artCol.append(coverWrap, meta);

    const lyricsCol = document.createElement('div');
    lyricsCol.className = 'editorial-lyrics-column';
    const lyricsList = document.createElement('div');
    lyricsList.className = 'editorial-lyrics-list';
    lyricsList.addEventListener('click', this.onLyricClick);
    lyricsCol.appendChild(lyricsList);

    content.append(artCol, lyricsCol);
    root.appendChild(content);
    container.appendChild(root);

    this.rootEl = root;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.contentEl = content;
    this.coverImg = coverImg;
    this.titleEl = titleEl;
    this.artistEl = artistEl;
    this.albumEl = albumEl;
    this.lyricsColumnEl = lyricsCol;
    this.lyricsListEl = lyricsList;

    this.onResize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.onStateChange(initialState);
    this.stopLocaleListener = onLocaleChange(() => {
      this.currentLyricsCount = -1; // refaz também o aviso de letra indisponível
      if (this.currentSnapshot) this.onStateChange(this.currentSnapshot);
    });
    this.animate(0);
  }

  onStateChange(state: PlayerSnapshot): void {
    this.currentSnapshot = state;
    const params = state.scene.params;

    if (typeof params.showLyrics === 'boolean') {
      this.showLyrics = params.showLyrics;
    }
    if (typeof params.fluidIntensity === 'number') {
      this.fluidIntensity = Math.max(0, Math.min(1.5, params.fluidIntensity));
    }
    if (typeof params.typographyScale === 'number') {
      this.typographyScale = Math.max(0.8, Math.min(1.4, params.typographyScale));
    }

    if (this.rootEl) {
      this.rootEl.style.setProperty('--editorial-scale', String(this.typographyScale));
    }
    if (this.contentEl && this.lyricsColumnEl) {
      this.contentEl.classList.toggle('no-lyrics', !this.showLyrics);
      this.lyricsColumnEl.style.display = this.showLyrics ? 'block' : 'none';
    }

    const track = state.track;
    if (this.titleEl) this.titleEl.textContent = track?.title ?? t('noTrackPlaying');
    if (this.artistEl) this.artistEl.textContent = track?.artist ?? t('waitingForMedia');
    if (this.albumEl) this.albumEl.textContent = track?.album ?? '';
    if (this.coverImg) {
      if (track?.coverUrl) {
        if (this.coverImg.src !== track.coverUrl) {
          this.coverImg.src = track.coverUrl;
        }
        this.coverImg.style.opacity = '1';
      } else {
        this.coverImg.removeAttribute('src');
        this.coverImg.style.opacity = '0.25';
      }
    }

    const nextLyricsCount = track?.lyrics?.length ?? 0;
    if (track?.id !== this.currentTrackId || nextLyricsCount !== this.currentLyricsCount) {
      this.currentTrackId = track?.id ?? null;
      this.currentLyricsCount = nextLyricsCount;
      this.activeLyricIndex = -1;
      this.renderLyricsList(track?.lyrics);
    }
  }

  onAudioFrame(frame: AudioFrame): void {
    this.targetBass = frame.bass;
    this.targetRms = frame.rms;
  }

  onResize(width: number, height: number): void {
    if (!this.canvas || width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  destroy(): void {
    this.stopLocaleListener?.();
    this.stopLocaleListener = null;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.rootEl && this.rootEl.parentElement) {
      this.rootEl.parentElement.removeChild(this.rootEl);
    }
    this.container = null;
    this.rootEl = null;
    this.canvas = null;
    this.ctx = null;
    this.contentEl = null;
    this.coverImg = null;
    this.titleEl = null;
    this.artistEl = null;
    this.albumEl = null;
    this.lyricsColumnEl = null;
    this.lyricsListEl = null;
    this.lyricLineEls = [];
    this.currentSnapshot = null;
  }

  private renderLyricsList(lyrics?: LyricLine[]): void {
    if (!this.lyricsListEl) return;
    this.lyricsListEl.innerHTML = '';
    this.lyricLineEls = [];

    if (!lyrics || lyrics.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'editorial-lyrics-empty';
      empty.textContent = t('lyricsUnavailable');
      this.lyricsListEl.appendChild(empty);
      return;
    }

    for (const line of lyrics) {
      const el = document.createElement('div');
      el.className = 'editorial-lyric-line';
      el.textContent = line.text || '♪';
      this.lyricsListEl.appendChild(el);
      this.lyricLineEls.push(el);
    }
  }

  /** Clicar em um verso leva a música para aquele momento. */
  private onLyricClick = (event: MouseEvent): void => {
    const index = this.lyricLineEls.indexOf(event.target as HTMLDivElement);
    const line = this.currentSnapshot?.track?.lyrics?.[index];
    if (line) void bridge.sendCommand({ type: 'playback.seek', positionMs: line.timeMs });
  };

  private updateActiveLyric(): void {
    if (!this.showLyrics || !this.currentSnapshot?.track?.lyrics?.length) return;
    const lyrics = this.currentSnapshot.track.lyrics;
    const posMs = interpolatePositionMs(this.currentSnapshot);

    let nextIdx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (lyrics[i].timeMs <= posMs) {
        nextIdx = i;
      } else {
        break;
      }
    }

    if (nextIdx === this.activeLyricIndex) return;
    this.activeLyricIndex = nextIdx;

    for (let i = 0; i < this.lyricLineEls.length; i++) {
      const el = this.lyricLineEls[i];
      el.classList.toggle('is-active', i === nextIdx);
      el.classList.toggle('is-past', i < nextIdx);
    }

    if (nextIdx >= 0 && this.lyricLineEls[nextIdx]) {
      this.lyricLineEls[nextIdx].scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  }

  private drawFluidBackdrop(timeSec: number): void {
    if (!this.ctx || !this.canvas) return;
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    const ctx = this.ctx;

    const palette = this.currentSnapshot?.track?.palette ?? {
      dominant: '#181a2f',
      vibrant: '#7c5cff',
      muted: '#252946',
      textOnDominant: '#ffffff',
    };

    ctx.fillStyle = '#07080d';
    ctx.fillRect(0, 0, width, height);

    const motion = timeSec * (0.28 + this.fluidIntensity * 0.22);
    const audioBoost = (this.smoothBass * 0.32 + this.smoothRms * 0.25) * this.fluidIntensity;

    const blobs = [
      {
        x: width * (0.3 + 0.16 * Math.sin(motion * 0.9)),
        y: height * (0.35 + 0.18 * Math.cos(motion * 0.7)),
        r: Math.max(width, height) * (0.52 + audioBoost * 0.22),
        color: palette.dominant,
        alpha: 0.75,
      },
      {
        x: width * (0.72 + 0.15 * Math.cos(motion * 0.8 + 1.2)),
        y: height * (0.45 + 0.2 * Math.sin(motion * 0.6 + 0.8)),
        r: Math.max(width, height) * (0.46 + audioBoost * 0.28),
        color: palette.vibrant,
        alpha: 0.34 + audioBoost * 0.28,
      },
      {
        x: width * (0.48 + 0.18 * Math.sin(motion * 0.5 + 2.4)),
        y: height * (0.78 + 0.12 * Math.cos(motion * 0.9 + 1.5)),
        r: Math.max(width, height) * (0.48 + audioBoost * 0.18),
        color: palette.muted,
        alpha: 0.6,
      },
    ];

    for (const blob of blobs) {
      const grad = ctx.createRadialGradient(blob.x, blob.y, 0, blob.x, blob.y, blob.r);
      grad.addColorStop(0, blob.color);
      grad.addColorStop(1, 'rgba(7, 8, 13, 0)');
      ctx.save();
      ctx.globalAlpha = Math.min(0.95, blob.alpha);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    }
  }

  private animate = (nowMs: number): void => {
    this.rafId = requestAnimationFrame(this.animate);
    this.smoothBass += (this.targetBass - this.smoothBass) * 0.14;
    this.smoothRms += (this.targetRms - this.smoothRms) * 0.12;

    this.drawFluidBackdrop(nowMs * 0.001);
    this.updateActiveLyric();
  };
}
