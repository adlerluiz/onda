export type ProviderId =
  | 'os-media'
  | 'spotify'
  | 'youtube'
  | 'youtube-music'
  | 'apple-music'
  | 'amazon-music'
  | 'tidal'
  | 'deezer'
  | 'qobuz'
  | 'soundcloud'
  | 'local';
export type PlaybackStatus = 'playing' | 'paused' | 'stopped' | 'buffering';

export interface ColorPalette {
  dominant: string;
  vibrant: string;
  muted: string;
  textOnDominant: string;
}

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  durationMs: number;
  palette: ColorPalette;
  lyrics?: LyricLine[];
}

export type RepeatMode = 'off' | 'track' | 'context';

export interface PlaybackState {
  status: PlaybackStatus;
  positionMs: number;
  syncedAt: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  liked?: boolean;
  /** Anúncio tocando no lugar da música; a faixa e a posição ficam paradas na música. */
  ad?: AdState | null;
}

export interface AdState {
  /** Posição e duração do anúncio, não da música. */
  positionMs: number;
  durationMs: number;
  /** O site já mostra o botão de pular. */
  skippable: boolean;
  /** Quanto falta para poder pular, quando o site informa. */
  skipInMs?: number | null;
  /** "1 de 2": posição do anúncio no bloco. */
  index?: number | null;
  count?: number | null;
}

export type SceneParamValue = number | string | boolean;

export interface ActiveSceneState {
  sceneId: string;
  params: Record<string, SceneParamValue>;
}

export interface ProviderCapabilities {
  canSeek: boolean;
  canChangeVolume: boolean;
  hasLibrary: boolean;
}

export interface PlayerSnapshot {
  version: number;
  provider: ProviderId;
  capabilities: ProviderCapabilities;
  track: TrackMetadata | null;
  playback: PlaybackState;
  scene: ActiveSceneState;
  /** Timer para dormir: hora (ms desde 1970) em que a música será pausada. */
  sleepTimerEndsAt?: number | null;
}
