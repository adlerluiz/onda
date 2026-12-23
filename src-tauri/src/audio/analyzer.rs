use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::collections::VecDeque;
use std::f32::consts::PI;
use std::sync::Arc;

use crate::protocol::AudioFrame;

pub const FFT_SIZE: usize = 2048;
pub const NUM_BINS: usize = 32;
const ENERGY_HISTORY_LEN: usize = 43;
const BEAT_COOLDOWN_FRAMES: u32 = 6;

pub struct AudioAnalyzer {
    sample_rate: f32,
    fft: Arc<dyn Fft<f32>>,
    hann_window: Vec<f32>,
    ring_buffer: Vec<f32>,
    write_pos: usize,
    fft_buffer: Vec<Complex<f32>>,
    magnitudes: Vec<f32>,
    prev_bins: Vec<f32>,
    energy_history: VecDeque<f32>,
    prev_bass: f32,
    beat_cooldown: u32,
}

impl AudioAnalyzer {
    pub fn new(sample_rate: u32) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);

        let hann_window = (0..FFT_SIZE)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_SIZE - 1) as f32).cos()))
            .collect();

        Self {
            sample_rate: (sample_rate.max(8000)) as f32,
            fft,
            hann_window,
            ring_buffer: vec![0.0; FFT_SIZE],
            write_pos: 0,
            fft_buffer: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            magnitudes: vec![0.0; FFT_SIZE / 2],
            prev_bins: vec![0.0; NUM_BINS],
            energy_history: VecDeque::with_capacity(ENERGY_HISTORY_LEN),
            prev_bass: 0.0,
            beat_cooldown: 0,
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        self.sample_rate = (sample_rate.max(8000)) as f32;
    }

    pub fn push_samples(&mut self, samples: &[f32]) {
        for &s in samples {
            self.ring_buffer[self.write_pos] = s;
            self.write_pos = (self.write_pos + 1) % FFT_SIZE;
        }
    }

    pub fn compute_frame(&mut self, timestamp: u64) -> AudioFrame {
        // Compute RMS and populate FFT input buffer in chronological order with Hann window
        let mut sum_sq = 0.0_f32;
        for i in 0..FFT_SIZE {
            let idx = (self.write_pos + i) % FFT_SIZE;
            let sample = self.ring_buffer[idx];
            sum_sq += sample * sample;
            self.fft_buffer[i] = Complex::new(sample * self.hann_window[i], 0.0);
        }
        let rms = ((sum_sq / FFT_SIZE as f32).sqrt() * 1.8).clamp(0.0, 1.0);

        self.fft.process(&mut self.fft_buffer);

        // Normalize magnitudes (Hann coherent gain = 0.5, single-sided = 2/N -> 4/N)
        let norm = 4.0 / FFT_SIZE as f32;
        for (i, c) in self.fft_buffer.iter().take(FFT_SIZE / 2).enumerate() {
            self.magnitudes[i] = c.norm() * norm;
        }

        let bin_hz = self.sample_rate / FFT_SIZE as f32;
        let bass = self.band_energy(20.0, 250.0, bin_hz);
        let mid = self.band_energy(250.0, 4000.0, bin_hz);
        let treble = self.band_energy(4000.0, 16000.0, bin_hz);

        // Beat detection: energy flux + adaptive threshold on bass
        let flux = (bass - self.prev_bass).max(0.0);
        self.prev_bass = bass;

        let avg_energy = if self.energy_history.is_empty() {
            0.0
        } else {
            self.energy_history.iter().sum::<f32>() / self.energy_history.len() as f32
        };

        if self.energy_history.len() >= ENERGY_HISTORY_LEN {
            self.energy_history.pop_front();
        }
        self.energy_history.push_back(bass);

        let is_beat = if self.beat_cooldown > 0 {
            self.beat_cooldown -= 1;
            false
        } else if bass > avg_energy * 1.35 + 0.05 && flux > 0.03 {
            self.beat_cooldown = BEAT_COOLDOWN_FRAMES;
            true
        } else {
            false
        };

        // 32 logarithmic frequency bins
        let f_min = 20.0_f32;
        let f_max = (self.sample_rate * 0.5).min(16000.0).max(f_min + 1.0);
        let ratio = f_max / f_min;
        let mut bins = Vec::with_capacity(NUM_BINS);

        for i in 0..NUM_BINS {
            let f0 = f_min * ratio.powf(i as f32 / NUM_BINS as f32);
            let f1 = f_min * ratio.powf((i + 1) as f32 / NUM_BINS as f32);
            let raw = self.band_energy(f0, f1, bin_hz);
            let compressed = ((1.0 + raw * 15.0).ln() / 16.0_f32.ln()).clamp(0.0, 1.0);

            let prev = self.prev_bins[i];
            let smoothed = if compressed > prev {
                prev * 0.35 + compressed * 0.65
            } else {
                prev * 0.78 + compressed * 0.22
            }
            .clamp(0.0, 1.0);

            self.prev_bins[i] = smoothed;
            bins.push(smoothed);
        }

        AudioFrame {
            timestamp,
            rms,
            bass,
            mid,
            treble,
            is_beat,
            bins,
        }
    }

    fn band_energy(&self, low_hz: f32, high_hz: f32, bin_hz: f32) -> f32 {
        let max_bin = self.magnitudes.len().saturating_sub(1);
        let start = ((low_hz / bin_hz).floor() as usize).clamp(1, max_bin);
        let end = ((high_hz / bin_hz).ceil() as usize).clamp(start, max_bin);

        let mut peak = 0.0_f32;
        let mut sum_sq = 0.0_f32;
        let mut count = 0_usize;

        for &mag in &self.magnitudes[start..=end] {
            if mag > peak {
                peak = mag;
            }
            sum_sq += mag * mag;
            count += 1;
        }

        if count == 0 {
            return 0.0;
        }

        let band_rms = (sum_sq / count as f32).sqrt();
        (peak * 0.65 + band_rms * 0.35).clamp(0.0, 1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn generate_sine(freq_hz: f32, sample_rate: u32, len: usize, amp: f32) -> Vec<f32> {
        (0..len)
            .map(|i| amp * (2.0 * PI * freq_hz * i as f32 / sample_rate as f32).sin())
            .collect()
    }

    #[test]
    fn silence_produces_zeros() {
        let mut analyzer = AudioAnalyzer::new(48000);
        let silence = vec![0.0; FFT_SIZE];
        analyzer.push_samples(&silence);
        let frame = analyzer.compute_frame(1000);

        assert_eq!(frame.rms, 0.0);
        assert_eq!(frame.bass, 0.0);
        assert_eq!(frame.mid, 0.0);
        assert_eq!(frame.treble, 0.0);
        assert!(!frame.is_beat);
        assert_eq!(frame.bins.len(), NUM_BINS);
        assert!(frame.bins.iter().all(|&b| b == 0.0));
    }

    #[test]
    fn bass_sine_dominates_bass_band() {
        let mut analyzer = AudioAnalyzer::new(48000);
        let samples = generate_sine(100.0, 48000, FFT_SIZE, 0.8);
        analyzer.push_samples(&samples);
        let frame = analyzer.compute_frame(2000);

        assert!(frame.bass > 0.3, "expected high bass, got {}", frame.bass);
        assert!(frame.bass > frame.mid * 3.0);
        assert!(frame.bass > frame.treble * 3.0);
    }

    #[test]
    fn mid_sine_dominates_mid_band() {
        let mut analyzer = AudioAnalyzer::new(48000);
        let samples = generate_sine(1000.0, 48000, FFT_SIZE, 0.8);
        analyzer.push_samples(&samples);
        let frame = analyzer.compute_frame(3000);

        assert!(frame.mid > 0.3, "expected high mid, got {}", frame.mid);
        assert!(frame.mid > frame.bass * 3.0);
        assert!(frame.mid > frame.treble * 3.0);
    }

    #[test]
    fn treble_sine_dominates_treble_band() {
        let mut analyzer = AudioAnalyzer::new(48000);
        let samples = generate_sine(8000.0, 48000, FFT_SIZE, 0.8);
        analyzer.push_samples(&samples);
        let frame = analyzer.compute_frame(4000);

        assert!(
            frame.treble > 0.3,
            "expected high treble, got {}",
            frame.treble
        );
        assert!(frame.treble > frame.bass * 3.0);
        assert!(frame.treble > frame.mid * 3.0);
    }

    #[test]
    fn beat_triggers_on_sudden_bass_impulse() {
        let mut analyzer = AudioAnalyzer::new(48000);
        let silence = vec![0.0; FFT_SIZE];
        for t in 0..10 {
            analyzer.push_samples(&silence);
            let f = analyzer.compute_frame(t * 16);
            assert!(!f.is_beat);
        }

        let kick = generate_sine(80.0, 48000, FFT_SIZE, 0.9);
        analyzer.push_samples(&kick);
        let beat_frame = analyzer.compute_frame(200);
        assert!(beat_frame.is_beat, "expected beat on sudden 80Hz impulse");
    }
}
