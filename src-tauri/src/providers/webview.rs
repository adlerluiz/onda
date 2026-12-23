use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewBuilder, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use tokio::sync::RwLock;

use crate::protocol::ProviderId;
use crate::providers::traits::MediaCommand;

const DESKTOP_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DEFAULT_TOP_INSET: f64 = 50.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ViewMode {
    Custom,
    Webview,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebProviderInfo {
    pub id: ProviderId,
    pub name: String,
    pub url: String,
    pub has_session: bool,
    pub is_loaded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebviewViewState {
    pub active_provider: Option<ProviderId>,
    pub default_provider: Option<ProviderId>,
    pub view_mode: ViewMode,
    pub overlay_occluded: bool,
    pub providers: Vec<WebProviderInfo>,
}

pub struct WebviewProviderManager {
    inner: Arc<RwLock<WebviewManagerInner>>,
}

struct WebviewManagerInner {
    active_provider: Option<ProviderId>,
    view_mode: ViewMode,
    overlay_occluded: bool,
    top_inset: f64,
    page_zoom: f64,
}

impl Default for WebviewProviderManager {
    fn default() -> Self {
        Self {
            inner: Arc::new(RwLock::new(WebviewManagerInner {
                active_provider: None,
                view_mode: ViewMode::Custom,
                overlay_occluded: false,
                top_inset: DEFAULT_TOP_INSET,
                page_zoom: 1.0,
            })),
        }
    }
}

pub fn web_provider_meta(provider: ProviderId) -> Option<(&'static str, &'static str, &'static str)> {
    match provider {
        ProviderId::Spotify => Some(("spotify", "Spotify", "https://open.spotify.com")),
        ProviderId::Youtube => Some(("youtube", "YouTube", "https://www.youtube.com")),
        ProviderId::YoutubeMusic => Some(("youtube-music", "YouTube Music", "https://music.youtube.com")),
        ProviderId::AppleMusic => Some(("apple-music", "Apple Music", "https://music.apple.com")),
        ProviderId::AmazonMusic => Some(("amazon-music", "Amazon Music", "https://music.amazon.com/")),
        ProviderId::Tidal => Some(("tidal", "Tidal", "https://tidal.com/")),
        ProviderId::Deezer => Some(("deezer", "Deezer", "https://www.deezer.com/")),
        ProviderId::Qobuz => Some(("qobuz", "Qobuz", "https://www.qobuz.com/")),
        ProviderId::Soundcloud => Some(("soundcloud", "SoundCloud", "https://soundcloud.com/")),
        ProviderId::OsMedia | ProviderId::Local => None,
    }
}

fn all_web_providers() -> [ProviderId; 9] {
    [
        ProviderId::Spotify,
        ProviderId::Youtube,
        ProviderId::YoutubeMusic,
        ProviderId::AppleMusic,
        ProviderId::AmazonMusic,
        ProviderId::Tidal,
        ProviderId::Deezer,
        ProviderId::Qobuz,
        ProviderId::Soundcloud,
    ]
}

/// `slug` é de uma fonte de site (`youtube-music`, `spotify`…).
pub fn is_web_provider_slug(slug: &str) -> bool {
    all_web_providers()
        .into_iter()
        .filter_map(web_provider_meta)
        .any(|(known, _, _)| known == slug)
}

fn provider_webview_label(slug: &str) -> String {
    format!("provider-{slug}")
}

fn provider_login_label(slug: &str) -> String {
    format!("provider-login-{slug}")
}

fn provider_data_dir(app: &AppHandle, slug: &str) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
    let dir = base.join("webviews").join(slug);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create webview data dir: {e}"))?;
    Ok(dir)
}

fn has_auth_cookie_for_slug(slug: &str, name: &str) -> bool {
    match slug {
        "spotify" => matches!(name, "sp_dc" | "sp_key"),
        "youtube" | "youtube-music" => matches!(
            name,
            "SID" | "HSID" | "SSID" | "APISID" | "SAPISID" | "__Secure-1PSID" | "__Secure-3PSID"
        ),
        "apple-music" => {
            matches!(name, "media-user-token" | "itua" | "myacinfo")
                || name.starts_with("mz_at_ssl")
        }
        "amazon-music" => {
            matches!(name, "at-main" | "x-main")
                || name.starts_with("at-ac")
                || name.starts_with("sess-at-")
                || name.starts_with("x-ac")
        }
        "tidal" => {
            matches!(name, "tidal_session" | "ws_session" | "SESSIONID" | "user_id")
                || name.starts_with("tidal_")
        }
        "deezer" => matches!(name, "arl" | "sid"),
        "qobuz" => {
            matches!(name, "qobuz_session" | "user_id" | "PHPSESSID")
                || name.starts_with("qobuz_")
        }
        "soundcloud" => matches!(name, "oauth_token"),
        _ => false,
    }
}

fn provider_url_by_slug(slug: &str) -> Option<&'static str> {
    match slug {
        "spotify" => Some("https://open.spotify.com"),
        "youtube" => Some("https://www.youtube.com"),
        "youtube-music" => Some("https://music.youtube.com"),
        "apple-music" => Some("https://music.apple.com"),
        "amazon-music" => Some("https://music.amazon.com/"),
        "tidal" => Some("https://tidal.com/"),
        "deezer" => Some("https://www.deezer.com/"),
        "qobuz" => Some("https://www.qobuz.com/"),
        "soundcloud" => Some("https://soundcloud.com/"),
        _ => None,
    }
}

fn has_persisted_session(app: &AppHandle, slug: &str) -> bool {
    let Ok(base) = app.path().app_data_dir() else {
        return false;
    };
    let dir = base.join("webviews").join(slug);
    if !dir.exists() {
        return false;
    }

    let marker = dir.join(".auth-session");
    if let (Some(wv), Some(url_str)) = (
        app.get_webview(&provider_webview_label(slug)),
        provider_url_by_slug(slug),
    ) {
        if let Ok(parsed_url) = url_str.parse::<tauri::Url>() {
            if let Ok(cookies) = wv.cookies_for_url(parsed_url) {
                let logged_in = cookies
                    .iter()
                    .any(|cookie| has_auth_cookie_for_slug(slug, cookie.name()));
                if logged_in {
                    let _ = std::fs::write(&marker, b"1");
                } else if marker.exists() {
                    let _ = std::fs::remove_file(&marker);
                }
                return logged_in;
            }
        }
    }

    dir.join("EBWebView").exists() && marker.exists()
}

fn main_window_logical_size(app: &AppHandle) -> Result<(f64, f64), String> {
    let win = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let scale = win.scale_factor().unwrap_or(1.0);
    let phys = win
        .inner_size()
        .map_err(|e| format!("Failed to read inner_size: {e}"))?;
    Ok((phys.width as f64 / scale, phys.height as f64 / scale))
}

fn ensure_child_webview(
    app: &AppHandle,
    provider: ProviderId,
    top_inset: f64,
    page_zoom: f64,
) -> Result<Webview, String> {
    let (slug, _, url_str) = web_provider_meta(provider)
        .ok_or_else(|| "Selected provider does not support WebView".to_string())?;
    let label = provider_webview_label(slug);

    if let Some(existing) = app.get_webview(&label) {
        let _ = existing.set_zoom(page_zoom);
        return Ok(existing);
    }

    let win = app
        .get_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let (w, h) = main_window_logical_size(app)?;
    let data_dir = provider_data_dir(app, slug)?;
    let parsed_url: tauri::Url = url_str
        .parse()
        .map_err(|e| format!("Invalid provider URL {url_str}: {e}"))?;

    let init_script = crate::providers::build_provider_init_script(provider);
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url))
        .background_color(tauri::window::Color(7, 8, 13, 255))
        .data_directory(data_dir)
        .user_agent(DESKTOP_USER_AGENT)
        .initialization_script(&init_script)
        .initialization_script(super::audio_output::INIT_SCRIPT)
        .on_page_load(|webview, _| {
            super::audio_output::apply(&webview);
            super::page_styles::apply(&webview);
        });

    let child_height = (h - top_inset).max(120.0);
    let webview = win
        .add_child(
            builder,
            LogicalPosition::new(0.0, top_inset),
            LogicalSize::new(w.max(320.0), child_height),
        )
        .map_err(|e| format!("Failed to attach provider webview: {e}"))?;
    let _ = webview.set_zoom(page_zoom);
    super::audio_output::allow_speaker_selection(&webview);

    Ok(webview)
}

/// Foto da página do provedor como `data:` URL. Só no Windows; nos outros sistemas retorna `None`.
#[cfg(target_os = "windows")]
async fn capture_still(webview: &Webview) -> Option<String> {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    webview
        .with_webview(move |platform| {
            let method = CoTaskMemPWSTR::from("Page.captureScreenshot");
            let params = CoTaskMemPWSTR::from(
                r#"{"format":"jpeg","quality":85,"optimizeForSpeed":true}"#,
            );
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, json| {
                    let _ = tx.send(result.ok().and_then(|_| still_data_url(&json)));
                    Ok(())
                },
            ));
            let called = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    core.CallDevToolsProtocolMethod(
                        *method.as_ref().as_pcwstr(),
                        *params.as_ref().as_pcwstr(),
                        &done,
                    )
                })
            };
            if let Err(err) = called {
                tracing::warn!("Failed to capture the provider page: {err}");
            }
        })
        .ok()?;
    // Sem foto a tempo, a janela abre do mesmo jeito.
    tokio::time::timeout(std::time::Duration::from_millis(600), rx)
        .await
        .ok()?
        .ok()?
}

#[cfg(not(target_os = "windows"))]
async fn capture_still(_webview: &Webview) -> Option<String> {
    None
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn still_data_url(json: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    let data = value.get("data")?.as_str().filter(|data| !data.is_empty())?;
    Some(format!("data:image/jpeg;base64,{data}"))
}

pub fn for_each_open(app: &AppHandle, action: impl Fn(&Webview)) {
    for provider in all_web_providers() {
        let webview = web_provider_meta(provider)
            .and_then(|(slug, _, _)| app.get_webview(&provider_webview_label(slug)));
        if let Some(webview) = webview {
            action(&webview);
        }
    }
}

fn apply_visibility_and_bounds(
    app: &AppHandle,
    active_provider: Option<ProviderId>,
    view_mode: ViewMode,
    overlay_occluded: bool,
    top_inset: f64,
    page_zoom: f64,
) -> Result<(), String> {
    let should_show_active = view_mode == ViewMode::Webview && !overlay_occluded;
    let (w, h) = main_window_logical_size(app)?;
    let child_height = (h - top_inset).max(120.0);

    for p in all_web_providers() {
        let Some((slug, _, _)) = web_provider_meta(p) else {
            continue;
        };
        let label = provider_webview_label(slug);
        if Some(p) == active_provider {
            if should_show_active {
                let webview = ensure_child_webview(app, p, top_inset, page_zoom)?;
                let _ = webview.set_position(LogicalPosition::new(0.0, top_inset));
                let _ = webview.set_size(LogicalSize::new(w.max(320.0), child_height));
                let _ = webview.set_zoom(page_zoom);
                let _ = webview.show();
            } else if let Some(webview) = app.get_webview(&label) {
                let _ = webview.hide();
            }
        } else if let Some(webview) = app.get_webview(&label) {
            // Only one provider can be active at a time; close other loaded webviews
            // while preserving their persisted cookies/session in data_directory.
            let _ = webview.close();
        }
    }

    Ok(())
}

impl WebviewProviderManager {
    pub async fn get_state(&self, app: &AppHandle) -> WebviewViewState {
        let guard = self.inner.read().await;
        let providers = all_web_providers()
            .into_iter()
            .filter_map(|id| {
                let (slug, name, url) = web_provider_meta(id)?;
                let label = provider_webview_label(slug);
                Some(WebProviderInfo {
                    id,
                    name: name.to_string(),
                    url: url.to_string(),
                    has_session: has_persisted_session(app, slug),
                    is_loaded: app.get_webview(&label).is_some(),
                })
            })
            .collect();

        WebviewViewState {
            active_provider: guard.active_provider,
            default_provider: None,
            view_mode: guard.view_mode,
            overlay_occluded: guard.overlay_occluded,
            providers,
        }
    }

    pub async fn open_login(
        &self,
        app: &AppHandle,
        provider: ProviderId,
        title: &str,
    ) -> Result<(), String> {
        let (slug, name, url_str) = web_provider_meta(provider)
            .ok_or_else(|| "Selected provider does not support WebView login".to_string())?;
        let login_label = provider_login_label(slug);

        if let Some(existing) = app.get_webview_window(&login_label) {
            let _ = existing.set_focus();
            return Ok(());
        }

        let data_dir = provider_data_dir(app, slug)?;
        let parsed_url: tauri::Url = url_str
            .parse()
            .map_err(|e| format!("Invalid provider URL {url_str}: {e}"))?;

        let win = WebviewWindowBuilder::new(app, &login_label, WebviewUrl::External(parsed_url))
            .title(format!("{title} — {name}"))
            .inner_size(1020.0, 720.0)
            .center()
            .background_color(tauri::window::Color(7, 8, 13, 255))
            .data_directory(data_dir)
            .user_agent(DESKTOP_USER_AGENT)
            .build()
            .map_err(|e| format!("Failed to open login window: {e}"))?;

        let app_clone = app.clone();
        let manager_inner = self.inner.clone();
        win.on_window_event(move |event| {
            if let WindowEvent::Destroyed = event {
                let app_for_task = app_clone.clone();
                let inner_for_task = manager_inner.clone();
                tauri::async_runtime::spawn(async move {
                    // If the user already has this provider selected in webview mode, reload its child webview
                    // so it picks up the fresh login cookies immediately.
                    let label = provider_webview_label(slug);
                    if let Some(child) = app_for_task.get_webview(&label) {
                        if let Ok(url) = url_str.parse::<tauri::Url>() {
                            let _ = child.navigate(url);
                        }
                    }
                    let guard = inner_for_task.read().await;
                    let _ = apply_visibility_and_bounds(
                        &app_for_task,
                        guard.active_provider,
                        guard.view_mode,
                        guard.overlay_occluded,
                        guard.top_inset,
                        guard.page_zoom,
                    );
                    let _ = app_for_task.emit("provider-login-closed", provider);
                });
            }
        });

        Ok(())
    }

    pub async fn set_view_mode(
        &self,
        app: &AppHandle,
        provider: Option<ProviderId>,
        view_mode: ViewMode,
    ) -> Result<WebviewViewState, String> {
        {
            let mut guard = self.inner.write().await;
            if let Some(p) = provider {
                if web_provider_meta(p).is_some() {
                    guard.active_provider = Some(p);
                } else if view_mode == ViewMode::Custom {
                    guard.active_provider = None;
                }
            }
            guard.view_mode = view_mode;
            if view_mode == ViewMode::Custom {
                if let Some(win) = app.get_window("main") {
                    let _ = win.set_title(crate::APP_NAME);
                }
            }
            apply_visibility_and_bounds(
                app,
                guard.active_provider,
                guard.view_mode,
                guard.overlay_occluded,
                guard.top_inset,
                guard.page_zoom,
            )?;
        }

        Ok(self.get_state(app).await)
    }

    pub async fn set_page_zoom(&self, app: &AppHandle, zoom: f64) -> Result<(), String> {
        let clamped = zoom.clamp(0.5, 2.0);
        let mut guard = self.inner.write().await;
        guard.page_zoom = clamped;
        for p in all_web_providers() {
            if let Some((slug, _, _)) = web_provider_meta(p) {
                if let Some(webview) = app.get_webview(&provider_webview_label(slug)) {
                    let _ = webview.set_zoom(clamped);
                }
            }
        }
        Ok(())
    }

    pub async fn execute_control(
        &self,
        app: &AppHandle,
        action: &str,
        value: Option<f64>,
    ) -> Result<bool, String> {
        let active = self.inner.read().await.active_provider;
        let Some(provider) = active else {
            return Ok(false);
        };
        let Some((slug, _, _)) = web_provider_meta(provider) else {
            return Ok(false);
        };
        let Some(webview) = app.get_webview(&provider_webview_label(slug)) else {
            return Ok(false);
        };
        let js = match value {
            Some(v) => format!("window.__MUSIC_HUB__?.control(\"{action}\", {v});"),
            None => format!("window.__MUSIC_HUB__?.control(\"{action}\");"),
        };
        webview
            .eval(&js)
            .map_err(|e| format!("Failed to eval control script: {e}"))?;
        Ok(true)
    }

    pub async fn execute_media_command(
        &self,
        app: &AppHandle,
        command: &MediaCommand,
    ) -> Result<bool, String> {
        let active = self.inner.read().await.active_provider;
        let Some(provider) = active else {
            return Ok(false);
        };
        let Some((slug, _, _)) = web_provider_meta(provider) else {
            return Ok(false);
        };
        let Some(webview) = app.get_webview(&provider_webview_label(slug)) else {
            return Ok(false);
        };

        let js = match command {
            MediaCommand::Toggle => "window.__MUSIC_HUB__?.control(\"toggle\");".to_string(),
            MediaCommand::Next => "window.__MUSIC_HUB__?.control(\"next\");".to_string(),
            MediaCommand::Prev => "window.__MUSIC_HUB__?.control(\"prev\");".to_string(),
            MediaCommand::Seek(ms) => format!("window.__MUSIC_HUB__?.control(\"seek\", {ms});"),
            MediaCommand::Volume(v) => format!("window.__MUSIC_HUB__?.control(\"volume\", {v});"),
            MediaCommand::Repeat => "window.__MUSIC_HUB__?.control(\"repeat\");".to_string(),
            MediaCommand::Shuffle => "window.__MUSIC_HUB__?.control(\"shuffle\");".to_string(),
            MediaCommand::Like => "window.__MUSIC_HUB__?.control(\"like\");".to_string(),
            MediaCommand::OpenQueue => {
                tracing::info!("Executing OpenQueue on provider {:?}", provider);
                open_queue_script(provider).to_string()
            }
        };

        webview
            .eval(&js)
            .map_err(|e| format!("Failed to eval media command script: {e}"))?;
        Ok(true)
    }

    pub fn is_open(&self, app: &AppHandle, provider: ProviderId) -> bool {
        web_provider_meta(provider)
            .is_some_and(|(slug, _, _)| app.get_webview(&provider_webview_label(slug)).is_some())
    }

    /// Executa um script na página do provedor, se ela estiver aberta.
    pub fn run_script(&self, app: &AppHandle, provider: ProviderId, script: &str) {
        let webview = web_provider_meta(provider)
            .and_then(|(slug, _, _)| app.get_webview(&provider_webview_label(slug)));
        if let Some(webview) = webview {
            if let Err(err) = webview.eval(script) {
                tracing::warn!("Failed to run provider script: {err}");
            }
        }
    }

    /// O navegador não inicia áudio em uma página que nunca ficou visível. Se ela estiver
    /// escondida, mostra-a fora da área da janela; `sync_bounds` desfaz depois.
    pub async fn wake_for_playback(&self, app: &AppHandle, provider: ProviderId) -> bool {
        let guard = self.inner.read().await;
        if guard.view_mode == ViewMode::Webview && !guard.overlay_occluded {
            return false;
        }
        let webview = web_provider_meta(provider)
            .and_then(|(slug, _, _)| app.get_webview(&provider_webview_label(slug)));
        let (Some(webview), Ok((_, height))) = (webview, main_window_logical_size(app)) else {
            return false;
        };
        webview
            .set_position(LogicalPosition::new(0.0, height + 10.0))
            .and_then(|_| webview.show())
            .is_ok()
    }

    /// Abre a busca na página do provedor ativo. Uma página recém-criada (`fresh`) vai direto
    /// para o endereço; uma já aberta troca de tela sem recarregar, para a música continuar.
    pub async fn search(
        &self,
        app: &AppHandle,
        provider: ProviderId,
        query: &str,
        fresh: bool,
    ) -> Result<(), String> {
        let query = super::search::clean_query(query).ok_or_else(|| "Empty search".to_string())?;
        let (slug, _, _) = web_provider_meta(provider)
            .ok_or_else(|| "Selected provider does not support WebView".to_string())?;
        let webview = app
            .get_webview(&provider_webview_label(slug))
            .ok_or_else(|| "Provider is not open".to_string())?;
        let current = webview.url().ok();
        let url = super::search::search_url(provider, &query, current.as_ref())
            .ok_or_else(|| "Provider has no search page".to_string())?;
        let same_site = current.is_some_and(|open| open.origin() == url.origin());
        if fresh || !same_site {
            // Evita o aviso "Sair do site?" (ver bridge_script.rs).
            let _ = webview.eval("window.__ONDA_LEAVING__ = true;");
            webview.navigate(url)
        } else {
            webview.eval(&super::search::search_script(&url, &query))
        }
        .map_err(|e| format!("Failed to open provider search: {e}"))
    }

    /// Foto do player visível, para ficar atrás das janelas do app enquanto ele está escondido.
    pub async fn capture_visible(&self, app: &AppHandle) -> Option<String> {
        let webview = {
            let guard = self.inner.read().await;
            if guard.view_mode != ViewMode::Webview || guard.overlay_occluded {
                return None;
            }
            let (slug, _, _) = web_provider_meta(guard.active_provider?)?;
            app.get_webview(&provider_webview_label(slug))?
        };
        let started = std::time::Instant::now();
        let still = capture_still(&webview).await;
        tracing::info!(
            "Provider still: {} KB in {} ms",
            still.as_ref().map_or(0, |s| s.len() / 1024),
            started.elapsed().as_millis()
        );
        still
    }

    pub async fn set_overlay_occluded(
        &self,
        app: &AppHandle,
        occluded: bool,
    ) -> Result<(), String> {
        let mut guard = self.inner.write().await;
        guard.overlay_occluded = occluded;
        apply_visibility_and_bounds(
            app,
            guard.active_provider,
            guard.view_mode,
            guard.overlay_occluded,
            guard.top_inset,
            guard.page_zoom,
        )
    }

    pub async fn sync_bounds(&self, app: &AppHandle, top_inset: Option<f64>) -> Result<(), String> {
        let mut guard = self.inner.write().await;
        if let Some(inset) = top_inset {
            guard.top_inset = inset.max(40.0);
        }
        apply_visibility_and_bounds(
            app,
            guard.active_provider,
            guard.view_mode,
            guard.overlay_occluded,
            guard.top_inset,
            guard.page_zoom,
        )
    }

    pub async fn clear_session(&self, app: &AppHandle, provider: ProviderId) -> Result<WebviewViewState, String> {
        let (slug, _, _) = web_provider_meta(provider)
            .ok_or_else(|| "Selected provider does not support WebView".to_string())?;
        let label = provider_webview_label(slug);

        if let Some(child) = app.get_webview(&label) {
            let _ = child.clear_all_browsing_data();
            let _ = child.close();
        }
        if let Some(login_win) = app.get_webview_window(&provider_login_label(slug)) {
            let _ = login_win.close();
        }

        if let Ok(base) = app.path().app_data_dir() {
            let dir = base.join("webviews").join(slug);
            if dir.exists() {
                let _ = std::fs::remove_dir_all(&dir);
            }
        }

        {
            let mut guard = self.inner.write().await;
            if guard.active_provider == Some(provider) && guard.view_mode == ViewMode::Webview {
                guard.view_mode = ViewMode::Custom;
            }
        }

        Ok(self.get_state(app).await)
    }
}

fn open_queue_script(provider: ProviderId) -> &'static str {
    match provider {
        ProviderId::YoutubeMusic => {
            r#"(function() {
                const page = document.querySelector("ytmusic-player-page");
                const rect = page ? page.getBoundingClientRect() : null;
                const isOpen = Boolean(rect && rect.height > 150 && rect.top < window.innerHeight - 140);
                if (!isOpen) {
                    let btn = document.querySelector(
                        "ytmusic-player-bar .toggle-player-page-button, ytmusic-player-bar #right-controls .toggle-player-page-button"
                    );
                    if (!btn) {
                        const rightBtns = document.querySelectorAll(
                            "ytmusic-player-bar .right-controls-buttons tp-yt-paper-icon-button, ytmusic-player-bar .right-controls-buttons button, ytmusic-player-bar #right-controls tp-yt-paper-icon-button, ytmusic-player-bar #right-controls button"
                        );
                        if (rightBtns.length > 0) {
                            btn = rightBtns[rightBtns.length - 1];
                        }
                    }
                    if (btn) {
                        const innerBtn = btn.shadowRoot?.querySelector("button") || btn.querySelector("button");
                        if (innerBtn && typeof innerBtn.click === "function") {
                            innerBtn.click();
                        } else if (typeof btn.click === "function") {
                            btn.click();
                        }
                    }
                }
                setTimeout(() => window.__ONDA_REPORT__?.(), 350);
                setTimeout(() => window.__ONDA_REPORT__?.(), 800);
            })();"#
        }
        ProviderId::AppleMusic => {
            r#"(function() {
                function queryAllDeep(selector, root) {
                    const out = [];
                    const seen = new Set();
                    const stack = [root || document];
                    while (stack.length > 0) {
                        const cur = stack.pop();
                        if (!cur || typeof cur.querySelectorAll !== "function") continue;
                        for (const m of cur.querySelectorAll(selector)) {
                            if (!seen.has(m)) {
                                seen.add(m);
                                out.push(m);
                            }
                        }
                        for (const el of cur.querySelectorAll("*")) {
                            if (el.shadowRoot) stack.push(el.shadowRoot);
                        }
                    }
                    return out;
                }

                const btn = queryAllDeep(
                    'button[aria-label*="Up Next" i], button[aria-label*="Playing Next" i], button[aria-label*="Queue" i], button[aria-label*="A seguir" i], button[aria-label*="Seguintes" i], button[aria-label*="Fila" i], button[aria-label*="Próxima" i], button[data-testid*="up-next" i], button[data-testid*="queue" i], button[title*="Up Next" i], button[title*="Playing Next" i], button[title*="Queue" i], button[class*="up-next" i], button[class*="queue" i]'
                ).find((el) => {
                    const r = el.getBoundingClientRect?.();
                    return r && r.width > 0 && r.height > 0;
                });

                const panelOpen = queryAllDeep(
                    'amp-up-next, [data-testid*="up-next" i], [data-testid*="queue-panel" i], [aria-label*="Up Next" i][role="region"], [aria-label*="Playing Next" i][role="region"], [aria-label*="A seguir" i][role="region"], [aria-label*="Fila" i][role="region"]'
                ).some((el) => {
                    if (el.tagName === "BUTTON") return false;
                    const r = el.getBoundingClientRect?.();
                    return r && r.height > 150 && r.width > 100;
                });

                const btnPressed = btn && (
                    btn.getAttribute("aria-pressed") === "true" ||
                    btn.getAttribute("aria-expanded") === "true"
                );

                if (!panelOpen && !btnPressed && btn && typeof btn.click === "function") {
                    btn.click();
                }

                setTimeout(() => window.__ONDA_REPORT__?.(), 350);
                setTimeout(() => window.__ONDA_REPORT__?.(), 800);
            })();"#
        }
        _ => "window.__ONDA_REPORT__?.();",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn still_needs_image_data() {
        assert_eq!(
            still_data_url(r#"{"data":"AAAA"}"#).as_deref(),
            Some("data:image/jpeg;base64,AAAA")
        );
        assert_eq!(still_data_url(r#"{"data":""}"#), None);
        assert_eq!(still_data_url("{}"), None);
        assert_eq!(still_data_url("erro"), None);
    }
}
