import type {
  AudioFrame,
  PlayerSnapshot,
  VisualSceneInstance,
} from '@music-visualizer/protocol';
import { getSceneEntry } from '../scenes/registry';

export class SceneHost {
  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private currentSceneId: string | null = null;
  private currentInstance: VisualSceneInstance | null = null;

  constructor(container: HTMLElement) {
    this.container = container;
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          this.currentInstance?.onResize(width, height);
        }
      }
    });
    this.resizeObserver.observe(this.container);
  }

  syncState(snapshot: PlayerSnapshot): void {
    const targetSceneId = snapshot.scene.sceneId;
    if (targetSceneId !== this.currentSceneId || !this.currentInstance) {
      this.mountScene(targetSceneId, snapshot);
      return;
    }
    this.currentInstance.onStateChange(snapshot);
  }

  /**
   * Direct high-frequency audio frame pass-through. Never touches UI DOM.
   */
  pushAudioFrame(frame: AudioFrame): void {
    this.currentInstance?.onAudioFrame(frame);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    if (this.currentInstance) {
      this.currentInstance.destroy();
      this.currentInstance = null;
    }
    this.currentSceneId = null;
    this.container.innerHTML = '';
    document.body.classList.remove('mini-overlay');
  }

  private mountScene(sceneId: string, initialState: PlayerSnapshot): void {
    if (this.currentInstance) {
      this.currentInstance.destroy();
      this.currentInstance = null;
    }
    this.container.innerHTML = '';

    const entry = getSceneEntry(sceneId);
    this.currentSceneId = entry.manifest.id;

    document.body.classList.toggle(
      'mini-overlay',
      entry.manifest.window.mode === 'mini-overlay',
    );

    const instance = entry.create();
    this.currentInstance = instance;
    instance.mount(this.container, initialState);

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width > 0 && height > 0) {
      instance.onResize(width, height);
    }
  }
}
