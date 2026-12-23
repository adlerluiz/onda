#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `onda --mcp`: servidor MCP por stdio, sem abrir janela.
    if onda_lib::mcp_stdio::requested() {
        onda_lib::mcp_stdio::run();
        return;
    }
    onda_lib::run();
}
