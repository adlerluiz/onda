use tauri::{LogicalSize, WebviewWindow};

use crate::protocol::{WindowMode, WindowProfile};

pub fn apply_window_profile(
    window: &WebviewWindow,
    profile: &WindowProfile,
) -> Result<(), String> {
    let is_fullscreen = profile.mode == WindowMode::Fullscreen;
    window
        .set_fullscreen(is_fullscreen)
        .map_err(|e| format!("set_fullscreen failed: {e}"))?;

    window
        .set_decorations(profile.decorations)
        .map_err(|e| format!("set_decorations failed: {e}"))?;

    window
        .set_always_on_top(profile.always_on_top)
        .map_err(|e| format!("set_always_on_top failed: {e}"))?;

    if !is_fullscreen {
        if let Some(size) = profile.default_size {
            window
                .set_size(LogicalSize::new(size.width, size.height))
                .map_err(|e| format!("set_size failed: {e}"))?;
        }
    }

    Ok(())
}
