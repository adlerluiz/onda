use super::SampleSink;

pub struct Capture;

pub fn is_supported() -> bool {
    false
}

pub fn list_output_devices() -> Vec<String> {
    Vec::new()
}

impl Capture {
    pub fn open(_: Option<&str>, _: &dyn Fn() -> SampleSink) -> Result<Self, String> {
        Err("System audio capture is not supported on this platform".to_string())
    }

    pub fn sample_rate(&self) -> u32 {
        48_000
    }

    pub fn start(&self) -> Result<(), String> {
        Ok(())
    }

    pub fn is_stale(&self) -> bool {
        false
    }
}
