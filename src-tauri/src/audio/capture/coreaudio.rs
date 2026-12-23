//! macOS 14.2+: grava a saída do sistema com um "process tap" do Core Audio.
//!
//! O tap entra em um dispositivo agregado privado que só contém ele, então nenhuma entrada
//! física (microfone) participa da captura. O sistema pede ao usuário a permissão de gravação
//! de áudio do sistema; sem ela, o tap entrega apenas silêncio.

use std::collections::BTreeSet;
use std::ffi::{CStr, c_char, c_void};
use std::ptr::{self, NonNull};
use std::sync::OnceLock;

use objc2::runtime::{AnyClass, AnyObject};
use objc2::AnyThread;
use objc2::rc::{Retained, autoreleasepool};
use objc2_core_audio::{
    AudioDeviceCreateIOProcID, AudioDeviceDestroyIOProcID, AudioDeviceIOProcID, AudioDeviceStart,
    AudioDeviceStop, AudioHardwareCreateAggregateDevice, AudioHardwareDestroyAggregateDevice,
    AudioObjectGetPropertyData, AudioObjectGetPropertyDataSize, AudioObjectID,
    AudioObjectPropertyAddress, AudioObjectPropertyScope, AudioObjectPropertySelector,
    CATapDescription, CATapMuteBehavior, kAudioAggregateDeviceIsPrivateKey,
    kAudioAggregateDeviceNameKey, kAudioAggregateDeviceTapAutoStartKey,
    kAudioAggregateDeviceTapListKey, kAudioAggregateDeviceUIDKey, kAudioDevicePropertyDeviceUID,
    kAudioDevicePropertyStreams, kAudioHardwarePropertyDevices, kAudioObjectPropertyElementMain,
    kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyScopeOutput,
    kAudioObjectSystemObject, kAudioSubTapDriftCompensationKey, kAudioSubTapUIDKey,
    kAudioTapPropertyFormat,
};
use objc2_core_audio_types::{
    AudioBuffer, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp,
    kAudioFormatFlagIsFloat, kAudioFormatLinearPCM,
};
use objc2_core_foundation::CFDictionary;
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSUUID};
use tracing::{info, warn};

use super::{SampleSink, Samples};

type CreateTapFn =
    unsafe extern "C-unwind" fn(Option<&CATapDescription>, *mut AudioObjectID) -> i32;
type DestroyTapFn = unsafe extern "C-unwind" fn(AudioObjectID) -> i32;

struct TapApi {
    create: CreateTapFn,
    destroy: DestroyTapFn,
}

/// As funções de tap só existem a partir do macOS 14.2. Referenciá-las diretamente impediria o
/// app inteiro de abrir em versões anteriores, por isso são buscadas em tempo de execução.
fn tap_api() -> Option<&'static TapApi> {
    static API: OnceLock<Option<TapApi>> = OnceLock::new();
    API.get_or_init(|| {
        unsafe extern "C" {
            fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        }
        const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

        AnyClass::get(c"CATapDescription")?;
        // SAFETY: nomes terminados em NUL; as assinaturas são as de AudioHardwareTapping.h.
        unsafe {
            let create = dlsym(RTLD_DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
            let destroy = dlsym(RTLD_DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
            if create.is_null() || destroy.is_null() {
                return None;
            }
            Some(TapApi {
                create: std::mem::transmute::<*mut c_void, CreateTapFn>(create),
                destroy: std::mem::transmute::<*mut c_void, DestroyTapFn>(destroy),
            })
        }
    })
    .as_ref()
}

pub fn is_supported() -> bool {
    tap_api().is_some()
}

fn check(status: i32, action: &str) -> Result<(), String> {
    if status == 0 {
        Ok(())
    } else {
        Err(format!("{action} failed (OSStatus {status})"))
    }
}

fn address(
    selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope,
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain,
    }
}

fn property_size(object: AudioObjectID, address: &AudioObjectPropertyAddress) -> Option<u32> {
    let mut size = 0u32;
    // SAFETY: ponteiros válidos durante a chamada.
    let status = unsafe {
        AudioObjectGetPropertyDataSize(
            object,
            NonNull::from(address),
            0,
            ptr::null(),
            NonNull::from(&mut size),
        )
    };
    (status == 0).then_some(size)
}

/// Lê uma propriedade de tamanho fixo.
///
/// # Safety
/// `T` precisa ser o tipo C da propriedade e aceitar o padrão de bits zerado.
unsafe fn read_property<T>(
    object: AudioObjectID,
    address: &AudioObjectPropertyAddress,
) -> Option<T> {
    let mut size = size_of::<T>() as u32;
    let mut value = std::mem::MaybeUninit::<T>::zeroed();
    // SAFETY: `value` tem `size` bytes graváveis.
    let status = unsafe {
        AudioObjectGetPropertyData(
            object,
            NonNull::from(address),
            0,
            ptr::null(),
            NonNull::from(&mut size),
            NonNull::new_unchecked(value.as_mut_ptr().cast()),
        )
    };
    // SAFETY: preenchido pelo sistema ou zerado, ambos válidos para `T`.
    (status == 0 && size as usize == size_of::<T>()).then(|| unsafe { value.assume_init() })
}

fn read_string(object: AudioObjectID, selector: AudioObjectPropertySelector) -> Option<String> {
    let address = address(selector, kAudioObjectPropertyScopeGlobal);
    // SAFETY: a propriedade devolve um CFString já retido, equivalente a NSString.
    let string = unsafe {
        let raw = read_property::<*mut NSString>(object, &address)?;
        Retained::from_raw(raw)?
    };
    Some(string.to_string())
}

/// `(nome, UID)` dos dispositivos que têm saída de som.
fn output_devices() -> Vec<(String, String)> {
    let system = kAudioObjectSystemObject as AudioObjectID;
    let list = address(kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal);
    let Some(mut size) = property_size(system, &list) else {
        return Vec::new();
    };
    let mut ids: Vec<AudioObjectID> = vec![0; size as usize / size_of::<AudioObjectID>()];
    if ids.is_empty() {
        return Vec::new();
    }
    // SAFETY: `ids` tem `size` bytes graváveis.
    let status = unsafe {
        AudioObjectGetPropertyData(
            system,
            NonNull::from(&list),
            0,
            ptr::null(),
            NonNull::from(&mut size),
            NonNull::new_unchecked(ids.as_mut_ptr().cast()),
        )
    };
    if status != 0 {
        return Vec::new();
    }
    ids.truncate(size as usize / size_of::<AudioObjectID>());

    let streams = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput);
    ids.into_iter()
        .filter(|id| property_size(*id, &streams).is_some_and(|bytes| bytes > 0))
        .filter_map(|id| {
            let name = read_string(id, kAudioObjectPropertyName)?.trim().to_string();
            let uid = read_string(id, kAudioDevicePropertyDeviceUID)?;
            (!name.is_empty()).then_some((name, uid))
        })
        .collect()
}

pub fn list_output_devices() -> Vec<String> {
    autoreleasepool(|_| output_devices())
        .into_iter()
        .map(|(name, _)| name)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

fn find_uid(preferred: Option<&str>) -> Option<String> {
    let target = preferred?;
    output_devices()
        .into_iter()
        .find_map(|(name, uid)| (name == target).then_some(uid))
}

struct ProcContext {
    sink: SampleSink,
    sample_rate: u32,
    scratch: Vec<f32>,
}

/// # Safety
/// Os dados do buffer precisam ser amostras `f32` válidas durante o uso.
unsafe fn buffer_samples(buffer: &AudioBuffer) -> &[f32] {
    if buffer.mData.is_null() {
        return &[];
    }
    // SAFETY: garantido por quem chama; o tamanho vem do próprio buffer.
    unsafe {
        std::slice::from_raw_parts(
            buffer.mData.cast::<f32>(),
            buffer.mDataByteSize as usize / size_of::<f32>(),
        )
    }
}

/// Chamado na thread de áudio do sistema com o som captado pelo tap.
unsafe extern "C-unwind" fn io_proc(
    _device: AudioObjectID,
    _now: NonNull<AudioTimeStamp>,
    input: NonNull<AudioBufferList>,
    _input_time: NonNull<AudioTimeStamp>,
    _output: NonNull<AudioBufferList>,
    _output_time: NonNull<AudioTimeStamp>,
    context: *mut c_void,
) -> i32 {
    // SAFETY: `context` é o ProcContext criado em `open`, liberado só depois de o IOProc ser
    // destruído, e o sistema chama o IOProc de uma thread por vez. A lista tem
    // `mNumberBuffers` buffers contíguos no formato float conferido em `open`.
    unsafe {
        let context = &mut *context.cast::<ProcContext>();
        let list = input.as_ptr();
        let buffers = std::slice::from_raw_parts(
            ptr::addr_of!((*list).mBuffers).cast::<AudioBuffer>(),
            (*list).mNumberBuffers as usize,
        );

        match buffers {
            [] => {}
            [only] => {
                let data = buffer_samples(only);
                if !data.is_empty() {
                    let channels = only.mNumberChannels.max(1) as usize;
                    (context.sink)(Samples::F32(data), channels, context.sample_rate);
                }
            }
            // Formato não intercalado: um buffer por canal.
            [left, right, ..] => {
                context.scratch.clear();
                for (l, r) in buffer_samples(left).iter().zip(buffer_samples(right)) {
                    context.scratch.extend_from_slice(&[*l, *r]);
                }
                if !context.scratch.is_empty() {
                    (context.sink)(Samples::F32(&context.scratch), 2, context.sample_rate);
                }
            }
        }
    }
    0
}

/// Recursos do sistema, desfeitos na ordem inversa mesmo se `open` falhar no meio.
struct Resources {
    api: &'static TapApi,
    tap: AudioObjectID,
    device: Option<AudioObjectID>,
    proc_id: AudioDeviceIOProcID,
    context: *mut ProcContext,
}

impl Drop for Resources {
    fn drop(&mut self) {
        // SAFETY: os IDs foram criados por nós; `AudioDeviceStop` e a destruição do IOProc
        // terminam antes de o contexto ser liberado.
        unsafe {
            if let Some(device) = self.device {
                if self.proc_id.is_some() {
                    AudioDeviceStop(device, self.proc_id);
                    AudioDeviceDestroyIOProcID(device, self.proc_id);
                }
                AudioHardwareDestroyAggregateDevice(device);
            }
            (self.api.destroy)(self.tap);
            if !self.context.is_null() {
                drop(Box::from_raw(self.context));
            }
        }
    }
}

pub struct Capture {
    resources: Resources,
    sample_rate: u32,
    preferred: Option<String>,
    target_uid: Option<String>,
}

fn tap_format(tap: AudioObjectID) -> Option<AudioStreamBasicDescription> {
    let address = address(kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal);
    // SAFETY: a propriedade é um AudioStreamBasicDescription, que aceita zeros.
    unsafe { read_property(tap, &address) }
}

fn key(value: &'static CStr) -> Retained<NSString> {
    NSString::from_str(&value.to_string_lossy())
}

/// Descrição do dispositivo agregado privado que contém apenas o tap.
fn aggregate_description(tap_uid: &NSString) -> Retained<NSDictionary<NSString, AnyObject>> {
    let yes = NSNumber::new_bool(true);
    let sub_tap: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::from_slices(
        &[
            &*key(kAudioSubTapUIDKey),
            &*key(kAudioSubTapDriftCompensationKey),
        ],
        &[tap_uid.as_ref(), yes.as_ref()],
    );
    let taps = NSArray::from_slice(&[&*sub_tap]);
    let name = NSString::from_str("Onda system audio");
    let uid = NSString::from_str(&format!(
        "app.playonda.capture.{}",
        NSUUID::new().UUIDString()
    ));
    NSDictionary::from_slices(
        &[
            &*key(kAudioAggregateDeviceNameKey),
            &*key(kAudioAggregateDeviceUIDKey),
            &*key(kAudioAggregateDeviceIsPrivateKey),
            &*key(kAudioAggregateDeviceTapAutoStartKey),
            &*key(kAudioAggregateDeviceTapListKey),
        ],
        &[
            name.as_ref(),
            uid.as_ref(),
            yes.as_ref(),
            yes.as_ref(),
            taps.as_ref(),
        ],
    )
}

impl Capture {
    pub fn open(
        preferred: Option<&str>,
        new_sink: &dyn Fn() -> SampleSink,
    ) -> Result<Self, String> {
        // A thread de captura não tem o autorelease pool que a thread principal tem.
        autoreleasepool(|_| Self::open_tap(preferred, new_sink))
    }

    fn open_tap(
        preferred: Option<&str>,
        new_sink: &dyn Fn() -> SampleSink,
    ) -> Result<Self, String> {
        let api = tap_api().ok_or_else(|| "macOS 14.2 or later is required".to_string())?;
        let target_uid = find_uid(preferred);
        if let (Some(name), None) = (preferred, &target_uid) {
            warn!("Selected output device '{name}' not found; capturing the whole system output");
        }

        // Lista vazia de processos excluídos: capta o som de todos os aplicativos.
        let none = NSArray::<NSNumber>::new();
        // SAFETY: argumentos dos tipos declarados nos cabeçalhos da Apple.
        let description = unsafe {
            let description = match &target_uid {
                Some(uid) => CATapDescription::initExcludingProcesses_andDeviceUID_withStream(
                    CATapDescription::alloc(),
                    &none,
                    &NSString::from_str(uid),
                    0,
                ),
                None => CATapDescription::initStereoGlobalTapButExcludeProcesses(
                    CATapDescription::alloc(),
                    &none,
                ),
            };
            description.setName(&NSString::from_str("Onda"));
            description.setPrivate(true);
            // O som continua saindo normalmente pelos alto-falantes.
            description.setMuteBehavior(CATapMuteBehavior::Unmuted);
            description
        };

        let mut tap: AudioObjectID = 0;
        // SAFETY: função obtida em `tap_api`; `tap` é gravável.
        check(
            unsafe { (api.create)(Some(&description), &mut tap) },
            "Creating the system audio tap",
        )?;
        let mut resources = Resources {
            api,
            tap,
            device: None,
            proc_id: None,
            context: ptr::null_mut(),
        };

        let format =
            tap_format(tap).ok_or_else(|| "Failed to read the tap audio format".to_string())?;
        if format.mFormatID != kAudioFormatLinearPCM
            || format.mFormatFlags & kAudioFormatFlagIsFloat == 0
            || format.mBitsPerChannel != 32
            || format.mSampleRate < 1.0
        {
            return Err(format!("Unsupported tap audio format: {format:?}"));
        }
        let sample_rate = format.mSampleRate as u32;

        // SAFETY: leitura do UUID gerado para a descrição.
        let tap_uid = unsafe { description.UUID() }.UUIDString();
        let dictionary = aggregate_description(&tap_uid);
        let mut device: AudioObjectID = 0;
        // SAFETY: NSDictionary e CFDictionary são o mesmo objeto (toll-free bridging).
        check(
            unsafe {
                let dictionary = &*Retained::as_ptr(&dictionary).cast::<CFDictionary>();
                AudioHardwareCreateAggregateDevice(dictionary, NonNull::from(&mut device))
            },
            "Creating the capture device",
        )?;
        resources.device = Some(device);

        resources.context = Box::into_raw(Box::new(ProcContext {
            sink: new_sink(),
            sample_rate,
            scratch: Vec::new(),
        }));
        // SAFETY: o contexto vive até `Resources::drop`, depois de o IOProc ser destruído.
        check(
            unsafe {
                AudioDeviceCreateIOProcID(
                    device,
                    Some(io_proc),
                    resources.context.cast(),
                    NonNull::from(&mut resources.proc_id),
                )
            },
            "Registering the capture callback",
        )?;

        info!(
            "Audio loopback opened system tap on {} ({sample_rate} Hz, {} ch)",
            if target_uid.is_some() {
                "the selected output"
            } else {
                "all outputs"
            },
            format.mChannelsPerFrame
        );
        Ok(Self {
            resources,
            sample_rate,
            preferred: preferred.map(str::to_string),
            target_uid,
        })
    }

    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    pub fn start(&self) -> Result<(), String> {
        let device = self.resources.device.unwrap_or_default();
        // SAFETY: dispositivo e IOProc criados em `open`.
        check(
            unsafe { AudioDeviceStart(device, self.resources.proc_id) },
            "Starting the capture device",
        )
    }

    /// A saída escolhida apareceu ou sumiu, ou a taxa de amostragem mudou.
    pub fn is_stale(&self) -> bool {
        let same_rate = tap_format(self.resources.tap)
            .is_some_and(|format| format.mSampleRate as u32 == self.sample_rate);
        !same_rate
            || autoreleasepool(|_| find_uid(self.preferred.as_deref())) != self.target_uid
    }
}
