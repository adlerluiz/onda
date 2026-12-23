//! Captura do áudio que sai pelos alto-falantes, com um backend por sistema.
//!
//! Regra comum a todos: nunca abrir um dispositivo de entrada. Se a saída não puder ser
//! capturada, `open` falha e a interface avisa, em vez de recorrer ao microfone.

#[cfg(target_os = "macos")]
#[path = "coreaudio.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "pulse.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "wasapi.rs"]
mod platform;
#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
#[path = "unsupported.rs"]
mod platform;

pub use platform::{Capture, is_supported, list_output_devices};

/// Amostras intercaladas por canal, no formato entregue pelo sistema.
pub enum Samples<'a> {
    F32(&'a [f32]),
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    I16(&'a [i16]),
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    U16(&'a [u16]),
}

/// Recebe `(amostras, canais, taxa de amostragem)`.
pub type SampleSink = Box<dyn FnMut(Samples<'_>, usize, u32) + Send>;
