use crate::protocol::ProviderId;

pub fn build_provider_init_script(provider: ProviderId) -> String {
    let provider_slug = match provider {
        ProviderId::Spotify => "spotify",
        ProviderId::Youtube => "youtube",
        ProviderId::YoutubeMusic => "youtube-music",
        ProviderId::AppleMusic => "apple-music",
        ProviderId::AmazonMusic => "amazon-music",
        ProviderId::Tidal => "tidal",
        ProviderId::Deezer => "deezer",
        ProviderId::Qobuz => "qobuz",
        ProviderId::Soundcloud => "soundcloud",
        ProviderId::OsMedia | ProviderId::Local => "os-media",
    };

    format!(
        r##"(function() {{
  if (window.__MUSIC_HUB__) return;
  const PROVIDER = "{provider_slug}";
  let lastDigest = "";
  let lastSentAt = 0;

  // Quando a troca de página é pedida pelo Onda, o site não deve perguntar "Sair do site?".
  // Registrado antes dos scripts do site, então roda antes dos avisos dele.
  window.addEventListener("beforeunload", (event) => {{
    if (window.__ONDA_LEAVING__) event.stopImmediatePropagation();
  }}, true);

  // Tela escura de loading imediata enquanto o player do provedor carrega
  (function installBootLoader() {{
    try {{
      const style = document.createElement("style");
      style.id = "mh-boot-style";
      style.textContent = `
        html, body {{ background-color: #07080d !important; }}
        #mh-boot-loader {{
          position: fixed;
          inset: 0;
          z-index: 2147483647;
          background: #07080d;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 14px;
          color: rgba(244, 246, 251, 0.78);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 13px;
          transition: opacity 220ms ease;
        }}
        #mh-boot-loader.is-hidden {{
          opacity: 0;
          pointer-events: none;
        }}
        #mh-boot-loader .mh-spinner {{
          width: 28px;
          height: 28px;
          border-radius: 50%;
          border: 2.5px solid rgba(255, 255, 255, 0.14);
          border-top-color: #7c5cff;
          animation: mh-spin 0.8s linear infinite;
        }}
        @keyframes mh-spin {{
          to {{ transform: rotate(360deg); }}
        }}
      `;
      (document.head || document.documentElement).appendChild(style);

      const overlay = document.createElement("div");
      overlay.id = "mh-boot-loader";
      overlay.innerHTML = '<div class="mh-spinner"></div><span>Carregando player...</span>';
      document.documentElement.appendChild(overlay);

      let removed = false;
      const dismiss = () => {{
        if (removed) return;
        removed = true;
        overlay.classList.add("is-hidden");
        setTimeout(() => {{
          overlay.remove();
          style.remove();
        }}, 240);
      }};

      const checkReady = () => {{
        if (document.readyState === "complete") {{
          setTimeout(dismiss, 180);
          return true;
        }}
        return false;
      }};

      if (!checkReady()) {{
        window.addEventListener("load", () => setTimeout(dismiss, 180), {{ once: true }});
        document.addEventListener("DOMContentLoaded", () => setTimeout(dismiss, 450), {{ once: true }});
        setTimeout(dismiss, 3500);
      }}
    }} catch (_e) {{}}
  }})();

  function pickMediaElement() {{
    const els = Array.from(document.querySelectorAll("video, audio"));
    if (els.length === 0) return null;
    const playing = els.find((el) => !el.paused && el.readyState > 0);
    if (playing) return playing;
    const withDur = els.find((el) => Number.isFinite(el.duration) && el.duration > 0);
    return withDur || els[0];
  }}

  function textOf(selector) {{
    const el = document.querySelector(selector);
    return el && el.textContent ? el.textContent.trim() : "";
  }}

  function readDomFallback() {{
    if (PROVIDER === "youtube-music") {{
      const title = textOf("ytmusic-player-bar .title");
      const byline = textOf("ytmusic-player-bar .byline");
      const artist = byline.split("•")[0]?.trim() || "";
      const img = document.querySelector("ytmusic-player-bar img.image");
      const coverUrl = img && img.src ? img.src : null;
      return {{ title, artist, album: null, coverUrl }};
    }}
    if (PROVIDER === "youtube") {{
      const title = textOf("h1.ytd-watch-metadata yt-formatted-string") || document.title.replace(" - YouTube", "").trim();
      const artist = textOf("#owner #channel-name a") || textOf("ytd-channel-name a");
      return {{ title, artist, album: null, coverUrl: null }};
    }}
    if (PROVIDER === "spotify") {{
      const title = textOf('[data-testid="context-item-info-title"]');
      const artist = textOf('[data-testid="context-item-info-artist"]');
      const img = document.querySelector('[data-testid="cover-art-image"]');
      const coverUrl = img && img.src ? img.src : null;
      return {{ title, artist, album: null, coverUrl }};
    }}
    return {{ title: "", artist: "", album: null, coverUrl: null }};
  }}

  function parseDurationMs(text) {{
    if (!text) return null;
    const parts = String(text).trim().split(":").map((p) => parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
    if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    return null;
  }}

  function validCoverUrl(el) {{
    if (!el) return null;
    const src = el.getAttribute("src") || el.src || "";
    return /^https?:\/\//i.test(src) ? src : null;
  }}

  function makeQueueId(title, artist, idx) {{
    return `${{PROVIDER}}-${{idx}}-${{title}}-${{artist}}`.slice(0, 120);
  }}

  function pushQueueItem(out, title, artist, coverUrl, durationMs, isCurrent) {{
    if (out.length >= 40) return;
    const cleanTitle = (title || "").trim();
    const cleanArtist = (artist || "").trim();
    if (!cleanTitle) return;
    out.push({{
      id: makeQueueId(cleanTitle, cleanArtist, out.length),
      title: cleanTitle,
      artist: cleanArtist,
      coverUrl: coverUrl || null,
      durationMs: typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null,
      isCurrent: Boolean(isCurrent),
    }});
  }}

  function queueWindowBounds(len, selIdx) {{
    const start = len > 40 && selIdx > 10 ? Math.max(0, selIdx - 8) : 0;
    const end = Math.min(len, start + 40);
    return {{ start, end }};
  }}

  function querySelectorAllDeep(selector, root) {{
    const results = [];
    const seen = new Set();
    const stack = [root || document];
    while (stack.length > 0) {{
      const cur = stack.pop();
      if (!cur || typeof cur.querySelectorAll !== "function") continue;
      for (const match of cur.querySelectorAll(selector)) {{
        if (!seen.has(match)) {{
          seen.add(match);
          results.push(match);
        }}
      }}
      for (const el of cur.querySelectorAll("*")) {{
        if (el.shadowRoot) stack.push(el.shadowRoot);
      }}
    }}
    return results;
  }}

  function queryFirstDeep(el, selector) {{
    if (!el) return null;
    const direct = el.querySelector(selector);
    if (direct) return direct;
    if (el.shadowRoot) {{
      const inShadow = el.shadowRoot.querySelector(selector);
      if (inShadow) return inShadow;
    }}
    return null;
  }}

  function extractQueue() {{
    const out = [];
    try {{
      if (PROVIDER === "youtube-music") {{
        const contents = document.querySelector("ytmusic-player-queue #contents");
        const rawItems = contents
          ? Array.from(contents.querySelectorAll(":scope > ytmusic-player-queue-item"))
          : Array.from(document.querySelectorAll("ytmusic-player-queue #contents > ytmusic-player-queue-item"));
        const visibleItems = rawItems.filter((el) => {{
          if (el.hasAttribute("hidden") || el.closest("[hidden]")) return false;
          if (el.parentElement && el.parentElement.closest("ytmusic-player-queue-item")) return false;
          const style = window.getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") return false;
          return true;
        }});
        let selIdx = visibleItems.findIndex(
          (el) =>
            el.hasAttribute("selected") ||
            Boolean(el.querySelector('[play-button-state="playing"], [play-button-state="paused"]'))
        );
        if (selIdx < 0) {{
          const currentTitle = textOf("ytmusic-player-bar .title").toLowerCase();
          if (currentTitle) {{
            selIdx = visibleItems.findIndex(
              (el) => (el.querySelector(".song-title")?.textContent || "").trim().toLowerCase() === currentTitle
            );
          }}
        }}
        const {{ start, end }} = queueWindowBounds(visibleItems.length, selIdx);
        for (let i = start; i < end; i++) {{
          const el = visibleItems[i];
          const title = el.querySelector(".song-title")?.textContent || "";
          const byline = el.querySelector(".byline")?.textContent || "";
          const artist = byline.split("•")[0] || byline;
          const coverUrl = validCoverUrl(el.querySelector("img#img, yt-img-shadow img"));
          const durationMs = parseDurationMs(el.querySelector(".duration")?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, selIdx >= 0 && i === selIdx);
        }}
        return out;
      }}

      if (PROVIDER === "youtube") {{
        const playlistItems = Array.from(document.querySelectorAll("#playlist #items ytd-playlist-panel-video-renderer"));
        const selIdx = playlistItems.findIndex((el) => el.hasAttribute("selected"));
        if (selIdx >= 0) {{
          const {{ start, end }} = queueWindowBounds(playlistItems.length, selIdx);
          for (let i = start; i < end; i++) {{
            const el = playlistItems[i];
            const title = el.querySelector("#video-title")?.textContent || "";
            const artist = el.querySelector("#byline")?.textContent || "";
            const coverUrl = validCoverUrl(el.querySelector("img#img"));
            const durationMs = parseDurationMs(el.querySelector("ytd-thumbnail-overlay-time-status-renderer #text")?.textContent);
            pushQueueItem(out, title, artist, coverUrl, durationMs, i === selIdx);
          }}
          return out;
        }}
        // Vídeos relacionados. Desde dez/2026 o YouTube usa yt-lockup-view-model; o formato
        // antigo (ytd-compact-video-renderer) fica como alternativa.
        const related = Array.from(document.querySelectorAll("#related yt-lockup-view-model, #related ytd-compact-video-renderer"));
        for (const el of related) {{
          if (out.length >= 40) break;
          if (el.tagName.toLowerCase() === "yt-lockup-view-model") {{
            const title = el.querySelector(".ytLockupMetadataViewModelTitle")?.textContent || "";
            const artist = el.querySelector(".ytContentMetadataViewModelMetadataRow")?.textContent || "";
            const coverUrl = validCoverUrl(el.querySelector("img"));
            const durationMs = parseDurationMs(el.querySelector(".ytBadgeShapeHost")?.textContent);
            pushQueueItem(out, title, artist, coverUrl, durationMs, false);
            continue;
          }}
          const title = el.querySelector("#video-title")?.textContent || "";
          const artist = el.querySelector("ytd-channel-name #text, #channel-name #text")?.textContent || "";
          const coverUrl = validCoverUrl(el.querySelector("img#img"));
          const durationMs = parseDurationMs(el.querySelector("ytd-thumbnail-overlay-time-status-renderer #text")?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, false);
        }}
        return out;
      }}

      if (PROVIDER === "spotify") {{
        const rows = Array.from(
          document.querySelectorAll('[data-testid="queue-panel"] [data-testid="tracklist-row"], [aria-label="Queue"] [data-testid="tracklist-row"]')
        );
        const activeIdx = rows.findIndex((el) =>
          el.querySelector('[aria-label*="Pause"], [data-testid="track-title"][style*="color"]') !== null ||
          el.getAttribute("aria-selected") === "true"
        );
        const {{ start, end }} = queueWindowBounds(rows.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = rows[i];
          const title = el.querySelector('[data-testid="internal-track-link"], a[href*="/track/"]')?.textContent || "";
          const artist = Array.from(el.querySelectorAll('a[href*="/artist/"]')).map((a) => a.textContent?.trim()).filter(Boolean).join(", ");
          const coverUrl = validCoverUrl(el.querySelector("img"));
          const timeEls = Array.from(el.querySelectorAll("div")).filter((d) => /^\d{{1,2}}:\d{{2}}$/.test((d.textContent || "").trim()));
          const durationMs = timeEls.length > 0 ? parseDurationMs(timeEls[timeEls.length - 1].textContent) : null;
          pushQueueItem(out, title, artist, coverUrl, durationMs, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "soundcloud") {{
        const items = Array.from(document.querySelectorAll(".queue__itemWrapper"));
        const activeIdx = items.findIndex((el) => el.classList.contains("m-active") || el.querySelector(".m-active"));
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = el.querySelector(".queueItemView__title a, .queueItemView__title")?.textContent || "";
          const artist = el.querySelector(".queueItemView__username")?.textContent || "";
          const span = el.querySelector(".sc-artwork");
          let coverUrl = null;
          if (span && span.style && span.style.backgroundImage) {{
            const m = span.style.backgroundImage.match(/url\(["']?(https?:\/\/[^"')]+)["']?\)/i);
            if (m) coverUrl = m[1];
          }}
          pushQueueItem(out, title, artist, coverUrl, null, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "tidal") {{
        const items = Array.from(document.querySelectorAll('[data-test="play-queue-item"], [data-testid="play-queue-item"]'));
        const activeIdx = items.findIndex((el) => el.getAttribute("data-active") === "true" || el.classList.contains("active"));
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = el.querySelector('[data-test="table-cell-title"], [data-test="title"]')?.textContent || "";
          const artist = el.querySelector('[data-test="grid-item-detail-text-title"], [data-test="artist"]')?.textContent || "";
          const coverUrl = validCoverUrl(el.querySelector("img"));
          const durationMs = parseDurationMs(el.querySelector('[data-test="duration"]')?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "deezer") {{
        const items = Array.from(document.querySelectorAll('[data-testid="queuelist-item"], .queuelist-item'));
        const activeIdx = items.findIndex((el) => el.classList.contains("is-active") || el.getAttribute("aria-current") === "true");
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = el.querySelector('[data-testid="item-title"], .cell-title')?.textContent || "";
          const artist = el.querySelector('[data-testid="item-subtitle"], .cell-artist')?.textContent || "";
          const coverUrl = validCoverUrl(el.querySelector("img"));
          const durationMs = parseDurationMs(el.querySelector('[data-testid="item-duration"], .cell-duration')?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "apple-music") {{
        try {{
          const mk = window.MusicKit?.getInstance?.() || window.MusicKit?.getInstances?.()?.[0];
          const q = mk?.queue || mk?.player?.queue;
          const mkItems = Array.isArray(q?.items) ? q.items : [];
          if (mkItems.length > 0) {{
            const pos = typeof q.position === "number" ? q.position : -1;
            const {{ start, end }} = queueWindowBounds(mkItems.length, pos);
            for (let i = start; i < end; i++) {{
              const item = mkItems[i];
              const attrs = item?.attributes || item || {{}};
              const title = attrs.name || attrs.title || "";
              const artist = attrs.artistName || attrs.artist || "";
              let coverUrl = attrs.artwork?.url || null;
              if (typeof coverUrl === "string") {{
                coverUrl = coverUrl.replace(/\{{w\}}/g, "300").replace(/\{{h\}}/g, "300");
                if (!/^https?:\/\//i.test(coverUrl)) coverUrl = null;
              }} else {{
                coverUrl = null;
              }}
              const dur = typeof attrs.durationInMillis === "number"
                ? attrs.durationInMillis
                : (typeof item?.playbackDuration === "number" ? item.playbackDuration : null);
              pushQueueItem(out, title, artist, coverUrl, dur, pos >= 0 && i === pos);
            }}
            if (out.length > 0) return out;
          }}
        }} catch (_mkErr) {{}}

        const rawItems = querySelectorAllDeep(
          'amp-lcd-queue-item, [data-testid="up-next-item"], [data-testid="queue-item"], [data-testid="track-lockup"], .up-next-item, .queue-item, amp-up-next [role="listitem"], [aria-label*="Up Next" i] [role="listitem"], [aria-label*="Playing Next" i] [role="listitem"], [aria-label*="A seguir" i] [role="listitem"], [aria-label*="Fila" i] [role="listitem"]'
        );
        const items = rawItems.filter((el) => {{
          const rect = el.getBoundingClientRect?.();
          return rect && rect.height > 0 && rect.width > 0;
        }});
        let activeIdx = items.findIndex(
          (el) =>
            el.classList.contains("is-playing") ||
            el.getAttribute("aria-current") === "true" ||
            el.getAttribute("aria-selected") === "true" ||
            el.getAttribute("data-playing") === "true"
        );
        if (activeIdx < 0) {{
          const currentTitle = (navigator.mediaSession?.metadata?.title || "").trim().toLowerCase();
          if (currentTitle) {{
            activeIdx = items.findIndex((el) => {{
              const t = queryFirstDeep(el, '.songs-list-row__song-name, [data-testid="track-title"], .track-lockup__title, .title, .song-name')?.textContent || "";
              return t.trim().toLowerCase() === currentTitle;
            }});
          }}
        }}
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = queryFirstDeep(el, '.songs-list-row__song-name, [data-testid="track-title"], .track-lockup__title, .title, .song-name')?.textContent || "";
          const artist = queryFirstDeep(el, '.songs-list-row__by-line, [data-testid="track-subtitle"], .track-lockup__subtitle, .subtitle, .artist-name')?.textContent || "";
          const coverUrl = validCoverUrl(queryFirstDeep(el, "img"));
          const durationMs = parseDurationMs(queryFirstDeep(el, '.songs-list-row__length, [data-testid="track-duration"], .duration, time')?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "amazon-music") {{
        const items = Array.from(document.querySelectorAll('[data-testid="queue-item"], music-horizontal-item'));
        const activeIdx = items.findIndex((el) => el.hasAttribute("active") || el.classList.contains("active"));
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = el.getAttribute("primary-text") || el.querySelector(".title")?.textContent || "";
          const artist = el.getAttribute("secondary-text") || el.querySelector(".subtitle")?.textContent || "";
          const coverUrl = el.getAttribute("image-src") || validCoverUrl(el.querySelector("img"));
          pushQueueItem(out, title, artist, coverUrl, null, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}

      if (PROVIDER === "qobuz") {{
        const items = Array.from(document.querySelectorAll(".queue-list .track-item, .player-queue .track-item"));
        const activeIdx = items.findIndex((el) => el.classList.contains("playing") || el.classList.contains("active"));
        const {{ start, end }} = queueWindowBounds(items.length, activeIdx);
        for (let i = start; i < end; i++) {{
          const el = items[i];
          const title = el.querySelector(".track-title, .title")?.textContent || "";
          const artist = el.querySelector(".track-artist, .artist")?.textContent || "";
          const coverUrl = validCoverUrl(el.querySelector("img"));
          const durationMs = parseDurationMs(el.querySelector(".track-duration, .duration")?.textContent);
          pushQueueItem(out, title, artist, coverUrl, durationMs, activeIdx >= 0 && i === activeIdx);
        }}
        return out;
      }}
    }} catch (_e) {{}}
    return out;
  }}

  // Volume: cada site guarda o seu e o aplica de novo a cada faixa. Mudar só o elemento de áudio
  // se perde na troca de música, então usamos o controle do próprio player quando ele existe.
  const VOLUME_KEY = "__onda_volume__";
  let wantedVolume = null;
  let pendingVolume = null;
  let pendingStableTicks = 0;
  let lastVolumeInputAt = 0;

  function storeVolume(volume) {{
    try {{
      if (volume === null) localStorage.removeItem(VOLUME_KEY);
      else if (localStorage.getItem(VOLUME_KEY) !== String(volume)) localStorage.setItem(VOLUME_KEY, String(volume));
    }} catch (_e) {{}}
  }}

  // Página recarregada (ou app reaberto): começa no último volume usado, e não em 100%.
  try {{
    const stored = parseFloat(localStorage.getItem(VOLUME_KEY) || "");
    if (stored >= 0 && stored <= 1) wantedVolume = pendingVolume = stored;
  }} catch (_e) {{}}

  function siteVolumeControl() {{
    if (PROVIDER === "youtube-music" || PROVIDER === "youtube") {{
      const player = document.querySelector("#movie_player");
      if (typeof player?.setVolume !== "function" || typeof player.getVolume !== "function") return null;
      return {{
        get: () => player.getVolume() / 100,
        muted: () => Boolean(player.isMuted?.()),
        set: (value) => {{
          player.setVolume(Math.round(value * 100));
          if (value > 0 && player.isMuted?.()) player.unMute?.();
        }},
      }};
    }}
    if (PROVIDER === "apple-music") {{
      const mk = window.MusicKit?.getInstance?.() || window.MusicKit?.getInstances?.()?.[0];
      if (typeof mk?.volume !== "number") return null;
      return {{
        get: () => mk.volume,
        muted: () => false,
        set: (value) => {{ mk.volume = value; }},
      }};
    }}
    return null;
  }}

  function readVolume(media) {{
    try {{
      const control = siteVolumeControl();
      const volume = control?.get();
      if (Number.isFinite(volume)) {{
        return {{ volume: Math.max(0, Math.min(1, volume)), muted: control.muted() }};
      }}
    }} catch (_e) {{}}
    return {{
      volume: Number.isFinite(media?.volume) ? media.volume : 1,
      muted: Boolean(media?.muted),
    }};
  }}

  function setVolume(media, value) {{
    const volume = Math.max(0, Math.min(1, value));
    try {{
      const control = siteVolumeControl();
      if (control) {{
        control.set(volume);
        wantedVolume = null;
        pendingVolume = null;
        storeVolume(volume);
        return;
      }}
    }} catch (_e) {{}}
    if (!media) return;
    media.volume = volume;
    if (volume > 0) media.muted = false;
    wantedVolume = volume;
    storeVolume(volume);
  }}

  // Sites com controle: repõe o volume guardado até o player assentar; depois acompanha o do site.
  function syncSiteVolume() {{
    try {{
      const control = siteVolumeControl();
      const current = control?.get();
      if (!Number.isFinite(current)) return;
      if (Date.now() - lastVolumeInputAt < 800) pendingVolume = null;
      if (pendingVolume === null) {{
        storeVolume(current);
        return;
      }}
      wantedVolume = null;
      if (Math.abs(current - pendingVolume) > 0.006) {{
        control.set(pendingVolume);
        pendingStableTicks = 0;
      }} else if ((pickMediaElement()?.readyState || 0) > 0 && ++pendingStableTicks >= 6) {{
        pendingVolume = null;
      }}
    }} catch (_e) {{}}
  }}

  // Sites sem controle acessível: repõe o volume pedido quando uma faixa começa.
  function restoreVolume(event) {{
    const media = event.target;
    if (wantedVolume === null || !(media instanceof HTMLMediaElement)) return;
    if (media.volume !== wantedVolume) media.volume = wantedVolume;
  }}

  // Se a pessoa mexer no volume pelo próprio site, vale o que ela escolheu lá.
  const isVolumeElement = (el) => el instanceof Element && ["class", "id", "aria-label", "data-testid"]
    .some((name) => /volume|mute/i.test(el.getAttribute(name) || ""));
  for (const type of ["pointerdown", "pointerup", "keydown", "wheel"]) {{
    window.addEventListener(type, (event) => {{
      if (event.composedPath().some(isVolumeElement)) lastVolumeInputAt = Date.now();
    }}, {{ capture: true, passive: true }});
  }}
  window.addEventListener("volumechange", (event) => {{
    if (wantedVolume === null || event.target.volume === wantedVolume) return;
    if (Date.now() - lastVolumeInputAt < 800) {{
      wantedVolume = null;
      storeVolume(null);
    }}
  }}, true);
  window.addEventListener("loadedmetadata", restoreVolume, true);
  window.addEventListener("playing", restoreVolume, true);
  window.addEventListener("loadedmetadata", syncSiteVolume, true);
  window.addEventListener("play", syncSiteVolume, true);
  setInterval(syncSiteVolume, 500);

  // Anúncio tocando no lugar da música. YouTube e YouTube Music marcam o player com "ad-showing"
  // e o <video> passa a ser o do anúncio.
  function readAd() {{
    if (PROVIDER !== "youtube" && PROVIDER !== "youtube-music") return null;
    const player = document.querySelector("#movie_player.ad-showing, .html5-video-player.ad-showing");
    if (!player) return null;
    const video = player.querySelector("video");
    const seconds = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value * 1000) : 0);
    const visible = (el) => Boolean(el && (el.offsetParent || el.getClientRects().length));
    const skipButton = player.querySelector(
      ".ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button, .ytp-ad-skip-button-slot button"
    );
    const skippable = visible(skipButton);
    // "Você poderá pular para o vídeo em 5" / "Skip in 5"
    const preview = player.querySelector(".ytp-ad-preview-text-modern, .ytp-ad-preview-text, .ytp-preview-ad__text");
    const wait = !skippable && visible(preview) ? /(\d+)\s*$/.exec((preview.textContent || "").trim()) : null;
    // "Patrocinado: 1 de 2" / "Sponsored 1 of 2"
    const info = player.querySelector(".ytp-ad-player-overlay-instream-info, .ytp-ad-simple-ad-badge, .ytp-ad-badge__text");
    const part = /(\d+)\s*(?:de|of|\/)\s*(\d+)/i.exec(info?.textContent || "");
    const positionMs = seconds(video?.currentTime);
    let durationMs = seconds(video?.duration);
    // No começo do anúncio o vídeo ainda não sabe a duração: usa o tempo restante que o site mostra.
    if (!durationMs) {{
      const left = player.querySelector(".ytp-ad-duration-remaining")?.textContent || info?.textContent || "";
      const time = /(\d+):(\d{{2}})/.exec(left);
      if (time) durationMs = positionMs + (Number(time[1]) * 60 + Number(time[2])) * 1000;
    }}
    return {{
      positionMs,
      durationMs,
      skippable,
      skipInMs: wait ? Number(wait[1]) * 1000 : null,
      index: part ? Number(part[1]) : null,
      count: part ? Number(part[2]) : null,
    }};
  }}

  function readState() {{
    const media = pickMediaElement();
    const ms = navigator.mediaSession && navigator.mediaSession.metadata;
    const fallback = readDomFallback();

    let title = (ms && ms.title) ? String(ms.title).trim() : fallback.title;
    let artist = (ms && ms.artist) ? String(ms.artist).trim() : fallback.artist;
    let album = (ms && ms.album) ? String(ms.album).trim() : fallback.album;
    let coverUrl = fallback.coverUrl;

    if (ms && Array.isArray(ms.artwork) && ms.artwork.length > 0) {{
      const sorted = ms.artwork.slice().sort((a, b) => {{
        const wa = parseInt(String(a.sizes || "0").split("x")[0], 10) || 0;
        const wb = parseInt(String(b.sizes || "0").split("x")[0], 10) || 0;
        return wb - wa;
      }});
      if (sorted[0] && sorted[0].src) coverUrl = sorted[0].src;
    }}

    let status = "stopped";
    let positionMs = 0;
    let durationMs = 0;
    const {{ volume, muted }} = readVolume(media);

    if (media) {{
      status = (!media.paused && !media.ended) ? "playing" : "paused";
      if (Number.isFinite(media.currentTime)) {{
        positionMs = Math.max(0, Math.floor(media.currentTime * 1000));
      }}
      if (Number.isFinite(media.duration) && media.duration > 0) {{
        durationMs = Math.max(0, Math.floor(media.duration * 1000));
      }}
    }}

    if (status !== "playing" && navigator.mediaSession && navigator.mediaSession.playbackState === "playing") {{
      status = "playing";
    }}

    if (PROVIDER === "youtube-music") {{
      const ppBtn = document.querySelector("ytmusic-player-bar #play-pause-button");
      if (ppBtn) {{
        const lbl = ((ppBtn.getAttribute("aria-label") || ppBtn.getAttribute("title") || "")).toLowerCase();
        if (lbl.includes("paus")) {{
          status = "playing";
        }} else if (lbl.includes("play") || lbl.includes("reproduz") || lbl.includes("tocar")) {{
          if (status === "stopped") status = "paused";
        }}
      }}
      const bar = document.querySelector("ytmusic-player-bar #progress-bar");
      if (bar) {{
        const maxSec = Number(bar.getAttribute("aria-valuemax") || 0);
        const curSec = Number(bar.getAttribute("aria-valuenow") || 0);
        if (Number.isFinite(maxSec) && maxSec > 0) durationMs = Math.floor(maxSec * 1000);
        if (Number.isFinite(curSec) && curSec >= 0) positionMs = Math.floor(curSec * 1000);
      }}
    }}

    function isButtonActive(el) {{
      if (!el) return false;
      const pressed = el.getAttribute("aria-pressed");
      const checked = el.getAttribute("aria-checked");
      if (pressed === "true" || checked === "true") return true;
      if (el.classList && (el.classList.contains("active") || el.classList.contains("is-active"))) return true;
      return false;
    }}

    function readPlaybackExtras() {{
      let shuffle = false;
      let repeat = "off";
      let liked = false;
      try {{
        if (PROVIDER === "youtube-music") {{
          const bar = document.querySelector("ytmusic-player-bar");
          const repAttr = (bar?.getAttribute("repeat-mode") || bar?.getAttribute("repeat") || "").toUpperCase();
          if (repAttr === "ONE") repeat = "track";
          else if (repAttr === "ALL") repeat = "context";
          else {{
            const repBtn = document.querySelector("ytmusic-player-bar .repeat");
            const lbl = (repBtn?.getAttribute("aria-label") || repBtn?.getAttribute("title") || "").toLowerCase();
            if (lbl.includes("one") || lbl.includes("uma")) repeat = "track";
            else if (lbl.includes("all") || lbl.includes("todas") || lbl.includes("tudo") || lbl.includes("turn off") || lbl.includes("desativar")) repeat = "context";
          }}
          const shufBtn = document.querySelector("ytmusic-player-bar .shuffle");
          if (shufBtn) {{
            const lbl = (shufBtn.getAttribute("aria-label") || shufBtn.getAttribute("title") || "").toLowerCase();
            shuffle = isButtonActive(shufBtn) || lbl.includes("turn off") || lbl.includes("desativar") || lbl.includes("shuffle on");
          }}
          const likeRenderer = document.querySelector("ytmusic-player-bar ytmusic-like-button-renderer");
          const likeStatus = (likeRenderer?.getAttribute("like-status") || "").toUpperCase();
          if (likeStatus === "LIKE") {{
            liked = true;
          }} else {{
            const likeBtn = document.querySelector("ytmusic-player-bar #button-shape-like button, ytmusic-player-bar ytmusic-like-button-renderer .like button");
            liked = isButtonActive(likeBtn);
          }}
          return {{ shuffle, repeat, liked }};
        }}

        if (PROVIDER === "apple-music") {{
          const mk = window.MusicKit?.getInstance?.() || window.MusicKit?.getInstances?.()?.[0];
          if (mk) {{
            if (typeof mk.shuffleMode === "number") shuffle = mk.shuffleMode !== 0;
            if (typeof mk.repeatMode === "number") {{
              repeat = mk.repeatMode === 1 ? "track" : (mk.repeatMode === 2 ? "context" : "off");
            }}
          }}
          const shufBtn = querySelectorAllDeep('button[aria-label*="Shuffle" i], button[aria-label*="Aleatório" i], button[data-testid*="shuffle" i]')[0];
          if (shufBtn && isButtonActive(shufBtn)) shuffle = true;
          const repBtn = querySelectorAllDeep('button[aria-label*="Repeat" i], button[aria-label*="Repetir" i], button[data-testid*="repeat" i]')[0];
          if (repBtn) {{
            const lbl = (repBtn.getAttribute("aria-label") || repBtn.getAttribute("title") || "").toLowerCase();
            const state = (repBtn.getAttribute("data-state") || repBtn.getAttribute("aria-checked") || "").toLowerCase();
            if (lbl.includes("one") || lbl.includes("uma") || lbl.includes("1") || state === "one") repeat = "track";
            else if (isButtonActive(repBtn) || lbl.includes("all") || lbl.includes("todas") || state === "all") repeat = "context";
          }}
          const likeBtn = querySelectorAllDeep('button[aria-label*="Favorite" i], button[aria-label*="Love" i], button[aria-label*="Favorit" i], button[aria-label*="Curtir" i], button[data-testid*="favorite" i], button[data-testid*="love" i]')[0];
          liked = isButtonActive(likeBtn);
          return {{ shuffle, repeat, liked }};
        }}

        const shufBtn = document.querySelector('[data-testid="control-button-shuffle"], button[aria-label*="Shuffle" i], button[aria-label*="Aleatório" i]');
        shuffle = isButtonActive(shufBtn);
        const repBtn = document.querySelector('[data-testid="control-button-repeat"], button[aria-label*="Repeat" i], button[aria-label*="Repetir" i]');
        if (repBtn) {{
          const checked = repBtn.getAttribute("aria-checked");
          const lbl = (repBtn.getAttribute("aria-label") || "").toLowerCase();
          if (checked === "mixed" || lbl.includes("one") || lbl.includes("uma")) repeat = "track";
          else if (isButtonActive(repBtn)) repeat = "context";
        }}
        const likeBtn = document.querySelector('[data-testid="add-button"], button[aria-label*="Like" i], button[aria-label*="Favorite" i], button[aria-label*="Curtir" i]');
        if (likeBtn) {{
          const lbl = (likeBtn.getAttribute("aria-label") || "").toLowerCase();
          liked = isButtonActive(likeBtn) || lbl.includes("remove from") || lbl.includes("unlike") || lbl.includes("remover");
        }}
      }} catch (_e) {{}}
      return {{ shuffle, repeat, liked }};
    }}

    const extras = readPlaybackExtras();

    return {{
      provider: PROVIDER,
      title,
      artist,
      album: album || null,
      coverUrl: coverUrl || null,
      status,
      positionMs,
      durationMs,
      volume,
      muted,
      shuffle: extras.shuffle,
      repeat: extras.repeat,
      liked: extras.liked,
      queue: extractQueue(),
      ad: readAd(),
    }};
  }}

  function report(force) {{
    const tauri = window.__TAURI_INTERNALS__;
    if (!tauri || typeof tauri.invoke !== "function") {{
      if (force) console.warn("[MusicHub] __TAURI_INTERNALS__.invoke indisponível neste frame");
      return;
    }}

    const data = readState();
    if (!data.title && !data.artist && !data.ad) return;

    const now = Date.now();
    const queueDigest = data.queue.map((q) => `${{q.id}}:${{q.isCurrent ? 1 : 0}}`).join(",");
    const adDigest = data.ad ? `ad:${{data.ad.skippable}}:${{data.ad.skipInMs}}:${{data.ad.index}}:${{data.ad.durationMs}}` : "";
    const digest = [data.title, data.artist, data.status, data.volume.toFixed(2), data.muted, data.shuffle, data.repeat, data.liked, queueDigest, adDigest].join("|");
    if (!force && digest === lastDigest && now - lastSentAt < 2000) {{
      return;
    }}
    lastDigest = digest;
    lastSentAt = now;

    Promise.resolve(
      tauri.invoke("plugin:event|emit", {{
        event: "webview-telemetry",
        payload: data,
      }})
    ).catch((err) => {{
      console.warn("[MusicHub] telemetry invoke error:", err);
    }});
  }}

  function clickFirst(selectors) {{
    for (const sel of selectors) {{
      const el = document.querySelector(sel) || (PROVIDER === "apple-music" ? querySelectorAllDeep(sel)[0] : null);
      if (el) {{
        const inner = el.shadowRoot?.querySelector("button") || el.querySelector?.("button");
        const target = (inner && typeof inner.click === "function") ? inner : el;
        if (typeof target.click === "function") {{
          target.click();
          return true;
        }}
      }}
    }}
    return false;
  }}

  // Apple Music: comandos pelo MusicKit. Procurar botões pela página toda acha os "Play" de
  // álbuns e as setas das listas, e aí toca outra música em vez de pausar.
  function appleControl(action, value) {{
    if (action !== "toggle" && action !== "next" && action !== "prev" && action !== "seek" && action !== "shuffle" && action !== "repeat") {{
      return false;
    }}
    let mk = null;
    try {{
      mk = window.MusicKit?.getInstance?.() || window.MusicKit?.getInstances?.()?.[0];
    }} catch (_e) {{}}
    if (!mk) {{
      // Sem MusicKit, só o play/pause tem um caminho seguro: o próprio elemento de mídia.
      const media = pickMediaElement();
      if (action === "toggle" && media) {{
        if (media.paused) void media.play();
        else media.pause();
      }}
      return true;
    }}
    const run = (fn) => {{
      try {{
        Promise.resolve(fn()).catch((err) => console.warn("[MusicHub] MusicKit:", err));
      }} catch (err) {{
        console.warn("[MusicHub] MusicKit:", err);
      }}
    }};
    if (action === "toggle") {{
      const playing = typeof mk.isPlaying === "boolean" ? mk.isPlaying : mk.playbackState === 2;
      run(() => (playing ? mk.pause() : mk.play()));
    }} else if (action === "next") {{
      run(() => mk.skipToNextItem());
    }} else if (action === "prev") {{
      run(() => mk.skipToPreviousItem());
    }} else if (action === "seek") {{
      if (typeof value === "number") run(() => mk.seekToTime(Math.max(0, value / 1000)));
    }} else if (action === "shuffle") {{
      run(() => {{ mk.shuffleMode = mk.shuffleMode ? 0 : 1; }});
    }} else if (action === "repeat") {{
      // MusicKit: 0 desligado, 1 uma faixa, 2 todas. Ciclo: desligado → todas → uma → desligado.
      run(() => {{ mk.repeatMode = mk.repeatMode === 0 ? 2 : (mk.repeatMode === 2 ? 1 : 0); }});
    }}
    return true;
  }}

  window.__ONDA_REPORT__ = () => report(true);

  window.__MUSIC_HUB__ = {{
    readState,
    report: () => report(true),
    control(action, value) {{
      const media = pickMediaElement();
      if (PROVIDER === "apple-music" && appleControl(action, value)) {{
        // feito pelo MusicKit
      }} else if (action === "toggle") {{
        const ok = clickFirst([
          "ytmusic-player-bar #play-pause-button",
          '[data-testid="control-button-playpause"]',
          ".ytp-play-button",
          'button[aria-label="Play"], button[aria-label="Pause"]',
        ]);
        if (!ok && media) {{
          if (media.paused) void media.play();
          else media.pause();
        }}
      }} else if (action === "next") {{
        clickFirst([
          "ytmusic-player-bar .next-button",
          '[data-testid="control-button-skip-forward"]',
          ".ytp-next-button",
          'button[aria-label="Next"]',
        ]);
      }} else if (action === "prev") {{
        clickFirst([
          "ytmusic-player-bar .previous-button",
          '[data-testid="control-button-skip-back"]',
          ".ytp-prev-button",
          'button[aria-label="Previous"]',
        ]);
      }} else if (action === "seek" && media && typeof value === "number") {{
        media.currentTime = Math.max(0, value / 1000);
      }} else if (action === "volume" && typeof value === "number") {{
        setVolume(media, value);
      }} else if (action === "repeat") {{
        clickFirst([
          "ytmusic-player-bar .repeat",
          '[data-testid="control-button-repeat"]',
          'button[aria-label*="Repeat" i]',
          'button[aria-label*="Repetir" i]',
          'button[data-testid*="repeat" i]',
        ]);
      }} else if (action === "shuffle") {{
        clickFirst([
          "ytmusic-player-bar .shuffle",
          '[data-testid="control-button-shuffle"]',
          'button[aria-label*="Shuffle" i]',
          'button[aria-label*="Aleatório" i]',
          'button[data-testid*="shuffle" i]',
        ]);
      }} else if (action === "like") {{
        clickFirst([
          "ytmusic-player-bar #button-shape-like button",
          "ytmusic-player-bar ytmusic-like-button-renderer .like button",
          "ytmusic-player-bar ytmusic-like-button-renderer .like",
          '[data-testid="add-button"]',
          'button[aria-label*="Favorite" i]',
          'button[aria-label*="Love" i]',
          'button[aria-label*="Favorit" i]',
          'button[aria-label*="Curtir" i]',
          'button[aria-label*="Like" i]',
          'button[data-testid*="favorite" i]',
          'button[data-testid*="love" i]',
        ]);
      }}
      setTimeout(() => report(true), 120);
      setTimeout(() => report(true), 350);
    }},
  }};

  // Ctrl/Cmd+K abre a paleta de comandos do app mesmo com o foco na página do provedor
  window.addEventListener("keydown", (event) => {{
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    if (event.key.toLowerCase() !== "k") return;
    const tauri = window.__TAURI_INTERNALS__;
    if (!tauri || typeof tauri.invoke !== "function") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    Promise.resolve(tauri.invoke("plugin:event|emit", {{ event: "command-palette", payload: null }})).catch(() => {{}});
  }}, true);

  window.addEventListener("play", () => report(true), true);
  window.addEventListener("pause", () => report(true), true);
  window.addEventListener("loadedmetadata", () => report(true), true);
  window.addEventListener("volumechange", () => report(true), true);
  setInterval(() => report(false), 500);
}})();"##
    )
}
