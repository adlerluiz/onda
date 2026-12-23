(function (requestId, provider, action, args) {
  // O app repete o pedido se a página ainda estiver abrindo; cada um roda uma vez por página.
  const started = (window.__ONDA_CATALOG__ = window.__ONDA_CATALOG__ || new Set());
  if (window.location.protocol !== "https:" || started.has(requestId)) return;
  started.add(requestId);

  // Busca faixas e toca uma delas usando a própria página do provedor, com a sessão do usuário.
  // A resposta volta ao app pelo evento "provider-catalog".
  const reply = (body) => {
    const tauri = window.__TAURI_INTERNALS__;
    if (!tauri || typeof tauri.invoke !== "function") return;
    Promise.resolve(
      tauri.invoke("plugin:event|emit", {
        event: "provider-catalog",
        payload: { requestId, ...body },
      }),
    ).catch(() => {});
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (read, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = read();
      if (value) return value;
      if (Date.now() > deadline) return null;
      await sleep(120);
    }
  };
  const text = (node) => (node?.textContent || "").replace(/\s+/g, " ").trim();
  const parseDuration = (value) => {
    const match = /(?:(\d+):)?(\d{1,2}):(\d{2})\s*$/.exec(value || "");
    if (!match) return null;
    return ((Number(match[1] || 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000;
  };
  // Troca de tela sem recarregar, para a música atual continuar durante a busca.
  const softNavigate = (path) => {
    if (window.location.pathname + window.location.search === path) return;
    window.history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
  };

  // --- YouTube e YouTube Music: API interna da página, sem sair da tela atual.
  const youtube = (isMusic) => {
    const runs = (value) =>
      value?.simpleText || (value?.runs || []).map((run) => run.text).join("") || "";
    const collect = (node, key, found = []) => {
      if (Array.isArray(node)) node.forEach((item) => collect(item, key, found));
      else if (node && typeof node === "object") {
        if (node[key]) found.push(node[key]);
        else Object.values(node).forEach((item) => collect(item, key, found));
      }
      return found;
    };
    const cover = (thumbnails) => thumbnails?.[thumbnails.length - 1]?.url || null;

    const readSong = (item) => {
      const columns = (item.flexColumns || []).map(
        (column) => column.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [],
      );
      const id =
        item.playlistItemData?.videoId ||
        columns[0]?.[0]?.navigationEndpoint?.watchEndpoint?.videoId;
      const details = columns.slice(1).flat();
      const ofType = (type) =>
        details
          .filter((run) =>
            run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType?.includes(
              type,
            ),
          )
          .map((run) => run.text);
      const artists = ofType("PAGE_TYPE_ARTIST");
      return {
        id,
        title: columns[0]?.map((run) => run.text).join("") || "",
        artist: artists.join(", ") || details[0]?.text || "",
        album: ofType("PAGE_TYPE_ALBUM")[0] || null,
        coverUrl: cover(item.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails),
        durationMs: details.map((run) => parseDuration(run.text)).find(Boolean) || null,
      };
    };
    const readVideo = (item) => ({
      id: item.videoId,
      title: runs(item.title),
      artist: runs(item.ownerText) || runs(item.longBylineText),
      album: null,
      coverUrl: cover(item.thumbnail?.thumbnails),
      durationMs: parseDuration(runs(item.lengthText)),
    });

    return {
      async search(query, limit) {
        const config = await waitFor(() => {
          const context = window.ytcfg?.get?.("INNERTUBE_CONTEXT");
          return context ? { context } : null;
        }, 8000);
        if (!config) throw new Error("page_not_ready");
        const response = await fetch("/youtubei/v1/search?prettyPrint=false", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            context: config.context,
            query,
            // Filtros do próprio site: só músicas / só vídeos.
            params: isMusic ? "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D" : "EgIQAQ%3D%3D",
          }),
        });
        if (!response.ok) throw new Error(`http_${response.status}`);
        const data = await response.json();
        const items = isMusic
          ? collect(data.contents, "musicResponsiveListItemRenderer").map(readSong)
          : collect(data.contents, "videoRenderer").map(readVideo);
        return items.slice(0, limit * 2);
      },
      async play(id) {
        const app = await waitFor(() => document.querySelector("ytd-app, ytmusic-app"), 8000);
        if (!app) throw new Error("page_not_ready");
        // No YouTube Music, a rádio da faixa mantém a música tocando depois dela.
        const current = () =>
          `${window.location.href}|${document.querySelector("#movie_player")?.getVideoData?.()?.video_id || ""}`;
        const before = current();
        const playlistId = isMusic ? `RDAMVM${id}` : undefined;
        const url = `/watch?v=${id}${playlistId ? `&list=${playlistId}` : ""}`;
        app.dispatchEvent(
          new CustomEvent("yt-navigate", {
            bubbles: true,
            composed: true,
            detail: {
              endpoint: {
                commandMetadata: {
                  webCommandMetadata: { url, webPageType: "WEB_PAGE_TYPE_WATCH", rootVe: 3832 },
                },
                watchEndpoint: { videoId: id, playlistId },
              },
            },
          }),
        );
        // Com login, o site pode abrir outra versão da faixa, com id diferente: basta ter mudado.
        const opened = await waitFor(
          () =>
            new URLSearchParams(window.location.search).get("v") === id || current() !== before,
          8000,
        );
        return opened ? null : url;
      },
    };
  };

  // --- Apple Music: MusicKit, o player oficial da página.
  const apple = {
    async music() {
      const music = await waitFor(() => {
        try {
          return window.MusicKit?.getInstance?.();
        } catch (_e) {
          return null;
        }
      }, 10000);
      if (!music) throw new Error("page_not_ready");
      return music;
    },
    async search(query, limit) {
      const music = await this.music();
      const storefront = music.storefrontId || music.storefrontCountryCode || "us";
      const result = await music.api.music(`/v1/catalog/${storefront}/search`, {
        term: query,
        types: "songs",
        limit: Math.min(limit, 25),
      });
      return (result?.data?.results?.songs?.data || []).map(({ id, attributes }) => ({
        id,
        title: attributes?.name,
        artist: attributes?.artistName,
        album: attributes?.albumName || null,
        coverUrl: attributes?.artwork?.url?.replace("{w}", "300").replace("{h}", "300") || null,
        durationMs: attributes?.durationInMillis || null,
      }));
    },
    async play(id) {
      const music = await this.music();
      await music.setQueue({ song: id });
      // `play()` só termina quando o som começa; um erro (ex.: sem assinatura) aparece logo.
      await Promise.race([music.play(), sleep(4000)]);
    },
  };

  // --- Spotify e SoundCloud: leitura da página de resultados.
  const spotify = {
    rowFor: (id) =>
      [...document.querySelectorAll('[data-testid="tracklist-row"]')].find((row) =>
        row.querySelector(`a[href*="/track/${id}"]`),
      ),
    async search(query, limit) {
      const path = `/search/${encodeURIComponent(query)}/tracks`;
      const before = document.querySelector('[data-testid="tracklist-row"]');
      const alreadyThere = window.location.pathname === path;
      softNavigate(path);
      const rows = await waitFor(() => {
        const found = [...document.querySelectorAll('[data-testid="tracklist-row"]')];
        return found.length > 0 && (alreadyThere || found[0] !== before) ? found : null;
      }, 9000);
      if (!rows) return [];
      await sleep(250);
      return [...document.querySelectorAll('[data-testid="tracklist-row"]')]
        .slice(0, limit)
        .map((row) => {
          const link = row.querySelector('a[href*="/track/"]');
          return {
            id: link?.getAttribute("href")?.split("/track/")[1]?.split(/[?#]/)[0],
            title: text(link),
            artist: [...row.querySelectorAll('a[href*="/artist/"]')].map(text).join(", "),
            album: text(row.querySelector('a[href*="/album/"]')) || null,
            coverUrl: row.querySelector("img")?.src || null,
            durationMs: parseDuration(text(row.lastElementChild)),
          };
        });
    },
    async play(id) {
      const rowButton = () => {
        const row = this.rowFor(id);
        return row?.querySelector('[aria-colindex="1"] button, button[aria-label]');
      };
      let button = rowButton();
      if (!button) {
        softNavigate(`/track/${id}`);
        button = await waitFor(
          () =>
            window.location.pathname.includes(id) &&
            document.querySelector(
              '[data-testid="action-bar-row"] [data-testid="play-button"], [data-testid="action-bar"] [data-testid="play-button"]',
            ),
          9000,
        );
      }
      if (!button) throw new Error("track_not_found");
      button.click();
    },
  };

  const soundcloud = {
    async search(query, limit) {
      const path = `/search/sounds?q=${encodeURIComponent(query)}`;
      const before = document.querySelector(".searchItem");
      const alreadyThere = window.location.pathname + window.location.search === path;
      softNavigate(path);
      const ready = await waitFor(() => {
        const first = document.querySelector(".searchItem a.soundTitle__title");
        return first && (alreadyThere || first.closest(".searchItem") !== before);
      }, 9000);
      if (!ready) return [];
      await sleep(250);
      return [...document.querySelectorAll(".searchItem")].slice(0, limit * 2).map((item) => {
        const link = item.querySelector("a.soundTitle__title");
        const art = item.querySelector(".sc-artwork[style*=background-image], span[style*=background-image]");
        return {
          id: link?.getAttribute("href")?.split(/[?#]/)[0].replace(/^\//, ""),
          title: text(link),
          artist: text(item.querySelector(".soundTitle__usernameText, .soundTitle__username")),
          album: null,
          coverUrl: /url\(["']?([^"')]+)/.exec(art?.getAttribute("style") || "")?.[1] || null,
          durationMs: parseDuration(text(item.querySelector(".playbackTimeline__duration span:last-child"))),
        };
      });
    },
    async play(id) {
      const path = `/${id}`;
      const inList = [...document.querySelectorAll(".searchItem")].find(
        (item) => item.querySelector("a.soundTitle__title")?.getAttribute("href")?.split(/[?#]/)[0] === path,
      );
      let button = inList?.querySelector(".sc-button-play, .playButton");
      if (!button) {
        softNavigate(path);
        button = await waitFor(
          () => document.querySelector(".fullHero .sc-button-play, .fullHero .playButton, .l-listen-hero .sc-button-play"),
          9000,
        );
      }
      if (!button) throw new Error("track_not_found");
      button.click();
    },
  };

  const site = {
    "youtube-music": youtube(true),
    youtube: youtube(false),
    "apple-music": apple,
    spotify,
    soundcloud,
  }[provider];

  (async () => {
    if (!site) throw new Error("not_supported");
    await waitFor(() => document.readyState !== "loading" && document.body, 10000);
    if (action === "play") {
      // Plano B: se a página ignorou o pedido, abre o endereço da faixa.
      const fallbackUrl = await site.play(args.id);
      return { ok: true, fallbackUrl: fallbackUrl || undefined };
    }
    const seen = new Set();
    const items = (await site.search(args.query, args.limit))
      .filter((item) => item.id && item.title && !seen.has(item.id) && seen.add(item.id))
      .slice(0, args.limit);
    return { ok: true, items };
  })().then(
    async ({ fallbackUrl, ...body }) => {
      reply({ ...body, reloaded: Boolean(fallbackUrl) });
      if (!fallbackUrl) return;
      await sleep(150); // a resposta precisa sair antes de a página fechar
      window.__ONDA_LEAVING__ = true; // sem o aviso "Sair do site?"
      window.location.assign(fallbackUrl);
    },
    (error) => reply({ ok: false, error: String(error?.message || error).slice(0, 200) }),
  );
})
