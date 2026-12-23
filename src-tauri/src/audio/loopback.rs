use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;
use tracing::{debug, info, warn};

use crate::audio::analyzer::AudioAnalyzer;
use crate::audio::capture::{self, Capture, SampleSink, Samples};
use crate::protocol::AudioFrame;
use crate::state::PcmChunk;

const FRAME_INTERVAL: Duration = Duration::from_micros(16_667); // ~60 Hz
const IDLE_SLEEP: Duration = Duration::from_millis(50);

/// Intervalo entre as conferências da captura aberta (saída trocada, silêncio).
const HEALTH_INTERVAL: Duration = Duration::from_secs(2);

/// No macOS, a falta de permissão não gera erro: o sistema só entrega silêncio. Conferências
/// seguidas sem som algum, com música tocando, antes de avisar e tentar de novo.
const SILENT_CHECKS_BEFORE_NOTICE: u32 = 5;

/// Falhas seguidas antes de avisar a interface (uma troca de dispositivo falha por instantes).
const FAILURES_BEFORE_NOTICE: u32 = 2;

pub const CAPTURE_OK: u8 = 0;
pub const CAPTURE_UNSUPPORTED: u8 = 1;
pub const CAPTURE_FAILED: u8 = 2;
pub const CAPTURE_SILENT: u8 = 3;

fn initial_capture_status() -> u8 {
    if capture::is_supported() {
        CAPTURE_OK
    } else {
        CAPTURE_UNSUPPORTED
    }
}

pub const QUALITY_HIGH: u8 = 0;
pub const QUALITY_BALANCED: u8 = 1;
pub const QUALITY_ECONOMY: u8 = 2;

pub struct AudioLoopbackConfig {
    pub device_name: RwLock<Option<String>>,
    pub reload_requested: AtomicBool,
    pub mobile_quality: AtomicU8,
    /// Há música tocando segundo o player; distingue silêncio esperado de falta de permissão.
    pub playing: AtomicBool,
    capture_status: AtomicU8,
    /// Sinaliza à interface que o estado da captura mudou.
    pub capture_status_changed: tokio::sync::Notify,
}

impl Default for AudioLoopbackConfig {
    fn default() -> Self {
        Self {
            device_name: RwLock::new(None),
            reload_requested: AtomicBool::new(false),
            mobile_quality: AtomicU8::new(QUALITY_HIGH),
            playing: AtomicBool::new(false),
            capture_status: AtomicU8::new(initial_capture_status()),
            capture_status_changed: tokio::sync::Notify::new(),
        }
    }
}

impl AudioLoopbackConfig {
    pub fn new(device_name: Option<String>, mobile_stream_quality: &str) -> Self {
        Self {
            device_name: RwLock::new(device_name),
            reload_requested: AtomicBool::new(false),
            mobile_quality: AtomicU8::new(Self::quality_from_str(mobile_stream_quality)),
            playing: AtomicBool::new(false),
            capture_status: AtomicU8::new(initial_capture_status()),
            capture_status_changed: tokio::sync::Notify::new(),
        }
    }

    pub fn capture_status(&self) -> &'static str {
        match self.capture_status.load(Ordering::Relaxed) {
            CAPTURE_UNSUPPORTED => "unsupported",
            CAPTURE_FAILED => "failed",
            CAPTURE_SILENT => "silent",
            _ => "ok",
        }
    }

    fn set_capture_status(&self, status: u8) {
        if self.capture_status.swap(status, Ordering::Relaxed) != status {
            self.capture_status_changed.notify_one();
        }
    }

    /// Avisa quando há música tocando e nada é captado. Devolve `true` se a captura deve ser
    /// reaberta, para valer uma permissão concedida nesse meio tempo.
    fn check_silence(&self, heard: bool, silent_checks: &mut u32) -> bool {
        if heard {
            self.set_capture_status(CAPTURE_OK);
            return false;
        }
        if !self.playing.load(Ordering::Relaxed) {
            *silent_checks = 0;
            return false;
        }
        *silent_checks += 1;
        if *silent_checks < SILENT_CHECKS_BEFORE_NOTICE {
            return false;
        }
        self.set_capture_status(CAPTURE_SILENT);
        true
    }

    fn report_capture_failure(&self, failures: &mut u32) {
        *failures = failures.saturating_add(1);
        if *failures >= FAILURES_BEFORE_NOTICE {
            self.set_capture_status(CAPTURE_FAILED);
        }
    }

    pub fn quality_from_str(quality: &str) -> u8 {
        match quality {
            "balanced" => QUALITY_BALANCED,
            "economy" => QUALITY_ECONOMY,
            _ => QUALITY_HIGH,
        }
    }

    pub fn apply_settings(&self, device_name: Option<String>, mobile_stream_quality: &str) {
        self.mobile_quality
            .store(Self::quality_from_str(mobile_stream_quality), Ordering::Relaxed);

        let normalized = device_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Ok(mut guard) = self.device_name.write() {
            if *guard != normalized {
                *guard = normalized;
                self.reload_requested.store(true, Ordering::Relaxed);
            }
        }
    }
}

fn capture_active(fft_enabled: &AtomicBool, audio_stream_clients: &AtomicUsize) -> bool {
    fft_enabled.load(Ordering::Relaxed) || audio_stream_clients.load(Ordering::Relaxed) > 0
}

pub fn start_audio_loopback<F>(
    fft_enabled: Arc<AtomicBool>,
    pcm_tx: broadcast::Sender<PcmChunk>,
    audio_stream_clients: Arc<AtomicUsize>,
    loopback_config: Arc<AudioLoopbackConfig>,
    mut on_frame: F,
) -> JoinHandle<()>
where
    F: FnMut(AudioFrame) + Send + 'static,
{
    thread::Builder::new()
        .name("audio-loopback".to_string())
        .spawn(move || {
            if !capture::is_supported() {
                warn!("System audio capture is not supported on this system; capture disabled");
                return;
            }

            let mut analyzer = AudioAnalyzer::new(48000);
            let mut failures = 0u32;

            loop {
                if !capture_active(&fft_enabled, &audio_stream_clients) {
                    thread::sleep(IDLE_SLEEP);
                    continue;
                }

                loopback_config.reload_requested.store(false, Ordering::Relaxed);
                let (tx, rx) = mpsc::sync_channel::<Vec<f32>>(16);

                let preferred = loopback_config
                    .device_name
                    .read()
                    .ok()
                    .and_then(|name| name.clone());
                let heard = Arc::new(AtomicBool::new(false));
                let new_sink = || {
                    make_sink(
                        tx.clone(),
                        fft_enabled.clone(),
                        pcm_tx.clone(),
                        audio_stream_clients.clone(),
                        loopback_config.clone(),
                        heard.clone(),
                    )
                };
                let capture = match Capture::open(preferred.as_deref(), &new_sink) {
                    Ok(capture) => capture,
                    Err(err) => {
                        warn!("Audio loopback unavailable ({err}); retrying in 2s");
                        loopback_config.report_capture_failure(&mut failures);
                        thread::sleep(Duration::from_secs(2));
                        continue;
                    }
                };

                let sample_rate = capture.sample_rate();
                analyzer.set_sample_rate(sample_rate);
                if let Err(err) = capture.start() {
                    warn!("Failed to start audio capture stream: {err}");
                    loopback_config.report_capture_failure(&mut failures);
                    drop(capture);
                    thread::sleep(Duration::from_secs(1));
                    continue;
                }

                info!("Audio loopback capture started ({sample_rate} Hz)");
                failures = 0;
                // O aviso de silêncio só sai quando algum som for captado.
                if loopback_config.capture_status.load(Ordering::Relaxed) != CAPTURE_SILENT {
                    loopback_config.set_capture_status(CAPTURE_OK);
                }
                let mut silent_checks = 0u32;
                let mut next_health_check = Instant::now() + HEALTH_INTERVAL;
                let mut next_tick = Instant::now() + FRAME_INTERVAL;

                while capture_active(&fft_enabled, &audio_stream_clients)
                    && !loopback_config.reload_requested.load(Ordering::Relaxed)
                {
                    if Instant::now() >= next_health_check {
                        next_health_check = Instant::now() + HEALTH_INTERVAL;
                        if capture.is_stale() {
                            info!("Audio output changed; reopening the capture");
                            break;
                        }
                        if cfg!(target_os = "macos")
                            && loopback_config
                                .check_silence(heard.load(Ordering::Relaxed), &mut silent_checks)
                        {
                            break;
                        }
                    }

                    if fft_enabled.load(Ordering::Relaxed) {
                        while let Ok(samples) = rx.try_recv() {
                            analyzer.push_samples(&samples);
                        }

                        let now = Instant::now();
                        if now >= next_tick {
                            let ts = SystemTime::now()
                                .duration_since(UNIX_EPOCH)
                                .unwrap_or_default()
                                .as_millis() as u64;
                            let frame = analyzer.compute_frame(ts);
                            on_frame(frame);

                            next_tick += FRAME_INTERVAL;
                            if next_tick < now {
                                next_tick = now + FRAME_INTERVAL;
                            }
                        } else {
                            let sleep_dur =
                                next_tick.saturating_duration_since(now).min(Duration::from_millis(5));
                            thread::sleep(sleep_dur);
                        }
                    } else {
                        while rx.try_recv().is_ok() {}
                        thread::sleep(Duration::from_millis(5));
                        next_tick = Instant::now() + FRAME_INTERVAL;
                    }
                }

                debug!("Audio loopback stopped (paused or device reload requested)");
                drop(capture);
            }
        })
        .expect("spawn audio-loopback thread")
}

/// Encaminha o áudio captado para a FFT das cenas e para os celulares conectados.
fn make_sink(
    tx: SyncSender<Vec<f32>>,
    fft_enabled: Arc<AtomicBool>,
    pcm_tx: broadcast::Sender<PcmChunk>,
    audio_stream_clients: Arc<AtomicUsize>,
    loopback_config: Arc<AudioLoopbackConfig>,
    heard: Arc<AtomicBool>,
) -> SampleSink {
    Box::new(move |samples, channels, sample_rate| {
        if !heard.load(Ordering::Relaxed) && has_signal(&samples) {
            heard.store(true, Ordering::Relaxed);
        }
        if audio_stream_clients.load(Ordering::Relaxed) > 0 {
            let quality = loopback_config.mobile_quality.load(Ordering::Relaxed);
            let chunk = match samples {
                Samples::F32(data) => {
                    encode_pcm16_chunk(data, channels, sample_rate, quality, |s| {
                        (s.clamp(-1.0, 1.0) * 32767.0).round() as i16
                    })
                }
                Samples::I16(data) => {
                    encode_pcm16_chunk(data, channels, sample_rate, quality, |s| s)
                }
                Samples::U16(data) => {
                    encode_pcm16_chunk(data, channels, sample_rate, quality, |s| {
                        (s as i32 - 32768) as i16
                    })
                }
            };
            let _ = pcm_tx.send(chunk);
        }
        if fft_enabled.load(Ordering::Relaxed) {
            let _ = tx.try_send(match samples {
                Samples::F32(data) => mix_to_mono_f32(data, channels),
                Samples::I16(data) => mix_to_mono_i16(data, channels),
                Samples::U16(data) => mix_to_mono_u16(data, channels),
            });
        }
    })
}

fn has_signal(samples: &Samples<'_>) -> bool {
    match samples {
        Samples::F32(data) => data.iter().any(|s| *s != 0.0),
        Samples::I16(data) => data.iter().any(|s| *s != 0),
        Samples::U16(data) => data.iter().any(|s| *s != 32768),
    }
}

fn encode_pcm16_chunk<T: Copy>(
    data: &[T],
    src_channels: usize,
    sample_rate: u32,
    quality: u8,
    to_i16: impl Fn(T) -> i16,
) -> PcmChunk {
    let stereo_or_mono = if src_channels == 1 { 1u16 } else { 2u16 };

    match quality {
        QUALITY_BALANCED => {
            let out_rate = (sample_rate / 2).max(1);
            let frame_pairs = data.len() / (src_channels * 2);
            let mut out = Vec::with_capacity(frame_pairs * stereo_or_mono as usize * 2);
            let mut frames = data.chunks_exact(src_channels);
            while let (Some(f0), Some(f1)) = (frames.next(), frames.next()) {
                if stereo_or_mono == 1 {
                    let avg = ((to_i16(f0[0]) as i32 + to_i16(f1[0]) as i32) / 2) as i16;
                    out.extend_from_slice(&avg.to_le_bytes());
                } else {
                    let avg_l = ((to_i16(f0[0]) as i32 + to_i16(f1[0]) as i32) / 2) as i16;
                    let avg_r = ((to_i16(f0[1]) as i32 + to_i16(f1[1]) as i32) / 2) as i16;
                    out.extend_from_slice(&avg_l.to_le_bytes());
                    out.extend_from_slice(&avg_r.to_le_bytes());
                }
            }
            PcmChunk {
                sample_rate: out_rate,
                channels: stereo_or_mono,
                data: Arc::from(out),
            }
        }
        QUALITY_ECONOMY => {
            let out_rate = (sample_rate / 2).max(1);
            let frame_pairs = data.len() / (src_channels * 2);
            let mut out = Vec::with_capacity(frame_pairs * 2);
            let mut frames = data.chunks_exact(src_channels);
            let denom = (src_channels * 2) as i32;
            while let (Some(f0), Some(f1)) = (frames.next(), frames.next()) {
                let mut sum: i32 = 0;
                for &s in f0 {
                    sum += to_i16(s) as i32;
                }
                for &s in f1 {
                    sum += to_i16(s) as i32;
                }
                let avg = (sum / denom) as i16;
                out.extend_from_slice(&avg.to_le_bytes());
            }
            PcmChunk {
                sample_rate: out_rate,
                channels: 1,
                data: Arc::from(out),
            }
        }
        _ => {
            if src_channels <= 2 {
                let mut out = Vec::with_capacity(data.len() * 2);
                for &s in data {
                    out.extend_from_slice(&to_i16(s).to_le_bytes());
                }
                PcmChunk {
                    sample_rate,
                    channels: stereo_or_mono,
                    data: Arc::from(out),
                }
            } else {
                let frames = data.len() / src_channels;
                let mut out = Vec::with_capacity(frames * 4);
                for frame in data.chunks_exact(src_channels) {
                    out.extend_from_slice(&to_i16(frame[0]).to_le_bytes());
                    out.extend_from_slice(&to_i16(frame[1]).to_le_bytes());
                }
                PcmChunk {
                    sample_rate,
                    channels: 2,
                    data: Arc::from(out),
                }
            }
        }
    }
}

fn mix_to_mono_f32(data: &[f32], channels: usize) -> Vec<f32> {
    if channels == 1 {
        return data.to_vec();
    }
    data.chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

fn mix_to_mono_i16(data: &[i16], channels: usize) -> Vec<f32> {
    const SCALE: f32 = 1.0 / 32768.0;
    data.chunks_exact(channels)
        .map(|frame| frame.iter().map(|&s| s as f32 * SCALE).sum::<f32>() / channels as f32)
        .collect()
}

fn mix_to_mono_u16(data: &[u16], channels: usize) -> Vec<f32> {
    const SCALE: f32 = 1.0 / 32768.0;
    data.chunks_exact(channels)
        .map(|frame| {
            frame
                .iter()
                .map(|&s| (s as f32 - 32768.0) * SCALE)
                .sum::<f32>()
                / channels as f32
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_failure_is_reported_only_after_repeated_failures_and_recovers() {
        let config = AudioLoopbackConfig::default();
        config.set_capture_status(CAPTURE_OK);
        let mut failures = 0;

        config.report_capture_failure(&mut failures);
        assert_eq!(config.capture_status(), "ok");
        config.report_capture_failure(&mut failures);
        assert_eq!(config.capture_status(), "failed");

        config.set_capture_status(CAPTURE_OK);
        assert_eq!(config.capture_status(), "ok");
    }

    #[test]
    fn initial_status_follows_platform_support() {
        let expected = if capture::is_supported() { "ok" } else { "unsupported" };
        assert_eq!(AudioLoopbackConfig::default().capture_status(), expected);
        assert_eq!(AudioLoopbackConfig::new(None, "high").capture_status(), expected);
    }

    #[test]
    fn silence_is_reported_only_while_music_plays_and_clears_with_sound() {
        let config = AudioLoopbackConfig::default();
        config.set_capture_status(CAPTURE_OK);
        let mut checks = 0;

        for _ in 0..20 {
            assert!(!config.check_silence(false, &mut checks));
        }
        assert_eq!(config.capture_status(), "ok");

        config.playing.store(true, Ordering::Relaxed);
        for _ in 1..SILENT_CHECKS_BEFORE_NOTICE {
            assert!(!config.check_silence(false, &mut checks));
        }
        assert!(config.check_silence(false, &mut checks));
        assert_eq!(config.capture_status(), "silent");

        assert!(!config.check_silence(true, &mut checks));
        assert_eq!(config.capture_status(), "ok");
    }

    #[test]
    fn sink_feeds_scenes_and_phones_and_detects_signal() {
        let (tx, rx) = mpsc::sync_channel(4);
        let (pcm_tx, mut pcm_rx) = broadcast::channel(4);
        let heard = Arc::new(AtomicBool::new(false));
        let mut sink = make_sink(
            tx,
            Arc::new(AtomicBool::new(true)),
            pcm_tx,
            Arc::new(AtomicUsize::new(1)),
            Arc::new(AudioLoopbackConfig::default()),
            heard.clone(),
        );

        sink(Samples::F32(&[0.0; 4]), 2, 48_000);
        assert!(!heard.load(Ordering::Relaxed));
        assert_eq!(rx.try_recv().unwrap(), vec![0.0, 0.0]);
        pcm_rx.try_recv().unwrap();

        sink(Samples::F32(&[1.0, 0.0, -1.0, -1.0]), 2, 44_100);
        assert!(heard.load(Ordering::Relaxed));
        assert_eq!(rx.try_recv().unwrap(), vec![0.5, -1.0]);
        let chunk = pcm_rx.try_recv().unwrap();
        assert_eq!((chunk.sample_rate, chunk.channels), (44_100, 2));
        assert_eq!(&chunk.data[..4], &[0xff, 0x7f, 0, 0]);
    }
}
