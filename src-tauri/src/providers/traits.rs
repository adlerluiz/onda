use std::future::Future;
use std::pin::Pin;

use crate::protocol::{PlaybackStatus, ProviderCapabilities, ProviderId};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Debug, Clone, PartialEq)]
pub enum MediaCommand {
    Toggle,
    Next,
    Prev,
    Seek(u64),
    Volume(f32),
    Repeat,
    Shuffle,
    Like,
    OpenQueue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaTrackInfo {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_ms: u64,
    pub cover_bytes: Option<Vec<u8>>,
    pub cover_mime: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaPlaybackInfo {
    pub status: PlaybackStatus,
    pub position_ms: u64,
    pub synced_at: u64,
}

pub trait MediaProvider: Send + Sync {
    fn id(&self) -> ProviderId;
    fn capabilities(&self) -> ProviderCapabilities;
    fn poll_state(
        &self,
    ) -> BoxFuture<'_, Result<(Option<MediaTrackInfo>, MediaPlaybackInfo), String>>;
    fn execute(&self, command: MediaCommand) -> BoxFuture<'_, Result<(), String>>;
}
