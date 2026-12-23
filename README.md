<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="112" alt="Onda logo">
</p>

<h1 align="center">Onda</h1>

<p align="center">
  All your music players in one place, reacting to the sound.<br>
  Free for Windows, macOS and Linux.
</p>

<p align="center">
  <a href="https://github.com/adlerluiz/onda/releases/latest"><b>Download</b></a> ·
  <a href="https://github.com/adlerluiz/onda/wiki"><b>Documentation</b></a> ·
  <a href="https://github.com/adlerluiz/onda/issues"><b>Report a problem</b></a>
</p>

<p align="center">
  <img src=".github/images/player.webp" alt="Onda playing a song, with cover art and synced lyrics">
</p>

Onda opens the official web player of each music service in a single app. Sign in once, switch in one click, and get the same lyrics, visuals, stats and phone remote on all of them.

**Works with** Spotify, YouTube Music, YouTube, Apple Music, Amazon Music, Tidal, Deezer, Qobuz and SoundCloud.

## Features

- **Immersive Mode:** full-screen visuals that react to the audio and take their colors from the album cover.
- **Synced lyrics:** the current line stands out, and clicking a line jumps to it.
- **Command palette:** press `Ctrl+K` (`⌘K` on macOS) to find a song, control playback, or switch services and scenes.
- **Stats:** listening time, top tracks and artists, peak hours and streaks across every service, stored on your computer.
- **AI assistants:** a built-in MCP server lets Claude, Cursor and others control the player and analyze your listening habits. Off by default.
- **Phone remote:** control the music, follow the lyrics and listen on your phone over your Wi-Fi.
- **Mini player:** a small window that stays on top of everything.
- **System integration:** tray, global shortcuts, notifications, sleep timer and Discord Rich Presence.
- **Plugins:** add actions, windows and scenes, or restyle a service's page.
- **Four languages:** English, Portuguese, Spanish and French.

| Immersive Mode | Stats |
|---|---|
| ![3D Galaxy scene](.github/images/galaxy.webp) | ![Stats page with listening time, an AI insight and top tracks](.github/images/stats.webp) |
| ![Spectrometer scene](.github/images/spectrometer.webp) | ![Synced lyrics next to the cover](.github/images/lyrics.webp) |

## Install

Get the installer for your system from the [latest release](https://github.com/adlerluiz/onda/releases/latest):

| System | File |
|---|---|
| Windows 10 or 11, 64-bit | `.exe` or `.msi` |
| macOS, Apple Silicon and Intel | `.dmg` |
| Linux, 64-bit | `.AppImage`, `.deb` or `.rpm` |

Onda checks for updates by itself. On Linux, only the AppImage updates automatically.

You need an account on the services you want to use. Onda doesn't change your plan: you get what your account already offers, with the same limits and ads.

## Documentation

Everything is in the [wiki](https://github.com/adlerluiz/onda/wiki):

- [Connect an AI assistant](https://github.com/adlerluiz/onda/wiki/AI-Assistants)
- [Build your first plugin](https://github.com/adlerluiz/onda/wiki/Getting-Started)
- [Plugin API reference](https://github.com/adlerluiz/onda/wiki/API-Reference)
- [Plugin examples](https://github.com/adlerluiz/onda-plugins-example)

## Privacy

Your settings and stats stay on your computer. To find lyrics, Onda sends song details, such as title and artist, to [LRCLIB](https://lrclib.net). Discord and AI assistants only receive something if you turn them on. Each music service follows its own privacy policy.

## Development

Onda is built with [Tauri 2](https://tauri.app), Rust, TypeScript and Three.js.

You need Node.js 20 or later, stable Rust, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system. On Debian and Ubuntu, also install `libasound2-dev`.

```bash
git clone https://github.com/adlerluiz/onda.git
cd onda
npm install
npm run tauri dev
```

| Command | What it does |
|---|---|
| `npm run tauri dev` | Runs the app with live reload |
| `npm run dev` | Runs only the interface in the browser, with demo data |
| `npm run tauri build -- --no-bundle` | Builds the executable, without installers |
| `npm run typecheck` | Checks the TypeScript types |
| `npm run test:actions` | Runs the action tests |
| `npm run test:sources:unit` | Tests how each service's page is read, on sample pages (needs Chrome or Edge) |
| `npm run check:providers` | Tests search and playback on the real sites |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | Runs the Rust tests |

Building the installers also creates signed update files, which requires the project's private key (`TAURI_SIGNING_PRIVATE_KEY`). Discord Rich Presence needs an `ONDA_DISCORD_CLIENT_ID` in a `.env` file; without it, the feature stays off.

### Project structure

| Path | What it has |
|---|---|
| `src/ui` | Interface: player, stats, settings and command palette |
| `src/scenes` | Immersive Mode scenes |
| `src/core` | State, translations, plugins and the bridge to Rust |
| `src-tauri/src/providers` | Integration with each music service |
| `src-tauri/src/audio` | System audio capture and analysis |
| `src-tauri/src/remote` | Local API, phone remote and MCP server |

## Disclaimer

Onda is an independent project and is not affiliated with any of the services it works with. Their names and trademarks belong to their respective owners.

## License

Copyright © 2026 Adler Luiz

Onda is free software, licensed under the [GNU General Public License v3.0](LICENSE). You can use, study, change and share it. If you distribute a modified version, you must make its source code available under the same license. Onda comes with no warranty.

The license covers the code. It does not grant rights to use the Onda name or logo as a trademark.
