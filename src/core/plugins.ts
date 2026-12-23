import type {
  AudioFrame,
  PlayerSnapshot,
  ProviderId,
  SceneManifest,
  VisualSceneInstance,
} from '@music-visualizer/protocol';
import {
  getDynamicSceneManifests,
  getSceneCatalog,
  registerDynamicScene,
  unregisterDynamicScene,
} from '../scenes/registry';
import { bridge, type InstalledPluginInfo, type PluginManifest } from './bridge';
import { store } from './store';

/**
 * Uma ação do plugin. Ela entra no menu "⋯" do topo e na paleta (Ctrl+K), nunca direto na barra:
 * quem decide o que fica fixado na barra é o usuário.
 */
export interface PluginActionOptions {
  /** Único dentro do plugin. */
  id: string;
  title: string;
  iconSvg: string;
  onClick: () => void | Promise<void>;
  /** Termos extras para a busca da paleta. */
  keywords?: string;
  /** Liga/desliga, mostrado na barra, no menu e na paleta. Chame `ctx.ui.refreshActions()` quando mudar. */
  isActive?: () => boolean;
}

/**
 * Janela própria do plugin: uma janela comum do sistema, que o usuário move, redimensiona e fecha,
 * e que fica visível em qualquer tela do Onda, inclusive por cima do player da fonte.
 * O conteúdo vem do export `renderWindow(ctx)` do plugin, chamado dentro da janela.
 */
export interface PluginWindowOptions {
  /** Único dentro do plugin: letras, números, '_' ou '-'. */
  id: string;
  /** Padrão: o nome do plugin. */
  title?: string;
  /** Em pixels; padrão 320 × 240. */
  width?: number;
  height?: number;
  /** Fica acima das outras janelas. Padrão: não. */
  alwaysOnTop?: boolean;
  /** Padrão: sim. */
  resizable?: boolean;
}

/**
 * CSS do plugin na página de uma fonte (ex.: fundo rosa no YouTube Music). Só CSS: a página roda
 * com a conta do usuário, e o plugin não executa código nela. Exige `"sources"` em `permissions`.
 */
export interface PluginPageStyleOptions {
  /** Único dentro do plugin: letras, números, '_' ou '-'. Repetir o id troca o CSS. */
  id: string;
  /** Fonte de site: 'youtube-music', 'spotify', 'youtube'… */
  provider: ProviderId;
  css: string;
}

/** Só existe dentro da janela do plugin. */
export interface PluginWindowHandle {
  /** O `id` passado em `openWindow`. */
  readonly id: string;
  /** Onde o plugin desenha o conteúdo da janela. */
  readonly root: HTMLElement;
  close(): void;
}

/** @deprecated Use {@link PluginActionOptions} com `ctx.ui.addAction`. */
export type PluginHeaderButtonOptions = PluginActionOptions;

export interface PluginUiHost {
  addAction(pluginId: string, pluginName: string, opts: PluginActionOptions): () => void;
  refreshActions(): void;
  addOverlayWidget(pluginId: string, id: string, elementOrHtml: HTMLElement | string): () => void;
  showToast(message: string): void;
}

export interface OndaPluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  getSnapshot(): PlayerSnapshot | null;
  onSnapshot(cb: (snapshot: PlayerSnapshot) => void): () => void;
  onTrackChange(cb: (track: PlayerSnapshot['track']) => void): () => void;
  onAudioFrame(cb: (frame: AudioFrame) => void): () => void;
  playback: {
    toggle(): Promise<void>;
    next(): Promise<void>;
    prev(): Promise<void>;
    seek(positionMs: number): Promise<void>;
    setVolume(value: number): Promise<void>;
  };
  ui: {
    /** Registra uma ação no menu "⋯" e na paleta. Devolve a função que a remove. */
    addAction(opts: PluginActionOptions): () => void;
    /** Avisa que o `isActive` de alguma ação do plugin mudou. */
    refreshActions(): void;
    /** @deprecated Mesmo que `addAction`: a ação vai para o menu "⋯", não direto na barra. */
    addHeaderButton(opts: PluginHeaderButtonOptions): () => void;
    addOverlayWidget(id: string, elementOrHtml: HTMLElement | string): () => void;
    showToast(message: string): void;
    /** Abre (ou traz para frente) uma janela do plugin. */
    openWindow(opts: PluginWindowOptions): Promise<void>;
    closeWindow(id: string): Promise<void>;
  };
  /** Presente só quando o código roda dentro de uma janela do plugin (`renderWindow`). */
  readonly window?: PluginWindowHandle;
  scenes: {
    register(manifest: SceneManifest, factory: () => VisualSceneInstance): () => void;
  };
  /** Páginas das fontes de música. */
  sources: {
    /** Põe o CSS na página da fonte, agora e a cada recarregamento. Devolve a função que tira. */
    addStyle(opts: PluginPageStyleOptions): Promise<() => void>;
  };
  storage: {
    get<T = unknown>(key: string): T | null;
    set(key: string, value: unknown): void;
  };
}

type WindowRenderer = (ctx: OndaPluginContext) => void | (() => void) | Promise<void | (() => void)>;

interface PluginModuleExports {
  activate?: (ctx: OndaPluginContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
  renderWindow?: WindowRenderer;
  default?: {
    activate?: (ctx: OndaPluginContext) => void | Promise<void>;
    deactivate?: () => void | Promise<void>;
    renderWindow?: WindowRenderer;
  };
}

interface ActivePluginRuntime {
  info: InstalledPluginInfo;
  blobUrl: string;
  deactivateFn?: () => void | Promise<void>;
  cleanups: Array<() => void>;
}

export class PluginManager {
  private readonly uiHost: PluginUiHost;
  private activePlugins = new Map<string, ActivePluginRuntime>();
  private audioSubscribers = new Set<(frame: AudioFrame) => void>();
  private unsubAudio: (() => void) | null = null;
  private syncing: Promise<void> | null = null;

  constructor(uiHost: PluginUiHost) {
    this.uiHost = uiHost;
  }

  async init(): Promise<void> {
    await this.sync();
  }

  async sync(): Promise<void> {
    if (this.syncing) {
      return this.syncing;
    }
    this.syncing = this.doSync().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async doSync(): Promise<void> {
    const installed = await bridge.listPlugins();
    const desiredIds = new Set(
      installed.filter((p) => p.enabled).map((p) => p.manifest.id),
    );

    // Deactivate removed or disabled plugins
    for (const [pluginId, runtime] of this.activePlugins.entries()) {
      const next = installed.find((p) => p.manifest.id === pluginId && p.enabled);
      if (!next || next.entryCode !== runtime.info.entryCode) {
        await this.deactivatePlugin(pluginId);
        // Desligado, removido ou atualizado: as janelas dele fecham junto.
        void bridge.closePluginWindows(pluginId).catch(() => undefined);
      }
    }

    // Activate newly enabled or updated plugins
    for (const item of installed) {
      if (!desiredIds.has(item.manifest.id)) continue;
      if (this.activePlugins.has(item.manifest.id)) continue;
      await this.activatePlugin(item);
    }

    this.syncCatalogToStore();
    await this.ensureAudioSubscription();
  }

  private async activatePlugin(info: InstalledPluginInfo): Promise<void> {
    const pluginId = info.manifest.id;
    const blob = new Blob([info.entryCode], { type: 'text/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const cleanups: Array<() => void> = [];

    try {
      const mod = (await import(/* @vite-ignore */ blobUrl)) as PluginModuleExports;
      const activateFn = mod.activate ?? mod.default?.activate;
      const deactivateFn = mod.deactivate ?? mod.default?.deactivate;

      const ctx = this.createContext(info, cleanups);
      this.activePlugins.set(pluginId, {
        info,
        blobUrl,
        deactivateFn,
        cleanups,
      });

      if (typeof activateFn === 'function') {
        await activateFn(ctx);
      }
    } catch (err) {
      console.error(`Failed to activate plugin "${pluginId}":`, err);
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          // ignore cleanup errors
        }
      }
      this.activePlugins.delete(pluginId);
      URL.revokeObjectURL(blobUrl);
    }
  }

  private async deactivatePlugin(pluginId: string): Promise<void> {
    const runtime = this.activePlugins.get(pluginId);
    if (!runtime) return;

    this.activePlugins.delete(pluginId);

    if (typeof runtime.deactivateFn === 'function') {
      try {
        await runtime.deactivateFn();
      } catch (err) {
        console.error(`Error in deactivate() of plugin "${pluginId}":`, err);
      }
    }

    for (const cleanup of runtime.cleanups) {
      try {
        cleanup();
      } catch (err) {
        console.error(`Error cleaning up plugin "${pluginId}":`, err);
      }
    }

    URL.revokeObjectURL(runtime.blobUrl);
  }

  /**
   * Dentro da janela do plugin: carrega o código dele e chama `renderWindow(ctx)`.
   * Devolve uma mensagem de erro para mostrar na janela, ou `null` quando deu certo.
   */
  async renderWindow(pluginId: string, windowId: string, root: HTMLElement): Promise<string | null> {
    const info = (await bridge.listPlugins()).find((p) => p.manifest.id === pluginId);
    if (!info?.enabled) return `Plugin "${pluginId}" não está instalado ou está desligado.`;
    const cleanups: Array<() => void> = [];
    const blobUrl = URL.createObjectURL(new Blob([info.entryCode], { type: 'text/javascript' }));
    try {
      const mod = (await import(/* @vite-ignore */ blobUrl)) as PluginModuleExports;
      const render = mod.renderWindow ?? mod.default?.renderWindow;
      if (typeof render !== 'function') return `"${info.manifest.name}" não desenha janelas (falta renderWindow).`;
      const handle: PluginWindowHandle = {
        id: windowId,
        root,
        close: () => void bridge.closePluginWindows(pluginId, windowId),
      };
      this.activePlugins.set(pluginId, { info, blobUrl, cleanups });
      const cleanup = await render(this.createContext(info, cleanups, handle));
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      await this.ensureAudioSubscription();
      return null;
    } catch (err) {
      console.error(`Plugin "${pluginId}" failed to render window "${windowId}":`, err);
      return `Erro no plugin "${info.manifest.name}": ${String(err)}`;
    }
  }

  private createContext(
    info: InstalledPluginInfo,
    cleanups: Array<() => void>,
    windowHandle?: PluginWindowHandle,
  ): OndaPluginContext {
    const pluginId = info.manifest.id;
    const storagePrefix = `onda_plugin_${pluginId}_`;
    const addAction = (opts: PluginActionOptions): (() => void) => {
      const unsub = this.uiHost.addAction(pluginId, info.manifest.name, opts);
      cleanups.push(unsub);
      return unsub;
    };

    return {
      pluginId,
      manifest: info.manifest,
      getSnapshot: () => store.getState().snapshot,
      onSnapshot: (cb) => {
        const unsub = store.subscribe((state) => {
          if (state.snapshot) cb(state.snapshot);
        });
        cleanups.push(unsub);
        return unsub;
      },
      onTrackChange: (cb) => {
        let lastTrackId = store.getState().snapshot?.track?.id ?? null;
        const unsub = store.subscribe((state) => {
          const nextId = state.snapshot?.track?.id ?? null;
          if (nextId !== lastTrackId) {
            lastTrackId = nextId;
            if (state.snapshot) {
              cb(state.snapshot.track);
            }
          }
        });
        cleanups.push(unsub);
        return unsub;
      },
      onAudioFrame: (cb) => {
        this.audioSubscribers.add(cb);
        void this.ensureAudioSubscription();
        const unsub = () => {
          this.audioSubscribers.delete(cb);
        };
        cleanups.push(unsub);
        return unsub;
      },
      playback: {
        toggle: () => bridge.sendCommand({ type: 'playback.toggle' }),
        next: () => bridge.sendCommand({ type: 'playback.next' }),
        prev: () => bridge.sendCommand({ type: 'playback.prev' }),
        seek: (positionMs: number) => bridge.sendCommand({ type: 'playback.seek', positionMs }),
        setVolume: (value: number) => bridge.sendCommand({ type: 'playback.volume', value }),
      },
      ui: {
        addAction: (opts) => addAction(opts),
        refreshActions: () => this.uiHost.refreshActions(),
        addHeaderButton: (opts) => addAction(opts),
        addOverlayWidget: (id, elementOrHtml) => {
          const unsub = this.uiHost.addOverlayWidget(pluginId, id, elementOrHtml);
          cleanups.push(unsub);
          return unsub;
        },
        showToast: (message) => {
          this.uiHost.showToast(message);
        },
        openWindow: (opts) =>
          bridge.openPluginWindow({
            pluginId,
            windowId: opts.id,
            title: opts.title,
            width: opts.width,
            height: opts.height,
            alwaysOnTop: opts.alwaysOnTop,
            resizable: opts.resizable,
          }),
        closeWindow: (id) => bridge.closePluginWindows(pluginId, id),
      },
      window: windowHandle,
      scenes: {
        register: (manifest, factory) => {
          registerDynamicScene(manifest, factory);
          this.syncCatalogToStore();
          const unsub = () => {
            unregisterDynamicScene(manifest.id);
            this.syncCatalogToStore();
          };
          cleanups.push(unsub);
          return unsub;
        },
      },
      sources: {
        addStyle: async (opts) => {
          await bridge.setPluginPageStyle(pluginId, opts.id, opts.provider, opts.css);
          let removed = false;
          const remove = () => {
            if (removed) return;
            removed = true;
            void bridge.removePluginPageStyles(pluginId, opts.id).catch(() => undefined);
          };
          cleanups.push(remove);
          return remove;
        },
      },
      storage: {
        get: <T = unknown>(key: string): T | null => {
          try {
            const raw = localStorage.getItem(`${storagePrefix}${key}`);
            return raw === null ? null : (JSON.parse(raw) as T);
          } catch {
            return null;
          }
        },
        set: (key: string, value: unknown): void => {
          try {
            localStorage.setItem(`${storagePrefix}${key}`, JSON.stringify(value));
          } catch {
            // ignore storage errors
          }
        },
      },
    };
  }

  private syncCatalogToStore(): void {
    const dynamicScenes = getDynamicSceneManifests();
    void bridge.setPluginScenes(dynamicScenes);
    const current = store.getState().catalog;
    if (current.length === 0 && store.getState().snapshot === null) {
      return;
    }
    store.setCatalog(getSceneCatalog());
  }

  private async ensureAudioSubscription(): Promise<void> {
    if (this.audioSubscribers.size === 0) {
      if (this.unsubAudio) {
        this.unsubAudio();
        this.unsubAudio = null;
      }
      return;
    }
    if (this.unsubAudio) return;
    this.unsubAudio = await bridge.subscribeAudio((frame) => {
      for (const cb of this.audioSubscribers) {
        try {
          cb(frame);
        } catch (err) {
          console.error('Plugin onAudioFrame error:', err);
        }
      }
    });
  }

  async destroy(): Promise<void> {
    if (this.unsubAudio) {
      this.unsubAudio();
      this.unsubAudio = null;
    }
    this.audioSubscribers.clear();
    const ids = Array.from(this.activePlugins.keys());
    for (const id of ids) {
      await this.deactivatePlugin(id);
    }
  }
}
