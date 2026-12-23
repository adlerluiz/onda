// Testes de integração das fontes nos sites reais (precisa de internet).
//
//   npm run test:sources:live
//   node --test --test-name-pattern=apple scripts/tests/sources.live.test.mjs   (só uma fonte)
//
// Abre cada site num Chrome/Edge sem janela, sem login, injeta o script de ponte do app
// (bridge_script.rs) e confere o que ele lê da página de verdade. Nos sites que tocam sem login
// (YouTube Music, YouTube, Apple Music) toca uma faixa pela busca do app (catalog.js) e confere
// estado, mensagem para o app e controles. Captcha marca o teste como pulado.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CATALOG_JS, bridgeScript, openBrowser, sleep, waitFor } from '../lib/browser.mjs';
import { TELEMETRY_FIELDS } from './fixtures.mjs';

const QUERY = 'daft punk one more time';

const SITES = {
  'youtube-music': { home: 'https://music.youtube.com/', plays: true },
  youtube: { home: 'https://www.youtube.com/', plays: true },
  'apple-music': { home: 'https://music.apple.com/', plays: true },
  spotify: { home: 'https://open.spotify.com/' },
  soundcloud: { home: 'https://soundcloud.com/discover' },
  'amazon-music': { home: 'https://music.amazon.com/' },
  deezer: { home: 'https://www.deezer.com/' },
  tidal: { home: 'https://tidal.com/' },
  qobuz: { home: 'https://www.qobuz.com/' },
};

async function openSite(t, browser, provider, home) {
  await browser.send('Page.navigate', { url: home });
  await waitFor(() => browser.run("location.protocol === 'https:' && document.readyState === 'complete'"), 20000);
  await sleep(2000);
  const captcha = await browser.run(
    "!!document.querySelector('iframe[src*=\"captcha-delivery.com\"], #challenge-form, iframe[src*=\"challenges.cloudflare.com\"]')",
  );
  if (captcha) return false;
  // O app injeta o script antes da página; aqui ele entra depois, com o Tauri simulado.
  await browser.run(
    `window.__emitted = [];
     window.__TAURI_INTERNALS__ = {
       invoke: (cmd, args) => {
         // catalog.js responde pelo evento provider-catalog; o resto é a telemetria da fonte.
         if (args?.event === 'provider-catalog') window.__reply = args.payload;
         else window.__emitted.push(args);
         return Promise.resolve();
       },
     };`,
    { strict: true },
  );
  await browser.run(bridgeScript(provider), { strict: true });
  return true;
}

async function catalog(browser, provider, action, args) {
  await browser.run(
    `window.__reply = null;
     ${CATALOG_JS}(${JSON.stringify(`live-${Date.now()}`)}, ${JSON.stringify(provider)}, ${JSON.stringify(action)}, ${JSON.stringify(args)});`,
    { strict: true },
  );
  const reply = await waitFor(() => browser.run('window.__reply'), 25000);
  assert.ok(reply, `${action}: a página não respondeu`);
  assert.ok(reply.ok, `${action}: ${reply.error}`);
  return reply;
}

const state = (browser) => browser.run('window.__MUSIC_HUB__.readState()', { strict: true });
const control = (browser, action, value) =>
  browser.run(`window.__MUSIC_HUB__.control(${JSON.stringify(action)}${value === undefined ? '' : `, ${value}`})`, { strict: true });
/** Espera o estado lido satisfazer `check` e devolve esse estado (ou null). */
const until = (browser, check, ms = 10000) =>
  waitFor(async () => {
    const s = await state(browser);
    return check(s) ? s : null;
  }, ms);

describe('fontes nos sites reais', { concurrency: 3 }, () => {
  for (const [provider, site] of Object.entries(SITES)) {
    test(provider, { timeout: 240000 }, async (t) => {
      const browser = await openBrowser();
      try {
        if (!(await openSite(t, browser, provider, site.home))) {
          t.skip('o site pediu captcha: conferir à mão');
          return;
        }

        await t.test('o script inicia e lê a página sem erro', async () => {
          const s = await state(browser);
          assert.equal(s.provider, provider);
          assert.deepEqual(Object.keys(s).sort(), TELEMETRY_FIELDS);
          assert.ok(Array.isArray(s.queue));
        });

        if (!site.plays) return;

        let playing;
        let adsSeen = 0;
        let adsWithTime = 0;
        await t.test('toca pela busca do app e o estado acompanha', async () => {
          const { items } = await catalog(browser, provider, 'search', { query: QUERY, limit: 5 });
          const track = items.find((i) => /one more time/i.test(i.title)) ?? items[0];
          assert.ok(track, 'busca sem resultados');
          await catalog(browser, provider, 'play', { id: track.id });
          // Sem login o YouTube passa anúncio antes: espera a faixa pedida (até 150 s) e confere
          // que, enquanto o site mostra anúncio, o estado informa `ad`.
          const deadline = Date.now() + 150000;
          while (!playing && Date.now() < deadline) {
            const [s, showing] = await Promise.all([
              state(browser),
              browser.run("!!document.querySelector('#movie_player.ad-showing')"),
            ]);
            if (showing) {
              adsSeen++;
              assert.ok(s.ad, `anúncio na página sem \`ad\` no estado: ${s.title}`);
              if (s.ad.durationMs > 0) adsWithTime++;
            }
            if (s.status === 'playing' && !s.ad && /one more time/i.test(s.title) && s.positionMs > 1000) playing = s;
            else await sleep(500);
          }
          // No primeiro instante o vídeo do anúncio pode ainda não ter duração; depois tem que ter.
          if (adsSeen > 2) assert.ok(adsWithTime > 0, 'anúncio sem duração em todas as leituras');
          assert.ok(playing, `não começou a tocar: ${JSON.stringify(await state(browser))}`);
          assert.match(playing.title, /one more time/i);
          assert.ok(playing.artist, 'sem artista');
          assert.ok(playing.durationMs > 0, 'sem duração');
          assert.match(playing.coverUrl ?? '', /^https:\/\//, 'sem capa');
        });
        if (!playing) return;
        if (adsSeen) t.diagnostic(`anúncio visto e informado em ${adsSeen} leituras`);

        await t.test('a mensagem para o app sai completa', async () => {
          await browser.run('window.__MUSIC_HUB__.report()');
          const sent = await waitFor(() => browser.run("window.__emitted.filter((e) => e.event === 'webview-telemetry').at(-1)"), 3000);
          assert.ok(sent, 'nada enviado');
          assert.deepEqual(Object.keys(sent.payload).sort(), TELEMETRY_FIELDS);
          assert.equal(sent.payload.title, playing.title);
        });

        await t.test('pausar e voltar a tocar sem trocar de faixa', async () => {
          await control(browser, 'toggle');
          const paused = await until(browser, (s) => s.status === 'paused');
          assert.ok(paused, 'não pausou');
          await sleep(1500);
          assert.equal((await state(browser)).title, playing.title, 'trocou de faixa ao pausar');

          await control(browser, 'toggle');
          const resumed = await until(browser, (s) => s.status === 'playing');
          assert.ok(resumed, 'não voltou a tocar');
          assert.equal(resumed.title, playing.title, 'trocou de faixa ao voltar a tocar');
        });

        await t.test('seek', async () => {
          const target = Math.min(20000, Math.floor(playing.durationMs / 2));
          await control(browser, 'seek', target);
          const moved = await until(browser, (s) => Math.abs(s.positionMs - target) < 4000);
          assert.ok(moved, `não foi para ${target} ms: ${(await state(browser)).positionMs}`);
        });

        await t.test('volume', async () => {
          await control(browser, 'volume', 0.35);
          const changed = await until(browser, (s) => Math.abs(s.volume - 0.35) < 0.02, 5000);
          assert.ok(changed, `volume ficou em ${(await state(browser)).volume}`);
        });
      } finally {
        await browser.close();
      }
    });
  }
});
