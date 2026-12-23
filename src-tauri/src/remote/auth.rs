use qrcode::render::svg;
use qrcode::QrCode;
use rand::distributions::Alphanumeric;
use rand::{thread_rng, Rng};

pub const PAIRING_TOKEN_LEN: usize = 24;

pub fn generate_pairing_token() -> String {
    thread_rng()
        .sample_iter(&Alphanumeric)
        .take(PAIRING_TOKEN_LEN)
        .map(char::from)
        .collect()
}

pub fn render_qr_svg(payload: &str) -> Result<String, String> {
    let code =
        QrCode::new(payload.as_bytes()).map_err(|e| format!("Failed to encode QR code: {e}"))?;
    let svg_str = code
        .render::<svg::Color>()
        .min_dimensions(200, 200)
        .quiet_zone(true)
        .build();
    Ok(svg_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_24_char_alphanumeric_token() {
        let token = generate_pairing_token();
        assert_eq!(token.len(), 24);
        assert!(token.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn renders_valid_svg_qr_code() {
        let svg = render_qr_svg("{\"wsUrl\":\"ws://192.168.1.10:8080/ws?token=abc\"}")
            .expect("render_qr_svg");
        assert!(svg.contains("<svg"));
        assert!(svg.contains("</svg>"));
    }
}
