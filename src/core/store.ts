import type {
  PlayerSnapshot,
  SceneManifest,
  ServerEvent,
} from '@music-visualizer/protocol';

export interface StoreState {
  snapshot: PlayerSnapshot | null;
  catalog: SceneManifest[];
  lastError: string | null;
  lastErrorCode: string | null;
  lastErrorSeq: number;
}

export type StoreListener = (state: StoreState) => void;

/**
 * Computes the interpolated playback position in milliseconds from a snapshot.
 */
export function interpolatePositionMs(snapshot: PlayerSnapshot | null, now = Date.now()): number {
  if (!snapshot) return 0;
  const { playback, track } = snapshot;
  // Durante um anúncio a música está parada.
  if (playback.status !== 'playing' || playback.ad) {
    return playback.positionMs;
  }
  const elapsed = Math.max(0, now - playback.syncedAt);
  const raw = playback.positionMs + elapsed;
  if (track && track.durationMs > 0) {
    return Math.min(track.durationMs, raw);
  }
  return raw;
}

export class AppStore {
  private state: StoreState = {
    snapshot: null,
    catalog: [],
    lastError: null,
    lastErrorCode: null,
    lastErrorSeq: 0,
  };

  private listeners = new Set<StoreListener>();

  getState(): StoreState {
    return this.state;
  }

  getInterpolatedPositionMs(now = Date.now()): number {
    return interpolatePositionMs(this.state.snapshot, now);
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setInitialData(snapshot: PlayerSnapshot, catalog: SceneManifest[]): void {
    this.state = {
      snapshot,
      catalog,
      lastError: null,
      lastErrorCode: null,
      lastErrorSeq: this.state.lastErrorSeq,
    };
    this.notify();
  }

  setCatalog(catalog: SceneManifest[]): void {
    this.state = {
      ...this.state,
      catalog,
    };
    this.notify();
  }

  applyEvent(event: ServerEvent): void {
    switch (event.type) {
      case 'state.snapshot': {
        const current = this.state.snapshot;
        if (current && event.payload.version < current.version) {
          return;
        }
        this.state = {
          ...this.state,
          snapshot: event.payload,
          lastError: null,
        };
        this.notify();
        break;
      }
      case 'state.playback': {
        if (!this.state.snapshot) return;
        this.state = {
          ...this.state,
          snapshot: {
            ...this.state.snapshot,
            playback: event.payload,
          },
        };
        this.notify();
        break;
      }
      case 'state.track': {
        if (!this.state.snapshot) return;
        this.state = {
          ...this.state,
          snapshot: {
            ...this.state.snapshot,
            track: event.payload,
          },
        };
        this.notify();
        break;
      }
      case 'state.scene': {
        if (!this.state.snapshot) return;
        this.state = {
          ...this.state,
          snapshot: {
            ...this.state.snapshot,
            scene: event.payload,
          },
        };
        this.notify();
        break;
      }
      case 'scenes.catalog': {
        this.state = {
          ...this.state,
          catalog: event.payload,
        };
        this.notify();
        break;
      }
      case 'error': {
        console.error(`[server-error:${event.code}] ${event.message}`);
        this.state = {
          ...this.state,
          lastError: event.message,
          lastErrorCode: event.code,
          lastErrorSeq: this.state.lastErrorSeq + 1,
        };
        this.notify();
        break;
      }
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}

export const store = new AppStore();
