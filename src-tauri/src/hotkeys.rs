//! Atalhos globais configuráveis (funcionam com o Onda em segundo plano).
//!
//! Cada ação guarda um atalho no formato do `global-hotkey` (ex.: `Ctrl+Alt+KeyP`); o front
//! grava a partir de `KeyboardEvent.code`. Os atalhos mandam os mesmos comandos que o celular e
//! o MCP, pelo canal de comandos do app.

use std::collections::{BTreeMap, HashMap};
use std::str::FromStr;
use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

use crate::protocol::ClientCommand;

/// Ids das ações, na ordem da tela de configurações.
pub const ACTIONS: &[&str] = &[
    "playPause",
    "next",
    "previous",
    "like",
    "volumeUp",
    "volumeDown",
    "mute",
    "shuffle",
    "repeat",
];

const VOLUME_STEP: f64 = 0.05;

/// Atalho registrado (id do `global-hotkey`) → ação.
static REGISTERED: Mutex<Option<HashMap<u32, &'static str>>> = Mutex::new(None);
/// Volume antes de silenciar, para o atalho de mudo voltar a ele.
static VOLUME_BEFORE_MUTE: Mutex<Option<f64>> = Mutex::new(None);

fn action_id(action: &str) -> Option<&'static str> {
    ACTIONS.iter().copied().find(|a| *a == action)
}

/// Lê um atalho gravado. Exige um modificador (Ctrl, Alt, Shift ou Win), exceto para teclas
/// de função e de mídia, para um atalho global não roubar uma letra comum de todos os apps.
pub fn parse(accelerator: &str) -> Result<Shortcut, String> {
    let shortcut = Shortcut::from_str(accelerator).map_err(|_| "invalid".to_string())?;
    let key = accelerator.rsplit('+').next().unwrap_or_default().to_ascii_uppercase();
    let standalone_ok = (key.starts_with('F') && key[1..].parse::<u8>().is_ok())
        || key.starts_with("MEDIA")
        || key.starts_with("AUDIOVOLUME");
    if shortcut.mods.is_empty() && !standalone_ok {
        return Err("needsModifier".to_string());
    }
    Ok(shortcut)
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, shortcut, event: ShortcutEvent| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            let action = REGISTERED
                .lock()
                .ok()
                .and_then(|map| map.as_ref().and_then(|m| m.get(&shortcut.id()).copied()));
            if let Some(action) = action {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { run(&app, action).await });
            }
        })
        .build()
}

/// Registra todos os atalhos salvos. Devolve as ações cujo atalho não pôde ser registrado.
pub fn apply_all(app: &AppHandle, hotkeys: &BTreeMap<String, String>) -> Vec<String> {
    let manager = app.global_shortcut();
    let _ = manager.unregister_all();
    let mut map = HashMap::new();
    let mut failed = Vec::new();
    for (action, accelerator) in hotkeys {
        let Some(action) = action_id(action) else { continue };
        match parse(accelerator) {
            Ok(shortcut) if manager.register(shortcut).is_ok() => {
                map.insert(shortcut.id(), action);
            }
            _ => failed.push(action.to_string()),
        }
    }
    if let Ok(mut registered) = REGISTERED.lock() {
        *registered = Some(map);
    }
    if !failed.is_empty() {
        tracing::warn!("Hotkeys not registered: {failed:?}");
    }
    failed
}

/// Troca o atalho de uma ação. Erros: `unknownAction`, `invalid`, `needsModifier`,
/// `conflict:<ação>` (já usado no Onda) e `unavailable` (outro programa já usa).
pub fn set(
    app: &AppHandle,
    hotkeys: &mut BTreeMap<String, String>,
    action: &str,
    accelerator: Option<&str>,
) -> Result<(), String> {
    let action = action_id(action).ok_or_else(|| "unknownAction".to_string())?;
    let manager = app.global_shortcut();
    let new_shortcut = accelerator.map(parse).transpose()?;

    if let Some(shortcut) = new_shortcut {
        let taken = hotkeys.iter().find(|(other, acc)| {
            other.as_str() != action && parse(acc).is_ok_and(|s| s.id() == shortcut.id())
        });
        if let Some((other, _)) = taken {
            return Err(format!("conflict:{other}"));
        }
    }

    let old_shortcut = hotkeys.get(action).and_then(|acc| parse(acc).ok());
    if old_shortcut.map(|s| s.id()) == new_shortcut.map(|s| s.id()) && accelerator.is_some() {
        return Ok(());
    }
    if let Some(old) = old_shortcut {
        let _ = manager.unregister(old);
    }
    if let Some(shortcut) = new_shortcut {
        if manager.register(shortcut).is_err() {
            if let Some(old) = old_shortcut {
                let _ = manager.register(old);
            }
            return Err("unavailable".to_string());
        }
    }

    if let Ok(mut registered) = REGISTERED.lock() {
        let map = registered.get_or_insert_with(HashMap::new);
        if let Some(old) = old_shortcut {
            map.remove(&old.id());
        }
        if let Some(shortcut) = new_shortcut {
            map.insert(shortcut.id(), action);
        }
    }
    match accelerator {
        Some(acc) => hotkeys.insert(action.to_string(), acc.to_string()),
        None => hotkeys.remove(action),
    };
    Ok(())
}

async fn run(app: &AppHandle, action: &str) {
    let state = app.state::<crate::TauriBridgeState>();
    let command = match action {
        "playPause" => ClientCommand::PlaybackToggle,
        "next" => ClientCommand::PlaybackNext,
        "previous" => ClientCommand::PlaybackPrev,
        "like" => ClientCommand::PlaybackLike,
        "shuffle" => ClientCommand::PlaybackShuffle,
        "repeat" => ClientCommand::PlaybackRepeat,
        "volumeUp" | "volumeDown" | "mute" => {
            let playback = state.app.get_snapshot().await.playback;
            let current = if playback.muted { 0.0 } else { playback.volume };
            let value = volume_after(action, current, &VOLUME_BEFORE_MUTE);
            ClientCommand::PlaybackVolume { value }
        }
        _ => return,
    };
    if let Err(err) = state.cmd_tx.send(command).await {
        tracing::warn!("Hotkey {action} failed: {err}");
    }
}

/// Novo volume para os atalhos de volume. O mudo guarda o volume e volta a ele.
fn volume_after(action: &str, current: f64, before_mute: &Mutex<Option<f64>>) -> f64 {
    let round = |v: f64| (v.clamp(0.0, 1.0) * 100.0).round() / 100.0;
    match action {
        "volumeUp" => round(current + VOLUME_STEP),
        "volumeDown" => round(current - VOLUME_STEP),
        _ => {
            let mut saved = before_mute.lock().unwrap_or_else(|e| e.into_inner());
            if current > 0.001 {
                *saved = Some(current);
                0.0
            } else {
                saved.take().filter(|v| *v > 0.001).unwrap_or(0.5)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcuts_from_the_settings_screen_are_read() {
        assert!(parse("Ctrl+Alt+KeyP").is_ok());
        assert!(parse("Shift+Super+ArrowRight").is_ok());
        assert!(parse("Ctrl+Numpad5").is_ok());
        assert!(parse("F9").is_ok());
        assert!(parse("MediaPlayPause").is_ok());
        assert!(parse("AudioVolumeUp").is_ok());
        assert_eq!(parse("KeyP").unwrap_err(), "needsModifier");
        assert_eq!(parse("Space").unwrap_err(), "needsModifier");
        assert_eq!(parse("Ctrl+Nope").unwrap_err(), "invalid");
    }

    #[test]
    fn volume_steps_and_mute_round_trip() {
        let saved = Mutex::new(None);
        assert_eq!(volume_after("volumeUp", 0.5, &saved), 0.55);
        assert_eq!(volume_after("volumeUp", 0.98, &saved), 1.0);
        assert_eq!(volume_after("volumeDown", 0.03, &saved), 0.0);
        assert_eq!(volume_after("mute", 0.7, &saved), 0.0);
        assert_eq!(volume_after("mute", 0.0, &saved), 0.7);
        // Já estava mudo sem volume guardado: volta para a metade.
        assert_eq!(volume_after("mute", 0.0, &saved), 0.5);
    }
}
