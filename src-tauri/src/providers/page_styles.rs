//! Estilos que plugins colocam nas páginas das fontes (ex.: fundo rosa no YouTube Music).
//!
//! Só CSS: a página roda com a conta do usuário logada, e um script de plugin ali teria acesso
//! à sessão. CSS muda a aparência e nada mais. Os estilos ficam guardados aqui e voltam a cada
//! carregamento de página, porque recarregar ou navegar apaga o que foi posto no documento.

use std::collections::BTreeMap;
use std::sync::RwLock;

use serde::Serialize;
use tauri::{AppHandle, Webview};

/// Tamanho máximo de um estilo de plugin.
pub const MAX_CSS_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct StyleKey {
    plugin_id: String,
    style_id: String,
}

#[derive(Debug, Clone)]
struct PageStyle {
    provider: String,
    css: String,
}

static STYLES: RwLock<BTreeMap<StyleKey, PageStyle>> = RwLock::new(BTreeMap::new());

#[derive(Serialize)]
struct StyleTag<'a> {
    key: String,
    css: &'a str,
}

/// Script que deixa na página exatamente os estilos de plugin desta fonte.
fn apply_script(provider: &str) -> String {
    let styles = STYLES.read().unwrap_or_else(|e| e.into_inner());
    let tags: Vec<StyleTag> = styles
        .iter()
        .filter(|(_, style)| style.provider == provider)
        .map(|(key, style)| StyleTag {
            key: format!("{}/{}", key.plugin_id, key.style_id),
            css: &style.css,
        })
        .collect();
    let json = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    // O CSS entra como texto (textContent), nunca como HTML.
    format!(
        r#"(function (styles) {{
  var run = function () {{
    var root = document.head || document.documentElement;
    if (!root) return;
    document.querySelectorAll("style[data-onda-plugin-style]").forEach(function (el) {{ el.remove(); }});
    styles.forEach(function (style) {{
      var el = document.createElement("style");
      el.setAttribute("data-onda-plugin-style", style.key);
      el.textContent = style.css;
      root.appendChild(el);
    }});
  }};
  if (document.documentElement) run();
  else document.addEventListener("DOMContentLoaded", run, {{ once: true }});
}})({json});"#
    )
}

fn provider_of(webview: &Webview) -> Option<String> {
    let label = webview.label();
    let slug = label.strip_prefix("provider-")?;
    if slug.starts_with("login-") {
        return None;
    }
    Some(slug.to_string())
}

/// A cada carregamento de página da fonte.
pub fn apply(webview: &Webview) {
    let Some(provider) = provider_of(webview) else {
        return;
    };
    if let Err(err) = webview.eval(apply_script(&provider)) {
        tracing::warn!("Failed to apply plugin styles to {provider}: {err}");
    }
}

fn apply_open(app: &AppHandle) {
    super::webview::for_each_open(app, apply);
}

/// Põe ou troca um estilo do plugin numa fonte. Valida a fonte e o tamanho do CSS.
pub fn set(
    app: &AppHandle,
    plugin_id: &str,
    style_id: &str,
    provider: &str,
    css: String,
) -> Result<(), String> {
    if !super::webview::is_web_provider_slug(provider) {
        return Err(format!("Unknown source '{provider}'"));
    }
    if css.len() > MAX_CSS_BYTES {
        return Err(format!("Plugin style is larger than {} KB", MAX_CSS_BYTES / 1024));
    }
    STYLES.write().unwrap_or_else(|e| e.into_inner()).insert(
        StyleKey {
            plugin_id: plugin_id.to_string(),
            style_id: style_id.to_string(),
        },
        PageStyle {
            provider: provider.to_string(),
            css,
        },
    );
    apply_open(app);
    Ok(())
}

/// Tira um estilo do plugin, ou todos dele quando `style_id` não vem.
pub fn remove(app: &AppHandle, plugin_id: &str, style_id: Option<&str>) {
    let removed = {
        let mut styles = STYLES.write().unwrap_or_else(|e| e.into_inner());
        let before = styles.len();
        styles.retain(|key, _| {
            key.plugin_id != plugin_id || style_id.is_some_and(|id| key.style_id != id)
        });
        before != styles.len()
    };
    if removed {
        apply_open(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(plugin: &str, id: &str, provider: &str, css: &str) {
        STYLES.write().unwrap().insert(
            StyleKey {
                plugin_id: plugin.into(),
                style_id: id.into(),
            },
            PageStyle {
                provider: provider.into(),
                css: css.into(),
            },
        );
    }

    #[test]
    fn script_only_carries_styles_of_that_source_as_text() {
        put("test-a", "bg", "youtube-music", "body{background:pink}");
        put("test-a", "x", "spotify", "body{color:red}");
        put("test-b", "evil", "youtube-music", "</style><script>alert(1)</script>");
        let script = apply_script("youtube-music");
        assert!(script.contains("body{background:pink}"));
        assert!(!script.contains("color:red"));
        // Vai como string JSON para textContent: não fecha a tag nem vira HTML.
        assert!(script.contains("el.textContent = style.css"));
        assert!(!script.contains("innerHTML"));
        STYLES.write().unwrap().retain(|k, _| !k.plugin_id.starts_with("test-"));
    }
}
