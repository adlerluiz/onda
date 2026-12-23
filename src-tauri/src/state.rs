use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, RwLock};

use crate::protocol::{
    ActiveSceneState, PlaybackState, PlayerSnapshot, ProviderCapabilities, ProviderId, QueueItem,
    SceneManifest, SceneParamSchema, SceneParamSelectOption, SceneParamValue, ServerEvent,
    TrackMetadata, WindowMode, WindowProfile, WindowSize,
};
use crate::window::PairedDeviceRecord;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedDevice {
    pub id: String,
    pub name: String,
    pub ip: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_agent: Option<String>,
    pub transport: String,
    pub paired: bool,
    pub online: bool,
    pub connected_at: u64,
    pub last_seen_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingPairingRequest {
    pub request_id: String,
    pub device_id: String,
    pub device_name: String,
    pub ip: String,
    pub code: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProviderItem {
    pub id: ProviderId,
    pub name: String,
    pub url: String,
    pub accent: String,
    pub icon_svg: String,
    pub logged_in: bool,
    pub is_default: bool,
    pub is_active: bool,
    pub is_loaded: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteProvidersState {
    pub active_provider: Option<ProviderId>,
    pub default_provider: Option<ProviderId>,
    pub providers: Vec<RemoteProviderItem>,
}

#[derive(Debug, Clone)]
pub struct PcmChunk {
    pub sample_rate: u32,
    pub channels: u16,
    pub data: Arc<[u8]>,
}

#[derive(Clone)]
pub struct AppState {
    pub snapshot: Arc<RwLock<PlayerSnapshot>>,
    pub events_tx: broadcast::Sender<ServerEvent>,
    pub scenes: Vec<SceneManifest>,
    pub dynamic_scenes: Arc<RwLock<Vec<SceneManifest>>>,
    pub covers: Arc<RwLock<HashMap<String, (String, Vec<u8>)>>>,
    pub fft_enabled: Arc<AtomicBool>,
    pub pcm_tx: broadcast::Sender<PcmChunk>,
    pub audio_stream_clients: Arc<AtomicUsize>,
    pub pairing_token: Arc<RwLock<String>>,
    pub http_port: Arc<RwLock<u16>>,
    pub connected_devices: Arc<RwLock<HashMap<String, ConnectedDevice>>>,
    /// WebSockets abertos por aparelho: o mesmo celular usa um para controle e outro para áudio.
    device_sockets: Arc<RwLock<HashMap<String, usize>>>,
    pub paired_devices: Arc<RwLock<HashMap<String, PairedDeviceRecord>>>,
    pub pending_pairing: Arc<RwLock<HashMap<String, PendingPairingRequest>>>,
    pub pairing_notify_tx: broadcast::Sender<()>,
    pub device_connected_tx: broadcast::Sender<ConnectedDevice>,
    pub revoked_devices: Arc<RwLock<HashSet<String>>>,
    pub revoke_tx: broadcast::Sender<String>,
    pub providers_state: Arc<RwLock<RemoteProvidersState>>,
    /// Busca e reprodução de faixas no provedor ativo.
    pub catalog: crate::providers::catalog::Catalog,
    /// Muda a cada timer novo ou cancelado; o timer antigo confere antes de pausar.
    sleep_timer_generation: Arc<std::sync::atomic::AtomicU64>,
}

impl AppState {
    pub fn new(pairing_token: String) -> Self {
        let scenes = default_scenes();
        let initial_scene_manifest = &scenes[0];
        let initial_fft = initial_scene_manifest.requires_audio_fft;
        let initial_scene = ActiveSceneState {
            scene_id: initial_scene_manifest.id.clone(),
            params: default_params_for_scene(initial_scene_manifest),
        };

        let snapshot = PlayerSnapshot {
            version: 1,
            provider: ProviderId::OsMedia,
            capabilities: ProviderCapabilities::default(),
            track: None,
            playback: PlaybackState::default(),
            scene: initial_scene,
            queue: Vec::new(),
            sleep_timer_ends_at: None,
        };

        let (events_tx, _) = broadcast::channel(128);
        let (pcm_tx, _) = broadcast::channel(64);
        let (revoke_tx, _) = broadcast::channel(32);
        let (pairing_notify_tx, _) = broadcast::channel(32);
        let (device_connected_tx, _) = broadcast::channel(32);

        Self {
            snapshot: Arc::new(RwLock::new(snapshot)),
            events_tx,
            scenes,
            dynamic_scenes: Arc::new(RwLock::new(Vec::new())),
            covers: Arc::new(RwLock::new(HashMap::new())),
            fft_enabled: Arc::new(AtomicBool::new(initial_fft)),
            pcm_tx,
            audio_stream_clients: Arc::new(AtomicUsize::new(0)),
            pairing_token: Arc::new(RwLock::new(pairing_token)),
            http_port: Arc::new(RwLock::new(0)),
            connected_devices: Arc::new(RwLock::new(HashMap::new())),
            device_sockets: Arc::new(RwLock::new(HashMap::new())),
            catalog: Default::default(),
            sleep_timer_generation: Default::default(),
            paired_devices: Arc::new(RwLock::new(HashMap::new())),
            pending_pairing: Arc::new(RwLock::new(HashMap::new())),
            pairing_notify_tx,
            device_connected_tx,
            revoked_devices: Arc::new(RwLock::new(HashSet::new())),
            revoke_tx,
            providers_state: Arc::new(RwLock::new(RemoteProvidersState::default())),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerEvent> {
        self.events_tx.subscribe()
    }

    pub async fn get_pairing_token(&self) -> String {
        self.pairing_token.read().await.clone()
    }

    pub async fn rotate_pairing_token(&self, new_token: String) {
        {
            let mut guard = self.pairing_token.write().await;
            *guard = new_token;
        }
        {
            let mut revoked = self.revoked_devices.write().await;
            revoked.clear();
        }
        let non_paired_ids: Vec<String> = {
            let mut active = self.connected_devices.write().await;
            let ids: Vec<String> = active
                .iter()
                .filter(|(_, d)| !d.paired)
                .map(|(id, _)| id.clone())
                .collect();
            for id in &ids {
                active.remove(id);
            }
            ids
        };
        for id in non_paired_ids {
            let _ = self.revoke_tx.send(id);
        }
    }

    pub async fn is_device_revoked(&self, id: &str) -> bool {
        self.revoked_devices.read().await.contains(id)
    }

    pub async fn register_device(&self, device: ConnectedDevice) {
        let is_new = {
            let mut guard = self.connected_devices.write().await;
            let is_new = !guard.contains_key(&device.id);
            guard.insert(device.id.clone(), device.clone());
            is_new
        };
        if is_new {
            let _ = self.device_connected_tx.send(device);
        }
    }

    pub async fn touch_device(&self, id: &str, now_ms: u64) {
        let mut guard = self.connected_devices.write().await;
        if let Some(dev) = guard.get_mut(id) {
            dev.last_seen_at = now_ms;
        }
    }

    pub async fn open_device_socket(&self, device: ConnectedDevice) {
        *self
            .device_sockets
            .write()
            .await
            .entry(device.id.clone())
            .or_insert(0) += 1;
        self.register_device(device).await;
    }

    /// O aparelho só deixa de estar conectado quando o último WebSocket dele fecha.
    pub async fn close_device_socket(&self, id: &str) {
        let mut sockets = self.device_sockets.write().await;
        if let Some(open) = sockets.get_mut(id) {
            *open -= 1;
            if *open > 0 {
                return;
            }
            sockets.remove(id);
        }
        self.connected_devices.write().await.remove(id);
    }

    /// Nomes dos aparelhos com conexão aberta agora, em ordem alfabética.
    pub async fn live_device_names(&self) -> Vec<String> {
        let sockets = self.device_sockets.read().await;
        let devices = self.connected_devices.read().await;
        let mut names: Vec<String> = sockets
            .keys()
            .filter_map(|id| devices.get(id))
            .map(|device| device.name.clone())
            .collect();
        names.sort();
        names
    }

    pub async fn load_paired_devices(&self, records: Vec<PairedDeviceRecord>) {
        let mut guard = self.paired_devices.write().await;
        guard.clear();
        for rec in records {
            guard.insert(rec.id.clone(), rec);
        }
    }

    pub async fn update_providers_state(&self, next: RemoteProvidersState) {
        let mut guard = self.providers_state.write().await;
        *guard = next;
    }

    pub async fn get_providers_state(&self) -> RemoteProvidersState {
        self.providers_state.read().await.clone()
    }

    pub async fn find_paired_by_token(&self, token: &str) -> Option<PairedDeviceRecord> {
        let guard = self.paired_devices.read().await;
        guard.values().find(|d| d.token == token).cloned()
    }

    pub async fn list_pending_pairing(&self) -> Vec<PendingPairingRequest> {
        let guard = self.pending_pairing.read().await;
        let mut list: Vec<PendingPairingRequest> = guard
            .values()
            .filter(|r| r.status == "pending")
            .cloned()
            .collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub async fn list_connected_devices(&self) -> Vec<ConnectedDevice> {
        let active = self.connected_devices.read().await;
        let paired = self.paired_devices.read().await;
        let mut by_id: HashMap<String, ConnectedDevice> = HashMap::new();

        for p in paired.values() {
            by_id.insert(
                p.id.clone(),
                ConnectedDevice {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    ip: "Pareado".to_string(),
                    user_agent: None,
                    transport: "token".to_string(),
                    paired: true,
                    online: false,
                    connected_at: p.created_at,
                    last_seen_at: p.last_seen_at,
                },
            );
        }

        for (id, dev) in active.iter() {
            let is_paired = paired.contains_key(id);
            let mut merged = dev.clone();
            merged.paired = is_paired;
            merged.online = true;
            by_id.insert(id.clone(), merged);
        }

        let mut list: Vec<ConnectedDevice> = by_id.into_values().collect();
        list.sort_by(|a, b| b.online.cmp(&a.online).then(b.last_seen_at.cmp(&a.last_seen_at)));
        list
    }

    pub async fn revoke_device(&self, id: &str) {
        let was_paired = {
            let mut paired = self.paired_devices.write().await;
            paired.remove(id).is_some()
        };
        {
            let mut sockets = self.device_sockets.write().await;
            sockets.remove(id);
            self.connected_devices.write().await.remove(id);
        }
        let _ = self.revoke_tx.send(id.to_string());

        if was_paired {
            let mut revoked = self.revoked_devices.write().await;
            revoked.insert(id.to_string());
        } else {
            // Invalidates the pairing_token used by this device without permanently banning its device_id
            self.rotate_pairing_token(crate::remote::generate_pairing_token())
                .await;
        }
    }

    pub async fn get_snapshot(&self) -> PlayerSnapshot {
        self.snapshot.read().await.clone()
    }

    pub fn find_scene(&self, scene_id: &str) -> Option<&SceneManifest> {
        self.scenes.iter().find(|s| s.id == scene_id)
    }

    pub async fn find_scene_async(&self, scene_id: &str) -> Option<SceneManifest> {
        if let Some(s) = self.find_scene(scene_id) {
            return Some(s.clone());
        }
        self.dynamic_scenes
            .read()
            .await
            .iter()
            .find(|s| s.id == scene_id)
            .cloned()
    }

    pub async fn get_all_scenes(&self) -> Vec<SceneManifest> {
        let mut all = self.scenes.clone();
        let dynamic = self.dynamic_scenes.read().await;
        all.extend(dynamic.iter().cloned());
        all
    }

    pub async fn set_dynamic_scenes(&self, scenes: Vec<SceneManifest>) {
        {
            let mut guard = self.dynamic_scenes.write().await;
            *guard = scenes;
        }
        let catalog = self.get_all_scenes().await;
        self.broadcast(ServerEvent::ScenesCatalog { payload: catalog });
    }

    pub async fn active_window_profile(&self) -> Option<WindowProfile> {
        let snap = self.snapshot.read().await;
        self.find_scene_async(&snap.scene.scene_id)
            .await
            .map(|s| s.window)
    }

    /// Liga (`Some(fim)`) ou desliga o timer para dormir e avisa todos os aparelhos.
    /// Devolve a geração do timer, para o agendamento saber se ainda vale.
    pub async fn set_sleep_timer(&self, ends_at: Option<u64>) -> u64 {
        let generation = self.sleep_timer_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let snapshot = {
            let mut snap = self.snapshot.write().await;
            snap.version += 1;
            snap.sleep_timer_ends_at = ends_at;
            snap.clone()
        };
        self.broadcast(ServerEvent::StateSnapshot { payload: snapshot });
        generation
    }

    pub fn sleep_timer_generation(&self) -> u64 {
        self.sleep_timer_generation.load(Ordering::SeqCst)
    }

    pub fn broadcast(&self, event: ServerEvent) {
        let _ = self.events_tx.send(event);
    }

    pub async fn update_track(&self, track: Option<TrackMetadata>) {
        {
            let mut snap = self.snapshot.write().await;
            snap.version += 1;
            snap.track = track.clone();
        }
        self.broadcast(ServerEvent::StateTrack { payload: track });
    }

    pub async fn update_playback(&self, playback: PlaybackState) {
        {
            let mut snap = self.snapshot.write().await;
            snap.version += 1;
            snap.playback = playback.clone();
        }
        self.broadcast(ServerEvent::StatePlayback { payload: playback });
    }

    pub async fn update_queue(&self, queue: Vec<QueueItem>) {
        let snapshot_clone = {
            let mut snap = self.snapshot.write().await;
            if snap.queue == queue {
                return;
            }
            snap.version += 1;
            snap.queue = queue;
            snap.clone()
        };
        self.broadcast(ServerEvent::StateSnapshot {
            payload: snapshot_clone,
        });
    }

    pub async fn update_capabilities(&self, provider: ProviderId, capabilities: ProviderCapabilities) {
        let snapshot_clone = {
            let mut snap = self.snapshot.write().await;
            if snap.provider != provider {
                snap.track = None;
                snap.playback = PlaybackState::default();
                snap.queue.clear();
            }
            snap.version += 1;
            snap.provider = provider;
            snap.capabilities = capabilities;
            snap.clone()
        };
        self.broadcast(ServerEvent::StateSnapshot {
            payload: snapshot_clone,
        });
    }

    pub async fn select_scene(&self, scene_id: &str) -> Result<WindowProfile, String> {
        let manifest = self
            .find_scene_async(scene_id)
            .await
            .ok_or_else(|| format!("Unknown scene: {scene_id}"))?;

        self.fft_enabled
            .store(manifest.requires_audio_fft, Ordering::Relaxed);

        let new_scene = ActiveSceneState {
            scene_id: manifest.id.clone(),
            params: default_params_for_scene(&manifest),
        };

        {
            let mut snap = self.snapshot.write().await;
            snap.version += 1;
            snap.scene = new_scene.clone();
        }

        self.broadcast(ServerEvent::StateScene { payload: new_scene });
        Ok(manifest.window)
    }

    pub async fn set_scene_param(
        &self,
        key: String,
        value: SceneParamValue,
    ) -> Result<(), String> {
        let scene_id = {
            let snap = self.snapshot.read().await;
            snap.scene.scene_id.clone()
        };
        let manifest = self
            .find_scene_async(&scene_id)
            .await
            .ok_or_else(|| format!("Active scene not found: {scene_id}"))?;

        let valid_key = manifest.params_schema.iter().any(|p| match p {
            SceneParamSchema::Range { key: k, .. }
            | SceneParamSchema::Boolean { key: k, .. }
            | SceneParamSchema::Select { key: k, .. } => k == &key,
        });

        if !valid_key {
            return Err(format!("Unknown parameter '{key}' for scene '{scene_id}'"));
        }

        let updated_scene = {
            let mut snap = self.snapshot.write().await;
            snap.version += 1;
            snap.scene.params.insert(key, value);
            snap.scene.clone()
        };

        self.broadcast(ServerEvent::StateScene {
            payload: updated_scene,
        });
        Ok(())
    }

    pub async fn store_cover(&self, hash: String, mime_type: String, bytes: Vec<u8>) {
        let mut covers = self.covers.write().await;
        covers.insert(hash, (mime_type, bytes));
    }

    pub async fn get_cover(&self, hash: &str) -> Option<(String, Vec<u8>)> {
        let covers = self.covers.read().await;
        covers.get(hash).cloned()
    }
}

fn default_params_for_scene(manifest: &SceneManifest) -> HashMap<String, SceneParamValue> {
    let mut params = HashMap::new();
    for schema in &manifest.params_schema {
        match schema {
            SceneParamSchema::Range { key, default, .. } => {
                params.insert(key.clone(), SceneParamValue::Number(*default));
            }
            SceneParamSchema::Boolean { key, default, .. } => {
                params.insert(key.clone(), SceneParamValue::Bool(*default));
            }
            SceneParamSchema::Select { key, default, .. } => {
                params.insert(key.clone(), SceneParamValue::String(default.clone()));
            }
        }
    }
    params
}

pub fn default_scenes() -> Vec<SceneManifest> {
    vec![
        SceneManifest {
            id: "galaxy-3d".to_string(),
            name: "Galaxy 3D".to_string(),
            description: "3D reactive starfield & nebula driven by real-time audio frequencies and album palette".to_string(),
            requires_audio_fft: true,
            window: WindowProfile {
                mode: WindowMode::Standard,
                decorations: true,
                transparent: false,
                always_on_top: false,
                default_size: Some(WindowSize {
                    width: 1280.0,
                    height: 800.0,
                }),
            },
            params_schema: vec![
                SceneParamSchema::Range {
                    key: "starDensity".to_string(),
                    label: "Star Density".to_string(),
                    min: 0.1,
                    max: 1.0,
                    step: 0.05,
                    default: 0.75,
                },
                SceneParamSchema::Boolean {
                    key: "reactToBass".to_string(),
                    label: "React to Bass".to_string(),
                    default: true,
                },
                SceneParamSchema::Select {
                    key: "colorMode".to_string(),
                    label: "Color Mode".to_string(),
                    options: vec![
                        SceneParamSelectOption {
                            label: "Album Palette".to_string(),
                            value: "album-palette".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Cosmic Neon".to_string(),
                            value: "cosmic-neon".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Monochrome".to_string(),
                            value: "monochrome".to_string(),
                        },
                    ],
                    default: "album-palette".to_string(),
                },
            ],
        },
        SceneManifest {
            id: "editorial".to_string(),
            name: "Editorial".to_string(),
            description: "Fluid album-palette backdrop with featured artwork and synchronized lyrics".to_string(),
            requires_audio_fft: false,
            window: WindowProfile {
                mode: WindowMode::Standard,
                decorations: true,
                transparent: false,
                always_on_top: false,
                default_size: Some(WindowSize {
                    width: 1280.0,
                    height: 800.0,
                }),
            },
            params_schema: vec![
                SceneParamSchema::Boolean {
                    key: "showLyrics".to_string(),
                    label: "Show Lyrics".to_string(),
                    default: true,
                },
                SceneParamSchema::Range {
                    key: "blurIntensity".to_string(),
                    label: "Backdrop Blur".to_string(),
                    min: 0.0,
                    max: 1.0,
                    step: 0.05,
                    default: 0.6,
                },
            ],
        },
        SceneManifest {
            id: "spectrometer".to_string(),
            name: "Espectrômetro".to_string(),
            description: "Analisador espectral de precisão com barras, picos flutuantes e curva de frequência reativa.".to_string(),
            requires_audio_fft: true,
            window: WindowProfile {
                mode: WindowMode::Standard,
                decorations: true,
                transparent: false,
                always_on_top: false,
                default_size: Some(WindowSize {
                    width: 1280.0,
                    height: 800.0,
                }),
            },
            params_schema: vec![
                SceneParamSchema::Range {
                    key: "barCount".to_string(),
                    label: "Bandas".to_string(),
                    min: 32.0,
                    max: 96.0,
                    step: 8.0,
                    default: 64.0,
                },
                SceneParamSchema::Boolean {
                    key: "showPeaks".to_string(),
                    label: "Picos Flutuantes".to_string(),
                    default: true,
                },
                SceneParamSchema::Boolean {
                    key: "mirrorFloor".to_string(),
                    label: "Reflexo Inferior".to_string(),
                    default: true,
                },
            ],
        },
        SceneManifest {
            id: "vortex-3d".to_string(),
            name: "Vórtex 3D".to_string(),
            description: "Núcleo espiral luminoso com fitas de onda 3D e poeira de partículas reagindo ao espectro de áudio.".to_string(),
            requires_audio_fft: true,
            window: WindowProfile {
                mode: WindowMode::Standard,
                decorations: true,
                transparent: false,
                always_on_top: false,
                default_size: Some(WindowSize {
                    width: 1280.0,
                    height: 800.0,
                }),
            },
            params_schema: vec![
                SceneParamSchema::Range {
                    key: "intensity".to_string(),
                    label: "Intensidade da Onda".to_string(),
                    min: 0.3,
                    max: 1.8,
                    step: 0.05,
                    default: 1.0,
                },
                SceneParamSchema::Range {
                    key: "filamentGlow".to_string(),
                    label: "Brilho dos Filamentos".to_string(),
                    min: 0.4,
                    max: 1.6,
                    step: 0.05,
                    default: 1.0,
                },
                SceneParamSchema::Range {
                    key: "swirlSpeed".to_string(),
                    label: "Velocidade do Vórtex".to_string(),
                    min: 0.0,
                    max: 2.0,
                    step: 0.05,
                    default: 0.7,
                },
                SceneParamSchema::Select {
                    key: "paletteMode".to_string(),
                    label: "Paleta de Cores".to_string(),
                    options: vec![
                        SceneParamSelectOption {
                            label: "Onda (Carmesim / Magenta)".to_string(),
                            value: "onda".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Paleta da Capa".to_string(),
                            value: "palette".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Carmesim Puro".to_string(),
                            value: "crimson".to_string(),
                        },
                    ],
                    default: "onda".to_string(),
                },
            ],
        },
        SceneManifest {
            id: "svg-studio".to_string(),
            name: "SVG Studio".to_string(),
            description: "Canvas 100% SVG personalizável: arraste formas, desenhe livremente e conecte qualquer elemento a ações do player e áudio em tempo real.".to_string(),
            requires_audio_fft: true,
            window: WindowProfile {
                mode: WindowMode::Standard,
                decorations: true,
                transparent: false,
                always_on_top: false,
                default_size: Some(WindowSize {
                    width: 1280.0,
                    height: 800.0,
                }),
            },
            params_schema: vec![
                SceneParamSchema::Select {
                    key: "mode".to_string(),
                    label: "Modo".to_string(),
                    options: vec![
                        SceneParamSelectOption {
                            label: "Player".to_string(),
                            value: "player".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Editor Canvas".to_string(),
                            value: "editor".to_string(),
                        },
                    ],
                    default: "player".to_string(),
                },
                SceneParamSchema::Select {
                    key: "template".to_string(),
                    label: "Template Base".to_string(),
                    options: vec![
                        SceneParamSelectOption {
                            label: "Maçã Play (Desenho)".to_string(),
                            value: "apple-player".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Vinil Minimal".to_string(),
                            value: "vinyl-minimal".to_string(),
                        },
                        SceneParamSelectOption {
                            label: "Neon Pads".to_string(),
                            value: "neon-pad".to_string(),
                        },
                    ],
                    default: "apple-player".to_string(),
                },
                SceneParamSchema::Boolean {
                    key: "audioReactive".to_string(),
                    label: "Reativo ao Áudio".to_string(),
                    default: true,
                },
                SceneParamSchema::Boolean {
                    key: "showGrid".to_string(),
                    label: "Grade no Editor".to_string(),
                    default: true,
                },
            ],
        },
    ]
}

#[cfg(test)]
mod device_tests {
    use super::*;

    fn device(id: &str) -> ConnectedDevice {
        ConnectedDevice {
            id: id.to_string(),
            name: format!("Celular {id}"),
            ip: "192.168.0.2".to_string(),
            user_agent: None,
            transport: "websocket".to_string(),
            paired: true,
            online: true,
            connected_at: 0,
            last_seen_at: 0,
        }
    }

    #[tokio::test]
    async fn sleep_timer_is_shared_and_replaced() {
        let state = AppState::new("t".into());
        let mut events = state.subscribe();
        let first = state.set_sleep_timer(Some(1_000)).await;
        let second = state.set_sleep_timer(Some(2_000)).await;
        assert_ne!(first, state.sleep_timer_generation());
        assert_eq!(second, state.sleep_timer_generation());
        assert_eq!(state.get_snapshot().await.sleep_timer_ends_at, Some(2_000));
        match events.recv().await.unwrap() {
            ServerEvent::StateSnapshot { payload } => assert_eq!(payload.sleep_timer_ends_at, Some(1_000)),
            other => panic!("unexpected event {other:?}"),
        }
        state.set_sleep_timer(None).await;
        assert_eq!(state.get_snapshot().await.sleep_timer_ends_at, None);
    }

    #[test]
    fn sleep_timer_command_is_parsed() {
        let cmd: crate::protocol::ClientCommand =
            serde_json::from_str(r#"{"type":"sleepTimer.set","minutes":30}"#).unwrap();
        assert_eq!(cmd, crate::protocol::ClientCommand::SleepTimerSet { minutes: 30 });
    }

    #[tokio::test]
    async fn stopping_live_audio_keeps_the_phone_connected() {
        let app = AppState::new("token".to_string());
        app.open_device_socket(device("a")).await;
        app.open_device_socket(device("a")).await; // áudio ao vivo
        app.close_device_socket("a").await;
        assert_eq!(app.live_device_names().await, vec!["Celular a"]);
        assert!(app.connected_devices.read().await.contains_key("a"));

        app.close_device_socket("a").await;
        assert!(app.live_device_names().await.is_empty());
        assert!(app.connected_devices.read().await.is_empty());
    }

    #[tokio::test]
    async fn http_only_clients_are_not_shown_as_live() {
        let app = AppState::new("token".to_string());
        app.register_device(device("script")).await;
        assert!(app.live_device_names().await.is_empty());
    }
}
