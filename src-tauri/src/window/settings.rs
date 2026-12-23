use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Window};

use crate::protocol::ProviderId;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBoundsConfig {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

fn default_language() -> String {
    "pt-BR".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneralSettings {
    #[serde(default)]
    pub hide_to_tray_on_close: bool,
    #[serde(default)]
    pub notify_on_track_change: bool,
    #[serde(default)]
    pub launch_at_startup: bool,
    #[serde(default)]
    pub prevent_sleep: bool,
    #[serde(default = "default_language")]
    pub language: String,
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            hide_to_tray_on_close: false,
            notify_on_track_change: false,
            launch_at_startup: false,
            prevent_sleep: false,
            language: default_language(),
        }
    }
}

fn default_page_zoom() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default = "default_page_zoom")]
    pub page_zoom: f64,
    #[serde(default)]
    pub header_provider_icon_only: bool,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            page_zoom: 1.0,
            header_provider_icon_only: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceRecord {
    pub id: String,
    pub name: String,
    pub token: String,
    pub created_at: u64,
    pub last_seen_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationSettings {
    #[serde(default)]
    pub discord_rich_presence: bool,
    /// Servidor MCP local (assistentes de IA controlam o player e leem estatísticas).
    #[serde(default)]
    pub mcp_enabled: bool,
    /// Token persistente do MCP; gerado automaticamente ao habilitar pela 1ª vez.
    #[serde(default)]
    pub mcp_token: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSettings {
    #[serde(default)]
    pub double_tap_play_pause_window: bool,
    /// Atalhos globais: ação (ver `hotkeys::ACTIONS`) → atalho (ex.: `Ctrl+Alt+KeyP`).
    #[serde(default)]
    pub hotkeys: std::collections::BTreeMap<String, String>,
}

fn default_mobile_stream_quality() -> String {
    "high".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSettings {
    #[serde(default)]
    pub taskbar_progress: bool,
    #[serde(default)]
    pub audio_output_device: Option<String>,
    #[serde(default = "default_mobile_stream_quality")]
    pub mobile_stream_quality: String,
}

impl Default for PlaybackSettings {
    fn default() -> Self {
        Self {
            taskbar_progress: false,
            audio_output_device: None,
            mobile_stream_quality: default_mobile_stream_quality(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowBoundsConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_provider: Option<ProviderId>,
    #[serde(default)]
    pub general: GeneralSettings,
    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(default)]
    pub integrations: IntegrationSettings,
    #[serde(default)]
    pub shortcuts: ShortcutSettings,
    #[serde(default)]
    pub playback: PlaybackSettings,
    #[serde(default)]
    pub paired_devices: Vec<PairedDeviceRecord>,
}

#[derive(Clone)]
pub struct WindowSettingsStore {
    path: PathBuf,
    state: Arc<Mutex<AppSettings>>,
}

impl WindowSettingsStore {
    pub fn load(app: &AppHandle) -> Result<Self, String> {
        let dir = app
            .path()
            .app_config_dir()
            .map_err(|e| format!("Failed to resolve app_config_dir: {e}"))?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app_config_dir: {e}"))?;
        let path = dir.join("settings.json");

        let settings = if path.exists() {
            let raw = std::fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read settings.json: {e}"))?;
            serde_json::from_str::<AppSettings>(&raw).unwrap_or_default()
        } else {
            AppSettings::default()
        };

        Ok(Self {
            path,
            state: Arc::new(Mutex::new(settings)),
        })
    }

    pub fn restore_main_window(&self, win: &Window) {
        let saved = self
            .state
            .lock()
            .ok()
            .and_then(|guard| guard.window.clone());
        let Some(cfg) = saved else {
            return;
        };

        if cfg.width >= 320 && cfg.height >= 200 {
            let _ = win.set_size(PhysicalSize::new(cfg.width, cfg.height));
        }

        if is_position_on_any_monitor(win, cfg.x, cfg.y) {
            let _ = win.set_position(PhysicalPosition::new(cfg.x, cfg.y));
        } else {
            let _ = win.center();
        }

        if cfg.maximized {
            let _ = win.maximize();
        }
    }

    pub fn capture_from_window(&self, win: &Window) {
        if win.is_minimized().unwrap_or(false) {
            return;
        }

        let maximized = win.is_maximized().unwrap_or(false);
        let Ok(mut guard) = self.state.lock() else {
            return;
        };

        if maximized {
            if let Some(ref mut existing) = guard.window {
                existing.maximized = true;
            } else if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
                guard.window = Some(WindowBoundsConfig {
                    x: pos.x,
                    y: pos.y,
                    width: size.width.max(320),
                    height: size.height.max(200),
                    maximized: true,
                });
            }
            return;
        }

        let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) else {
            return;
        };

        if size.width < 320 || size.height < 200 || pos.x <= -10000 || pos.y <= -10000 {
            return;
        }

        guard.window = Some(WindowBoundsConfig {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        });
    }

    pub fn get_default_provider(&self) -> Option<ProviderId> {
        self.state
            .lock()
            .ok()
            .and_then(|guard| guard.default_provider)
    }

    pub fn set_default_provider(&self, provider: Option<ProviderId>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.default_provider = provider;
        }
        self.save_to_disk();
    }

    pub fn get_general_settings(&self) -> GeneralSettings {
        self.state
            .lock()
            .ok()
            .map(|guard| {
                let mut g = guard.general.clone();
                g.language = crate::i18n::normalize_language(&g.language);
                g
            })
            .unwrap_or_default()
    }

    pub fn set_general_settings(&self, mut general: GeneralSettings) {
        general.language = crate::i18n::normalize_language(&general.language);
        if let Ok(mut guard) = self.state.lock() {
            guard.general = general;
        }
        self.save_to_disk();
    }

    pub fn get_appearance_settings(&self) -> AppearanceSettings {
        self.state
            .lock()
            .ok()
            .map(|guard| guard.appearance.clone())
            .unwrap_or_default()
    }

    pub fn set_appearance_settings(&self, mut appearance: AppearanceSettings) -> AppearanceSettings {
        appearance.page_zoom = appearance.page_zoom.clamp(0.5, 2.0);
        if let Ok(mut guard) = self.state.lock() {
            guard.appearance = appearance.clone();
        }
        self.save_to_disk();
        appearance
    }

    pub fn get_paired_devices(&self) -> Vec<PairedDeviceRecord> {
        self.state
            .lock()
            .ok()
            .map(|guard| guard.paired_devices.clone())
            .unwrap_or_default()
    }

    pub fn upsert_paired_device(&self, record: PairedDeviceRecord) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(existing) = guard.paired_devices.iter_mut().find(|d| d.id == record.id) {
                *existing = record;
            } else {
                guard.paired_devices.push(record);
            }
        }
        self.save_to_disk();
    }

    pub fn remove_paired_device(&self, id: &str) -> Vec<PairedDeviceRecord> {
        let next = if let Ok(mut guard) = self.state.lock() {
            guard.paired_devices.retain(|d| d.id != id);
            guard.paired_devices.clone()
        } else {
            Vec::new()
        };
        self.save_to_disk();
        next
    }

    pub fn get_integration_settings(&self) -> IntegrationSettings {
        self.state
            .lock()
            .ok()
            .map(|guard| guard.integrations.clone())
            .unwrap_or_default()
    }

    pub fn set_integration_settings(&self, integrations: IntegrationSettings) -> IntegrationSettings {
        if let Ok(mut guard) = self.state.lock() {
            guard.integrations = integrations.clone();
        }
        self.save_to_disk();
        integrations
    }

    pub fn get_shortcut_settings(&self) -> ShortcutSettings {
        self.state
            .lock()
            .ok()
            .map(|guard| guard.shortcuts.clone())
            .unwrap_or_default()
    }

    pub fn set_shortcut_settings(&self, shortcuts: ShortcutSettings) -> ShortcutSettings {
        if let Ok(mut guard) = self.state.lock() {
            guard.shortcuts = shortcuts.clone();
        }
        self.save_to_disk();
        shortcuts
    }

    pub fn get_playback_settings(&self) -> PlaybackSettings {
        self.state
            .lock()
            .ok()
            .map(|guard| guard.playback.clone())
            .unwrap_or_default()
    }

    pub fn set_playback_settings(&self, playback: PlaybackSettings) -> PlaybackSettings {
        if let Ok(mut guard) = self.state.lock() {
            guard.playback = playback.clone();
        }
        self.save_to_disk();
        playback
    }

    pub fn save_to_disk(&self) {
        let Ok(guard) = self.state.lock() else {
            return;
        };
        if let Ok(json) = serde_json::to_string_pretty(&*guard) {
            let _ = std::fs::write(&self.path, json);
        }
    }
}

fn is_position_on_any_monitor(win: &Window, x: i32, y: i32) -> bool {
    let Ok(monitors) = win.available_monitors() else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }

    monitors.into_iter().any(|m| {
        let m_pos = m.position();
        let m_size = m.size();
        let left = m_pos.x - 100;
        let top = m_pos.y - 40;
        let right = m_pos.x + m_size.width as i32 - 80;
        let bottom = m_pos.y + m_size.height as i32 - 80;
        x >= left && x <= right && y >= top && y <= bottom
    })
}
