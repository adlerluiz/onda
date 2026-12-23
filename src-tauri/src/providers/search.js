(function (target, query) {
  // Leva a página do provedor até a busca sem recarregar, para não cortar a música que toca.
  // Se o site ignorar o pedido, recarrega na página de busca.
  const url = new URL(target);
  const reload = () => {
    window.__ONDA_LEAVING__ = true; // sem o aviso "Sair do site?"
    window.location.assign(url.href);
  };
  if (url.origin !== window.location.origin || document.readyState === "loading" || !document.body) {
    reload();
    return;
  }

  const normalized = (href) => {
    const { pathname, searchParams } = new URL(href);
    searchParams.sort();
    let path = pathname;
    try {
      path = decodeURIComponent(pathname);
    } catch (_e) {}
    return `${path}?${searchParams}`;
  };
  if (normalized(window.location.href) === normalized(url.href)) return;

  const attempt = (window.__ONDA_SEARCH__ = (window.__ONDA_SEARCH__ || 0) + 1);
  let added = 0;
  const observer = new MutationObserver((records) => {
    for (const record of records) added += record.addedNodes.length;
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const path = url.pathname + url.search;
  try {
    const youtubeApp = document.querySelector("ytd-app, ytmusic-app");
    if (youtubeApp) {
      youtubeApp.dispatchEvent(
        new CustomEvent("yt-navigate", {
          bubbles: true,
          composed: true,
          detail: {
            endpoint: {
              commandMetadata: {
                webCommandMetadata: { url: path, webPageType: "WEB_PAGE_TYPE_SEARCH", rootVe: 4724 },
              },
              searchEndpoint: { query },
            },
          },
        }),
      );
    } else {
      window.history.pushState({}, "", path);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    }
  } catch (_e) {
    observer.disconnect();
    reload();
    return;
  }

  setTimeout(() => {
    observer.disconnect();
    // Uma busca mais nova já assumiu a navegação.
    if (window.__ONDA_SEARCH__ !== attempt) return;
    if (added < 20) reload();
  }, 3500);
})
