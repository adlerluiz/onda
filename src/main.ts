import { getCurrentWindow } from '@tauri-apps/api/window';
import { APP_NAME } from './core/brand';
import { bridge, isTauriEnvironment } from './core/bridge';
import { t } from './core/i18n';
import { sceneName } from './core/scene-labels';
import { SceneHost } from './core/scene-host';
import { PluginManager } from './core/plugins';
import { store } from './core/store';
import { OverlayUI } from './ui/overlay';
import { PopoverTooltipController, setPopover } from './ui/popover';

const FULLSCREEN_ENTER_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const FULLSCREEN_EXIT_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const MINI_PREV_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg>`;
const MINI_NEXT_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>`;
const MINI_PLAY_ICON = `<svg width="25" height="25" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
const MINI_PAUSE_ICON = `<svg width="25" height="25" viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z"/></svg>`;
const MINI_RESTORE_ICON = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><path d="M21 3l-7 7"/><rect x="3" y="9" width="12" height="12" rx="2"/></svg>`;
const MINI_PIN_ICON = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
const PLUGIN_WINDOW_CLOSE_ICON = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>`;
const MINI_COVER_PLACEHOLDER_ICON = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;

function formatTimeMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

async function bootstrapMiniplayer(uiRoot: HTMLElement): Promise<void> {
  uiRoot.replaceChildren();
  document.documentElement.classList.add('is-miniplayer');
  document.body.classList.add('is-miniplayer');
  document.title = `${APP_NAME} — ${t('miniplayer')}`;

  const popoverController = new PopoverTooltipController(uiRoot);

  const card = document.createElement('div');
  card.className = 'ui-miniplayer-card ui-interactive';
  card.setAttribute('data-tauri-drag-region', '');

  const hoverActions = document.createElement('div');
  hoverActions.className = 'ui-miniplayer-hover-actions';

  let isAlwaysOnTop = true;
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'ui-miniplayer-corner-btn is-pin is-active';
  pinBtn.innerHTML = MINI_PIN_ICON;
  const syncPinState = (): void => {
    pinBtn.classList.toggle('is-active', isAlwaysOnTop);
    pinBtn.setAttribute('aria-pressed', String(isAlwaysOnTop));
    const label = t('alwaysOnTop');
    setPopover(pinBtn, label);
    pinBtn.setAttribute('aria-label', label);
  };
  syncPinState();
  pinBtn.addEventListener('click', () => {
    void (async () => {
      isAlwaysOnTop = !isAlwaysOnTop;
      syncPinState();
      if (isTauriEnvironment()) {
        try {
          await getCurrentWindow().setAlwaysOnTop(isAlwaysOnTop);
        } catch (err) {
          console.error('Failed to toggle miniplayer always-on-top', err);
        }
      }
    })();
  });

  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className = 'ui-miniplayer-corner-btn';
  restoreBtn.innerHTML = MINI_RESTORE_ICON;
  const restoreLabel = t('restoreWindow');
  setPopover(restoreBtn, restoreLabel);
  restoreBtn.setAttribute('aria-label', restoreLabel);
  restoreBtn.addEventListener('click', () => {
    void (async () => {
      await bridge.focusMainWindow();
    })();
  });

  hoverActions.append(pinBtn, restoreBtn);

  const topRow = document.createElement('div');
  topRow.className = 'ui-miniplayer-top';
  topRow.setAttribute('data-tauri-drag-region', '');

  const coverWrap = document.createElement('div');
  coverWrap.className = 'ui-miniplayer-cover';
  coverWrap.setAttribute('data-tauri-drag-region', '');

  const coverImg = document.createElement('img');
  coverImg.className = 'ui-miniplayer-cover-img';
  coverImg.alt = '';
  coverImg.draggable = false;

  const coverPlaceholder = document.createElement('div');
  coverPlaceholder.className = 'ui-miniplayer-cover-placeholder';
  coverPlaceholder.innerHTML = MINI_COVER_PLACEHOLDER_ICON;

  coverImg.addEventListener('error', () => {
    coverWrap.classList.remove('has-cover');
    coverImg.removeAttribute('src');
  });

  coverWrap.append(coverPlaceholder, coverImg);

  const meta = document.createElement('div');
  meta.className = 'ui-miniplayer-meta';
  meta.setAttribute('data-tauri-drag-region', '');

  const titleEl = document.createElement('div');
  titleEl.className = 'ui-miniplayer-title';
  titleEl.setAttribute('data-tauri-drag-region', '');
  titleEl.textContent = APP_NAME;

  const artistEl = document.createElement('div');
  artistEl.className = 'ui-miniplayer-artist';
  artistEl.setAttribute('data-tauri-drag-region', '');
  artistEl.textContent = '—';

  meta.append(titleEl, artistEl);
  topRow.append(coverWrap, meta);

  const seekRow = document.createElement('div');
  seekRow.className = 'ui-miniplayer-seek-row';

  const seekbar = document.createElement('div');
  seekbar.className = 'ui-miniplayer-seekbar';
  seekbar.setAttribute('role', 'slider');
  seekbar.setAttribute('aria-valuemin', '0');
  seekbar.setAttribute('aria-valuemax', '0');
  seekbar.setAttribute('aria-valuenow', '0');

  const seekTrack = document.createElement('div');
  seekTrack.className = 'ui-miniplayer-seek-track';

  const seekFill = document.createElement('div');
  seekFill.className = 'ui-miniplayer-seek-fill';

  const seekThumb = document.createElement('div');
  seekThumb.className = 'ui-miniplayer-seek-thumb';

  seekTrack.append(seekFill, seekThumb);
  seekbar.appendChild(seekTrack);
  seekRow.appendChild(seekbar);

  const footer = document.createElement('div');
  footer.className = 'ui-miniplayer-footer';

  const controls = document.createElement('div');
  controls.className = 'ui-miniplayer-controls';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'ui-miniplayer-ctrl-btn';
  prevBtn.innerHTML = MINI_PREV_ICON;
  prevBtn.setAttribute('aria-label', t('backToPlayer'));
  prevBtn.addEventListener('click', () => {
    void bridge.sendCommand({ type: 'playback.prev' });
  });

  const playPauseBtn = document.createElement('button');
  playPauseBtn.type = 'button';
  playPauseBtn.className = 'ui-miniplayer-ctrl-btn is-play';
  playPauseBtn.innerHTML = MINI_PLAY_ICON;
  playPauseBtn.addEventListener('click', () => {
    void bridge.sendCommand({ type: 'playback.toggle' });
  });

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'ui-miniplayer-ctrl-btn';
  nextBtn.innerHTML = MINI_NEXT_ICON;
  nextBtn.addEventListener('click', () => {
    void bridge.sendCommand({ type: 'playback.next' });
  });

  controls.append(prevBtn, playPauseBtn, nextBtn);

  const timeEl = document.createElement('div');
  timeEl.className = 'ui-miniplayer-time';
  timeEl.textContent = '00:00 / 00:00';

  footer.append(controls, timeEl);
  card.append(hoverActions, topRow, seekRow, footer);
  uiRoot.appendChild(card);

  let latestSnapshot: Awaited<ReturnType<typeof bridge.getSnapshot>> | null = null;
  let lastCoverUrl = '';
  let isSeeking = false;
  let seekRatio = 0;

  const getInterpolatedPositionMs = (): number => {
    if (!latestSnapshot) return 0;
    const duration = Math.max(0, latestSnapshot.track?.durationMs ?? 0);
    const base = Math.max(0, latestSnapshot.playback.positionMs ?? 0);
    if (latestSnapshot.playback.status !== 'playing') {
      return duration > 0 ? Math.min(duration, base) : base;
    }
    const elapsed = Math.max(0, Date.now() - latestSnapshot.playback.syncedAt);
    const pos = base + elapsed;
    return duration > 0 ? Math.min(duration, pos) : pos;
  };

  const renderProgress = (): void => {
    const duration = Math.max(0, latestSnapshot?.track?.durationMs ?? 0);
    const current = isSeeking ? Math.round(seekRatio * duration) : getInterpolatedPositionMs();
    const ratio = duration > 0 ? Math.max(0, Math.min(1, current / duration)) : 0;
    const pct = `${(ratio * 100).toFixed(2)}%`;

    seekFill.style.width = pct;
    seekThumb.style.left = pct;
    seekbar.setAttribute('aria-valuemax', String(duration));
    seekbar.setAttribute('aria-valuenow', String(Math.round(current)));
    timeEl.textContent = `${formatTimeMs(current)} / ${formatTimeMs(duration)}`;
  };

  const renderSnapshot = (): void => {
    if (!latestSnapshot) return;
    const track = latestSnapshot.track;
    titleEl.textContent = track?.title?.trim() || APP_NAME;
    artistEl.textContent = track?.artist?.trim() || '—';

    const nextCover = track?.coverUrl?.trim() || '';
    if (nextCover !== lastCoverUrl) {
      lastCoverUrl = nextCover;
      if (nextCover) {
        coverImg.src = nextCover;
        coverWrap.classList.add('has-cover');
      } else {
        coverImg.removeAttribute('src');
        coverWrap.classList.remove('has-cover');
      }
    }

    const isPlaying = latestSnapshot.playback.status === 'playing';
    playPauseBtn.innerHTML = isPlaying ? MINI_PAUSE_ICON : MINI_PLAY_ICON;
    renderProgress();
  };

  const computeRatioFromPointer = (clientX: number): number => {
    const rect = seekbar.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const onSeekPointerDown = (event: PointerEvent): void => {
    const duration = latestSnapshot?.track?.durationMs ?? 0;
    if (duration <= 0) return;
    isSeeking = true;
    seekbar.classList.add('is-seeking');
    seekbar.setPointerCapture(event.pointerId);
    seekRatio = computeRatioFromPointer(event.clientX);
    renderProgress();
  };

  const onSeekPointerMove = (event: PointerEvent): void => {
    if (!isSeeking) return;
    seekRatio = computeRatioFromPointer(event.clientX);
    renderProgress();
  };

  const onSeekPointerEnd = (event: PointerEvent): void => {
    if (!isSeeking) return;
    isSeeking = false;
    seekbar.classList.remove('is-seeking');
    if (seekbar.hasPointerCapture(event.pointerId)) {
      seekbar.releasePointerCapture(event.pointerId);
    }
    const duration = latestSnapshot?.track?.durationMs ?? 0;
    if (duration > 0) {
      const targetMs = Math.round(seekRatio * duration);
      void bridge.sendCommand({ type: 'playback.seek', positionMs: targetMs });
    }
  };

  seekbar.addEventListener('pointerdown', onSeekPointerDown);
  seekbar.addEventListener('pointermove', onSeekPointerMove);
  seekbar.addEventListener('pointerup', onSeekPointerEnd);
  seekbar.addEventListener('pointercancel', onSeekPointerEnd);

  const unsubscribeStore = store.subscribe((state) => {
    if (state.snapshot) {
      latestSnapshot = state.snapshot;
      renderSnapshot();
    }
  });

  const [snapshot, catalog] = await Promise.all([
    bridge.getSnapshot(),
    bridge.getScenesCatalog(),
  ]);
  latestSnapshot = snapshot;
  store.setInitialData(snapshot, catalog);
  renderSnapshot();

  const unsubscribeEvents = await bridge.subscribeEvents((event) => {
    store.applyEvent(event);
  });

  const progressTimer = window.setInterval(() => {
    if (!isSeeking && latestSnapshot?.playback.status === 'playing') {
      renderProgress();
    }
  }, 300);

  window.addEventListener('beforeunload', () => {
    window.clearInterval(progressTimer);
    popoverController.destroy();
    seekbar.removeEventListener('pointerdown', onSeekPointerDown);
    seekbar.removeEventListener('pointermove', onSeekPointerMove);
    seekbar.removeEventListener('pointerup', onSeekPointerEnd);
    seekbar.removeEventListener('pointercancel', onSeekPointerEnd);
    unsubscribeStore();
    unsubscribeEvents();
  });
}

async function bootstrapDetachedVisualizer(
  sceneRoot: HTMLElement,
  uiRoot: HTMLElement,
): Promise<void> {
  uiRoot.replaceChildren();
  document.title = `${APP_NAME} — ${t('customView')}`;
  document.body.classList.add('custom-view-active', 'is-detached-visualizer');

  const sceneHost = new SceneHost(sceneRoot);
  const popoverController = new PopoverTooltipController(uiRoot);

  const controlsWrap = document.createElement('div');
  controlsWrap.className = 'ui-detached-controls ui-interactive';

  const sceneSelect = document.createElement('select');
  sceneSelect.className = 'ui-detached-scene-select';
  sceneSelect.setAttribute('aria-label', t('customView'));
  sceneSelect.addEventListener('change', () => {
    void bridge.sendCommand({ type: 'scene.select', sceneId: sceneSelect.value });
  });

  const fsBtn = document.createElement('button');
  fsBtn.type = 'button';
  fsBtn.className = 'ui-immersive-corner-btn';

  let isFullscreen = false;
  let idleTimer: number | null = null;
  let hovered = false;

  const syncFullscreenBtn = (): void => {
    const label = isFullscreen ? t('exitFullscreen') : t('enterFullscreen');
    fsBtn.innerHTML = isFullscreen ? FULLSCREEN_EXIT_ICON : FULLSCREEN_ENTER_ICON;
    fsBtn.classList.toggle('is-active', isFullscreen);
    setPopover(fsBtn, label);
    fsBtn.setAttribute('aria-label', label);
  };

  const setFullscreen = async (next: boolean): Promise<void> => {
    isFullscreen = next;
    syncFullscreenBtn();
    try {
      if (isTauriEnvironment()) {
        await getCurrentWindow().setFullscreen(next);
      } else if (next) {
        await document.documentElement.requestFullscreen?.();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      }
    } catch (err) {
      console.error('Failed to toggle detached fullscreen', err);
    }
  };

  const clearIdle = (): void => {
    if (idleTimer !== null) {
      window.clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const scheduleHide = (): void => {
    clearIdle();
    if (hovered) return;
    idleTimer = window.setTimeout(() => {
      idleTimer = null;
      if (!hovered) {
        controlsWrap.classList.add('is-idle-hidden');
      }
    }, 3000);
  };

  const revealControls = (): void => {
    controlsWrap.classList.remove('is-idle-hidden');
    scheduleHide();
  };

  syncFullscreenBtn();
  fsBtn.addEventListener('click', () => {
    void setFullscreen(!isFullscreen);
  });

  controlsWrap.addEventListener('pointerenter', () => {
    hovered = true;
    clearIdle();
    controlsWrap.classList.remove('is-idle-hidden');
  });
  controlsWrap.addEventListener('pointerleave', () => {
    hovered = false;
    scheduleHide();
  });

  controlsWrap.append(sceneSelect, fsBtn);
  uiRoot.appendChild(controlsWrap);
  scheduleHide();

  const onPointerMove = (): void => revealControls();
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && isFullscreen) {
      event.preventDefault();
      void setFullscreen(false);
    } else if (event.key === 'F11') {
      event.preventDefault();
      void setFullscreen(!isFullscreen);
    }
  };
  const onFullscreenChange = (): void => {
    if (isTauriEnvironment()) return;
    const active = Boolean(document.fullscreenElement);
    if (isFullscreen !== active) {
      isFullscreen = active;
      syncFullscreenBtn();
    }
  };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('keydown', onKeyDown);
  document.addEventListener('fullscreenchange', onFullscreenChange);

  const unsubscribeStore = store.subscribe((state) => {
    if (state.catalog.length > 0 && sceneSelect.options.length !== state.catalog.length) {
      sceneSelect.innerHTML = '';
      for (const scene of state.catalog) {
        const opt = document.createElement('option');
        opt.value = scene.id;
        opt.textContent = sceneName(scene);
        sceneSelect.appendChild(opt);
      }
    }
    if (state.snapshot) {
      sceneSelect.value = state.snapshot.scene.sceneId;
      sceneHost.syncState(state.snapshot);
    }
  });

  const [snapshot, catalog] = await Promise.all([
    bridge.getSnapshot(),
    bridge.getScenesCatalog(),
  ]);
  store.setInitialData(snapshot, catalog);

  const unsubscribeEvents = await bridge.subscribeEvents((event) => {
    store.applyEvent(event);
  });

  const unsubscribeAudio = await bridge.subscribeAudio((frame) => {
    sceneHost.pushAudioFrame(frame);
  });

  window.addEventListener('beforeunload', () => {
    clearIdle();
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    popoverController.destroy();
    unsubscribeStore();
    unsubscribeEvents();
    unsubscribeAudio();
    sceneHost.destroy();
  });
}

/**
 * Janela própria de um plugin (`ctx.ui.openWindow`). Recebe música e áudio pelos mesmos eventos
 * da janela principal e entrega o `root` para o `renderWindow(ctx)` do plugin desenhar.
 */
async function bootstrapPluginWindow(
  uiRoot: HTMLElement,
  pluginId: string,
  windowId: string,
  startsOnTop: boolean,
): Promise<void> {
  uiRoot.replaceChildren();
  document.documentElement.classList.add('is-plugin-window');
  document.body.classList.add('is-plugin-window');

  const root = document.createElement('div');
  root.className = 'ui-plugin-window-root';
  uiRoot.appendChild(root);

  // Sem a barra do sistema: arrastar por qualquer ponto que não seja um controle move a janela.
  root.addEventListener('mousedown', (event) => {
    const target = event.target as HTMLElement | null;
    if (event.button !== 0 || !isTauriEnvironment()) return;
    if (target?.closest('button, a, input, select, textarea, label, [contenteditable], [data-no-drag]')) return;
    event.preventDefault();
    void getCurrentWindow().startDragging();
  });

  // Sem a barra do sistema: fixar por cima e fechar aparecem com o mouse em cima, como no miniplayer.
  const actions = document.createElement('div');
  actions.className = 'ui-miniplayer-hover-actions ui-plugin-window-actions';
  let onTop = startsOnTop;
  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'ui-miniplayer-corner-btn is-pin';
  pinBtn.innerHTML = MINI_PIN_ICON;
  const syncPin = (): void => {
    pinBtn.classList.toggle('is-active', onTop);
    pinBtn.setAttribute('aria-pressed', String(onTop));
    setPopover(pinBtn, t('alwaysOnTop'));
    pinBtn.setAttribute('aria-label', t('alwaysOnTop'));
  };
  syncPin();
  pinBtn.addEventListener('click', () => {
    onTop = !onTop;
    syncPin();
    if (isTauriEnvironment()) {
      getCurrentWindow()
        .setAlwaysOnTop(onTop)
        .catch((err) => console.error('Failed to toggle plugin window always-on-top', err));
    }
  });
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'ui-miniplayer-corner-btn';
  closeBtn.innerHTML = PLUGIN_WINDOW_CLOSE_ICON;
  setPopover(closeBtn, t('close'));
  closeBtn.setAttribute('aria-label', t('close'));
  closeBtn.addEventListener('click', () => {
    if (isTauriEnvironment()) void getCurrentWindow().close();
    else window.close();
  });
  actions.append(pinBtn, closeBtn);
  uiRoot.appendChild(actions);
  new PopoverTooltipController(uiRoot);

  const toast = (message: string): void => {
    const el = document.createElement('div');
    el.className = 'ui-plugin-window-toast';
    el.textContent = message;
    uiRoot.appendChild(el);
    window.setTimeout(() => el.remove(), 2800);
  };

  const [snapshot, catalog] = await Promise.all([bridge.getSnapshot(), bridge.getScenesCatalog()]);
  store.setInitialData(snapshot, catalog);
  const unsubscribeEvents = await bridge.subscribeEvents((event) => store.applyEvent(event));

  // Ações, widgets e toasts são da janela principal; aqui só o conteúdo da janela.
  const pluginManager = new PluginManager({
    addAction: () => () => undefined,
    refreshActions: () => undefined,
    addOverlayWidget: (_pluginId, _id, elementOrHtml) => {
      const host = document.createElement('div');
      if (typeof elementOrHtml === 'string') host.innerHTML = elementOrHtml;
      else host.appendChild(elementOrHtml);
      root.appendChild(host);
      return () => host.remove();
    },
    showToast: toast,
  });
  const error = await pluginManager.renderWindow(pluginId, windowId, root);
  if (error) {
    const message = document.createElement('p');
    message.className = 'ui-plugin-window-error';
    message.textContent = error;
    root.replaceChildren(message);
  }

  window.addEventListener('beforeunload', () => {
    void pluginManager.destroy();
    unsubscribeEvents();
  });
}

async function bootstrap(): Promise<void> {
  document.title = APP_NAME;
  const sceneRoot = document.getElementById('scene-root');
  const uiRoot = document.getElementById('ui-overlay');

  if (!sceneRoot || !uiRoot) {
    throw new Error('Required root elements (#scene-root, #ui-overlay) not found.');
  }

  const searchParams = new URLSearchParams(window.location.search);
  const pluginWindow = searchParams.get('pluginWindow');
  if (pluginWindow) {
    await bootstrapPluginWindow(
      uiRoot,
      pluginWindow,
      searchParams.get('window') ?? 'main',
      searchParams.get('top') === '1',
    );
    return;
  }
  if (searchParams.get('miniplayer') === '1') {
    await bootstrapMiniplayer(uiRoot);
    return;
  }

  const isDetached = searchParams.get('detached') === '1';
  if (isDetached) {
    await bootstrapDetachedVisualizer(sceneRoot, uiRoot);
    return;
  }

  const sceneHost = new SceneHost(sceneRoot);
  let latestSnapshot = null as Awaited<ReturnType<typeof bridge.getSnapshot>> | null;

  const overlay = new OverlayUI(
    uiRoot,
    (customViewOpen) => {
      if (customViewOpen && latestSnapshot) {
        sceneHost.syncState(latestSnapshot);
      }
    },
    (previewSnapshot) => {
      latestSnapshot = previewSnapshot;
      if (document.body.classList.contains('custom-view-active')) {
        sceneHost.syncState(previewSnapshot);
      }
    },
  );

  const unsubscribeStore = store.subscribe((state) => {
    if (state.snapshot) {
      latestSnapshot = state.snapshot;
      if (document.body.classList.contains('custom-view-active')) {
        sceneHost.syncState(state.snapshot);
      }
    }
    overlay.update(state);
  });

  const [snapshot, catalog] = await Promise.all([
    bridge.getSnapshot(),
    bridge.getScenesCatalog(),
  ]);
  latestSnapshot = snapshot;
  store.setInitialData(snapshot, catalog);

  const pluginManager = new PluginManager({
    addAction: (pluginId, pluginName, opts) => overlay.addPluginAction(pluginId, pluginName, opts),
    refreshActions: () => overlay.refreshActions(),
    addOverlayWidget: (pluginId, id, elementOrHtml) =>
      overlay.addPluginOverlayWidget(pluginId, id, elementOrHtml),
    showToast: (message) => overlay.showToast(message),
  });
  overlay.setOnPluginsChanged(() => pluginManager.sync());
  await pluginManager.init();

  const unsubscribeEvents = await bridge.subscribeEvents((event) => {
    store.applyEvent(event);
  });

  const unsubscribeAudio = await bridge.subscribeAudio((frame) => {
    if (document.body.classList.contains('custom-view-active')) {
      sceneHost.pushAudioFrame(frame);
    }
  });

  window.addEventListener('beforeunload', () => {
    void pluginManager.destroy();
    unsubscribeStore();
    unsubscribeEvents();
    unsubscribeAudio();
    overlay.destroy();
    sceneHost.destroy();
  });
}

void bootstrap().catch((err) => {
  console.error(`Failed to initialize ${APP_NAME} desktop:`, err);
});
