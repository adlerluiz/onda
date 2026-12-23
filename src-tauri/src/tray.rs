//! Ícone da bandeja: música atual, abrir/sair, controles de reprodução e estado do Companion e do MCP.

use std::sync::Mutex;
use std::time::Duration;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::i18n::strings_for;
use crate::protocol::{ClientCommand, PlaybackStatus};
use crate::state::AppState;
use crate::{APP_NAME, TauriBridgeState};

const REFRESH_INTERVAL: Duration = Duration::from_millis(700);

/// O que o menu mostra; só é reaplicado quando muda.
#[derive(Debug, Clone, PartialEq, Default)]
struct TrayModel {
    lang: String,
    playing: bool,
    has_track: bool,
    /// Título e artista da música atual.
    track: Option<(String, String)>,
    /// Nomes dos celulares conectados agora.
    devices: Vec<String>,
    mcp_enabled: bool,
}

#[derive(Debug, PartialEq)]
struct TrayLabels {
    now_playing: String,
    /// Texto ao passar o mouse no ícone.
    tooltip: String,
    open: String,
    quit: String,
    toggle: String,
    previous: String,
    next: String,
    companion: String,
    mcp: String,
}

impl TrayModel {
    fn labels(&self) -> TrayLabels {
        let s = strings_for(&self.lang, APP_NAME);
        let mark = |on: bool| if on { "●" } else { "○" };
        let companion = match self.devices.as_slice() {
            [] => s.tray_companion_off.to_string(),
            [only] => menu_text(only, MENU_DEVICE_MAX),
            many => format!("{} {}", many.len(), s.tray_companion_devices),
        };
        let track = self.track.as_ref().map(|(title, artist)| {
            let (title, artist) = (title.trim(), artist.trim());
            if artist.is_empty() { title.to_string() } else { format!("{title} — {artist}") }
        });
        TrayLabels {
            now_playing: match &track {
                Some(text) => format!("♪ {}", menu_text(text, MENU_TRACK_MAX)),
                None => s.tray_nothing_playing.to_string(),
            },
            tooltip: tooltip_text(track.as_deref()),
            open: s.tray_open,
            quit: s.tray_quit.to_string(),
            toggle: if self.playing { s.thumbar_pause } else { s.thumbar_play }.to_string(),
            previous: s.thumbar_prev.to_string(),
            next: s.thumbar_next.to_string(),
            companion: format!("{} Companion: {companion}", mark(!self.devices.is_empty())),
            mcp: format!(
                "{} MCP: {}",
                mark(self.mcp_enabled),
                if self.mcp_enabled { s.tray_on } else { s.tray_off }
            ),
        }
    }
}

const MENU_DEVICE_MAX: usize = 32;
const MENU_TRACK_MAX: usize = 56;
/// O Windows corta a dica do ícone em 127 caracteres.
const TOOLTIP_MAX: usize = 127;

/// Limita o tamanho, tira quebras de linha e põe "…" no fim quando corta.
fn clip(text: &str, max: usize) -> String {
    let clean: String = text.chars().filter(|c| !c.is_control()).collect();
    let clean = clean.trim();
    if clean.chars().count() <= max {
        return clean.to_string();
    }
    let mut out: String = clean.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// Texto vindo de fora (nome do celular, música): limita o tamanho e escapa o `&`, que em
/// menus marca atalho.
fn menu_text(name: &str, max: usize) -> String {
    clip(name, max).replace('&', "&&")
}

fn tooltip_text(track: Option<&str>) -> String {
    match track {
        Some(track) => {
            let room = TOOLTIP_MAX - APP_NAME.chars().count() - 1;
            format!("{APP_NAME}\n{}", clip(track, room))
        }
        None => APP_NAME.to_string(),
    }
}

struct TrayItems {
    icon: TrayIcon<tauri::Wry>,
    now_playing: MenuItem<tauri::Wry>,
    open: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
    toggle: MenuItem<tauri::Wry>,
    previous: MenuItem<tauri::Wry>,
    next: MenuItem<tauri::Wry>,
    companion: MenuItem<tauri::Wry>,
    mcp: MenuItem<tauri::Wry>,
    applied: Mutex<TrayModel>,
}

impl TrayItems {
    fn apply(&self, model: TrayModel) {
        let Ok(mut applied) = self.applied.lock() else {
            return;
        };
        if *applied == model {
            return;
        }
        // Alterar os itens, em vez de trocar o menu, funciona mesmo com ele aberto.
        let labels = model.labels();
        let _ = self.now_playing.set_text(labels.now_playing);
        let _ = self.icon.set_tooltip(Some(labels.tooltip));
        let _ = self.open.set_text(labels.open);
        let _ = self.quit.set_text(labels.quit);
        let _ = self.toggle.set_text(labels.toggle);
        let _ = self.previous.set_text(labels.previous);
        let _ = self.next.set_text(labels.next);
        let _ = self.companion.set_text(labels.companion);
        let _ = self.mcp.set_text(labels.mcp);
        for item in [&self.toggle, &self.previous, &self.next] {
            let _ = item.set_enabled(model.has_track);
        }
        *applied = model;
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn send(app: &AppHandle, command: ClientCommand) {
    if let Err(err) = app.state::<TauriBridgeState>().cmd_tx.try_send(command) {
        tracing::warn!("Failed to send tray command: {err}");
    }
}

pub fn create(
    app: &AppHandle,
    state: AppState,
    lang: &str,
    icon: Option<Image<'_>>,
) -> tauri::Result<()> {
    let model = TrayModel {
        lang: lang.to_string(),
        ..Default::default()
    };
    let labels = model.labels();
    let item = |id: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    let now_playing = item("tray_now_playing", &labels.now_playing, true)?;
    let open = item("tray_show", &labels.open, true)?;
    let quit = item("tray_quit", &labels.quit, true)?;
    let toggle = item("tray_toggle", &labels.toggle, false)?;
    let previous = item("tray_previous", &labels.previous, false)?;
    let next = item("tray_next", &labels.next, false)?;
    let companion = item("tray_companion", &labels.companion, false)?;
    let mcp = item("tray_mcp", &labels.mcp, false)?;
    let separator = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(
        app,
        &[
            &now_playing,
            &separator()?,
            &open,
            &separator()?,
            &toggle,
            &previous,
            &next,
            &separator()?,
            &companion,
            &mcp,
            &separator()?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(APP_NAME)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" | "tray_now_playing" => show_main_window(app),
            "tray_toggle" => send(app, ClientCommand::PlaybackToggle),
            "tray_previous" => send(app, ClientCommand::PlaybackPrev),
            "tray_next" => send(app, ClientCommand::PlaybackNext),
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = icon {
        builder = builder.icon(icon);
    }
    let items = TrayItems {
        icon: builder.build(app)?,
        now_playing,
        open,
        quit,
        toggle,
        previous,
        next,
        companion,
        mcp,
        applied: Mutex::new(model),
    };

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(REFRESH_INTERVAL);
        loop {
            interval.tick().await;
            items.apply(read_model(&app, &state).await);
        }
    });
    Ok(())
}

async fn read_model(app: &AppHandle, state: &AppState) -> TrayModel {
    let lang = app
        .state::<TauriBridgeState>()
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|store| store.get_general_settings().language)
        .unwrap_or_default();
    let (playing, track) = {
        let snapshot = state.snapshot.read().await;
        (
            snapshot.playback.status == PlaybackStatus::Playing,
            snapshot
                .track
                .as_ref()
                .map(|t| (t.title.clone(), t.artist.clone())),
        )
    };
    TrayModel {
        lang,
        playing,
        has_track: track.is_some(),
        track,
        devices: state.live_device_names().await,
        mcp_enabled: crate::remote::mcp::is_enabled(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model() -> TrayModel {
        TrayModel {
            lang: "pt-BR".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn labels_reflect_playback_companion_and_mcp() {
        let idle = model().labels();
        assert_eq!(idle.toggle, "Reproduzir");
        assert_eq!(idle.companion, "○ Companion: nenhum celular conectado");
        assert_eq!(idle.mcp, "○ MCP: desativado");

        let active = TrayModel {
            playing: true,
            devices: vec!["Pixel 8".to_string()],
            mcp_enabled: true,
            ..model()
        }
        .labels();
        assert_eq!(active.toggle, "Pausar");
        assert_eq!(active.companion, "● Companion: Pixel 8");
        assert_eq!(active.mcp, "● MCP: ativo");

        let many = TrayModel {
            lang: "en".to_string(),
            devices: vec!["A".to_string(), "B".to_string()],
            ..Default::default()
        }
        .labels();
        assert_eq!(many.companion, "● Companion: 2 phones connected");
    }

    #[test]
    fn device_names_are_safe_for_menus() {
        assert_eq!(menu_text("Tom & Ana\n", MENU_DEVICE_MAX), "Tom && Ana");
        assert_eq!(menu_text(&"x".repeat(50), 32), format!("{}…", "x".repeat(31)));
    }

    #[test]
    fn current_track_is_shown_in_menu_and_tooltip() {
        let idle = model().labels();
        assert_eq!(idle.now_playing, "Nada tocando");
        assert_eq!(idle.tooltip, APP_NAME);

        let playing = TrayModel {
            track: Some(("Rock & Roll".to_string(), "Led Zeppelin".to_string())),
            ..model()
        }
        .labels();
        assert_eq!(playing.now_playing, "♪ Rock && Roll — Led Zeppelin");
        assert_eq!(playing.tooltip, format!("{APP_NAME}\nRock & Roll — Led Zeppelin"));

        let no_artist = TrayModel {
            track: Some(("Live".to_string(), " ".to_string())),
            ..model()
        }
        .labels();
        assert_eq!(no_artist.now_playing, "♪ Live");

        let long = TrayModel {
            track: Some(("t".repeat(300), "a".to_string())),
            ..model()
        }
        .labels();
        assert_eq!(long.tooltip.chars().count(), TOOLTIP_MAX);
        assert!(long.tooltip.ends_with('…'));
        assert_eq!(long.now_playing.chars().count(), 2 + MENU_TRACK_MAX);
    }
}
