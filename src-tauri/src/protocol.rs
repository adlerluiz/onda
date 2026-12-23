use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ProviderId {
    OsMedia,
    Spotify,
    Youtube,
    YoutubeMusic,
    AppleMusic,
    AmazonMusic,
    Tidal,
    Deezer,
    Qobuz,
    Soundcloud,
    Local,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PlaybackStatus {
    Playing,
    Paused,
    Stopped,
    Buffering,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ColorPalette {
    pub dominant: String,
    pub vibrant: String,
    pub muted: String,
    pub text_on_dominant: String,
}

impl Default for ColorPalette {
    fn default() -> Self {
        Self {
            dominant: "#12121a".to_string(),
            vibrant: "#6366f1".to_string(),
            muted: "#334155".to_string(),
            text_on_dominant: "#ffffff".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LyricLine {
    #[ts(type = "number")]
    pub time_ms: u64,
    pub text: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TrackMetadata {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[ts(optional)]
    pub album: Option<String>,
    #[ts(optional)]
    pub cover_url: Option<String>,
    #[ts(type = "number")]
    pub duration_ms: u64,
    pub palette: ColorPalette,
    #[ts(optional)]
    pub lyrics: Option<Vec<LyricLine>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum RepeatMode {
    Off,
    Track,
    Context,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    pub status: PlaybackStatus,
    #[ts(type = "number")]
    pub position_ms: u64,
    #[ts(type = "number")]
    pub synced_at: u64,
    pub volume: f64,
    pub muted: bool,
    pub shuffle: bool,
    pub repeat: RepeatMode,
    #[serde(default)]
    pub liked: bool,
    /// Anúncio tocando no lugar da música (ex.: YouTube sem Premium). Enquanto existir, a faixa
    /// e a posição ficam paradas na música e o tempo que corre é o do anúncio.
    #[serde(default)]
    #[ts(optional)]
    pub ad: Option<AdState>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AdState {
    /// Posição e duração do anúncio (não da música).
    #[ts(type = "number")]
    pub position_ms: u64,
    #[ts(type = "number")]
    pub duration_ms: u64,
    /// O site já mostra o botão de pular.
    #[serde(default)]
    pub skippable: bool,
    /// Quanto falta para poder pular, quando o site informa.
    #[serde(default)]
    #[ts(optional, type = "number")]
    pub skip_in_ms: Option<u64>,
    /// "1 de 2": posição do anúncio no bloco, quando o site informa.
    #[serde(default)]
    #[ts(optional)]
    pub index: Option<u32>,
    #[serde(default)]
    #[ts(optional)]
    pub count: Option<u32>,
}

impl Default for PlaybackState {
    fn default() -> Self {
        Self {
            status: PlaybackStatus::Stopped,
            position_ms: 0,
            synced_at: 0,
            volume: 1.0,
            muted: false,
            shuffle: false,
            repeat: RepeatMode::Off,
            liked: false,
            ad: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(untagged)]
pub enum SceneParamValue {
    Number(f64),
    String(String),
    Bool(bool),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ActiveSceneState {
    pub scene_id: String,
    pub params: HashMap<String, SceneParamValue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub can_seek: bool,
    pub can_change_volume: bool,
    pub has_library: bool,
}

impl Default for ProviderCapabilities {
    fn default() -> Self {
        Self {
            can_seek: false,
            can_change_volume: false,
            has_library: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub id: String,
    pub title: String,
    pub artist: String,
    #[ts(optional)]
    pub cover_url: Option<String>,
    #[ts(optional)]
    #[ts(type = "number")]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub is_current: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PlayerSnapshot {
    #[ts(type = "number")]
    pub version: u64,
    pub provider: ProviderId,
    pub capabilities: ProviderCapabilities,
    pub track: Option<TrackMetadata>,
    pub playback: PlaybackState,
    pub scene: ActiveSceneState,
    #[serde(default)]
    pub queue: Vec<QueueItem>,
    /// Timer para dormir: hora (ms desde 1970) em que a música será pausada.
    #[serde(default)]
    #[ts(type = "number | null")]
    pub sleep_timer_ends_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AudioFrame {
    #[ts(type = "number")]
    pub timestamp: u64,
    pub rms: f32,
    pub bass: f32,
    pub mid: f32,
    pub treble: f32,
    pub is_beat: bool,
    pub bins: Vec<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum WindowMode {
    Standard,
    Fullscreen,
    MiniOverlay,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WindowSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WindowProfile {
    pub mode: WindowMode,
    pub decorations: bool,
    pub transparent: bool,
    pub always_on_top: bool,
    #[ts(optional)]
    pub default_size: Option<WindowSize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SceneParamSelectOption {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SceneParamSchema {
    #[serde(rename_all = "camelCase")]
    Range {
        key: String,
        label: String,
        min: f64,
        max: f64,
        step: f64,
        default: f64,
    },
    #[serde(rename_all = "camelCase")]
    Boolean {
        key: String,
        label: String,
        default: bool,
    },
    #[serde(rename_all = "camelCase")]
    Select {
        key: String,
        label: String,
        options: Vec<SceneParamSelectOption>,
        default: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SceneManifest {
    pub id: String,
    pub name: String,
    pub description: String,
    pub requires_audio_fft: bool,
    pub window: WindowProfile,
    pub params_schema: Vec<SceneParamSchema>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClientCommand {
    #[serde(rename = "playback.toggle")]
    PlaybackToggle,
    #[serde(rename = "playback.next")]
    PlaybackNext,
    #[serde(rename = "playback.prev")]
    PlaybackPrev,
    #[serde(rename = "playback.seek", rename_all = "camelCase")]
    PlaybackSeek {
        #[ts(type = "number")]
        position_ms: u64,
    },
    #[serde(rename = "playback.volume", rename_all = "camelCase")]
    PlaybackVolume { value: f64 },
    #[serde(rename = "playback.repeat")]
    PlaybackRepeat,
    #[serde(rename = "playback.shuffle")]
    PlaybackShuffle,
    #[serde(rename = "playback.like")]
    PlaybackLike,
    #[serde(rename = "provider.select", rename_all = "camelCase")]
    ProviderSelect { provider: ProviderId },
    #[serde(rename = "scene.select", rename_all = "camelCase")]
    SceneSelect { scene_id: String },
    #[serde(rename = "scene.setParam", rename_all = "camelCase")]
    SceneSetParam { key: String, value: SceneParamValue },
    #[serde(rename = "state.requestSnapshot")]
    StateRequestSnapshot,
    #[serde(rename = "queue.open")]
    QueueOpen,
    /// Pausa a música daqui a `minutes` minutos; 0 cancela.
    #[serde(rename = "sleepTimer.set", rename_all = "camelCase")]
    SleepTimerSet { minutes: u32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerEvent {
    #[serde(rename = "state.snapshot", rename_all = "camelCase")]
    StateSnapshot { payload: PlayerSnapshot },
    #[serde(rename = "state.playback", rename_all = "camelCase")]
    StatePlayback { payload: PlaybackState },
    #[serde(rename = "state.track", rename_all = "camelCase")]
    StateTrack { payload: Option<TrackMetadata> },
    #[serde(rename = "state.scene", rename_all = "camelCase")]
    StateScene { payload: ActiveSceneState },
    #[serde(rename = "scenes.catalog", rename_all = "camelCase")]
    ScenesCatalog { payload: Vec<SceneManifest> },
    #[serde(rename = "error", rename_all = "camelCase")]
    Error { code: String, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    pub device_name: String,
    pub ws_url: String,
    pub http_base_url: String,
    pub token: String,
    pub qr_payload: String,
    pub qr_svg: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_bindings() {
        let out_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("ts-bindings");
        std::fs::create_dir_all(&out_dir).expect("create bindings dir");

        ProviderId::export_all_to(&out_dir).expect("export ProviderId");
        PlaybackStatus::export_all_to(&out_dir).expect("export PlaybackStatus");
        ColorPalette::export_all_to(&out_dir).expect("export ColorPalette");
        LyricLine::export_all_to(&out_dir).expect("export LyricLine");
        TrackMetadata::export_all_to(&out_dir).expect("export TrackMetadata");
        RepeatMode::export_all_to(&out_dir).expect("export RepeatMode");
        PlaybackState::export_all_to(&out_dir).expect("export PlaybackState");
        AdState::export_all_to(&out_dir).expect("export AdState");
        SceneParamValue::export_all_to(&out_dir).expect("export SceneParamValue");
        ActiveSceneState::export_all_to(&out_dir).expect("export ActiveSceneState");
        ProviderCapabilities::export_all_to(&out_dir).expect("export ProviderCapabilities");
        QueueItem::export_all_to(&out_dir).expect("export QueueItem");
        PlayerSnapshot::export_all_to(&out_dir).expect("export PlayerSnapshot");
        AudioFrame::export_all_to(&out_dir).expect("export AudioFrame");
        WindowMode::export_all_to(&out_dir).expect("export WindowMode");
        WindowSize::export_all_to(&out_dir).expect("export WindowSize");
        WindowProfile::export_all_to(&out_dir).expect("export WindowProfile");
        SceneParamSelectOption::export_all_to(&out_dir).expect("export SceneParamSelectOption");
        SceneParamSchema::export_all_to(&out_dir).expect("export SceneParamSchema");
        SceneManifest::export_all_to(&out_dir).expect("export SceneManifest");
        ClientCommand::export_all_to(&out_dir).expect("export ClientCommand");
        ServerEvent::export_all_to(&out_dir).expect("export ServerEvent");
        PairingInfo::export_all_to(&out_dir).expect("export PairingInfo");
    }

    #[test]
    fn client_command_serde_roundtrip() {
        let cmd = ClientCommand::SceneSetParam {
            key: "starDensity".to_string(),
            value: SceneParamValue::Number(0.85),
        };
        let json = serde_json::to_value(&cmd).unwrap();
        assert_eq!(json["type"], "scene.setParam");
        assert_eq!(json["key"], "starDensity");
        assert_eq!(json["value"], 0.85);

        let seek = ClientCommand::PlaybackSeek { position_ms: 12000 };
        let seek_json = serde_json::to_value(&seek).unwrap();
        assert_eq!(seek_json["type"], "playback.seek");
        assert_eq!(seek_json["positionMs"], 12000);
    }

    #[test]
    fn server_event_serde_roundtrip() {
        let ev = ServerEvent::Error {
            code: "UNAUTHORIZED".to_string(),
            message: "Invalid token".to_string(),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "error");
        assert_eq!(json["code"], "UNAUTHORIZED");
        assert_eq!(json["message"], "Invalid token");
    }
}
