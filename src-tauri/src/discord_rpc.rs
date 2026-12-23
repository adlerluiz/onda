use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use discord_rich_presence::activity::{Activity, ActivityType, Assets, StatusDisplayType, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use tracing::{debug, info, warn};

use crate::protocol::{PlaybackState, PlaybackStatus, ProviderId, TrackMetadata};

const RECONNECT_MIN_DELAY: Duration = Duration::from_secs(5);
const RECONNECT_MAX_DELAY: Duration = Duration::from_secs(30);
const SEEK_DRIFT_TOLERANCE_SECS: i64 = 3;
/// After this long paused, the presence is cleared; it comes back on play.
const PAUSE_HIDE_AFTER: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq)]
struct PresencePayload {
    track_id: String,
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    provider_name: &'static str,
    duration_ms: u64,
    position_ms: u64,
    synced_at_ms: u64,
    is_paused: bool,
}

#[derive(Debug, Clone)]
struct RpcSnapshot {
    enabled: bool,
    client_id: String,
    presence: Option<PresencePayload>,
}

enum DiscordCommand {
    UpdateConfig { enabled: bool },
    SetPublicCover { track_id: String, url: String },
    UpdatePlayback {
        provider: ProviderId,
        track: Option<TrackMetadata>,
        playback: PlaybackState,
    },
    Shutdown,
}

fn resolve_discord_client_id() -> String {
    if let Some(id) = option_env!("ONDA_DISCORD_CLIENT_ID") {
        let trimmed = id.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    std::env::var("ONDA_DISCORD_CLIENT_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq)]
struct SentActivityKey {
    client_id: String,
    track_id: String,
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    provider_name: &'static str,
    is_paused: bool,
    start_sec: Option<i64>,
    end_sec: Option<i64>,
}

pub struct DiscordRpcService {
    tx: Sender<DiscordCommand>,
}

impl Default for DiscordRpcService {
    fn default() -> Self {
        Self::new()
    }
}

impl DiscordRpcService {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<DiscordCommand>();
        thread::Builder::new()
            .name("discord-rpc".to_string())
            .spawn(move || run_worker(rx))
            .expect("spawn discord-rpc thread");
        Self { tx }
    }

    pub fn update_config(&self, enabled: bool) {
        let _ = self.tx.send(DiscordCommand::UpdateConfig { enabled });
    }

    pub fn set_public_cover(&self, track_id: String, url: String) {
        let _ = self.tx.send(DiscordCommand::SetPublicCover { track_id, url });
    }

    pub fn update_playback(
        &self,
        provider: ProviderId,
        track: Option<&TrackMetadata>,
        playback: &PlaybackState,
    ) {
        let _ = self.tx.send(DiscordCommand::UpdatePlayback {
            provider,
            track: track.cloned(),
            playback: playback.clone(),
        });
    }

    pub fn shutdown(&self) {
        let _ = self.tx.send(DiscordCommand::Shutdown);
    }
}

fn provider_display_name(provider: ProviderId) -> &'static str {
    match provider {
        ProviderId::OsMedia => "OS Media",
        ProviderId::Spotify => "Spotify",
        ProviderId::Youtube => "YouTube",
        ProviderId::YoutubeMusic => "YouTube Music",
        ProviderId::AppleMusic => "Apple Music",
        ProviderId::AmazonMusic => "Amazon Music",
        ProviderId::Tidal => "Tidal",
        ProviderId::Deezer => "Deezer",
        ProviderId::Qobuz => "Qobuz",
        ProviderId::Soundcloud => "SoundCloud",
        ProviderId::Local => "Local",
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_public_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    let rest = if let Some(r) = trimmed.strip_prefix("https://") {
        r
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        r
    } else {
        return false;
    };

    let host_port = rest.split('/').next().unwrap_or("");
    let host = if host_port.starts_with('[') {
        host_port
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
    } else {
        host_port.split(':').next().unwrap_or("")
    }
    .to_ascii_lowercase();

    if host.is_empty()
        || host == "localhost"
        || host == "::1"
        || host == "0.0.0.0"
        || host.starts_with("127.")
        || host.starts_with("192.168.")
        || host.starts_with("10.")
        || host.ends_with(".local")
    {
        return false;
    }

    if let Some(after_172) = host.strip_prefix("172.") {
        if let Some(second_octet) = after_172.split('.').next().and_then(|s| s.parse::<u8>().ok()) {
            if (16..=31).contains(&second_octet) {
                return false;
            }
        }
    }

    true
}

fn build_presence(
    provider: ProviderId,
    track: Option<TrackMetadata>,
    playback: PlaybackState,
    public_cover: Option<&(String, String)>,
) -> Option<PresencePayload> {
    if playback.status == PlaybackStatus::Stopped {
        return None;
    }
    let track = track?;
    if track.title.trim().is_empty() && track.artist.trim().is_empty() {
        return None;
    }
    let is_paused = playback.status != PlaybackStatus::Playing;

    let cover_url = public_cover
        .filter(|(tid, url)| tid == &track.id && is_public_http_url(url))
        .map(|(_, url)| url.clone())
        .or_else(|| track.cover_url.filter(|u| is_public_http_url(u)));

    Some(PresencePayload {
        track_id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album.filter(|a| !a.trim().is_empty()),
        cover_url,
        provider_name: provider_display_name(provider),
        duration_ms: track.duration_ms,
        position_ms: playback.position_ms,
        synced_at_ms: playback.synced_at,
        is_paused,
    })
}

fn compute_timestamps(presence: &PresencePayload) -> (Option<i64>, Option<i64>) {
    if presence.is_paused || presence.duration_ms == 0 {
        return (None, None);
    }
    let now_u64 = now_ms();
    let elapsed_since_sync = now_u64.saturating_sub(presence.synced_at_ms);
    let current_pos_ms = presence.position_ms.saturating_add(elapsed_since_sync);
    let now_s = now_secs();
    let start_s = now_s - (current_pos_ms / 1000) as i64;
    let end_s = start_s + (presence.duration_ms / 1000) as i64;
    (Some(start_s), Some(end_s))
}

fn is_same_activity(prev: &SentActivityKey, next: &SentActivityKey) -> bool {
    if prev.client_id != next.client_id
        || prev.track_id != next.track_id
        || prev.title != next.title
        || prev.artist != next.artist
        || prev.album != next.album
        || prev.cover_url != next.cover_url
        || prev.provider_name != next.provider_name
        || prev.is_paused != next.is_paused
    {
        return false;
    }
    match (prev.end_sec, next.end_sec) {
        (Some(a), Some(b)) => (a - b).abs() <= SEEK_DRIFT_TOLERANCE_SECS,
        (None, None) => true,
        _ => false,
    }
}

fn disconnect_client(
    client_opt: &mut Option<DiscordIpcClient>,
    connected_client_id: &mut Option<String>,
    last_sent: &mut Option<SentActivityKey>,
) {
    if let Some(mut client) = client_opt.take() {
        let _ = client.clear_activity();
        let _ = client.close();
        debug!("Discord RPC disconnected");
    }
    *connected_client_id = None;
    *last_sent = None;
}

fn run_worker(rx: mpsc::Receiver<DiscordCommand>) {
    let mut state = RpcSnapshot {
        enabled: false,
        client_id: resolve_discord_client_id(),
        presence: None,
    };
    let mut public_cover: Option<(String, String)> = None;
    let mut client: Option<DiscordIpcClient> = None;
    let mut connected_client_id: Option<String> = None;
    let mut last_sent: Option<SentActivityKey> = None;
    let mut backoff = RECONNECT_MIN_DELAY;
    let mut next_reconnect_at = Instant::now();
    let mut warned_missing_client_id = false;
    let mut paused_since: Option<Instant> = None;

    loop {
        let recv_res = rx.recv_timeout(Duration::from_secs(2));
        match recv_res {
            Ok(cmd) => {
                let mut cmds = vec![cmd];
                while let Ok(more) = rx.try_recv() {
                    cmds.push(more);
                }
                for c in cmds {
                    match c {
                        DiscordCommand::UpdateConfig { enabled } => {
                            state.enabled = enabled;
                        }
                        DiscordCommand::SetPublicCover { track_id, url } => {
                            if is_public_http_url(&url) {
                                public_cover = Some((track_id, url));
                            }
                        }
                        DiscordCommand::UpdatePlayback {
                            provider,
                            track,
                            playback,
                        } => {
                            state.presence = build_presence(
                                provider,
                                track,
                                playback,
                                public_cover.as_ref(),
                            );
                        }
                        DiscordCommand::Shutdown => {
                            disconnect_client(
                                &mut client,
                                &mut connected_client_id,
                                &mut last_sent,
                            );
                            return;
                        }
                    }
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                disconnect_client(&mut client, &mut connected_client_id, &mut last_sent);
                return;
            }
        }

        if state.presence.as_ref().is_some_and(|p| p.is_paused) {
            paused_since.get_or_insert_with(Instant::now);
        } else {
            paused_since = None;
        }
        let pause_expired = paused_since.is_some_and(|t| t.elapsed() >= PAUSE_HIDE_AFTER);

        if !state.enabled || state.client_id.is_empty() {
            if state.enabled && state.client_id.is_empty() && !warned_missing_client_id {
                warned_missing_client_id = true;
                warn!("Discord Rich Presence enabled, but ONDA_DISCORD_CLIENT_ID is not set");
            }
            disconnect_client(&mut client, &mut connected_client_id, &mut last_sent);
            continue;
        }

        if connected_client_id.as_deref() != Some(state.client_id.as_str()) {
            disconnect_client(&mut client, &mut connected_client_id, &mut last_sent);
            next_reconnect_at = Instant::now();
        }

        if client.is_none() {
            let now = Instant::now();
            if now < next_reconnect_at {
                continue;
            }
            let mut ipc = DiscordIpcClient::new(&state.client_id);
            match ipc.connect() {
                Ok(()) => {
                    info!("Discord Rich Presence connected");
                    connected_client_id = Some(state.client_id.clone());
                    client = Some(ipc);
                    backoff = RECONNECT_MIN_DELAY;
                    last_sent = None;
                }
                Err(err) => {
                    debug!("Discord IPC connect failed (retrying in {:?}): {err}", backoff);
                    next_reconnect_at = now + backoff;
                    backoff = (backoff * 2).min(RECONNECT_MAX_DELAY);
                    continue;
                }
            }
        }

        let Some(ref mut ipc) = client else {
            continue;
        };

        let visible_presence = if pause_expired {
            None
        } else {
            state.presence.as_ref()
        };
        let Some(presence) = visible_presence else {
            if last_sent.is_some() {
                if let Err(err) = ipc.clear_activity() {
                    debug!("Discord clear_activity failed: {err}");
                    disconnect_client(&mut client, &mut connected_client_id, &mut last_sent);
                    next_reconnect_at = Instant::now() + RECONNECT_MIN_DELAY;
                } else {
                    last_sent = None;
                }
            }
            continue;
        };

        let (start_sec, end_sec) = compute_timestamps(presence);
        let next_key = SentActivityKey {
            client_id: state.client_id.clone(),
            track_id: presence.track_id.clone(),
            title: presence.title.clone(),
            artist: presence.artist.clone(),
            album: presence.album.clone(),
            cover_url: presence.cover_url.clone(),
            provider_name: presence.provider_name,
            is_paused: presence.is_paused,
            start_sec,
            end_sec,
        };

        if let Some(ref prev_key) = last_sent {
            if is_same_activity(prev_key, &next_key) {
                continue;
            }
        }

        let details_str = if presence.title.trim().is_empty() {
            "Onda"
        } else {
            presence.title.as_str()
        };
        let mut activity = Activity::new()
            .activity_type(ActivityType::Listening)
            .status_display_type(StatusDisplayType::Details)
            .details(details_str);

        let state_text = if presence.artist.trim().is_empty() {
            if presence.is_paused {
                Some("Pausado".to_string())
            } else {
                None
            }
        } else if presence.is_paused {
            Some(format!("{} (Pausado)", presence.artist))
        } else {
            Some(presence.artist.clone())
        };
        if let Some(ref st) = state_text {
            activity = activity.state(st);
        }

        if let (Some(start), Some(end)) = (start_sec, end_sec) {
            activity = activity.timestamps(Timestamps::new().start(start).end(end));
        }

        let large_text_str = presence
            .album
            .as_deref()
            .unwrap_or(presence.provider_name);
        let small_text_str = if presence.is_paused {
            format!("{} · Pausado", presence.provider_name)
        } else {
            presence.provider_name.to_string()
        };
        let small_image_key = if presence.is_paused {
            "discord_rpc_pause"
        } else {
            "discord_rpc_play"
        };
        let mut assets = Assets::new()
            .large_text(large_text_str)
            .small_image(small_image_key)
            .small_text(&small_text_str);
        if let Some(ref cover) = presence.cover_url {
            assets = assets.large_image(cover);
        }
        activity = activity.assets(assets);

        if let Err(err) = ipc.set_activity(activity) {
            debug!("Discord set_activity failed: {err}");
            disconnect_client(&mut client, &mut connected_client_id, &mut last_sent);
            next_reconnect_at = Instant::now() + RECONNECT_MIN_DELAY;
        } else {
            last_sent = Some(next_key);
        }
    }
}
