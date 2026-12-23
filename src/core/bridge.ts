import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AudioFrame,
  ClientCommand,
  PairingInfo,
  PlayerSnapshot,
  ProviderId,
  SceneManifest,
  SceneParamValue,
  ServerEvent,
  TrackMetadata,
} from '@music-visualizer/protocol';
import { editorialManifest } from '../scenes/editorial/manifest';
import { galaxy3dManifest } from '../scenes/galaxy-3d/manifest';
import { spectrometerManifest } from '../scenes/spectrometer/manifest';
import { svgStudioManifest } from '../scenes/svg-studio/manifest';
import { vortex3dManifest } from '../scenes/vortex-3d/manifest';

export type ViewMode = 'custom' | 'webview';

export interface WebProviderInfo {
  id: ProviderId;
  name: string;
  url: string;
  hasSession: boolean;
  isLoaded: boolean;
}

export interface WebviewViewState {
  activeProvider: ProviderId | null;
  defaultProvider: ProviderId | null;
  viewMode: ViewMode;
  overlayOccluded: boolean;
  providers: WebProviderInfo[];
}

export type SupportedLocale = 'pt-BR' | 'en' | 'es' | 'fr';

export interface GeneralSettings {
  hideToTrayOnClose: boolean;
  notifyOnTrackChange: boolean;
  launchAtStartup: boolean;
  preventSleep: boolean;
  language: SupportedLocale;
}

export interface AppearanceSettings {
  pageZoom: number;
  headerProviderIconOnly: boolean;
}

export interface IntegrationSettings {
  discordRichPresence: boolean;
  mcpEnabled: boolean;
  /** Somente leitura: gerado/rotacionado pelo backend (`rotateMcpToken`). */
  mcpToken: string;
}

export interface McpInfo {
  enabled: boolean;
  url: string;
  token: string;
  /** Caminho do programa; o assistente o abre com `--mcp` para falar por stdio. */
  command: string;
}

export interface ShortcutSettings {
  doubleTapPlayPauseWindow: boolean;
  /** Atalhos globais: ação → atalho no formato `Ctrl+Alt+KeyP` (de `KeyboardEvent.code`). */
  hotkeys?: Record<string, string>;
}

/**
 * Captura do áudio do sistema: `unsupported` é permanente nesta versão do SO; `failed` segue
 * tentando; `silent` indica falta de permissão no macOS.
 */
export type AudioCaptureStatus = 'ok' | 'unsupported' | 'failed' | 'silent';

export interface PlaybackSettings {
  taskbarProgress: boolean;
  audioOutputDevice?: string | null;
  mobileStreamQuality?: string;
}

export interface ConnectedDevice {
  id: string;
  name: string;
  ip: string;
  userAgent?: string;
  transport: string;
  paired: boolean;
  online: boolean;
  connectedAt: number;
  lastSeenAt: number;
}

export interface PendingPairingRequest {
  requestId: string;
  deviceId: string;
  deviceName: string;
  ip: string;
  code: string;
  status: string;
  token?: string;
  createdAt: number;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  entry: string;
  permissions?: string[];
}

export interface InstalledPluginInfo {
  manifest: PluginManifest;
  entryCode: string;
  enabled: boolean;
  installDir: string;
}

export interface TopTrackStat {
  trackHash: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  playCount: number;
  totalListenedMs: number;
}

export interface TopArtistStat {
  artist: string;
  playCount: number;
  totalListenedMs: number;
}

export interface ProviderStat {
  provider: string;
  playCount: number;
  totalListenedMs: number;
}

export interface HourStat {
  hour: number;
  playCount: number;
  totalListenedMs: number;
}

export interface WeekdayStat {
  weekday: number;
  playCount: number;
  totalListenedMs: number;
}

export interface LoyalArtistStat {
  artist: string;
  playCount: number;
  completedPlays: number;
  completionRate: number;
  totalListenedMs: number;
}

export interface SkippedTrackStat {
  trackHash: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  skipCount: number;
  playCount: number;
}

export interface RecentPlayEvent {
  id: number;
  trackHash: string;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string | null;
  provider: string;
  durationMs: number;
  listenedMs: number;
  completionPct: number;
  completed: boolean;
  skipped: boolean;
  liked: boolean;
  shuffle: boolean;
  repeatMode: string;
  startedAtMs: number;
  endedAtMs: number;
}

export interface TelemetryDashboard {
  totalPlays: number;
  completedPlays: number;
  skippedPlays: number;
  likedPlays: number;
  totalListenedMs: number;
  uniqueTracks: number;
  uniqueArtists: number;
  prevTotalPlays: number | null;
  prevCompletedPlays: number | null;
  prevSkippedPlays: number | null;
  prevTotalListenedMs: number | null;
  prevUniqueArtists: number | null;
  shufflePlays: number;
  repeatTrackPlays: number;
  repeatContextPlays: number;
  activeDays: number;
  currentStreakDays: number;
  newTracksCount: number;
  newArtistsCount: number;
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
  byProvider: ProviderStat[];
  byHour: HourStat[];
  byWeekday: WeekdayStat[];
  loyalArtists: LoyalArtistStat[];
  mostSkippedTracks: SkippedTrackStat[];
  recentPlays: RecentPlayEvent[];
}

/** Análise escrita por um assistente de IA e salva via MCP (texto puro, não confiável). */
export interface SavedInsight {
  id: number;
  text: string;
  days: number;
  provider: string | null;
  createdAtMs: number;
}

export interface DesktopBridge {
  readonly isTauri: boolean;
  getSnapshot(): Promise<PlayerSnapshot>;
  getScenesCatalog(): Promise<SceneManifest[]>;
  sendCommand(command: ClientCommand): Promise<void>;
  getPairingInfo(): Promise<PairingInfo>;
  rotatePairingToken(): Promise<PairingInfo>;
  subscribeAudio(onFrame: (frame: AudioFrame) => void): Promise<() => void>;
  subscribeEvents(onEvent: (event: ServerEvent) => void): Promise<() => void>;
  getWebviewState(): Promise<WebviewViewState>;
  openProviderLogin(provider: ProviderId): Promise<void>;
  setWebviewViewMode(provider: ProviderId | null, viewMode: ViewMode): Promise<WebviewViewState>;
  setWebviewOccluded(occluded: boolean): Promise<void>;
  /** Foto do player visível (`data:` URL), ou `null` se não houver player na tela. */
  captureProviderStill(): Promise<string | null>;
  /** Abre a busca no site do provedor. `fresh`: a página dele acabou de ser criada. */
  searchProvider(provider: ProviderId, query: string, fresh: boolean): Promise<void>;
  openDetachedVisualizer(): Promise<void>;
  openMiniplayer(): Promise<void>;
  openPluginWindow(options: PluginWindowOpenOptions): Promise<void>;
  closePluginWindows(pluginId: string, windowId?: string): Promise<void>;
  setPluginPageStyle(pluginId: string, styleId: string, provider: ProviderId, css: string): Promise<void>;
  removePluginPageStyles(pluginId: string, styleId?: string): Promise<void>;
  focusMainWindow(): Promise<void>;
  clearProviderSession(provider: ProviderId): Promise<WebviewViewState>;
  setDefaultProvider(provider: ProviderId | null): Promise<WebviewViewState>;
  getGeneralSettings(): Promise<GeneralSettings>;
  setGeneralSettings(general: GeneralSettings): Promise<GeneralSettings>;
  getAppearanceSettings(): Promise<AppearanceSettings>;
  setAppearanceSettings(appearance: AppearanceSettings): Promise<AppearanceSettings>;
  getIntegrationSettings(): Promise<IntegrationSettings>;
  setIntegrationSettings(integrations: IntegrationSettings): Promise<IntegrationSettings>;
  getMcpInfo(): Promise<McpInfo>;
  rotateMcpToken(): Promise<McpInfo>;
  getShortcutSettings(): Promise<ShortcutSettings>;
  setShortcutSettings(shortcuts: ShortcutSettings): Promise<ShortcutSettings>;
  /**
   * Troca ou limpa (`null`) o atalho global de uma ação. Rejeita com `invalid`, `needsModifier`,
   * `unavailable` (outro programa usa) ou `conflict:<ação>`.
   */
  setHotkey(action: string, accelerator: string | null): Promise<ShortcutSettings>;
  /** Abre a documentação para desenvolvedores (endereço fixo no Rust) no navegador. */
  openDeveloperDocs(): Promise<void>;
  getPlaybackSettings(): Promise<PlaybackSettings>;
  setPlaybackSettings(playback: PlaybackSettings): Promise<PlaybackSettings>;
  listAudioOutputDevices(): Promise<string[]>;
  getAudioCaptureStatus(): Promise<AudioCaptureStatus>;
  onAudioCaptureStatus(cb: (status: AudioCaptureStatus) => void): Promise<() => void>;
  listPlugins(): Promise<InstalledPluginInfo[]>;
  installPlugin(manifestJson: string, entryCode: string): Promise<InstalledPluginInfo>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<InstalledPluginInfo[]>;
  uninstallPlugin(pluginId: string): Promise<InstalledPluginInfo[]>;
  setPluginScenes(scenes: SceneManifest[]): Promise<void>;
  getTelemetryDashboard(days?: number | null, provider?: string | null): Promise<TelemetryDashboard>;
  clearTelemetryDashboard(): Promise<void>;
  getSavedInsights(): Promise<SavedInsight[]>;
  deleteSavedInsight(id: number): Promise<void>;
  onInsightsChanged(cb: () => void): Promise<() => void>;
  /** Ctrl/Cmd+K pressionado com o foco na página do provedor. */
  onCommandPaletteRequested(cb: () => void): Promise<() => void>;
  exportTelemetryData(
    format: 'json' | 'csv',
    days?: number | null,
    provider?: string | null,
  ): Promise<string>;
  getConnectedDevices(): Promise<ConnectedDevice[]>;
  revokeConnectedDevice(deviceId: string): Promise<ConnectedDevice[]>;
  getPendingPairingRequests(): Promise<PendingPairingRequest[]>;
  respondPairingRequest(requestId: string, approve: boolean): Promise<PendingPairingRequest[]>;
  onPairingRequestsChanged(cb: () => void): Promise<() => void>;
  onProviderLoginClosed(cb: (provider: ProviderId) => void): Promise<() => void>;
  onWebviewStateChanged(cb: () => void): Promise<() => void>;
  /** Links `onda://` que chegaram e ainda não foram tratados (esvazia a fila). */
  takePendingDeepLinks(): Promise<DeepLink[]>;
  onDeepLinkPending(cb: () => void): Promise<() => void>;
  /** Baixa um plugin de um link para a confirmação; não instala. */
  fetchPluginFromUrl(manifestUrl: string): Promise<PluginDownload>;
}

export type DeepLink = { kind: 'plugin-install'; manifestUrl: string };

export interface PluginDownload {
  manifest: PluginManifest;
  manifestJson: string;
  entryCode: string;
  sourceHost: string;
  installedVersion: string | null;
}

const LOCAL_MANIFESTS: SceneManifest[] = [
  galaxy3dManifest,
  editorialManifest,
  spectrometerManifest,
  vortex3dManifest,
  svgStudioManifest,
];

function createCoverSvg(c1: string, c2: string, c3: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="55%" stop-color="${c2}"/>
        <stop offset="100%" stop-color="${c3}"/>
      </linearGradient>
      <radialGradient id="r" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="400" height="400" fill="url(#g)"/>
    <rect width="400" height="400" fill="url(#r)"/>
    <circle cx="200" cy="188" r="96" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>
    <circle cx="200" cy="188" r="56" fill="rgba(255,255,255,0.12)" stroke="rgba(255,255,255,0.45)" stroke-width="1.5"/>
    <text x="200" y="348" text-anchor="middle" font-family="Inter, sans-serif" font-size="18" font-weight="600" letter-spacing="4" fill="rgba(255,255,255,0.86)">${label}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const DEMO_TRACKS: TrackMetadata[] = [
  {
    id: 'demo-track-1',
    title: 'Nebula Drift',
    artist: 'Aurora & The Orbitals',
    album: 'Midnight Telemetry',
    coverUrl: createCoverSvg('#151238', '#5b3df5', '#ff4d94', 'NEBULA DRIFT'),
    durationMs: 214000,
    palette: {
      dominant: '#1f184d',
      vibrant: '#7c5cff',
      muted: '#3b2c6b',
      textOnDominant: '#ffffff',
    },
    lyrics: [
      { timeMs: 0, text: 'Signals crossing the quiet sky' },
      { timeMs: 4500, text: 'Every frequency starts to align' },
      { timeMs: 9500, text: 'Floating through neon dust and starlight' },
      { timeMs: 14500, text: 'Feel the low end pull us into orbit' },
      { timeMs: 20000, text: 'Spinning slower while the night unfolds' },
      { timeMs: 26000, text: 'Colors bleeding from the horizon line' },
      { timeMs: 32000, text: 'Echoes shimmer in zero gravity' },
      { timeMs: 38000, text: 'Hold the rhythm till the morning arrives' },
      { timeMs: 45000, text: 'We are weightless in the soundscape' },
      { timeMs: 52000, text: 'Drifting further past the outer rings' },
    ],
  },
  {
    id: 'demo-track-2',
    title: 'Solaris Echo',
    artist: 'Kairo Vance',
    album: 'Amber Horizon',
    coverUrl: createCoverSvg('#2b120d', '#d9532f', '#f4b942', 'SOLARIS ECHO'),
    durationMs: 196000,
    palette: {
      dominant: '#361811',
      vibrant: '#ff7a3d',
      muted: '#6e3826',
      textOnDominant: '#ffffff',
    },
    lyrics: [
      { timeMs: 0, text: 'Warm static on the windowpane' },
      { timeMs: 5000, text: 'Golden embers rising with the bass' },
      { timeMs: 10500, text: 'Shadows stretching across the floor' },
      { timeMs: 16000, text: 'Every chord is a distant flare' },
      { timeMs: 22000, text: 'Breathe in the heat of the synthesizer' },
      { timeMs: 28000, text: 'Chasing sunlight through the evening haze' },
    ],
  },
  {
    id: 'demo-track-3',
    title: 'Deep Ocean Telemetry',
    artist: 'Mirage Collective',
    album: 'Submerged',
    coverUrl: createCoverSvg('#081e2c', '#0e7490', '#2dd4bf', 'TELEMETRY'),
    durationMs: 232000,
    palette: {
      dominant: '#0b2536',
      vibrant: '#2dd4bf',
      muted: '#164e63',
      textOnDominant: '#ffffff',
    },
    lyrics: [
      { timeMs: 0, text: 'Beneath the surface where the light bends' },
      { timeMs: 5500, text: 'Sonar pulses in a steady tide' },
      { timeMs: 11500, text: 'Cyan currents carry every note' },
      { timeMs: 17500, text: 'Silence opens to a deeper pulse' },
      { timeMs: 24000, text: 'Stillness glowing in the midnight blue' },
    ],
  },
];

function defaultParamsForManifest(manifest: SceneManifest): Record<string, SceneParamValue> {
  const params: Record<string, SceneParamValue> = {};
  for (const field of manifest.paramsSchema) {
    params[field.key] = field.default;
  }
  return params;
}

function createDemoQrSvg(): string {
  // Deterministic 21x21 QR-like matrix for browser preview
  const size = 21;
  const cells: string[] = [];
  const isFinder = (r: number, c: number) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let filled = false;
      if (isFinder(r, c)) {
        const lr = r < 7 ? r : r - (size - 7);
        const lc = c < 7 ? c : c - (size - 7);
        filled =
          lr === 0 ||
          lr === 6 ||
          lc === 0 ||
          lc === 6 ||
          (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
      } else {
        filled = ((r * 7 + c * 13 + r * c) % 5) < 2;
      }
      if (filled) {
        cells.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="#0b0e16"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/>${cells.join('')}</svg>`;
}

/** Janela própria de um plugin (ver `ctx.ui.openWindow`). */
export interface PluginWindowOpenOptions {
  pluginId: string;
  windowId: string;
  title?: string;
  width?: number;
  height?: number;
  alwaysOnTop?: boolean;
  resizable?: boolean;
}

class TauriBridge implements DesktopBridge {
  readonly isTauri = true;

  async getSnapshot(): Promise<PlayerSnapshot> {
    return invoke<PlayerSnapshot>('get_snapshot');
  }

  async getScenesCatalog(): Promise<SceneManifest[]> {
    return invoke<SceneManifest[]>('get_scenes_catalog');
  }

  async sendCommand(command: ClientCommand): Promise<void> {
    await invoke('send_command', { cmd: command });
  }

  async getPairingInfo(): Promise<PairingInfo> {
    return invoke<PairingInfo>('get_pairing_info');
  }

  async rotatePairingToken(): Promise<PairingInfo> {
    return invoke<PairingInfo>('rotate_pairing_token');
  }

  async subscribeAudio(onFrame: (frame: AudioFrame) => void): Promise<() => void> {
    const channel = new Channel<AudioFrame>();
    channel.onmessage = onFrame;
    await invoke('subscribe_audio', { onFrame: channel });
    return () => {
      channel.onmessage = () => {};
    };
  }

  async subscribeEvents(onEvent: (event: ServerEvent) => void): Promise<() => void> {
    return listen<ServerEvent>('server-event', (event) => {
      onEvent(event.payload);
    });
  }

  async getWebviewState(): Promise<WebviewViewState> {
    return invoke<WebviewViewState>('get_webview_state');
  }

  async openProviderLogin(provider: ProviderId): Promise<void> {
    return invoke('open_provider_login', { provider });
  }

  async setWebviewViewMode(
    provider: ProviderId | null,
    viewMode: ViewMode,
  ): Promise<WebviewViewState> {
    return invoke<WebviewViewState>('set_webview_view_mode', { provider, viewMode });
  }

  async searchProvider(provider: ProviderId, query: string, fresh: boolean): Promise<void> {
    await invoke('search_provider', { provider, query, fresh });
  }

  async setWebviewOccluded(occluded: boolean): Promise<void> {
    return invoke('set_webview_occluded', { occluded });
  }

  async captureProviderStill(): Promise<string | null> {
    return invoke<string | null>('capture_provider_still');
  }

  async openDetachedVisualizer(): Promise<void> {
    return invoke('open_detached_visualizer');
  }

  async openMiniplayer(): Promise<void> {
    return invoke('open_miniplayer');
  }

  async openPluginWindow(options: PluginWindowOpenOptions): Promise<void> {
    return invoke('open_plugin_window', { options });
  }

  async closePluginWindows(pluginId: string, windowId?: string): Promise<void> {
    return invoke('close_plugin_windows', { pluginId, windowId: windowId ?? null });
  }

  async setPluginPageStyle(pluginId: string, styleId: string, provider: ProviderId, css: string): Promise<void> {
    return invoke('set_plugin_page_style', { pluginId, styleId, provider, css });
  }

  async removePluginPageStyles(pluginId: string, styleId?: string): Promise<void> {
    return invoke('remove_plugin_page_styles', { pluginId, styleId: styleId ?? null });
  }

  async focusMainWindow(): Promise<void> {
    return invoke('focus_main_window');
  }

  async clearProviderSession(provider: ProviderId): Promise<WebviewViewState> {
    return invoke<WebviewViewState>('clear_provider_session', { provider });
  }

  private demoAppearanceSettings: AppearanceSettings = {
    pageZoom: 1.0,
    headerProviderIconOnly: false,
  };
  private demoIntegrationSettings: IntegrationSettings = {
    discordRichPresence: false,
    mcpEnabled: false,
    mcpToken: '',
  };
  private demoShortcutSettings: ShortcutSettings = {
    doubleTapPlayPauseWindow: false,
  };
  private demoPlaybackSettings: PlaybackSettings = {
    taskbarProgress: false,
  };

  async setDefaultProvider(provider: ProviderId | null): Promise<WebviewViewState> {
    return invoke<WebviewViewState>('set_default_provider', { provider });
  }

  async getGeneralSettings(): Promise<GeneralSettings> {
    return invoke<GeneralSettings>('get_general_settings');
  }

  async setGeneralSettings(general: GeneralSettings): Promise<GeneralSettings> {
    return invoke<GeneralSettings>('set_general_settings', { general });
  }

  async getAppearanceSettings(): Promise<AppearanceSettings> {
    return invoke<AppearanceSettings>('get_appearance_settings');
  }

  async setAppearanceSettings(appearance: AppearanceSettings): Promise<AppearanceSettings> {
    return invoke<AppearanceSettings>('set_appearance_settings', { appearance });
  }

  async getIntegrationSettings(): Promise<IntegrationSettings> {
    return invoke<IntegrationSettings>('get_integration_settings');
  }

  async setIntegrationSettings(integrations: IntegrationSettings): Promise<IntegrationSettings> {
    return invoke<IntegrationSettings>('set_integration_settings', { integrations });
  }

  async getMcpInfo(): Promise<McpInfo> {
    return invoke<McpInfo>('get_mcp_info');
  }

  async rotateMcpToken(): Promise<McpInfo> {
    return invoke<McpInfo>('rotate_mcp_token');
  }

  async getShortcutSettings(): Promise<ShortcutSettings> {
    return invoke<ShortcutSettings>('get_shortcut_settings');
  }

  async setShortcutSettings(shortcuts: ShortcutSettings): Promise<ShortcutSettings> {
    return invoke<ShortcutSettings>('set_shortcut_settings', { shortcuts });
  }

  async setHotkey(action: string, accelerator: string | null): Promise<ShortcutSettings> {
    return invoke<ShortcutSettings>('set_hotkey', { action, accelerator });
  }

  async openDeveloperDocs(): Promise<void> {
    await invoke('open_developer_docs');
  }

  async getPlaybackSettings(): Promise<PlaybackSettings> {
    return invoke<PlaybackSettings>('get_playback_settings');
  }

  async setPlaybackSettings(playback: PlaybackSettings): Promise<PlaybackSettings> {
    return invoke<PlaybackSettings>('set_playback_settings', { playback });
  }

  async listAudioOutputDevices(): Promise<string[]> {
    return invoke<string[]>('list_audio_output_devices');
  }

  async getAudioCaptureStatus(): Promise<AudioCaptureStatus> {
    return invoke<AudioCaptureStatus>('get_audio_capture_status');
  }

  async onAudioCaptureStatus(cb: (status: AudioCaptureStatus) => void): Promise<() => void> {
    return listen<AudioCaptureStatus>('audio-capture-status', (event) => cb(event.payload));
  }

  async listPlugins(): Promise<InstalledPluginInfo[]> {
    return invoke<InstalledPluginInfo[]>('list_plugins');
  }

  async installPlugin(manifestJson: string, entryCode: string): Promise<InstalledPluginInfo> {
    return invoke<InstalledPluginInfo>('install_plugin', { manifestJson, entryCode });
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<InstalledPluginInfo[]> {
    return invoke<InstalledPluginInfo[]>('set_plugin_enabled', { pluginId, enabled });
  }

  async uninstallPlugin(pluginId: string): Promise<InstalledPluginInfo[]> {
    return invoke<InstalledPluginInfo[]>('uninstall_plugin', { pluginId });
  }

  async setPluginScenes(scenes: SceneManifest[]): Promise<void> {
    return invoke('set_plugin_scenes', { scenes });
  }

  async getTelemetryDashboard(
    days?: number | null,
    provider?: string | null,
  ): Promise<TelemetryDashboard> {
    return invoke<TelemetryDashboard>('get_telemetry_dashboard', {
      days: days ?? null,
      provider: provider ?? null,
    });
  }

  async clearTelemetryDashboard(): Promise<void> {
    return invoke('clear_telemetry_dashboard');
  }

  async getSavedInsights(): Promise<SavedInsight[]> {
    return invoke<SavedInsight[]>('get_saved_insights');
  }

  async deleteSavedInsight(id: number): Promise<void> {
    return invoke('delete_saved_insight', { id });
  }

  async onInsightsChanged(cb: () => void): Promise<() => void> {
    return listen('insights-changed', () => cb());
  }

  async onCommandPaletteRequested(cb: () => void): Promise<() => void> {
    return listen('command-palette', () => cb());
  }

  async exportTelemetryData(
    format: 'json' | 'csv',
    days?: number | null,
    provider?: string | null,
  ): Promise<string> {
    return invoke<string>('export_telemetry_data', {
      format,
      days: days ?? null,
      provider: provider ?? null,
    });
  }

  async getConnectedDevices(): Promise<ConnectedDevice[]> {
    return invoke<ConnectedDevice[]>('get_connected_devices');
  }

  async revokeConnectedDevice(deviceId: string): Promise<ConnectedDevice[]> {
    return invoke<ConnectedDevice[]>('revoke_connected_device', { deviceId });
  }

  async getPendingPairingRequests(): Promise<PendingPairingRequest[]> {
    return invoke<PendingPairingRequest[]>('get_pending_pairing_requests');
  }

  async respondPairingRequest(
    requestId: string,
    approve: boolean,
  ): Promise<PendingPairingRequest[]> {
    return invoke<PendingPairingRequest[]>('respond_pairing_request', { requestId, approve });
  }

  async onPairingRequestsChanged(cb: () => void): Promise<() => void> {
    return listen('pairing-requests-changed', () => cb());
  }

  async onProviderLoginClosed(cb: (provider: ProviderId) => void): Promise<() => void> {
    return listen<ProviderId>('provider-login-closed', (event) => {
      cb(event.payload);
    });
  }

  async takePendingDeepLinks(): Promise<DeepLink[]> {
    return invoke('take_pending_deep_links');
  }

  async onDeepLinkPending(cb: () => void): Promise<() => void> {
    return listen('deep-link-pending', () => cb());
  }

  async fetchPluginFromUrl(manifestUrl: string): Promise<PluginDownload> {
    return invoke('fetch_plugin_from_url', { manifestUrl });
  }

  async onWebviewStateChanged(cb: () => void): Promise<() => void> {
    return listen('webview-state-changed', () => cb());
  }
}

class DemoBridge implements DesktopBridge {
  readonly isTauri = false;

  private trackIndex = 0;
  private eventListeners = new Set<(event: ServerEvent) => void>();
  private sceneParamsCache = new Map<string, Record<string, SceneParamValue>>();

  private snapshot: PlayerSnapshot;
  private demoSleepTimer = 0;

  constructor() {
    for (const manifest of LOCAL_MANIFESTS) {
      this.sceneParamsCache.set(manifest.id, defaultParamsForManifest(manifest));
    }
    const initialManifest = LOCAL_MANIFESTS[0];
    this.snapshot = {
      version: 1,
      provider: 'os-media',
      capabilities: {
        canSeek: true,
        canChangeVolume: true,
        hasLibrary: false,
      },
      track: DEMO_TRACKS[0],
      playback: {
        status: 'playing',
        positionMs: 12000,
        syncedAt: Date.now(),
        volume: 0.78,
        muted: false,
        shuffle: false,
        repeat: 'off',
      },
      scene: {
        sceneId: initialManifest.id,
        params: { ...(this.sceneParamsCache.get(initialManifest.id) ?? {}) },
      },
    };
  }

  private getCurrentPositionMs(now = Date.now()): number {
    const { playback, track } = this.snapshot;
    if (playback.status !== 'playing') {
      return playback.positionMs;
    }
    const elapsed = Math.max(0, now - playback.syncedAt);
    const maxMs = track?.durationMs ?? Number.MAX_SAFE_INTEGER;
    return Math.min(maxMs, playback.positionMs + elapsed);
  }

  private emit(event: ServerEvent): void {
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private emitSnapshot(): void {
    this.snapshot = {
      ...this.snapshot,
      version: this.snapshot.version + 1,
    };
    this.emit({ type: 'state.snapshot', payload: structuredClone(this.snapshot) });
  }

  async getSnapshot(): Promise<PlayerSnapshot> {
    return structuredClone(this.snapshot);
  }

  async getScenesCatalog(): Promise<SceneManifest[]> {
    return structuredClone(LOCAL_MANIFESTS);
  }

  async getPairingInfo(): Promise<PairingInfo> {
    const token = 'demo-token-8492';
    const wsUrl = 'ws://192.168.1.42:7742/ws';
    const httpBaseUrl = 'http://192.168.1.42:7742';
    return {
      deviceName: 'Onda Desktop',
      wsUrl,
      httpBaseUrl,
      token,
      qrPayload: JSON.stringify({ wsUrl, httpBaseUrl, token }),
      qrSvg: createDemoQrSvg(),
    };
  }

  async rotatePairingToken(): Promise<PairingInfo> {
    return this.getPairingInfo();
  }

  async sendCommand(command: ClientCommand): Promise<void> {
    const now = Date.now();
    switch (command.type) {
      case 'playback.toggle': {
        const pos = this.getCurrentPositionMs(now);
        const nextStatus = this.snapshot.playback.status === 'playing' ? 'paused' : 'playing';
        this.snapshot.playback = {
          ...this.snapshot.playback,
          status: nextStatus,
          positionMs: pos,
          syncedAt: now,
        };
        this.emitSnapshot();
        break;
      }
      case 'playback.next': {
        this.trackIndex = (this.trackIndex + 1) % DEMO_TRACKS.length;
        this.snapshot.track = DEMO_TRACKS[this.trackIndex];
        this.snapshot.playback = {
          ...this.snapshot.playback,
          positionMs: 0,
          syncedAt: now,
          status: 'playing',
        };
        this.emitSnapshot();
        break;
      }
      case 'playback.prev': {
        const pos = this.getCurrentPositionMs(now);
        if (pos > 3500) {
          this.snapshot.playback = {
            ...this.snapshot.playback,
            positionMs: 0,
            syncedAt: now,
          };
        } else {
          this.trackIndex = (this.trackIndex - 1 + DEMO_TRACKS.length) % DEMO_TRACKS.length;
          this.snapshot.track = DEMO_TRACKS[this.trackIndex];
          this.snapshot.playback = {
            ...this.snapshot.playback,
            positionMs: 0,
            syncedAt: now,
          };
        }
        this.emitSnapshot();
        break;
      }
      case 'playback.seek': {
        const duration = this.snapshot.track?.durationMs ?? 0;
        const clamped = Math.max(0, Math.min(duration, command.positionMs));
        this.snapshot.playback = {
          ...this.snapshot.playback,
          positionMs: clamped,
          syncedAt: now,
        };
        this.emitSnapshot();
        break;
      }
      case 'playback.volume': {
        this.snapshot.playback = {
          ...this.snapshot.playback,
          volume: Math.max(0, Math.min(1, command.value)),
        };
        this.emitSnapshot();
        break;
      }
      case 'provider.select': {
        this.snapshot.provider = command.provider;
        this.emitSnapshot();
        break;
      }
      case 'scene.select': {
        const target = [...LOCAL_MANIFESTS, ...this.pluginScenes].find(
          (m) => m.id === command.sceneId,
        );
        if (!target) return;
        const cached = this.sceneParamsCache.get(target.id) ?? defaultParamsForManifest(target);
        this.snapshot.scene = {
          sceneId: target.id,
          params: { ...cached },
        };
        this.emitSnapshot();
        break;
      }
      case 'scene.setParam': {
        const updated = {
          ...this.snapshot.scene.params,
          [command.key]: command.value,
        };
        this.sceneParamsCache.set(this.snapshot.scene.sceneId, updated);
        this.snapshot.scene = {
          ...this.snapshot.scene,
          params: updated,
        };
        this.emitSnapshot();
        break;
      }
      case 'state.requestSnapshot': {
        this.emitSnapshot();
        break;
      }
      case 'sleepTimer.set': {
        window.clearTimeout(this.demoSleepTimer);
        const endsAt = command.minutes > 0 ? now + command.minutes * 60_000 : null;
        this.snapshot.sleepTimerEndsAt = endsAt;
        if (endsAt) {
          this.demoSleepTimer = window.setTimeout(() => {
            this.snapshot.sleepTimerEndsAt = null;
            if (this.snapshot.playback.status === 'playing') {
              void this.sendCommand({ type: 'playback.toggle' });
            } else {
              this.emitSnapshot();
            }
          }, endsAt - now);
        }
        this.emitSnapshot();
        break;
      }
    }
  }

  async subscribeEvents(onEvent: (event: ServerEvent) => void): Promise<() => void> {
    this.eventListeners.add(onEvent);

    // Auto-advance track when simulated playback reaches the end
    const timer = window.setInterval(() => {
      if (this.snapshot.playback.status === 'playing' && this.snapshot.track) {
        if (this.getCurrentPositionMs() >= this.snapshot.track.durationMs) {
          void this.sendCommand({ type: 'playback.next' });
        }
      }
    }, 500);

    return () => {
      this.eventListeners.delete(onEvent);
      window.clearInterval(timer);
    };
  }

  private demoWebviewState: WebviewViewState = {
    activeProvider: null,
    defaultProvider: null,
    viewMode: 'custom',
    overlayOccluded: false,
    providers: [
      { id: 'spotify', name: 'Spotify', url: 'https://open.spotify.com', hasSession: false, isLoaded: false },
      { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com', hasSession: false, isLoaded: false },
      { id: 'youtube-music', name: 'YouTube Music', url: 'https://music.youtube.com', hasSession: false, isLoaded: false },
      { id: 'apple-music', name: 'Apple Music', url: 'https://music.apple.com', hasSession: false, isLoaded: false },
      { id: 'amazon-music', name: 'Amazon Music', url: 'https://music.amazon.com/', hasSession: false, isLoaded: false },
      { id: 'tidal', name: 'Tidal', url: 'https://tidal.com/', hasSession: false, isLoaded: false },
      { id: 'deezer', name: 'Deezer', url: 'https://www.deezer.com/', hasSession: false, isLoaded: false },
      { id: 'qobuz', name: 'Qobuz', url: 'https://www.qobuz.com/', hasSession: false, isLoaded: false },
      { id: 'soundcloud', name: 'SoundCloud', url: 'https://soundcloud.com/', hasSession: false, isLoaded: false },
    ],
  };

  async getWebviewState(): Promise<WebviewViewState> {
    return structuredClone(this.demoWebviewState);
  }

  async openProviderLogin(provider: ProviderId): Promise<void> {
    const item = this.demoWebviewState.providers.find((p) => p.id === provider);
    if (item) {
      item.hasSession = true;
      window.open(item.url, '_blank', 'noopener,noreferrer');
    }
  }

  async searchProvider(provider: ProviderId, query: string, fresh: boolean): Promise<void> {
    console.info('[demo] searchProvider', provider, query, fresh);
  }

  async setWebviewViewMode(
    provider: ProviderId | null,
    viewMode: ViewMode,
  ): Promise<WebviewViewState> {
    if (provider) {
      this.demoWebviewState.activeProvider = provider;
    }
    this.demoWebviewState.viewMode = viewMode;
    return structuredClone(this.demoWebviewState);
  }

  async setWebviewOccluded(occluded: boolean): Promise<void> {
    this.demoWebviewState.overlayOccluded = occluded;
  }

  async captureProviderStill(): Promise<string | null> {
    return null;
  }

  async openDetachedVisualizer(): Promise<void> {
    window.open('?detached=1', '_blank');
  }

  async openMiniplayer(): Promise<void> {
    window.open('?miniplayer=1', '_blank');
  }

  async openPluginWindow(options: PluginWindowOpenOptions): Promise<void> {
    const query = new URLSearchParams({
      pluginWindow: options.pluginId,
      window: options.windowId,
      top: options.alwaysOnTop ? '1' : '0',
    });
    window.open(`?${query}`, `plugin-window-${options.pluginId}:${options.windowId}`,
      `width=${options.width ?? 320},height=${options.height ?? 240}`);
  }

  async closePluginWindows(): Promise<void> {
    // No modo demonstração as janelas são do navegador; o usuário fecha.
  }

  async setPluginPageStyle(): Promise<void> {
    // Sem páginas de fonte no modo demonstração.
  }

  async removePluginPageStyles(): Promise<void> {}

  async focusMainWindow(): Promise<void> {
    window.focus();
  }

  async clearProviderSession(provider: ProviderId): Promise<WebviewViewState> {
    const item = this.demoWebviewState.providers.find((p) => p.id === provider);
    if (item) {
      item.hasSession = false;
      item.isLoaded = false;
    }
    if (this.demoWebviewState.activeProvider === provider) {
      this.demoWebviewState.viewMode = 'custom';
    }
    return structuredClone(this.demoWebviewState);
  }

  private demoGeneralSettings: GeneralSettings = {
    hideToTrayOnClose: false,
    notifyOnTrackChange: false,
    launchAtStartup: false,
    preventSleep: false,
    language: 'pt-BR',
  };

  private demoAppearanceSettings: AppearanceSettings = {
    pageZoom: 1.0,
    headerProviderIconOnly: false,
  };
  private demoIntegrationSettings: IntegrationSettings = {
    discordRichPresence: false,
    mcpEnabled: false,
    mcpToken: '',
  };
  private demoShortcutSettings: ShortcutSettings = {
    doubleTapPlayPauseWindow: false,
  };
  private demoPlaybackSettings: PlaybackSettings = {
    taskbarProgress: false,
  };

  async setDefaultProvider(provider: ProviderId | null): Promise<WebviewViewState> {
    this.demoWebviewState.defaultProvider = provider;
    return structuredClone(this.demoWebviewState);
  }

  async getGeneralSettings(): Promise<GeneralSettings> {
    return structuredClone(this.demoGeneralSettings);
  }

  async setGeneralSettings(general: GeneralSettings): Promise<GeneralSettings> {
    this.demoGeneralSettings = structuredClone(general);
    return structuredClone(this.demoGeneralSettings);
  }

  async getAppearanceSettings(): Promise<AppearanceSettings> {
    return structuredClone(this.demoAppearanceSettings);
  }

  async setAppearanceSettings(appearance: AppearanceSettings): Promise<AppearanceSettings> {
    this.demoAppearanceSettings = {
      pageZoom: Math.max(0.5, Math.min(2.0, appearance.pageZoom)),
      headerProviderIconOnly: Boolean(appearance.headerProviderIconOnly),
    };
    return structuredClone(this.demoAppearanceSettings);
  }

  async getIntegrationSettings(): Promise<IntegrationSettings> {
    return structuredClone(this.demoIntegrationSettings);
  }

  async setIntegrationSettings(integrations: IntegrationSettings): Promise<IntegrationSettings> {
    this.demoIntegrationSettings = structuredClone(integrations);
    if (this.demoIntegrationSettings.mcpEnabled && !this.demoIntegrationSettings.mcpToken) {
      this.demoIntegrationSettings.mcpToken = 'onda_mcp_demo_token';
    }
    return structuredClone(this.demoIntegrationSettings);
  }

  async getMcpInfo(): Promise<McpInfo> {
    return {
      enabled: this.demoIntegrationSettings.mcpEnabled,
      url: 'http://127.0.0.1:48721/mcp',
      token: this.demoIntegrationSettings.mcpToken,
      command: 'C:\\Program Files\\Onda\\onda.exe',
    };
  }

  async rotateMcpToken(): Promise<McpInfo> {
    this.demoIntegrationSettings.mcpToken = `onda_mcp_demo_${Date.now().toString(36)}`;
    return this.getMcpInfo();
  }

  async getShortcutSettings(): Promise<ShortcutSettings> {
    return structuredClone(this.demoShortcutSettings);
  }

  async setShortcutSettings(shortcuts: ShortcutSettings): Promise<ShortcutSettings> {
    this.demoShortcutSettings = { ...structuredClone(shortcuts), hotkeys: this.demoShortcutSettings.hotkeys };
    return structuredClone(this.demoShortcutSettings);
  }

  async openDeveloperDocs(): Promise<void> {
    // Mesmo endereço do DEVELOPER_DOCS_URL no Rust.
    window.open('https://github.com/adlerluiz/onda/wiki', '_blank', 'noopener,noreferrer');
  }

  async setHotkey(action: string, accelerator: string | null): Promise<ShortcutSettings> {
    const hotkeys = { ...(this.demoShortcutSettings.hotkeys ?? {}) };
    if (accelerator) {
      const parts = accelerator.split('+');
      const key = parts[parts.length - 1];
      if (parts.length === 1 && !/^(F\d+|Media|AudioVolume)/.test(key)) throw 'needsModifier';
      const other = Object.entries(hotkeys).find(([a, acc]) => a !== action && acc === accelerator);
      if (other) throw `conflict:${other[0]}`;
      hotkeys[action] = accelerator;
    } else {
      delete hotkeys[action];
    }
    this.demoShortcutSettings = { ...this.demoShortcutSettings, hotkeys };
    return structuredClone(this.demoShortcutSettings);
  }

  async getPlaybackSettings(): Promise<PlaybackSettings> {
    return structuredClone(this.demoPlaybackSettings);
  }

  async setPlaybackSettings(playback: PlaybackSettings): Promise<PlaybackSettings> {
    this.demoPlaybackSettings = structuredClone(playback);
    return structuredClone(this.demoPlaybackSettings);
  }

  async listAudioOutputDevices(): Promise<string[]> {
    return [];
  }

  private readMockPlugins(): InstalledPluginInfo[] {
    try {
      const raw = localStorage.getItem('onda_mock_plugins_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as InstalledPluginInfo[]) : [];
    } catch {
      return [];
    }
  }

  private writeMockPlugins(list: InstalledPluginInfo[]): void {
    try {
      localStorage.setItem('onda_mock_plugins_v1', JSON.stringify(list));
    } catch {
      // ignore storage errors
    }
  }

  private pluginScenes: SceneManifest[] = [];

  async setPluginScenes(scenes: SceneManifest[]): Promise<void> {
    this.pluginScenes = structuredClone(scenes);
  }

  async listPlugins(): Promise<InstalledPluginInfo[]> {
    return structuredClone(this.readMockPlugins());
  }

  async installPlugin(manifestJson: string, entryCode: string): Promise<InstalledPluginInfo> {
    const manifest = JSON.parse(manifestJson) as PluginManifest;
    if (!manifest.id || !manifest.name || !manifest.version || !manifest.entry) {
      throw new Error('Invalid plugin manifest.json');
    }
    const item: InstalledPluginInfo = {
      manifest,
      entryCode,
      enabled: true,
      installDir: `mock://${manifest.id}`,
    };
    const list = this.readMockPlugins().filter((p) => p.manifest.id !== manifest.id);
    list.push(item);
    this.writeMockPlugins(list);
    return structuredClone(item);
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<InstalledPluginInfo[]> {
    const list = this.readMockPlugins().map((p) =>
      p.manifest.id === pluginId ? { ...p, enabled } : p,
    );
    this.writeMockPlugins(list);
    return structuredClone(list);
  }

  async uninstallPlugin(pluginId: string): Promise<InstalledPluginInfo[]> {
    const list = this.readMockPlugins().filter((p) => p.manifest.id !== pluginId);
    this.writeMockPlugins(list);
    return structuredClone(list);
  }

  async getConnectedDevices(): Promise<ConnectedDevice[]> {
    // Para testar a tela no navegador: localStorage.onda_mock_devices_v1 = JSON de ConnectedDevice[].
    try {
      return JSON.parse(localStorage.getItem('onda_mock_devices_v1') ?? '[]') as ConnectedDevice[];
    } catch {
      return [];
    }
  }

  private mockTelemetryCleared = false;

  async clearTelemetryDashboard(): Promise<void> {
    this.mockTelemetryCleared = true;
    this.demoInsights = [];
  }

  private demoInsights: SavedInsight[] = [
    {
      id: 2,
      text: [
        'Ainda são poucos dados: isto é um retrato, não um hábito.',
        '',
        '- **Madrugada em peso:** 64% da escuta foi entre 0h e 6h, com pico às 4h.',
        '- **Muita variedade:** foram 111 faixas de 102 artistas, e nenhum passou de 5% do tempo.',
        '- **A mais repetida:** "Let It Happen (OMNOM Remix)" tocou 6 vezes.',
        '- **Poucos pulos:** menos de 10% das reproduções.',
        '',
        'Com mais alguns dias de uso, já dá para ver se a madrugada é mesmo um padrão seu e comparar com a semana anterior.',
      ].join('\n'),
      days: 7,
      provider: null,
      createdAtMs: Date.now() - 3_600_000,
    },
    {
      id: 1,
      text: 'Você ouviu 2h10 de música hoje, quase tudo no Spotify.',
      days: 0,
      provider: 'spotify',
      createdAtMs: Date.now() - 2 * 86_400_000,
    },
  ];

  async getSavedInsights(): Promise<SavedInsight[]> {
    return structuredClone(this.demoInsights);
  }

  async deleteSavedInsight(id: number): Promise<void> {
    this.demoInsights = this.demoInsights.filter((item) => item.id !== id);
  }

  async onInsightsChanged(): Promise<() => void> {
    return () => undefined;
  }

  async onCommandPaletteRequested(): Promise<() => void> {
    return () => undefined;
  }

  async getAudioCaptureStatus(): Promise<AudioCaptureStatus> {
    return 'ok';
  }

  async onAudioCaptureStatus(): Promise<() => void> {
    return () => undefined;
  }

  async getTelemetryDashboard(
    days?: number | null,
    provider?: string | null,
  ): Promise<TelemetryDashboard> {
    if (this.mockTelemetryCleared) {
      return {
        totalPlays: 0,
        completedPlays: 0,
        skippedPlays: 0,
        likedPlays: 0,
        totalListenedMs: 0,
        uniqueTracks: 0,
        uniqueArtists: 0,
        prevTotalPlays: null,
        prevCompletedPlays: null,
        prevSkippedPlays: null,
        prevTotalListenedMs: null,
        prevUniqueArtists: null,
        shufflePlays: 0,
        repeatTrackPlays: 0,
        repeatContextPlays: 0,
        activeDays: 0,
        currentStreakDays: 0,
        newTracksCount: 0,
        newArtistsCount: 0,
        topTracks: [],
        topArtists: [],
        byProvider: [],
        byHour: Array.from({ length: 24 }, (_, hour) => ({
          hour,
          playCount: 0,
          totalListenedMs: 0,
        })),
        byWeekday: Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          playCount: 0,
          totalListenedMs: 0,
        })),
        loyalArtists: [],
        mostSkippedTracks: [],
        recentPlays: [],
      };
    }
    const baseScale = days === 0 ? 0.14 : days === 7 ? 0.35 : days === 30 ? 0.75 : 1;
    const providerScale = provider ? 0.55 : 1;
    const scale = baseScale * providerScale;
    const now = Date.now();
    const byHour: HourStat[] = Array.from({ length: 24 }, (_, hour) => {
      const peak = hour >= 14 && hour <= 22 ? 4 : hour >= 9 && hour < 14 ? 2 : 0;
      const playCount =
        days === 0
          ? hour >= 18 && hour <= 21
            ? 2
            : hour === 15
              ? 1
              : 0
          : Math.round(peak * scale + (hour % 3 === 0 ? 1 : 0));
      return {
        hour,
        playCount,
        totalListenedMs: playCount * 195_000,
      };
    });
    const byWeekday: WeekdayStat[] = Array.from({ length: 7 }, (_, weekday) => {
      const playCount = Math.max(0, Math.round((weekday === 5 || weekday === 6 ? 8 : 5) * scale));
      return {
        weekday,
        playCount,
        totalListenedMs: playCount * 195_000,
      };
    });
    const allRecent: RecentPlayEvent[] = [
      {
        id: 1,
        trackHash: 'mock-1',
        title: DEMO_TRACKS[0].title,
        artist: DEMO_TRACKS[0].artist,
        album: DEMO_TRACKS[0].album ?? null,
        coverUrl: DEMO_TRACKS[0].coverUrl ?? null,
        provider: 'spotify',
        durationMs: DEMO_TRACKS[0].durationMs,
        listenedMs: DEMO_TRACKS[0].durationMs,
        completionPct: 1,
        completed: true,
        skipped: false,
        liked: true,
        shuffle: true,
        repeatMode: 'off',
        startedAtMs: now - 300_000,
        endedAtMs: now - 86_000,
      },
      {
        id: 2,
        trackHash: 'mock-2',
        title: DEMO_TRACKS[1].title,
        artist: DEMO_TRACKS[1].artist,
        album: DEMO_TRACKS[1].album ?? null,
        coverUrl: DEMO_TRACKS[1].coverUrl ?? null,
        provider: 'youtube-music',
        durationMs: DEMO_TRACKS[1].durationMs,
        listenedMs: 14_000,
        completionPct: 0.08,
        completed: false,
        skipped: true,
        liked: false,
        shuffle: false,
        repeatMode: 'context',
        startedAtMs: now - 620_000,
        endedAtMs: now - 606_000,
      },
    ];
    const recentPlays = provider ? allRecent.filter((r) => r.provider === provider) : allRecent;
    const allProviders: ProviderStat[] = [
      { provider: 'spotify', playCount: Math.round(22 * baseScale), totalListenedMs: Math.round(4_400_000 * baseScale) },
      { provider: 'youtube-music', playCount: Math.round(14 * baseScale), totalListenedMs: Math.round(2_820_000 * baseScale) },
      { provider: 'tidal', playCount: Math.round(6 * baseScale), totalListenedMs: Math.round(1_200_000 * baseScale) },
    ];
    const totalPlays = Math.max(1, Math.round(42 * scale));
    const completedPlays = Math.max(1, Math.round(31 * scale));
    const skippedPlays = Math.round(6 * scale);
    const totalListenedMs = Math.round(8_420_000 * scale);
    const hasPrev = days !== null && days !== undefined;
    return {
      totalPlays,
      completedPlays,
      skippedPlays,
      likedPlays: Math.max(1, Math.round(14 * scale)),
      totalListenedMs,
      uniqueTracks: Math.max(1, Math.round(24 * scale)),
      uniqueArtists: Math.max(1, Math.round(13 * scale)),
      prevTotalPlays: hasPrev ? Math.max(1, Math.round(totalPlays * 0.85)) : null,
      prevCompletedPlays: hasPrev ? Math.max(1, Math.round(completedPlays * 0.82)) : null,
      prevSkippedPlays: hasPrev ? Math.round(skippedPlays * 1.15) : null,
      prevTotalListenedMs: hasPrev ? Math.round(totalListenedMs * 0.88) : null,
      prevUniqueArtists: hasPrev ? Math.max(1, Math.round(11 * scale)) : null,
      shufflePlays: Math.round(totalPlays * 0.45),
      repeatTrackPlays: Math.round(totalPlays * 0.08),
      repeatContextPlays: Math.round(totalPlays * 0.22),
      activeDays: days === 0 ? 1 : days === 7 ? 6 : 18,
      currentStreakDays: 5,
      newTracksCount: Math.max(1, Math.round(9 * scale)),
      newArtistsCount: Math.max(1, Math.round(4 * scale)),
      topTracks: [
        {
          trackHash: 'mock-1',
          title: DEMO_TRACKS[0].title,
          artist: DEMO_TRACKS[0].artist,
          coverUrl: DEMO_TRACKS[0].coverUrl ?? null,
          playCount: Math.max(1, Math.round(9 * scale)),
          totalListenedMs: Math.round(1_890_000 * scale),
        },
        {
          trackHash: 'mock-2',
          title: DEMO_TRACKS[1].title,
          artist: DEMO_TRACKS[1].artist,
          coverUrl: DEMO_TRACKS[1].coverUrl ?? null,
          playCount: Math.max(1, Math.round(6 * scale)),
          totalListenedMs: Math.round(1_240_000 * scale),
        },
      ],
      topArtists: [
        {
          artist: DEMO_TRACKS[0].artist,
          playCount: Math.max(1, Math.round(12 * scale)),
          totalListenedMs: Math.round(2_420_000 * scale),
        },
        {
          artist: DEMO_TRACKS[1].artist,
          playCount: Math.max(1, Math.round(8 * scale)),
          totalListenedMs: Math.round(1_610_000 * scale),
        },
      ],
      byProvider: provider ? allProviders.filter((p) => p.provider === provider) : allProviders,
      byHour,
      byWeekday,
      loyalArtists: [
        {
          artist: DEMO_TRACKS[0].artist,
          playCount: Math.max(1, Math.round(12 * scale)),
          completedPlays: Math.max(1, Math.round(11 * scale)),
          completionRate: 0.92,
          totalListenedMs: Math.round(2_420_000 * scale),
        },
      ],
      mostSkippedTracks: [
        {
          trackHash: 'mock-2',
          title: DEMO_TRACKS[1].title,
          artist: DEMO_TRACKS[1].artist,
          coverUrl: DEMO_TRACKS[1].coverUrl ?? null,
          skipCount: Math.max(1, Math.round(3 * scale)),
          playCount: Math.max(1, Math.round(6 * scale)),
        },
      ],
      recentPlays,
    };
  }

  async exportTelemetryData(
    format: 'json' | 'csv',
    days?: number | null,
    provider?: string | null,
  ): Promise<string> {
    const data = await this.getTelemetryDashboard(days, provider);
    if (format === 'json') {
      return JSON.stringify(data, null, 2);
    }
    const header = 'id,title,artist,provider,durationMs,listenedMs,completed,skipped,liked,endedAtMs';
    const rows = data.recentPlays.map((r) =>
      [
        r.id,
        JSON.stringify(r.title),
        JSON.stringify(r.artist),
        r.provider,
        r.durationMs,
        r.listenedMs,
        r.completed,
        r.skipped,
        r.liked,
        r.endedAtMs,
      ].join(','),
    );
    return [header, ...rows].join('\n');
  }

  async revokeConnectedDevice(_deviceId: string): Promise<ConnectedDevice[]> {
    return [];
  }

  async getPendingPairingRequests(): Promise<PendingPairingRequest[]> {
    try {
      return JSON.parse(localStorage.getItem('onda_mock_pairing_v1') ?? '[]') as PendingPairingRequest[];
    } catch {
      return [];
    }
  }

  async respondPairingRequest(
    _requestId: string,
    _approve: boolean,
  ): Promise<PendingPairingRequest[]> {
    return [];
  }

  async onPairingRequestsChanged(_cb: () => void): Promise<() => void> {
    return () => {};
  }

  async onProviderLoginClosed(_cb: (provider: ProviderId) => void): Promise<() => void> {
    return () => {};
  }

  async takePendingDeepLinks(): Promise<DeepLink[]> {
    // No navegador, ?installPlugin=<url> simula um link onda://plugins/install.
    const url = new URLSearchParams(window.location.search).get('installPlugin');
    if (!url || sessionStorage.getItem('onda_demo_link_done') === url) return [];
    sessionStorage.setItem('onda_demo_link_done', url);
    return [{ kind: 'plugin-install', manifestUrl: url }];
  }

  async onDeepLinkPending(): Promise<() => void> {
    return () => undefined;
  }

  async fetchPluginFromUrl(manifestUrl: string): Promise<PluginDownload> {
    const manifestJson = await (await fetch(manifestUrl)).text();
    const manifest = JSON.parse(manifestJson) as PluginManifest;
    const entryCode = await (await fetch(new URL(manifest.entry, manifestUrl))).text();
    const installed = (await this.listPlugins()).find((p) => p.manifest.id === manifest.id);
    return {
      manifest,
      manifestJson,
      entryCode,
      sourceHost: new URL(manifestUrl).host,
      installedVersion: installed?.manifest.version ?? null,
    };
  }

  async onWebviewStateChanged(_cb: () => void): Promise<() => void> {
    return () => {};
  }

  async subscribeAudio(onFrame: (frame: AudioFrame) => void): Promise<() => void> {
    let rafId = 0;
    let lastBeatTime = 0;
    let energySmooth = 0;
    const binCount = 64;
    const bins = new Array<number>(binCount).fill(0);

    const tick = (nowMs: number) => {
      const isPlaying = this.snapshot.playback.status === 'playing';
      const t = nowMs * 0.001;
      const targetEnergy = isPlaying ? this.snapshot.playback.volume * (0.55 + 0.45 * Math.sin(t * 0.7)) : 0;
      energySmooth += (targetEnergy - energySmooth) * 0.12;

      // 122 BPM synthetic pulse
      const beatIntervalMs = 60000 / 122;
      const isBeat = isPlaying && nowMs - lastBeatTime >= beatIntervalMs;
      if (isBeat) {
        lastBeatTime = nowMs;
      }

      const beatPhase = Math.max(0, 1 - (nowMs - lastBeatTime) / 220);
      const bass = isPlaying
        ? Math.min(1, (0.28 + 0.52 * Math.pow(beatPhase, 1.8) + 0.15 * Math.sin(t * 2.3)) * energySmooth)
        : energySmooth * 0.1;
      const mid = isPlaying
        ? Math.min(1, (0.26 + 0.28 * Math.sin(t * 4.1 + 1.2) + 0.16 * Math.cos(t * 7.3)) * energySmooth)
        : energySmooth * 0.1;
      const treble = isPlaying
        ? Math.min(1, (0.18 + 0.26 * Math.abs(Math.sin(t * 9.7)) + 0.15 * beatPhase) * energySmooth)
        : energySmooth * 0.08;
      const rms = Math.min(1, bass * 0.45 + mid * 0.35 + treble * 0.2);

      for (let i = 0; i < binCount; i++) {
        const norm = i / (binCount - 1);
        const band = norm < 0.25 ? bass : norm < 0.65 ? mid : treble;
        const wave = 0.65 + 0.35 * Math.sin(t * (3.5 + norm * 10) + i * 0.45);
        const targetBin = Math.max(0, Math.min(1, band * wave));
        bins[i] += (targetBin - bins[i]) * 0.35;
      }

      onFrame({
        timestamp: Date.now(),
        rms,
        bass,
        mid,
        treble,
        isBeat,
        bins: bins.slice(),
      });

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export const bridge: DesktopBridge = isTauriEnvironment()
  ? new TauriBridge()
  : new DemoBridge();
