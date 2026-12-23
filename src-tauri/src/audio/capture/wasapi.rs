//! Windows: abrir um dispositivo de saída para captura ativa o loopback do WASAPI.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use cpal::platform::DeviceInner;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, Stream, StreamConfig, StreamError};
use tracing::{info, warn};

use super::{SampleSink, Samples};

pub struct Capture {
    stream: Stream,
    sample_rate: u32,
    stale: Arc<AtomicBool>,
    device: cpal::Device,
    /// Saída escolhida nas configurações que estava ausente: volta a ser usada quando aparecer.
    awaiting: Option<String>,
    follows_default: bool,
}

pub fn is_supported() -> bool {
    true
}

pub fn list_output_devices() -> Vec<String> {
    let host = cpal::default_host();
    let Ok(devices) = host.output_devices() else {
        return Vec::new();
    };
    let mut names = BTreeSet::new();
    for dev in devices {
        if let Ok(name) = dev.name() {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                names.insert(trimmed.to_string());
            }
        }
    }
    names.into_iter().collect()
}

impl Capture {
    pub fn open(
        preferred: Option<&str>,
        new_sink: &dyn Fn() -> SampleSink,
    ) -> Result<Self, String> {
        let host = cpal::default_host();

        let mut awaiting = None;
        if let Some(target) = preferred {
            match find_output(&host, target) {
                Some(device) => match Self::open_device(device, new_sink()) {
                    Ok(capture) => return Ok(capture),
                    Err(err) => warn!("Selected output device '{target}' failed ({err})"),
                },
                None => {
                    warn!("Selected output device '{target}' not found; using default");
                    awaiting = Some(target.to_string());
                }
            }
        }

        let device = host
            .default_output_device()
            .ok_or_else(|| "No default output audio device found".to_string())?;
        let mut capture = Self::open_device(device, new_sink())?;
        capture.awaiting = awaiting;
        capture.follows_default = true;
        Ok(capture)
    }

    fn open_device(device: cpal::Device, sink: SampleSink) -> Result<Self, String> {
        let supported = device
            .default_output_config()
            .map_err(|e| format!("Failed to get output config: {e}"))?;
        let format = supported.sample_format();
        let config: StreamConfig = supported.into();
        let stale = Arc::new(AtomicBool::new(false));
        let stream = build_stream(&device, &config, format, sink, stale.clone())?;
        info!(
            "Audio loopback opened output device '{}' ({:?}, {} Hz, {} ch)",
            device.name().unwrap_or_else(|_| "unknown".to_string()),
            format,
            config.sample_rate.0,
            config.channels
        );
        Ok(Self {
            stream,
            sample_rate: config.sample_rate.0,
            stale,
            device,
            awaiting: None,
            follows_default: false,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn start(&self) -> Result<(), String> {
        self.stream.play().map_err(|e| e.to_string())
    }

    /// O som passou a sair por outro dispositivo, ou o capturado deixou de existir. Sem conferir
    /// a saída padrão, um headset que some e volta deixaria a captura presa na saída reserva,
    /// onde nada toca.
    pub fn is_stale(&self) -> bool {
        if self.stale.load(Ordering::Relaxed) {
            return true;
        }
        if !self.follows_default {
            return false;
        }
        let host = cpal::default_host();
        if let Some(target) = &self.awaiting {
            if find_output(&host, target).is_some() {
                return true;
            }
        }
        host.default_output_device()
            .is_some_and(|current| !same_device(&current, &self.device))
    }
}

fn find_output(host: &cpal::Host, name: &str) -> Option<cpal::Device> {
    host.output_devices()
        .ok()?
        .find(|device| device.name().ok().as_deref() == Some(name))
}

/// Compara o identificador do Windows, pois duas saídas podem ter o mesmo nome.
fn same_device(a: &cpal::Device, b: &cpal::Device) -> bool {
    let (DeviceInner::Wasapi(a), DeviceInner::Wasapi(b)) = (a.as_inner(), b.as_inner());
    a == b
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Usa as saídas reais da máquina; sem pelo menos duas, só confere a igualdade.
    #[test]
    fn outputs_are_compared_by_identity() {
        let host = cpal::default_host();
        let Some(default) = host.default_output_device() else {
            return;
        };
        assert!(same_device(&default, &host.default_output_device().unwrap()));
        let devices: Vec<_> = host.output_devices().unwrap().collect();
        let matches = devices.iter().filter(|d| same_device(d, &default)).count();
        assert_eq!(matches, 1);
    }

    #[test]
    fn capture_follows_the_default_output() {
        let host = cpal::default_host();
        let Some(default) = host.default_output_device() else {
            return;
        };
        let sink = || -> SampleSink { Box::new(|_, _, _| {}) };
        let Ok(capture) = Capture::open(None, &sink) else {
            return;
        };
        assert!(!capture.is_stale(), "a saída padrão não mudou");

        // Presa em outra saída, como depois de o headset sumir e voltar.
        let other = host
            .output_devices()
            .unwrap()
            .filter(|d| !same_device(d, &default))
            .find_map(|d| Capture::open_device(d, sink()).ok());
        if let Some(mut other) = other {
            assert!(!other.is_stale(), "saída escolhida pelo usuário é mantida");
            other.follows_default = true;
            assert!(other.is_stale());
        }
    }
}

fn build_stream(
    device: &cpal::Device,
    config: &StreamConfig,
    format: SampleFormat,
    mut sink: SampleSink,
    stale: Arc<AtomicBool>,
) -> Result<Stream, String> {
    let channels = config.channels.max(1) as usize;
    let rate = config.sample_rate.0;
    let err_fn = move |err| {
        warn!("Audio stream error: {err}");
        if matches!(err, StreamError::DeviceNotAvailable) {
            stale.store(true, Ordering::Relaxed);
        }
    };

    let stream = match format {
        SampleFormat::F32 => device.build_input_stream(
            config,
            move |data: &[f32], _| sink(Samples::F32(data), channels, rate),
            err_fn,
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            config,
            move |data: &[i16], _| sink(Samples::I16(data), channels, rate),
            err_fn,
            None,
        ),
        SampleFormat::U16 => device.build_input_stream(
            config,
            move |data: &[u16], _| sink(Samples::U16(data), channels, rate),
            err_fn,
            None,
        ),
        other => return Err(format!("Unsupported sample format: {other:?}")),
    };

    stream.map_err(|e| format!("Failed to build loopback stream: {e}"))
}
