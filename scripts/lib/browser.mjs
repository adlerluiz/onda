// Chrome/Edge sem janela controlado pelo protocolo DevTools, sem dependências.
// Usado por check-providers.mjs e pelos testes das fontes em scripts/tests/.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const providerFile = (name) =>
  readFileSync(new URL(`../../src-tauri/src/providers/${name}`, import.meta.url), 'utf8');

/** Scripts injetados pelo app nas páginas dos provedores. */
export const CATALOG_JS = providerFile('catalog.js').trim();
export const SEARCH_JS = providerFile('search.js').trim();

/**
 * O script de ponte (bridge_script.rs) como o app o injeta: o texto do `format!` com as chaves
 * duplas desfeitas e o slug do provedor no lugar de `{provider_slug}`.
 */
export function bridgeScript(provider) {
  const source = providerFile('bridge_script.rs');
  const match = /format!\(\s*r##"([\s\S]*?)"##/.exec(source);
  if (!match) throw new Error('bridge_script.rs: texto do script não encontrado');
  const placeholders = new Set(match[1].match(/(?<!\{)\{[a-z_]+\}(?!\})/g));
  const unknown = [...placeholders].filter((p) => p !== '{provider_slug}');
  if (unknown.length) throw new Error(`bridge_script.rs: variáveis novas no script: ${unknown.join(', ')}`);
  return match[1]
    .replaceAll('{provider_slug}', provider)
    .replaceAll('{{', '{')
    .replaceAll('}}', '}');
}

export function findBrowser() {
  const env = process.env;
  const candidates = [
    env.CHROME_PATH,
    ...[env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((dir) => [
        join(dir, 'Google/Chrome/Application/chrome.exe'),
        join(dir, 'Microsoft/Edge/Application/msedge.exe'),
      ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error('Chrome ou Edge não encontrado. Defina CHROME_PATH.');
  return found;
}

/** Abre um navegador com perfil temporário. `run` avalia uma expressão e devolve o valor. */
export async function openBrowser(executable = findBrowser()) {
  const profile = mkdtempSync(join(tmpdir(), 'onda-check-'));
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--mute-audio',
      '--no-first-run',
      '--autoplay-policy=no-user-gesture-required',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      `--user-agent=${USER_AGENT}`,
      '--window-size=1280,860',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const close = async () => {
    child.kill();
    await Promise.race([exited, sleep(3000)]);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // o sistema limpa a pasta temporária depois
    }
  };

  try {
    const port = await new Promise((resolve, reject) => {
      let log = '';
      child.stderr.on('data', (chunk) => {
        log += chunk;
        const match = /ws:\/\/[^:]+:(\d+)\//.exec(log);
        if (match) resolve(match[1]);
      });
      child.once('error', reject);
      setTimeout(() => reject(new Error('o navegador não abriu')), 15000).unref();
    });
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = () => reject(new Error('sem conexão com o navegador'));
    });

    let lastId = 0;
    const waiting = new Map();
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    };
    const send = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++lastId;
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ id, method, params }));
        // Uma troca de página pode descartar a resposta.
        setTimeout(() => waiting.delete(id) && resolve(undefined), 10000).unref();
      });
    // `strict`: um erro no script da página vira exceção aqui (nos testes); sem ele, vira `undefined`.
    const run = async (expression, { strict = false } = {}) => {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (strict && reply?.exceptionDetails) {
        const detail = reply.exceptionDetails.exception?.description || reply.exceptionDetails.text;
        throw new Error(`erro no script da página: ${detail}`);
      }
      return reply?.result?.value;
    };
    return { send, run, close };
  } catch (err) {
    await close();
    throw err;
  }
}

export async function waitFor(read, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await sleep(300);
  }
  return null;
}
