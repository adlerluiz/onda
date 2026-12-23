use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Manager;

fn default_entry() -> String {
    "index.js".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPluginInfo {
    pub manifest: PluginManifest,
    pub entry_code: String,
    pub enabled: bool,
    pub install_dir: String,
}

fn validate_plugin_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("Plugin id cannot be empty".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Plugin id contains invalid path characters".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(
            "Plugin id may only contain ASCII letters, digits, '.', '_' or '-'".to_string(),
        );
    }
    Ok(trimmed)
}

fn validate_entry_filename(entry: &str) -> Result<&str, String> {
    let trimmed = entry.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("Plugin entry filename is invalid".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Plugin entry must be a simple filename without path separators".to_string());
    }
    Ok(trimmed)
}

fn plugins_root_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
    Ok(base.join("plugins"))
}

fn plugin_dir(app: &tauri::AppHandle, plugin_id: &str) -> Result<PathBuf, String> {
    let valid_id = validate_plugin_id(plugin_id)?;
    Ok(plugins_root_dir(app)?.join(valid_id))
}

fn read_installed_plugin(dir: &Path) -> Result<InstalledPluginInfo, String> {
    let manifest_path = dir.join("manifest.json");
    let manifest_raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read {}: {e}", manifest_path.display()))?;
    let mut manifest: PluginManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("Invalid manifest.json in {}: {e}", dir.display()))?;

    let valid_id = validate_plugin_id(&manifest.id)?.to_string();
    let valid_entry = validate_entry_filename(&manifest.entry)?.to_string();
    manifest.id = valid_id;
    manifest.entry = valid_entry.clone();

    let entry_path = dir.join(&valid_entry);
    let entry_code = fs::read_to_string(&entry_path)
        .map_err(|e| format!("Failed to read entry {}: {e}", entry_path.display()))?;
    let enabled = !dir.join(".disabled").exists();

    Ok(InstalledPluginInfo {
        manifest,
        entry_code,
        enabled,
        install_dir: dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn list_plugins(app: tauri::AppHandle) -> Result<Vec<InstalledPluginInfo>, String> {
    let root = plugins_root_dir(&app)?;
    if !root.exists() {
        return Ok(Vec::new());
    }

    let entries =
        fs::read_dir(&root).map_err(|e| format!("Failed to read plugins directory: {e}"))?;
    let mut plugins = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        match read_installed_plugin(&path) {
            Ok(info) => plugins.push(info),
            Err(err) => tracing::warn!("Skipping invalid plugin dir {}: {err}", path.display()),
        }
    }

    plugins.sort_by(|a, b| {
        a.manifest
            .name
            .to_lowercase()
            .cmp(&b.manifest.name.to_lowercase())
            .then_with(|| a.manifest.id.cmp(&b.manifest.id))
    });
    Ok(plugins)
}

#[tauri::command]
pub async fn install_plugin(
    app: tauri::AppHandle,
    manifest_json: String,
    entry_code: String,
) -> Result<InstalledPluginInfo, String> {
    let mut manifest: PluginManifest = serde_json::from_str(&manifest_json)
        .map_err(|e| format!("Invalid plugin manifest JSON: {e}"))?;

    if manifest.name.trim().is_empty() {
        return Err("Plugin manifest name cannot be empty".to_string());
    }
    if manifest.version.trim().is_empty() {
        return Err("Plugin manifest version cannot be empty".to_string());
    }

    let valid_id = validate_plugin_id(&manifest.id)?.to_string();
    let valid_entry = validate_entry_filename(&manifest.entry)?.to_string();
    manifest.id = valid_id.clone();
    manifest.entry = valid_entry.clone();

    let dir = plugin_dir(&app, &valid_id)?;
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create plugin directory {}: {e}", dir.display()))?;

    let normalized_manifest = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize manifest: {e}"))?;
    fs::write(dir.join("manifest.json"), normalized_manifest)
        .map_err(|e| format!("Failed to write manifest.json: {e}"))?;
    fs::write(dir.join(&valid_entry), &entry_code)
        .map_err(|e| format!("Failed to write plugin entry {valid_entry}: {e}"))?;

    let disabled_marker = dir.join(".disabled");
    if disabled_marker.exists() {
        let _ = fs::remove_file(&disabled_marker);
    }

    Ok(InstalledPluginInfo {
        manifest,
        entry_code,
        enabled: true,
        install_dir: dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn set_plugin_enabled(
    app: tauri::AppHandle,
    plugin_id: String,
    enabled: bool,
) -> Result<Vec<InstalledPluginInfo>, String> {
    let dir = plugin_dir(&app, &plugin_id)?;
    if !dir.exists() {
        return Err(format!("Plugin '{}' is not installed", plugin_id.trim()));
    }

    let disabled_marker = dir.join(".disabled");
    if enabled {
        if disabled_marker.exists() {
            fs::remove_file(&disabled_marker)
                .map_err(|e| format!("Failed to enable plugin: {e}"))?;
        }
    } else {
        fs::write(&disabled_marker, b"").map_err(|e| format!("Failed to disable plugin: {e}"))?;
        crate::providers::page_styles::remove(&app, plugin_id.trim(), None);
    }

    list_plugins(app).await
}

#[tauri::command]
pub async fn uninstall_plugin(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Vec<InstalledPluginInfo>, String> {
    let dir = plugin_dir(&app, &plugin_id)?;
    crate::providers::page_styles::remove(&app, plugin_id.trim(), None);
    if dir.exists() {
        fs::remove_dir_all(&dir)
            .map_err(|e| format!("Failed to uninstall plugin '{}': {e}", plugin_id.trim()))?;
    }
    list_plugins(app).await
}

/// Prefixo das janelas abertas por plugins (ver `capabilities/default.json`).
pub const PLUGIN_WINDOW_PREFIX: &str = "plugin-window-";

fn validate_window_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 48 {
        return Err("Plugin window id must have 1 to 48 characters".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Err("Plugin window id may only contain ASCII letters, digits, '_' or '-'".to_string());
    }
    Ok(trimmed)
}

/// Rótulo da janela: só usa caracteres aceitos pelo Tauri e não confunde plugins diferentes
/// (`a.b` + `c` e `a` + `b-c` não colidem, porque o separador `:` não aparece nos ids).
fn plugin_window_label(plugin_id: &str, window_id: &str) -> Result<String, String> {
    let plugin = validate_plugin_id(plugin_id)?.replace('.', "_");
    let window = validate_window_id(window_id)?;
    Ok(format!("{PLUGIN_WINDOW_PREFIX}{plugin}:{window}"))
}

fn plugin_label_prefix(plugin_id: &str) -> Result<String, String> {
    let plugin = validate_plugin_id(plugin_id)?.replace('.', "_");
    Ok(format!("{PLUGIN_WINDOW_PREFIX}{plugin}:"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginWindowOptions {
    pub plugin_id: String,
    pub window_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub height: Option<f64>,
    #[serde(default)]
    pub always_on_top: Option<bool>,
    #[serde(default)]
    pub resizable: Option<bool>,
}

/// Abre (ou traz para frente) uma janela própria do plugin. Ela carrega o app com
/// `?pluginWindow=<plugin>&window=<id>` e o plugin desenha nela com `renderWindow(ctx)`.
/// Sem a barra do sistema: o app deixa arrastar por qualquer ponto que não seja controle e mostra,
/// com o mouse em cima, os botões de fixar por cima e fechar. Não acompanha a janela principal.
#[tauri::command]
pub async fn open_plugin_window(
    app: tauri::AppHandle,
    options: PluginWindowOptions,
) -> Result<(), String> {
    let label = plugin_window_label(&options.plugin_id, &options.window_id)?;
    let dir = plugin_dir(&app, &options.plugin_id)?;
    let info = read_installed_plugin(&dir)
        .map_err(|_| format!("Plugin '{}' is not installed", options.plugin_id.trim()))?;
    if !info.enabled {
        return Err(format!("Plugin '{}' is disabled", info.manifest.id));
    }

    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }

    let title = options
        .title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(80).collect::<String>())
        .unwrap_or_else(|| info.manifest.name.clone());
    let width = options.width.unwrap_or(320.0).clamp(160.0, 1600.0);
    let height = options.height.unwrap_or(240.0).clamp(120.0, 1200.0);
    let always_on_top = options.always_on_top.unwrap_or(false);
    let url = format!(
        "index.html?pluginWindow={}&window={}&top={}",
        info.manifest.id,
        validate_window_id(&options.window_id)?,
        u8::from(always_on_top)
    );

    let mut builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(url.into()))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(160.0, 120.0)
        .decorations(false)
        .resizable(options.resizable.unwrap_or(true))
        .always_on_top(always_on_top)
        .center();
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder
            .icon(icon)
            .map_err(|e| format!("Failed to set plugin window icon: {e}"))?;
    }
    builder
        .build()
        .map_err(|e| format!("Failed to open plugin window: {e}"))?;
    Ok(())
}

/// Fecha uma janela do plugin, ou todas dele quando `window_id` não vem.
#[tauri::command]
pub async fn close_plugin_windows(
    app: tauri::AppHandle,
    plugin_id: String,
    window_id: Option<String>,
) -> Result<(), String> {
    let wanted = match window_id.as_deref() {
        Some(id) => Some(plugin_window_label(&plugin_id, id)?),
        None => None,
    };
    let prefix = plugin_label_prefix(&plugin_id)?;
    for (label, win) in app.webview_windows() {
        let matches = match &wanted {
            Some(exact) => &label == exact,
            None => label.starts_with(&prefix),
        };
        if matches {
            let _ = win.close();
        }
    }
    Ok(())
}

/// Permissão do manifesto para mudar a aparência das páginas das fontes.
pub const SOURCES_PERMISSION: &str = "sources";

fn validate_style_id(id: &str) -> Result<&str, String> {
    validate_window_id(id).map_err(|_| "Style id may only contain 1 to 48 ASCII letters, digits, '_' or '-'".to_string())
}

/// Plugin instalado, ligado e com a permissão `sources` no manifesto.
fn plugin_with_sources_permission(app: &tauri::AppHandle, plugin_id: &str) -> Result<String, String> {
    let dir = plugin_dir(app, plugin_id)?;
    let info = read_installed_plugin(&dir)
        .map_err(|_| format!("Plugin '{}' is not installed", plugin_id.trim()))?;
    if !info.enabled {
        return Err(format!("Plugin '{}' is disabled", info.manifest.id));
    }
    if !info.manifest.permissions.iter().any(|p| p == SOURCES_PERMISSION) {
        return Err(format!(
            "Plugin '{}' needs the \"{SOURCES_PERMISSION}\" permission in manifest.json",
            info.manifest.id
        ));
    }
    Ok(info.manifest.id)
}

/// Põe (ou troca) um CSS do plugin na página de uma fonte. Só CSS: veja `page_styles`.
#[tauri::command]
pub async fn set_plugin_page_style(
    app: tauri::AppHandle,
    plugin_id: String,
    style_id: String,
    provider: String,
    css: String,
) -> Result<(), String> {
    let plugin = plugin_with_sources_permission(&app, &plugin_id)?;
    let style = validate_style_id(&style_id)?;
    crate::providers::page_styles::set(&app, &plugin, style, provider.trim(), css)
}

/// Tira um CSS do plugin, ou todos dele quando `style_id` não vem.
#[tauri::command]
pub async fn remove_plugin_page_styles(
    app: tauri::AppHandle,
    plugin_id: String,
    style_id: Option<String>,
) -> Result<(), String> {
    let plugin = validate_plugin_id(&plugin_id)?;
    let style = match style_id.as_deref() {
        Some(id) => Some(validate_style_id(id)?),
        None => None,
    };
    crate::providers::page_styles::remove(&app, plugin, style);
    Ok(())
}

const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_ENTRY_BYTES: usize = 2 * 1024 * 1024;

/// Plugin baixado de um link `onda://plugins/install`, ainda não instalado.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginDownload {
    pub manifest: PluginManifest,
    pub manifest_json: String,
    pub entry_code: String,
    /// Site de onde veio, para mostrar na confirmação.
    pub source_host: String,
    /// Versão já instalada com o mesmo id, se houver.
    pub installed_version: Option<String>,
}

async fn fetch_text(client: &reqwest::Client, url: tauri::Url, limit: usize) -> Result<String, String> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|e| format!("Não deu para baixar {url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url} respondeu {}", response.status()));
    }
    if response.content_length().is_some_and(|len| len as usize > limit) {
        return Err(format!("{url} passa de {} KB", limit / 1024));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Não deu para baixar {url}: {e}"))?;
    if bytes.len() > limit {
        return Err(format!("{url} passa de {} KB", limit / 1024));
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| format!("{url} não é texto UTF-8"))
}

/// Baixa `manifest.json` e o arquivo de entrada (na mesma pasta) para a tela de confirmação.
/// Só https, sem redirecionamento, com limite de tamanho. Não instala nada.
#[tauri::command]
pub async fn fetch_plugin_from_url(
    app: tauri::AppHandle,
    manifest_url: String,
) -> Result<PluginDownload, String> {
    let manifest_url = crate::deep_link::check_https_url(&manifest_url)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let manifest_json = fetch_text(&client, manifest_url.clone(), MAX_MANIFEST_BYTES).await?;
    let mut manifest: PluginManifest = serde_json::from_str(&manifest_json)
        .map_err(|e| format!("manifest.json inválido: {e}"))?;
    manifest.id = validate_plugin_id(&manifest.id)?.to_string();
    manifest.entry = validate_entry_filename(&manifest.entry)?.to_string();
    if manifest.name.trim().is_empty() || manifest.version.trim().is_empty() {
        return Err("manifest.json precisa de name e version".to_string());
    }

    // O nome do arquivo já foi validado: sem pastas, então fica ao lado do manifest.
    let entry_url = manifest_url
        .join(&manifest.entry)
        .map_err(|_| "Endereço do arquivo de entrada inválido".to_string())?;
    if entry_url.scheme() != "https" || entry_url.host_str() != manifest_url.host_str() {
        return Err("O arquivo de entrada precisa estar no mesmo site do manifest".to_string());
    }
    let entry_code = fetch_text(&client, entry_url, MAX_ENTRY_BYTES).await?;

    let installed_version = plugin_dir(&app, &manifest.id)
        .ok()
        .and_then(|dir| read_installed_plugin(&dir).ok())
        .map(|info| info.manifest.version);

    Ok(PluginDownload {
        source_host: manifest_url.host_str().unwrap_or_default().to_string(),
        manifest,
        manifest_json,
        entry_code,
        installed_version,
    })
}

#[cfg(test)]
mod plugin_window_tests {
    use super::*;

    #[test]
    fn window_labels_are_valid_and_distinct() {
        assert_eq!(
            plugin_window_label("onda-audio-hud", "hud").unwrap(),
            "plugin-window-onda-audio-hud:hud"
        );
        assert_ne!(
            plugin_window_label("a.b", "c").unwrap(),
            plugin_window_label("a", "b-c").unwrap()
        );
        // Só caracteres que o Tauri aceita em rótulos.
        let label = plugin_window_label("com.example.x", "w_1").unwrap();
        assert!(label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '/' | ':' | '_')));
    }

    #[test]
    fn window_ids_are_validated() {
        assert!(plugin_window_label("p", "").is_err());
        assert!(plugin_window_label("p", "a/b").is_err());
        assert!(plugin_window_label("p", "a&x=1").is_err());
        assert!(plugin_window_label("p", &"x".repeat(49)).is_err());
        assert!(plugin_window_label("../p", "w").is_err());
    }

    #[test]
    fn closing_all_windows_of_a_plugin_does_not_touch_another_plugin() {
        let prefix = plugin_label_prefix("hud").unwrap();
        assert!(plugin_window_label("hud", "x").unwrap().starts_with(&prefix));
        assert!(!plugin_window_label("hud-pro", "x").unwrap().starts_with(&prefix));
    }
}
