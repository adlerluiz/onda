use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::Manager;

use crate::protocol::{PlaybackState, PlaybackStatus, ProviderId, RepeatMode, TrackMetadata};

const MIN_LISTENED_MS: u64 = 3_000;
const COMPLETED_LISTENED_MS: u64 = 30_000;
const COMPLETED_PCT: f64 = 0.70;
const SKIPPED_MIN_DURATION_MS: u64 = 30_000;
const SKIPPED_MAX_LISTENED_MS: u64 = 20_000;
const MAX_TICK_DELTA_MS: u64 = 15_000;
const DAY_MS: u64 = 86_400_000;
/// Insights gerados por IA: só os mais recentes são mantidos.
const MAX_SAVED_INSIGHTS: i64 = 20;
pub const MAX_INSIGHT_CHARS: usize = 4_000;

const PERIOD_WHERE: &str = r#"
    started_at_ms >= ?1
    AND started_at_ms < ?2
    AND (?3 = 0 OR date(started_at_ms / 1000, 'unixepoch', 'localtime') = date('now', 'localtime'))
    AND (?4 = 0 OR date(started_at_ms / 1000, 'unixepoch', 'localtime') = date('now', '-1 day', 'localtime'))
    AND (?5 = '' OR provider = ?5)
"#;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn provider_slug(provider: ProviderId) -> &'static str {
    match provider {
        ProviderId::OsMedia => "os-media",
        ProviderId::Spotify => "spotify",
        ProviderId::Youtube => "youtube",
        ProviderId::YoutubeMusic => "youtube-music",
        ProviderId::AppleMusic => "apple-music",
        ProviderId::AmazonMusic => "amazon-music",
        ProviderId::Tidal => "tidal",
        ProviderId::Deezer => "deezer",
        ProviderId::Qobuz => "qobuz",
        ProviderId::Soundcloud => "soundcloud",
        ProviderId::Local => "local",
    }
}

fn repeat_slug(repeat: RepeatMode) -> &'static str {
    match repeat {
        RepeatMode::Off => "off",
        RepeatMode::Track => "track",
        RepeatMode::Context => "context",
    }
}

#[derive(Debug, Clone)]
struct FilterParams {
    cutoff_ms: i64,
    upper_ms: i64,
    today_only: i64,
    yesterday_only: i64,
    provider: String,
}

impl FilterParams {
    fn current(days: Option<u32>, provider: Option<String>) -> Self {
        let norm_provider = provider
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .unwrap_or_default();
        match days {
            Some(0) => Self {
                cutoff_ms: 0,
                upper_ms: i64::MAX,
                today_only: 1,
                yesterday_only: 0,
                provider: norm_provider,
            },
            Some(d) => Self {
                cutoff_ms: now_ms().saturating_sub((d as u64) * DAY_MS) as i64,
                upper_ms: i64::MAX,
                today_only: 0,
                yesterday_only: 0,
                provider: norm_provider,
            },
            None => Self {
                cutoff_ms: 0,
                upper_ms: i64::MAX,
                today_only: 0,
                yesterday_only: 0,
                provider: norm_provider,
            },
        }
    }

    fn previous(days: Option<u32>, provider: &str) -> Option<Self> {
        let now = now_ms();
        match days {
            Some(0) => Some(Self {
                cutoff_ms: 0,
                upper_ms: i64::MAX,
                today_only: 0,
                yesterday_only: 1,
                provider: provider.to_string(),
            }),
            Some(7) => Some(Self {
                cutoff_ms: now.saturating_sub(14 * DAY_MS) as i64,
                upper_ms: now.saturating_sub(7 * DAY_MS) as i64,
                today_only: 0,
                yesterday_only: 0,
                provider: provider.to_string(),
            }),
            Some(30) => Some(Self {
                cutoff_ms: now.saturating_sub(60 * DAY_MS) as i64,
                upper_ms: now.saturating_sub(30 * DAY_MS) as i64,
                today_only: 0,
                yesterday_only: 0,
                provider: provider.to_string(),
            }),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
struct ActiveSession {
    track_hash: String,
    title: String,
    artist: String,
    album: Option<String>,
    cover_url: Option<String>,
    provider: ProviderId,
    duration_ms: u64,
    listened_ms: u64,
    liked: bool,
    shuffle: bool,
    repeat_mode: RepeatMode,
    started_at_ms: u64,
    last_tick_ms: u64,
    is_playing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopTrackStat {
    pub track_hash: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub play_count: u64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopArtistStat {
    pub artist: String,
    pub play_count: u64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStat {
    pub provider: String,
    pub play_count: u64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HourStat {
    pub hour: u8,
    pub play_count: u64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeekdayStat {
    pub weekday: u8,
    pub play_count: u64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoyalArtistStat {
    pub artist: String,
    pub play_count: u64,
    pub completed_plays: u64,
    pub completion_rate: f64,
    pub total_listened_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedTrackStat {
    pub track_hash: String,
    pub title: String,
    pub artist: String,
    pub cover_url: Option<String>,
    pub skip_count: u64,
    pub play_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentPlayEvent {
    pub id: i64,
    pub track_hash: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub cover_url: Option<String>,
    pub provider: String,
    pub duration_ms: u64,
    pub listened_ms: u64,
    pub completion_pct: f64,
    pub completed: bool,
    pub skipped: bool,
    pub liked: bool,
    pub shuffle: bool,
    pub repeat_mode: String,
    pub started_at_ms: u64,
    pub ended_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryDashboard {
    pub total_plays: u64,
    pub completed_plays: u64,
    pub skipped_plays: u64,
    pub liked_plays: u64,
    pub total_listened_ms: u64,
    pub unique_tracks: u64,
    pub unique_artists: u64,
    pub prev_total_plays: Option<u64>,
    pub prev_completed_plays: Option<u64>,
    pub prev_skipped_plays: Option<u64>,
    pub prev_total_listened_ms: Option<u64>,
    pub prev_unique_artists: Option<u64>,
    pub shuffle_plays: u64,
    pub repeat_track_plays: u64,
    pub repeat_context_plays: u64,
    pub active_days: u64,
    pub current_streak_days: u64,
    pub new_tracks_count: u64,
    pub new_artists_count: u64,
    pub top_tracks: Vec<TopTrackStat>,
    pub top_artists: Vec<TopArtistStat>,
    pub by_provider: Vec<ProviderStat>,
    pub by_hour: Vec<HourStat>,
    pub by_weekday: Vec<WeekdayStat>,
    pub loyal_artists: Vec<LoyalArtistStat>,
    pub most_skipped_tracks: Vec<SkippedTrackStat>,
    pub recent_plays: Vec<RecentPlayEvent>,
}

/// Análise escrita por um assistente de IA e salva via MCP.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedInsight {
    pub id: i64,
    pub text: String,
    pub days: u32,
    pub provider: Option<String>,
    pub created_at_ms: u64,
}

pub struct TelemetryDb {
    conn: Mutex<Option<Connection>>,
    session: Mutex<Option<ActiveSession>>,
    /// Sinaliza à interface que a lista de insights mudou.
    pub insights_changed: tokio::sync::Notify,
}

impl TelemetryDb {
    pub fn empty() -> Self {
        Self {
            conn: Mutex::new(None),
            session: Mutex::new(None),
            insights_changed: tokio::sync::Notify::new(),
        }
    }

    pub fn open_for_app(app: &tauri::AppHandle) -> Result<Self, String> {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create app_data_dir {}: {e}", dir.display()))?;
        let db_path = dir.join("telemetry.db");
        Self::open_path(db_path)
    }

    pub fn open_path(db_path: PathBuf) -> Result<Self, String> {
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open telemetry.db at {}: {e}", db_path.display()))?;

        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS play_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                track_hash TEXT NOT NULL,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                album TEXT,
                cover_url TEXT,
                provider TEXT NOT NULL,
                duration_ms INTEGER NOT NULL,
                listened_ms INTEGER NOT NULL,
                completion_pct REAL NOT NULL,
                completed INTEGER NOT NULL,
                skipped INTEGER NOT NULL,
                liked INTEGER NOT NULL,
                shuffle INTEGER NOT NULL,
                repeat_mode TEXT NOT NULL,
                started_at_ms INTEGER NOT NULL,
                ended_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_play_events_started_at ON play_events(started_at_ms);
            CREATE INDEX IF NOT EXISTS idx_play_events_provider ON play_events(provider);
            CREATE INDEX IF NOT EXISTS idx_play_events_track_hash ON play_events(track_hash);
            CREATE INDEX IF NOT EXISTS idx_play_events_artist ON play_events(artist);

            CREATE TABLE IF NOT EXISTS ai_insights (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                text TEXT NOT NULL,
                days INTEGER NOT NULL,
                provider TEXT,
                created_at_ms INTEGER NOT NULL
            );
            "#,
        )
        .map_err(|e| format!("Failed to initialize telemetry.db schema: {e}"))?;

        Ok(Self {
            conn: Mutex::new(Some(conn)),
            session: Mutex::new(None),
            insights_changed: tokio::sync::Notify::new(),
        })
    }

    pub fn init_from_app(&self, app: &tauri::AppHandle) -> Result<(), String> {
        let opened = Self::open_for_app(app)?;
        let new_conn = opened.conn.lock().ok().and_then(|mut g| g.take());
        if let Ok(mut guard) = self.conn.lock() {
            *guard = new_conn;
        }
        Ok(())
    }

    /// `liked` deve ser `Some` apenas quando o valor pertence comprovadamente a `track`.
    /// Numa troca de faixa o `playback` já é da nova enquanto `track` ainda é a anterior
    /// (capa baixando), então o polling passa `None` para não sobrescrever a curtida.
    pub fn on_state_update(
        &self,
        provider: ProviderId,
        track: Option<&TrackMetadata>,
        playback: &PlaybackState,
        liked: Option<bool>,
    ) {
        let now = now_ms();
        // Tempo de anúncio não conta como tempo ouvido da música.
        let is_playing = playback.status == PlaybackStatus::Playing && playback.ad.is_none();
        let mut finished: Option<ActiveSession> = None;

        if let Ok(mut guard) = self.session.lock() {
            if let Some(ref mut current) = *guard {
                if current.is_playing {
                    let delta = now.saturating_sub(current.last_tick_ms).min(MAX_TICK_DELTA_MS);
                    current.listened_ms = current.listened_ms.saturating_add(delta);
                }
                current.last_tick_ms = now;

                match track {
                    Some(t) if t.id == current.track_hash && provider == current.provider => {
                        current.is_playing = is_playing;
                        if let Some(liked) = liked {
                            current.liked = liked;
                        }
                        current.shuffle = playback.shuffle;
                        current.repeat_mode = playback.repeat;
                        if t.duration_ms > 0 {
                            current.duration_ms = t.duration_ms;
                        }
                        if t.cover_url.is_some() {
                            current.cover_url = t.cover_url.clone();
                        }
                    }
                    Some(t) => {
                        finished = guard.take();
                        *guard = Some(ActiveSession {
                            track_hash: t.id.clone(),
                            title: t.title.clone(),
                            artist: t.artist.clone(),
                            album: t.album.clone(),
                            cover_url: t.cover_url.clone(),
                            provider,
                            duration_ms: t.duration_ms,
                            listened_ms: 0,
                            liked: liked.unwrap_or(playback.liked),
                            shuffle: playback.shuffle,
                            repeat_mode: playback.repeat,
                            started_at_ms: now,
                            last_tick_ms: now,
                            is_playing,
                        });
                    }
                    None => {
                        finished = guard.take();
                    }
                }
            } else if let Some(t) = track {
                *guard = Some(ActiveSession {
                    track_hash: t.id.clone(),
                    title: t.title.clone(),
                    artist: t.artist.clone(),
                    album: t.album.clone(),
                    cover_url: t.cover_url.clone(),
                    provider,
                    duration_ms: t.duration_ms,
                    listened_ms: 0,
                    liked: liked.unwrap_or(playback.liked),
                    shuffle: playback.shuffle,
                    repeat_mode: playback.repeat,
                    started_at_ms: now,
                    last_tick_ms: now,
                    is_playing,
                });
            }
        }

        if let Some(prev) = finished {
            self.persist_session(prev, now);
        }
    }

    pub fn flush(&self) {
        let now = now_ms();
        let taken = self.session.lock().ok().and_then(|mut g| g.take());
        if let Some(mut session) = taken {
            if session.is_playing {
                let delta = now.saturating_sub(session.last_tick_ms).min(MAX_TICK_DELTA_MS);
                session.listened_ms = session.listened_ms.saturating_add(delta);
            }
            self.persist_session(session, now);
        }
    }

    fn persist_session(&self, session: ActiveSession, ended_at_ms: u64) {
        if session.listened_ms < MIN_LISTENED_MS {
            return;
        }
        let completion_pct = if session.duration_ms > 0 {
            (session.listened_ms as f64 / session.duration_ms as f64).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let completed =
            session.listened_ms >= COMPLETED_LISTENED_MS || completion_pct >= COMPLETED_PCT;
        let skipped = session.duration_ms >= SKIPPED_MIN_DURATION_MS
            && session.listened_ms < SKIPPED_MAX_LISTENED_MS
            && !completed;

        let Ok(guard) = self.conn.lock() else {
            return;
        };
        let Some(ref conn) = *guard else {
            return;
        };

        if let Err(err) = conn.execute(
            r#"
            INSERT INTO play_events (
                track_hash, title, artist, album, cover_url, provider,
                duration_ms, listened_ms, completion_pct, completed, skipped,
                liked, shuffle, repeat_mode, started_at_ms, ended_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
            "#,
            params![
                session.track_hash,
                session.title,
                session.artist,
                session.album,
                session.cover_url,
                provider_slug(session.provider),
                session.duration_ms as i64,
                session.listened_ms as i64,
                completion_pct,
                if completed { 1i64 } else { 0i64 },
                if skipped { 1i64 } else { 0i64 },
                if session.liked { 1i64 } else { 0i64 },
                if session.shuffle { 1i64 } else { 0i64 },
                repeat_slug(session.repeat_mode),
                session.started_at_ms as i64,
                ended_at_ms as i64,
            ],
        ) {
            tracing::warn!("Failed to insert play_event: {err}");
        }
    }

    pub fn get_dashboard(
        &self,
        days: Option<u32>,
        provider: Option<String>,
    ) -> Result<TelemetryDashboard, String> {
        let guard = self
            .conn
            .lock()
            .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;

        let filter = FilterParams::current(days, provider);
        let fp = params![
            filter.cutoff_ms,
            filter.upper_ms,
            filter.today_only,
            filter.yesterday_only,
            filter.provider
        ];

        let summary_sql = format!(
            r#"
            SELECT
                COUNT(*),
                COALESCE(SUM(completed), 0),
                COALESCE(SUM(skipped), 0),
                COALESCE(SUM(liked), 0),
                COALESCE(SUM(listened_ms), 0),
                COUNT(DISTINCT track_hash),
                COUNT(DISTINCT CASE WHEN TRIM(artist) != '' THEN artist END),
                COALESCE(SUM(shuffle), 0),
                COALESCE(SUM(CASE WHEN repeat_mode = 'track' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN repeat_mode = 'context' THEN 1 ELSE 0 END), 0),
                COUNT(DISTINCT date(started_at_ms / 1000, 'unixepoch', 'localtime'))
            FROM play_events
            WHERE {PERIOD_WHERE}
            "#
        );
        let (
            total_plays,
            completed_plays,
            skipped_plays,
            liked_plays,
            total_listened_ms,
            unique_tracks,
            unique_artists,
            shuffle_plays,
            repeat_track_plays,
            repeat_context_plays,
            active_days,
        ): (u64, u64, u64, u64, u64, u64, u64, u64, u64, u64, u64) = conn
            .query_row(&summary_sql, fp, |row| {
                Ok((
                    row.get::<_, i64>(0)? as u64,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                    row.get::<_, i64>(3)? as u64,
                    row.get::<_, i64>(4)? as u64,
                    row.get::<_, i64>(5)? as u64,
                    row.get::<_, i64>(6)? as u64,
                    row.get::<_, i64>(7)? as u64,
                    row.get::<_, i64>(8)? as u64,
                    row.get::<_, i64>(9)? as u64,
                    row.get::<_, i64>(10)? as u64,
                ))
            })
            .map_err(|e| format!("Failed to query summary metrics: {e}"))?;

        let (
            prev_total_plays,
            prev_completed_plays,
            prev_skipped_plays,
            prev_total_listened_ms,
            prev_unique_artists,
        ) =
            if let Some(prev) = FilterParams::previous(days, &filter.provider) {
                let prev_sql = format!(
                    r#"
                    SELECT
                        COUNT(*),
                        COALESCE(SUM(completed), 0),
                        COALESCE(SUM(skipped), 0),
                        COALESCE(SUM(listened_ms), 0),
                        COUNT(DISTINCT CASE WHEN TRIM(artist) != '' THEN artist END)
                    FROM play_events
                    WHERE {PERIOD_WHERE}
                    "#
                );
                let (pt, pc, ps, pl, pa): (u64, u64, u64, u64, u64) = conn
                    .query_row(
                        &prev_sql,
                        params![
                            prev.cutoff_ms,
                            prev.upper_ms,
                            prev.today_only,
                            prev.yesterday_only,
                            prev.provider
                        ],
                        |row| {
                            Ok((
                                row.get::<_, i64>(0)? as u64,
                                row.get::<_, i64>(1)? as u64,
                                row.get::<_, i64>(2)? as u64,
                                row.get::<_, i64>(3)? as u64,
                                row.get::<_, i64>(4)? as u64,
                            ))
                        },
                    )
                    .map_err(|e| format!("Failed to query previous period metrics: {e}"))?;
                (Some(pt), Some(pc), Some(ps), Some(pl), Some(pa))
            } else {
                (None, None, None, None, None)
            };

        let current_streak_days = compute_streak_days(conn, &filter.provider)?;
        let new_tracks_count = count_new_entities(conn, "track_hash", false, &filter)?;
        let new_artists_count = count_new_entities(conn, "artist", true, &filter)?;

        let top_tracks_sql = format!(
            r#"
            SELECT
                track_hash,
                MAX(title) AS title,
                MAX(artist) AS artist,
                MAX(cover_url) AS cover_url,
                COUNT(*) AS play_count,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE}
            GROUP BY track_hash
            ORDER BY play_count DESC, total_listened_ms DESC
            LIMIT 10
            "#
        );
        let mut top_tracks_stmt = conn
            .prepare(&top_tracks_sql)
            .map_err(|e| format!("Failed to prepare top_tracks query: {e}"))?;
        let top_tracks = top_tracks_stmt
            .query_map(fp, |row| {
                Ok(TopTrackStat {
                    track_hash: row.get(0)?,
                    title: row.get(1)?,
                    artist: row.get(2)?,
                    cover_url: row.get(3)?,
                    play_count: row.get::<_, i64>(4)? as u64,
                    total_listened_ms: row.get::<_, i64>(5)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query top_tracks: {e}"))?
            .filter_map(Result::ok)
            .collect();

        let top_artists_sql = format!(
            r#"
            SELECT
                artist,
                COUNT(*) AS play_count,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE} AND TRIM(artist) != ''
            GROUP BY artist
            ORDER BY play_count DESC, total_listened_ms DESC
            LIMIT 10
            "#
        );
        let mut top_artists_stmt = conn
            .prepare(&top_artists_sql)
            .map_err(|e| format!("Failed to prepare top_artists query: {e}"))?;
        let top_artists = top_artists_stmt
            .query_map(fp, |row| {
                Ok(TopArtistStat {
                    artist: row.get(0)?,
                    play_count: row.get::<_, i64>(1)? as u64,
                    total_listened_ms: row.get::<_, i64>(2)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query top_artists: {e}"))?
            .filter_map(Result::ok)
            .collect();

        let by_provider_sql = format!(
            r#"
            SELECT
                provider,
                COUNT(*) AS play_count,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE}
            GROUP BY provider
            ORDER BY play_count DESC, total_listened_ms DESC
            "#
        );
        let mut by_provider_stmt = conn
            .prepare(&by_provider_sql)
            .map_err(|e| format!("Failed to prepare by_provider query: {e}"))?;
        let by_provider = by_provider_stmt
            .query_map(fp, |row| {
                Ok(ProviderStat {
                    provider: row.get(0)?,
                    play_count: row.get::<_, i64>(1)? as u64,
                    total_listened_ms: row.get::<_, i64>(2)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query by_provider: {e}"))?
            .filter_map(Result::ok)
            .collect();

        let mut by_hour: Vec<HourStat> = (0u8..24)
            .map(|hour| HourStat {
                hour,
                play_count: 0,
                total_listened_ms: 0,
            })
            .collect();
        let by_hour_sql = format!(
            r#"
            SELECT
                CAST(strftime('%H', started_at_ms / 1000, 'unixepoch', 'localtime') AS INTEGER) AS hr,
                COUNT(*) AS play_count,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE}
            GROUP BY hr
            "#
        );
        let mut by_hour_stmt = conn
            .prepare(&by_hour_sql)
            .map_err(|e| format!("Failed to prepare by_hour query: {e}"))?;
        let hour_rows = by_hour_stmt
            .query_map(fp, |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                ))
            })
            .map_err(|e| format!("Failed to query by_hour: {e}"))?;
        for row in hour_rows.flatten() {
            if (0..24).contains(&row.0) {
                let idx = row.0 as usize;
                by_hour[idx].play_count = row.1;
                by_hour[idx].total_listened_ms = row.2;
            }
        }

        let mut by_weekday: Vec<WeekdayStat> = (0u8..7)
            .map(|weekday| WeekdayStat {
                weekday,
                play_count: 0,
                total_listened_ms: 0,
            })
            .collect();
        let by_weekday_sql = format!(
            r#"
            SELECT
                CAST(strftime('%w', started_at_ms / 1000, 'unixepoch', 'localtime') AS INTEGER) AS wd,
                COUNT(*) AS play_count,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE}
            GROUP BY wd
            "#
        );
        let mut by_weekday_stmt = conn
            .prepare(&by_weekday_sql)
            .map_err(|e| format!("Failed to prepare by_weekday query: {e}"))?;
        let wd_rows = by_weekday_stmt
            .query_map(fp, |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                ))
            })
            .map_err(|e| format!("Failed to query by_weekday: {e}"))?;
        for row in wd_rows.flatten() {
            if (0..7).contains(&row.0) {
                let idx = row.0 as usize;
                by_weekday[idx].play_count = row.1;
                by_weekday[idx].total_listened_ms = row.2;
            }
        }

        let loyal_artists_sql = format!(
            r#"
            SELECT
                artist,
                COUNT(*) AS play_count,
                COALESCE(SUM(completed), 0) AS completed_plays,
                COALESCE(AVG(completed), 0.0) AS completion_rate,
                COALESCE(SUM(listened_ms), 0) AS total_listened_ms
            FROM play_events
            WHERE {PERIOD_WHERE} AND TRIM(artist) != ''
            GROUP BY artist
            HAVING COUNT(*) >= 2
            ORDER BY completion_rate DESC, total_listened_ms DESC, play_count DESC
            LIMIT 5
            "#
        );
        let mut loyal_stmt = conn
            .prepare(&loyal_artists_sql)
            .map_err(|e| format!("Failed to prepare loyal_artists query: {e}"))?;
        let loyal_artists = loyal_stmt
            .query_map(fp, |row| {
                Ok(LoyalArtistStat {
                    artist: row.get(0)?,
                    play_count: row.get::<_, i64>(1)? as u64,
                    completed_plays: row.get::<_, i64>(2)? as u64,
                    completion_rate: row.get(3)?,
                    total_listened_ms: row.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query loyal_artists: {e}"))?
            .filter_map(Result::ok)
            .collect();

        let skipped_sql = format!(
            r#"
            SELECT
                track_hash,
                MAX(title) AS title,
                MAX(artist) AS artist,
                MAX(cover_url) AS cover_url,
                COALESCE(SUM(skipped), 0) AS skip_count,
                COUNT(*) AS play_count
            FROM play_events
            WHERE {PERIOD_WHERE}
            GROUP BY track_hash
            HAVING skip_count > 0
            ORDER BY skip_count DESC, play_count DESC
            LIMIT 5
            "#
        );
        let mut skipped_stmt = conn
            .prepare(&skipped_sql)
            .map_err(|e| format!("Failed to prepare most_skipped_tracks query: {e}"))?;
        let most_skipped_tracks = skipped_stmt
            .query_map(fp, |row| {
                Ok(SkippedTrackStat {
                    track_hash: row.get(0)?,
                    title: row.get(1)?,
                    artist: row.get(2)?,
                    cover_url: row.get(3)?,
                    skip_count: row.get::<_, i64>(4)? as u64,
                    play_count: row.get::<_, i64>(5)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query most_skipped_tracks: {e}"))?
            .filter_map(Result::ok)
            .collect();

        let recent_plays = query_play_events(conn, &filter, Some(20))?;

        Ok(TelemetryDashboard {
            total_plays,
            completed_plays,
            skipped_plays,
            liked_plays,
            total_listened_ms,
            unique_tracks,
            unique_artists,
            prev_total_plays,
            prev_completed_plays,
            prev_skipped_plays,
            prev_total_listened_ms,
            prev_unique_artists,
            shuffle_plays,
            repeat_track_plays,
            repeat_context_plays,
            active_days,
            current_streak_days,
            new_tracks_count,
            new_artists_count,
            top_tracks,
            top_artists,
            by_provider,
            by_hour,
            by_weekday,
            loyal_artists,
            most_skipped_tracks,
            recent_plays,
        })
    }

    pub fn export_data(
        &self,
        format: &str,
        days: Option<u32>,
        provider: Option<String>,
    ) -> Result<String, String> {
        let guard = self
            .conn
            .lock()
            .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;

        let filter = FilterParams::current(days, provider);
        let rows = query_play_events(conn, &filter, None)?;

        if format.trim().eq_ignore_ascii_case("csv") {
            let mut csv = String::from(
                "id,trackHash,title,artist,album,coverUrl,provider,durationMs,listenedMs,completionPct,completed,skipped,liked,shuffle,repeatMode,startedAtMs,endedAtMs\n",
            );
            for r in rows {
                let line = [
                    r.id.to_string(),
                    csv_escape(&r.track_hash),
                    csv_escape(&r.title),
                    csv_escape(&r.artist),
                    csv_escape(r.album.as_deref().unwrap_or("")),
                    csv_escape(r.cover_url.as_deref().unwrap_or("")),
                    csv_escape(&r.provider),
                    r.duration_ms.to_string(),
                    r.listened_ms.to_string(),
                    format!("{:.4}", r.completion_pct),
                    r.completed.to_string(),
                    r.skipped.to_string(),
                    r.liked.to_string(),
                    r.shuffle.to_string(),
                    csv_escape(&r.repeat_mode),
                    r.started_at_ms.to_string(),
                    r.ended_at_ms.to_string(),
                ]
                .join(",");
                csv.push_str(&line);
                csv.push('\n');
            }
            Ok(csv)
        } else {
            serde_json::to_string_pretty(&rows)
                .map_err(|e| format!("Failed to serialize telemetry export: {e}"))
        }
    }

    pub fn clear_all(&self) -> Result<(), String> {
        if let Ok(mut session_guard) = self.session.lock() {
            *session_guard = None;
        }
        let guard = self
            .conn
            .lock()
            .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;
        conn.execute_batch("BEGIN; DELETE FROM play_events; DELETE FROM ai_insights; COMMIT;")
            .map_err(|e| format!("Failed to clear telemetry data: {e}"))?;
        Ok(())
    }

    /// Valida e salva um insight. O texto vem de fora (MCP): é tratado como texto puro.
    pub fn save_insight(
        &self,
        text: &str,
        days: u32,
        provider: Option<&str>,
    ) -> Result<SavedInsight, String> {
        let clean: String = text
            .replace("\r\n", "\n")
            .chars()
            .filter(|c| *c == '\n' || !c.is_control())
            .collect();
        let clean = clean.trim();
        if clean.is_empty() {
            return Err("text must not be empty".to_string());
        }
        let length = clean.chars().count();
        if length > MAX_INSIGHT_CHARS {
            return Err(format!(
                "text is too long ({length} characters); the limit is {MAX_INSIGHT_CHARS}"
            ));
        }

        let created_at_ms = now_ms();
        let id = {
            let guard = self
                .conn
                .lock()
                .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
            let conn = guard
                .as_ref()
                .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;
            conn.execute(
                "INSERT INTO ai_insights (text, days, provider, created_at_ms) VALUES (?1, ?2, ?3, ?4)",
                params![clean, days, provider, created_at_ms as i64],
            )
            .map_err(|e| format!("Failed to save insight: {e}"))?;
            let id = conn.last_insert_rowid();
            conn.execute(
                "DELETE FROM ai_insights WHERE id NOT IN (SELECT id FROM ai_insights ORDER BY id DESC LIMIT ?1)",
                params![MAX_SAVED_INSIGHTS],
            )
            .map_err(|e| format!("Failed to prune old insights: {e}"))?;
            id
        };
        self.insights_changed.notify_one();

        Ok(SavedInsight {
            id,
            text: clean.to_string(),
            days,
            provider: provider.map(str::to_string),
            created_at_ms,
        })
    }

    /// Insights salvos, do mais recente para o mais antigo.
    pub fn list_insights(&self) -> Result<Vec<SavedInsight>, String> {
        let guard = self
            .conn
            .lock()
            .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;
        let mut stmt = conn
            .prepare("SELECT id, text, days, provider, created_at_ms FROM ai_insights ORDER BY id DESC")
            .map_err(|e| format!("Failed to prepare insights query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SavedInsight {
                    id: row.get(0)?,
                    text: row.get(1)?,
                    days: row.get(2)?,
                    provider: row.get(3)?,
                    created_at_ms: row.get::<_, i64>(4)? as u64,
                })
            })
            .map_err(|e| format!("Failed to query insights: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read insights: {e}"))?;
        Ok(rows)
    }

    pub fn delete_insight(&self, id: i64) -> Result<(), String> {
        let guard = self
            .conn
            .lock()
            .map_err(|_| "TelemetryDb mutex poisoned".to_string())?;
        let conn = guard
            .as_ref()
            .ok_or_else(|| "TelemetryDb is not initialized".to_string())?;
        conn.execute("DELETE FROM ai_insights WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete insight: {e}"))?;
        Ok(())
    }
}

fn compute_streak_days(conn: &Connection, provider: &str) -> Result<u64, String> {
    let mut stmt = conn
        .prepare(
            r#"
            SELECT DISTINCT
                CAST(julianday(date('now', 'localtime')) - julianday(date(started_at_ms / 1000, 'unixepoch', 'localtime')) AS INTEGER) AS days_ago
            FROM play_events
            WHERE (?1 = '' OR provider = ?1)
            ORDER BY days_ago ASC
            "#,
        )
        .map_err(|e| format!("Failed to prepare streak query: {e}"))?;

    let days_ago: Vec<i64> = stmt
        .query_map(params![provider], |row| row.get::<_, i64>(0))
        .map_err(|e| format!("Failed to query streak days: {e}"))?
        .filter_map(Result::ok)
        .filter(|&d| d >= 0)
        .collect();

    let Some(&first) = days_ago.first() else {
        return Ok(0);
    };
    if first > 1 {
        return Ok(0);
    }

    let mut expected = first;
    let mut streak = 0u64;
    for d in days_ago {
        if d == expected {
            streak += 1;
            expected += 1;
        } else if d > expected {
            break;
        }
    }
    Ok(streak)
}

fn count_new_entities(
    conn: &Connection,
    column: &str,
    non_empty_only: bool,
    filter: &FilterParams,
) -> Result<u64, String> {
    let extra_where = if non_empty_only {
        format!(" AND TRIM({column}) != ''")
    } else {
        String::new()
    };
    let sql = format!(
        r#"
        SELECT COUNT(*) FROM (
            SELECT {column}, MIN(started_at_ms) AS first_ms
            FROM play_events
            WHERE (?5 = '' OR provider = ?5){extra_where}
            GROUP BY {column}
            HAVING first_ms >= ?1
              AND first_ms < ?2
              AND (?3 = 0 OR date(first_ms / 1000, 'unixepoch', 'localtime') = date('now', 'localtime'))
              AND (?4 = 0 OR date(first_ms / 1000, 'unixepoch', 'localtime') = date('now', '-1 day', 'localtime'))
        )
        "#
    );
    let count: i64 = conn
        .query_row(
            &sql,
            params![
                filter.cutoff_ms,
                filter.upper_ms,
                filter.today_only,
                filter.yesterday_only,
                filter.provider
            ],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to count new {column}: {e}"))?;
    Ok(count.max(0) as u64)
}

fn query_play_events(
    conn: &Connection,
    filter: &FilterParams,
    limit: Option<usize>,
) -> Result<Vec<RecentPlayEvent>, String> {
    let limit_clause = match limit {
        Some(n) => format!("LIMIT {n}"),
        None => String::new(),
    };
    let sql = format!(
        r#"
        SELECT
            id, track_hash, title, artist, album, cover_url, provider,
            duration_ms, listened_ms, completion_pct, completed, skipped, liked,
            shuffle, repeat_mode, started_at_ms, ended_at_ms
        FROM play_events
        WHERE {PERIOD_WHERE}
        ORDER BY started_at_ms DESC, id DESC
        {limit_clause}
        "#
    );
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare play_events query: {e}"))?;
    let rows = stmt
        .query_map(
            params![
                filter.cutoff_ms,
                filter.upper_ms,
                filter.today_only,
                filter.yesterday_only,
                filter.provider
            ],
            |row| {
                Ok(RecentPlayEvent {
                    id: row.get(0)?,
                    track_hash: row.get(1)?,
                    title: row.get(2)?,
                    artist: row.get(3)?,
                    album: row.get(4)?,
                    cover_url: row.get(5)?,
                    provider: row.get(6)?,
                    duration_ms: row.get::<_, i64>(7)? as u64,
                    listened_ms: row.get::<_, i64>(8)? as u64,
                    completion_pct: row.get(9)?,
                    completed: row.get::<_, i64>(10)? != 0,
                    skipped: row.get::<_, i64>(11)? != 0,
                    liked: row.get::<_, i64>(12)? != 0,
                    shuffle: row.get::<_, i64>(13)? != 0,
                    repeat_mode: row.get(14)?,
                    started_at_ms: row.get::<_, i64>(15)? as u64,
                    ended_at_ms: row.get::<_, i64>(16)? as u64,
                })
            },
        )
        .map_err(|e| format!("Failed to query play_events: {e}"))?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

fn csv_escape(val: &str) -> String {
    if val.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", val.replace('"', "\"\""))
    } else {
        val.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str) -> TrackMetadata {
        TrackMetadata {
            id: id.to_string(),
            title: format!("title-{id}"),
            artist: "artist".to_string(),
            album: None,
            cover_url: None,
            duration_ms: 200_000,
            palette: crate::media::palette::default_palette(),
            lyrics: None,
        }
    }

    fn playing(liked: bool) -> PlaybackState {
        PlaybackState {
            status: PlaybackStatus::Playing,
            liked,
            ..PlaybackState::default()
        }
    }

    fn listen(db: &TelemetryDb) {
        db.session.lock().unwrap().as_mut().unwrap().listened_ms = 40_000;
    }

    fn saved_likes(db: &TelemetryDb) -> Vec<(String, bool)> {
        let guard = db.conn.lock().unwrap();
        let conn = guard.as_ref().unwrap();
        let mut stmt = conn
            .prepare("SELECT track_hash, liked FROM play_events ORDER BY id")
            .unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? == 1)))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn insights_are_validated_pruned_and_cleared() {
        let db = TelemetryDb::open_path(PathBuf::from(":memory:")).unwrap();
        assert!(db.save_insight(" \n ", 7, None).is_err());
        assert!(db.save_insight(&"é".repeat(MAX_INSIGHT_CHARS + 1), 7, None).is_err());
        assert!(db.save_insight(&"é".repeat(MAX_INSIGHT_CHARS), 7, None).is_ok());

        let saved = db
            .save_insight("  a\r\n- b\u{1b}[31m\0  ", 30, Some("spotify"))
            .unwrap();
        assert_eq!(saved.text, "a\n- b[31m");

        for i in 0..25 {
            db.save_insight(&format!("insight {i}"), 0, None).unwrap();
        }
        let all = db.list_insights().unwrap();
        assert_eq!(all.len(), MAX_SAVED_INSIGHTS as usize);
        assert_eq!(all[0].text, "insight 24");

        db.delete_insight(all[0].id).unwrap();
        assert_eq!(db.list_insights().unwrap()[0].text, "insight 23");

        db.clear_all().unwrap();
        assert!(db.list_insights().unwrap().is_empty());
    }

    /// Anúncio tocando antes ou no meio da música não vira tempo ouvido da música.
    #[test]
    fn ad_time_is_not_listening_time() {
        let db = TelemetryDb::open_path(PathBuf::from(":memory:")).unwrap();
        let p = ProviderId::Youtube;
        let t = track("a");
        let rewind = |db: &TelemetryDb| {
            let mut guard = db.session.lock().unwrap();
            guard.as_mut().unwrap().last_tick_ms -= 10_000;
        };
        let listened = |db: &TelemetryDb| db.session.lock().unwrap().as_ref().unwrap().listened_ms;

        let mut ad = playing(false);
        ad.ad = Some(crate::protocol::AdState {
            position_ms: 1_000,
            duration_ms: 15_000,
            skippable: false,
            skip_in_ms: Some(4_000),
            index: Some(1),
            count: Some(2),
        });
        db.on_state_update(p, Some(&t), &ad, None);
        rewind(&db);
        db.on_state_update(p, Some(&t), &ad, None);
        rewind(&db);
        db.on_state_update(p, Some(&t), &playing(false), None);
        assert_eq!(listened(&db), 0, "os 10 s seguintes ao anúncio ainda eram anúncio");

        rewind(&db);
        db.on_state_update(p, Some(&t), &playing(false), None);
        assert_eq!(listened(&db), 10_000);
    }

    #[test]
    fn previous_period_counts_its_own_artists() {
        let db = TelemetryDb::open_path(PathBuf::from(":memory:")).unwrap();
        let p = ProviderId::Spotify;
        for (id, artist) in [("a", "x"), ("b", "y"), ("c", "y"), ("d", "z")] {
            let mut t = track(id);
            t.artist = artist.to_string();
            db.on_state_update(p, Some(&t), &playing(false), Some(false));
            listen(&db);
        }
        db.flush();
        // "a", "b" e "c" (dois artistas) vão para a semana anterior; "d" fica na atual.
        let ten_days_ago = (now_ms() - 10 * DAY_MS) as i64;
        db.conn
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute(
                "UPDATE play_events SET started_at_ms = ?1, ended_at_ms = ?1 WHERE track_hash != 'd'",
                params![ten_days_ago],
            )
            .unwrap();

        let week = db.get_dashboard(Some(7), None).unwrap();
        assert_eq!((week.unique_artists, week.prev_unique_artists), (1, Some(2)));
        assert_eq!(db.get_dashboard(None, None).unwrap().prev_unique_artists, None);
    }

    #[test]
    fn like_is_saved_for_the_right_track() {
        let db = TelemetryDb::open_path(PathBuf::from(":memory:")).unwrap();
        let p = ProviderId::YoutubeMusic;
        let (a, b) = (track("a"), track("b"));

        // "a" é curtida no meio da reprodução.
        db.on_state_update(p, Some(&a), &playing(false), Some(false));
        db.on_state_update(p, Some(&a), &playing(true), Some(true));
        listen(&db);
        // Troca de faixa: playback já é de "b" (não curtida), track ainda é "a".
        db.on_state_update(p, Some(&a), &playing(false), None);
        db.on_state_update(p, Some(&b), &playing(false), Some(false));
        listen(&db);
        // Curtiu e desfez: vale o último estado.
        db.on_state_update(p, Some(&b), &playing(true), Some(true));
        db.on_state_update(p, Some(&b), &playing(false), Some(false));
        db.flush();

        assert_eq!(
            saved_likes(&db),
            vec![("a".to_string(), true), ("b".to_string(), false)]
        );
    }
}
