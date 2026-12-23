export function setPopover(el: HTMLElement, text: string): void {
  if (el.hasAttribute('title')) {
    el.removeAttribute('title');
  }
  el.dataset.popover = text;
}

let controller: PopoverTooltipController | null = null;

/** Troca o texto por um instante (ex.: "Copiado!") e o mostra sem esperar o mouse. */
export function flashPopover(el: HTMLElement, text: string): void {
  setPopover(el, text);
  controller?.show(el);
}

export class PopoverTooltipController {
  private readonly tooltipEl: HTMLDivElement;
  private activeTarget: HTMLElement | null = null;
  private showTimer: number | null = null;

  private readonly onPointerOver = (e: PointerEvent): void => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-popover]');
    if (!target || !target.dataset.popover) {
      if (this.activeTarget) {
        this.hide();
      }
      return;
    }
    if (target === this.activeTarget) return;
    this.scheduleShow(target);
  };

  private readonly onPointerOut = (e: PointerEvent): void => {
    if (!this.activeTarget) return;
    const related = e.relatedTarget as HTMLElement | null;
    if (related && this.activeTarget.contains(related)) return;
    this.hide();
  };

  private readonly onPointerDown = (): void => {
    this.hide();
  };

  private readonly onFocusIn = (e: FocusEvent): void => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-popover]');
    if (target && target.dataset.popover) {
      this.show(target);
    }
  };

  private readonly onFocusOut = (): void => {
    this.hide();
  };

  private readonly onScroll = (): void => {
    this.hide();
  };

  constructor(private readonly host: HTMLElement = document.body) {
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'ui-popover-tooltip';
    this.tooltipEl.setAttribute('role', 'tooltip');
    this.host.appendChild(this.tooltipEl);
    controller = this;

    document.addEventListener('pointerover', this.onPointerOver, true);
    document.addEventListener('pointerout', this.onPointerOut, true);
    document.addEventListener('pointerdown', this.onPointerDown, true);
    document.addEventListener('focusin', this.onFocusIn, true);
    document.addEventListener('focusout', this.onFocusOut, true);
    window.addEventListener('scroll', this.onScroll, true);
  }

  private scheduleShow(target: HTMLElement): void {
    this.clearTimer();
    this.activeTarget = target;
    this.showTimer = window.setTimeout(() => {
      this.showTimer = null;
      if (this.activeTarget === target) {
        this.show(target);
      }
    }, 180);
  }

  show(target: HTMLElement): void {
    const text = target.dataset.popover?.trim();
    if (!text) {
      this.hide();
      return;
    }

    this.activeTarget = target;
    this.tooltipEl.textContent = text;
    this.tooltipEl.classList.remove('is-visible', 'is-header-side');

    const rect = target.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      this.hide();
      return;
    }

    // Measure off-screen first
    this.tooltipEl.style.left = '0px';
    this.tooltipEl.style.top = '0px';
    this.tooltipEl.style.transform = 'none';
    const popRect = this.tooltipEl.getBoundingClientRect();

    const inHeader = Boolean(target.closest('.ui-header-bar'));
    if (inHeader) {
      // Keep inside the 50px header strip so native WebView never occludes it
      this.tooltipEl.classList.add('is-header-side');
      const top = rect.top + rect.height / 2 - popRect.height / 2;
      const isLeftSide = rect.left < window.innerWidth * 0.4;
      const left = isLeftSide
        ? Math.min(window.innerWidth - popRect.width - 8, rect.right + 8)
        : Math.max(8, rect.left - popRect.width - 8);
      this.tooltipEl.style.left = `${Math.round(left)}px`;
      this.tooltipEl.style.top = `${Math.round(top)}px`;
    } else {
      const centerX = rect.left + rect.width / 2 - popRect.width / 2;
      const left = Math.max(10, Math.min(window.innerWidth - popRect.width - 10, centerX));
      const fitsAbove = rect.top >= popRect.height + 14;
      const top = fitsAbove ? rect.top - popRect.height - 8 : rect.bottom + 8;
      this.tooltipEl.style.left = `${Math.round(left)}px`;
      this.tooltipEl.style.top = `${Math.round(top)}px`;
    }

    this.tooltipEl.classList.add('is-visible');
  }

  private hide(): void {
    this.clearTimer();
    this.activeTarget = null;
    this.tooltipEl.classList.remove('is-visible');
  }

  private clearTimer(): void {
    if (this.showTimer !== null) {
      window.clearTimeout(this.showTimer);
      this.showTimer = null;
    }
  }

  destroy(): void {
    if (controller === this) controller = null;
    this.clearTimer();
    document.removeEventListener('pointerover', this.onPointerOver, true);
    document.removeEventListener('pointerout', this.onPointerOut, true);
    document.removeEventListener('pointerdown', this.onPointerDown, true);
    document.removeEventListener('focusin', this.onFocusIn, true);
    document.removeEventListener('focusout', this.onFocusOut, true);
    window.removeEventListener('scroll', this.onScroll, true);
    this.tooltipEl.remove();
  }
}
