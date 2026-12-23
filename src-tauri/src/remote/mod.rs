pub mod auth;
pub mod mcp;
pub mod mdns;
pub mod server;

pub use auth::{generate_pairing_token, render_qr_svg};
pub use mdns::MdnsAdvertiser;
pub use server::start_remote_server;
