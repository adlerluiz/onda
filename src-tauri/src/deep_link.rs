//! Links `onda://` vindos do navegador ou de outros apps.
//!
//! `onda://plugins/install?url=https://site/meu-plugin/manifest.json` pede para instalar um plugin.
//! Nada é instalado aqui: o link só é guardado e a janela principal mostra o plugin e pede
//! confirmação (veja `plugins::fetch_plugin_from_url`).

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Url};

pub const SCHEME: &str = "onda";
/// Avisa a janela principal que há links esperando em `take_pending_deep_links`.
pub const EVENT: &str = "deep-link-pending";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum DeepLink {
    #[serde(rename_all = "camelCase")]
    PluginInstall { manifest_url: String },
}

/// Guardados até a interface buscar, porque o link pode chegar antes dela carregar.
static PENDING: Mutex<Vec<DeepLink>> = Mutex::new(Vec::new());

/// Só https, com host e sem usuário/senha embutidos.
pub fn check_https_url(raw: &str) -> Result<Url, String> {
    let url: Url = raw
        .trim()
        .parse()
        .map_err(|_| "O endereço do plugin não é válido".to_string())?;
    if url.scheme() != "https" {
        return Err("O plugin precisa vir de um endereço https".to_string());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("O endereço do plugin não tem site".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("O endereço do plugin não pode ter usuário ou senha".to_string());
    }
    Ok(url)
}

pub fn parse(raw: &str) -> Result<DeepLink, String> {
    let url: Url = raw.parse().map_err(|_| format!("Link inválido: {raw}"))?;
    if url.scheme() != SCHEME {
        return Err(format!("Link não é {SCHEME}://"));
    }
    let route = format!(
        "{}{}",
        url.host_str().unwrap_or_default(),
        url.path().trim_end_matches('/')
    );
    match route.as_str() {
        "plugins/install" => {
            let target = url
                .query_pairs()
                .find(|(key, _)| key == "url")
                .map(|(_, value)| value.into_owned())
                .ok_or_else(|| "Falta o parâmetro url do plugin".to_string())?;
            let manifest_url = check_https_url(&target)?;
            Ok(DeepLink::PluginInstall {
                manifest_url: manifest_url.to_string(),
            })
        }
        _ => Err(format!("Link {SCHEME}:// desconhecido: {route}")),
    }
}

/// Recebe links (abertura do app ou já aberto), guarda os válidos e chama a janela principal.
pub fn handle(app: &AppHandle, urls: impl IntoIterator<Item = String>) {
    let mut any = false;
    for raw in urls {
        match parse(&raw) {
            Ok(link) => {
                PENDING.lock().unwrap_or_else(|e| e.into_inner()).push(link);
                any = true;
            }
            Err(err) => tracing::warn!("Ignoring deep link: {err}"),
        }
    }
    if !any {
        return;
    }
    if let Some(mini) = app.get_webview_window("miniplayer") {
        let _ = mini.close();
    }
    if let Some(win) = app.get_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
    let _ = app.emit_to("main", EVENT, ());
}

#[tauri::command]
pub fn take_pending_deep_links() -> Vec<DeepLink> {
    std::mem::take(&mut *PENDING.lock().unwrap_or_else(|e| e.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_link_carries_the_manifest_url() {
        let link = parse(
            "onda://plugins/install?url=https%3A%2F%2Fexample.com%2Fhud%2Fmanifest.json",
        )
        .unwrap();
        assert_eq!(
            link,
            DeepLink::PluginInstall {
                manifest_url: "https://example.com/hud/manifest.json".into()
            }
        );
        // Barra no fim e url sem codificar também valem.
        assert!(parse("onda://plugins/install/?url=https://example.com/m.json").is_ok());
    }

    #[test]
    fn unsafe_or_unknown_links_are_refused() {
        for bad in [
            "onda://plugins/install",
            "onda://plugins/install?url=http://example.com/m.json",
            "onda://plugins/install?url=file:///C:/x/manifest.json",
            "onda://plugins/install?url=javascript:alert(1)",
            "onda://plugins/install?url=https://user:pw@example.com/m.json",
            "onda://plugins/remove?url=https://example.com/m.json",
            "https://example.com/plugins/install?url=https://example.com/m.json",
            "não é link",
        ] {
            assert!(parse(bad).is_err(), "{bad} deveria ser recusado");
        }
    }
}
