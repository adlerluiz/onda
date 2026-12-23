//! Busca de faixas e reprodução por id, para o celular (REST) e os assistentes de IA (MCP).
//!
//! Não usa API nem chave: `catalog.js` roda na página do provedor ativo, com a sessão do usuário,
//! e devolve os resultados pelo evento `provider-catalog`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Listener, Manager};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use super::search::clean_query;
use crate::TauriBridgeState;
use crate::protocol::{ClientCommand, ProviderId};
use crate::state::AppState;

pub const DEFAULT_LIMIT: usize = 10;
pub const MAX_LIMIT: usize = 25;

const JOB_TIMEOUT: Duration = Duration::from_secs(20);
/// Reenvio do script enquanto a página abre; ele ignora pedidos repetidos.
const RETRY_INTERVAL: Duration = Duration::from_millis(1500);
const MAX_TEXT_CHARS: usize = 300;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTrack {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub provider: ProviderId,
    pub query: String,
    pub items: Vec<CatalogTrack>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogError {
    InvalidRequest,
    NoProvider,
    NotSupported,
    ProviderChanged,
    TrackNotFound,
    Timeout,
    Failed,
}

impl CatalogError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::NoProvider => "no_provider",
            Self::NotSupported => "not_supported",
            Self::ProviderChanged => "provider_changed",
            Self::TrackNotFound => "track_not_found",
            Self::Timeout => "timeout",
            Self::Failed => "failed",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "Invalid search text or track id.",
            Self::NoProvider => "No streaming provider is open. Select one first.",
            Self::NotSupported => {
                "Search is not supported on the active provider yet. Supported: youtube-music, \
youtube, spotify, apple-music, soundcloud."
            }
            Self::ProviderChanged => {
                "The active provider changed since this search. Search again before playing."
            }
            Self::TrackNotFound => "The track was not found on the provider.",
            Self::Timeout => {
                "The provider page did not answer. It may still be loading or need a sign-in on the desktop."
            }
            Self::Failed => "The provider page could not complete the request.",
        }
    }

    fn from_page(code: &str) -> Self {
        match code {
            "not_supported" => Self::NotSupported,
            "track_not_found" => Self::TrackNotFound,
            "page_not_ready" => Self::Timeout,
            other => {
                tracing::warn!("Provider catalog request failed: {other}");
                Self::Failed
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum CatalogAction {
    Search { query: String, limit: usize },
    Play { provider: Option<ProviderId>, id: String },
}

pub type CatalogReply = Result<(ProviderId, Vec<CatalogTrack>), CatalogError>;

pub struct CatalogJob {
    pub action: CatalogAction,
    pub respond: oneshot::Sender<CatalogReply>,
}

/// Porta de entrada usada pelo servidor; quem atende é a tarefa iniciada por [`start`].
#[derive(Clone, Default)]
pub struct Catalog {
    jobs: Arc<OnceLock<mpsc::Sender<CatalogJob>>>,
}

impl Catalog {
    pub fn connect(&self, jobs: mpsc::Sender<CatalogJob>) {
        let _ = self.jobs.set(jobs);
    }

    pub async fn search(&self, query: &str, limit: Option<usize>) -> Result<SearchResults, CatalogError> {
        let query = clean_query(query).ok_or(CatalogError::InvalidRequest)?;
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let action = CatalogAction::Search {
            query: query.clone(),
            limit,
        };
        let (provider, items) = self.request(action).await?;
        Ok(SearchResults {
            provider,
            query,
            items,
        })
    }

    pub async fn play(&self, provider: Option<ProviderId>, id: &str) -> Result<ProviderId, CatalogError> {
        if !is_valid_id(id) {
            return Err(CatalogError::InvalidRequest);
        }
        let action = CatalogAction::Play {
            provider,
            id: id.to_string(),
        };
        self.request(action).await.map(|(provider, _)| provider)
    }

    async fn request(&self, action: CatalogAction) -> CatalogReply {
        let jobs = self.jobs.get().ok_or(CatalogError::Failed)?;
        let (respond, response) = oneshot::channel();
        jobs.try_send(CatalogJob { action, respond })
            .map_err(|_| CatalogError::Failed)?;
        response.await.unwrap_or(Err(CatalogError::Failed))
    }
}

/// Ids vêm de fora e viram endereço na página: só letras, números e separadores simples.
fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && !id.starts_with('/')
        && !id.contains("..")
        && !id.contains("//")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
}

fn is_supported(provider: ProviderId) -> bool {
    matches!(
        provider,
        ProviderId::YoutubeMusic
            | ProviderId::Youtube
            | ProviderId::Spotify
            | ProviderId::AppleMusic
            | ProviderId::Soundcloud
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageReply {
    request_id: String,
    ok: bool,
    /// A página ignorou o pedido e foi recarregada; a música anterior é cortada.
    #[serde(default)]
    reloaded: bool,
    #[serde(default)]
    items: Vec<CatalogTrack>,
    #[serde(default)]
    error: Option<String>,
}

impl PageReply {
    fn into_result(self) -> Result<Vec<CatalogTrack>, CatalogError> {
        if self.ok {
            Ok(self.items.into_iter().filter_map(clean_track).take(MAX_LIMIT).collect())
        } else {
            Err(CatalogError::from_page(self.error.as_deref().unwrap_or("unknown")))
        }
    }
}

/// O conteúdo vem de um site externo: limita os textos e só aceita capas por HTTPS.
fn clean_track(track: CatalogTrack) -> Option<CatalogTrack> {
    let text = |value: String| -> String { value.trim().chars().take(MAX_TEXT_CHARS).collect() };
    let title = text(track.title);
    if !is_valid_id(&track.id) || title.is_empty() {
        return None;
    }
    Some(CatalogTrack {
        id: track.id,
        title,
        artist: text(track.artist),
        album: track.album.map(text).filter(|album| !album.is_empty()),
        cover_url: track
            .cover_url
            .filter(|url| url.starts_with("https://") && url.len() <= 2000),
        duration_ms: track.duration_ms,
    })
}

fn page_script(request_id: &str, provider: ProviderId, action: &CatalogAction) -> String {
    let (name, args) = match action {
        CatalogAction::Search { query, limit } => {
            ("search", serde_json::json!({ "query": query, "limit": limit }))
        }
        CatalogAction::Play { id, .. } => ("play", serde_json::json!({ "id": id })),
    };
    let provider = serde_json::to_value(provider).unwrap_or_default();
    format!(
        "{}({}, {provider}, \"{name}\", {args});",
        include_str!("catalog.js").trim_end(),
        serde_json::Value::from(request_id),
    )
}

type Pending = Arc<Mutex<HashMap<String, oneshot::Sender<PageReply>>>>;

/// Atende os pedidos um por vez: em alguns sites a busca usa a própria tela.
pub fn start(app: &AppHandle, state: AppState, cmd_tx: mpsc::Sender<ClientCommand>) {
    let (jobs_tx, mut jobs) = mpsc::channel::<CatalogJob>(8);
    state.catalog.connect(jobs_tx);

    let pending: Pending = Arc::default();
    let replies = pending.clone();
    app.listen("provider-catalog", move |event| {
        match serde_json::from_str::<PageReply>(event.payload()) {
            Ok(reply) => {
                let waiting = replies
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&reply.request_id));
                if let Some(waiting) = waiting {
                    let _ = waiting.send(reply);
                }
            }
            Err(err) => tracing::warn!("Invalid provider catalog reply: {err}"),
        }
    });

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(job) = jobs.recv().await {
            if job.respond.is_closed() {
                continue; // quem pediu já desistiu
            }
            let result = run_job(&app, &state, &cmd_tx, &pending, &job.action).await;
            let _ = job.respond.send(result);
        }
    });
}

async fn run_job(
    app: &AppHandle,
    state: &AppState,
    cmd_tx: &mpsc::Sender<ClientCommand>,
    pending: &Pending,
    action: &CatalogAction,
) -> CatalogReply {
    let bridge = app.state::<TauriBridgeState>();
    let manager = &bridge.webview_manager;
    let active = manager.get_state(app).await.active_provider;
    let provider = match active {
        Some(provider) => provider,
        None => state
            .get_providers_state()
            .await
            .default_provider
            .ok_or(CatalogError::NoProvider)?,
    };
    if let CatalogAction::Play {
        provider: Some(expected),
        ..
    } = action
    {
        if *expected != provider {
            return Err(CatalogError::ProviderChanged);
        }
    }
    if !is_supported(provider) {
        return Err(CatalogError::NotSupported);
    }
    if !manager.is_open(app, provider) {
        // Primeira utilização: abre a fonte como se o usuário a tivesse escolhido.
        cmd_tx
            .send(ClientCommand::ProviderSelect { provider })
            .await
            .map_err(|_| CatalogError::Failed)?;
    }

    let request_id = crate::remote::auth::generate_pairing_token();
    let script = page_script(&request_id, provider, action);
    let (reply_tx, mut reply_rx) = oneshot::channel();
    if let Ok(mut map) = pending.lock() {
        map.insert(request_id.clone(), reply_tx);
    }

    let playing = matches!(action, CatalogAction::Play { .. });
    let mut awake = false;
    let deadline = Instant::now() + JOB_TIMEOUT;
    let reply = loop {
        if playing && !awake {
            awake = manager.wake_for_playback(app, provider).await;
        }
        manager.run_script(app, provider, &script);
        match tokio::time::timeout(RETRY_INTERVAL, &mut reply_rx).await {
            Ok(reply) => break reply.ok(),
            Err(_) if Instant::now() >= deadline => break None,
            Err(_) => {}
        }
    };
    if let Ok(mut map) = pending.lock() {
        map.remove(&request_id);
    }
    if awake {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let bridge = app.state::<TauriBridgeState>();
            let _ = bridge.webview_manager.sync_bounds(&app, None).await;
        });
    }

    let reply = reply.ok_or(CatalogError::Timeout)?;
    if reply.reloaded {
        tracing::warn!("{provider:?} ignored the in-page request; the page was reloaded");
    }
    let items = reply.into_result()?;
    Ok((provider, items))
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// Catálogo falso: devolve uma faixa na busca e registra os pedidos recebidos.
    pub fn connect_fake(catalog: &Catalog) -> Arc<Mutex<Vec<CatalogAction>>> {
        let (tx, mut rx) = mpsc::channel::<CatalogJob>(8);
        catalog.connect(tx);
        let seen: Arc<Mutex<Vec<CatalogAction>>> = Arc::default();
        let log = seen.clone();
        tokio::spawn(async move {
            while let Some(job) = rx.recv().await {
                log.lock().unwrap().push(job.action.clone());
                let active = ProviderId::YoutubeMusic;
                let reply = match job.action {
                    CatalogAction::Search { .. } => Ok((active, vec![track("abc123")])),
                    CatalogAction::Play { provider: Some(p), .. } if p != active => {
                        Err(CatalogError::ProviderChanged)
                    }
                    CatalogAction::Play { .. } => Ok((active, Vec::new())),
                };
                let _ = job.respond.send(reply);
            }
        });
        seen
    }

    pub fn track(id: &str) -> CatalogTrack {
        CatalogTrack {
            id: id.to_string(),
            title: "One More Time".to_string(),
            artist: "Daft Punk".to_string(),
            album: None,
            cover_url: Some("https://example.com/cover.jpg".to_string()),
            duration_ms: Some(320_000),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_cannot_escape_the_site() {
        for ok in ["wU26xVT_vBU", "0DiWol3AO6WpXZgp0goxAV", "697195462", "daft-punk/one.more_time"] {
            assert!(is_valid_id(ok), "{ok}");
        }
        for bad in ["", "/etc", "a/../b", "a//b", "javascript:alert(1)", "a\"]", "a b", "a?x=1"] {
            assert!(!is_valid_id(bad), "{bad}");
        }
    }

    #[test]
    fn page_results_are_sanitized() {
        let reply: PageReply = serde_json::from_value(serde_json::json!({
            "requestId": "r", "ok": true,
            "items": [
                { "id": "ok1", "title": "  Song ", "artist": "x".repeat(900), "album": " ", "coverUrl": "http://insecure/a.jpg" },
                { "id": "bad id", "title": "Song" },
                { "id": "ok2", "title": "  " },
            ],
        }))
        .unwrap();
        let items = reply.into_result().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Song");
        assert_eq!(items[0].artist.len(), MAX_TEXT_CHARS);
        assert_eq!(items[0].album, None);
        assert_eq!(items[0].cover_url, None);
    }

    #[test]
    fn page_errors_are_mapped() {
        let fail = |code: &str| {
            PageReply { request_id: "r".into(), ok: false, reloaded: false, items: vec![], error: Some(code.into()) }
                .into_result()
                .unwrap_err()
        };
        assert_eq!(fail("track_not_found"), CatalogError::TrackNotFound);
        assert_eq!(fail("page_not_ready"), CatalogError::Timeout);
        assert_eq!(fail("http_500"), CatalogError::Failed);
    }

    #[test]
    fn script_arguments_are_data() {
        let action = CatalogAction::Search { query: "\"); alert(1); (\"".into(), limit: 5 };
        let script = page_script("req", ProviderId::YoutubeMusic, &action);
        assert!(script.ends_with(
            r#"("req", "youtube-music", "search", {"limit":5,"query":"\"); alert(1); (\""});"#
        ));
    }

    #[tokio::test]
    async fn requests_are_validated_before_reaching_the_page() {
        let catalog = Catalog::default();
        assert_eq!(catalog.search("x", None).await.unwrap_err(), CatalogError::Failed);
        let seen = testing::connect_fake(&catalog);
        assert_eq!(catalog.search("  ", None).await.unwrap_err(), CatalogError::InvalidRequest);
        assert_eq!(catalog.play(None, "a b").await.unwrap_err(), CatalogError::InvalidRequest);
        assert!(seen.lock().unwrap().is_empty());

        let found = catalog.search(" daft  punk ", Some(900)).await.unwrap();
        assert_eq!(found.query, "daft punk");
        assert_eq!(
            seen.lock().unwrap()[0],
            CatalogAction::Search { query: "daft punk".into(), limit: MAX_LIMIT }
        );
    }
}
