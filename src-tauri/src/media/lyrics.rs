use std::collections::HashMap;
use std::time::Duration;

use serde::Deserialize;
use tokio::sync::RwLock;

use crate::protocol::LyricLine;

/// Parses LRC-formatted synchronized lyrics into a time-sorted `Vec<LyricLine>`.
pub fn parse_lrc(lrc: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();

    for raw_line in lrc.lines() {
        let mut rest = raw_line.trim();
        if rest.is_empty() {
            continue;
        }

        let mut timestamps = Vec::new();
        while let Some(after_open) = rest.strip_prefix('[') {
            let Some(close_idx) = after_open.find(']') else {
                break;
            };
            let tag = &after_open[..close_idx];
            if let Some(time_ms) = parse_lrc_timestamp(tag) {
                timestamps.push(time_ms);
                rest = after_open[close_idx + 1..].trim_start();
            } else {
                // Non-timestamp tag such as [ar:...], [ti:...], etc.
                timestamps.clear();
                rest = "";
                break;
            }
        }

        let text = rest.trim();
        if timestamps.is_empty() || text.is_empty() {
            continue;
        }

        for time_ms in timestamps {
            lines.push(LyricLine {
                time_ms,
                text: text.to_string(),
            });
        }
    }

    lines.sort_by_key(|line| line.time_ms);
    lines
}

fn parse_lrc_timestamp(tag: &str) -> Option<u64> {
    let (min_str, sec_part) = tag.split_once(':')?;
    if min_str.is_empty() || !min_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let minutes: u64 = min_str.parse().ok()?;

    let (seconds, millis) = if let Some((sec_str, frac_str)) = sec_part.split_once('.') {
        if sec_str.is_empty()
            || !sec_str.bytes().all(|b| b.is_ascii_digit())
            || frac_str.is_empty()
            || !frac_str.bytes().all(|b| b.is_ascii_digit())
        {
            return None;
        }
        let sec: u64 = sec_str.parse().ok()?;
        let ms: u64 = match frac_str.len() {
            1 => frac_str.parse::<u64>().ok()? * 100,
            2 => frac_str.parse::<u64>().ok()? * 10,
            3 => frac_str.parse::<u64>().ok()?,
            _ => frac_str[..3].parse::<u64>().ok()?,
        };
        (sec, ms)
    } else {
        if sec_part.is_empty() || !sec_part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        (sec_part.parse::<u64>().ok()?, 0)
    };

    Some(minutes * 60_000 + seconds * 1_000 + millis)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrcLibResponse {
    synced_lyrics: Option<String>,
}

pub struct LyricsService {
    client: reqwest::Client,
    cache: RwLock<HashMap<String, Option<Vec<LyricLine>>>>,
}

impl Default for LyricsService {
    fn default() -> Self {
        Self::new()
    }
}

impl LyricsService {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .user_agent("music-visualizer/0.1.0")
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            client,
            cache: RwLock::new(HashMap::new()),
        }
    }

    pub async fn get_lyrics(
        &self,
        artist: &str,
        title: &str,
        album: Option<&str>,
        duration_ms: u64,
    ) -> Option<Vec<LyricLine>> {
        let artist_norm = artist.trim();
        let title_norm = title.trim();
        if artist_norm.is_empty() || title_norm.is_empty() {
            return None;
        }

        let cache_key = format!(
            "{}::{}",
            artist_norm.to_lowercase(),
            title_norm.to_lowercase()
        );

        if let Some(cached) = self.cache.read().await.get(&cache_key) {
            return cached.clone();
        }

        let fetched = self
            .fetch_from_lrclib(artist_norm, title_norm, album, duration_ms)
            .await;

        self.cache.write().await.insert(cache_key, fetched.clone());
        fetched
    }

    async fn fetch_from_lrclib(
        &self,
        artist: &str,
        title: &str,
        album: Option<&str>,
        duration_ms: u64,
    ) -> Option<Vec<LyricLine>> {
        let clean_artist = artist
            .trim()
            .strip_suffix(" - Topic")
            .unwrap_or(artist)
            .trim();

        let mut params: Vec<(&str, String)> = vec![
            ("artist_name", clean_artist.to_string()),
            ("track_name", title.to_string()),
        ];

        if let Some(album_name) = album.map(str::trim).filter(|s| !s.is_empty()) {
            params.push(("album_name", album_name.to_string()));
        }

        if duration_ms > 0 {
            params.push(("duration", (duration_ms / 1_000).to_string()));
        }

        if let Ok(response) = self
            .client
            .get("https://lrclib.net/api/get")
            .query(&params)
            .send()
            .await
        {
            if response.status().is_success() {
                if let Ok(payload) = response.json::<LrcLibResponse>().await {
                    if let Some(synced) = payload.synced_lyrics {
                        let parsed = parse_lrc(&synced);
                        if !parsed.is_empty() {
                            return Some(parsed);
                        }
                    }
                }
            }
        }

        let search_resp = self
            .client
            .get("https://lrclib.net/api/search")
            .query(&[("artist_name", clean_artist), ("track_name", title)])
            .send()
            .await
            .ok()?;

        if !search_resp.status().is_success() {
            return None;
        }

        let results: Vec<LrcLibResponse> = search_resp.json().await.ok()?;
        for item in results {
            if let Some(synced) = item.synced_lyrics {
                let parsed = parse_lrc(&synced);
                if !parsed.is_empty() {
                    return Some(parsed);
                }
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_standard_and_three_digit_lrc_lines() {
        let input = "\
[ar:Some Artist]
[ti:Some Title]
[00:12.34]First line
[01:02.345]Second line
[02:05]Third line
";
        let lines = parse_lrc(input);
        assert_eq!(lines.len(), 3);
        assert_eq!(
            lines[0],
            LyricLine {
                time_ms: 12_340,
                text: "First line".to_string()
            }
        );
        assert_eq!(
            lines[1],
            LyricLine {
                time_ms: 62_345,
                text: "Second line".to_string()
            }
        );
        assert_eq!(
            lines[2],
            LyricLine {
                time_ms: 125_000,
                text: "Third line".to_string()
            }
        );
    }

    #[test]
    fn parses_multiple_timestamps_and_sorts_chronologically() {
        let input = "\
[00:30.00][00:10.50]Repeated chorus
[00:20.00]Verse line
[00:25.00]
";
        let lines = parse_lrc(input);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].time_ms, 10_500);
        assert_eq!(lines[0].text, "Repeated chorus");
        assert_eq!(lines[1].time_ms, 20_000);
        assert_eq!(lines[1].text, "Verse line");
        assert_eq!(lines[2].time_ms, 30_000);
        assert_eq!(lines[2].text, "Repeated chorus");
    }

    #[test]
    fn ignores_invalid_tags_and_empty_input() {
        assert!(parse_lrc("").is_empty());
        assert!(parse_lrc("[ar:Artist]\n[offset:100]\nPlain text without timestamp").is_empty());
    }
}
