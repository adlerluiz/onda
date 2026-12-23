import type {
  AudioFrame,
  PlayerSnapshot,
  VisualSceneInstance,
} from '@music-visualizer/protocol';
import { bridge } from '../../core/bridge';
import { interpolatePositionMs } from '../../core/store';

const ICONS = {
  prev: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>`,
  next: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>`,
  play: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`,
  pause: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>`,
  expand: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`,
};

export class MinimalBarScene implements VisualSceneInstance {
  private rootEl: HTMLDivElement | null = null;
  private pillEl: HTMLDivElement | null = null;
  private coverEl: HTMLImageElement | null = null;
  private titleEl: HTMLDivElement | null = null;
  private artistEl: HTMLDivElement | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private progressFillEl: HTMLDivElement | null = null;

  private currentSnapshot: PlayerSnapshot | null = null;
  private rafId = 0;

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    const root = document.createElement('div');
    root.className = 'minimal-bar-scene';

    const pill = document.createElement('div');
    pill.className = 'minimal-bar-pill';
    pill.setAttribute('data-tauri-drag-region', '');

    const cover = document.createElement('img');
    cover.className = 'minimal-bar-cover';
    cover.alt = 'Cover';
    cover.setAttribute('data-tauri-drag-region', '');

    const info = document.createElement('div');
    info.className = 'minimal-bar-info';
    info.setAttribute('data-tauri-drag-region', '');

    const title = document.createElement('div');
    title.className = 'minimal-bar-title';
    title.setAttribute('data-tauri-drag-region', '');

    const artist = document.createElement('div');
    artist.className = 'minimal-bar-artist';
    artist.setAttribute('data-tauri-drag-region', '');

    info.append(title, artist);

    const controls = document.createElement('div');
    controls.className = 'minimal-bar-controls';

    const prevBtn = this.createBtn('Anterior', ICONS.prev, () => {
      void bridge.sendCommand({ type: 'playback.prev' });
    });
    const playBtn = this.createBtn('Reproduzir / Pausar', ICONS.play, () => {
      void bridge.sendCommand({ type: 'playback.toggle' });
    });
    playBtn.classList.add('minimal-bar-btn--play');

    const nextBtn = this.createBtn('Próxima', ICONS.next, () => {
      void bridge.sendCommand({ type: 'playback.next' });
    });
    const expandBtn = this.createBtn('Voltar para Galáxia 3D', ICONS.expand, () => {
      void bridge.sendCommand({ type: 'scene.select', sceneId: 'galaxy-3d' });
    });

    controls.append(prevBtn, playBtn, nextBtn, expandBtn);

    const progressTrack = document.createElement('div');
    progressTrack.className = 'minimal-bar-progress-track';
    const progressFill = document.createElement('div');
    progressFill.className = 'minimal-bar-progress-fill';
    progressTrack.appendChild(progressFill);

    pill.append(cover, info, controls, progressTrack);
    root.appendChild(pill);
    container.appendChild(root);

    this.rootEl = root;
    this.pillEl = pill;
    this.coverEl = cover;
    this.titleEl = title;
    this.artistEl = artist;
    this.playBtn = playBtn;
    this.progressFillEl = progressFill;

    this.onStateChange(initialState);
    this.animateProgress();
  }

  onStateChange(state: PlayerSnapshot): void {
    this.currentSnapshot = state;
    const params = state.scene.params;

    const opacity = typeof params.opacity === 'number' ? params.opacity : 0.88;
    const showCover = typeof params.showCover === 'boolean' ? params.showCover : true;

    if (this.pillEl) {
      this.pillEl.style.setProperty('--minimal-opacity', String(opacity));
      this.pillEl.style.setProperty(
        '--minimal-accent',
        state.track?.palette.vibrant ?? '#7c5cff',
      );
    }

    if (this.coverEl) {
      this.coverEl.style.display = showCover && state.track?.coverUrl ? 'block' : 'none';
      if (state.track?.coverUrl && this.coverEl.src !== state.track.coverUrl) {
        this.coverEl.src = state.track.coverUrl;
      }
    }

    if (this.titleEl) {
      this.titleEl.textContent = state.track?.title ?? 'Sem mídia';
    }
    if (this.artistEl) {
      this.artistEl.textContent = state.track?.artist ?? 'Aguardando player';
    }
    if (this.playBtn) {
      this.playBtn.innerHTML = state.playback.status === 'playing' ? ICONS.pause : ICONS.play;
    }
  }

  onAudioFrame(_frame: AudioFrame): void {
    // Minimal bar declares requiresAudioFft: false
  }

  onResize(_width: number, _height: number): void {
    // Responsive CSS layout
  }

  destroy(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.rootEl && this.rootEl.parentElement) {
      this.rootEl.parentElement.removeChild(this.rootEl);
    }
    this.rootEl = null;
    this.pillEl = null;
    this.coverEl = null;
    this.titleEl = null;
    this.artistEl = null;
    this.playBtn = null;
    this.progressFillEl = null;
    this.currentSnapshot = null;
  }

  private createBtn(label: string, svg: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'minimal-bar-btn';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('data-tauri-drag-region', 'false');
    btn.innerHTML = svg;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private animateProgress = (): void => {
    this.rafId = requestAnimationFrame(this.animateProgress);
    if (!this.progressFillEl || !this.currentSnapshot?.track) {
      if (this.progressFillEl) this.progressFillEl.style.width = '0%';
      return;
    }
    const duration = this.currentSnapshot.track.durationMs;
    const pos = interpolatePositionMs(this.currentSnapshot);
    const pct = duration > 0 ? Math.min(100, Math.max(0, (pos / duration) * 100)) : 0;
    this.progressFillEl.style.width = `${pct.toFixed(2)}%`;
  };
}
