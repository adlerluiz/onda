// Testes unitários do script de ponte das fontes (src-tauri/src/providers/bridge_script.rs).
// Cada fonte recebe uma página falsa com a estrutura que o script espera do site real; o teste
// confere o estado lido, a fila, shuffle/repeat/curtida, os controles e a mensagem para o app.
//
//   npm run test:sources:unit
//
// Roda num Chrome/Edge sem janela (CHROME_PATH se não for encontrado), sem rede.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { openBrowser, sleep } from '../lib/browser.mjs';
import {
  AUDIO, MEDIA_SESSION, MUSICKIT, TELEMETRY_FIELDS, button, control, loadSource, playAudio,
  readState, startFixtureServer,
} from './fixtures.mjs';

const SOURCES = [
  'youtube-music', 'youtube', 'spotify', 'apple-music', 'soundcloud', 'amazon-music', 'deezer',
  'tidal', 'qobuz',
];

let browser;
let server;
const load = (provider, html, setup) => loadSource(browser, server, provider, html, setup);

before(async () => {
  server = await startFixtureServer();
  browser = await openBrowser();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// ---------------------------------------------------------------------------------------------
describe('estado tocando (mediaSession + elemento de áudio)', () => {
  for (const provider of SOURCES) {
    test(provider, async () => {
      await load(provider, AUDIO, MEDIA_SESSION);
      await playAudio(browser);
      const state = await readState(browser);
      assert.equal(state.provider, provider);
      assert.equal(state.title, 'One More Time');
      assert.equal(state.artist, 'Daft Punk');
      assert.equal(state.album, 'Discovery');
      assert.equal(state.coverUrl, 'https://img.example/600.jpg', 'usa a maior capa');
      assert.equal(state.status, 'playing');
      assert.ok(state.positionMs > 500, `posição ${state.positionMs}`);
      assert.ok(Math.abs(state.durationMs - 10000) < 100, `duração ${state.durationMs}`);

      await browser.run("document.querySelector('audio').pause()");
      assert.equal((await readState(browser)).status, 'paused');
    });
  }
});

describe('mensagem para o app (webview-telemetry)', () => {
  for (const provider of SOURCES) {
    test(provider, async () => {
      await load(provider, AUDIO, MEDIA_SESSION);
      await playAudio(browser);
      await browser.run('window.__MUSIC_HUB__.report()');
      const sent = await browser.run('window.__emitted.at(-1)');
      assert.equal(sent.cmd, 'plugin:event|emit');
      assert.equal(sent.event, 'webview-telemetry');
      assert.deepEqual(Object.keys(sent.payload).sort(), TELEMETRY_FIELDS);
      assert.equal(sent.payload.provider, provider);
      assert.ok(['playing', 'paused', 'stopped', 'buffering'].includes(sent.payload.status));
      assert.ok(['off', 'track', 'context'].includes(sent.payload.repeat));
      assert.ok(Number.isInteger(sent.payload.positionMs) && Number.isInteger(sent.payload.durationMs));
    });
  }

  test('sem título nem artista nada é enviado', async () => {
    await load('spotify', AUDIO);
    await browser.run('window.__MUSIC_HUB__.report()');
    assert.equal(await browser.run('window.__emitted.length'), 0);
  });
});

// ---------------------------------------------------------------------------------------------
describe('leitura pela página quando não há mediaSession', () => {
  test('youtube-music', async () => {
    await load(
      'youtube-music',
      `<ytmusic-player-bar>
         <div class="title">Around the World</div>
         <div class="byline">Daft Punk • Homework • 1997</div>
         <img class="image" src="https://img.example/ytm.jpg">
       </ytmusic-player-bar>`,
    );
    const s = await readState(browser);
    assert.equal(s.title, 'Around the World');
    assert.equal(s.artist, 'Daft Punk');
    assert.equal(s.coverUrl, 'https://img.example/ytm.jpg');
  });

  test('youtube', async () => {
    await load(
      'youtube',
      `<h1 class="ytd-watch-metadata"><yt-formatted-string>Daft Punk - Get Lucky</yt-formatted-string></h1>
       <div id="owner"><div id="channel-name"><a>Daft Punk</a></div></div>`,
    );
    const s = await readState(browser);
    assert.equal(s.title, 'Daft Punk - Get Lucky');
    assert.equal(s.artist, 'Daft Punk');
  });

  test('spotify', async () => {
    await load(
      'spotify',
      `<div data-testid="context-item-info-title">Digital Love</div>
       <div data-testid="context-item-info-artist">Daft Punk</div>
       <img data-testid="cover-art-image" src="https://img.example/sp.jpg">`,
    );
    const s = await readState(browser);
    assert.equal(s.title, 'Digital Love');
    assert.equal(s.artist, 'Daft Punk');
    assert.equal(s.coverUrl, 'https://img.example/sp.jpg');
  });

  test('youtube-music: botão de pausa e barra de progresso definem o estado', async () => {
    await load(
      'youtube-music',
      `<ytmusic-player-bar>
         <div class="title">Aerodynamic</div><div class="byline">Daft Punk</div>
         <button id="play-pause-button" aria-label="Pausar"></button>
         <div id="progress-bar" aria-valuemax="212" aria-valuenow="42"></div>
       </ytmusic-player-bar>`,
    );
    const s = await readState(browser);
    assert.equal(s.status, 'playing');
    assert.equal(s.durationMs, 212000);
    assert.equal(s.positionMs, 42000);
  });
});

// ---------------------------------------------------------------------------------------------
// Fila: três faixas, a segunda é a atual.
const TRACKS = [
  { title: 'Faixa A', artist: 'Artista A', cover: 'https://img.example/a.jpg', time: '3:20', ms: 200000 },
  { title: 'Faixa B', artist: 'Artista B', cover: 'https://img.example/b.jpg', time: '4:05', ms: 245000 },
  { title: 'Faixa C', artist: 'Artista C', cover: 'https://img.example/c.jpg', time: '1:02:03', ms: 3723000 },
];
const each = (render) => TRACKS.map((t, i) => render(t, i === 1)).join('');

const QUEUES = {
  'youtube-music': {
    html: `<ytmusic-player-queue><div id="contents">${each(
      (t, cur) => `<ytmusic-player-queue-item ${cur ? 'selected' : ''}>
        <img id="img" src="${t.cover}"><div class="song-title">${t.title}</div>
        <div class="byline">${t.artist} • 2 mi</div><div class="duration">${t.time}</div>
      </ytmusic-player-queue-item>`,
    )}<ytmusic-player-queue-item hidden><div class="song-title">Escondida</div></ytmusic-player-queue-item>
    </div></ytmusic-player-queue>`,
    durations: true,
  },
  youtube: {
    html: `<div id="playlist"><div id="items">${each(
      (t, cur) => `<ytd-playlist-panel-video-renderer ${cur ? 'selected' : ''}>
        <img id="img" src="${t.cover}"><span id="video-title">${t.title}</span><span id="byline">${t.artist}</span>
        <ytd-thumbnail-overlay-time-status-renderer><span id="text">${t.time}</span></ytd-thumbnail-overlay-time-status-renderer>
      </ytd-playlist-panel-video-renderer>`,
    )}</div></div>`,
    durations: true,
  },
  spotify: {
    html: `<div data-testid="queue-panel">${each(
      (t, cur) => `<div data-testid="tracklist-row" aria-selected="${cur}">
        <img src="${t.cover}"><a data-testid="internal-track-link" href="/track/1">${t.title}</a>
        <a href="/artist/1">${t.artist}</a><div>${t.time}</div>
      </div>`,
    )}</div>`,
    durations: 'mm:ss',
  },
  soundcloud: {
    html: each(
      (t, cur) => `<div class="queue__itemWrapper ${cur ? 'm-active' : ''}">
        <span class="sc-artwork" style="background-image: url(&quot;${t.cover}&quot;)"></span>
        <div class="queueItemView__title"><a>${t.title}</a></div><a class="queueItemView__username">${t.artist}</a>
      </div>`,
    ),
  },
  tidal: {
    html: each(
      (t, cur) => `<div data-test="play-queue-item" data-active="${cur}">
        <img src="${t.cover}"><span data-test="table-cell-title">${t.title}</span>
        <span data-test="artist">${t.artist}</span><span data-test="duration">${t.time}</span>
      </div>`,
    ),
    durations: true,
  },
  deezer: {
    html: each(
      (t, cur) => `<div data-testid="queuelist-item" class="${cur ? 'is-active' : ''}">
        <img src="${t.cover}"><span data-testid="item-title">${t.title}</span>
        <span data-testid="item-subtitle">${t.artist}</span><span data-testid="item-duration">${t.time}</span>
      </div>`,
    ),
    durations: true,
  },
  'amazon-music': {
    html: each(
      (t, cur) =>
        `<music-horizontal-item ${cur ? 'active' : ''} primary-text="${t.title}" secondary-text="${t.artist}" image-src="${t.cover}"></music-horizontal-item>`,
    ),
  },
  qobuz: {
    html: `<div class="queue-list">${each(
      (t, cur) => `<div class="track-item ${cur ? 'playing' : ''}">
        <img src="${t.cover}"><span class="track-title">${t.title}</span>
        <span class="track-artist">${t.artist}</span><span class="track-duration">${t.time}</span>
      </div>`,
    )}</div>`,
    durations: true,
  },
  'apple-music': {
    html: '',
    setup: MUSICKIT({
      queue: {
        position: 1,
        items: TRACKS.map((t) => ({
          attributes: {
            name: t.title,
            artistName: t.artist,
            artwork: { url: t.cover.replace('.jpg', '-{w}x{h}.jpg') },
            durationInMillis: t.ms,
          },
        })),
      },
    }),
    durations: true,
    covers: TRACKS.map((t) => t.cover.replace('.jpg', '-300x300.jpg')),
  },
};

describe('fila', () => {
  for (const [provider, q] of Object.entries(QUEUES)) {
    test(provider, async () => {
      await load(provider, q.html, q.setup);
      const { queue } = await readState(browser);
      assert.deepEqual(queue.map((i) => i.title), TRACKS.map((t) => t.title));
      assert.deepEqual(queue.map((i) => i.artist), TRACKS.map((t) => t.artist));
      assert.deepEqual(queue.map((i) => i.isCurrent), [false, true, false]);
      assert.deepEqual(queue.map((i) => i.coverUrl), q.covers ?? TRACKS.map((t) => t.cover));
      if (q.durations === true) assert.deepEqual(queue.map((i) => i.durationMs), TRACKS.map((t) => t.ms));
      if (q.durations === 'mm:ss') assert.deepEqual(queue.map((i) => i.durationMs), [200000, 245000, null]);
      assert.equal(new Set(queue.map((i) => i.id)).size, 3, 'ids únicos');
    });
  }

  test('apple-music: fila lida da página (shadow DOM) quando o MusicKit não tem fila', async () => {
    await load('apple-music', '<div id="host"></div>', `
      const root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML = ${JSON.stringify(
        each(
          (t, cur) => `<amp-lcd-queue-item style="display:block;height:40px" ${cur ? 'aria-current="true"' : ''}>
            <img src="${t.cover}"><span class="songs-list-row__song-name">${t.title}</span>
            <span class="songs-list-row__by-line">${t.artist}</span><time>${t.time}</time>
          </amp-lcd-queue-item>`,
        ),
      )};`);
    const { queue } = await readState(browser);
    assert.deepEqual(queue.map((i) => i.title), TRACKS.map((t) => t.title));
    assert.deepEqual(queue.map((i) => i.isCurrent), [false, true, false]);
  });

  test('youtube: sem playlist, usa os vídeos relacionados', async () => {
    await load('youtube', `<div id="related">${each(
      (t) => `<ytd-compact-video-renderer><span id="video-title">${t.title}</span>
        <ytd-channel-name><span id="text">${t.artist}</span></ytd-channel-name></ytd-compact-video-renderer>`,
    )}</div>`);
    const { queue } = await readState(browser);
    assert.deepEqual(queue.map((i) => i.title), TRACKS.map((t) => t.title));
    assert.ok(queue.every((i) => !i.isCurrent));
  });

  test('youtube: vídeos relacionados no formato novo (yt-lockup-view-model)', async () => {
    await load('youtube', `<div id="related">${each(
      (t) => `<yt-lockup-view-model><img src="${t.cover}">
        <span class="ytBadgeShapeHost">${t.time}</span>
        <h3><span class="ytLockupMetadataViewModelTitle">${t.title}</span></h3>
        <div class="ytContentMetadataViewModelMetadataRow">${t.artist}</div>
        <div class="ytContentMetadataViewModelMetadataRow">94 mi há 11 anos</div></yt-lockup-view-model>`,
    )}</div>`);
    const { queue } = await readState(browser);
    assert.deepEqual(queue.map((i) => i.title), TRACKS.map((t) => t.title));
    assert.deepEqual(queue.map((i) => i.artist), TRACKS.map((t) => t.artist));
    assert.deepEqual(queue.map((i) => i.coverUrl), TRACKS.map((t) => t.cover));
    assert.deepEqual(queue.map((i) => i.durationMs), TRACKS.map((t) => t.ms));
  });

  test('a fila é limitada a 40 itens', async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      `<div class="track-item"><span class="track-title">T${i}</span></div>`).join('');
    await load('qobuz', `<div class="queue-list">${many}</div>`);
    assert.equal((await readState(browser)).queue.length, 40);
  });
});

// ---------------------------------------------------------------------------------------------
describe('aleatório, repetir e curtida', () => {
  test('youtube-music', async () => {
    await load('youtube-music', `<ytmusic-player-bar repeat-mode="ALL">
      <button class="shuffle" aria-pressed="true"></button>
      <ytmusic-like-button-renderer like-status="LIKE"></ytmusic-like-button-renderer>
    </ytmusic-player-bar>`);
    assert.deepEqual(pick(await readState(browser)), { shuffle: true, repeat: 'context', liked: true });

    await browser.run(`document.querySelector('ytmusic-player-bar').setAttribute('repeat-mode', 'ONE');
      document.querySelector('ytmusic-like-button-renderer').setAttribute('like-status', 'INDIFFERENT');
      document.querySelector('.shuffle').setAttribute('aria-pressed', 'false');`);
    assert.deepEqual(pick(await readState(browser)), { shuffle: false, repeat: 'track', liked: false });
  });

  test('apple-music (MusicKit)', async () => {
    await load('apple-music', '', MUSICKIT({ shuffleMode: 1, repeatMode: 1 }));
    assert.deepEqual(pick(await readState(browser)), { shuffle: true, repeat: 'track', liked: false });
    await browser.run('window.__mk.repeatMode = 2; window.__mk.shuffleMode = 0;');
    assert.deepEqual(pick(await readState(browser)), { shuffle: false, repeat: 'context', liked: false });
  });

  test('spotify (data-testid)', async () => {
    await load('spotify', `
      <button data-testid="control-button-shuffle" aria-checked="true"></button>
      <button data-testid="control-button-repeat" aria-checked="mixed"></button>
      <button data-testid="add-button" aria-checked="true"></button>`);
    assert.deepEqual(pick(await readState(browser)), { shuffle: true, repeat: 'track', liked: true });
  });

  for (const provider of ['soundcloud', 'amazon-music', 'deezer', 'tidal', 'qobuz']) {
    test(`${provider} (aria-label)`, async () => {
      await load(provider, `
        <button aria-label="Shuffle" aria-pressed="true"></button>
        <button aria-label="Repeat" aria-pressed="true"></button>
        <button aria-label="Like" aria-pressed="true"></button>`);
      assert.deepEqual(pick(await readState(browser)), { shuffle: true, repeat: 'context', liked: true });
    });
  }

  test('nada ligado: valores padrão', async () => {
    await load('deezer', '');
    assert.deepEqual(pick(await readState(browser)), { shuffle: false, repeat: 'off', liked: false });
  });
});

const pick = ({ shuffle, repeat, liked }) => ({ shuffle, repeat, liked });

// ---------------------------------------------------------------------------------------------
// Controles: qual botão do site cada comando do app aperta.
const CONTROLS = {
  'youtube-music': `<ytmusic-player-bar>
      ${button('toggle', 'id="play-pause-button"')}${button('next', 'class="next-button"')}
      ${button('prev', 'class="previous-button"')}${button('repeat', 'class="repeat"')}
      ${button('shuffle', 'class="shuffle"')}
      <ytmusic-like-button-renderer><div class="like">${button('like')}</div></ytmusic-like-button-renderer>
    </ytmusic-player-bar>`,
  spotify: ['toggle:playpause', 'next:skip-forward', 'prev:skip-back', 'repeat:repeat', 'shuffle:shuffle']
    .map((p) => p.split(':'))
    .map(([name, id]) => button(name, `data-testid="control-button-${id}"`))
    .join('') + button('like', 'data-testid="add-button"'),
  youtube: button('toggle', 'class="ytp-play-button"') + button('next', 'class="ytp-next-button"') +
    button('prev', 'class="ytp-prev-button"'),
};
const GENERIC_CONTROLS = button('toggle', 'aria-label="Pause"') + button('next', 'aria-label="Next"') +
  button('prev', 'aria-label="Previous"') + button('repeat', 'aria-label="Repeat"') +
  button('shuffle', 'aria-label="Shuffle"') + button('like', 'aria-label="Like"');

describe('controles: botão certo do site', () => {
  for (const provider of ['youtube-music', 'spotify', 'youtube', 'soundcloud', 'amazon-music', 'deezer', 'tidal', 'qobuz']) {
    const html = CONTROLS[provider] ?? GENERIC_CONTROLS;
    const actions = provider === 'youtube' ? ['toggle', 'next', 'prev'] : ['toggle', 'next', 'prev', 'repeat', 'shuffle', 'like'];
    test(provider, async () => {
      await load(provider, html);
      for (const action of actions) {
        await browser.run('window.__clicks = []');
        await control(browser, action);
        assert.deepEqual(await browser.run('window.__clicks'), [action], `comando ${action}`);
      }
    });
  }
});

describe('controles: elemento de mídia', () => {
  for (const provider of ['soundcloud', 'deezer', 'tidal', 'amazon-music', 'qobuz', 'spotify']) {
    test(`${provider}: play/pause sem botão, seek e volume`, async () => {
      await load(provider, AUDIO, MEDIA_SESSION);
      await playAudio(browser);
      await control(browser, 'toggle');
      assert.equal(await browser.run("document.querySelector('audio').paused"), true, 'pausou');
      await control(browser, 'toggle');
      await sleep(200);
      assert.equal(await browser.run("document.querySelector('audio').paused"), false, 'voltou a tocar');

      await control(browser, 'seek', 5000);
      const pos = await browser.run("document.querySelector('audio').currentTime");
      assert.ok(pos >= 5 && pos < 6, `seek foi para ${pos}`);

      await control(browser, 'volume', 0.3);
      assert.equal(await browser.run("document.querySelector('audio').volume"), 0.3);
      assert.equal((await readState(browser)).volume, 0.3);
    });
  }
});

describe('controles: apple-music pelo MusicKit', () => {
  // Botões de álbum/lista com os mesmos rótulos do player: não podem ser apertados.
  const DECOYS = button('decoy-play', 'aria-label="Play"') + button('decoy-pause', 'aria-label="Pause"') +
    button('decoy-next', 'aria-label="Next"') + button('decoy-prev', 'aria-label="Previous"');

  test('play/pause, próxima, anterior, seek, aleatório e repetir', async () => {
    await load('apple-music', DECOYS, MUSICKIT({ playing: true }));
    for (const action of ['toggle', 'toggle', 'next', 'prev']) await control(browser, action);
    await control(browser, 'seek', 30000);
    await sleep(50);
    assert.deepEqual(await browser.run('window.__mk.calls'), ['pause', 'play', 'next', 'prev', 'seek:30']);
    assert.deepEqual(await browser.run('window.__clicks'), [], 'nenhum botão da página foi apertado');

    await control(browser, 'shuffle');
    assert.equal(await browser.run('window.__mk.shuffleMode'), 1);
    await control(browser, 'shuffle');
    assert.equal(await browser.run('window.__mk.shuffleMode'), 0);

    const modes = [];
    for (let i = 0; i < 3; i++) {
      await control(browser, 'repeat');
      modes.push(await browser.run('window.__mk.repeatMode'));
    }
    assert.deepEqual(modes, [2, 1, 0], 'desligado → todas → uma → desligado');
  });

  test('pausado: toggle dá play', async () => {
    await load('apple-music', DECOYS, MUSICKIT({ playing: false }));
    await control(browser, 'toggle');
    assert.deepEqual(await browser.run('window.__mk.calls'), ['play']);
  });

  test('sem MusicKit: pausa o áudio e não aperta botões da página', async () => {
    await load('apple-music', DECOYS + AUDIO, MEDIA_SESSION);
    await playAudio(browser);
    await control(browser, 'toggle');
    assert.equal(await browser.run("document.querySelector('audio').paused"), true);
    await control(browser, 'next');
    assert.deepEqual(await browser.run('window.__clicks'), []);
  });

  test('volume vai para o MusicKit', async () => {
    await load('apple-music', '', MUSICKIT());
    await control(browser, 'volume', 0.4);
    assert.equal(await browser.run('window.__mk.volume'), 0.4);
    assert.equal((await readState(browser)).volume, 0.4);
  });
});

// ---------------------------------------------------------------------------------------------
// Anúncio: YouTube e YouTube Music marcam o player com "ad-showing" e o <video> é o do anúncio.
const AD_PLAYER = (inner = '') => `
  <div id="movie_player" class="html5-video-player ad-showing">
    <video src="/silence.wav" preload="auto"></video>${inner}
  </div>`;

describe('anúncio', () => {
  test('youtube: sem botão de pular ainda', async () => {
    await load('youtube', AD_PLAYER(), MEDIA_SESSION);
    await browser.run("document.querySelector('video').play()");
    await waitPlaying();
    const { ad } = await readState(browser);
    assert.ok(ad, 'anúncio não detectado');
    assert.ok(ad.positionMs > 500 && Math.abs(ad.durationMs - 10000) < 100, JSON.stringify(ad));
    assert.equal(ad.skippable, false);
    assert.equal(ad.skipInMs, null);
  });

  test('youtube: botão de pular visível', async () => {
    await load('youtube', AD_PLAYER('<button class="ytp-skip-ad-button">Pular</button>'), MEDIA_SESSION);
    assert.equal((await readState(browser)).ad.skippable, true);
  });

  test('youtube-music: contagem para pular e "1 de 2"', async () => {
    await load('youtube-music', AD_PLAYER(`
      <div class="ytp-ad-player-overlay-instream-info">Patrocinado: 1 de 2 ·2:39</div>
      <div class="ytp-ad-text ytp-ad-preview-text-modern">Você poderá pular para o
        vídeo em 5</div>`), MEDIA_SESSION);
    const { ad } = await readState(browser);
    assert.deepEqual(
      { skippable: ad.skippable, skipInMs: ad.skipInMs, index: ad.index, count: ad.count },
      { skippable: false, skipInMs: 5000, index: 1, count: 2 },
    );
  });

  test('youtube-music: botão de pular aparece e a contagem some', async () => {
    await load('youtube-music', AD_PLAYER(`
      <div class="ytp-ad-text ytp-ad-preview-text-modern">Você poderá pular para o vídeo em 1</div>
      <button class="ytp-ad-skip-button-modern">Pular anúncios</button>`), MEDIA_SESSION);
    const { ad } = await readState(browser);
    assert.equal(ad.skippable, true);
    assert.equal(ad.skipInMs, null);
  });

  test('em inglês: "Sponsored 2 of 3" e "Skip in 4"', async () => {
    await load('youtube', AD_PLAYER(`
      <div class="ytp-ad-simple-ad-badge">Sponsored 2 of 3</div>
      <div class="ytp-ad-preview-text">Skip in 4</div>`), MEDIA_SESSION);
    const { ad } = await readState(browser);
    assert.deepEqual([ad.index, ad.count, ad.skipInMs], [2, 3, 4000]);
  });

  test('vídeo sem duração ainda: usa o tempo restante mostrado pelo site', async () => {
    await load('youtube-music', `<div id="movie_player" class="html5-video-player ad-showing"><video></video>
      <div class="ytp-ad-player-overlay-instream-info">Patrocinado: 1 de 2 ·2:39</div></div>`);
    const { ad } = await readState(browser);
    assert.equal(ad.durationMs, 159000);
  });

  test('anúncio vai na mensagem para o app mesmo sem título', async () => {
    await load('youtube', AD_PLAYER());
    await browser.run('window.__MUSIC_HUB__.report()');
    const sent = await browser.run("window.__emitted.filter((e) => e.event === 'webview-telemetry').at(-1)");
    assert.ok(sent?.payload.ad, 'anúncio não enviado');
  });

  test('sem a marca de anúncio não há anúncio', async () => {
    await load('youtube', '<div id="movie_player" class="html5-video-player"><video></video></div>');
    assert.equal((await readState(browser)).ad, null);
  });

  for (const provider of SOURCES.filter((p) => !p.startsWith('youtube'))) {
    test(`${provider}: não lê a marca do YouTube`, async () => {
      await load(provider, AD_PLAYER());
      assert.equal((await readState(browser)).ad, null);
    });
  }
});

async function waitPlaying() {
  const { waitFor } = await import('../lib/browser.mjs');
  const ok = await waitFor(() => browser.run("document.querySelector('video').currentTime > 0.6"), 8000);
  assert.ok(ok, 'o vídeo de teste não tocou');
}

describe('script', () => {
  test('injetar duas vezes não duplica', async () => {
    await load('spotify', AUDIO, MEDIA_SESSION);
    await browser.run('window.__first = window.__MUSIC_HUB__');
    const { bridgeScript } = await import('../lib/browser.mjs');
    await browser.run(bridgeScript('spotify'), { strict: true });
    assert.equal(await browser.run('window.__first === window.__MUSIC_HUB__'), true);
  });

  test('Ctrl+K na página abre a paleta do app', async () => {
    await load('deezer', '');
    await browser.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))`);
    const sent = await browser.run('window.__emitted.map((e) => e.event)');
    assert.ok(sent.includes('command-palette'));
  });
});
