//! Servidor MCP (Model Context Protocol) embutido no Onda.
//!
//! Expõe o player e as estatísticas locais para assistentes de IA (Claude Desktop,
//! Cursor, Antigravity, etc.) via transporte "Streamable HTTP" (JSON-RPC 2.0 sobre
//! `POST /mcp`, respostas JSON simples, sem SSE).
//!
//! Segurança:
//! - Desativado por padrão; o usuário habilita em Configurações → Assistentes de IA.
//! - Autenticação por token próprio e persistente (`Authorization: Bearer ...`),
//!   independente do token de pareamento do celular (que muda a cada abertura).
//! - Requisições com `Origin` que não seja loopback são recusadas (anti DNS-rebinding).
//! - Nenhuma ferramenta destrutiva é exposta (não há limpar/exportar telemetria).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use tokio::sync::mpsc;

use crate::protocol::{ClientCommand, PlaybackStatus, PlayerSnapshot, ProviderId};
use crate::providers::catalog::{DEFAULT_LIMIT, MAX_LIMIT};
use crate::state::AppState;
use crate::telemetry_db::{TelemetryDashboard, TelemetryDb, MAX_INSIGHT_CHARS};

/// Versão mais recente do protocolo MCP implementada.
pub const LATEST_PROTOCOL_VERSION: &str = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];

const MAX_QUEUE_LIMIT: u64 = 200;
const DEFAULT_QUEUE_LIMIT: u64 = 50;
const MAX_RECENT_LIMIT: u64 = 50;
const DEFAULT_RECENT_LIMIT: u64 = 10;
const COMMAND_SETTLE_MS: u64 = 300;
const DEFAULT_INSIGHT_DAYS: u32 = 7;
/// Abaixo disso o resumo é marcado como `insufficient` e não há comparação com o período anterior.
const MIN_INSIGHT_PLAYS: u64 = 20;
const GOOD_INSIGHT_PLAYS: u64 = 50;
const GOOD_INSIGHT_ACTIVE_DAYS: u64 = 4;

static MCP_ENABLED: AtomicBool = AtomicBool::new(false);
static MCP_TOKEN: RwLock<String> = RwLock::new(String::new());

/// Serializa testes que mexem na configuração global (habilitado/token).
#[cfg(test)]
pub(crate) static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Aplica a configuração vinda das settings (habilitado + token).
pub fn configure(enabled: bool, token: &str) {
    if let Ok(mut guard) = MCP_TOKEN.write() {
        *guard = token.to_string();
    }
    MCP_ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn is_enabled() -> bool {
    MCP_ENABLED.load(Ordering::Relaxed)
}

/// Valida o token informado pelo cliente (comparação em tempo constante).
pub fn verify_token(candidate: &str) -> bool {
    if !is_enabled() {
        return false;
    }
    let Ok(guard) = MCP_TOKEN.read() else {
        return false;
    };
    !guard.is_empty() && constant_time_eq(guard.as_bytes(), candidate.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Aceita requisições sem `Origin` (clientes nativos) ou com origem loopback.
pub fn is_origin_allowed(origin: Option<&str>) -> bool {
    let Some(origin) = origin else {
        return true;
    };
    let rest = origin.split("://").nth(1).unwrap_or(origin);
    let authority = rest.split('/').next().unwrap_or("");
    let host = if let Some(stripped) = authority.strip_prefix('[') {
        let inner = stripped.split(']').next().unwrap_or("");
        format!("[{inner}]")
    } else {
        authority.split(':').next().unwrap_or("").to_string()
    };
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

#[derive(Clone)]
pub struct McpContext {
    pub app: AppState,
    pub cmd_tx: mpsc::Sender<ClientCommand>,
    pub telemetry: Arc<TelemetryDb>,
}

struct RpcError {
    code: i64,
    message: String,
}

impl RpcError {
    fn new(code: i64, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(-32602, message)
    }
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() }
    })
}

/// Resposta JSON-RPC para corpo que não é JSON válido.
pub fn parse_error_response() -> Value {
    rpc_error(Value::Null, -32700, "Parse error")
}

/// Processa uma mensagem (ou lote) JSON-RPC. `None` significa "nada a responder"
/// (somente notificações) e deve virar `202 Accepted` no transporte HTTP.
pub async fn handle_message(ctx: &McpContext, body: Value) -> Option<Value> {
    match body {
        Value::Array(items) => {
            if items.is_empty() {
                return Some(rpc_error(Value::Null, -32600, "Invalid Request: empty batch"));
            }
            let mut responses = Vec::new();
            for item in items {
                if let Some(resp) = handle_single(ctx, item).await {
                    responses.push(resp);
                }
            }
            if responses.is_empty() {
                None
            } else {
                Some(Value::Array(responses))
            }
        }
        other => handle_single(ctx, other).await,
    }
}

async fn handle_single(ctx: &McpContext, msg: Value) -> Option<Value> {
    let Some(obj) = msg.as_object() else {
        return Some(rpc_error(Value::Null, -32600, "Invalid Request"));
    };
    let id = obj.get("id").cloned();

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        // Resposta enviada pelo cliente (ex.: a um request do servidor): ignorar.
        if obj.contains_key("result") || obj.contains_key("error") {
            return None;
        }
        return Some(rpc_error(
            id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: missing method",
        ));
    };

    // Sem `id` => notificação (ex.: notifications/initialized): não há resposta.
    let id = id?;
    let params = obj.get("params").cloned().unwrap_or(Value::Null);

    let outcome = match method {
        "initialize" => Ok(initialize_result(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tool_definitions() })),
        "tools/call" => call_tool(ctx, &params).await,
        _ => Err(RpcError::new(-32601, format!("Method not found: {method}"))),
    };

    Some(match outcome {
        Ok(result) => rpc_result(id, result),
        Err(err) => rpc_error(id, err.code, err.message),
    })
}

fn initialize_result(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let negotiated = match requested {
        Some(v) if SUPPORTED_PROTOCOL_VERSIONS.contains(&v) => v,
        _ => LATEST_PROTOCOL_VERSION,
    };
    json!({
        "protocolVersion": negotiated,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": {
            "name": "onda",
            "title": "Onda",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "instructions": "Onda is a unified desktop music hub. Use get_now_playing to see \
what is playing, playback_control to control it, set_sleep_timer to pause the music after some minutes, list_providers/select_provider to switch \
streaming services, search_tracks and then play_track to find and play a specific song, list_scenes/select_scene for visualizer scenes and get_listening_stats \
for the user's local listening history (days: 0 = today, 7, 30; omit for all time). When the user \
asks for insights, habits or a summary of their listening, use get_listening_insights and then save_listening_insight.",
    })
}

// ---------------------------------------------------------------------------
// Definição das ferramentas
// ---------------------------------------------------------------------------

const PROVIDER_IDS: [&str; 9] = [
    "spotify",
    "youtube",
    "youtube-music",
    "apple-music",
    "amazon-music",
    "tidal",
    "deezer",
    "qobuz",
    "soundcloud",
];

const PLAYBACK_ACTIONS: [&str; 10] = [
    "play",
    "pause",
    "toggle",
    "next",
    "previous",
    "seek",
    "set_volume",
    "toggle_shuffle",
    "cycle_repeat",
    "toggle_like",
];

fn tool(
    name: &str,
    title: &str,
    description: &str,
    input_schema: Value,
    read_only: bool,
) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": input_schema,
        "annotations": {
            "title": title,
            "readOnlyHint": read_only,
            "destructiveHint": false,
            "idempotentHint": read_only,
            "openWorldHint": false,
        },
    })
}

fn tool_definitions() -> Vec<Value> {
    vec![
        tool(
            "get_now_playing",
            "Get now playing",
            "Returns the current track, playback status, position, volume, shuffle/repeat \
state, active provider and active visualizer scene. When `ad` is not null an advertisement \
is playing instead of the track (track and position stay on the song; `ad` has its own time).",
            json!({
                "type": "object",
                "properties": {
                    "includeLyrics": {
                        "type": "boolean",
                        "description": "Include synced lyrics lines of the current track (can be large).",
                        "default": false
                    }
                },
                "additionalProperties": false
            }),
            true,
        ),
        tool(
            "get_queue",
            "Get queue",
            "Returns the playback queue exposed by the active provider.",
            json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_QUEUE_LIMIT,
                        "default": DEFAULT_QUEUE_LIMIT,
                        "description": "Maximum number of queue items to return."
                    }
                },
                "additionalProperties": false
            }),
            true,
        ),
        tool(
            "playback_control",
            "Control playback",
            "Controls the player: play, pause, toggle, next, previous, seek, set_volume, \
toggle_shuffle, cycle_repeat (off -> context -> track) and toggle_like.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": PLAYBACK_ACTIONS },
                    "positionMs": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Required for action=seek. Target position in milliseconds."
                    },
                    "volume": {
                        "type": "number",
                        "minimum": 0,
                        "maximum": 1,
                        "description": "Required for action=set_volume. Value from 0.0 to 1.0."
                    }
                },
                "required": ["action"],
                "additionalProperties": false
            }),
            false,
        ),
        tool(
            "set_sleep_timer",
            "Set sleep timer",
            "Pauses playback after the given number of minutes (common: 15, 30, 60). \
minutes=0 cancels the timer. A new timer replaces the current one. The timer is shared with the \
desktop app and the phone; get_now_playing reports it as sleepTimer.",
            json!({
                "type": "object",
                "properties": {
                    "minutes": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_SLEEP_TIMER_MINUTES,
                        "description": "Minutes until playback pauses; 0 cancels the timer."
                    }
                },
                "required": ["minutes"],
                "additionalProperties": false
            }),
            false,
        ),
        tool(
            "list_providers",
            "List providers",
            "Lists the supported streaming providers, which one is active/default and \
whether the user is logged in.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            true,
        ),
        tool(
            "select_provider",
            "Select provider",
            "Switches the active streaming provider (e.g. spotify, youtube-music).",
            json!({
                "type": "object",
                "properties": {
                    "provider": { "type": "string", "enum": PROVIDER_IDS }
                },
                "required": ["provider"],
                "additionalProperties": false
            }),
            false,
        ),
        tool(
            "search_tracks",
            "Search tracks",
            "Searches songs on the active streaming provider, using the user's own session. Returns \
id, title, artist, album and duration; pass the chosen id to play_track. To search another \
provider, call select_provider first (it stops the current music). Supported: youtube-music, \
youtube, spotify, apple-music, soundcloud.",
            json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Song title, ideally with the artist name."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": MAX_LIMIT,
                        "default": DEFAULT_LIMIT
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            }),
            true,
        ),
        tool(
            "play_track",
            "Play track",
            "Plays a track returned by search_tracks, replacing what is playing now. Check \
`started` in the result: false usually means an ad, a required sign-in or subscription.",
            json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Track id from search_tracks." },
                    "provider": {
                        "type": "string",
                        "enum": PROVIDER_IDS,
                        "description": "Provider returned by search_tracks."
                    }
                },
                "required": ["id", "provider"],
                "additionalProperties": false
            }),
            false,
        ),
        tool(
            "list_scenes",
            "List visualizer scenes",
            "Lists the available immersive visualizer scenes and the active one.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            true,
        ),
        tool(
            "select_scene",
            "Select visualizer scene",
            "Switches the active immersive visualizer scene by id (see list_scenes).",
            json!({
                "type": "object",
                "properties": { "sceneId": { "type": "string" } },
                "required": ["sceneId"],
                "additionalProperties": false
            }),
            false,
        ),
        tool(
            "get_listening_stats",
            "Get listening stats",
            "Returns the user's local listening statistics: totals, completion/skip rates, \
streaks, top tracks/artists, activity by hour/weekday, per-provider usage, loyal artists, \
most skipped tracks and recent plays. Data never leaves the machine except through this call.",
            json!({
                "type": "object",
                "properties": {
                    "days": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 3650,
                        "description": "Time window: 0 = today, 7 = last 7 days, 30 = last 30 days. Omit for all time."
                    },
                    "provider": {
                        "type": "string",
                        "description": "Optional provider filter (e.g. spotify)."
                    },
                    "recentLimit": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_RECENT_LIMIT,
                        "default": DEFAULT_RECENT_LIMIT,
                        "description": "How many recent plays to include."
                    }
                },
                "additionalProperties": false
            }),
            true,
        ),
        tool(
            "get_listening_insights",
            "Get listening insights",
            "Returns a compact, pre-computed summary of the user's listening habits, meant to be \
turned into a short written analysis: changes vs. the previous period, time-of-day and weekday \
shares, top artists, loyal artists, most skipped tracks, discoveries and sources, plus a data \
quality flag and writing guidance. Prefer it over get_listening_stats when asked to analyze or \
summarize habits; use get_listening_stats for raw numbers or recent plays.",
            json!({
                "type": "object",
                "properties": {
                    "days": {
                        "type": "integer",
                        "enum": [0, 7, 30],
                        "default": DEFAULT_INSIGHT_DAYS,
                        "description": "Period to analyze: 0 = today, 7 = last 7 days, 30 = last 30 days."
                    },
                    "provider": {
                        "type": "string",
                        "enum": PROVIDER_IDS,
                        "description": "Optional: analyze a single streaming service."
                    }
                },
                "additionalProperties": false
            }),
            true,
        ),
        tool(
            "save_listening_insight",
            "Save listening insight",
            "Saves the analysis you wrote from get_listening_insights so the user can read it in \
Onda's Statistics screen. Call it once, after writing an analysis the user asked for, with the same \
text you showed them. Only the 20 most recent insights are kept.",
            json!({
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": MAX_INSIGHT_CHARS,
                        "description": "The analysis in the user's language. Plain text: short paragraphs, '- ' for list items and **bold** are supported; links, tables and HTML are not."
                    },
                    "days": {
                        "type": "integer",
                        "enum": [0, 7, 30],
                        "description": "The same period passed to get_listening_insights."
                    },
                    "provider": {
                        "type": "string",
                        "enum": PROVIDER_IDS,
                        "description": "The same provider passed to get_listening_insights, if any."
                    }
                },
                "required": ["text", "days"],
                "additionalProperties": false
            }),
            false,
        ),
    ]
}

fn tool_exists(name: &str) -> bool {
    tool_definitions()
        .iter()
        .any(|t| t.get("name").and_then(Value::as_str) == Some(name))
}

// ---------------------------------------------------------------------------
// Execução das ferramentas
// ---------------------------------------------------------------------------

async fn call_tool(ctx: &McpContext, params: &Value) -> Result<Value, RpcError> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| RpcError::invalid_params("Missing tool name"))?;

    let args: Map<String, Value> = match params.get("arguments") {
        Some(Value::Object(map)) => map.clone(),
        Some(Value::Null) | None => Map::new(),
        Some(_) => return Err(RpcError::invalid_params("arguments must be an object")),
    };

    if !tool_exists(name) {
        return Err(RpcError::invalid_params(format!("Unknown tool: {name}")));
    }

    // Erros de execução da ferramenta voltam como resultado com isError=true,
    // para que o modelo consiga ler a mensagem e se corrigir.
    Ok(match run_tool(ctx, name, &args).await {
        Ok(value) => tool_success(value),
        Err(message) => tool_failure(&message),
    })
}

fn tool_success(value: Value) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": value,
        "isError": false,
    })
}

fn tool_failure(message: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": message }],
        "isError": true,
    })
}

async fn run_tool(ctx: &McpContext, name: &str, args: &Map<String, Value>) -> Result<Value, String> {
    match name {
        "get_now_playing" => {
            let include_lyrics = opt_bool(args, "includeLyrics")?.unwrap_or(false);
            let snap = ctx.app.get_snapshot().await;
            Ok(now_playing_json(&snap, include_lyrics))
        }
        "get_queue" => {
            let limit = opt_u64(args, "limit")?
                .unwrap_or(DEFAULT_QUEUE_LIMIT)
                .clamp(1, MAX_QUEUE_LIMIT) as usize;
            let snap = queue_snapshot(ctx).await;
            Ok(queue_json(&snap, limit))
        }
        "playback_control" => playback_control(ctx, args).await,
        "set_sleep_timer" => {
            let minutes = opt_u64(args, "minutes")?
                .ok_or_else(|| "minutes is required".to_string())?;
            if minutes > MAX_SLEEP_TIMER_MINUTES {
                return Err(format!("minutes must be between 0 and {MAX_SLEEP_TIMER_MINUTES}"));
            }
            send_command(ctx, ClientCommand::SleepTimerSet { minutes: minutes as u32 }).await?;
            let ends_at = (minutes > 0).then(|| now_ms() + minutes * 60_000);
            Ok(json!({
                "active": ends_at.is_some(),
                "minutes": minutes,
                "endsAt": ends_at,
            }))
        }
        "list_providers" => {
            let state = ctx.app.get_providers_state().await;
            Ok(json!({
                "activeProvider": state.active_provider.map(provider_str),
                "defaultProvider": state.default_provider.map(provider_str),
                "providers": state.providers.iter().map(|p| json!({
                    "id": provider_str(p.id),
                    "name": p.name,
                    "loggedIn": p.logged_in,
                    "isDefault": p.is_default,
                    "isActive": p.is_active,
                })).collect::<Vec<_>>(),
            }))
        }
        "search_tracks" => {
            let query = req_str(args, "query")?;
            let limit = opt_u64(args, "limit")?.map(|n| n.min(MAX_LIMIT as u64) as usize);
            let results = ctx.app.catalog.search(query, limit).await.map_err(|e| e.message())?;
            // A capa não ajuda o modelo e ocuparia contexto.
            Ok(json!({
                "provider": provider_str(results.provider),
                "query": results.query,
                "count": results.items.len(),
                "tracks": results.items.iter().map(|track| json!({
                    "id": track.id,
                    "title": track.title,
                    "artist": track.artist,
                    "album": track.album,
                    "durationMs": track.duration_ms,
                })).collect::<Vec<_>>(),
            }))
        }
        "play_track" => {
            let id = req_str(args, "id")?;
            let raw = req_str(args, "provider")?;
            let provider: ProviderId = serde_json::from_value(Value::String(raw.to_string()))
                .map_err(|_| format!("Unknown provider '{raw}'. Valid: {}", PROVIDER_IDS.join(", ")))?;
            let before = ctx.app.get_snapshot().await.track.map(|track| track.title);
            ctx.app.catalog.play(Some(provider), id).await.map_err(|e| e.message())?;
            let started = wait_for_new_track(ctx, before.as_deref()).await;
            let snapshot = ctx.app.get_snapshot().await;
            Ok(json!({
                "requested": true,
                "started": started,
                "nowPlaying": snapshot.track.map(|track| json!({
                    "title": track.title,
                    "artist": track.artist,
                })),
            }))
        }
        "select_provider" => {
            let raw = req_str(args, "provider")?;
            let provider: ProviderId = serde_json::from_value(Value::String(raw.to_string()))
                .map_err(|_| format!("Unknown provider '{raw}'. Valid: {}", PROVIDER_IDS.join(", ")))?;
            let state = ctx.app.get_providers_state().await;
            let Some(info) = state.providers.iter().find(|p| p.id == provider) else {
                return Err(format!(
                    "Provider '{raw}' is not available. Available: {}",
                    state
                        .providers
                        .iter()
                        .map(|p| provider_str(p.id))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            };
            let logged_in = info.logged_in;
            send_command(ctx, ClientCommand::ProviderSelect { provider }).await?;
            Ok(json!({
                "provider": raw,
                "queued": true,
                "loggedIn": logged_in,
                "note": if logged_in {
                    "Provider switch requested."
                } else {
                    "Provider switch requested, but the user is not logged in yet; they need to sign in on the desktop."
                },
            }))
        }
        "list_scenes" => {
            let scenes = ctx.app.get_all_scenes().await;
            let active = ctx.app.get_snapshot().await.scene.scene_id;
            Ok(json!({
                "activeScene": active,
                "scenes": scenes.iter().map(|s| json!({
                    "id": s.id,
                    "name": s.name,
                    "description": s.description,
                    "requiresAudioFft": s.requires_audio_fft,
                })).collect::<Vec<_>>(),
            }))
        }
        "select_scene" => {
            let scene_id = req_str(args, "sceneId")?.to_string();
            if ctx.app.find_scene_async(&scene_id).await.is_none() {
                let available = ctx
                    .app
                    .get_all_scenes()
                    .await
                    .into_iter()
                    .map(|s| s.id)
                    .collect::<Vec<_>>()
                    .join(", ");
                return Err(format!("Unknown scene '{scene_id}'. Available: {available}"));
            }
            send_command(
                ctx,
                ClientCommand::SceneSelect {
                    scene_id: scene_id.clone(),
                },
            )
            .await?;
            Ok(json!({ "sceneId": scene_id, "queued": true }))
        }
        "get_listening_stats" => listening_stats(ctx, args).await,
        "get_listening_insights" => listening_insights(ctx, args).await,
        "save_listening_insight" => save_insight(ctx, args).await,
        other => Err(format!("Unknown tool: {other}")),
    }
}

async fn send_command(ctx: &McpContext, cmd: ClientCommand) -> Result<(), String> {
    ctx.cmd_tx
        .send(cmd)
        .await
        .map_err(|_| "The player command queue is closed".to_string())
}

const PLAY_CONFIRMATION_TIMEOUT: Duration = Duration::from_secs(8);

/// Espera o player mostrar outra faixa tocando, ou a mesma desde o começo.
async fn wait_for_new_track(ctx: &McpContext, before: Option<&str>) -> bool {
    let deadline = tokio::time::Instant::now() + PLAY_CONFIRMATION_TIMEOUT;
    loop {
        let snap = ctx.app.get_snapshot().await;
        if let Some(track) = &snap.track {
            let is_new = Some(track.title.as_str()) != before || snap.playback.position_ms < 5_000;
            if snap.playback.status == PlaybackStatus::Playing && is_new {
                return true;
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// Alguns sites (ex.: YouTube Music) só mostram a fila com o painel dela aberto. Fila vazia com
/// música carregada numa fonte de site: abre o painel, como o celular faz, e espera a fila chegar.
async fn queue_snapshot(ctx: &McpContext) -> PlayerSnapshot {
    let snap = ctx.app.get_snapshot().await;
    let is_site = !matches!(snap.provider, ProviderId::OsMedia | ProviderId::Local);
    if !snap.queue.is_empty() || snap.track.is_none() || !is_site {
        return snap;
    }
    if ctx.cmd_tx.send(ClientCommand::QueueOpen).await.is_err() {
        return snap;
    }
    for _ in 0..10 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let next = ctx.app.get_snapshot().await;
        if !next.queue.is_empty() {
            return next;
        }
    }
    ctx.app.get_snapshot().await
}

async fn playback_control(ctx: &McpContext, args: &Map<String, Value>) -> Result<Value, String> {
    let action = req_str(args, "action")?;
    let snap = ctx.app.get_snapshot().await;
    let status = snap.playback.status;
    let is_active = matches!(status, PlaybackStatus::Playing | PlaybackStatus::Buffering);
    let duration = snap.track.as_ref().map(|t| t.duration_ms).unwrap_or(0);

    let command: Option<ClientCommand> = match action {
        "play" => (!is_active).then_some(ClientCommand::PlaybackToggle),
        "pause" => is_active.then_some(ClientCommand::PlaybackToggle),
        "toggle" => Some(ClientCommand::PlaybackToggle),
        "next" => Some(ClientCommand::PlaybackNext),
        "previous" => Some(ClientCommand::PlaybackPrev),
        "seek" => {
            let mut position_ms = opt_u64(args, "positionMs")?
                .ok_or_else(|| "positionMs is required for action=seek".to_string())?;
            if duration > 0 {
                position_ms = position_ms.min(duration);
            }
            Some(ClientCommand::PlaybackSeek { position_ms })
        }
        "set_volume" => {
            let value = opt_f64(args, "volume")?
                .ok_or_else(|| "volume is required for action=set_volume".to_string())?;
            if !(0.0..=1.0).contains(&value) {
                return Err("volume must be between 0.0 and 1.0".to_string());
            }
            Some(ClientCommand::PlaybackVolume { value })
        }
        "toggle_shuffle" => Some(ClientCommand::PlaybackShuffle),
        "cycle_repeat" => Some(ClientCommand::PlaybackRepeat),
        "toggle_like" => Some(ClientCommand::PlaybackLike),
        other => {
            return Err(format!(
                "Unknown action '{other}'. Valid: {}",
                PLAYBACK_ACTIONS.join(", ")
            ));
        }
    };

    let applied = command.is_some();
    if let Some(cmd) = command {
        send_command(ctx, cmd).await?;
        // Dá um instante para o provedor refletir a mudança antes de ler o estado.
        tokio::time::sleep(Duration::from_millis(COMMAND_SETTLE_MS)).await;
    }

    let fresh = ctx.app.get_snapshot().await;
    Ok(json!({
        "action": action,
        "applied": applied,
        "nowPlaying": now_playing_json(&fresh, false),
    }))
}

async fn listening_stats(ctx: &McpContext, args: &Map<String, Value>) -> Result<Value, String> {
    let days = match opt_u64(args, "days")? {
        Some(d) if d > 3650 => return Err("days must be between 0 and 3650".to_string()),
        Some(d) => Some(d as u32),
        None => None,
    };
    let provider = opt_str(args, "provider")?.map(str::to_string);
    let recent_limit = opt_u64(args, "recentLimit")?
        .unwrap_or(DEFAULT_RECENT_LIMIT)
        .min(MAX_RECENT_LIMIT) as usize;

    let db = ctx.telemetry.clone();
    let dashboard = tokio::task::spawn_blocking(move || db.get_dashboard(days, provider))
        .await
        .map_err(|e| format!("Failed to query listening stats: {e}"))??;

    let mut value = serde_json::to_value(&dashboard)
        .map_err(|e| format!("Failed to serialize listening stats: {e}"))?;

    if let Some(recent) = value.get_mut("recentPlays").and_then(Value::as_array_mut) {
        recent.truncate(recent_limit);
    }
    strip_keys(&mut value, &["coverUrl"]);

    Ok(json!({ "window": window_label(days), "stats": value }))
}

fn window_label(days: Option<u32>) -> String {
    match days {
        Some(0) => "today".to_string(),
        Some(d) => format!("last_{d}_days"),
        None => "all_time".to_string(),
    }
}

fn insight_days(args: &Map<String, Value>) -> Result<Option<u32>, String> {
    match opt_u64(args, "days")? {
        None => Ok(None),
        Some(d @ (0 | 7 | 30)) => Ok(Some(d as u32)),
        Some(_) => Err("days must be 0, 7 or 30".to_string()),
    }
}

fn insight_provider(args: &Map<String, Value>) -> Result<Option<String>, String> {
    match opt_str(args, "provider")? {
        Some(p) if !PROVIDER_IDS.contains(&p) => Err(format!(
            "Unknown provider '{p}'. Valid: {}",
            PROVIDER_IDS.join(", ")
        )),
        other => Ok(other.map(str::to_string)),
    }
}

async fn save_insight(ctx: &McpContext, args: &Map<String, Value>) -> Result<Value, String> {
    let text = req_str(args, "text")?.to_string();
    let days = insight_days(args)?.ok_or_else(|| "days is required".to_string())?;
    let provider = insight_provider(args)?;
    let db = ctx.telemetry.clone();
    let saved =
        tokio::task::spawn_blocking(move || db.save_insight(&text, days, provider.as_deref()))
            .await
            .map_err(|e| format!("Failed to save insight: {e}"))??;
    Ok(json!({ "saved": true, "id": saved.id, "shownIn": "Onda > Statistics" }))
}

async fn listening_insights(ctx: &McpContext, args: &Map<String, Value>) -> Result<Value, String> {
    let days = insight_days(args)?.unwrap_or(DEFAULT_INSIGHT_DAYS);
    let provider = insight_provider(args)?;

    let db = ctx.telemetry.clone();
    let query_provider = provider.clone();
    let dashboard =
        tokio::task::spawn_blocking(move || db.get_dashboard(Some(days), query_provider))
            .await
            .map_err(|e| format!("Failed to query listening insights: {e}"))??;
    Ok(insights_json(&dashboard, days, provider.as_deref()))
}

/// Percentual com uma casa decimal; `null` quando não há base de cálculo.
fn pct(part: u64, total: u64) -> Value {
    if total == 0 {
        return Value::Null;
    }
    json!((part as f64 * 1000.0 / total as f64).round() / 10.0)
}

fn minutes(ms: u64) -> u64 {
    (ms + 30_000) / 60_000
}

/// Resumo já calculado para a IA só interpretar (sem fazer contas nem inventar números).
fn insights_json(d: &TelemetryDashboard, days: u32, provider: Option<&str>) -> Value {
    const WEEKDAYS: [&str; 7] = [
        "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
    ];
    const DAY_PARTS: [(&str, usize); 4] = [
        ("night_00_06", 0),
        ("morning_06_12", 6),
        ("afternoon_12_18", 12),
        ("evening_18_24", 18),
    ];
    let total_ms = d.total_listened_ms;

    let quality = if d.total_plays < MIN_INSIGHT_PLAYS {
        "insufficient"
    } else if d.total_plays < GOOD_INSIGHT_PLAYS
        || (days > 0 && d.active_days < GOOD_INSIGHT_ACTIVE_DAYS)
    {
        "limited"
    } else {
        "good"
    };

    let versus_previous = match (
        d.prev_total_plays,
        d.prev_total_listened_ms,
        d.prev_skipped_plays,
    ) {
        (Some(plays), Some(ms), Some(skipped))
            if plays >= MIN_INSIGHT_PLAYS && d.total_plays > 0 && ms > 0 =>
        {
            let change = (total_ms as f64 - ms as f64) * 100.0 / ms as f64;
            json!({
                "previousMinutes": minutes(ms),
                "previousPlays": plays,
                "minutesChangePct": (change * 10.0).round() / 10.0,
                "previousSkipRatePct": pct(skipped, plays),
            })
        }
        _ => Value::Null,
    };

    let day_parts: Map<String, Value> = DAY_PARTS
        .iter()
        .map(|(name, start)| {
            let ms: u64 = d
                .by_hour
                .iter()
                .filter(|h| (*start..start + 6).contains(&(h.hour as usize)))
                .map(|h| h.total_listened_ms)
                .sum();
            (name.to_string(), pct(ms, total_ms))
        })
        .collect();
    let peak_hour = d
        .by_hour
        .iter()
        .filter(|h| h.total_listened_ms > 0)
        .max_by_key(|h| h.total_listened_ms)
        .map(|h| h.hour);
    let weekdays: Map<String, Value> = d
        .by_weekday
        .iter()
        .filter(|w| w.total_listened_ms > 0)
        .filter_map(|w| {
            WEEKDAYS
                .get(w.weekday as usize)
                .map(|name| (name.to_string(), pct(w.total_listened_ms, total_ms)))
        })
        .collect();

    let mut guidance = vec![
        "Write 3 to 5 short, specific insights in the user's language, most surprising first.",
        "Use only the numbers given here. Do not estimate, extrapolate or explain causes as facts.",
        "A play counts as completed after 30 seconds or 70% of the track, so a high completion rate does not mean full listens.",
        "Loyal artists may have as few as 2 plays; mention the play count.",
        "Discoveries are first appearances in Onda's local history, which may be recent; they are not necessarily new to the user.",
        "Likes are recorded per play and only by recent app versions, so a low count is not a sign of dislike.",
        "If you suggest new music, present it as your own suggestion, not as part of this data.",
        "After showing the analysis, save the same text with save_listening_insight (same days and provider) so it appears in Onda, unless the user asked you not to.",
    ];
    if quality != "good" {
        guidance.insert(
            0,
            "There is little data for this period: say so first and do not describe it as a habit or trend.",
        );
    }
    if versus_previous.is_null() {
        guidance.push("There is no reliable previous period: do not claim increases or decreases.");
    }

    json!({
        "window": window_label(Some(days)),
        "provider": provider.unwrap_or("all"),
        "dataQuality": {
            "level": quality,
            "plays": d.total_plays,
            "activeDays": d.active_days,
        },
        "totals": {
            "minutes": minutes(total_ms),
            "uniqueTracks": d.unique_tracks,
            "uniqueArtists": d.unique_artists,
            "currentStreakDays": d.current_streak_days,
            "completionRatePct": pct(d.completed_plays, d.total_plays),
            "skipRatePct": pct(d.skipped_plays, d.total_plays),
            "likedPlays": d.liked_plays,
            "shufflePct": pct(d.shuffle_plays, d.total_plays),
            "repeatTrackPct": pct(d.repeat_track_plays, d.total_plays),
        },
        "versusPreviousPeriod": versus_previous,
        "timeOfDayPct": day_parts,
        "peakHour": peak_hour,
        "weekdayPct": weekdays,
        "topArtists": d.top_artists.iter().take(5).map(|a| json!({
            "artist": a.artist,
            "plays": a.play_count,
            "minutes": minutes(a.total_listened_ms),
            "sharePct": pct(a.total_listened_ms, total_ms),
        })).collect::<Vec<_>>(),
        "topTracks": d.top_tracks.iter().take(5).map(|t| json!({
            "title": t.title,
            "artist": t.artist,
            "plays": t.play_count,
            "minutes": minutes(t.total_listened_ms),
        })).collect::<Vec<_>>(),
        "loyalArtists": d.loyal_artists.iter().map(|a| json!({
            "artist": a.artist,
            "plays": a.play_count,
            "completionRatePct": pct(a.completed_plays, a.play_count),
        })).collect::<Vec<_>>(),
        "mostSkippedTracks": d.most_skipped_tracks.iter().map(|t| json!({
            "title": t.title,
            "artist": t.artist,
            "skips": t.skip_count,
            "plays": t.play_count,
        })).collect::<Vec<_>>(),
        "discoveries": {
            "newTracks": d.new_tracks_count,
            "newArtists": d.new_artists_count,
        },
        "sources": d.by_provider.iter().map(|p| json!({
            "provider": p.provider,
            "sharePct": pct(p.total_listened_ms, total_ms),
        })).collect::<Vec<_>>(),
        "guidance": guidance,
    })
}

/// Remove chaves ruidosas (ex.: URLs de capa) para economizar tokens do modelo.
fn strip_keys(value: &mut Value, keys: &[&str]) {
    match value {
        Value::Object(map) => {
            for key in keys {
                map.remove(*key);
            }
            for child in map.values_mut() {
                strip_keys(child, keys);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_keys(item, keys);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Serialização do estado do player
// ---------------------------------------------------------------------------

fn provider_str(id: ProviderId) -> String {
    serde_json::to_value(id)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

/// O timer para dormir aceita até 24 horas.
const MAX_SLEEP_TIMER_MINUTES: u64 = 24 * 60;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Posição atual interpolada a partir do último sync do provedor.
fn interpolated_position_ms(
    status: PlaybackStatus,
    position_ms: u64,
    synced_at: u64,
    duration_ms: u64,
    now: u64,
) -> u64 {
    if status != PlaybackStatus::Playing {
        return position_ms;
    }
    let raw = position_ms.saturating_add(now.saturating_sub(synced_at));
    if duration_ms > 0 {
        raw.min(duration_ms)
    } else {
        raw
    }
}

fn sleep_timer_json(ends_at: Option<u64>, now: u64) -> Value {
    match ends_at {
        Some(end) if end > now => json!({ "endsAt": end, "remainingMs": end - now }),
        _ => Value::Null,
    }
}

fn now_playing_json(snap: &PlayerSnapshot, include_lyrics: bool) -> Value {
    let pb = &snap.playback;
    let duration = snap.track.as_ref().map(|t| t.duration_ms).unwrap_or(0);
    // Durante um anúncio a música está parada: a posição não avança.
    let position = if pb.ad.is_some() {
        pb.position_ms
    } else {
        interpolated_position_ms(pb.status, pb.position_ms, pb.synced_at, duration, now_ms())
    };

    let track = snap.track.as_ref().map(|t| {
        let mut obj = json!({
            "id": t.id,
            "title": t.title,
            "artist": t.artist,
            "album": t.album,
            "coverUrl": t.cover_url,
            "durationMs": t.duration_ms,
            "hasLyrics": t.lyrics.as_ref().map(|l| !l.is_empty()).unwrap_or(false),
        });
        if include_lyrics {
            obj["lyrics"] = serde_json::to_value(&t.lyrics).unwrap_or(Value::Null);
        }
        obj
    });

    json!({
        "provider": provider_str(snap.provider),
        "status": serde_json::to_value(pb.status).unwrap_or(Value::Null),
        "track": track,
        "positionMs": position,
        "volume": pb.volume,
        "muted": pb.muted,
        "shuffle": pb.shuffle,
        "repeat": serde_json::to_value(pb.repeat).unwrap_or(Value::Null),
        "liked": pb.liked,
        "ad": pb.ad.as_ref().map(|ad| json!({
            "positionMs": ad.position_ms,
            "durationMs": ad.duration_ms,
            "remainingMs": ad.duration_ms.saturating_sub(ad.position_ms),
            "skippable": ad.skippable,
            "skipInMs": ad.skip_in_ms,
            "index": ad.index,
            "count": ad.count,
        })),
        "activeScene": snap.scene.scene_id,
        "sleepTimer": sleep_timer_json(snap.sleep_timer_ends_at, now_ms()),
        "capabilities": {
            "canSeek": snap.capabilities.can_seek,
            "canChangeVolume": snap.capabilities.can_change_volume,
        },
    })
}

fn queue_json(snap: &PlayerSnapshot, limit: usize) -> Value {
    json!({
        "total": snap.queue.len(),
        "returned": snap.queue.len().min(limit),
        "items": snap.queue.iter().take(limit).map(|q| json!({
            "id": q.id,
            "title": q.title,
            "artist": q.artist,
            "durationMs": q.duration_ms,
            "isCurrent": q.is_current,
        })).collect::<Vec<_>>(),
    })
}

// ---------------------------------------------------------------------------
// Helpers de argumentos
// ---------------------------------------------------------------------------

fn req_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    opt_str(args, key)?.ok_or_else(|| format!("'{key}' is required"))
}

fn opt_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            Ok((!trimmed.is_empty()).then_some(trimmed))
        }
        Some(_) => Err(format!("'{key}' must be a string")),
    }
}

fn opt_bool(args: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("'{key}' must be a boolean")),
    }
}

fn opt_u64(args: &Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_u64()
            .or_else(|| {
                v.as_f64()
                    .filter(|f| *f >= 0.0 && f.fract() == 0.0)
                    .map(|f| f as u64)
            })
            .map(Some)
            .ok_or_else(|| format!("'{key}' must be a non-negative integer")),
    }
}

fn opt_f64(args: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_f64()
            .map(Some)
            .ok_or_else(|| format!("'{key}' must be a number")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{PlaybackState, RepeatMode, TrackMetadata};

    fn test_ctx() -> (McpContext, mpsc::Receiver<ClientCommand>) {
        let (tx, rx) = mpsc::channel(16);
        let ctx = McpContext {
            app: AppState::new("test-pairing-token".to_string()),
            cmd_tx: tx,
            telemetry: Arc::new(TelemetryDb::empty()),
        };
        (ctx, rx)
    }

    fn rpc(method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })
    }

    async fn call(ctx: &McpContext, name: &str, args: Value) -> Value {
        let resp = handle_message(
            ctx,
            rpc("tools/call", json!({ "name": name, "arguments": args })),
        )
        .await
        .expect("response");
        resp["result"].clone()
    }

    #[test]
    fn origin_rules() {
        assert!(is_origin_allowed(None));
        assert!(is_origin_allowed(Some("http://localhost:3000")));
        assert!(is_origin_allowed(Some("http://127.0.0.1:48721")));
        assert!(is_origin_allowed(Some("http://[::1]:8080")));
        assert!(!is_origin_allowed(Some("https://evil.example")));
        assert!(!is_origin_allowed(Some("http://localhost.evil.example")));
        assert!(!is_origin_allowed(Some("null")));
    }

    #[test]
    fn token_verification() {
        let _guard = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        configure(false, "secret-token");
        assert!(!verify_token("secret-token"), "disabled server must reject everything");
        configure(true, "secret-token");
        assert!(verify_token("secret-token"));
        assert!(!verify_token("secret-tokeN"));
        assert!(!verify_token("secret"));
        assert!(!verify_token(""));
        configure(true, "");
        assert!(!verify_token(""), "empty configured token must never authenticate");
        configure(false, "");
    }

    #[test]
    fn position_interpolation() {
        let p = interpolated_position_ms(PlaybackStatus::Playing, 1_000, 10_000, 180_000, 12_500);
        assert_eq!(p, 3_500);
        let capped = interpolated_position_ms(PlaybackStatus::Playing, 179_000, 10_000, 180_000, 20_000);
        assert_eq!(capped, 180_000);
        let paused = interpolated_position_ms(PlaybackStatus::Paused, 5_000, 10_000, 180_000, 99_000);
        assert_eq!(paused, 5_000);
    }

    #[tokio::test]
    async fn initialize_negotiates_protocol_version() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(
            &ctx,
            rpc("initialize", json!({ "protocolVersion": "2024-11-05" })),
        )
        .await
        .unwrap();
        assert_eq!(resp["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(resp["result"]["serverInfo"]["name"], "onda");
        assert!(resp["result"]["capabilities"]["tools"].is_object());

        let resp = handle_message(
            &ctx,
            rpc("initialize", json!({ "protocolVersion": "1999-01-01" })),
        )
        .await
        .unwrap();
        assert_eq!(resp["result"]["protocolVersion"], LATEST_PROTOCOL_VERSION);
    }

    #[tokio::test]
    async fn notifications_get_no_response() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(
            &ctx,
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        )
        .await;
        assert!(resp.is_none());
    }

    #[tokio::test]
    async fn unknown_method_and_invalid_request() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(&ctx, rpc("nope/nothing", Value::Null)).await.unwrap();
        assert_eq!(resp["error"]["code"], -32601);

        let resp = handle_message(&ctx, json!("not an object")).await.unwrap();
        assert_eq!(resp["error"]["code"], -32600);
        assert_eq!(resp["id"], Value::Null);

        let resp = handle_message(&ctx, json!([])).await.unwrap();
        assert_eq!(resp["error"]["code"], -32600);
    }

    #[tokio::test]
    async fn batch_returns_only_request_responses() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(
            &ctx,
            json!([
                { "jsonrpc": "2.0", "method": "notifications/initialized" },
                { "jsonrpc": "2.0", "id": 7, "method": "ping" }
            ]),
        )
        .await
        .unwrap();
        let arr = resp.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["id"], 7);
    }

    #[tokio::test]
    async fn tools_list_exposes_expected_tools_with_schemas() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(&ctx, rpc("tools/list", Value::Null)).await.unwrap();
        let tools = resp["result"]["tools"].as_array().unwrap();
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        for expected in [
            "get_now_playing",
            "get_queue",
            "playback_control",
            "set_sleep_timer",
            "list_providers",
            "select_provider",
            "search_tracks",
            "play_track",
            "list_scenes",
            "select_scene",
            "get_listening_stats",
            "get_listening_insights",
            "save_listening_insight",
        ] {
            assert!(names.contains(&expected), "missing tool {expected}");
        }
        for t in tools {
            assert_eq!(t["inputSchema"]["type"], "object");
            assert!(t["description"].as_str().unwrap().len() > 10);
        }
        assert!(
            !names
                .iter()
                .any(|n| n.contains("clear") || n.contains("export") || n.contains("delete")),
            "destructive tools must not be exposed"
        );
        let control = tools.iter().find(|t| t["name"] == "playback_control").unwrap();
        let actions = control["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        assert!(actions.iter().any(|a| a == "seek"));
        assert_eq!(actions.len(), PLAYBACK_ACTIONS.len());
    }

    #[tokio::test]
    async fn search_then_play_reports_the_result() {
        let (ctx, _rx) = test_ctx();
        let seen = crate::providers::catalog::testing::connect_fake(&ctx.app.catalog);

        let found = call(&ctx, "search_tracks", json!({ "query": "daft punk", "limit": 99 })).await;
        assert_eq!(found["isError"], false);
        let found = &found["structuredContent"];
        assert_eq!(found["provider"], "youtube-music");
        assert_eq!(found["tracks"][0]["id"], "abc123");
        assert!(found["tracks"][0].get("coverUrl").is_none());

        {
            let mut snap = ctx.app.snapshot.write().await;
            snap.track = Some(TrackMetadata { title: "One More Time".into(), ..Default::default() });
            snap.playback.status = PlaybackStatus::Playing;
            snap.playback.position_ms = 0;
        }
        let args = json!({ "id": "abc123", "provider": "youtube-music" });
        let played = call(&ctx, "play_track", args).await;
        assert_eq!(played["structuredContent"]["started"], true);
        assert_eq!(played["structuredContent"]["nowPlaying"]["title"], "One More Time");
        assert_eq!(seen.lock().unwrap().len(), 2);

        // Resultado de uma fonte que não é mais a ativa.
        let stale = call(&ctx, "play_track", json!({ "id": "x", "provider": "spotify" })).await;
        assert_eq!(stale["isError"], true);
        for bad in [json!({}), json!({ "query": " " })] {
            assert_eq!(call(&ctx, "search_tracks", bad).await["isError"], true);
        }
    }

    #[tokio::test]
    async fn unknown_tool_is_invalid_params() {
        let (ctx, _rx) = test_ctx();
        let resp = handle_message(
            &ctx,
            rpc("tools/call", json!({ "name": "format_disk", "arguments": {} })),
        )
        .await
        .unwrap();
        assert_eq!(resp["error"]["code"], -32602);
    }

    #[tokio::test]
    async fn get_now_playing_reflects_snapshot() {
        let (ctx, _rx) = test_ctx();
        ctx.app
            .update_track(Some(TrackMetadata {
                id: "t1".into(),
                title: "Song".into(),
                artist: "Artist".into(),
                album: Some("Album".into()),
                cover_url: None,
                duration_ms: 200_000,
                palette: Default::default(),
                lyrics: None,
            }))
            .await;
        ctx.app
            .update_playback(PlaybackState {
                status: PlaybackStatus::Paused,
                position_ms: 42_000,
                shuffle: true,
                repeat: RepeatMode::Context,
                ..Default::default()
            })
            .await;

        let result = call(&ctx, "get_now_playing", json!({})).await;
        assert_eq!(result["isError"], false);
        let s = &result["structuredContent"];
        assert_eq!(s["track"]["title"], "Song");
        assert_eq!(s["track"]["artist"], "Artist");
        assert_eq!(s["status"], "paused");
        assert_eq!(s["positionMs"], 42_000);
        assert_eq!(s["shuffle"], true);
        assert_eq!(s["repeat"], "context");
        assert!(result["content"][0]["text"].as_str().unwrap().contains("Song"));
    }

    #[tokio::test]
    async fn playback_control_sends_commands() {
        let (ctx, mut rx) = test_ctx();

        let r = call(&ctx, "playback_control", json!({ "action": "next" })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::PlaybackNext);

        let r = call(&ctx, "playback_control", json!({ "action": "set_volume", "volume": 0.5 })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(
            rx.recv().await.unwrap(),
            ClientCommand::PlaybackVolume { value: 0.5 }
        );

        let r = call(&ctx, "playback_control", json!({ "action": "seek", "positionMs": 12345 })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(
            rx.recv().await.unwrap(),
            ClientCommand::PlaybackSeek { position_ms: 12345 }
        );
    }

    #[tokio::test]
    async fn set_sleep_timer_sends_the_command() {
        let (ctx, mut rx) = test_ctx();
        let r = call(&ctx, "set_sleep_timer", json!({ "minutes": 30 })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(r["structuredContent"]["active"], true);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::SleepTimerSet { minutes: 30 });

        let r = call(&ctx, "set_sleep_timer", json!({ "minutes": 0 })).await;
        assert_eq!(r["structuredContent"]["active"], false);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::SleepTimerSet { minutes: 0 });

        let r = call(&ctx, "set_sleep_timer", json!({ "minutes": 5000 })).await;
        assert_eq!(r["isError"], true);
        let r = call(&ctx, "set_sleep_timer", json!({})).await;
        assert_eq!(r["isError"], true);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn sleep_timer_is_reported_only_while_running() {
        assert_eq!(sleep_timer_json(None, 1_000), Value::Null);
        assert_eq!(sleep_timer_json(Some(900), 1_000), Value::Null);
        assert_eq!(sleep_timer_json(Some(61_000), 1_000)["remainingMs"], 60_000);
    }

    #[tokio::test]
    async fn play_and_pause_are_idempotent() {
        let (ctx, mut rx) = test_ctx();
        // Estado inicial: Stopped => "pause" não deve enviar nada.
        let r = call(&ctx, "playback_control", json!({ "action": "pause" })).await;
        assert_eq!(r["structuredContent"]["applied"], false);
        assert!(rx.try_recv().is_err());

        // "play" a partir de Stopped alterna.
        let r = call(&ctx, "playback_control", json!({ "action": "play" })).await;
        assert_eq!(r["structuredContent"]["applied"], true);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::PlaybackToggle);

        // Com o player tocando, "play" é no-op e "pause" alterna.
        ctx.app
            .update_playback(PlaybackState {
                status: PlaybackStatus::Playing,
                ..Default::default()
            })
            .await;
        let r = call(&ctx, "playback_control", json!({ "action": "play" })).await;
        assert_eq!(r["structuredContent"]["applied"], false);
        let r = call(&ctx, "playback_control", json!({ "action": "pause" })).await;
        assert_eq!(r["structuredContent"]["applied"], true);
        assert_eq!(rx.recv().await.unwrap(), ClientCommand::PlaybackToggle);
    }

    #[tokio::test]
    async fn playback_control_validates_arguments() {
        let (ctx, mut rx) = test_ctx();
        for args in [
            json!({ "action": "set_volume" }),
            json!({ "action": "set_volume", "volume": 1.5 }),
            json!({ "action": "set_volume", "volume": "loud" }),
            json!({ "action": "seek" }),
            json!({ "action": "seek", "positionMs": -5 }),
            json!({ "action": "explode" }),
            json!({}),
        ] {
            let r = call(&ctx, "playback_control", args.clone()).await;
            assert_eq!(r["isError"], true, "expected error for {args}");
        }
        assert!(rx.try_recv().is_err(), "invalid calls must not send commands");
    }

    #[tokio::test]
    async fn seek_is_clamped_to_track_duration() {
        let (ctx, mut rx) = test_ctx();
        ctx.app
            .update_track(Some(TrackMetadata {
                id: "t".into(),
                title: "T".into(),
                artist: "A".into(),
                album: None,
                cover_url: None,
                duration_ms: 60_000,
                palette: Default::default(),
                lyrics: None,
            }))
            .await;
        let r = call(&ctx, "playback_control", json!({ "action": "seek", "positionMs": 999_999 })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(
            rx.recv().await.unwrap(),
            ClientCommand::PlaybackSeek { position_ms: 60_000 }
        );
    }

    #[tokio::test]
    async fn scenes_listing_and_selection() {
        let (ctx, mut rx) = test_ctx();
        let r = call(&ctx, "list_scenes", json!({})).await;
        let scenes = r["structuredContent"]["scenes"].as_array().unwrap();
        assert!(!scenes.is_empty());
        let first_id = scenes[0]["id"].as_str().unwrap().to_string();

        let r = call(&ctx, "select_scene", json!({ "sceneId": first_id })).await;
        assert_eq!(r["isError"], false);
        assert_eq!(
            rx.recv().await.unwrap(),
            ClientCommand::SceneSelect { scene_id: first_id }
        );

        let r = call(&ctx, "select_scene", json!({ "sceneId": "does-not-exist" })).await;
        assert_eq!(r["isError"], true);
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn select_provider_rejects_unknown_ids() {
        let (ctx, mut rx) = test_ctx();
        let r = call(&ctx, "select_provider", json!({ "provider": "napster" })).await;
        assert_eq!(r["isError"], true);
        assert!(rx.try_recv().is_err());
    }

    /// Fila vazia numa fonte de site: abre o painel de fila e devolve a fila que chegar.
    #[tokio::test]
    async fn empty_queue_opens_the_queue_panel() {
        use crate::protocol::{ColorPalette, QueueItem, TrackMetadata};
        let (ctx, mut rx) = test_ctx();
        // Sem música: não abre nada.
        let r = call(&ctx, "get_queue", json!({})).await;
        assert_eq!(r["structuredContent"]["total"], 0);
        assert!(rx.try_recv().is_err());

        ctx.app.update_capabilities(ProviderId::YoutubeMusic, Default::default()).await;
        ctx.app
            .update_track(Some(TrackMetadata {
                id: "t".into(),
                title: "Song".into(),
                artist: "A".into(),
                album: None,
                cover_url: None,
                duration_ms: 1000,
                palette: ColorPalette::default(),
                lyrics: None,
            }))
            .await;
        let app = ctx.app.clone();
        let site = tokio::spawn(async move {
            assert_eq!(rx.recv().await.unwrap(), ClientCommand::QueueOpen);
            app.update_queue(vec![QueueItem {
                id: "q".into(),
                title: "Next".into(),
                artist: "B".into(),
                cover_url: None,
                duration_ms: None,
                is_current: false,
            }])
            .await;
        });
        let r = call(&ctx, "get_queue", json!({})).await;
        site.await.unwrap();
        assert_eq!(r["structuredContent"]["total"], 1);
        assert_eq!(r["structuredContent"]["items"][0]["title"], "Next");
    }

    #[tokio::test]
    async fn get_queue_respects_limit() {
        use crate::protocol::QueueItem;
        let (ctx, _rx) = test_ctx();
        let items = (0..10)
            .map(|i| QueueItem {
                id: format!("q{i}"),
                title: format!("Song {i}"),
                artist: "A".into(),
                cover_url: None,
                duration_ms: Some(1000),
                is_current: i == 0,
            })
            .collect();
        ctx.app.update_queue(items).await;
        let r = call(&ctx, "get_queue", json!({ "limit": 3 })).await;
        let s = &r["structuredContent"];
        assert_eq!(s["total"], 10);
        assert_eq!(s["returned"], 3);
        assert_eq!(s["items"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn stats_report_error_when_db_is_not_ready() {
        let (ctx, _rx) = test_ctx();
        let r = call(&ctx, "get_listening_stats", json!({ "days": 7 })).await;
        assert_eq!(r["isError"], true);
        let r = call(&ctx, "get_listening_stats", json!({ "days": 99999 })).await;
        assert_eq!(r["isError"], true);
    }

    #[tokio::test]
    async fn stats_return_compact_dashboard() {
        let dir = std::env::temp_dir().join(format!("onda-mcp-test-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = TelemetryDb::open_path(dir.join("telemetry.db")).expect("open telemetry db");
        let (tx, _rx) = mpsc::channel(4);
        let ctx = McpContext {
            app: AppState::new("t".into()),
            cmd_tx: tx,
            telemetry: Arc::new(db),
        };
        let r = call(&ctx, "get_listening_stats", json!({ "days": 30, "recentLimit": 5 })).await;
        assert_eq!(r["isError"], false, "{r}");
        let s = &r["structuredContent"];
        assert_eq!(s["window"], "last_30_days");
        assert_eq!(s["stats"]["totalPlays"], 0);
        assert!(s["stats"]["recentPlays"].as_array().unwrap().len() <= 5);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn insights_validate_arguments_and_handle_empty_history() {
        let (tx, _rx) = mpsc::channel(4);
        let ctx = McpContext {
            app: AppState::new("t".into()),
            cmd_tx: tx,
            telemetry: Arc::new(TelemetryDb::open_path(":memory:".into()).unwrap()),
        };
        for bad in [json!({ "days": 14 }), json!({ "provider": "napster" })] {
            let r = call(&ctx, "get_listening_insights", bad).await;
            assert_eq!(r["isError"], true, "{r}");
        }
        let r = call(&ctx, "get_listening_insights", json!({})).await;
        assert_eq!(r["isError"], false, "{r}");
        let s = &r["structuredContent"];
        assert_eq!(s["window"], "last_7_days");
        assert_eq!(s["dataQuality"]["level"], "insufficient");
        assert!(s["totals"]["skipRatePct"].is_null());
        assert!(s["versusPreviousPeriod"].is_null());
        assert!(s["peakHour"].is_null());
    }

    #[tokio::test]
    async fn save_insight_validates_stores_and_notifies() {
        let (tx, _rx) = mpsc::channel(4);
        let db = Arc::new(TelemetryDb::open_path(":memory:".into()).unwrap());
        let ctx = McpContext {
            app: AppState::new("t".into()),
            cmd_tx: tx,
            telemetry: db.clone(),
        };
        for bad in [
            json!({ "days": 7 }),
            json!({ "text": "x" }),
            json!({ "text": "x", "days": 5 }),
            json!({ "text": "x", "days": 7, "provider": "napster" }),
            json!({ "text": "  ", "days": 7 }),
        ] {
            let r = call(&ctx, "save_listening_insight", bad).await;
            assert_eq!(r["isError"], true, "{r}");
        }
        assert!(db.list_insights().unwrap().is_empty());

        let args = json!({ "text": "- Madrugada: 64%", "days": 7, "provider": "youtube-music" });
        let r = call(&ctx, "save_listening_insight", args).await;
        assert_eq!(r["isError"], false, "{r}");
        let saved = db.list_insights().unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].text, "- Madrugada: 64%");
        assert_eq!(saved[0].provider.as_deref(), Some("youtube-music"));
        tokio::time::timeout(Duration::from_secs(1), db.insights_changed.notified())
            .await
            .expect("UI must be notified");
    }

    #[test]
    fn insights_compute_shares_and_previous_period() {
        let db = TelemetryDb::open_path(":memory:".into()).unwrap();
        let mut d = db.get_dashboard(Some(7), None).unwrap();
        d.total_plays = 100;
        d.completed_plays = 80;
        d.skipped_plays = 15;
        d.active_days = 6;
        d.total_listened_ms = 6_000_000;
        d.by_hour[5].total_listened_ms = 1_000_000;
        d.by_hour[18].total_listened_ms = 2_000_000;
        d.by_hour[23].total_listened_ms = 3_000_000;
        d.by_weekday[0].total_listened_ms = 6_000_000;
        d.prev_total_plays = Some(40);
        d.prev_skipped_plays = Some(10);
        d.prev_total_listened_ms = Some(8_000_000);

        let v = insights_json(&d, 7, None);
        assert_eq!(v["dataQuality"]["level"], "good");
        assert_eq!(v["totals"]["minutes"], 100);
        assert_eq!(v["totals"]["skipRatePct"], 15.0);
        assert_eq!(v["timeOfDayPct"]["night_00_06"], 16.7);
        assert_eq!(v["timeOfDayPct"]["evening_18_24"], 83.3);
        assert_eq!(v["peakHour"], 23);
        assert_eq!(v["weekdayPct"], json!({ "sunday": 100.0 }));
        assert_eq!(v["versusPreviousPeriod"]["minutesChangePct"], -25.0);
        assert_eq!(v["versusPreviousPeriod"]["previousSkipRatePct"], 25.0);

        // Poucos dias ativos ou período anterior pequeno demais não sustentam tendência.
        d.active_days = 2;
        d.prev_total_plays = Some(5);
        let v = insights_json(&d, 7, None);
        assert_eq!(v["dataQuality"]["level"], "limited");
        assert!(v["versusPreviousPeriod"].is_null());
    }

    #[test]
    fn strip_keys_removes_nested_values() {
        let mut v = json!({ "a": { "coverUrl": "x", "keep": 1 }, "b": [{ "coverUrl": "y", "n": 2 }] });
        strip_keys(&mut v, &["coverUrl"]);
        assert_eq!(v, json!({ "a": { "keep": 1 }, "b": [{ "n": 2 }] }));
    }
}
