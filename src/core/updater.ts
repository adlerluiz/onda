// Atualização automática: procura uma versão nova no GitHub Releases (latest.json),
// baixa em segundo plano e deixa pronta para instalar quando a pessoa reiniciar.
import { getVersion } from '@tauri-apps/api/app';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { isTauriEnvironment } from './bridge';

export type UpdaterState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date' }
  | { kind: 'downloading'; version: string; progress: number | null }
  | { kind: 'ready'; version: string }
  | { kind: 'installing'; version: string }
  | { kind: 'error' };

/** Primeira checagem depois que o app abriu, para não disputar a inicialização. */
const FIRST_CHECK_DELAY_MS = 15_000;
/** Depois, de tempos em tempos, para quem deixa o app aberto por dias. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

type Listener = (state: UpdaterState) => void;

class Updater {
  private state: UpdaterState = { kind: 'idle' };
  private pending: Update | null = null;
  private listeners = new Set<Listener>();
  private busy = false;
  private timer: number | null = null;

  get current(): UpdaterState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  /** Versão instalada, ou null fora do Tauri. */
  async appVersion(): Promise<string | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await getVersion();
    } catch {
      return null;
    }
  }

  /** Checagens automáticas. Fica desligado em `npm run dev`. */
  startAutoCheck(): void {
    if (!isTauriEnvironment() || import.meta.env.DEV || this.timer !== null) return;
    window.setTimeout(() => void this.checkAndDownload(false), FIRST_CHECK_DELAY_MS);
    this.timer = window.setInterval(() => void this.checkAndDownload(false), CHECK_INTERVAL_MS);
  }

  /**
   * Procura e, se houver versão nova, já baixa. `manual` mostra "verificando" e
   * "você já tem a última versão"; na checagem automática só o resultado útil aparece.
   */
  async checkAndDownload(manual: boolean): Promise<void> {
    if (!isTauriEnvironment() || this.busy) return;
    if (this.state.kind === 'ready' || this.state.kind === 'installing') return;
    this.busy = true;
    if (manual) this.set({ kind: 'checking' });
    try {
      const update = await check();
      if (!update) {
        this.set(manual ? { kind: 'up-to-date' } : { kind: 'idle' });
        return;
      }
      const version = update.version;
      let total = 0;
      let received = 0;
      this.set({ kind: 'downloading', version, progress: null });
      await update.download((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
        } else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          const progress = total > 0 ? Math.min(1, received / total) : null;
          this.set({ kind: 'downloading', version, progress });
        }
      });
      this.pending = update;
      this.set({ kind: 'ready', version });
    } catch (err) {
      console.warn('Update check failed', err);
      this.set(manual ? { kind: 'error' } : { kind: 'idle' });
    } finally {
      this.busy = false;
    }
  }

  /** Instala a versão já baixada e reabre o app. */
  async installAndRestart(): Promise<void> {
    const update = this.pending;
    if (!update || this.state.kind !== 'ready') return;
    const version = this.state.version;
    this.set({ kind: 'installing', version });
    try {
      // No Windows o instalador fecha o app sozinho; nos outros sistemas reabrimos.
      await update.install();
      await relaunch();
    } catch (err) {
      console.error('Update install failed', err);
      this.set({ kind: 'ready', version });
      throw err;
    }
  }

  private set(next: UpdaterState): void {
    this.state = next;
    for (const listener of this.listeners) listener(next);
  }
}

export const updater = new Updater();
