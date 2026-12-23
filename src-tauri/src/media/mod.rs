pub mod lyrics;
pub mod palette;

pub use lyrics::{parse_lrc, LyricsService};
pub use palette::{default_palette, extract_palette};
