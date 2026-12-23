// Páginas falsas das fontes: um servidor local entrega HTML montado pelos testes e um áudio
// silencioso, e o script de ponte (bridge_script.rs) é injetado como o app faz.

import { createServer } from 'node:http';
import { bridgeScript, waitFor } from '../lib/browser.mjs';

/** WAV mono de 10 s em silêncio: dá ao elemento de áudio duração e posição reais. */
function silentWav(seconds = 10, rate = 8000) {
  const samples = seconds * rate;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  return buf;
}

export async function startFixtureServer() {
  const pages = new Map();
  const wav = silentWav();
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/silence.wav') {
      // Sem respostas parciais (Range) o navegador não deixa mudar a posição do áudio.
      const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      const start = range?.[1] ? Number(range[1]) : 0;
      const end = range?.[2] ? Number(range[2]) : wav.length - 1;
      const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': end - start + 1 };
      if (range) headers['content-range'] = `bytes ${start}-${end}/${wav.length}`;
      res.writeHead(range ? 206 : 200, headers);
      res.end(wav.subarray(start, end + 1));
      return;
    }
    const html = pages.get(path);
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let seq = 0;
  return {
    base,
    /** Registra uma página e devolve o endereço dela. */
    page(html) {
      const path = `/p${++seq}`;
      pages.set(path, `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`);
      return base + path;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/**
 * Abre a página falsa, roda `setup` (mocks do site), simula o Tauri e injeta o script da fonte.
 * As mensagens que o script mandaria ao app ficam em `window.__emitted`.
 */
export async function loadSource(browser, server, provider, html, setup = '') {
  await browser.send('Page.navigate', { url: server.page(html) });
  const ready = await waitFor(
    () => browser.run("location.pathname.startsWith('/p') && document.readyState === 'complete'"),
    10000,
  );
  if (!ready) throw new Error('a página de teste não carregou');
  await browser.run(
    `localStorage.clear();
     window.__emitted = [];
     window.__clicks = [];
     window.__TAURI_INTERNALS__ = {
       invoke: (cmd, args) => { window.__emitted.push({ cmd, ...args }); return Promise.resolve(); },
     };
     ${setup}`,
    { strict: true },
  );
  await browser.run(bridgeScript(provider), { strict: true });
  if (!(await browser.run('typeof window.__MUSIC_HUB__?.readState === "function"'))) {
    throw new Error('o script da fonte não iniciou');
  }
}

/** Toca o áudio silencioso da página e espera a posição andar. */
export async function playAudio(browser) {
  await browser.run("document.querySelector('audio').play()", { strict: true });
  const moving = await waitFor(() => browser.run("document.querySelector('audio').currentTime > 0.6"), 8000);
  if (!moving) throw new Error('o áudio de teste não tocou');
}

export const readState = (browser) => browser.run('window.__MUSIC_HUB__.readState()', { strict: true });

export const control = (browser, action, value) =>
  browser.run(
    `window.__MUSIC_HUB__.control(${JSON.stringify(action)}${value === undefined ? '' : `, ${value}`})`,
    { strict: true },
  );

/** Botão que registra o clique em `window.__clicks` com o nome dado. */
export const button = (name, attrs = '', inner = '') =>
  `<button ${attrs} onclick="window.__clicks.push('${name}')">${inner}</button>`;

export const AUDIO = '<audio src="/silence.wav" preload="auto"></audio>';

export const MEDIA_SESSION = `
  navigator.mediaSession.metadata = new MediaMetadata({
    title: 'One More Time',
    artist: 'Daft Punk',
    album: 'Discovery',
    artwork: [
      { src: 'https://img.example/100.jpg', sizes: '100x100' },
      { src: 'https://img.example/600.jpg', sizes: '600x600' },
    ],
  });`;

/** MusicKit falso (Apple Music): guarda as chamadas em `window.__mk.calls`. */
export const MUSICKIT = ({ playing = true, queue = null, shuffleMode = 0, repeatMode = 0 } = {}) => `
  window.__mk = {
    calls: [],
    isPlaying: ${playing},
    playbackState: ${playing ? 2 : 3},
    shuffleMode: ${shuffleMode},
    repeatMode: ${repeatMode},
    volume: 0.8,
    queue: ${queue ? JSON.stringify(queue) : 'null'},
    play() { this.calls.push('play'); this.isPlaying = true; return Promise.resolve(); },
    pause() { this.calls.push('pause'); this.isPlaying = false; return Promise.resolve(); },
    skipToNextItem() { this.calls.push('next'); return Promise.resolve(); },
    skipToPreviousItem() { this.calls.push('prev'); return Promise.resolve(); },
    seekToTime(s) { this.calls.push('seek:' + s); return Promise.resolve(); },
  };
  window.MusicKit = { getInstance: () => window.__mk };`;

/** Campos que o app lê do evento `webview-telemetry` (struct WebviewTelemetry em lib.rs). */
export const TELEMETRY_FIELDS = [
  'ad', 'album', 'artist', 'coverUrl', 'durationMs', 'liked', 'muted', 'positionMs', 'provider',
  'queue', 'repeat', 'shuffle', 'status', 'title', 'volume',
];
