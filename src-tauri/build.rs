fn read_app_name() -> String {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default();
    let candidates = [
        std::path::Path::new(&manifest_dir).join("../app.config.json"),
        std::path::Path::new(&manifest_dir).join("../../../app.config.json"),
    ];

    for config_path in candidates {
        println!("cargo:rerun-if-changed={}", config_path.display());
        if let Ok(content) = std::fs::read_to_string(&config_path) {
            if let Some(idx) = content.find("\"appName\"") {
                let after_key = &content[idx + "\"appName\"".len()..];
                if let Some(colon) = after_key.find(':') {
                    let after_colon = after_key[colon + 1..].trim_start();
                    if let Some(rest) = after_colon.strip_prefix('"') {
                        if let Some(end) = rest.find('"') {
                            let name = rest[..end].trim();
                            if !name.is_empty() {
                                return name.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    "Onda".to_string()
}

fn read_discord_client_id() -> Option<String> {
    println!("cargo:rerun-if-env-changed=ONDA_DISCORD_CLIENT_ID");
    if let Ok(val) = std::env::var("ONDA_DISCORD_CLIENT_ID") {
        let trimmed = val.trim().trim_matches('"').trim_matches('\'').trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }

    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default();
    let candidates = [
        std::path::Path::new(&manifest_dir).join(".env"),
        std::path::Path::new(&manifest_dir).join("../.env"),
        std::path::Path::new(&manifest_dir).join("../../../.env"),
    ];

    for env_path in candidates {
        println!("cargo:rerun-if-changed={}", env_path.display());
        if let Ok(content) = std::fs::read_to_string(&env_path) {
            for line in content.lines() {
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                if let Some(rest) = line.strip_prefix("ONDA_DISCORD_CLIENT_ID=") {
                    let val = rest.trim().trim_matches('"').trim_matches('\'').trim();
                    if !val.is_empty() {
                        return Some(val.to_string());
                    }
                }
            }
        }
    }
    None
}

fn main() {
    let app_name = read_app_name();
    println!("cargo:rustc-env=APP_NAME={app_name}");
    if let Some(client_id) = read_discord_client_id() {
        println!("cargo:rustc-env=ONDA_DISCORD_CLIENT_ID={client_id}");
    } else {
        // Sem o ID o Rich Presence fica desligado no app gerado; deixa isso visível no log do build.
        println!("cargo:warning=ONDA_DISCORD_CLIENT_ID não definido: o Discord Rich Presence não vai funcionar neste build");
    }
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
