//! `onda --mcp`: o mesmo servidor MCP, por stdio.
//!
//! Muitos assistentes só sabem abrir um programa e conversar pela entrada e saída dele. Neste
//! modo o Onda não abre janela: lê uma mensagem JSON-RPC por linha, repassa ao servidor HTTP do
//! app que já está aberto (`/mcp`, com o token salvo nas configurações) e devolve a resposta.
//! Se o app estiver fechado, ele é aberto e o pedido é refeito quando o servidor responder.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// Igual ao `identifier` do tauri.conf.json: nome da pasta de configurações.
const IDENTIFIER: &str = "app.playonda";
const DEFAULT_PORT: u16 = 48721;
/// Gravado pelo app ao abrir o servidor, porque a porta muda se a 48721 estiver ocupada.
pub const PORT_FILE: &str = "server.json";
const START_TIMEOUT: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);

/// Indica se o programa foi aberto como servidor MCP por stdio.
pub fn requested() -> bool {
    std::env::args().skip(1).any(|arg| arg == "--mcp")
}

/// Roda até o assistente fechar a entrada.
pub fn run() {
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("onda --mcp: failed to start: {err}");
            return;
        }
    };
    runtime.block_on(serve());
}

/// Mesma pasta que o Tauri usa em `app_config_dir()`.
fn config_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Library/Application Support"));
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")));
    base.map(|dir| dir.join(IDENTIFIER))
}

/// Chamado pelo app quando o servidor HTTP começa a escutar.
pub fn write_port_file(dir: &Path, port: u16) {
    let _ = std::fs::create_dir_all(dir);
    if let Err(err) = std::fs::write(dir.join(PORT_FILE), json!({ "port": port }).to_string()) {
        tracing::warn!("Failed to save the server port for onda --mcp: {err}");
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn read_port(dir: &Path) -> u16 {
    read_json(&dir.join(PORT_FILE))
        .and_then(|v| v.get("port")?.as_u64())
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port != 0)
        .unwrap_or(DEFAULT_PORT)
}

fn read_token(dir: &Path) -> String {
    read_json(&dir.join("settings.json"))
        .and_then(|v| Some(v.get("integrations")?.get("mcpToken")?.as_str()?.to_string()))
        .unwrap_or_default()
}

#[derive(Debug, PartialEq)]
enum ProxyError {
    /// Nada escutando: o app está fechado.
    Unreachable,
    Failed(String),
}

impl ProxyError {
    fn message(&self) -> String {
        match self {
            Self::Unreachable => "Onda is not running and could not be opened. Open Onda and try again.".to_string(),
            Self::Failed(message) => message.clone(),
        }
    }
}

async fn serve() {
    let client = match reqwest::Client::builder().no_proxy().timeout(REQUEST_TIMEOUT).build() {
        Ok(client) => client,
        Err(err) => {
            eprintln!("onda --mcp: {err}");
            return;
        }
    };
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut stdout = tokio::io::stdout();
    let mut tried_to_start = false;

    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(line) {
            Ok(message) => forward(&client, &message, &mut tried_to_start).await,
            Err(_) => Some(json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": "Parse error" },
            })),
        };
        if let Some(reply) = reply {
            let mut out = reply.to_string();
            out.push('\n');
            if stdout.write_all(out.as_bytes()).await.is_err() || stdout.flush().await.is_err() {
                break;
            }
        }
    }
}

async fn forward(client: &reqwest::Client, message: &Value, tried_to_start: &mut bool) -> Option<Value> {
    let mut result = post(client, message).await;
    if result == Err(ProxyError::Unreachable) && !*tried_to_start {
        *tried_to_start = true;
        if start_app() {
            // O pedido não chegou ao app, então refazê-lo não executa nada duas vezes.
            let deadline = Instant::now() + START_TIMEOUT;
            while result == Err(ProxyError::Unreachable) && Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(500)).await;
                result = post(client, message).await;
            }
        }
    }
    match result {
        Ok(reply) => reply,
        // Notificações (sem id) não recebem resposta, nem de erro.
        Err(err) => message.get("id").map(|id| error_reply(id.clone(), &err.message())),
    }
}

fn error_reply(id: Value, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32000, "message": message },
    })
}

async fn post(client: &reqwest::Client, message: &Value) -> Result<Option<Value>, ProxyError> {
    let dir = config_dir();
    let port = dir.as_deref().map(read_port).unwrap_or(DEFAULT_PORT);
    let token = dir.as_deref().map(read_token).unwrap_or_default();
    let response = client
        .post(format!("http://127.0.0.1:{port}/mcp"))
        .bearer_auth(token)
        .json(message)
        .send()
        .await
        .map_err(|err| {
            if err.is_connect() {
                ProxyError::Unreachable
            } else {
                ProxyError::Failed(format!("Onda did not answer: {err}"))
            }
        })?;
    reply_from(response.status().as_u16(), response.text().await.unwrap_or_default())
}

/// Traduz a resposta HTTP do `/mcp` para o que vai ao stdout.
fn reply_from(status: u16, body: String) -> Result<Option<Value>, ProxyError> {
    if status == 202 || (200..300).contains(&status) && body.trim().is_empty() {
        return Ok(None);
    }
    let parsed: Option<Value> = serde_json::from_str(&body).ok();
    if (200..300).contains(&status) {
        return parsed
            .map(Some)
            .ok_or_else(|| ProxyError::Failed("Onda sent an invalid response.".to_string()));
    }
    let server_message = parsed
        .as_ref()
        .and_then(|v| v.get("error")?.as_str())
        .map(str::to_string);
    Err(ProxyError::Failed(match status {
        401 => "Onda rejected the MCP token saved in its settings. Turn the MCP server off and on again in Onda Settings > AI assistants.".to_string(),
        _ => server_message.unwrap_or_else(|| format!("Onda answered with HTTP {status}.")),
    }))
}

/// Abre o app normal, sem herdar a entrada e a saída: elas são do protocolo.
fn start_app() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let mut command = std::process::Command::new(exe);
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    match command.spawn() {
        Ok(_) => true,
        Err(err) => {
            eprintln!("onda --mcp: failed to open Onda: {err}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("onda-mcp-stdio-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn port_and_token_come_from_the_app_files() {
        let dir = temp_dir("files");
        assert_eq!(read_port(&dir), DEFAULT_PORT);
        assert_eq!(read_token(&dir), "");

        write_port_file(&dir, 50123);
        std::fs::write(dir.join("settings.json"), r#"{"integrations":{"mcpEnabled":true,"mcpToken":"abc"}}"#).unwrap();
        assert_eq!(read_port(&dir), 50123);
        assert_eq!(read_token(&dir), "abc");

        std::fs::write(dir.join(PORT_FILE), "{broken").unwrap();
        assert_eq!(read_port(&dir), DEFAULT_PORT);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn http_answers_become_stdio_replies() {
        assert_eq!(reply_from(202, String::new()), Ok(None));
        assert_eq!(
            reply_from(200, r#"{"jsonrpc":"2.0","id":1,"result":{}}"#.into()),
            Ok(Some(json!({"jsonrpc":"2.0","id":1,"result":{}})))
        );
        let disabled = reply_from(403, r#"{"error":"MCP server is disabled."}"#.into());
        assert_eq!(disabled, Err(ProxyError::Failed("MCP server is disabled.".into())));
        assert!(matches!(reply_from(401, String::new()), Err(ProxyError::Failed(m)) if m.contains("token")));
        assert!(reply_from(200, "not json".into()).is_err());
    }

    #[test]
    fn errors_answer_requests_but_not_notifications() {
        let reply = error_reply(json!(7), "boom");
        assert_eq!(reply["id"], 7);
        assert_eq!(reply["error"]["message"], "boom");
    }
}
