pub struct RustStrings {
    pub tray_open: String,
    pub tray_quit: &'static str,
    pub tray_on: &'static str,
    pub tray_off: &'static str,
    pub tray_companion_off: &'static str,
    pub tray_companion_devices: &'static str,
    pub tray_nothing_playing: &'static str,
    pub now_playing: &'static str,
    pub thumbar_prev: &'static str,
    pub thumbar_play: &'static str,
    pub thumbar_pause: &'static str,
    pub thumbar_next: &'static str,
    pub device_connected: &'static str,
    pub pairing_request_title: &'static str,
    pub immersive_window: &'static str,
    pub miniplayer_window: &'static str,
    pub login_window: &'static str,
}

pub fn normalize_language(lang: &str) -> String {
    let lower = lang.trim().to_ascii_lowercase();
    if lower.starts_with("en") {
        "en".to_string()
    } else if lower.starts_with("es") {
        "es".to_string()
    } else if lower.starts_with("fr") {
        "fr".to_string()
    } else {
        "pt-BR".to_string()
    }
}

pub fn strings_for(lang: &str, app_name: &str) -> RustStrings {
    match normalize_language(lang).as_str() {
        "en" => RustStrings {
            tray_open: format!("Open {app_name}"),
            tray_quit: "Quit",
            tray_on: "on",
            tray_off: "off",
            tray_companion_off: "no phone connected",
            tray_companion_devices: "phones connected",
            tray_nothing_playing: "Nothing playing",
            now_playing: "Now playing",
            thumbar_prev: "Previous",
            thumbar_play: "Play",
            thumbar_pause: "Pause",
            thumbar_next: "Next",
            device_connected: "Device connected",
            pairing_request_title: "Connection request",
            immersive_window: "Immersive Mode",
            miniplayer_window: "Miniplayer",
            login_window: "Connect account",
        },
        "es" => RustStrings {
            tray_open: format!("Abrir {app_name}"),
            tray_quit: "Salir",
            tray_on: "activo",
            tray_off: "desactivado",
            tray_companion_off: "ningún móvil conectado",
            tray_companion_devices: "móviles conectados",
            tray_nothing_playing: "No suena nada",
            now_playing: "Reproduciendo ahora",
            thumbar_prev: "Anterior",
            thumbar_play: "Reproducir",
            thumbar_pause: "Pausar",
            thumbar_next: "Siguiente",
            device_connected: "Dispositivo conectado",
            pairing_request_title: "Solicitud de conexión",
            immersive_window: "Modo Inmersivo",
            miniplayer_window: "Minirreproductor",
            login_window: "Conectar cuenta",
        },
        "fr" => RustStrings {
            tray_open: format!("Ouvrir {app_name}"),
            tray_quit: "Quitter",
            tray_on: "actif",
            tray_off: "désactivé",
            tray_companion_off: "aucun téléphone connecté",
            tray_companion_devices: "téléphones connectés",
            tray_nothing_playing: "Rien en lecture",
            now_playing: "Lecture en cours",
            thumbar_prev: "Précédent",
            thumbar_play: "Lire",
            thumbar_pause: "Pause",
            thumbar_next: "Suivant",
            device_connected: "Appareil connecté",
            pairing_request_title: "Demande de connexion",
            immersive_window: "Mode Immersif",
            miniplayer_window: "Mini-lecteur",
            login_window: "Connecter un compte",
        },
        _ => RustStrings {
            tray_open: format!("Abrir {app_name}"),
            tray_quit: "Sair",
            tray_on: "ativo",
            tray_off: "desativado",
            tray_companion_off: "nenhum celular conectado",
            tray_companion_devices: "celulares conectados",
            tray_nothing_playing: "Nada tocando",
            now_playing: "Tocando agora",
            thumbar_prev: "Anterior",
            thumbar_play: "Reproduzir",
            thumbar_pause: "Pausar",
            thumbar_next: "Próxima",
            device_connected: "Dispositivo conectado",
            pairing_request_title: "Solicitação de conexão",
            immersive_window: "Modo Imersivo",
            miniplayer_window: "Miniplayer",
            login_window: "Conectar conta",
        },
    }
}
