import { bridge, type PluginDownload } from '../core/bridge';
import { t, type TranslationKey } from '../core/i18n';

const PERMISSION_LABELS: Record<string, TranslationKey> = {
  playback: 'permPlayback',
  audio: 'permAudio',
  ui: 'permUi',
  scenes: 'permScenes',
  storage: 'permStorage',
  sources: 'permSources',
};

const PUZZLE_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.44 7.85c-.05.32.06.65.29.88l1.57 1.57c.94.94.94 2.47 0 3.41l-1.61 1.61a.98.98 0 0 1-.84.28c-.47-.07-.8-.48-.97-.93a2.5 2.5 0 1 0-3.21 3.21c.45.17.86.5.93.97a.98.98 0 0 1-.28.84l-1.61 1.61c-.94.94-2.47.94-3.41 0l-1.57-1.57a1.03 1.03 0 0 0-.88-.29c-.49.07-.84.5-1.02.97a2.5 2.5 0 1 1-3.24-3.24c.46-.18.89-.53.97-1.02a1.03 1.03 0 0 0-.29-.88l-1.57-1.57c-.94-.94-.94-2.47 0-3.41L4.23 8.77c.24-.24.58-.35.92-.3.51.08.88.53 1.07 1.01a2.5 2.5 0 1 0 3.26-3.26c-.48-.2-.93-.56-1.01-1.07-.05-.34.06-.68.3-.92l1.53-1.53c.94-.94 2.47-.94 3.41 0l1.57 1.57c.23.23.56.34.88.29.49-.07.84-.5 1.02-.97a2.5 2.5 0 1 1 3.24 3.24c-.46.18-.89.53-.97 1.02z"/></svg>`;

export interface PluginInstallDialogOptions {
  /** Instala o que foi baixado. O diálogo fecha quando termina. */
  install: (download: PluginDownload) => Promise<void>;
  /** O diálogo cobre a página do serviço, que precisa ser escondida enquanto ele está aberto. */
  onOpenChange: (open: boolean) => void;
}

/**
 * Confirmação de um link `onda://plugins/install`. Mostra de onde vem o plugin e o que ele pode
 * fazer; nada é instalado sem o usuário clicar em Instalar.
 */
export class PluginInstallDialog {
  readonly element: HTMLDivElement;
  private readonly card: HTMLDivElement;
  private readonly options: PluginInstallDialogOptions;
  private opened = false;
  private finish: (() => void) | null = null;

  constructor(options: PluginInstallDialogOptions) {
    this.options = options;
    this.element = document.createElement('div');
    this.element.className = 'ui-plugin-install-backdrop ui-interactive';
    this.card = document.createElement('div');
    this.card.className = 'ui-plugin-install';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.element.appendChild(this.card);
    this.element.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.close();
      }
    });
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** Baixa, mostra e espera o usuário decidir. Resolve quando o diálogo fecha. */
  run(manifestUrl: string): Promise<void> {
    this.close();
    this.open();
    this.renderMessage(t('pluginLinkLoading'), false);
    const done = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
    bridge
      .fetchPluginFromUrl(manifestUrl)
      .then((download) => {
        if (this.opened) this.renderPlugin(download);
      })
      .catch((err) => {
        if (this.opened) this.renderMessage(t('pluginLinkError', { error: String(err) }), true);
      });
    return done;
  }

  private open(): void {
    this.opened = true;
    this.element.classList.add('is-open');
    this.options.onOpenChange(true);
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.element.classList.remove('is-open');
    this.card.replaceChildren();
    this.options.onOpenChange(false);
    const finish = this.finish;
    this.finish = null;
    finish?.();
  }

  private renderMessage(text: string, isError: boolean): void {
    const message = document.createElement('p');
    message.className = `ui-plugin-install-message${isError ? ' is-error' : ''}`;
    message.textContent = text;
    const parts: HTMLElement[] = [message];
    if (isError) parts.push(this.buttons([{ label: t('close'), primary: true, onClick: () => this.close() }]));
    this.card.replaceChildren(...parts);
    this.card.querySelector<HTMLButtonElement>('button')?.focus();
  }

  private renderPlugin(download: PluginDownload): void {
    const { manifest, installedVersion, sourceHost } = download;
    const isUpdate = installedVersion !== null;

    const title = document.createElement('h2');
    title.className = 'ui-plugin-install-title';
    title.textContent = t(isUpdate ? 'pluginLinkUpdateTitle' : 'pluginLinkTitle');
    this.card.setAttribute('aria-label', title.textContent);

    const head = document.createElement('div');
    head.className = 'ui-plugin-install-head';
    const icon = document.createElement('span');
    icon.className = 'ui-plugin-install-icon';
    icon.innerHTML = PUZZLE_ICON;
    const names = document.createElement('div');
    names.className = 'ui-plugin-install-names';
    const name = document.createElement('div');
    name.className = 'ui-plugin-install-name';
    name.textContent = manifest.name;
    const meta = document.createElement('div');
    meta.className = 'ui-plugin-install-meta';
    meta.textContent = [
      isUpdate
        ? t('pluginLinkUpdate', { from: installedVersion ?? '', to: manifest.version })
        : t('pluginLinkVersion', { version: manifest.version }),
      manifest.author,
      t('pluginLinkFrom', { host: sourceHost }),
    ]
      .filter(Boolean)
      .join(' · ');
    names.append(name, meta);
    head.append(icon, names);

    const parts: HTMLElement[] = [title, head];
    if (manifest.description) {
      const description = document.createElement('p');
      description.className = 'ui-plugin-install-description';
      description.textContent = manifest.description;
      parts.push(description);
    }

    const permissions = manifest.permissions ?? [];
    if (permissions.length > 0) {
      const label = document.createElement('div');
      label.className = 'ui-plugin-install-label';
      label.textContent = t('pluginLinkPermissions');
      const list = document.createElement('ul');
      list.className = 'ui-plugin-install-permissions';
      for (const permission of permissions) {
        const item = document.createElement('li');
        const key = PERMISSION_LABELS[permission];
        item.textContent = key ? t(key) : permission;
        list.appendChild(item);
      }
      parts.push(label, list);
    }

    const warning = document.createElement('p');
    warning.className = 'ui-plugin-install-warning';
    warning.textContent = t('pluginLinkWarning');
    parts.push(warning);

    const installBtn = { label: t(isUpdate ? 'pluginLinkUpdateBtn' : 'pluginLinkInstall'), primary: true, onClick: async () => {
      try {
        await this.options.install(download);
        this.close();
      } catch (err) {
        this.renderMessage(t('pluginLinkError', { error: String(err) }), true);
      }
    } };
    parts.push(this.buttons([{ label: t('pluginLinkCancel'), primary: false, onClick: () => this.close() }, installBtn]));
    this.card.replaceChildren(...parts);
    // Foco em Cancelar: Enter sem querer não instala nada.
    this.card.querySelector<HTMLButtonElement>('.ui-plugin-install-buttons button')?.focus();
  }

  private buttons(
    items: Array<{ label: string; primary: boolean; onClick: () => void | Promise<void> }>,
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'ui-plugin-install-buttons';
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `ui-plugin-install-btn${item.primary ? ' is-primary' : ''}`;
      button.textContent = item.label;
      button.addEventListener('click', () => {
        button.disabled = true;
        void Promise.resolve(item.onClick()).finally(() => {
          button.disabled = false;
        });
      });
      row.appendChild(button);
    }
    return row;
  }
}
