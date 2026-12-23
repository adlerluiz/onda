pub mod manager;
pub mod settings;
pub mod taskbar;

pub use manager::apply_window_profile;
pub use settings::{
    AppearanceSettings, GeneralSettings, IntegrationSettings, PairedDeviceRecord, PlaybackSettings,
    ShortcutSettings, WindowSettingsStore,
};
pub use taskbar::{
    init_taskbar_toolbar, update_taskbar_language, update_taskbar_play_state,
    update_taskbar_progress,
};
