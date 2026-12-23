import logoHeaderUrl from '../assets/logo-header.png';
import type { SupportedLocale } from '../core/bridge';
import { getLocale, setLocale, SUPPORTED_LOCALES, t, type TranslationKey } from '../core/i18n';

export const ONBOARDING_SEEN_KEY = 'onda.onboarding_seen';

export function hasSeenOnboarding(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingSeen(): void {
  try {
    localStorage.setItem(ONBOARDING_SEEN_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

interface OnboardingStepDef {
  number: string;
  titleKey: TranslationKey;
  descKey: TranslationKey;
  iconSvg: string;
}

const ONBOARDING_STEPS: OnboardingStepDef[] = [
  {
    number: '01',
    titleKey: 'onboardingStep1Title',
    descKey: 'onboardingStep1Desc',
    iconSvg: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/></svg>`,
  },
  {
    number: '02',
    titleKey: 'onboardingStep2Title',
    descKey: 'onboardingStep2Desc',
    iconSvg: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h3"/><path d="M7 8v8"/><path d="M12 4v16"/><path d="M17 8v8"/><path d="M22 12h-3"/></svg>`,
  },
  {
    number: '03',
    titleKey: 'onboardingStep3Title',
    descKey: 'onboardingStep3Desc',
    iconSvg: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><path d="M9 8h2v2H9zM13 8h2v2h-2zM9 12h2v2H9zM13 12h2v2h-2z"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
  },
];

export interface OnboardingModalOptions {
  onClose: () => void;
  onLocaleSelect?: (locale: SupportedLocale) => void;
}

export class OnboardingModal {
  readonly element: HTMLDivElement;
  private titleEl: HTMLHeadingElement;
  private subtitleEl: HTMLParagraphElement;
  private langLabelEl: HTMLLabelElement;
  private langSelectEl: HTMLSelectElement;
  private ctaBtnEl: HTMLButtonElement;
  private stepTextUpdaters: Array<() => void> = [];
  private readonly onClose: () => void;
  private readonly onLocaleSelect?: (locale: SupportedLocale) => void;

  constructor(options: OnboardingModalOptions) {
    this.onClose = options.onClose;
    this.onLocaleSelect = options.onLocaleSelect;

    this.element = document.createElement('div');
    this.element.className = 'ui-onboarding-backdrop ui-interactive';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');

    const modal = document.createElement('div');
    modal.className = 'ui-onboarding-modal';

    const topBar = document.createElement('div');
    topBar.className = 'ui-onboarding-topbar';

    const brand = document.createElement('div');
    brand.className = 'ui-onboarding-brand';
    const logo = document.createElement('img');
    logo.className = 'ui-onboarding-logo';
    logo.src = logoHeaderUrl;
    logo.alt = '';
    logo.draggable = false;
    brand.appendChild(logo);

    const langWrap = document.createElement('div');
    langWrap.className = 'ui-onboarding-lang';
    this.langLabelEl = document.createElement('label');
    this.langLabelEl.className = 'ui-onboarding-lang-label';
    this.langSelectEl = document.createElement('select');
    this.langSelectEl.className = 'ui-setting-select ui-onboarding-lang-select';
    for (const loc of SUPPORTED_LOCALES) {
      const opt = document.createElement('option');
      opt.value = loc.code;
      opt.textContent = loc.label;
      this.langSelectEl.appendChild(opt);
    }
    this.langSelectEl.value = getLocale();
    this.langSelectEl.addEventListener('change', () => {
      const nextLocale = this.langSelectEl.value as SupportedLocale;
      setLocale(nextLocale);
      this.refreshTranslations();
      this.onLocaleSelect?.(nextLocale);
    });
    langWrap.append(this.langLabelEl, this.langSelectEl);
    topBar.append(brand, langWrap);

    const hero = document.createElement('div');
    hero.className = 'ui-onboarding-hero';
    this.titleEl = document.createElement('h1');
    this.titleEl.className = 'ui-onboarding-title';
    this.subtitleEl = document.createElement('p');
    this.subtitleEl.className = 'ui-onboarding-subtitle';
    hero.append(this.titleEl, this.subtitleEl);

    const grid = document.createElement('div');
    grid.className = 'ui-onboarding-steps';
    for (const step of ONBOARDING_STEPS) {
      const card = document.createElement('div');
      card.className = 'ui-onboarding-step-card';

      const cardTop = document.createElement('div');
      cardTop.className = 'ui-onboarding-step-top';

      const iconBox = document.createElement('div');
      iconBox.className = 'ui-onboarding-step-icon';
      iconBox.innerHTML = step.iconSvg;

      const numBadge = document.createElement('span');
      numBadge.className = 'ui-onboarding-step-num';
      numBadge.textContent = step.number;

      cardTop.append(iconBox, numBadge);

      const stepTitle = document.createElement('h3');
      stepTitle.className = 'ui-onboarding-step-title';

      const stepDesc = document.createElement('p');
      stepDesc.className = 'ui-onboarding-step-desc';

      this.stepTextUpdaters.push(() => {
        stepTitle.textContent = t(step.titleKey);
        stepDesc.textContent = t(step.descKey);
      });

      card.append(cardTop, stepTitle, stepDesc);
      grid.appendChild(card);
    }

    const footer = document.createElement('div');
    footer.className = 'ui-onboarding-footer';
    this.ctaBtnEl = document.createElement('button');
    this.ctaBtnEl.type = 'button';
    this.ctaBtnEl.className = 'ui-onboarding-cta-btn';
    this.ctaBtnEl.addEventListener('click', () => {
      this.complete();
    });
    footer.appendChild(this.ctaBtnEl);

    modal.append(topBar, hero, grid, footer);
    this.element.appendChild(modal);

    this.refreshTranslations();
  }

  setOpen(open: boolean): void {
    this.element.classList.toggle('is-open', open);
    if (open) {
      this.langSelectEl.value = getLocale();
      this.refreshTranslations();
    }
  }

  refreshTranslations(): void {
    this.titleEl.textContent = t('onboardingWelcomeTitle');
    this.subtitleEl.textContent = t('onboardingSubtitle');
    this.langLabelEl.textContent = t('onboardingLanguage');
    this.ctaBtnEl.textContent = t('onboardingCta');
    this.langSelectEl.value = getLocale();
    for (const update of this.stepTextUpdaters) {
      update();
    }
  }

  complete(): void {
    markOnboardingSeen();
    this.setOpen(false);
    this.onClose();
  }
}
