// Confere, nos sites reais, se a busca e a reprodução dos provedores ainda funcionam.
//
//   npm run check:providers                    todos
//   npm run check:providers -- spotify tidal   só os citados
//
// Roda os mesmos scripts que o app injeta (search.js e catalog.js) em um Chrome/Edge sem janela,
// com perfil temporário e sem login. Sai com código 1 se algum site deixou de funcionar.
// Se o site pedir captcha ao navegador automático, a verificação fica como "pulado": confira à mão.
// Requer Node 22+. Se o navegador não for encontrado, informe o caminho em CHROME_PATH.

import { CATALOG_JS, SEARCH_JS, findBrowser, openBrowser, sleep, waitFor } from './lib/browser.mjs';

const QUERY = 'daft punk one more time';
const PARALLEL = 3;
const ATTEMPTS = 2;

// `catalog`: busca com lista de faixas. `plays`: toca sem login, então dá para conferir o som.
const SITES = {
  'youtube-music': { home: 'https://music.youtube.com/', page: '/search?q=', catalog: true, plays: true },
  youtube: { home: 'https://www.youtube.com/', page: '/results?search_query=', catalog: true, plays: true },
  'apple-music': { home: 'https://music.apple.com/', page: '/search?term=', catalog: true, plays: true },
  spotify: { home: 'https://open.spotify.com/', page: '/search/', catalog: true },
  soundcloud: { home: 'https://soundcloud.com/discover', page: '/search?q=', catalog: true },
  'amazon-music': { home: 'https://music.amazon.com/', page: '/search/' },
  deezer: { home: 'https://www.deezer.com/', page: '/search/' },
  tidal: { home: 'https://tidal.com/', page: '/search?q=' },
};

const open = async (page, url) => {
  await page.send('Page.navigate', { url });
  await waitFor(() => page.run("location.protocol === 'https:' && document.readyState === 'complete'"), 15000);
  await sleep(1500);
  const captcha = await page.run(
    "!!document.querySelector('iframe[src*=\"captcha-delivery.com\"], #challenge-form, iframe[src*=\"challenges.cloudflare.com\"]')",
  );
  if (captcha) throw new Blocked('o site pediu captcha');
};

async function callCatalog(page, provider, action, args) {
  const request = JSON.stringify(`check-${action}-${Date.now()}`);
  await page.run(
    `window.__reply = null;
     window.__TAURI_INTERNALS__ = { invoke: (_c, p) => { window.__reply = p.payload; } };
     ${CATALOG_JS}(${request}, ${JSON.stringify(provider)}, ${JSON.stringify(action)}, ${JSON.stringify(args)});`,
  );
  const reply = await waitFor(() => page.run('window.__reply'), 20000);
  if (!reply) throw new Error(`${action}: a página não respondeu`);
  if (!reply.ok) throw new Error(`${action}: ${reply.error}`);
  return reply;
}

/** Busca do celular e do MCP: lista de faixas, e a faixa tocando quando dá sem login. */
async function checkCatalog(page, provider, site) {
  await open(page, site.home);
  const { items } = await callCatalog(page, provider, 'search', { query: QUERY, limit: 5 });
  if (!items.length) throw new Error('lista: nenhum resultado');
  const track = items.find((item) => /one more time/i.test(item.title));
  if (!track) throw new Error('lista: os resultados não correspondem à busca');
  if (!track.artist) throw new Error('lista: resultado sem artista');
  if (!track.coverUrl) throw new Error('lista: resultado sem capa');

  await callCatalog(page, provider, 'play', { id: track.id });
  if (!site.plays) return;
  const sounding = await waitFor(
    () =>
      page.run(
        "[...document.querySelectorAll('video,audio')].some((m) => !m.paused && m.currentTime > 1)",
      ),
    20000,
  );
  if (!sounding) throw new Error('tocar: o som não começou');
}

/** Busca da paleta do desktop: a própria página do site mostra os resultados. */
async function checkPage(page, _provider, site) {
  await open(page, site.home);
  const target = new URL(site.page + encodeURIComponent('daft punk'), site.home).href;
  await page.run(`${SEARCH_JS}(${JSON.stringify(target)}, "daft punk")`);
  const shown = await waitFor(
    // O HTML inclui atributos: alguns sites mostram os títulos por componentes próprios.
    () =>
      page.run(
        `(() => {
          const copy = document.body?.cloneNode(true);
          copy?.querySelectorAll('script, style').forEach((node) => node.remove());
          return (copy?.innerHTML.match(/daft punk/gi) || []).length >= 5;
        })()`,
      ),
    20000,
  );
  if (!shown) throw new Error('página: os resultados não apareceram');
}

class Blocked extends Error {}

async function attempt(executable, check, provider, site) {
  let failure;
  for (let i = 0; i < ATTEMPTS; i++) {
    let page;
    try {
      page = await openBrowser(executable);
      await check(page, provider, site);
      return null;
    } catch (err) {
      failure = { blocked: err instanceof Blocked, message: err.message };
      if (failure.blocked) break; // insistir não ajuda
    } finally {
      await page?.close();
    }
  }
  return failure;
}

const wanted = process.argv.slice(2);
const unknown = wanted.filter((id) => !SITES[id]);
if (unknown.length) {
  console.error(`Provedor desconhecido: ${unknown.join(', ')}. Opções: ${Object.keys(SITES).join(', ')}`);
  process.exit(2);
}

const executable = findBrowser();
const queue = Object.entries(SITES)
  .filter(([id]) => !wanted.length || wanted.includes(id))
  .flatMap(([id, site]) => [
    { id, site, label: 'busca na página', check: checkPage },
    ...(site.catalog
      ? [{ id, site, label: site.plays ? 'lista e tocar' : 'lista e clique em tocar', check: checkCatalog }]
      : []),
  ]);

let failed = 0;
let skipped = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const failure = await attempt(executable, job.check, job.id, job.site);
      if (failure?.blocked) skipped++;
      else if (failure) failed++;
      const status = !failure ? 'ok    ' : failure.blocked ? 'pulado' : 'FALHOU';
      const reason = failure ? ` -> ${failure.message}` : '';
      console.log(`${status} ${job.id.padEnd(14)} ${job.label}${reason}`);
    }
  }),
);

console.log(
  failed
    ? `\n${failed} verificação(ões) falharam. O site pode ter mudado: veja src-tauri/src/providers/catalog.js e search.js.`
    : `\nNenhuma falha.${skipped ? ` ${skipped} verificação(ões) não puderam ser feitas: confira à mão.` : ''}`,
);
process.exit(failed ? 1 : 0);
