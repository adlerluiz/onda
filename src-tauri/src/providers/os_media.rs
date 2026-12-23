use std::time::{SystemTime, UNIX_EPOCH};

use crate::protocol::{PlaybackStatus, ProviderCapabilities, ProviderId};
use crate::providers::traits::{
    BoxFuture, MediaCommand, MediaPlaybackInfo, MediaProvider, MediaTrackInfo,
};

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug)]
pub struct OsMediaProvider {
    target: ProviderId,
}

impl Default for OsMediaProvider {
    fn default() -> Self {
        Self::new()
    }
}

impl OsMediaProvider {
    pub fn new() -> Self {
        Self {
            target: ProviderId::OsMedia,
        }
    }

    pub fn for_provider(target: ProviderId) -> Self {
        Self { target }
    }
}

impl MediaProvider for OsMediaProvider {
    fn id(&self) -> ProviderId {
        self.target
    }

    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities {
            can_seek: true,
            can_change_volume: false,
            has_library: false,
        }
    }

    fn poll_state(
        &self,
    ) -> BoxFuture<'_, Result<(Option<MediaTrackInfo>, MediaPlaybackInfo), String>> {
        let target = self.target;
        Box::pin(async move { poll_os_media(target).await })
    }

    fn execute(&self, command: MediaCommand) -> BoxFuture<'_, Result<(), String>> {
        let target = self.target;
        Box::pin(async move { execute_os_media(target, command).await })
    }
}

#[cfg(target_os = "windows")]
async fn poll_os_media(
    target: ProviderId,
) -> Result<(Option<MediaTrackInfo>, MediaPlaybackInfo), String> {
    tokio::task::spawn_blocking(move || poll_smtc_sync(target))
        .await
        .map_err(|e| format!("SMTC poll task failed: {e}"))?
}

#[cfg(target_os = "windows")]
async fn execute_os_media(target: ProviderId, command: MediaCommand) -> Result<(), String> {
    tokio::task::spawn_blocking(move || execute_smtc_sync(target, command))
        .await
        .map_err(|e| format!("SMTC command task failed: {e}"))?
}

#[cfg(target_os = "windows")]
fn find_smtc_session(
    manager: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager,
    target: ProviderId,
) -> Option<windows::Media::Control::GlobalSystemMediaTransportControlsSession> {
    if target == ProviderId::OsMedia {
        return manager.GetCurrentSession().ok();
    }
    if target == ProviderId::Local {
        return None;
    }

    let sessions = manager.GetSessions().ok()?;
    let count = sessions.Size().ok()?;
    let mut own_playing_session = None;
    let mut own_webview_session = None;

    for i in 0..count {
        let Ok(session) = sessions.GetAt(i) else {
            continue;
        };
        let app_id = session
            .SourceAppUserModelId()
            .map(|s| s.to_string().to_lowercase())
            .unwrap_or_default();

        let is_own_webview = app_id.contains("music-visualizer")
            || app_id.contains("musicvisualizer")
            || app_id.contains("msedgewebview2");

        if is_own_webview {
            let is_playing = session
                .GetPlaybackInfo()
                .ok()
                .and_then(|p| p.PlaybackStatus().ok())
                == Some(
                    windows::Media::Control::GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing,
                );
            if is_playing && own_playing_session.is_none() {
                own_playing_session = Some(session.clone());
            }
            if own_webview_session.is_none() {
                own_webview_session = Some(session.clone());
            }
        }
    }

    // For embedded WebView providers (Spotify, YouTube, YouTube Music, Apple Music),
    // only read our own app's WebView2 SMTC session so external browser tabs never interfere.
    match target {
        ProviderId::Spotify
        | ProviderId::Youtube
        | ProviderId::YoutubeMusic
        | ProviderId::AppleMusic
        | ProviderId::AmazonMusic
        | ProviderId::Tidal
        | ProviderId::Deezer
        | ProviderId::Qobuz
        | ProviderId::Soundcloud => own_playing_session.or(own_webview_session),
        ProviderId::OsMedia | ProviderId::Local => None,
    }
}

#[cfg(target_os = "windows")]
fn poll_smtc_sync(
    target: ProviderId,
) -> Result<(Option<MediaTrackInfo>, MediaPlaybackInfo), String> {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| format!("RequestAsync failed: {e}"))?
        .get()
        .map_err(|e| format!("RequestAsync.get failed: {e}"))?;

    let session = match find_smtc_session(&manager, target) {
        Some(s) => s,
        None => {
            return Ok((
                None,
                MediaPlaybackInfo {
                    status: PlaybackStatus::Stopped,
                    position_ms: 0,
                    synced_at: now_epoch_ms(),
                },
            ));
        }
    };

    let playback_info = session
        .GetPlaybackInfo()
        .map_err(|e| format!("GetPlaybackInfo failed: {e}"))?;
    let raw_status = playback_info
        .PlaybackStatus()
        .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped);

    let status = match raw_status {
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => PlaybackStatus::Playing,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => PlaybackStatus::Paused,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus::Changing => {
            PlaybackStatus::Buffering
        }
        _ => PlaybackStatus::Stopped,
    };

    let (position_ms, duration_ms) = match session.GetTimelineProperties() {
        Ok(timeline) => {
            let pos = timeline
                .Position()
                .map(|t| (t.Duration.max(0) as u64) / 10_000)
                .unwrap_or(0);
            let dur = timeline
                .EndTime()
                .map(|t| (t.Duration.max(0) as u64) / 10_000)
                .unwrap_or(0);
            (pos, dur)
        }
        Err(_) => (0, 0),
    };

    let playback = MediaPlaybackInfo {
        status,
        position_ms,
        synced_at: now_epoch_ms(),
    };

    let track = match session.TryGetMediaPropertiesAsync() {
        Ok(op) => match op.get() {
            Ok(props) => {
                let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
                let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
                let album_raw = props.AlbumTitle().map(|s| s.to_string()).unwrap_or_default();
                let album = if album_raw.is_empty() {
                    None
                } else {
                    Some(album_raw)
                };

                if title.is_empty() && artist.is_empty() {
                    None
                } else {
                    let (cover_bytes, cover_mime) = props
                        .Thumbnail()
                        .ok()
                        .and_then(|thumb| read_thumbnail_bytes(&thumb).ok())
                        .map(|(bytes, mime)| (Some(bytes), Some(mime)))
                        .unwrap_or((None, None));

                    Some(MediaTrackInfo {
                        title,
                        artist,
                        album,
                        duration_ms,
                        cover_bytes,
                        cover_mime,
                    })
                }
            }
            Err(_) => None,
        },
        Err(_) => None,
    };

    Ok((track, playback))
}

#[cfg(target_os = "windows")]
fn read_thumbnail_bytes(
    thumb_ref: &windows::Storage::Streams::IRandomAccessStreamReference,
) -> windows::core::Result<(Vec<u8>, String)> {
    use windows::Storage::Streams::DataReader;

    let stream = thumb_ref.OpenReadAsync()?.get()?;
    let mime = stream
        .ContentType()
        .map(|s| s.to_string())
        .unwrap_or_else(|_| "image/png".to_string());
    let size = stream.Size()?;
    if size == 0 || size > 16 * 1024 * 1024 {
        return Ok((Vec::new(), mime));
    }

    let input_stream = stream.GetInputStreamAt(0)?;
    let reader = DataReader::CreateDataReader(&input_stream)?;
    let loaded = reader.LoadAsync(size as u32)?.get()?;
    let mut buf = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut buf)?;

    Ok((buf, mime))
}

#[cfg(target_os = "windows")]
fn execute_smtc_sync(target: ProviderId, command: MediaCommand) -> Result<(), String> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager;

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| format!("RequestAsync failed: {e}"))?
        .get()
        .map_err(|e| format!("RequestAsync.get failed: {e}"))?;

    let session = find_smtc_session(&manager, target)
        .ok_or_else(|| format!("No active media session for provider {target:?}"))?;

    match command {
        MediaCommand::Toggle => {
            session
                .TryTogglePlayPauseAsync()
                .map_err(|e| format!("TryTogglePlayPauseAsync failed: {e}"))?
                .get()
                .map_err(|e| format!("TryTogglePlayPauseAsync.get failed: {e}"))?;
        }
        MediaCommand::Next => {
            session
                .TrySkipNextAsync()
                .map_err(|e| format!("TrySkipNextAsync failed: {e}"))?
                .get()
                .map_err(|e| format!("TrySkipNextAsync.get failed: {e}"))?;
        }
        MediaCommand::Prev => {
            session
                .TrySkipPreviousAsync()
                .map_err(|e| format!("TrySkipPreviousAsync failed: {e}"))?
                .get()
                .map_err(|e| format!("TrySkipPreviousAsync.get failed: {e}"))?;
        }
        MediaCommand::Seek(position_ms) => {
            let ticks = (position_ms as i64).saturating_mul(10_000);
            session
                .TryChangePlaybackPositionAsync(ticks)
                .map_err(|e| format!("TryChangePlaybackPositionAsync failed: {e}"))?
                .get()
                .map_err(|e| format!("TryChangePlaybackPositionAsync.get failed: {e}"))?;
        }
        MediaCommand::Volume(_)
        | MediaCommand::Repeat
        | MediaCommand::Shuffle
        | MediaCommand::Like
        | MediaCommand::OpenQueue => {}
    }

    Ok(())
}

#[cfg(not(target_os = "windows"))]
async fn poll_os_media(
    _target: ProviderId,
) -> Result<(Option<MediaTrackInfo>, MediaPlaybackInfo), String> {
    Ok((
        None,
        MediaPlaybackInfo {
            status: PlaybackStatus::Stopped,
            position_ms: 0,
            synced_at: now_epoch_ms(),
        },
    ))
}

#[cfg(not(target_os = "windows"))]
async fn execute_os_media(_target: ProviderId, _command: MediaCommand) -> Result<(), String> {
    Ok(())
}
