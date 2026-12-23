use tauri::AppHandle;
use tokio::sync::mpsc;

use crate::protocol::{ClientCommand, PlaybackStatus};

#[cfg(target_os = "windows")]
mod imp {
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::OnceLock;

    use tauri::{AppHandle, Manager, WebviewWindow};
    use tauri_plugin_thumbar::{Button, ButtonUpdate, Progress, ProgressState, ThumbarExt};
    use tokio::sync::mpsc;

    use crate::protocol::{ClientCommand, PlaybackStatus};

    const BTN_PREV: u32 = 1;
    const BTN_TOGGLE: u32 = 2;
    const BTN_NEXT: u32 = 3;

    static LAST_IS_PLAYING: AtomicBool = AtomicBool::new(false);
    static HAS_APPLIED_STATE: AtomicBool = AtomicBool::new(false);
    static LANG_CODE: AtomicU8 = AtomicU8::new(0);
    static MAIN_WEBVIEW_WINDOW: OnceLock<WebviewWindow> = OnceLock::new();

    fn lang_to_code(lang: &str) -> u8 {
        match crate::i18n::normalize_language(lang).as_str() {
            "en" => 1,
            "es" => 2,
            "fr" => 3,
            _ => 0,
        }
    }

    fn code_to_lang(code: u8) -> &'static str {
        match code {
            1 => "en",
            2 => "es",
            3 => "fr",
            _ => "pt-BR",
        }
    }

    fn main_webview_window(app: &AppHandle) -> Option<WebviewWindow> {
        app.get_webview_window("main")
            .or_else(|| MAIN_WEBVIEW_WINDOW.get().cloned())
    }

    pub fn init_taskbar_toolbar(app: &AppHandle, cmd_tx: mpsc::Sender<ClientCommand>, lang: &str) {
        LANG_CODE.store(lang_to_code(lang), Ordering::Relaxed);
        let Some(window) = main_webview_window(app) else {
            tracing::warn!("init_taskbar_toolbar: webview_window 'main' not found");
            return;
        };
        let _ = MAIN_WEBVIEW_WINDOW.set(window.clone());

        let strings = crate::i18n::strings_for(lang, "");
        let is_playing = LAST_IS_PLAYING.load(Ordering::Relaxed);
        let (toggle_icon, toggle_tip) = if is_playing {
            ("icons/thumbar/pause.ico", strings.thumbar_pause)
        } else {
            ("icons/thumbar/play.ico", strings.thumbar_play)
        };

        let buttons = vec![
            Button::new(BTN_PREV, "icons/thumbar/previous.ico")
                .tooltip(strings.thumbar_prev)
                .event("thumbar-previous"),
            Button::new(BTN_TOGGLE, toggle_icon)
                .tooltip(toggle_tip)
                .event("thumbar-toggle"),
            Button::new(BTN_NEXT, "icons/thumbar/next.ico")
                .tooltip(strings.thumbar_next)
                .event("thumbar-next"),
        ];

        match app.thumbar().initialize(
            &window,
            buttons,
            Some(Box::new(move |_win, id| {
                let cmd = match id {
                    BTN_PREV => Some(ClientCommand::PlaybackPrev),
                    BTN_TOGGLE => Some(ClientCommand::PlaybackToggle),
                    BTN_NEXT => Some(ClientCommand::PlaybackNext),
                    _ => None,
                };
                if let Some(c) = cmd {
                    let _ = cmd_tx.try_send(c);
                }
            })),
        ) {
            Ok(()) => {
                HAS_APPLIED_STATE.store(true, Ordering::Relaxed);
            }
            Err(e) => {
                tracing::warn!("Failed to initialize tauri-plugin-thumbar: {e}");
            }
        }
    }

    pub fn update_taskbar_play_state(app: &AppHandle, is_playing: bool) {
        let prev = LAST_IS_PLAYING.load(Ordering::Relaxed);
        if HAS_APPLIED_STATE.load(Ordering::Relaxed) && prev == is_playing {
            return;
        }
        let Some(window) = main_webview_window(app) else {
            return;
        };
        let strings = crate::i18n::strings_for(
            code_to_lang(LANG_CODE.load(Ordering::Relaxed)),
            "",
        );
        let (icon, tip) = if is_playing {
            ("icons/thumbar/pause.ico", strings.thumbar_pause)
        } else {
            ("icons/thumbar/play.ico", strings.thumbar_play)
        };

        match app.thumbar().update(
            &window,
            ButtonUpdate::new(BTN_TOGGLE)
                .icon(icon)
                .tooltip(tip)
                .enabled(true)
                .visible(true),
        ) {
            Ok(()) => {
                LAST_IS_PLAYING.store(is_playing, Ordering::Relaxed);
                HAS_APPLIED_STATE.store(true, Ordering::Relaxed);
            }
            Err(e) => {
                tracing::warn!("thumbar.update failed: {e}");
            }
        }
    }

    pub fn update_taskbar_language(app: &AppHandle, lang: &str) {
        LANG_CODE.store(lang_to_code(lang), Ordering::Relaxed);
        let Some(window) = main_webview_window(app) else {
            return;
        };
        let strings = crate::i18n::strings_for(lang, "");
        let is_playing = LAST_IS_PLAYING.load(Ordering::Relaxed);
        let (toggle_icon, toggle_tip) = if is_playing {
            ("icons/thumbar/pause.ico", strings.thumbar_pause)
        } else {
            ("icons/thumbar/play.ico", strings.thumbar_play)
        };
        let _ = app.thumbar().update(
            &window,
            ButtonUpdate::new(BTN_PREV)
                .icon("icons/thumbar/previous.ico")
                .tooltip(strings.thumbar_prev)
                .enabled(true)
                .visible(true),
        );
        let _ = app.thumbar().update(
            &window,
            ButtonUpdate::new(BTN_TOGGLE)
                .icon(toggle_icon)
                .tooltip(toggle_tip)
                .enabled(true)
                .visible(true),
        );
        let _ = app.thumbar().update(
            &window,
            ButtonUpdate::new(BTN_NEXT)
                .icon("icons/thumbar/next.ico")
                .tooltip(strings.thumbar_next)
                .enabled(true)
                .visible(true),
        );
    }

    pub fn update_taskbar_progress(
        app: &AppHandle,
        enabled: bool,
        status: PlaybackStatus,
        position_ms: u64,
        duration_ms: u64,
    ) {
        let Some(window) = main_webview_window(app) else {
            return;
        };

        if !enabled || duration_ms == 0 || status == PlaybackStatus::Stopped {
            if let Err(e) = app.thumbar().set_progress(&window, None) {
                tracing::warn!("thumbar.set_progress(None) failed: {e}");
            }
            return;
        }

        let pct = ((position_ms.min(duration_ms) * 100) / duration_ms).min(100) as u8;
        let state = match status {
            PlaybackStatus::Playing => ProgressState::Normal,
            PlaybackStatus::Paused | PlaybackStatus::Buffering => ProgressState::Paused,
            PlaybackStatus::Stopped => ProgressState::None,
        };

        if let Err(e) = app
            .thumbar()
            .set_progress(&window, Some(Progress::new(state, Some(pct))))
        {
            tracing::warn!("thumbar.set_progress failed: {e}");
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    use tauri::{AppHandle, Manager};
    use tokio::sync::mpsc;

    use crate::protocol::{ClientCommand, PlaybackStatus};

    pub fn init_taskbar_toolbar(_app: &AppHandle, _cmd_tx: mpsc::Sender<ClientCommand>, _lang: &str) {}
    pub fn update_taskbar_play_state(_app: &AppHandle, _is_playing: bool) {}
    pub fn update_taskbar_language(_app: &AppHandle, _lang: &str) {}

    pub fn update_taskbar_progress(
        app: &AppHandle,
        enabled: bool,
        status: PlaybackStatus,
        position_ms: u64,
        duration_ms: u64,
    ) {
        let Some(window) = app.get_window("main") else {
            return;
        };

        if !enabled || duration_ms == 0 || status == PlaybackStatus::Stopped {
            let _ = window.set_progress_bar(ProgressBarState {
                status: Some(ProgressBarStatus::None),
                progress: None,
            });
            return;
        }

        let pct = ((position_ms.min(duration_ms) * 100) / duration_ms).min(100);
        let pb_status = match status {
            PlaybackStatus::Playing => ProgressBarStatus::Normal,
            PlaybackStatus::Paused | PlaybackStatus::Buffering => ProgressBarStatus::Paused,
            PlaybackStatus::Stopped => ProgressBarStatus::None,
        };

        let _ = window.set_progress_bar(ProgressBarState {
            status: Some(pb_status),
            progress: Some(pct),
        });
    }
}

pub fn init_taskbar_toolbar(app: &AppHandle, cmd_tx: mpsc::Sender<ClientCommand>, lang: &str) {
    imp::init_taskbar_toolbar(app, cmd_tx, lang);
}

pub fn update_taskbar_play_state(app: &AppHandle, is_playing: bool) {
    imp::update_taskbar_play_state(app, is_playing);
}

pub fn update_taskbar_language(app: &AppHandle, lang: &str) {
    imp::update_taskbar_language(app, lang);
}

pub fn update_taskbar_progress(
    app: &AppHandle,
    enabled: bool,
    status: PlaybackStatus,
    position_ms: u64,
    duration_ms: u64,
) {
    imp::update_taskbar_progress(app, enabled, status, position_ms, duration_ms);
}
