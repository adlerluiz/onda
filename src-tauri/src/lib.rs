pub mod audio;
pub mod deep_link;
pub mod hotkeys;
pub mod discord_rpc;
pub mod i18n;
pub mod mcp_stdio;
pub mod media;
pub mod plugins;
pub mod protocol;
pub mod providers;
pub mod remote;
pub mod state;
pub mod telemetry_db;
mod tray;
pub mod window;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tauri::{Emitter, Listener, Manager, State};
use tokio::sync::{broadcast, mpsc, RwLock};

use crate::audio::{list_output_devices, start_audio_loopback, AudioLoopbackConfig};
use crate::discord_rpc::DiscordRpcService;
use crate::media::{default_palette, extract_palette, LyricsService};
use crate::protocol::{
    AudioFrame, ClientCommand, PairingInfo, PlaybackState, PlayerSnapshot, ProviderId,
    SceneManifest, ServerEvent, TrackMetadata,
};
use crate::providers::{
    MediaCommand, MediaProvider, OsMediaProvider, ViewMode, WebviewProviderManager,
    WebviewViewState,
};
use crate::remote::{generate_pairing_token, render_qr_svg, start_remote_server, MdnsAdvertiser};
use crate::state::{AppState, ConnectedDevice, PendingPairingRequest};
use crate::telemetry_db::{SavedInsight, TelemetryDashboard, TelemetryDb};
use crate::window::{
    apply_window_profile, init_taskbar_toolbar, update_taskbar_language, update_taskbar_play_state,
    update_taskbar_progress, AppearanceSettings, GeneralSettings, IntegrationSettings,
    PairedDeviceRecord, PlaybackSettings, ShortcutSettings, WindowSettingsStore,
};

pub const APP_NAME: &str = env!("APP_NAME");

struct TauriBridgeState {
    app: AppState,
    cmd_tx: mpsc::Sender<ClientCommand>,
    audio_tx: broadcast::Sender<AudioFrame>,
    webview_manager: Arc<WebviewProviderManager>,
    active_provider: Arc<RwLock<Arc<dyn MediaProvider>>>,
    settings_store: RwLock<Option<WindowSettingsStore>>,
    last_webview_telemetry_ms: Arc<AtomicU64>,
    last_notified_key: Arc<RwLock<Option<(String, String)>>>,
    last_public_cover_url: Arc<RwLock<Option<(String, String)>>>,
    lyrics_service: Arc<LyricsService>,
    loopback_config: Arc<AudioLoopbackConfig>,
    telemetry_db: Arc<TelemetryDb>,
    discord_rpc: Arc<DiscordRpcService>,
    keep_awake: std::sync::Mutex<Option<keepawake::KeepAwake>>,
}

fn apply_prevent_sleep(slot: &std::sync::Mutex<Option<keepawake::KeepAwake>>, enabled: bool) {
    let Ok(mut guard) = slot.lock() else {
        return;
    };
    if enabled {
        if guard.is_none() {
            match keepawake::Builder::default()
                .idle(true)
                .sleep(true)
                .reason("Prevent system sleep while Onda is open")
                .app_name(APP_NAME)
                .create()
            {
                Ok(ka) => *guard = Some(ka),
                Err(e) => tracing::warn!("Failed to enable prevent_sleep: {e}"),
            }
        }
    } else {
        *guard = None;
    }
}

#[tauri::command]
async fn get_telemetry_dashboard(
    days: Option<u32>,
    provider: Option<String>,
    state: State<'_, TauriBridgeState>,
) -> Result<TelemetryDashboard, String> {
    let db = state.telemetry_db.clone();
    tokio::task::spawn_blocking(move || db.get_dashboard(days, provider))
        .await
        .map_err(|e| format!("Failed to query telemetry dashboard: {e}"))?
}

#[tauri::command]
async fn export_telemetry_data(
    format: String,
    days: Option<u32>,
    provider: Option<String>,
    state: State<'_, TauriBridgeState>,
) -> Result<String, String> {
    let db = state.telemetry_db.clone();
    tokio::task::spawn_blocking(move || db.export_data(&format, days, provider))
        .await
        .map_err(|e| format!("Failed to export telemetry data: {e}"))?
}

#[tauri::command]
async fn clear_telemetry_dashboard(state: State<'_, TauriBridgeState>) -> Result<(), String> {
    let db = state.telemetry_db.clone();
    tokio::task::spawn_blocking(move || db.clear_all())
        .await
        .map_err(|e| format!("Failed to clear telemetry dashboard: {e}"))?
}

#[tauri::command]
async fn get_saved_insights(
    state: State<'_, TauriBridgeState>,
) -> Result<Vec<SavedInsight>, String> {
    let db = state.telemetry_db.clone();
    tokio::task::spawn_blocking(move || db.list_insights())
        .await
        .map_err(|e| format!("Failed to list insights: {e}"))?
}

#[tauri::command]
async fn delete_saved_insight(id: i64, state: State<'_, TauriBridgeState>) -> Result<(), String> {
    let db = state.telemetry_db.clone();
    tokio::task::spawn_blocking(move || db.delete_insight(id))
        .await
        .map_err(|e| format!("Failed to delete insight: {e}"))?
}

#[tauri::command]
async fn get_snapshot(state: State<'_, TauriBridgeState>) -> Result<PlayerSnapshot, String> {
    Ok(state.app.get_snapshot().await)
}

#[tauri::command]
async fn get_scenes_catalog(state: State<'_, TauriBridgeState>) -> Result<Vec<SceneManifest>, String> {
    Ok(state.app.get_all_scenes().await)
}

#[tauri::command]
async fn set_plugin_scenes(
    scenes: Vec<SceneManifest>,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    state.app.set_dynamic_scenes(scenes).await;
    Ok(())
}

#[tauri::command]
async fn send_command(
    cmd: ClientCommand,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    state
        .cmd_tx
        .send(cmd)
        .await
        .map_err(|e| format!("Failed to queue command: {e}"))
}

fn resolve_computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| APP_NAME.to_string())
}

#[tauri::command]
async fn get_pairing_info(state: State<'_, TauriBridgeState>) -> Result<PairingInfo, String> {
    let port = *state.app.http_port.read().await;
    let ip = local_ip_address::local_ip()
        .map(|addr| addr.to_string())
        .unwrap_or_else(|_| "127.0.0.1".to_string());
    let token = state.app.get_pairing_token().await;
    tracing::info!(
        "get_pairing_info: port={port}, pairing_token_prefix={}",
        token.chars().take(6).collect::<String>()
    );
    let device_name = resolve_computer_name();
    let http_base_url = format!("http://{ip}:{port}");
    let ws_url = format!("ws://{ip}:{port}/ws?token={token}");
    let qr_payload = serde_json::json!({
        "wsUrl": ws_url,
        "httpBaseUrl": http_base_url,
        "token": token,
        "apiVersion": crate::remote::server::API_VERSION,
    })
    .to_string();
    let qr_svg = render_qr_svg(&qr_payload)?;

    Ok(PairingInfo {
        device_name,
        ws_url,
        http_base_url,
        token,
        qr_payload,
        qr_svg,
    })
}

#[tauri::command]
async fn rotate_pairing_token(state: State<'_, TauriBridgeState>) -> Result<PairingInfo, String> {
    state
        .app
        .rotate_pairing_token(generate_pairing_token())
        .await;
    get_pairing_info(state).await
}

#[tauri::command]
async fn subscribe_audio(
    on_frame: Channel<AudioFrame>,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    let mut rx = state.audio_tx.subscribe();
    tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(frame) => {
                    if on_frame.send(frame).is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    Ok(())
}

async fn app_strings(state: &TauriBridgeState) -> crate::i18n::RustStrings {
    let language = state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_general_settings().language)
        .unwrap_or_default();
    crate::i18n::strings_for(&language, APP_NAME)
}

#[tauri::command]
async fn open_detached_visualizer(
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("visualizer-detached") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }

    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        "visualizer-detached",
        tauri::WebviewUrl::App("index.html?detached=1".into()),
    )
    .title(format!("{APP_NAME} — {}", app_strings(&state).await.immersive_window))
    .inner_size(1280.0, 800.0)
    .min_inner_size(640.0, 420.0)
    .decorations(true)
    .resizable(true)
    .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder
            .icon(icon)
            .map_err(|e| format!("Failed to set detached visualizer icon: {e}"))?;
    }

    builder
        .build()
        .map_err(|e| format!("Failed to open detached visualizer window: {e}"))?;

    Ok(())
}

#[tauri::command]
async fn open_miniplayer(
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("miniplayer") {
        let _ = win.close();
        if let Some(main) = app.get_window("main") {
            let _ = main.show();
            let _ = main.unminimize();
            let _ = main.set_focus();
        }
        return Ok(());
    }

    const WIDTH: f64 = 304.0;
    const HEIGHT: f64 = 148.0;

    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        "miniplayer",
        tauri::WebviewUrl::App("index.html?miniplayer=1".into()),
    )
    .title(app_strings(&state).await.miniplayer_window)
    .inner_size(WIDTH, HEIGHT)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .resizable(false)
    .shadow(false);

    if let Some(monitor) = app.primary_monitor().ok().flatten() {
        let pos = monitor.position();
        let size = monitor.size();
        let scale = monitor.scale_factor().max(1.0);
        let x = (pos.x as f64 + size.width as f64) / scale - WIDTH - 20.0;
        let y = (pos.y as f64 + size.height as f64) / scale - HEIGHT - 64.0;
        builder = builder.position(x.max(0.0), y.max(0.0));
    } else {
        builder = builder.center();
    }

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder
            .icon(icon)
            .map_err(|e| format!("Failed to set miniplayer icon: {e}"))?;
    }

    builder
        .build()
        .map_err(|e| format!("Failed to open miniplayer window: {e}"))?;

    if let Some(main) = app.get_window("main") {
        let _ = main.hide();
    }

    Ok(())
}

#[tauri::command]
async fn focus_main_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(mini) = app.get_webview_window("miniplayer") {
        let _ = mini.close();
    }
    if let Some(win) = app.get_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    Ok(())
}

fn provider_accent_hex(id: ProviderId) -> &'static str {
    match id {
        ProviderId::Spotify => "#1DB954",
        ProviderId::Youtube => "#FF0033",
        ProviderId::YoutubeMusic => "#FF2D55",
        ProviderId::AppleMusic => "#FA243C",
        ProviderId::AmazonMusic => "#00A8E1",
        ProviderId::Tidal => "#00E5FF",
        ProviderId::Deezer => "#A238FF",
        ProviderId::Qobuz => "#38BDF8",
        ProviderId::Soundcloud => "#FF5500",
        ProviderId::OsMedia | ProviderId::Local => "#7C5CFF",
    }
}

fn provider_icon_svg(id: ProviderId) -> &'static str {
    match id {
        ProviderId::Spotify => r#"<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/></svg>"#,
        ProviderId::Youtube => r##"<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path fill="currentColor" d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814z"/><path fill="#ffffff" d="M9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>"##,
        ProviderId::YoutubeMusic => r##"<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="12" fill="currentColor"/><path fill="#ffffff" d="M12 19.104c-3.924 0-7.104-3.18-7.104-7.104S8.076 4.896 12 4.896s7.104 3.18 7.104 7.104-3.18 7.104-7.104 7.104zm0-13.332c-3.432 0-6.228 2.796-6.228 6.228S8.568 18.228 12 18.228s6.228-2.796 6.228-6.228S15.432 5.772 12 5.772zM9.684 15.54V8.46L15.816 12l-6.132 3.54z"/></svg>"##,
        ProviderId::AppleMusic => r##"<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="18" height="18" rx="4" fill="#ffffff"/><path fill="currentColor" d="M23.994 6.124a9.23 9.23 0 00-.24-2.19c-.317-1.31-1.062-2.31-2.18-3.043a5.022 5.022 0 00-1.877-.726 10.496 10.496 0 00-1.564-.15c-.04-.003-.083-.01-.124-.013H5.986c-.152.01-.303.017-.455.026-.747.043-1.49.123-2.193.4-1.336.53-2.3 1.452-2.865 2.78-.192.448-.292.925-.363 1.408-.056.392-.088.785-.1 1.18 0 .032-.007.062-.01.093v12.223c.01.14.017.283.027.424.05.815.154 1.624.497 2.373.65 1.42 1.738 2.353 3.234 2.801.42.127.856.187 1.293.228.555.053 1.11.06 1.667.06h11.03a12.5 12.5 0 001.57-.1c.822-.106 1.596-.35 2.295-.81a5.046 5.046 0 001.88-2.207c.186-.42.293-.87.37-1.324.113-.675.138-1.358.137-2.04-.002-3.8 0-7.595-.003-11.393zm-6.423 3.99v5.712c0 .417-.058.827-.244 1.206-.29.59-.76.962-1.388 1.14-.35.1-.706.157-1.07.173-.95.045-1.773-.6-1.943-1.536a1.88 1.88 0 011.038-2.022c.323-.16.67-.25 1.018-.324.378-.082.758-.153 1.134-.24.274-.063.457-.23.51-.516a.904.904 0 00.02-.193c0-1.815 0-3.63-.002-5.443a.725.725 0 00-.026-.185c-.04-.15-.15-.243-.304-.234-.16.01-.318.035-.475.066-.76.15-1.52.303-2.28.456l-2.325.47-1.374.278c-.016.003-.032.01-.048.013-.277.077-.377.203-.39.49-.002.042 0 .086 0 .13-.002 2.602 0 5.204-.003 7.805 0 .42-.047.836-.215 1.227-.278.64-.77 1.04-1.434 1.233-.35.1-.71.16-1.075.172-.96.036-1.755-.6-1.92-1.544-.14-.812.23-1.685 1.154-2.075.357-.15.73-.232 1.108-.31.287-.06.575-.116.86-.177.383-.083.583-.323.6-.714v-.15c0-2.96 0-5.922.002-8.882 0-.123.013-.25.042-.37.07-.285.273-.448.546-.518.255-.066.515-.112.774-.165.733-.15 1.466-.296 2.2-.444l2.27-.46c.67-.134 1.34-.27 2.01-.403.22-.043.442-.088.663-.106.31-.025.523.17.554.482.008.073.012.148.012.223.002 1.91.002 3.822 0 5.732z"/></svg>"##,
        ProviderId::AmazonMusic => r#"<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M14.8454 9.4083c-1.3907 1.0194-3.405 1.563-5.1424 1.563a9.333 9.333 0 0 1-6.2768-2.3835c-.1313-.117-.0143-.277.1415-.1846a12.693 12.693 0 0 0 6.285 1.6574c1.5384 0 3.2348-.318 4.7917-.9764.2359-.0985.4328.1538.203.324h-.002zm.5784-.6564c-.1784-.2257-1.1753-.1087-1.6225-.0554-.1374.0164-.158-.1026-.0349-.1867.796-.5558 2.0984-.3958 2.2502-.2092.1539.1867-.041 1.4872-.7856 2.1087-.1149.0964-.2236.0451-.1723-.082.1682-.4165.5436-1.3498.3651-1.5754zm-1.5917-4.1702v-.5394c0-.082.0615-.1375.1374-.1375h2.4348c.078 0 .1395.0554.1395.1354v.4636c0 .078-.0656.1805-.1846.3405L15.0997 6.635c.4677-.0102.9641.0595 1.3887.2974.0964.0534.123.1334.1292.2113v.5744c0 .082-.0882.1723-.1784.123a2.8163 2.8163 0 0 0-2.5723.0062c-.0861.0451-.1743-.0451-.1743-.1251v-.5477c0-.0882.002-.238.0902-.3713l1.4626-2.0881h-1.2718c-.078 0-.1415-.0534-.1436-.1354l.002.002zm4.808-.7466c1.0995 0 1.6944.9395 1.6944 2.1333 0 1.1528-.6564 2.0676-1.6943 2.0676-1.079 0-1.6656-.9395-1.6656-2.1087 0-1.1774.5948-2.0922 1.6656-2.0922zm.0062.7713c-.5456 0-.5805.7384-.5805 1.202 0 .4615-.0061 1.4481.5744 1.4481.5743 0 .601-.7958.601-1.282 0-.318-.0144-.6994-.1108-1.001-.082-.2625-.2482-.3671-.4841-.3671zm-6.008 3.3414c-.0493.041-.1395.0451-.1744.0164-.2543-.1949-.4246-.4923-.4246-.4923-.4061.4123-.6954.5374-1.2225.5374-.6215 0-1.1077-.3835-1.1077-1.1486a1.2512 1.2512 0 0 1 .7897-1.2041c.402-.1764.9641-.2072 1.3928-.2564 0 0 .0349-.4615-.0902-.6297a.521.521 0 0 0-.4164-.1908c-.2728 0-.5395.1477-.5928.4328-.0144.082-.0739.1518-.1395.1436L9.945 5.08a.1292.1292 0 0 1-.1108-.1537c.1641-.8657.9498-1.1282 1.6554-1.1282.361 0 .8307.0964 1.1158.3671.359.3344.3262.7795.3262 1.2677v1.1487c0 .3446.1436.4964.279.681.0471.0677.0574.1477-.002.197-.1519.125-.5703.4881-.5703.4881zm-.7467-1.7969v-.16c-.5353 0-1.1015.115-1.1015.7426 0 .318.1662.5333.4513.5333.2051 0 .3938-.1272.5128-.3344.1436-.2564.1374-.4943.1374-.7815zM2.9278 7.948c-.0472.041-.1375.045-.1723.0163-.2544-.1949-.4246-.4923-.4246-.4923-.4082.4123-.6954.5374-1.2226.5374-.6235 0-1.1076-.3835-1.1076-1.1486a1.2512 1.2512 0 0 1 .7897-1.2041c.402-.1764.964-.2072 1.3928-.2564 0 0 .0348-.4615-.0903-.6297a.521.521 0 0 0-.4164-.1908c-.2748 0-.5395.1477-.5928.4328-.0143.082-.0759.1518-.1395.1436L.2345 5.08a.1292.1292 0 0 1-.1087-.1537c.162-.8657.9497-1.1282 1.6553-1.1282.361 0 .8308.0964 1.1159.3671.359.3344.324.7795.324 1.2677v1.1487c0 .3446.1437.4964.279.681.0472.0677.0575.1477-.002.197-.1518.125-.5702.4881-.5702.4881zm-.7446-1.797v-.16c-.5354 0-1.1015.115-1.1015.7426 0 .318.164.5333.4512.5333.2052 0 .3939-.1272.5128-.3344.1436-.2564.1375-.4943.1375-.7815zm2.9127-.3343v2.002a.1379.1379 0 0 1-.1395.1374H4.218a.1374.1374 0 0 1-.1395-.1374v-3.766a.1379.1379 0 0 1 .1395-.1375h.6913a.1374.1374 0 0 1 .1374.1374v.482h.0143c.1805-.4758.519-.6994.9744-.6994.4636 0 .7528.2236.962.6995a1.0523 1.0523 0 0 1 1.0215-.6995c.3118 0 .6502.1272.8574.4143.236.318.1867.7795.1867 1.1857v2.3855c0 .076-.0636.1354-.1436.1354H8.181a.1374.1374 0 0 1-.1334-.1354v-2.004c0-.16.0144-.558-.0205-.7077-.0554-.2564-.2215-.3282-.4369-.3282a.4923.4923 0 0 0-.441.3118c-.076.1908-.0698.5087-.0698.724v2.0041c0 .076-.0635.1354-.1435.1354h-.7385a.1374.1374 0 0 1-.1333-.1354v-2.004c0-.4226.0677-1.042-.4574-1.042-.5334 0-.5128.603-.5128 1.042h.002zm16.8077 2.002a.1374.1374 0 0 1-.1374.1374h-.7405a.1374.1374 0 0 1-.1374-.1374v-3.766a.1374.1374 0 0 1 .1374-.1375h.683c.0821 0 .1396.0636.1396.1067v.5764h.0143c.2051-.517.4964-.7631 1.0092-.7631.3323 0 .6564.119.8636.4451.1928.3036.1928.8123.1928 1.1774V7.837a.1395.1395 0 0 1-.1415.119h-.7426a.1395.1395 0 0 1-.1313-.119V5.552c0-.763-.2933-.7856-.4635-.7856-.197 0-.357.1538-.4246.2953a1.7025 1.7025 0 0 0-.1231.722l.002 2.0349zM.1914 20.0582c-.1271 0-.1907-.0615-.1907-.1907v-4.4491c0-.1272.0636-.1908.1907-.1908H.616c.0616 0 .1129.0144.1477.039.0349.0246.0595.0738.0718.1436l.0575.3035c.6133-.4184 1.2102-.6276 1.7907-.6276.5948 0 .9969.2256 1.2081.6769.6318-.4513 1.2636-.677 1.8954-.677.441 0 .7794.1231 1.0153.3693.236.2502.3549.603.3549 1.0584v3.3538c0 .1271-.0656.1907-.1928.1907h-.5641c-.1272 0-.1928-.0615-.1928-.1907v-3.085c0-.318-.0616-.5539-.1805-.7057-.1231-.1538-.3139-.2297-.5744-.2297-.4677 0-.9353.1436-1.4092.4307a.997.997 0 0 1 .0103.1416v3.448c0 .1272-.0636.1908-.1908.1908H3.297c-.1272 0-.1908-.0615-.1908-.1907v-3.085c0-.318-.0615-.5539-.1825-.7057-.1231-.1538-.3139-.2297-.5744-.2297-.4861 0-.9517.1395-1.399.4205v3.5999c0 .1271-.0615.1907-.1907.1907H.1914zm9.731.1436c-.4533 0-.8-.1272-1.044-.3815-.242-.2544-.3631-.6133-.3631-1.0769v-3.321c0-.1292.0615-.1927.1908-.1927h.564c.1293 0 .1929.0635.1929.1907v3.0215c0 .3425.0656.5948.201.7569.1333.162.3487.242.642.242.4595 0 .923-.1518 1.3887-.4574v-3.565c0-.1272.0615-.1908.1908-.1908h.564c.1293 0 .1929.0636.1929.1908v4.4511c0 .1252-.0636.1887-.1928.1887h-.4103c-.0636 0-.1149-.0123-.1497-.0369-.0349-.0266-.0575-.0738-.0718-.1436l-.0657-.3323c-.5948.437-1.204.6564-1.8297.6564zm5.4399 0c-.5374 0-1.0195-.0882-1.4461-.2666a.3754.3754 0 0 1-.158-.1047c-.0287-.039-.043-.0984-.043-.1805v-.2687c0-.1148.0369-.1723.1148-.1723.0452 0 .1231.0205.238.0575.4225.1333.8615.199 1.3128.199.3138 0 .5517-.0616.7138-.1806.164-.121.244-.2954.244-.523a.4923.4923 0 0 0-.1476-.3734 1.606 1.606 0 0 0-.5415-.285l-.8144-.3037c-.7097-.2605-1.0625-.7056-1.0625-1.3333 0-.4143.16-.7487.484-1.001.3221-.2543.7447-.3815 1.2677-.3815a3.487 3.487 0 0 1 1.2164.2195c.076.0246.1313.0574.1641.0985.0308.041.0472.1025.0472.1846v.2584c0 .1149-.041.1723-.123.1723a.8615.8615 0 0 1-.2216-.0472 3.5495 3.5495 0 0 0-1.0359-.1538c-.6112 0-.919.2072-.919.6195 0 .164.0514.2953.154.3897.1025.0964.3035.201.603.3159l.7466.2872c.3774.1436.6482.318.8144.519.1661.1989.2482.4574.2482.7753 0 .4513-.1682.8102-.5067 1.0769-.3385.2666-.7877.4-1.3497.4v.002zm3.0645-.1436c-.1272 0-.1928-.0615-.1928-.1907v-4.4491c0-.1272.0656-.1908.1928-.1908h.5641c.1272 0 .1928.0636.1928.1908v4.4511c0 .1251-.0656.1887-.1928.1887h-.564zm.2872-5.688c-.1846 0-.3303-.0513-.437-.1559a.558.558 0 0 1-.1579-.4143c0-.1724.0534-.3098.158-.4144a.5907.5907 0 0 1 .4369-.158c.1846 0 .3282.0534.4349.158.1066.1026.1579.242.1579.4144 0 .1702-.0513.3076-.158.4143-.1046.1026-.2502.1559-.4348.1559zm4.002 5.7926c-.7529 0-1.3293-.2133-1.7272-.642-.4-.4307-.599-1.0502-.599-1.8625 0-.8061.2052-1.4318.6175-1.8728.4102-.441.9948-.6625 1.7476-.6625.3446 0 .683.0615 1.0154.1825.0697.0247.119.0554.1477.0944s.043.1026.043.1908v.2564c0 .1271-.041.1907-.123.1907-.0329 0-.082-.0082-.1539-.0287a2.8307 2.8307 0 0 0-.7959-.1128c-.5353 0-.923.1333-1.1589.404s-.3528.6996-.3528 1.2924v.123c0 .5764.119 1.001.359 1.2718.24.2687.6174.404 1.1343.404.2666 0 .5538-.043.8615-.1332.0718-.0206.119-.0288.1436-.0288.082 0 .1251.0636.1251.1908v.2585c0 .082-.0123.1435-.039.1805-.0246.0369-.0759.0718-.1518.1025-.3138.1354-.6769.201-1.0933.201z"/></svg>"#,
        ProviderId::Tidal => r##"<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="5.5" fill="#000000"/><g transform="translate(3.6, 3.6) scale(0.7)"><path fill="#ffffff" d="M12.012 3.992L8.008 7.996 4.004 3.992 0 7.996 4.004 12l4.004-4.004L12.012 12l-4.004 4.004 4.004 4.004 4.004-4.004L12.012 12l4.004-4.004-4.004-4.004zM16.042 7.996l3.979-3.979L24 7.996l-3.979 3.979z"/></g></svg>"##,
        ProviderId::Deezer => r#"<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M.693 10.024c.381 0 .693-1.256.693-2.807 0-1.55-.312-2.807-.693-2.807C.312 4.41 0 5.666 0 7.217s.312 2.808.693 2.808ZM21.038 1.56c-.364 0-.684.805-.91 2.096C19.765 1.446 19.184 0 18.526 0c-.78 0-1.464 2.036-1.784 5-.312-2.158-.788-3.536-1.325-3.536-.745 0-1.386 2.704-1.62 6.472-.442-1.932-1.083-3.145-1.793-3.145s-1.35 1.213-1.793 3.145c-.242-3.76-.874-6.463-1.628-6.463-.537 0-1.013 1.378-1.325 3.535C6.938 2.036 6.262 0 5.474 0c-.658 0-1.247 1.447-1.602 3.665-.217-1.291-.546-2.105-.91-2.105-.675 0-1.221 2.807-1.221 6.272 0 3.466.546 6.273 1.221 6.273.277 0 .537-.476.736-1.273.32 2.928.996 4.938 1.776 4.938.606 0 1.143-1.204 1.507-3.11.251 3.622.875 6.195 1.602 6.195.46 0 .875-1.023 1.187-2.677C10.142 21.6 11 24 12.004 24c1.005 0 1.863-2.4 2.235-5.822.312 1.654.727 2.677 1.186 2.677.728 0 1.352-2.573 1.603-6.195.364 1.906.9 3.11 1.507 3.11.78 0 1.455-2.01 1.775-4.938.208.797.46 1.273.737 1.273.675 0 1.22-2.807 1.22-6.273-.008-3.457-.553-6.272-1.23-6.272ZM23.307 10.024c.381 0 .693-1.256.693-2.807 0-1.55-.312-2.807-.693-2.807-.381 0-.693 1.256-.693 2.807s.312 2.808.693 2.808Z"/></svg>"#,
        ProviderId::Qobuz => r##"<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="5.5" fill="#000000"/><g stroke="#ffffff" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="5.8" cy="12" r="2.4"/><path d="M8.2 12V18"/><path d="M10.6 6V12"/><circle cx="13" cy="12" r="2.4"/><path d="M17.6 9.6H20.8L17.6 14.4H20.8"/></g></svg>"##,
        ProviderId::Soundcloud => r#"<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M23.999 14.165c-.052 1.796-1.612 3.169-3.4 3.169h-8.18a.68.68 0 0 1-.675-.683V7.862a.747.747 0 0 1 .452-.724s.75-.513 2.333-.513a5.364 5.364 0 0 1 2.763.755 5.433 5.433 0 0 1 2.57 3.54c.282-.08.574-.121.868-.12.884 0 1.73.358 2.347.992s.948 1.49.922 2.373ZM10.721 8.421c.247 2.98.427 5.697 0 8.672a.264.264 0 0 1-.53 0c-.395-2.946-.22-5.718 0-8.672a.264.264 0 0 1 .53 0ZM9.072 9.448c.285 2.659.37 4.986-.006 7.655a.277.277 0 0 1-.55 0c-.331-2.63-.256-5.02 0-7.655a.277.277 0 0 1 .556 0Zm-1.663-.257c.27 2.726.39 5.171 0 7.904a.266.266 0 0 1-.532 0c-.38-2.69-.257-5.21 0-7.904a.266.266 0 0 1 .532 0Zm-1.647.77a26.108 26.108 0 0 1-.008 7.147.272.272 0 0 1-.542 0 27.955 27.955 0 0 1 0-7.147.275.275 0 0 1 .55 0Zm-1.67 1.769c.421 1.865.228 3.5-.029 5.388a.257.257 0 0 1-.514 0c-.21-1.858-.398-3.549 0-5.389a.272.272 0 0 1 .543 0Zm-1.655-.273c.388 1.897.26 3.508-.01 5.412-.026.28-.514.283-.54 0-.244-1.878-.347-3.54-.01-5.412a.283.283 0 0 1 .56 0Zm-1.668.911c.4 1.268.257 2.292-.026 3.572a.257.257 0 0 1-.514 0c-.241-1.262-.354-2.312-.023-3.572a.283.283 0 0 1 .563 0Z"/></svg>"#,
        ProviderId::OsMedia | ProviderId::Local => r#"<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z"/></svg>"#,
    }
}

async fn with_default_provider(
    state: &TauriBridgeState,
    mut view_state: WebviewViewState,
) -> WebviewViewState {
    view_state.default_provider = state
        .settings_store
        .read()
        .await
        .as_ref()
        .and_then(|s| s.get_default_provider());

    let remote_providers = crate::state::RemoteProvidersState {
        active_provider: view_state.active_provider,
        default_provider: view_state.default_provider,
        providers: view_state
            .providers
            .iter()
            .map(|p| crate::state::RemoteProviderItem {
                id: p.id,
                name: p.name.clone(),
                url: p.url.clone(),
                accent: provider_accent_hex(p.id).to_string(),
                icon_svg: provider_icon_svg(p.id).to_string(),
                logged_in: p.has_session,
                is_default: view_state.default_provider == Some(p.id),
                is_active: view_state.active_provider == Some(p.id),
                is_loaded: p.is_loaded,
            })
            .collect(),
    };
    state.app.update_providers_state(remote_providers).await;

    view_state
}

#[tauri::command]
async fn get_webview_state(
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<WebviewViewState, String> {
    let view_state = state.webview_manager.get_state(&app).await;
    Ok(with_default_provider(&state, view_state).await)
}

#[tauri::command]
async fn open_provider_login(
    provider: ProviderId,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    let title = app_strings(&state).await.login_window;
    state.webview_manager.open_login(&app, provider, title).await
}

#[tauri::command]
async fn set_webview_view_mode(
    provider: Option<ProviderId>,
    view_mode: ViewMode,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<WebviewViewState, String> {
    let prev_provider = state.webview_manager.get_state(&app).await.active_provider;
    let view_state = state
        .webview_manager
        .set_view_mode(&app, provider, view_mode)
        .await?;
    if view_state.active_provider != prev_provider {
        if let Some(next) = view_state.active_provider {
            let next_provider: Arc<dyn MediaProvider> =
                Arc::new(OsMediaProvider::for_provider(next));
            let caps = next_provider.capabilities();
            {
                let mut guard = state.active_provider.write().await;
                *guard = next_provider;
            }
            state.last_webview_telemetry_ms.store(0, Ordering::Relaxed);
            state.app.update_capabilities(next, caps).await;
        }
    }
    Ok(with_default_provider(&state, view_state).await)
}

#[tauri::command]
async fn set_webview_occluded(
    occluded: bool,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    state
        .webview_manager
        .set_overlay_occluded(&app, occluded)
        .await
}

#[tauri::command]
async fn capture_provider_still(
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<Option<String>, String> {
    Ok(state.webview_manager.capture_visible(&app).await)
}

#[tauri::command]
async fn search_provider(
    provider: ProviderId,
    query: String,
    fresh: bool,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    state
        .webview_manager
        .search(&app, provider, &query, fresh)
        .await
}

#[tauri::command]
async fn sync_webview_bounds(
    top_inset: Option<f64>,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    state
        .webview_manager
        .sync_bounds(&app, top_inset)
        .await
}

#[tauri::command]
async fn clear_provider_session(
    provider: ProviderId,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<WebviewViewState, String> {
    let view_state = state.webview_manager.clear_session(&app, provider).await?;
    Ok(with_default_provider(&state, view_state).await)
}

#[tauri::command]
async fn set_default_provider(
    provider: Option<ProviderId>,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<WebviewViewState, String> {
    if let Some(ref store) = *state.settings_store.read().await {
        store.set_default_provider(provider);
    }
    let view_state = state.webview_manager.get_state(&app).await;
    Ok(with_default_provider(&state, view_state).await)
}

#[tauri::command]
async fn get_general_settings(
    state: State<'_, TauriBridgeState>,
) -> Result<GeneralSettings, String> {
    Ok(state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_general_settings())
        .unwrap_or_default())
}

#[tauri::command]
async fn set_general_settings(
    mut general: GeneralSettings,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<GeneralSettings, String> {
    general.language = crate::i18n::normalize_language(&general.language);
    let (launch_changed, lang_changed, sleep_changed) =
        if let Some(ref store) = *state.settings_store.read().await {
            let prev = store.get_general_settings();
            store.set_general_settings(general.clone());
            (
                prev.launch_at_startup != general.launch_at_startup,
                prev.language != general.language,
                prev.prevent_sleep != general.prevent_sleep,
            )
        } else {
            (false, false, false)
        };
    if launch_changed {
        use tauri_plugin_autostart::ManagerExt;
        let autostart = app.autolaunch();
        if general.launch_at_startup {
            let _ = autostart.enable();
        } else {
            let _ = autostart.disable();
        }
    }
    if sleep_changed {
        apply_prevent_sleep(&state.keep_awake, general.prevent_sleep);
    }
    if lang_changed {
        update_taskbar_language(&app, &general.language);
    }
    Ok(general)
}

#[tauri::command]
async fn get_appearance_settings(
    state: State<'_, TauriBridgeState>,
) -> Result<AppearanceSettings, String> {
    Ok(state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_appearance_settings())
        .unwrap_or_default())
}

#[tauri::command]
async fn set_appearance_settings(
    appearance: AppearanceSettings,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<AppearanceSettings, String> {
    let saved = if let Some(ref store) = *state.settings_store.read().await {
        store.set_appearance_settings(appearance)
    } else {
        appearance
    };
    state
        .webview_manager
        .set_page_zoom(&app, saved.page_zoom)
        .await?;
    Ok(saved)
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WebviewTelemetry {
    provider: ProviderId,
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    status: crate::protocol::PlaybackStatus,
    position_ms: u64,
    duration_ms: u64,
    volume: f64,
    muted: bool,
    #[serde(default)]
    shuffle: bool,
    #[serde(default = "default_repeat_mode")]
    repeat: crate::protocol::RepeatMode,
    #[serde(default)]
    liked: bool,
    #[serde(default)]
    queue: Vec<crate::protocol::QueueItem>,
    /// Anúncio no lugar da música; título, artista, posição e duração são então os do anúncio.
    #[serde(default)]
    ad: Option<crate::protocol::AdState>,
}

fn default_repeat_mode() -> crate::protocol::RepeatMode {
    crate::protocol::RepeatMode::Off
}

fn now_epoch_ms_u64() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

async fn process_webview_telemetry(
    payload: WebviewTelemetry,
    app: &tauri::AppHandle,
    bridge: &TauriBridgeState,
) -> Result<(), String> {
    let view_state = bridge.webview_manager.get_state(app).await;
    if view_state.active_provider != Some(payload.provider) {
        return Ok(());
    }

    bridge
        .last_webview_telemetry_ms
        .store(now_epoch_ms_u64(), Ordering::Relaxed);

    // Durante um anúncio a faixa e a posição da música ficam como estavam: o que corre é o
    // tempo do anúncio, em `playback.ad`.
    let position_ms = if payload.ad.is_some() {
        bridge.app.get_snapshot().await.playback.position_ms
    } else {
        payload.position_ms
    };
    let playback = PlaybackState {
        status: payload.status,
        position_ms,
        synced_at: now_epoch_ms_u64(),
        volume: payload.volume.clamp(0.0, 1.0),
        muted: payload.muted,
        shuffle: payload.shuffle,
        repeat: payload.repeat,
        liked: payload.liked,
        ad: payload.ad.clone(),
    };

    let is_playing = payload.status == crate::protocol::PlaybackStatus::Playing;
    let prev_status = bridge.app.get_snapshot().await.playback.status;
    if prev_status != payload.status {
        tracing::info!(
            "WebView telemetry status: {:?} {:?} pos={}ms dur={}ms",
            payload.provider,
            payload.status,
            payload.position_ms,
            payload.duration_ms
        );
    }

    bridge.app.update_playback(playback).await;
    bridge.app.update_queue(payload.queue).await;
    update_taskbar_play_state(app, is_playing);
    let taskbar_progress_enabled = bridge
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_playback_settings().taskbar_progress)
        .unwrap_or(false);
    update_taskbar_progress(
        app,
        taskbar_progress_enabled,
        payload.status,
        payload.position_ms,
        payload.duration_ms,
    );

    // Anúncio não vira faixa: sem troca de música, letra, notificação nem estatística.
    if payload.ad.is_some()
        || (payload.title.trim().is_empty() && payload.artist.trim().is_empty())
    {
        return Ok(());
    }

    let track_id = hash_track_id(&payload.title, &payload.artist, payload.album.as_deref());
    let prev_track = bridge.app.get_snapshot().await.track;
    let prev_track_id = prev_track.as_ref().map(|t| t.id.clone());

    if prev_track_id.as_deref() != Some(&track_id) {
        let mut cover_toast_path: Option<std::path::PathBuf> = None;
        let mut local_cover_url: Option<String> = payload.cover_url.clone();
        let mut palette = default_palette();

        if let Some(ref remote_cover) = payload.cover_url {
            {
                let mut cover_guard = bridge.last_public_cover_url.write().await;
                *cover_guard = Some((track_id.clone(), remote_cover.clone()));
            }
            bridge
                .discord_rpc
                .set_public_cover(track_id.clone(), remote_cover.clone());

            if let Ok(resp) = reqwest::get(remote_cover).await {
                if let Ok(bytes) = resp.bytes().await {
                    let bytes_vec = bytes.to_vec();
                    if let Ok(p) = extract_palette(&bytes_vec) {
                        palette = p;
                    }
                    let path = std::env::temp_dir().join(format!("music-hub-toast-{track_id}.jpg"));
                    if std::fs::write(&path, &bytes_vec).is_ok() {
                        cover_toast_path = Some(path);
                    }
                    bridge
                        .app
                        .store_cover(track_id.clone(), "image/jpeg".to_string(), bytes_vec)
                        .await;
                    let is_http_cover = remote_cover.starts_with("http://")
                        || remote_cover.starts_with("https://");
                    if !is_http_cover {
                        let port = *bridge.app.http_port.read().await;
                        if port > 0 {
                            let ip = local_ip_address::local_ip()
                                .map(|a| a.to_string())
                                .unwrap_or_else(|_| "127.0.0.1".to_string());
                            local_cover_url =
                                Some(format!("http://{ip}:{port}/media/cover/{track_id}"));
                        }
                    }
                }
            }
        }

        let track_meta = TrackMetadata {
            id: track_id.clone(),
            title: payload.title.clone(),
            artist: payload.artist.clone(),
            album: payload.album.clone(),
            cover_url: local_cover_url,
            duration_ms: payload.duration_ms,
            palette,
            lyrics: None,
        };
        bridge.app.update_track(Some(track_meta)).await;

        let lyrics_service = bridge.lyrics_service.clone();
        let app_state_for_lyrics = bridge.app.clone();
        let l_track_id = track_id.clone();
        let l_artist = payload.artist.clone();
        let l_title = payload.title.clone();
        let l_album = payload.album.clone();
        let l_duration = payload.duration_ms;
        tokio::spawn(async move {
            if let Some(lyrics) = lyrics_service
                .get_lyrics(&l_artist, &l_title, l_album.as_deref(), l_duration)
                .await
            {
                let snap = app_state_for_lyrics.get_snapshot().await;
                if let Some(mut current_track) = snap.track {
                    if current_track.id == l_track_id {
                        current_track.lyrics = Some(lyrics);
                        app_state_for_lyrics.update_track(Some(current_track)).await;
                    }
                }
            }
        });

        if let Some(win) = app.get_window("main") {
            let win_title = if payload.artist.trim().is_empty() {
                payload.title.trim().to_string()
            } else if payload.title.trim().is_empty() {
                APP_NAME.to_string()
            } else {
                format!("{} - {}", payload.title.trim(), payload.artist.trim())
            };
            let _ = win.set_title(&win_title);
        }

        let notify_key = (
            payload.title.trim().to_lowercase(),
            payload.artist.trim().to_lowercase(),
        );
        let mut last_key_guard = bridge.last_notified_key.write().await;
        if payload.status == crate::protocol::PlaybackStatus::Playing
            && last_key_guard.as_ref() != Some(&notify_key)
        {
            *last_key_guard = Some(notify_key);
            let (should_notify, notify_lang) = bridge
                .settings_store
                .read()
                .await
                .as_ref()
                .map(|s| {
                    let g = s.get_general_settings();
                    (g.notify_on_track_change, g.language)
                })
                .unwrap_or_else(|| (false, "pt-BR".to_string()));
            if should_notify {
                let n_app = app.clone();
                let n_title = payload.title;
                let n_artist = payload.artist;
                std::thread::spawn(move || {
                    show_track_notification(
                        &n_app,
                        &n_title,
                        &n_artist,
                        cover_toast_path.as_deref(),
                        &notify_lang,
                    );
                });
            }
        }
    } else if let Some(mut track) = prev_track {
        if payload.duration_ms > 0
            && (track.duration_ms == 0
                || (track.duration_ms as i64 - payload.duration_ms as i64).abs() > 1500)
        {
            track.duration_ms = payload.duration_ms;
            bridge.app.update_track(Some(track)).await;
        }
    }

    let snap = bridge.app.get_snapshot().await;
    let liked = snap
        .track
        .as_ref()
        .filter(|t| t.id == track_id)
        .map(|_| payload.liked);
    bridge
        .telemetry_db
        .on_state_update(snap.provider, snap.track.as_ref(), &snap.playback, liked);
    bridge
        .discord_rpc
        .update_playback(snap.provider, snap.track.as_ref(), &snap.playback);

    Ok(())
}

#[tauri::command]
async fn report_webview_telemetry(
    payload: WebviewTelemetry,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<(), String> {
    process_webview_telemetry(payload, &app, &state).await
}

#[tauri::command]
async fn get_integration_settings(
    state: State<'_, TauriBridgeState>,
) -> Result<IntegrationSettings, String> {
    Ok(state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_integration_settings())
        .unwrap_or_default())
}

#[tauri::command]
async fn set_integration_settings(
    mut integrations: IntegrationSettings,
    state: State<'_, TauriBridgeState>,
) -> Result<IntegrationSettings, String> {
    let saved = if let Some(ref store) = *state.settings_store.read().await {
        // O token do MCP só muda via `rotate_mcp_token`; o valor vindo da UI é ignorado.
        integrations.mcp_token = store.get_integration_settings().mcp_token;
        if integrations.mcp_enabled && integrations.mcp_token.trim().is_empty() {
            integrations.mcp_token = generate_mcp_token();
        }
        store.set_integration_settings(integrations)
    } else {
        integrations
    };
    crate::remote::mcp::configure(saved.mcp_enabled, &saved.mcp_token);
    state
        .discord_rpc
        .update_config(saved.discord_rich_presence);
    let snap = state.app.get_snapshot().await;
    state
        .discord_rpc
        .update_playback(snap.provider, snap.track.as_ref(), &snap.playback);
    Ok(saved)
}

fn generate_mcp_token() -> String {
    format!("onda_mcp_{}{}", generate_pairing_token(), generate_pairing_token())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpInfo {
    enabled: bool,
    url: String,
    token: String,
    /// Caminho deste programa, para o assistente abrir com `--mcp`.
    command: String,
}

async fn build_mcp_info(state: &TauriBridgeState) -> McpInfo {
    let port = *state.app.http_port.read().await;
    let integrations = state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_integration_settings())
        .unwrap_or_default();
    McpInfo {
        enabled: integrations.mcp_enabled,
        url: format!("http://127.0.0.1:{port}/mcp"),
        token: integrations.mcp_token,
        command: std::env::current_exe()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
    }
}

#[tauri::command]
async fn get_mcp_info(state: State<'_, TauriBridgeState>) -> Result<McpInfo, String> {
    Ok(build_mcp_info(&state).await)
}

#[tauri::command]
async fn rotate_mcp_token(state: State<'_, TauriBridgeState>) -> Result<McpInfo, String> {
    {
        let guard = state.settings_store.read().await;
        let Some(store) = guard.as_ref() else {
            return Err("Settings are not available yet".to_string());
        };
        let mut integrations = store.get_integration_settings();
        integrations.mcp_token = generate_mcp_token();
        let saved = store.set_integration_settings(integrations);
        crate::remote::mcp::configure(saved.mcp_enabled, &saved.mcp_token);
    }
    Ok(build_mcp_info(&state).await)
}

static DOUBLE_TAP_ENABLED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static LAST_PLAY_PAUSE_MS: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
static DOUBLE_TAP_TX: std::sync::OnceLock<mpsc::UnboundedSender<()>> = std::sync::OnceLock::new();

#[cfg(target_os = "windows")]
unsafe extern "system" fn ll_keyboard_proc(
    n_code: i32,
    w_param: windows::Win32::Foundation::WPARAM,
    l_param: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, KBDLLHOOKSTRUCT, WM_KEYDOWN, WM_SYSKEYDOWN,
    };
    const VK_MEDIA_PLAY_PAUSE: u32 = 0xB3;

    if n_code >= 0 && (w_param.0 as u32 == WM_KEYDOWN || w_param.0 as u32 == WM_SYSKEYDOWN) {
        let kb = unsafe { &*(l_param.0 as *const KBDLLHOOKSTRUCT) };
        if kb.vkCode == VK_MEDIA_PLAY_PAUSE && DOUBLE_TAP_ENABLED.load(Ordering::Relaxed) {
            let now = now_epoch_ms_u64();
            let prev = LAST_PLAY_PAUSE_MS.swap(now, Ordering::Relaxed);
            if prev > 0 && now.saturating_sub(prev) <= 450 {
                LAST_PLAY_PAUSE_MS.store(0, Ordering::Relaxed);
                if let Some(tx) = DOUBLE_TAP_TX.get() {
                    let _ = tx.send(());
                }
            }
        }
    }

    unsafe { CallNextHookEx(None, n_code, w_param, l_param) }
}

#[cfg(target_os = "windows")]
fn is_window_foreground(win: &tauri::Window) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetAncestor, GetForegroundWindow, GetParent, GetWindow, GetWindowThreadProcessId,
        IsChild, GA_ROOT, GA_ROOTOWNER, GW_OWNER,
    };
    let Ok(raw_hwnd) = win.hwnd() else {
        return win.is_focused().unwrap_or(false);
    };
    let target = HWND(raw_hwnd.0);
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return win.is_focused().unwrap_or(false);
    }
    if fg == target {
        return true;
    }
    unsafe {
        if IsChild(target, fg).as_bool() {
            return true;
        }
        if GetAncestor(fg, GA_ROOT) == target || GetAncestor(fg, GA_ROOTOWNER) == target {
            return true;
        }
        if let Ok(owner) = GetWindow(fg, GW_OWNER) {
            if owner == target {
                return true;
            }
        }
        let mut cur = fg;
        for _ in 0..8 {
            let Ok(parent) = GetParent(cur) else {
                break;
            };
            if parent.0.is_null() {
                break;
            }
            if parent == target {
                return true;
            }
            cur = parent;
        }
        let mut fg_pid: u32 = 0;
        GetWindowThreadProcessId(fg, Some(&mut fg_pid));
        if fg_pid != 0 && fg_pid == std::process::id() {
            return true;
        }
    }
    win.is_focused().unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn start_media_double_tap_listener(app_handle: tauri::AppHandle) {
    let (tx, mut rx) = mpsc::unbounded_channel::<()>();
    if DOUBLE_TAP_TX.set(tx).is_err() {
        return;
    }

    tauri::async_runtime::spawn(async move {
        while rx.recv().await.is_some() {
            let app_c = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
                use windows::Win32::UI::WindowsAndMessaging::{
                    IsIconic, IsWindowVisible, PostMessageW, ShowWindow, SC_MINIMIZE, SW_MINIMIZE,
                    WM_SYSCOMMAND,
                };

                if let Some(win) = app_c.get_window("main") {
                    let hwnd_opt = win.hwnd().ok().map(|h| HWND(h.0));
                    let is_visible = hwnd_opt
                        .map(|h| unsafe { IsWindowVisible(h).as_bool() })
                        .unwrap_or_else(|| win.is_visible().unwrap_or(false));
                    let is_minimized = hwnd_opt
                        .map(|h| unsafe { IsIconic(h).as_bool() })
                        .unwrap_or_else(|| win.is_minimized().unwrap_or(false));
                    let is_fg = is_window_foreground(&win);
                    tracing::info!(
                        "Double-tap Play/Pause: visible={is_visible}, minimized={is_minimized}, fg={is_fg}"
                    );
                    if is_visible && !is_minimized && is_fg {
                        if let Err(e) = win.minimize() {
                            tracing::warn!("Double-tap minimize failed: {e}");
                        }
                        if let Some(h) = hwnd_opt {
                            if unsafe { !IsIconic(h).as_bool() } {
                                unsafe {
                                    let _ = ShowWindow(h, SW_MINIMIZE);
                                    if !IsIconic(h).as_bool() {
                                        let _ = PostMessageW(
                                            h,
                                            WM_SYSCOMMAND,
                                            WPARAM(SC_MINIMIZE as usize),
                                            LPARAM(0),
                                        );
                                    }
                                }
                            }
                        }
                    } else {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                }
            });
        }
    });

    std::thread::spawn(|| unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, MSG,
            WH_KEYBOARD_LL,
        };
        let Ok(_hook) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), None, 0) else {
            tracing::warn!("Failed to install WH_KEYBOARD_LL hook for Play/Pause double-tap");
            return;
        };
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn start_media_double_tap_listener(_app_handle: tauri::AppHandle) {}

#[tauri::command]
async fn get_shortcut_settings(
    state: State<'_, TauriBridgeState>,
) -> Result<ShortcutSettings, String> {
    Ok(state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_shortcut_settings())
        .unwrap_or_default())
}

#[tauri::command]
async fn set_shortcut_settings(
    mut shortcuts: ShortcutSettings,
    state: State<'_, TauriBridgeState>,
) -> Result<ShortcutSettings, String> {
    let saved = if let Some(ref store) = *state.settings_store.read().await {
        // Os atalhos globais só mudam por set_hotkey.
        shortcuts.hotkeys = store.get_shortcut_settings().hotkeys;
        store.set_shortcut_settings(shortcuts)
    } else {
        shortcuts
    };
    DOUBLE_TAP_ENABLED.store(saved.double_tap_play_pause_window, Ordering::Relaxed);
    Ok(saved)
}

/// Documentação da API para desenvolvedores (wiki no GitHub).
const DEVELOPER_DOCS_URL: &str = "https://github.com/adlerluiz/onda/wiki";

/// Abre a documentação para desenvolvedores no navegador. O endereço é fixo aqui, para nenhuma
/// página conseguir pedir ao app que abra outro.
#[tauri::command]
fn open_developer_docs(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(DEVELOPER_DOCS_URL, None::<&str>)
        .map_err(|e| format!("Failed to open the docs: {e}"))
}

/// Troca (ou limpa, com `accelerator` vazio) o atalho global de uma ação.
#[tauri::command]
async fn set_hotkey(
    app: tauri::AppHandle,
    action: String,
    accelerator: Option<String>,
    state: State<'_, TauriBridgeState>,
) -> Result<ShortcutSettings, String> {
    let guard = state.settings_store.read().await;
    let store = guard.as_ref().ok_or_else(|| "settings not ready".to_string())?;
    let mut shortcuts = store.get_shortcut_settings();
    let accelerator = accelerator.filter(|a| !a.trim().is_empty());
    hotkeys::set(&app, &mut shortcuts.hotkeys, &action, accelerator.as_deref())?;
    Ok(store.set_shortcut_settings(shortcuts))
}

#[tauri::command]
async fn get_playback_settings(
    state: State<'_, TauriBridgeState>,
) -> Result<PlaybackSettings, String> {
    Ok(state
        .settings_store
        .read()
        .await
        .as_ref()
        .map(|s| s.get_playback_settings())
        .unwrap_or_default())
}

#[tauri::command]
async fn list_audio_output_devices() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(list_output_devices)
        .await
        .map_err(|e| format!("Failed to list audio output devices: {e}"))
}

#[tauri::command]
fn get_audio_capture_status(state: State<'_, TauriBridgeState>) -> &'static str {
    state.loopback_config.capture_status()
}

#[tauri::command]
async fn set_playback_settings(
    playback: PlaybackSettings,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<PlaybackSettings, String> {
    let saved = if let Some(ref store) = *state.settings_store.read().await {
        store.set_playback_settings(playback)
    } else {
        playback
    };
    state
        .loopback_config
        .apply_settings(saved.audio_output_device.clone(), &saved.mobile_stream_quality);
    providers::audio_output::select(&app, saved.audio_output_device.clone());
    let snap = state.app.get_snapshot().await;
    let duration_ms = snap.track.as_ref().map(|t| t.duration_ms).unwrap_or(0);
    update_taskbar_progress(
        &app,
        saved.taskbar_progress,
        snap.playback.status,
        snap.playback.position_ms,
        duration_ms,
    );
    Ok(saved)
}

#[tauri::command]
async fn get_connected_devices(
    state: State<'_, TauriBridgeState>,
) -> Result<Vec<ConnectedDevice>, String> {
    Ok(state.app.list_connected_devices().await)
}

#[tauri::command]
async fn revoke_connected_device(
    device_id: String,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<Vec<ConnectedDevice>, String> {
    state.app.revoke_device(&device_id).await;
    if let Some(ref store) = *state.settings_store.read().await {
        store.remove_paired_device(&device_id);
    }
    let _ = app.emit("pairing-requests-changed", ());
    Ok(state.app.list_connected_devices().await)
}

#[tauri::command]
async fn get_pending_pairing_requests(
    state: State<'_, TauriBridgeState>,
) -> Result<Vec<PendingPairingRequest>, String> {
    Ok(state.app.list_pending_pairing().await)
}

#[tauri::command]
async fn respond_pairing_request(
    request_id: String,
    approve: bool,
    app: tauri::AppHandle,
    state: State<'_, TauriBridgeState>,
) -> Result<Vec<PendingPairingRequest>, String> {
    if approve {
        let pending_info = {
            let guard = state.app.pending_pairing.read().await;
            guard
                .get(&request_id)
                .map(|req| (req.device_id.clone(), req.device_name.clone()))
        };

        if let Some((device_id, device_name)) = pending_info {
            let token = generate_pairing_token();
            tracing::info!(
                "respond_pairing_request approved: request_id={request_id}, device_id={device_id}, token_prefix={}",
                token.chars().take(6).collect::<String>()
            );
            let now = now_epoch_ms_u64();
            let record = PairedDeviceRecord {
                id: device_id,
                name: device_name,
                token: token.clone(),
                created_at: now,
                last_seen_at: now,
            };

            {
                let mut revoked = state.app.revoked_devices.write().await;
                revoked.remove(&record.id);
            }
            {
                let mut paired = state.app.paired_devices.write().await;
                paired.insert(record.id.clone(), record.clone());
            }
            if let Some(ref store) = *state.settings_store.read().await {
                store.upsert_paired_device(record);
            }

            let mut guard = state.app.pending_pairing.write().await;
            if let Some(req) = guard.get_mut(&request_id) {
                req.status = "approved".to_string();
                req.token = Some(token);
            }
        }
    } else {
        let mut guard = state.app.pending_pairing.write().await;
        if let Some(req) = guard.get_mut(&request_id) {
            req.status = "denied".to_string();
        }
    }

    let _ = app.emit("pairing-requests-changed", ());
    Ok(state.app.list_pending_pairing().await)
}

async fn toggle_playback(
    app_state: &AppState,
    active_provider: &Arc<RwLock<Arc<dyn MediaProvider>>>,
    webview_manager: &Arc<WebviewProviderManager>,
    app_handle: &tauri::AppHandle,
) {
    if matches!(webview_manager.execute_control(app_handle, "toggle", None).await, Ok(true)) {
        return;
    }
    let provider = active_provider.read().await.clone();
    if let Err(e) = provider.execute(MediaCommand::Toggle).await {
        app_state.broadcast(ServerEvent::Error {
            code: "media_command_failed".into(),
            message: e,
        });
    }
}

async fn handle_command(
    cmd: ClientCommand,
    app_state: &AppState,
    active_provider: &Arc<RwLock<Arc<dyn MediaProvider>>>,
    webview_manager: &Arc<WebviewProviderManager>,
    app_handle: &tauri::AppHandle,
) {
    let provider = active_provider.read().await.clone();
    match cmd {
        ClientCommand::PlaybackToggle => {
            toggle_playback(app_state, active_provider, webview_manager, app_handle).await;
        }
        ClientCommand::SleepTimerSet { minutes } => {
            if minutes == 0 {
                app_state.set_sleep_timer(None).await;
                return;
            }
            let wait_ms = u64::from(minutes.min(24 * 60)) * 60_000;
            let generation = app_state
                .set_sleep_timer(Some(now_epoch_ms_u64() + wait_ms))
                .await;
            let app_state = app_state.clone();
            let active_provider = active_provider.clone();
            let webview_manager = webview_manager.clone();
            let app_handle = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
                // Outro timer foi ligado, ou este foi cancelado.
                if app_state.sleep_timer_generation() != generation {
                    return;
                }
                app_state.set_sleep_timer(None).await;
                let playing = app_state.get_snapshot().await.playback.status
                    == crate::protocol::PlaybackStatus::Playing;
                if playing {
                    tracing::info!("Sleep timer finished: pausing playback");
                    toggle_playback(&app_state, &active_provider, &webview_manager, &app_handle)
                        .await;
                }
            });
        }
        ClientCommand::PlaybackNext => {
            if matches!(webview_manager.execute_control(app_handle, "next", None).await, Ok(true)) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Next).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackPrev => {
            if matches!(webview_manager.execute_control(app_handle, "prev", None).await, Ok(true)) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Prev).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackSeek { position_ms } => {
            if matches!(
                webview_manager
                    .execute_control(app_handle, "seek", Some(position_ms as f64))
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Seek(position_ms)).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackVolume { value } => {
            if matches!(
                webview_manager
                    .execute_control(app_handle, "volume", Some(value))
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Volume(value as f32)).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackRepeat => {
            if matches!(
                webview_manager
                    .execute_media_command(app_handle, &MediaCommand::Repeat)
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Repeat).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackShuffle => {
            if matches!(
                webview_manager
                    .execute_media_command(app_handle, &MediaCommand::Shuffle)
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Shuffle).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::PlaybackLike => {
            if matches!(
                webview_manager
                    .execute_media_command(app_handle, &MediaCommand::Like)
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::Like).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
        ClientCommand::ProviderSelect { provider: target } => {
            let next_provider: Arc<dyn MediaProvider> =
                Arc::new(OsMediaProvider::for_provider(target));
            let caps = next_provider.capabilities();
            {
                let mut guard = active_provider.write().await;
                *guard = next_provider;
            }
            let bridge = app_handle.state::<TauriBridgeState>();
            bridge.last_webview_telemetry_ms.store(0, Ordering::Relaxed);
            app_state.update_capabilities(target, caps).await;
            let current_vs = webview_manager.get_state(app_handle).await;
            if current_vs.active_provider != Some(target) || current_vs.view_mode != ViewMode::Webview {
                if let Ok(updated_vs) = webview_manager
                    .set_view_mode(app_handle, Some(target), ViewMode::Webview)
                    .await
                {
                    let _ = with_default_provider(&bridge, updated_vs).await;
                    let _ = app_handle.emit("webview-state-changed", ());
                }
            }
        }
        ClientCommand::SceneSelect { scene_id } => match app_state.select_scene(&scene_id).await {
            Ok(profile) => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    if let Err(e) = apply_window_profile(&win, &profile) {
                        tracing::warn!("Failed to apply window profile: {e}");
                    }
                }
            }
            Err(e) => {
                app_state.broadcast(ServerEvent::Error {
                    code: "scene_not_found".into(),
                    message: e,
                });
            }
        },
        ClientCommand::SceneSetParam { key, value } => {
            if let Err(e) = app_state.set_scene_param(key, value).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "invalid_param".into(),
                    message: e,
                });
            }
        }
        ClientCommand::StateRequestSnapshot => {
            let snapshot = app_state.get_snapshot().await;
            app_state.broadcast(ServerEvent::StateSnapshot { payload: snapshot });
        }
        ClientCommand::QueueOpen => {
            if matches!(
                webview_manager
                    .execute_media_command(app_handle, &MediaCommand::OpenQueue)
                    .await,
                Ok(true)
            ) {
                return;
            }
            if let Err(e) = provider.execute(MediaCommand::OpenQueue).await {
                app_state.broadcast(ServerEvent::Error {
                    code: "media_command_failed".into(),
                    message: e,
                });
            }
        }
    }
}

fn hash_track_id(title: &str, artist: &str, album: Option<&str>) -> String {
    let mut hasher = Sha256::new();
    hasher.update(title.as_bytes());
    hasher.update(b"|");
    hasher.update(artist.as_bytes());
    if let Some(a) = album {
        hasher.update(b"|");
        hasher.update(a.as_bytes());
    }
    let digest = hasher.finalize();
    hex::encode(&digest[..12])
}

#[cfg(target_os = "windows")]
fn ensure_toast_aumid_registered(app_icon_path: Option<&std::path::Path>) {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const KEY: &str = r"HKCU\Software\Classes\AppUserModelId\com.musicvisualizer.app";
        let _ = std::process::Command::new("reg")
            .args(["add", KEY, "/v", "DisplayName", "/t", "REG_SZ", "/d", APP_NAME, "/f"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        if let Some(icon_path) = app_icon_path {
            let icon_str = icon_path.to_string_lossy().to_string();
            let _ = std::process::Command::new("reg")
                .args(["add", KEY, "/v", "IconUri", "/t", "REG_SZ", "/d", &icon_str, "/f"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
    });
}

#[cfg(target_os = "windows")]
fn show_track_notification(
    _app: &tauri::AppHandle,
    title: &str,
    artist: &str,
    cover_path: Option<&std::path::Path>,
    lang: &str,
) {
    ensure_toast_aumid_registered(None);
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    let escape_xml = |s: &str| -> String {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    };

    let image_tag = cover_path
        .map(|p| {
            let normalized = p.to_string_lossy().replace('\\', "/");
            format!(
                "<image placement=\"appLogoOverride\" src=\"file:///{}\"/>",
                escape_xml(&normalized)
            )
        })
        .unwrap_or_default();

    let now_playing = crate::i18n::strings_for(lang, APP_NAME).now_playing;
    let xml_str = format!(
        "<toast><visual><binding template=\"ToastGeneric\">{image_tag}<text>{}</text><text>{}</text></binding></visual><audio silent=\"true\"/></toast>",
        escape_xml(title),
        escape_xml(if artist.is_empty() { now_playing } else { artist })
    );

    let Ok(doc) = XmlDocument::new() else { return };
    if doc.LoadXml(&HSTRING::from(xml_str)).is_err() {
        return;
    }
    let Ok(toast) = ToastNotification::CreateToastNotification(&doc) else {
        return;
    };
    let _ = toast.SetTag(&HSTRING::from("now-playing"));
    let _ = toast.SetGroup(&HSTRING::from("music-hub"));
    let Ok(notifier) =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("com.musicvisualizer.app"))
    else {
        return;
    };
    if let Err(e) = notifier.Show(&toast) {
        tracing::warn!("Failed to show Windows toast notification: {e}");
    }
}

#[cfg(not(target_os = "windows"))]
fn show_track_notification(
    app: &tauri::AppHandle,
    title: &str,
    artist: &str,
    _cover_path: Option<&std::path::Path>,
    lang: &str,
) {
    use tauri_plugin_notification::NotificationExt;
    let now_playing = crate::i18n::strings_for(lang, APP_NAME).now_playing;
    let body = if artist.is_empty() {
        now_playing
    } else {
        artist
    };
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        tracing::warn!("Failed to show cross-platform notification: {e}");
    }
}

#[cfg(target_os = "windows")]
fn show_simple_toast(title: &str, body: &str, tag: &str) {
    ensure_toast_aumid_registered(None);
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    let escape_xml = |s: &str| -> String {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    };

    let xml_str = format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual><audio silent=\"true\"/></toast>",
        escape_xml(title),
        escape_xml(body)
    );

    let Ok(doc) = XmlDocument::new() else { return };
    if doc.LoadXml(&HSTRING::from(xml_str)).is_err() {
        return;
    }
    let Ok(toast) = ToastNotification::CreateToastNotification(&doc) else {
        return;
    };
    let _ = toast.SetTag(&HSTRING::from(tag));
    let _ = toast.SetGroup(&HSTRING::from("music-hub"));
    let Ok(notifier) =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("com.musicvisualizer.app"))
    else {
        return;
    };
    if let Err(e) = notifier.Show(&toast) {
        tracing::warn!("Failed to show toast notification ({tag}): {e}");
    }
}

#[cfg(target_os = "windows")]
fn show_device_connected_notification(
    _app: &tauri::AppHandle,
    device: &ConnectedDevice,
    lang: &str,
) {
    let title = crate::i18n::strings_for(lang, APP_NAME).device_connected;
    let body = format!("{} ({})", device.name, device.ip);
    show_simple_toast(title, &body, "device-connected");
}

#[cfg(not(target_os = "windows"))]
fn show_device_connected_notification(
    app: &tauri::AppHandle,
    device: &ConnectedDevice,
    lang: &str,
) {
    use tauri_plugin_notification::NotificationExt;
    let title = crate::i18n::strings_for(lang, APP_NAME).device_connected;
    let body = format!("{} ({})", device.name, device.ip);
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        tracing::warn!("Failed to show device connected notification: {e}");
    }
}

#[cfg(target_os = "windows")]
fn show_pairing_request_notification(
    _app: &tauri::AppHandle,
    req: &PendingPairingRequest,
    lang: &str,
) {
    let title = crate::i18n::strings_for(lang, APP_NAME).pairing_request_title;
    let body = format!("{} ({}) · PIN: {}", req.device_name, req.ip, req.code);
    show_simple_toast(title, &body, "pairing-request");
}

#[cfg(not(target_os = "windows"))]
fn show_pairing_request_notification(
    app: &tauri::AppHandle,
    req: &PendingPairingRequest,
    lang: &str,
) {
    use tauri_plugin_notification::NotificationExt;
    let title = crate::i18n::strings_for(lang, APP_NAME).pairing_request_title;
    let body = format!("{} ({}) · PIN: {}", req.device_name, req.ip, req.code);
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        tracing::warn!("Failed to show pairing request notification: {e}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt::try_init();

    let token = generate_pairing_token();
    let app_state = AppState::new(token);
    let (cmd_tx, mut cmd_rx) = mpsc::channel::<ClientCommand>(64);
    let (audio_tx, _) = broadcast::channel::<AudioFrame>(16);

    let webview_manager = Arc::new(WebviewProviderManager::default());
    let webview_manager_for_resize = webview_manager.clone();
    let webview_manager_for_cmds = webview_manager.clone();
    let initial_provider: Arc<dyn MediaProvider> = Arc::new(OsMediaProvider::new());
    let active_provider: Arc<RwLock<Arc<dyn MediaProvider>>> =
        Arc::new(RwLock::new(initial_provider));
    let active_provider_for_cmds = active_provider.clone();
    let last_webview_telemetry_ms = Arc::new(AtomicU64::new(0));
    let last_notified_key = Arc::new(RwLock::new(None));
    let last_public_cover_url = Arc::new(RwLock::new(None));
    let lyrics_service = Arc::new(LyricsService::new());
    let loopback_config = Arc::new(AudioLoopbackConfig::default());
    let telemetry_db = Arc::new(TelemetryDb::empty());
    let telemetry_db_for_setup = telemetry_db.clone();
    let telemetry_db_for_poll = telemetry_db.clone();
    let discord_rpc = Arc::new(DiscordRpcService::new());
    let discord_rpc_for_setup = discord_rpc.clone();
    let discord_rpc_for_poll = discord_rpc.clone();

    let bridge_state = TauriBridgeState {
        app: app_state.clone(),
        cmd_tx: cmd_tx.clone(),
        audio_tx: audio_tx.clone(),
        webview_manager,
        active_provider,
        settings_store: RwLock::new(None),
        last_webview_telemetry_ms,
        last_notified_key,
        last_public_cover_url,
        lyrics_service,
        loopback_config: loopback_config.clone(),
        telemetry_db,
        discord_rpc,
        keep_awake: std::sync::Mutex::new(None),
    };

    // Precisa ser o primeiro plugin: um segundo Onda aberto (ex.: por um link onda://) entrega
    // o link a este e fecha.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_window("main") {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(hotkeys::plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ));

    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_thumbar::init());

    builder
        .manage(bridge_state)
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            get_scenes_catalog,
            set_plugin_scenes,
            send_command,
            get_pairing_info,
            subscribe_audio,
            get_webview_state,
            open_provider_login,
            set_webview_view_mode,
            set_webview_occluded,
            capture_provider_still,
            search_provider,
            sync_webview_bounds,
            clear_provider_session,
            set_default_provider,
            get_general_settings,
            set_general_settings,
            get_appearance_settings,
            set_appearance_settings,
            report_webview_telemetry,
            get_connected_devices,
            revoke_connected_device,
            get_pending_pairing_requests,
            respond_pairing_request,
            rotate_pairing_token,
            get_integration_settings,
            set_integration_settings,
            get_mcp_info,
            rotate_mcp_token,
            get_shortcut_settings,
            set_shortcut_settings,
            set_hotkey,
            open_developer_docs,
            get_playback_settings,
            set_playback_settings,
            list_audio_output_devices,
            get_audio_capture_status,
            open_detached_visualizer,
            open_miniplayer,
            focus_main_window,
            plugins::list_plugins,
            plugins::install_plugin,
            plugins::set_plugin_enabled,
            plugins::uninstall_plugin,
            plugins::open_plugin_window,
            plugins::close_plugin_windows,
            plugins::set_plugin_page_style,
            plugins::remove_plugin_page_styles,
            plugins::fetch_plugin_from_url,
            deep_link::take_pending_deep_links,
            get_telemetry_dashboard,
            export_telemetry_data,
            clear_telemetry_dashboard,
            get_saved_insights,
            delete_saved_insight
        ])
        .setup(move |app| {
            let app_handle = app.handle().clone();
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // O instalador registra onda:// no sistema; em desenvolvimento, registra aqui.
                #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
                if let Err(err) = app.deep_link().register_all() {
                    tracing::warn!("Failed to register the onda:// scheme: {err}");
                }
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    deep_link::handle(&app_handle, urls.into_iter().map(|u| u.to_string()));
                }
                let handle_for_links = app_handle.clone();
                app.deep_link().on_open_url(move |event| {
                    deep_link::handle(&handle_for_links, event.urls().into_iter().map(|u| u.to_string()));
                });
            }
            if let Err(err) = telemetry_db_for_setup.init_from_app(&app_handle) {
                tracing::warn!("Failed to initialize telemetry.db: {err}");
            }
            let settings_store = WindowSettingsStore::load(&app_handle)
                .map_err(|e| tracing::warn!("Failed to load window settings: {e}"))
                .ok();
            if let Some(ref store) = settings_store {
                let store_for_state = store.clone();
                let handle_for_state = app_handle.clone();
                let initial_zoom = store.get_appearance_settings().page_zoom;
                let initial_paired = store.get_paired_devices();
                let initial_shortcuts = store.get_shortcut_settings();
                let initial_playback = store.get_playback_settings();
                let mut initial_integrations = store.get_integration_settings();
                if initial_integrations.mcp_enabled && initial_integrations.mcp_token.trim().is_empty() {
                    initial_integrations.mcp_token = generate_mcp_token();
                    store.set_integration_settings(initial_integrations.clone());
                }
                crate::remote::mcp::configure(
                    initial_integrations.mcp_enabled,
                    &initial_integrations.mcp_token,
                );
                let initial_prevent_sleep = store.get_general_settings().prevent_sleep;
                discord_rpc_for_setup.update_config(initial_integrations.discord_rich_presence);
                loopback_config.apply_settings(
                    initial_playback.audio_output_device.clone(),
                    &initial_playback.mobile_stream_quality,
                );
                providers::audio_output::select(
                    &app_handle,
                    initial_playback.audio_output_device.clone(),
                );
                DOUBLE_TAP_ENABLED.store(
                    initial_shortcuts.double_tap_play_pause_window,
                    Ordering::Relaxed,
                );
                hotkeys::apply_all(&app_handle, &initial_shortcuts.hotkeys);
                let mgr_for_zoom = webview_manager_for_resize.clone();
                let app_for_paired = app_state.clone();
                tauri::async_runtime::block_on(async move {
                    let bridge = handle_for_state.state::<TauriBridgeState>();
                    apply_prevent_sleep(&bridge.keep_awake, initial_prevent_sleep);
                    let mut guard = bridge.settings_store.write().await;
                    *guard = Some(store_for_state);
                    drop(guard);
                    app_for_paired.load_paired_devices(initial_paired).await;
                    let _ = mgr_for_zoom.set_page_zoom(&handle_for_state, initial_zoom).await;
                    let initial_vs = mgr_for_zoom.get_state(&handle_for_state).await;
                    let _ = with_default_provider(&bridge, initial_vs).await;
                });
            }
            let initial_lang = settings_store
                .as_ref()
                .map(|s| s.get_general_settings().language)
                .unwrap_or_else(|| "pt-BR".to_string());
            start_media_double_tap_listener(app_handle.clone());
            init_taskbar_toolbar(&app_handle, cmd_tx.clone(), &initial_lang);

            // Ctrl/Cmd+K dentro da página do provedor: o foco precisa vir para a interface do app
            let app_for_palette = app_handle.clone();
            app_handle.listen("command-palette", move |_| {
                if let Some(webview) = app_for_palette.get_webview("main") {
                    let _ = webview.set_focus();
                }
            });

            let app_for_telemetry = app_handle.clone();
            app_handle.listen("provider-audio-output", |event| {
                tracing::info!("Provider audio output: {}", event.payload());
            });

            app_handle.listen("webview-telemetry", move |event| {
                if let Ok(payload) = serde_json::from_str::<WebviewTelemetry>(event.payload()) {
                    let app_c = app_for_telemetry.clone();
                    tauri::async_runtime::spawn(async move {
                        let bridge = app_c.state::<TauriBridgeState>();
                        let _ = process_webview_telemetry(payload, &app_c, &bridge).await;
                    });
                }
            });

            // Forward pairing request notifications to frontend & OS toast
            let mut pairing_rx = app_state.pairing_notify_tx.subscribe();
            let handle_for_pairing = app_handle.clone();
            let state_for_pairing = app_state.clone();
            let store_for_pairing = settings_store.clone();
            let pairing_fallback_lang = initial_lang.clone();
            tauri::async_runtime::spawn(async move {
                while pairing_rx.recv().await.is_ok() {
                    let _ = handle_for_pairing.emit("pairing-requests-changed", ());
                    let pending = state_for_pairing.list_pending_pairing().await;
                    if let Some(latest) = pending.first() {
                        let lang = store_for_pairing
                            .as_ref()
                            .map(|s| s.get_general_settings().language)
                            .unwrap_or_else(|| pairing_fallback_lang.clone());
                        show_pairing_request_notification(&handle_for_pairing, latest, &lang);
                    }
                }
            });

            // Show OS notification when a new remote device connects
            let mut device_connected_rx = app_state.device_connected_tx.subscribe();
            let handle_for_device = app_handle.clone();
            let store_for_device = settings_store.clone();
            let fallback_lang = initial_lang.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match device_connected_rx.recv().await {
                        Ok(device) => {
                            let lang = store_for_device
                                .as_ref()
                                .map(|s| s.get_general_settings().language)
                                .unwrap_or_else(|| fallback_lang.clone());
                            show_device_connected_notification(&handle_for_device, &device, &lang);
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            });
            let save_seq = Arc::new(AtomicU64::new(0));

            if let Some(main_win) = app.get_window("main") {
                let _ = main_win.set_title(APP_NAME);
                if let Some(ref store) = settings_store {
                    store.restore_main_window(&main_win);
                }

                let app_for_events = app_handle.clone();
                let mgr_for_events = webview_manager_for_resize.clone();
                let store_for_events = settings_store.clone();
                let seq_for_events = save_seq.clone();
                let win_for_events = main_win.clone();

                main_win.on_window_event(move |event| match event {
                    tauri::WindowEvent::Resized(_) => {
                        let app_c = app_for_events.clone();
                        let mgr_c = mgr_for_events.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = mgr_c.sync_bounds(&app_c, None).await;
                        });

                        if let Some(ref store) = store_for_events {
                            store.capture_from_window(&win_for_events);
                            let next_seq = seq_for_events.fetch_add(1, Ordering::Relaxed) + 1;
                            let store_c = store.clone();
                            let seq_c = seq_for_events.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                                if seq_c.load(Ordering::Relaxed) == next_seq {
                                    store_c.save_to_disk();
                                }
                            });
                        }
                    }
                    tauri::WindowEvent::Moved(_) => {
                        if let Some(ref store) = store_for_events {
                            store.capture_from_window(&win_for_events);
                            let next_seq = seq_for_events.fetch_add(1, Ordering::Relaxed) + 1;
                            let store_c = store.clone();
                            let seq_c = seq_for_events.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                                if seq_c.load(Ordering::Relaxed) == next_seq {
                                    store_c.save_to_disk();
                                }
                            });
                        }
                    }
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if let Some(ref store) = store_for_events {
                            store.capture_from_window(&win_for_events);
                            store.save_to_disk();
                            if store.get_general_settings().hide_to_tray_on_close {
                                api.prevent_close();
                                let _ = win_for_events.hide();
                            }
                        }
                    }
                    _ => {}
                });
            }

            // Ícone do app e da bandeja ("Esconder para o tray quando clicar em fechar")
            let app_icon = image::load_from_memory(include_bytes!("../icons/icon.png"))
                .ok()
                .map(|img| {
                    let rgba = img.to_rgba8();
                    let (w, h) = rgba.dimensions();
                    tauri::image::Image::new_owned(rgba.into_raw(), w, h)
                })
                .or_else(|| app.default_window_icon().cloned());
            if let Some(icon) = app_icon.as_ref() {
                if let Some(win) = app.get_window("main") {
                    let _ = win.set_icon(icon.clone());
                }
                #[cfg(target_os = "windows")]
                {
                    if let Ok(cache_dir) = app_handle.path().app_cache_dir() {
                        let _ = std::fs::create_dir_all(&cache_dir);
                        let icon_path = cache_dir.join("app-icon.png");
                        let _ = image::save_buffer(
                            &icon_path,
                            icon.rgba(),
                            icon.width(),
                            icon.height(),
                            image::ColorType::Rgba8,
                        );
                        ensure_toast_aumid_registered(Some(&icon_path));
                    }
                }
            }
            let tray_icon = image::load_from_memory(include_bytes!("../icons/tray-icon.png"))
                .ok()
                .map(|img| {
                    let rgba = img.to_rgba8();
                    let (w, h) = rgba.dimensions();
                    tauri::image::Image::new_owned(rgba.into_raw(), w, h)
                })
                .or(app_icon);
            if let Err(err) = crate::tray::create(&app_handle, app_state.clone(), &initial_lang, tray_icon) {
                tracing::warn!("Failed to create tray icon: {err}");
            }
            crate::providers::catalog::start(&app_handle, app_state.clone(), cmd_tx.clone());
            let state_for_server = app_state.clone();
            let config_dir_for_server = app_handle.path().app_config_dir().ok();
            let cmd_tx_for_server = cmd_tx.clone();
            let telemetry_for_server = telemetry_db_for_setup.clone();

            // Avisa a interface quando um assistente de IA salva um insight via MCP
            let insights_db = telemetry_for_server.clone();
            let insights_app = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    insights_db.insights_changed.notified().await;
                    let _ = insights_app.emit("insights-changed", ());
                }
            });

            // Start Axum HTTP + WebSocket server & mDNS advertiser
            tauri::async_runtime::spawn(async move {
                match start_remote_server(
                    state_for_server.clone(),
                    cmd_tx_for_server,
                    telemetry_for_server,
                    48721,
                )
                .await
                {
                    Ok(port) => {
                        tracing::info!("Remote server listening on port {port}");
                        if let Some(dir) = &config_dir_for_server {
                            crate::mcp_stdio::write_port_file(dir, port);
                        }
                        let instance_name = resolve_computer_name();
                        match MdnsAdvertiser::start(port, &instance_name) {
                            Ok(adv) => {
                                tracing::info!("mDNS advertising {}", adv.fullname());
                                // Keep advertiser alive for process lifetime
                                std::mem::forget(adv);
                            }
                            Err(e) => tracing::warn!("mDNS advertisement failed: {e}"),
                        }
                    }
                    Err(e) => tracing::error!("Failed to start remote server: {e}"),
                }
            });

            // Forward ServerEvents to Tauri WebView
            let mut events_rx = app_state.subscribe();
            let handle_for_events = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    match events_rx.recv().await {
                        Ok(event) => {
                            let _ = handle_for_events.emit("server-event", &event);
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            // Avisa a interface quando a captura do áudio do sistema falha ou volta
            let capture_config = loopback_config.clone();
            let capture_app = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    capture_config.capture_status_changed.notified().await;
                    let _ = capture_app
                        .emit("audio-capture-status", capture_config.capture_status());
                }
            });

            // Start Audio Loopback + FFT thread
            let fft_flag = app_state.fft_enabled.clone();
            let pcm_tx = app_state.pcm_tx.clone();
            let audio_stream_clients = app_state.audio_stream_clients.clone();
            let loopback_config_for_thread = loopback_config.clone();
            let capture_playing = loopback_config.clone();
            let audio_tx_clone = audio_tx.clone();
            let _audio_handle = start_audio_loopback(
                fft_flag,
                pcm_tx,
                audio_stream_clients,
                loopback_config_for_thread,
                move |frame| {
                    let _ = audio_tx_clone.send(frame);
                },
            );

            // Provider + Command loop + OS Media Polling
            let state_for_cmds = app_state.clone();
            let provider_for_cmds = active_provider_for_cmds;
            let handle_for_cmds = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                {
                    let p = provider_for_cmds.read().await;
                    state_for_cmds
                        .update_capabilities(p.id(), p.capabilities())
                        .await;
                }

                while let Some(cmd) = cmd_rx.recv().await {
                    handle_command(
                        cmd,
                        &state_for_cmds,
                        &provider_for_cmds,
                        &webview_manager_for_cmds,
                        &handle_for_cmds,
                    )
                    .await;
                }
            });

            let state_for_poll = app_state.clone();
            let capture_for_poll = capture_playing;
            let settings_for_poll = settings_store.clone();
            let app_for_notify = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_millis(500));

                // SMTC do SO desativado para provedores WebView: a telemetria interna
                // (bridge_script.rs -> webview-telemetry -> AppState) é a única fonte de verdade.
                loop {
                    interval.tick().await;
                    let snap = state_for_poll.get_snapshot().await;
                    capture_for_poll.playing.store(
                        snap.playback.status == crate::protocol::PlaybackStatus::Playing,
                        Ordering::Relaxed,
                    );
                    telemetry_db_for_poll.on_state_update(
                        snap.provider,
                        snap.track.as_ref(),
                        &snap.playback,
                        None,
                    );
                    discord_rpc_for_poll.update_playback(
                        snap.provider,
                        snap.track.as_ref(),
                        &snap.playback,
                    );

                    let pb_enabled = settings_for_poll
                        .as_ref()
                        .map(|s| s.get_playback_settings().taskbar_progress)
                        .unwrap_or(false);
                    if !pb_enabled {
                        continue;
                    }
                    let dur = snap.track.as_ref().map(|t| t.duration_ms).unwrap_or(0);
                    let pos = if snap.playback.status == crate::protocol::PlaybackStatus::Playing {
                        let elapsed = now_epoch_ms_u64().saturating_sub(snap.playback.synced_at);
                        snap.playback.position_ms.saturating_add(elapsed)
                    } else {
                        snap.playback.position_ms
                    };
                    update_taskbar_progress(
                        &app_for_notify,
                        true,
                        snap.playback.status,
                        pos,
                        dur,
                    );
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let bridge = app_handle.state::<TauriBridgeState>();
                bridge.telemetry_db.flush();
                bridge.discord_rpc.shutdown();
            }
        });
}

#[cfg(test)]
mod webview_telemetry_tests {
    use super::WebviewTelemetry;
    use crate::protocol::{PlaybackStatus, ProviderId, RepeatMode};

    /// A mensagem do script das fontes (bridge_script.rs) tem que caber em `WebviewTelemetry`,
    /// senão o app descarta o estado em silêncio. Os campos são os de TELEMETRY_FIELDS em
    /// scripts/tests/fixtures.mjs.
    #[test]
    fn every_source_message_is_accepted() {
        let sources = [
            ("youtube-music", ProviderId::YoutubeMusic),
            ("youtube", ProviderId::Youtube),
            ("spotify", ProviderId::Spotify),
            ("apple-music", ProviderId::AppleMusic),
            ("soundcloud", ProviderId::Soundcloud),
            ("amazon-music", ProviderId::AmazonMusic),
            ("deezer", ProviderId::Deezer),
            ("tidal", ProviderId::Tidal),
            ("qobuz", ProviderId::Qobuz),
        ];
        for (slug, provider) in sources {
            let message = serde_json::json!({
                "provider": slug, "title": "One More Time", "artist": "Daft Punk",
                "album": null, "coverUrl": "https://img.example/c.jpg",
                "status": "paused", "positionMs": 1000, "durationMs": 320000,
                "volume": 0.7, "muted": false, "shuffle": true, "repeat": "track", "liked": true,
                "queue": [{ "id": "q0", "title": "One More Time", "artist": "Daft Punk",
                            "coverUrl": null, "durationMs": null, "isCurrent": true }],
                "ad": { "positionMs": 2000, "durationMs": 15000, "skippable": false,
                        "skipInMs": 3000, "index": 1, "count": 2 },
            });
            let t: WebviewTelemetry = serde_json::from_value(message)
                .unwrap_or_else(|e| panic!("{slug}: mensagem recusada: {e}"));
            assert_eq!(t.provider, provider);
            assert_eq!(t.status, PlaybackStatus::Paused);
            assert_eq!(t.repeat, RepeatMode::Track);
            assert!(t.shuffle && t.liked);
            assert_eq!(t.queue.len(), 1);
            assert!(t.queue[0].is_current);
            let ad = t.ad.unwrap_or_else(|| panic!("{slug}: anúncio perdido"));
            assert_eq!((ad.duration_ms, ad.skip_in_ms, ad.count), (15_000, Some(3_000), Some(2)));
        }
    }

    #[test]
    fn older_messages_without_extras_use_defaults() {
        let t: WebviewTelemetry = serde_json::from_value(serde_json::json!({
            "provider": "deezer", "title": "x", "artist": "y", "album": null, "coverUrl": null,
            "status": "playing", "positionMs": 0, "durationMs": 0, "volume": 1.0, "muted": false,
        }))
        .unwrap();
        assert_eq!(t.repeat, RepeatMode::Off);
        assert!(!t.shuffle && !t.liked && t.queue.is_empty() && t.ad.is_none());
    }
}
