use std::collections::HashMap;

use image::imageops::FilterType;

use crate::protocol::ColorPalette;

pub fn default_palette() -> ColorPalette {
    ColorPalette {
        dominant: "#1e1e2e".to_string(),
        vibrant: "#89b4fa".to_string(),
        muted: "#585b70".to_string(),
        text_on_dominant: "#ffffff".to_string(),
    }
}

pub fn extract_palette(bytes: &[u8]) -> Result<ColorPalette, String> {
    let img = image::load_from_memory(bytes)
        .map_err(|e| format!("Failed to decode cover image: {e}"))?;
    let thumb = img.resize_exact(64, 64, FilterType::Triangle).to_rgb8();

    let mut buckets: HashMap<(u8, u8, u8), (u32, u64, u64, u64)> = HashMap::new();
    for pixel in thumb.pixels() {
        let [r, g, b] = pixel.0;
        let key = (r >> 4, g >> 4, b >> 4);
        let entry = buckets.entry(key).or_insert((0, 0, 0, 0));
        entry.0 += 1;
        entry.1 += r as u64;
        entry.2 += g as u64;
        entry.3 += b as u64;
    }

    if buckets.is_empty() {
        return Ok(default_palette());
    }

    struct Cluster {
        rgb: (u8, u8, u8),
        count: u32,
        sat: f32,
        lum: f32,
    }

    let clusters: Vec<Cluster> = buckets
        .into_values()
        .map(|(count, sr, sg, sb)| {
            let r = (sr / count as u64) as u8;
            let g = (sg / count as u64) as u8;
            let b = (sb / count as u64) as u8;
            let (sat, lum) = rgb_saturation_and_luma(r, g, b);
            Cluster {
                rgb: (r, g, b),
                count,
                sat,
                lum,
            }
        })
        .collect();

    // Prefer non-extreme (not near-black or near-white) clusters for dominant if available.
    let dominant_cluster = clusters
        .iter()
        .filter(|c| c.lum > 0.06 && c.lum < 0.94)
        .max_by_key(|c| c.count)
        .or_else(|| clusters.iter().max_by_key(|c| c.count))
        .expect("clusters is non-empty");

    let vibrant_cluster = clusters
        .iter()
        .filter(|c| c.lum > 0.10 && c.lum < 0.88)
        .max_by(|a, b| {
            let score_a = a.sat * (a.count as f32).sqrt();
            let score_b = b.sat * (b.count as f32).sqrt();
            score_a.total_cmp(&score_b)
        })
        .unwrap_or(dominant_cluster);

    let muted_cluster = clusters
        .iter()
        .filter(|c| c.sat >= 0.08 && c.sat <= 0.45 && c.lum >= 0.15 && c.lum <= 0.75)
        .max_by_key(|c| c.count);

    let muted_rgb = match muted_cluster {
        Some(c) => c.rgb,
        None => desaturate_and_soften(dominant_cluster.rgb),
    };

    let (dr, dg, db) = dominant_cluster.rgb;
    let text_on_dominant = contrasting_text_color(dr, dg, db).to_string();

    Ok(ColorPalette {
        dominant: format_hex(dr, dg, db),
        vibrant: format_hex(vibrant_cluster.rgb.0, vibrant_cluster.rgb.1, vibrant_cluster.rgb.2),
        muted: format_hex(muted_rgb.0, muted_rgb.1, muted_rgb.2),
        text_on_dominant,
    })
}

fn format_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

fn linearize_srgb(channel: u8) -> f32 {
    let c = channel as f32 / 255.0;
    if c <= 0.03928 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

/// WCAG 2.1 relative luminance in `[0.0, 1.0]`.
pub fn wcag_relative_luminance(r: u8, g: u8, b: u8) -> f32 {
    0.2126 * linearize_srgb(r) + 0.7152 * linearize_srgb(g) + 0.0722 * linearize_srgb(b)
}

/// Returns `"#000000"` or `"#ffffff"` for maximum WCAG contrast against `(r, g, b)`.
pub fn contrasting_text_color(r: u8, g: u8, b: u8) -> &'static str {
    let lum = wcag_relative_luminance(r, g, b);
    let contrast_white = (1.0 + 0.05) / (lum + 0.05);
    let contrast_black = (lum + 0.05) / 0.05;
    if contrast_black >= contrast_white {
        "#000000"
    } else {
        "#ffffff"
    }
}

fn rgb_saturation_and_luma(r: u8, g: u8, b: u8) -> (f32, f32) {
    let rf = r as f32 / 255.0;
    let gf = g as f32 / 255.0;
    let bf = b as f32 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) * 0.5;
    let d = max - min;
    let s = if d == 0.0 {
        0.0
    } else {
        d / (1.0 - (2.0 * l - 1.0).abs()).max(1e-5)
    };
    (s, l)
}

fn desaturate_and_soften(rgb: (u8, u8, u8)) -> (u8, u8, u8) {
    let avg = ((rgb.0 as u16 + rgb.1 as u16 + rgb.2 as u16) / 3) as f32;
    let mix = |c: u8| -> u8 { ((c as f32 * 0.45 + avg * 0.55) * 0.85).clamp(0.0, 255.0) as u8 };
    (mix(rgb.0), mix(rgb.1), mix(rgb.2))
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use image::{ImageFormat, Rgb, RgbImage};

    use super::*;

    fn encode_solid_png(r: u8, g: u8, b: u8) -> Vec<u8> {
        let img = RgbImage::from_pixel(32, 32, Rgb([r, g, b]));
        let mut buf = Vec::new();
        img.write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .expect("png encode");
        buf
    }

    #[test]
    fn dark_image_produces_white_text() {
        let png = encode_solid_png(20, 24, 48);
        let palette = extract_palette(&png).expect("extract_palette");
        assert_eq!(palette.text_on_dominant, "#ffffff");
        assert!(palette.dominant.starts_with('#'));
        assert_eq!(palette.dominant.len(), 7);
    }

    #[test]
    fn bright_image_produces_black_text() {
        let png = encode_solid_png(245, 235, 110);
        let palette = extract_palette(&png).expect("extract_palette");
        assert_eq!(palette.text_on_dominant, "#000000");
    }

    #[test]
    fn vibrant_color_is_selected_over_neutral_background() {
        let mut img = RgbImage::from_pixel(64, 64, Rgb([30, 30, 35]));
        for y in 0..16 {
            for x in 0..16 {
                img.put_pixel(x, y, Rgb([235, 50, 90]));
            }
        }
        let mut buf = Vec::new();
        img.write_to(&mut Cursor::new(&mut buf), ImageFormat::Png)
            .expect("png encode");

        let palette = extract_palette(&buf).expect("extract_palette");
        assert_eq!(palette.text_on_dominant, "#ffffff");
        assert_ne!(palette.vibrant, palette.dominant);
    }

    #[test]
    fn invalid_bytes_return_err() {
        let result = extract_palette(b"not an image");
        assert!(result.is_err());
    }
}
