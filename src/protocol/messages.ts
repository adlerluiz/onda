import type {
  ActiveSceneState,
  PlaybackState,
  PlayerSnapshot,
  ProviderId,
  SceneParamValue,
  TrackMetadata,
} from './state';
import type { SceneManifest } from './scene';

export type ClientCommand =
  | { type: 'playback.toggle' }
  | { type: 'playback.next' }
  | { type: 'playback.prev' }
  | { type: 'playback.seek'; positionMs: number }
  | { type: 'playback.volume'; value: number }
  | { type: 'playback.repeat' }
  | { type: 'playback.shuffle' }
  | { type: 'playback.like' }
  | { type: 'provider.select'; provider: ProviderId }
  | { type: 'scene.select'; sceneId: string }
  | { type: 'scene.setParam'; key: string; value: SceneParamValue }
  | { type: 'state.requestSnapshot' }
  /** Pausa daqui a `minutes` minutos; 0 cancela. */
  | { type: 'sleepTimer.set'; minutes: number };

export type ServerEvent =
  | { type: 'state.snapshot'; payload: PlayerSnapshot }
  | { type: 'state.playback'; payload: PlaybackState }
  | { type: 'state.track'; payload: TrackMetadata | null }
  | { type: 'state.scene'; payload: ActiveSceneState }
  | { type: 'scenes.catalog'; payload: SceneManifest[] }
  | { type: 'error'; code: string; message: string };

export interface PairingInfo {
  deviceName: string;
  wsUrl: string;
  httpBaseUrl: string;
  token: string;
  qrPayload: string;
  qrSvg: string;
}
