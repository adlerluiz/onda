import { actionTitle, MAX_PINNED, type ActionRegistry, type AppAction } from '../core/actions';
import { t } from '../core/i18n';
import { flashPopover, setPopover } from './popover';

const MORE_ICON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const PIN_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;

export interface HeaderActionsOptions {
  /** O menu cobre a página do serviço, que é uma janela nativa e precisa ser escondida. */
  onMenuOpenChange: (open: boolean) => void;
}

/**
 * Barra do topo: as ações fixadas como ícones e um botão dividido no fim, com o botão principal
 * (Configurações) à esquerda e uma seta à direita que abre o menu com todas as ações.
 */
export class HeaderActions {
  readonly element: HTMLDivElement;
  private readonly registry: ActionRegistry;
  private readonly options: HeaderActionsOptions;
  private readonly pinnedSlot: HTMLDivElement;
  private readonly moreBtn: HTMLButtonElement;
  private readonly split: HTMLDivElement;
  private readonly menu: HTMLDivElement;
  private menuOpen = false;

  constructor(registry: ActionRegistry, options: HeaderActionsOptions) {
    this.registry = registry;
    this.options = options;

    this.element = document.createElement('div');
    this.element.className = 'ui-header-action-bar';

    this.pinnedSlot = document.createElement('div');
    this.pinnedSlot.className = 'ui-header-pinned';

    this.moreBtn = document.createElement('button');
    this.moreBtn.type = 'button';
    this.moreBtn.className = 'ui-win-btn ui-header-icon-btn ui-header-more-btn';
    this.split = document.createElement('div');
    this.split.className = 'ui-header-split';
    this.split.appendChild(this.moreBtn);
    this.moreBtn.innerHTML = MORE_ICON;
    this.moreBtn.setAttribute('aria-haspopup', 'menu');
    this.moreBtn.addEventListener('click', () => this.setMenuOpen(!this.menuOpen));

    this.menu = document.createElement('div');
    this.menu.className = 'ui-header-menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.addEventListener('keydown', (event) => this.handleMenuKey(event));

    this.element.append(this.pinnedSlot, this.split, this.menu);
    document.addEventListener('pointerdown', (event) => {
      if (this.menuOpen && !this.element.contains(event.target as Node)) this.setMenuOpen(false);
    });
    registry.subscribe(() => this.render());
    this.render();
  }

  /** Põe o botão principal (Configurações) na metade esquerda do botão dividido. */
  attachPrimary(button: HTMLButtonElement): void {
    this.split.prepend(button);
  }

  get isMenuOpen(): boolean {
    return this.menuOpen;
  }

  setMenuOpen(open: boolean): void {
    if (open === this.menuOpen) return;
    this.menuOpen = open;
    this.element.classList.toggle('is-menu-open', open);
    this.moreBtn.classList.toggle('is-active', open);
    this.moreBtn.setAttribute('aria-expanded', String(open));
    this.renderMenu();
    this.options.onMenuOpenChange(open);
    if (open) this.menu.querySelector<HTMLElement>('.ui-header-menu-item')?.focus();
  }

  /** Redesenha a barra (e o menu aberto) com os títulos e estados atuais. */
  render(): void {
    this.pinnedSlot.replaceChildren(...this.registry.pinned().map((action) => this.pinnedButton(action)));
    const label = t('moreActions');
    setPopover(this.moreBtn, label);
    this.moreBtn.setAttribute('aria-label', label);
    this.moreBtn.classList.toggle(
      'has-badge',
      this.registry.overflow().some((action) => safe(action.hasBadge)),
    );
    if (this.menuOpen) this.renderMenu();
  }

  private pinnedButton(action: AppAction): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-win-btn ui-header-icon-btn';
    btn.dataset.actionId = action.id;
    btn.innerHTML = action.iconSvg;
    const title = actionTitle(action);
    setPopover(btn, title);
    btn.setAttribute('aria-label', title);
    btn.classList.toggle('is-active', safe(action.isActive));
    btn.classList.toggle('has-badge', safe(action.hasBadge));
    btn.addEventListener('click', () => void runAction(action));
    // Clique direito tira da barra, sem precisar abrir o menu.
    btn.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.registry.setPinned(action.id, false);
    });
    return btn;
  }

  private renderMenu(): void {
    const pinnedIds = new Set(this.registry.pinned().map((action) => action.id));
    // No menu aparecem todas as ações; as que estão na barra vêm marcadas como fixadas.
    const all = this.registry.list();
    if (all.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ui-header-menu-empty';
      empty.textContent = t('actionsMenuEmpty');
      this.menu.replaceChildren(empty);
      return;
    }
    this.menu.replaceChildren(...all.map((action) => this.menuRow(action, pinnedIds.has(action.id))));
  }

  private menuRow(action: AppAction, onBar: boolean): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'ui-header-menu-row';
    row.classList.toggle('is-active', safe(action.isActive));

    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'ui-header-menu-item';
    item.setAttribute('role', 'menuitem');
    const icon = document.createElement('span');
    icon.className = 'ui-header-menu-icon';
    icon.innerHTML = action.iconSvg;
    const label = document.createElement('span');
    label.className = 'ui-header-menu-label';
    label.textContent = actionTitle(action);
    item.append(icon, label);
    if (safe(action.isActive)) {
      const current = document.createElement('span');
      current.className = 'ui-header-menu-current';
      current.textContent = t('actionCurrent');
      item.appendChild(current);
    } else if (action.sourceLabel) {
      const source = document.createElement('span');
      source.className = 'ui-header-menu-source';
      source.textContent = action.sourceLabel;
      item.appendChild(source);
    }
    if (safe(action.hasBadge)) item.classList.add('has-badge');
    item.addEventListener('click', () => {
      this.setMenuOpen(false);
      void runAction(action);
    });

    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'ui-header-menu-pin';
    pin.classList.toggle('is-pinned', onBar);
    pin.innerHTML = PIN_ICON;
    const pinLabel = t(onBar ? 'unpinFromBar' : 'pinToBar');
    setPopover(pin, pinLabel);
    pin.setAttribute('aria-label', `${pinLabel}: ${actionTitle(action)}`);
    pin.setAttribute('aria-pressed', String(onBar));
    pin.addEventListener('click', () => {
      if (!this.registry.setPinned(action.id, !onBar)) {
        flashPopover(pin, t('headerBarFull', { max: MAX_PINNED }));
      }
    });

    row.append(item, pin);
    return row;
  }

  private handleMenuKey(event: KeyboardEvent): void {
    const focusables = [...this.menu.querySelectorAll<HTMLElement>('button')];
    const at = focusables.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') {
      this.setMenuOpen(false);
      this.moreBtn.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      focusables[(at + step + focusables.length) % focusables.length]?.focus();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}

function safe(check: (() => boolean) | undefined): boolean {
  try {
    return check?.() ?? false;
  } catch {
    return false;
  }
}

async function runAction(action: AppAction): Promise<void> {
  try {
    await action.run();
  } catch (err) {
    console.error(`Action ${action.id} failed`, err);
  }
}
