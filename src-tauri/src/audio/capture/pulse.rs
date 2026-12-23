//! Linux: grava o "monitor" da saída de som via protocolo do PulseAudio, que também é
//! atendido pelo PipeWire (pipewire-pulse).

use std::collections::BTreeSet;
use std::ffi::CString;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use pulseaudio::protocol::{
    ChannelMap, ChannelPosition, RecordStreamParams, SampleFormat, SampleSpec, SinkInfo,
    stream::{BufferAttr, StreamFlags},
};
use pulseaudio::{Client, RecordStream};
use tokio::runtime::{Builder, Runtime};
use tracing::{info, warn};

use super::{SampleSink, Samples};

const CHANNELS: u8 = 2;
/// Fragmentos curtos: com o padrão do servidor as cenas reagiriam com até 2 s de atraso.
const FRAGMENT_MS: u32 = 15;
/// Um servidor de som travado não pode prender a thread de captura.
const SERVER_TIMEOUT: Duration = Duration::from_secs(3);
const WATCH_INTERVAL: Duration = Duration::from_secs(2);
const WATCH_STEP: Duration = Duration::from_millis(200);

pub struct Capture {
    /// Descartar o stream faz o servidor encerrar a gravação.
    stream: RecordStream,
    sample_rate: u32,
    stale: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
}

pub fn is_supported() -> bool {
    true
}

/// Executa `task` em outra thread e desiste após o limite de tempo.
fn with_timeout<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("pulse-request".to_string())
        .spawn(move || {
            let _ = tx.send(task());
        })
        .map_err(|e| format!("Failed to spawn audio thread: {e}"))?;
    rx.recv_timeout(SERVER_TIMEOUT)
        .map_err(|_| "The sound server did not respond".to_string())?
}

fn runtime() -> Result<Runtime, String> {
    Builder::new_current_thread()
        .build()
        .map_err(|e| format!("Failed to create runtime: {e}"))
}

fn connect() -> Result<Client, String> {
    let name = CString::new(crate::APP_NAME).unwrap_or_else(|_| c"Onda".to_owned());
    Client::from_env(name).map_err(|e| format!("PulseAudio/PipeWire is not available: {e}"))
}

fn sink_label(sink: &SinkInfo) -> String {
    sink.description
        .as_ref()
        .unwrap_or(&sink.name)
        .to_string_lossy()
        .trim()
        .to_string()
}

pub fn list_output_devices() -> Vec<String> {
    let sinks = with_timeout(|| {
        let client = connect()?;
        runtime()?
            .block_on(client.list_sinks())
            .map_err(|e| e.to_string())
    });
    match sinks {
        Ok(sinks) => sinks
            .iter()
            .map(sink_label)
            .filter(|label| !label.is_empty())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect(),
        Err(err) => {
            warn!("Failed to list output devices: {err}");
            Vec::new()
        }
    }
}

/// Saída escolhida pelo usuário ou, se ela não existir agora, a padrão do sistema.
async fn pick_sink(client: &Client, preferred: Option<&str>) -> Result<SinkInfo, String> {
    let mut sinks = client
        .list_sinks()
        .await
        .map_err(|e| format!("Failed to list outputs: {e}"))?;
    if let Some(target) = preferred {
        if let Some(index) = sinks.iter().position(|sink| sink_label(sink) == target) {
            return Ok(sinks.swap_remove(index));
        }
    }
    let default_name = client
        .server_info()
        .await
        .map_err(|e| format!("Failed to query the sound server: {e}"))?
        .default_sink_name;
    sinks
        .into_iter()
        .find(|sink| Some(&sink.name) == default_name.as_ref())
        .ok_or_else(|| "No default output audio device found".to_string())
}

async fn open_monitor(
    client: &Client,
    sink_info: &SinkInfo,
    mut sink: SampleSink,
) -> Result<(RecordStream, u32), String> {
    let monitor = sink_info
        .monitor_source_index
        .ok_or_else(|| "The output device has no monitor".to_string())?;

    // Confere no servidor que a fonte é mesmo o monitor de uma saída, e não um microfone.
    let source = client
        .source_info(monitor)
        .await
        .map_err(|e| format!("Failed to query the output monitor: {e}"))?;
    if source.monitor_of_sink_index.is_none() {
        return Err("Refusing to record: the source is not an output monitor".to_string());
    }

    let rate = source.sample_spec.sample_rate.clamp(8_000, 192_000);
    let bytes_per_frame = u32::from(CHANNELS) * 4;
    let mut samples: Vec<f32> = Vec::new();
    let params = RecordStreamParams {
        sample_spec: SampleSpec {
            format: SampleFormat::Float32Le,
            channels: CHANNELS,
            sample_rate: rate,
        },
        channel_map: ChannelMap::new([ChannelPosition::FrontLeft, ChannelPosition::FrontRight]),
        source_index: Some(source.index),
        buffer_attr: BufferAttr {
            fragment_size: rate * FRAGMENT_MS / 1000 * bytes_per_frame,
            ..Default::default()
        },
        flags: StreamFlags {
            // Só começa depois de conferir a origem do stream.
            start_corked: true,
            // Se a saída sumir, o servidor moveria a gravação para a entrada padrão (o
            // microfone). Com isto ele encerra o stream, e a captura reabre na nova saída.
            no_move: true,
            adjust_latency: true,
            ..Default::default()
        },
        ..Default::default()
    };

    let stream = client
        .create_record_stream(params, move |data: &[u8]| {
            samples.clear();
            samples.extend(
                data.chunks_exact(4)
                    .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
            );
            sink(Samples::F32(&samples), usize::from(CHANNELS), rate);
        })
        .await
        .map_err(|e| format!("Failed to record the output monitor: {e}"))?;

    // `sink()` devolve, apesar do nome, o índice da fonte conectada pelo servidor.
    if let Ok(connected) = client.source_info(stream.sink()).await {
        if connected.monitor_of_sink_index.is_none() {
            return Err("Refusing to record: the server connected an input device".to_string());
        }
    }
    Ok((stream, rate))
}

impl Capture {
    pub fn open(
        preferred: Option<&str>,
        new_sink: &dyn Fn() -> SampleSink,
    ) -> Result<Self, String> {
        let sink = new_sink();
        let target = preferred.map(str::to_string);
        let (client, stream, sample_rate, opened) = with_timeout(move || {
            let client = connect()?;
            let (stream, rate, opened) = runtime()?.block_on(async {
                let info = pick_sink(&client, target.as_deref()).await?;
                let (stream, rate) = open_monitor(&client, &info, sink).await?;
                Ok::<_, String>((stream, rate, info))
            })?;
            Ok((client, stream, rate, opened))
        })?;
        info!(
            "Audio loopback opened monitor of '{}' ({sample_rate} Hz, {CHANNELS} ch)",
            sink_label(&opened)
        );

        let stale = Arc::new(AtomicBool::new(false));
        let closed = Arc::new(AtomicBool::new(false));
        spawn_watcher(
            client,
            preferred.map(str::to_string),
            opened,
            stale.clone(),
            closed.clone(),
        )?;

        Ok(Self {
            stream,
            sample_rate,
            stale,
            closed,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn start(&self) -> Result<(), String> {
        let stream = self.stream.clone();
        with_timeout(move || {
            runtime()?
                .block_on(stream.uncork())
                .map_err(|e| format!("Failed to start recording: {e}"))
        })
    }

    /// A saída mudou (ou o servidor de som caiu) e é preciso reabrir a captura.
    pub fn is_stale(&self) -> bool {
        self.stale.load(Ordering::Relaxed)
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Relaxed);
    }
}

/// Acompanha a saída em uso em outra thread, para a consulta nunca atrasar as cenas.
fn spawn_watcher(
    client: Client,
    preferred: Option<String>,
    opened: SinkInfo,
    stale: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
) -> Result<(), String> {
    let runtime = runtime()?;
    thread::Builder::new()
        .name("pulse-watcher".to_string())
        .spawn(move || {
            loop {
                let next_check = Instant::now() + WATCH_INTERVAL;
                while Instant::now() < next_check {
                    if closed.load(Ordering::Relaxed) {
                        return;
                    }
                    thread::sleep(WATCH_STEP);
                }
                let unchanged = runtime
                    .block_on(pick_sink(&client, preferred.as_deref()))
                    .is_ok_and(|sink| sink.index == opened.index && sink.name == opened.name);
                if !unchanged {
                    stale.store(true, Ordering::Relaxed);
                    return;
                }
            }
        })
        .map(|_| ())
        .map_err(|e| format!("Failed to spawn audio watcher: {e}"))
}
