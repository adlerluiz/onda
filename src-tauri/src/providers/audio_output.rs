//! Saída de som dos provedores: a música toca dentro da página do site, então é ela que precisa
//! trocar de dispositivo. Só no Windows; WebKit (macOS e Linux) não oferece essa escolha.

use std::sync::RwLock;

use tauri::{AppHandle, Webview};

static SELECTED: RwLock<Option<String>> = RwLock::new(None);

/// Precisa rodar antes dos scripts do site.
pub const INIT_SCRIPT: &str = if cfg!(target_os = "windows") {
    include_str!("audio_output.js")
} else {
    ""
};

fn selection_script(device: Option<&str>) -> String {
    let device = serde_json::to_string(&device).unwrap_or_else(|_| "null".to_string());
    format!("window.__ONDA_AUDIO_OUTPUT__?.set({device});")
}

/// Guarda a saída escolhida (`None` = padrão do sistema) e aplica nas páginas abertas.
pub fn select(app: &AppHandle, device: Option<String>) {
    let device = device.filter(|name| !name.trim().is_empty());
    *SELECTED.write().unwrap_or_else(|e| e.into_inner()) = device;
    super::webview::for_each_open(app, apply);
}

/// Cada página nova começa na saída padrão; chamar a cada carregamento.
pub fn apply(webview: &Webview) {
    if !cfg!(target_os = "windows") {
        return;
    }
    let script = selection_script(
        SELECTED
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref(),
    );
    if let Err(err) = webview.eval(script) {
        tracing::warn!("Failed to set the provider audio output: {err}");
    }
}

/// Libera somente a escolha de alto-falante. O caminho usual dos navegadores exigiria dar acesso
/// ao microfone para os sites.
#[cfg(target_os = "windows")]
pub fn allow_speaker_selection(webview: &Webview) {
    use webview2_com::{CallDevToolsProtocolMethodCompletedHandler, CoTaskMemPWSTR};

    let result = webview.with_webview(|platform| {
        let method = CoTaskMemPWSTR::from("Browser.setPermission");
        let params = CoTaskMemPWSTR::from(
            r#"{"permission":{"name":"speaker-selection"},"setting":"granted"}"#,
        );
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|result, _| {
            if let Err(err) = result {
                tracing::warn!("Speaker selection not allowed by the webview: {err}");
            }
            Ok(())
        }));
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
            tracing::warn!("Failed to request speaker selection: {err}");
        }
    });
    if let Err(err) = result {
        tracing::warn!("Failed to reach the provider webview: {err}");
    }
}

#[cfg(not(target_os = "windows"))]
pub fn allow_speaker_selection(_webview: &Webview) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_names_are_escaped() {
        assert_eq!(
            selection_script(Some(r#"Fone "A" (B)"#)),
            r#"window.__ONDA_AUDIO_OUTPUT__?.set("Fone \"A\" (B)");"#
        );
        assert_eq!(selection_script(None), "window.__ONDA_AUDIO_OUTPUT__?.set(null);");
    }
}
