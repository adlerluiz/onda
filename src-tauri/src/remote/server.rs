use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;
use tower_http::cors::CorsLayer;

use crate::providers::catalog::CatalogError;
use crate::protocol::{ClientCommand, ServerEvent};
use crate::remote::mcp::{self, McpContext};
use crate::state::{AppState, ConnectedDevice, PendingPairingRequest};
use crate::telemetry_db::TelemetryDb;

/// Versão atual da API HTTP/WebSocket para pareamento e controle remoto.
pub const API_VERSION: u32 = 1;
/// Menor versão de API de cliente (app mobile) aceita por este desktop.
pub const MIN_SUPPORTED_CLIENT_API_VERSION: u32 = 1;

#[derive(Clone)]
struct RemoteServerState {
    app: AppState,
    cmd_tx: mpsc::Sender<ClientCommand>,
    telemetry: Arc<TelemetryDb>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WsQuery {
    token: Option<String>,
    device_id: Option<String>,
    device_name: Option<String>,
    api_version: Option<u32>,
    min_desktop_api_version: Option<u32>,
}

pub async fn start_remote_server(
    app: AppState,
    cmd_tx: mpsc::Sender<ClientCommand>,
    telemetry: Arc<TelemetryDb>,
    preferred_port: u16,
) -> Result<u16, String> {
    let listener = match TcpListener::bind(("0.0.0.0", preferred_port)).await {
        Ok(l) => l,
        Err(_) if preferred_port != 0 => TcpListener::bind(("0.0.0.0", 0))
            .await
            .map_err(|e| format!("Failed to bind remote HTTP server: {e}"))?,
        Err(e) => return Err(format!("Failed to bind remote HTTP server: {e}")),
    };

    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound port: {e}"))?
        .port();

    {
        let mut port_guard = app.http_port.write().await;
        *port_guard = port;
    }

    let shared = RemoteServerState {
        app,
        cmd_tx,
        telemetry,
    };

    let router = Router::new()
        .route("/health", get(health_handler))
        .route(
            "/mcp",
            post(mcp_post_handler)
                .get(mcp_method_not_allowed)
                .delete(mcp_method_not_allowed),
        )
        .route("/media/cover/{hash}", get(cover_handler))
        .route("/api/auth/request", post(api_auth_request_handler))
        .route("/api/auth/status/{request_id}", get(api_auth_status_handler))
        .route("/api/state", get(api_state_handler))
        .route("/api/providers", get(api_providers_handler))
        .route("/api/providers/select", post(api_select_provider_handler))
        .route("/api/search", get(api_search_handler))
        .route("/api/play", post(api_play_handler))
        .route("/api/playback/toggle", post(api_toggle_handler))
        .route("/api/playback/next", post(api_next_handler))
        .route("/api/playback/prev", post(api_prev_handler))
        .route("/api/playback/seek", post(api_seek_handler))
        .route("/api/playback/volume", post(api_volume_handler))
        .route("/api/playback/repeat", post(api_repeat_handler))
        .route("/api/playback/shuffle", post(api_shuffle_handler))
        .route("/api/playback/like", post(api_like_handler))
        .route("/api/queue/open", post(api_queue_open_handler))
        .route("/ws", get(ws_handler))
        .route("/ws/audio", get(ws_audio_handler))
        .layer(CorsLayer::permissive())
        .with_state(shared);

    tokio::spawn(async move {
        if let Err(err) = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        {
            tracing::error!("Remote server error: {err}");
        }
    });

    Ok(port)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeekBody {
    position_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VolumeBody {
    value: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectProviderBody {
    provider: crate::protocol::ProviderId,
}

#[derive(Debug, Deserialize)]
struct SearchParams {
    q: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct PlayBody {
    /// Fonte dos resultados; evita tocar o id em outra, se ela tiver sido trocada.
    provider: Option<crate::protocol::ProviderId>,
    id: String,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn resolve_device_identity(
    query: &WsQuery,
    headers: &HeaderMap,
    addr: SocketAddr,
    transport: &str,
) -> (String, String, Option<String>) {
    let ip = addr.ip().to_string();
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let id = query
        .device_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("{transport}-{ip}"));

    let name = query
        .device_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| infer_device_name(user_agent.as_deref(), &ip));

    (id, name, user_agent)
}

fn infer_device_name(user_agent: Option<&str>, ip: &str) -> String {
    let Some(ua) = user_agent else {
        return format!("Dispositivo ({ip})");
    };
    let lower = ua.to_lowercase();
    if lower.contains("android") {
        format!("Android ({ip})")
    } else if lower.contains("iphone") {
        format!("iPhone ({ip})")
    } else if lower.contains("ipad") {
        format!("iPad ({ip})")
    } else if lower.contains("windows") {
        format!("Windows ({ip})")
    } else if lower.contains("macintosh") || lower.contains("mac os") {
        format!("macOS ({ip})")
    } else if lower.contains("linux") {
        format!("Linux ({ip})")
    } else {
        format!("Cliente ({ip})")
    }
}

fn extract_token<'a>(query: &'a WsQuery, headers: &'a HeaderMap) -> Option<&'a str> {
    if let Some(t) = query.token.as_deref() {
        return Some(t);
    }
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(bearer) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            return Some(bearer.trim());
        }
    }
    None
}

fn token_prefix(token: &str) -> String {
    token.chars().take(6).collect()
}

async fn authorize_device(
    query: &WsQuery,
    headers: &HeaderMap,
    addr: SocketAddr,
    state: &RemoteServerState,
    transport: &str,
) -> Option<ConnectedDevice> {
    let Some(token) = extract_token(query, headers) else {
        tracing::warn!("Auth failed ({transport}) from {addr}: missing token");
        return None;
    };
    let now = now_ms();
    let ip = addr.ip().to_string();
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let pairing_token = state.app.get_pairing_token().await;
    if token == pairing_token {
        let (id, name, ua) = resolve_device_identity(query, headers, addr, transport);
        if state.app.is_device_revoked(&id).await {
            tracing::warn!("Auth failed ({transport}) from {addr}: revoked device_id={id}");
            return None;
        }
        return Some(ConnectedDevice {
            id,
            name,
            ip,
            user_agent: ua,
            transport: transport.to_string(),
            paired: false,
            online: true,
            connected_at: now,
            last_seen_at: now,
        });
    }

    if let Some(rec) = state.app.find_paired_by_token(token).await {
        if state.app.is_device_revoked(&rec.id).await {
            tracing::warn!("Auth failed ({transport}) from {addr}: revoked paired device_id={}", rec.id);
            return None;
        }
        return Some(ConnectedDevice {
            id: rec.id,
            name: rec.name,
            ip,
            user_agent,
            transport: transport.to_string(),
            paired: true,
            online: true,
            connected_at: rec.created_at,
            last_seen_at: now,
        });
    }

    let paired_count = state.app.paired_devices.read().await.len();
    tracing::warn!(
        "Auth failed ({transport}) from {addr}: token mismatch (recv_prefix={}, recv_len={}, pairing_prefix={}, pairing_len={}, paired_count={paired_count})",
        token_prefix(token),
        token.len(),
        token_prefix(&pairing_token),
        pairing_token.len(),
    );

    None
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthRequestBody {
    device_id: Option<String>,
    device_name: String,
}

async fn api_auth_request_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(state): State<RemoteServerState>,
    Json(body): Json<AuthRequestBody>,
) -> impl IntoResponse {
    let (request_id, code) = {
        use rand::Rng;
        let mut rng = rand::thread_rng();
        let req_id: String = (0..12)
            .map(|_| format!("{:02x}", rng.r#gen::<u8>()))
            .collect();
        let pin = format!("{:04}", rng.gen_range(1000..10000));
        (req_id, pin)
    };
    let device_id = body
        .device_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("paired-{}", &request_id[..8]));
    let device_name = if body.device_name.trim().is_empty() {
        format!("Dispositivo ({})", addr.ip())
    } else {
        body.device_name.trim().to_string()
    };

    let req = PendingPairingRequest {
        request_id: request_id.clone(),
        device_id: device_id.clone(),
        device_name,
        ip: addr.ip().to_string(),
        code: code.clone(),
        status: "pending".to_string(),
        token: None,
        created_at: now_ms(),
    };

    {
        let mut guard = state.app.pending_pairing.write().await;
        guard.insert(request_id.clone(), req);
    }
    let _ = state.app.pairing_notify_tx.send(());
    tracing::info!(
        "Pairing request created: request_id={request_id}, device_id={device_id}, addr={addr}"
    );

    Json(serde_json::json!({
        "requestId": request_id,
        "deviceId": device_id,
        "code": code,
        "status": "pending",
    }))
}

async fn api_auth_status_handler(
    Path(request_id): Path<String>,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    let guard = state.app.pending_pairing.read().await;
    match guard.get(&request_id) {
        Some(req) => Json(req.clone()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn api_state_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    let Some(device) = authorize_device(&query, &headers, addr, &state, "http").await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    state.app.register_device(device).await;
    Json(state.app.get_snapshot().await).into_response()
}

async fn api_providers_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    let Some(device) = authorize_device(&query, &headers, addr, &state, "http").await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    state.app.register_device(device).await;
    Json(state.app.get_providers_state().await).into_response()
}

async fn api_select_provider_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    Json(body): Json<SelectProviderBody>,
) -> impl IntoResponse {
    queue_remote_command(
        addr,
        &query,
        &headers,
        &state,
        ClientCommand::ProviderSelect {
            provider: body.provider,
        },
    )
    .await
}

/// `GET /api/search?q=...&limit=...`: faixas do provedor ativo.
async fn api_search_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    Query(params): Query<SearchParams>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    let Some(device) = authorize_device(&query, &headers, addr, &state, "http").await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    state.app.register_device(device).await;
    match state.app.catalog.search(&params.q, params.limit).await {
        Ok(results) => Json(results).into_response(),
        Err(err) => catalog_error_response(err),
    }
}

/// `POST /api/play` com `{ provider, id }` de um resultado da busca.
async fn api_play_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    Json(body): Json<PlayBody>,
) -> impl IntoResponse {
    let Some(device) = authorize_device(&query, &headers, addr, &state, "http").await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    state.app.register_device(device).await;
    match state.app.catalog.play(body.provider, &body.id).await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => catalog_error_response(err),
    }
}

fn catalog_error_response(err: CatalogError) -> axum::response::Response {
    let status = match err {
        CatalogError::InvalidRequest => StatusCode::BAD_REQUEST,
        CatalogError::TrackNotFound => StatusCode::UNPROCESSABLE_ENTITY,
        CatalogError::NoProvider | CatalogError::NotSupported | CatalogError::ProviderChanged => {
            StatusCode::CONFLICT
        }
        CatalogError::Timeout => StatusCode::GATEWAY_TIMEOUT,
        CatalogError::Failed => StatusCode::BAD_GATEWAY,
    };
    let body = serde_json::json!({ "error": err.code(), "message": err.message() });
    (status, Json(body)).into_response()
}

async fn queue_remote_command(
    addr: SocketAddr,
    query: &WsQuery,
    headers: &HeaderMap,
    state: &RemoteServerState,
    cmd: ClientCommand,
) -> impl IntoResponse + use<> {
    let Some(device) = authorize_device(query, headers, addr, state, "http").await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    state.app.register_device(device).await;
    match state.cmd_tx.send(cmd).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn api_toggle_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackToggle).await
}

async fn api_next_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackNext).await
}

async fn api_prev_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackPrev).await
}

async fn api_seek_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    Json(body): Json<SeekBody>,
) -> impl IntoResponse {
    queue_remote_command(
        addr,
        &query,
        &headers,
        &state,
        ClientCommand::PlaybackSeek {
            position_ms: body.position_ms,
        },
    )
    .await
}

async fn api_volume_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    Json(body): Json<VolumeBody>,
) -> impl IntoResponse {
    queue_remote_command(
        addr,
        &query,
        &headers,
        &state,
        ClientCommand::PlaybackVolume {
            value: body.value.clamp(0.0, 1.0),
        },
    )
    .await
}

async fn api_repeat_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackRepeat).await
}

async fn api_shuffle_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackShuffle).await
}

async fn api_like_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::PlaybackLike).await
}

async fn api_queue_open_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    queue_remote_command(addr, &query, &headers, &state, ClientCommand::QueueOpen).await
}

async fn mcp_method_not_allowed() -> impl IntoResponse {
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")])
}

/// Endpoint MCP (Streamable HTTP): `POST /mcp` com mensagens JSON-RPC 2.0.
async fn mcp_post_handler(
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    body: axum::body::Bytes,
) -> axum::response::Response {
    if !mcp::is_enabled() {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "MCP server is disabled. Enable it in Onda Settings > AI assistants."
            })),
        )
            .into_response();
    }

    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if !mcp::is_origin_allowed(origin) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "Origin not allowed" })),
        )
            .into_response();
    }

    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|a| a.strip_prefix("Bearer ").or_else(|| a.strip_prefix("bearer ")))
        .map(str::trim)
        .unwrap_or("");
    if !mcp::verify_token(bearer) {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer realm=\"onda-mcp\"")],
            Json(serde_json::json!({ "error": "Invalid or missing MCP token" })),
        )
            .into_response();
    }

    let parsed: serde_json::Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(mcp::parse_error_response())).into_response();
        }
    };

    let ctx = McpContext {
        app: state.app.clone(),
        cmd_tx: state.cmd_tx.clone(),
        telemetry: state.telemetry.clone(),
    };
    match mcp::handle_message(&ctx, parsed).await {
        Some(response) => (StatusCode::OK, Json(response)).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    status: &'static str,
    app_version: &'static str,
    api_version: u32,
    min_client_api_version: u32,
}

async fn health_handler() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        app_version: env!("CARGO_PKG_VERSION"),
        api_version: API_VERSION,
        min_client_api_version: MIN_SUPPORTED_CLIENT_API_VERSION,
    })
}

fn check_client_api_compatibility(
    query: &WsQuery,
    state: &RemoteServerState,
) -> Option<axum::response::Response> {
    let client_api = query.api_version.unwrap_or(1);
    if client_api < MIN_SUPPORTED_CLIENT_API_VERSION {
        let msg = format!(
            "Atualize o aplicativo no celular para continuar (API v{client_api} < v{MIN_SUPPORTED_CLIENT_API_VERSION})."
        );
        state.app.broadcast(ServerEvent::Error {
            code: "CLIENT_UPDATE_REQUIRED".to_string(),
            message: msg.clone(),
        });
        return Some(
            (
                StatusCode::UPGRADE_REQUIRED,
                Json(serde_json::json!({
                    "code": "CLIENT_UPDATE_REQUIRED",
                    "message": msg,
                    "apiVersion": API_VERSION,
                    "minClientApiVersion": MIN_SUPPORTED_CLIENT_API_VERSION,
                })),
            )
                .into_response(),
        );
    }

    if let Some(min_desktop) = query.min_desktop_api_version {
        if min_desktop > API_VERSION {
            let msg = format!(
                "Atualize o Onda Desktop no computador para continuar (API v{API_VERSION} < v{min_desktop})."
            );
            state.app.broadcast(ServerEvent::Error {
                code: "DESKTOP_UPDATE_REQUIRED".to_string(),
                message: msg.clone(),
            });
            return Some(
                (
                    StatusCode::UPGRADE_REQUIRED,
                    Json(serde_json::json!({
                        "code": "DESKTOP_UPDATE_REQUIRED",
                        "message": msg,
                        "apiVersion": API_VERSION,
                        "minClientApiVersion": MIN_SUPPORTED_CLIENT_API_VERSION,
                    })),
                )
                    .into_response(),
            );
        }
    }

    None
}

async fn cover_handler(
    Path(hash): Path<String>,
    State(state): State<RemoteServerState>,
) -> impl IntoResponse {
    let covers = state.app.covers.read().await;
    match covers.get(&hash) {
        Some((mime, bytes)) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, mime.clone()),
                (
                    header::CACHE_CONTROL,
                    "public, max-age=31536000, immutable".to_string(),
                ),
            ],
            bytes.clone(),
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn ws_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    if let Some(err_resp) = check_client_api_compatibility(&query, &state) {
        return err_resp;
    }

    let Some(device) = authorize_device(&query, &headers, addr, &state, "websocket").await else {
        tracing::warn!(
            "WebSocket /ws unauthorized from {addr} (device_id={:?})",
            query.device_id
        );
        return StatusCode::UNAUTHORIZED.into_response();
    };

    ws.on_upgrade(move |socket| handle_ws(socket, state, device))
        .into_response()
}

async fn handle_ws(socket: WebSocket, state: RemoteServerState, device: ConnectedDevice) {
    let device_id = device.id.clone();
    state.app.open_device_socket(device).await;
    let mut revoke_rx = state.app.revoke_tx.subscribe();

    let (mut sender, mut receiver) = socket.split();

    let snapshot = state.app.get_snapshot().await;
    let initial_events = [
        ServerEvent::StateSnapshot { payload: snapshot },
        ServerEvent::ScenesCatalog {
            payload: state.app.get_all_scenes().await,
        },
    ];

    for event in initial_events {
        if let Ok(json) = serde_json::to_string(&event) {
            if sender.send(Message::Text(json.into())).await.is_err() {
                state.app.close_device_socket(&device_id).await;
                return;
            }
        }
    }

    let mut events_rx = state.app.subscribe();

    loop {
        tokio::select! {
            revoked = revoke_rx.recv() => {
                if let Ok(revoked_id) = revoked {
                    if revoked_id == device_id {
                        let _ = sender.send(Message::Close(None)).await;
                        break;
                    }
                }
            }
            recv = events_rx.recv() => {
                match recv {
                    Ok(event) => {
                        if let Ok(json) = serde_json::to_string(&event) {
                            if sender.send(Message::Text(json.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(RecvError::Lagged(skipped)) => {
                        tracing::warn!("WebSocket client lagged, skipped {skipped} events");
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        state.app.touch_device(&device_id, now_ms()).await;
                        match serde_json::from_str::<ClientCommand>(&text) {
                            Ok(cmd) => {
                                if state.cmd_tx.send(cmd).await.is_err() {
                                    break;
                                }
                            }
                            Err(err) => {
                                let err_event = ServerEvent::Error {
                                    code: "invalid_command".to_string(),
                                    message: format!("Invalid command payload: {err}"),
                                };
                                if let Ok(json) = serde_json::to_string(&err_event) {
                                    let _ = sender.send(Message::Text(json.into())).await;
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }

    state.app.close_device_socket(&device_id).await;
}

struct AudioStreamClientGuard {
    counter: Arc<AtomicUsize>,
}

impl AudioStreamClientGuard {
    fn new(counter: Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::Relaxed);
        Self { counter }
    }
}

impl Drop for AudioStreamClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn ws_audio_handler(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<WsQuery>,
    headers: HeaderMap,
    State(state): State<RemoteServerState>,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    if let Some(err_resp) = check_client_api_compatibility(&query, &state) {
        return err_resp;
    }

    let Some(device) = authorize_device(&query, &headers, addr, &state, "websocket").await else {
        tracing::warn!(
            "WebSocket /ws/audio unauthorized from {addr} (device_id={:?})",
            query.device_id
        );
        return StatusCode::UNAUTHORIZED.into_response();
    };

    // Sem captura da saída do sistema não há o que transmitir: o celular mostra erro.
    if !crate::audio::loopback_supported() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }

    ws.on_upgrade(move |socket| handle_ws_audio(socket, state, device))
        .into_response()
}

/// Taxa e canais mais comuns; um novo formato é enviado se o áudio real for diferente.
const INITIAL_AUDIO_FORMAT: (u32, u16) = (48_000, 2);

fn audio_format_message((sample_rate, channels): (u32, u16)) -> Message {
    let format = serde_json::json!({
        "type": "format",
        "sampleRate": sample_rate,
        "channels": channels,
        "encoding": "pcm_s16le",
    });
    Message::Text(format.to_string().into())
}

async fn handle_ws_audio(socket: WebSocket, state: RemoteServerState, device: ConnectedDevice) {
    let _client_guard = AudioStreamClientGuard::new(state.app.audio_stream_clients.clone());
    let device_id = device.id.clone();
    state.app.open_device_socket(device).await;
    let mut revoke_rx = state.app.revoke_tx.subscribe();
    let mut pcm_rx = state.app.pcm_tx.subscribe();

    let (mut sender, mut receiver) = socket.split();
    // O Windows não entrega áudio enquanto nada toca. Sem este formato inicial, o celular
    // ficaria em "conectando" até a música começar.
    let mut current_format = Some(INITIAL_AUDIO_FORMAT);
    if sender
        .send(audio_format_message(INITIAL_AUDIO_FORMAT))
        .await
        .is_err()
    {
        state.app.close_device_socket(&device_id).await;
        return;
    }

    loop {
        tokio::select! {
            revoked = revoke_rx.recv() => {
                if let Ok(revoked_id) = revoked {
                    if revoked_id == device_id {
                        let _ = sender.send(Message::Close(None)).await;
                        break;
                    }
                }
            }
            recv = pcm_rx.recv() => {
                match recv {
                    Ok(chunk) => {
                        let fmt = (chunk.sample_rate, chunk.channels);
                        if current_format != Some(fmt) {
                            if sender.send(audio_format_message(fmt)).await.is_err() {
                                break;
                            }
                            current_format = Some(fmt);
                        }
                        if sender.send(Message::Binary(chunk.data.to_vec().into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(skipped)) => {
                        tracing::debug!("Audio WebSocket client lagged, skipped {skipped} chunks");
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }

    state.app.close_device_socket(&device_id).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[tokio::test]
    async fn search_and_play_require_auth_and_report_errors() {
        let app = AppState::new("pairing-token".to_string());
        crate::providers::catalog::testing::connect_fake(&app.catalog);
        let (tx, _rx) = mpsc::channel(8);
        let port = start_remote_server(app, tx, Arc::new(TelemetryDb::empty()), 0)
            .await
            .expect("server starts");
        let base = format!("http://127.0.0.1:{port}/api");
        let client = reqwest::Client::new();
        let search = |q: &str| client.get(format!("{base}/search?deviceId=p&q={q}"));

        assert_eq!(search("daft").send().await.unwrap().status(), 401);
        let play = json!({ "provider": "youtube-music", "id": "abc123" });
        let r = client.post(format!("{base}/play")).json(&play).send().await.unwrap();
        assert_eq!(r.status(), 401);

        let r = search("daft%20punk&limit=3").bearer_auth("pairing-token").send().await.unwrap();
        assert_eq!(r.status(), 200);
        let body: Value = r.json().await.unwrap();
        assert_eq!(body["provider"], "youtube-music");
        assert_eq!(body["query"], "daft punk");
        assert_eq!(body["items"][0]["id"], "abc123");
        assert_eq!(body["items"][0]["durationMs"], 320_000);

        assert_eq!(search("%20").bearer_auth("pairing-token").send().await.unwrap().status(), 400);

        let post = |body: Value| {
            client.post(format!("{base}/play")).bearer_auth("pairing-token").json(&body).send()
        };
        assert_eq!(post(play).await.unwrap().status(), 204);
        let r = post(json!({ "provider": "spotify", "id": "abc123" })).await.unwrap();
        assert_eq!(r.status(), 409);
        assert_eq!(r.json::<Value>().await.unwrap()["error"], "provider_changed");
        assert_eq!(post(json!({ "id": "../x" })).await.unwrap().status(), 400);
    }

    /// Cada fonte alimenta a API: o estado que ela informa aparece em `/api/state`, no `/ws` do
    /// celular e no MCP, e os comandos da API chegam ao player.
    #[tokio::test]
    async fn every_source_feeds_the_api_and_receives_commands() {
        use crate::protocol::{
            ColorPalette, PlaybackState, PlaybackStatus, ProviderCapabilities, ProviderId,
            QueueItem, RepeatMode, TrackMetadata,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let _guard = mcp::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        mcp::configure(true, "mcp-secret");

        let app = AppState::new("pairing-token".to_string());
        let (tx, mut rx) = mpsc::channel(32);
        let port = start_remote_server(app.clone(), tx, Arc::new(TelemetryDb::empty()), 0)
            .await
            .expect("server starts");
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        let sources = [
            (ProviderId::YoutubeMusic, "youtube-music"),
            (ProviderId::Youtube, "youtube"),
            (ProviderId::Spotify, "spotify"),
            (ProviderId::AppleMusic, "apple-music"),
            (ProviderId::Soundcloud, "soundcloud"),
            (ProviderId::AmazonMusic, "amazon-music"),
            (ProviderId::Deezer, "deezer"),
            (ProviderId::Tidal, "tidal"),
            (ProviderId::Qobuz, "qobuz"),
            (ProviderId::OsMedia, "os-media"),
        ];

        for (provider, slug) in sources {
            let title = format!("Faixa de {slug}");
            // O que process_webview_telemetry (lib.rs) grava ao receber a mensagem da fonte.
            app.update_capabilities(provider, ProviderCapabilities::default()).await;
            app.update_playback(PlaybackState {
                status: PlaybackStatus::Playing,
                position_ms: 42_000,
                synced_at: 0,
                volume: 0.5,
                muted: false,
                shuffle: true,
                repeat: RepeatMode::Context,
                liked: true,
                ad: None,
            })
            .await;
            app.update_track(Some(TrackMetadata {
                id: format!("id-{slug}"),
                title: title.clone(),
                artist: "Daft Punk".into(),
                album: Some("Discovery".into()),
                cover_url: Some("https://img.example/c.jpg".into()),
                duration_ms: 320_000,
                palette: ColorPalette::default(),
                lyrics: None,
            }))
            .await;
            app.update_queue(vec![
                QueueItem {
                    id: format!("{slug}-0"),
                    title: title.clone(),
                    artist: "Daft Punk".into(),
                    cover_url: None,
                    duration_ms: Some(320_000),
                    is_current: true,
                },
                QueueItem {
                    id: format!("{slug}-1"),
                    title: "Aerodynamic".into(),
                    artist: "Daft Punk".into(),
                    cover_url: None,
                    duration_ms: None,
                    is_current: false,
                },
            ])
            .await;

            // HTTP do celular.
            let r = client.get(format!("{base}/api/state")).send().await.unwrap();
            assert_eq!(r.status(), 401, "{slug}: estado sem token");
            let state: Value = client
                .get(format!("{base}/api/state?deviceId=t"))
                .bearer_auth("pairing-token")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(state["provider"], slug);
            assert_eq!(state["track"]["title"], title.as_str());
            assert_eq!(state["track"]["artist"], "Daft Punk");
            assert_eq!(state["track"]["durationMs"], 320_000);
            assert_eq!(state["playback"]["status"], "playing");
            assert_eq!(state["playback"]["positionMs"], 42_000);
            assert_eq!(state["playback"]["repeat"], "context");
            assert_eq!(state["playback"]["liked"], true);
            assert_eq!(state["queue"].as_array().unwrap().len(), 2, "{slug}: fila");
            assert_eq!(state["queue"][0]["isCurrent"], true);

            // WebSocket do celular: o primeiro retrato já traz a faixa.
            let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let request = format!(
                "GET /ws?token=pairing-token&deviceId=t&deviceName=T&apiVersion={v}&minDesktopApiVersion=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
                v = API_VERSION,
            );
            socket.write_all(request.as_bytes()).await.unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            let needle = title.as_bytes();
            tokio::time::timeout(std::time::Duration::from_secs(5), async {
                while !seen.windows(needle.len()).any(|w| w == needle) {
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0, "{slug}: /ws fechou");
                    seen.extend_from_slice(&buf[..n]);
                }
            })
            .await
            .unwrap_or_else(|_| panic!("{slug}: /ws não enviou a faixa"));

            // MCP.
            let call = |name: &str| {
                json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                        "params": { "name": name, "arguments": {} } })
            };
            for (tool, expected) in [("get_now_playing", title.as_str()), ("get_queue", "Aerodynamic")] {
                let body: Value = client
                    .post(format!("{base}/mcp"))
                    .bearer_auth("mcp-secret")
                    .json(&call(tool))
                    .send()
                    .await
                    .unwrap()
                    .json()
                    .await
                    .unwrap();
                assert_eq!(body["result"]["isError"], false, "{slug}: {tool}");
                let text = body["result"]["content"][0]["text"].as_str().unwrap();
                assert!(text.contains(expected), "{slug}: {tool} sem {expected:?}: {text}");
            }

            // Comandos do celular chegam ao player.
            let commands = [
                ("toggle", Value::Null, ClientCommand::PlaybackToggle),
                ("next", Value::Null, ClientCommand::PlaybackNext),
                ("prev", Value::Null, ClientCommand::PlaybackPrev),
                ("seek", json!({ "positionMs": 90_000 }), ClientCommand::PlaybackSeek { position_ms: 90_000 }),
                ("volume", json!({ "value": 0.25 }), ClientCommand::PlaybackVolume { value: 0.25 }),
                ("repeat", Value::Null, ClientCommand::PlaybackRepeat),
                ("shuffle", Value::Null, ClientCommand::PlaybackShuffle),
                ("like", Value::Null, ClientCommand::PlaybackLike),
            ];
            for (path, body, expected) in commands {
                let mut req = client
                    .post(format!("{base}/api/playback/{path}?deviceId=t"))
                    .bearer_auth("pairing-token");
                if !body.is_null() {
                    req = req.json(&body);
                }
                let status = req.send().await.unwrap().status();
                assert!(status.is_success(), "{slug}: {path} respondeu {status}");
                let got = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
                    .await
                    .unwrap_or_else(|_| panic!("{slug}: {path} não chegou ao player"));
                assert_eq!(got.unwrap(), expected, "{slug}: {path}");
            }
            let status = client
                .post(format!("{base}/api/queue/open?deviceId=t"))
                .bearer_auth("pairing-token")
                .send()
                .await
                .unwrap()
                .status();
            assert!(status.is_success(), "{slug}: queue/open respondeu {status}");
            assert_eq!(rx.recv().await.unwrap(), ClientCommand::QueueOpen);

            let status = client
                .post(format!("{base}/api/providers/select?deviceId=t"))
                .bearer_auth("pairing-token")
                .json(&json!({ "provider": slug }))
                .send()
                .await
                .unwrap()
                .status();
            assert!(status.is_success(), "{slug}: providers/select respondeu {status}");
            assert_eq!(rx.recv().await.unwrap(), ClientCommand::ProviderSelect { provider });
        }

        mcp::configure(false, "");
    }

    /// Anúncio: a API e o MCP informam o anúncio, com o tempo dele, sem mexer na música.
    #[tokio::test]
    async fn ads_reach_the_api_without_replacing_the_song() {
        use crate::protocol::{AdState, PlaybackState, PlaybackStatus, ProviderId, TrackMetadata};

        let _guard = mcp::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        mcp::configure(true, "mcp-secret");
        let app = AppState::new("pairing-token".to_string());
        let (tx, _rx) = mpsc::channel(8);
        let port = start_remote_server(app.clone(), tx, Arc::new(TelemetryDb::empty()), 0)
            .await
            .expect("server starts");
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        app.update_capabilities(ProviderId::YoutubeMusic, Default::default()).await;
        app.update_track(Some(TrackMetadata {
            id: "song".into(),
            title: "One More Time".into(),
            artist: "Daft Punk".into(),
            album: None,
            cover_url: None,
            duration_ms: 320_000,
            palette: Default::default(),
            lyrics: None,
        }))
        .await;
        let ad = AdState {
            position_ms: 3_000,
            duration_ms: 15_000,
            skippable: false,
            skip_in_ms: Some(5_000),
            index: Some(1),
            count: Some(2),
        };
        app.update_playback(PlaybackState {
            status: PlaybackStatus::Playing,
            position_ms: 0,
            // Atualizado há 30 s: sem anúncio, o MCP adiantaria a música 30 s.
            synced_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64
                - 30_000,
            ad: Some(ad),
            ..Default::default()
        })
        .await;

        let state: Value = client
            .get(format!("{base}/api/state?deviceId=t"))
            .bearer_auth("pairing-token")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(state["track"]["title"], "One More Time", "a faixa continua sendo a música");
        assert_eq!(
            state["playback"]["ad"],
            json!({ "positionMs": 3000, "durationMs": 15000, "skippable": false,
                    "skipInMs": 5000, "index": 1, "count": 2 })
        );

        let body: Value = client
            .post(format!("{base}/mcp"))
            .bearer_auth("mcp-secret")
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                           "params": { "name": "get_now_playing", "arguments": {} } }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let now = &body["result"]["structuredContent"];
        assert_eq!(now["track"]["title"], "One More Time");
        assert_eq!(now["positionMs"], 0, "a música não anda durante o anúncio");
        assert_eq!(now["ad"]["remainingMs"], 12_000);
        assert_eq!(now["ad"]["skipInMs"], 5_000);

        // Sem anúncio, o campo volta a ser nulo.
        app.update_playback(PlaybackState::default()).await;
        let state: Value = client
            .get(format!("{base}/api/state?deviceId=t"))
            .bearer_auth("pairing-token")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(state["playback"]["ad"].is_null());

        mcp::configure(false, "");
    }

    /// Com a música pausada não há áudio, mas o celular precisa sair de "conectando".
    #[tokio::test]
    async fn live_audio_connects_before_any_sound_and_then_streams() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        async fn read_until(socket: &mut tokio::net::TcpStream, needle: &[u8]) {
            let mut seen = Vec::new();
            let mut buf = [0u8; 1024];
            let found = async {
                while !seen.windows(needle.len()).any(|w| w == needle) {
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0, "connection closed: {:?}", String::from_utf8_lossy(&seen));
                    seen.extend_from_slice(&buf[..n]);
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(5), found)
                .await
                .expect("data arrives");
        }

        let app = AppState::new("pairing-token".to_string());
        let (tx, _rx) = mpsc::channel(8);
        let port = start_remote_server(app.clone(), tx, Arc::new(TelemetryDb::empty()), 0)
            .await
            .expect("server starts");
        let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let request = format!(
            "GET /ws/audio?token=pairing-token&deviceId=phone&deviceName=Phone&apiVersion={v}&minDesktopApiVersion=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
            v = API_VERSION,
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        read_until(&mut socket, b"\"sampleRate\":48000").await;

        let sound: &[u8] = b"pcm-from-desktop";
        app.pcm_tx
            .send(crate::state::PcmChunk {
                sample_rate: 44_100,
                channels: 2,
                data: Arc::from(sound),
            })
            .expect("phone is listening");
        read_until(&mut socket, sound).await;
    }

    /// Sobe o servidor real em porta efêmera e valida auth/origin/métodos do `/mcp`.
    #[tokio::test]
    async fn mcp_endpoint_enforces_auth_origin_and_methods() {
        let _guard = mcp::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());

        let app = AppState::new("pairing-token".to_string());
        let (tx, mut rx) = mpsc::channel(8);
        let port = start_remote_server(app, tx, Arc::new(TelemetryDb::empty()), 0)
            .await
            .expect("server starts");
        let url = format!("http://127.0.0.1:{port}/mcp");
        let client = reqwest::Client::new();
        let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });

        // Desabilitado => 403, mesmo com token correto.
        mcp::configure(false, "mcp-secret");
        let r = client.post(&url).bearer_auth("mcp-secret").json(&list).send().await.unwrap();
        assert_eq!(r.status(), 403);

        mcp::configure(true, "mcp-secret");

        // Sem token / token errado / token de pareamento do celular => 401.
        let r = client.post(&url).json(&list).send().await.unwrap();
        assert_eq!(r.status(), 401);
        assert!(r.headers().contains_key("www-authenticate"));
        for bad in ["wrong", "pairing-token", ""] {
            let r = client.post(&url).bearer_auth(bad).json(&list).send().await.unwrap();
            assert_eq!(r.status(), 401, "token {bad:?} must be rejected");
        }

        // Origin externo (ex.: página web maliciosa) => 403, mesmo com token válido.
        let r = client
            .post(&url)
            .bearer_auth("mcp-secret")
            .header("Origin", "https://evil.example")
            .json(&list)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 403);

        // Origin loopback é aceito.
        let r = client
            .post(&url)
            .bearer_auth("mcp-secret")
            .header("Origin", "http://localhost:6274")
            .json(&list)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);

        // Requisição válida lista as ferramentas.
        let r = client.post(&url).bearer_auth("mcp-secret").json(&list).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let body: Value = r.json().await.unwrap();
        assert_eq!(body["jsonrpc"], "2.0");
        assert_eq!(body["id"], 1);
        assert!(!body["result"]["tools"].as_array().unwrap().is_empty());

        // Notificação => 202 sem corpo.
        let r = client
            .post(&url)
            .bearer_auth("mcp-secret")
            .json(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 202);

        // JSON inválido => 400 com erro JSON-RPC -32700.
        let r = client
            .post(&url)
            .bearer_auth("mcp-secret")
            .header("Content-Type", "application/json")
            .body("{ not json")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 400);
        let body: Value = r.json().await.unwrap();
        assert_eq!(body["error"]["code"], -32700);

        // GET/DELETE não são suportados (sem stream SSE) => 405.
        let r = client.get(&url).bearer_auth("mcp-secret").send().await.unwrap();
        assert_eq!(r.status(), 405);
        let r = client.delete(&url).bearer_auth("mcp-secret").send().await.unwrap();
        assert_eq!(r.status(), 405);

        // Chamada real de ferramenta chega ao canal de comandos do player.
        let call = json!({
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": { "name": "playback_control", "arguments": { "action": "next" } }
        });
        let r = client.post(&url).bearer_auth("mcp-secret").json(&call).send().await.unwrap();
        assert_eq!(r.status(), 200);
        let body: Value = r.json().await.unwrap();
        assert_eq!(body["result"]["isError"], false);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::PlaybackNext);

        // Endpoints existentes continuam funcionando e /health segue público.
        let r = client.get(format!("http://127.0.0.1:{port}/health")).send().await.unwrap();
        assert_eq!(r.status(), 200);

        mcp::configure(false, "");
    }
}
