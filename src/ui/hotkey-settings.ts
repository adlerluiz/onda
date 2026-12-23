import { bridge } from '../core/bridge';
import { t, type TranslationKey } from '../core/i18n';
import { setPopover } from './popover';

/** Ações com atalho global, na ordem da tela. Os ids são os mesmos do Rust (`hotkeys::ACTIONS`). */
const HOTKEY_ACTIONS: Array<{ id: string; labelKey: TranslationKey; hintKey?: TranslationKey }> = [
  { id: 'playPause', labelKey: 'hotkeyPlayPause' },
  { id: 'next', labelKey: 'hotkeyNext' },
  { id: 'previous', labelKey: 'hotkeyPrevious' },
  { id: 'like', labelKey: 'hotkeyLike' },
  { id: 'volumeUp', labelKey: 'hotkeyVolumeUp' },
  { id: 'volumeDown', labelKey: 'hotkeyVolumeDown' },
  { id: 'mute', labelKey: 'hotkeyMute' },
  { id: 'shuffle', labelKey: 'hotkeyShuffle' },
  { id: 'repeat', labelKey: 'hotkeyRepeat' },
];

const TRASH_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;

const MODIFIER_CODES = new Set([
  'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight',
  'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
]);

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Space: 'Space', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  PageUp: 'PgUp', PageDown: 'PgDn', MediaPlayPause: '⏯', MediaTrackNext: '⏭',
  MediaTrackPrevious: '⏮', MediaStop: '⏹', AudioVolumeUp: 'Vol +', AudioVolumeDown: 'Vol −',
  AudioVolumeMute: 'Mute', NumpadAdd: 'Num +', NumpadSubtract: 'Num −',
  NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .', NumpadEnter: 'Num Enter',
};

/** `Ctrl+Alt+KeyP` → `Ctrl + Alt + P`. */
export function formatHotkey(accelerator: string): string {
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'Super') return navigator.userAgent.includes('Mac') ? '⌘' : 'Win';
      if (KEY_LABELS[part]) return KEY_LABELS[part];
      if (/^Key[A-Z]$/.test(part)) return part.slice(3);
      if (/^Digit\d$/.test(part)) return part.slice(5);
      if (/^Numpad\d$/.test(part)) return `Num ${part.slice(6)}`;
      return part;
    })
    .join(' + ');
}

/** Atalho a partir de uma tecla pressionada; `null` enquanto só há modificadores. */
export function acceleratorFromEvent(event: KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(event.code) || !event.code) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Super');
  parts.push(event.code);
  return parts.join('+');
}

/**
 * Lista de atalhos globais: clique no campo, pressione as teclas (Esc cancela) e a lixeira
 * remove. Quem valida e registra é o Rust; aqui só aparece o erro.
 */
export class HotkeySettings {
  readonly element: HTMLDivElement;
  private hotkeys: Record<string, string> = {};
  private recording: string | null = null;
  private readonly fields = new Map<string, HTMLButtonElement>();
  private readonly clearButtons = new Map<string, HTMLButtonElement>();
  private readonly errors = new Map<string, HTMLDivElement>();
  private readonly onKeyDown = (event: KeyboardEvent) => this.handleKey(event);

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'ui-hotkey-list';
    for (const action of HOTKEY_ACTIONS) {
      const row = document.createElement('div');
      row.className = 'ui-hotkey-row';

      const text = document.createElement('div');
      text.className = 'ui-hotkey-text';
      const label = document.createElement('div');
      label.className = 'ui-setting-label';
      label.dataset.i18n = action.labelKey;
      text.appendChild(label);
      if (action.hintKey) {
        const hint = document.createElement('div');
        hint.className = 'ui-setting-hint';
        hint.dataset.i18n = action.hintKey;
        text.appendChild(hint);
      }
      const error = document.createElement('div');
      error.className = 'ui-hotkey-error';
      error.setAttribute('role', 'alert');
      text.appendChild(error);

      const field = document.createElement('button');
      field.type = 'button';
      field.className = 'ui-hotkey-field';
      field.addEventListener('click', () => {
        if (this.recording === action.id) this.stopRecording();
        else this.startRecording(action.id);
      });
      field.addEventListener('blur', () => {
        if (this.recording === action.id) this.stopRecording();
      });

      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'ui-hotkey-clear';
      clear.innerHTML = TRASH_ICON;
      clear.addEventListener('click', () => void this.save(action.id, null));

      const controls = document.createElement('div');
      controls.className = 'ui-hotkey-controls';
      controls.append(field, clear);
      row.append(text, controls);
      this.element.appendChild(row);
      this.fields.set(action.id, field);
      this.clearButtons.set(action.id, clear);
      this.errors.set(action.id, error);
    }
  }

  setHotkeys(hotkeys: Record<string, string> | undefined): void {
    this.hotkeys = { ...(hotkeys ?? {}) };
    this.render();
  }

  /** Reaplica textos (troca de idioma) e o estado de cada linha. */
  render(): void {
    for (const el of this.element.querySelectorAll<HTMLElement>('[data-i18n]')) {
      el.textContent = t(el.dataset.i18n as TranslationKey);
    }
    for (const action of HOTKEY_ACTIONS) {
      const field = this.fields.get(action.id)!;
      const clear = this.clearButtons.get(action.id)!;
      const value = this.hotkeys[action.id];
      const isRecording = this.recording === action.id;
      field.classList.toggle('is-recording', isRecording);
      field.classList.toggle('is-empty', !value && !isRecording);
      field.textContent = isRecording ? t('hotkeyRecording') : value ? formatHotkey(value) : t('hotkeyNone');
      field.setAttribute('aria-label', `${t(action.labelKey)}: ${field.textContent}`);
      clear.disabled = !value;
      setPopover(clear, t('hotkeyClear'));
      clear.setAttribute('aria-label', `${t('hotkeyClear')}: ${t(action.labelKey)}`);
    }
  }

  private startRecording(actionId: string): void {
    this.stopRecording();
    this.recording = actionId;
    this.showError(actionId, null);
    window.addEventListener('keydown', this.onKeyDown, true);
    this.render();
  }

  private stopRecording(): void {
    if (!this.recording) return;
    this.recording = null;
    window.removeEventListener('keydown', this.onKeyDown, true);
    this.render();
  }

  private handleKey(event: KeyboardEvent): void {
    const actionId = this.recording;
    if (!actionId) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      this.stopRecording();
      return;
    }
    const accelerator = acceleratorFromEvent(event);
    if (!accelerator) return;
    this.stopRecording();
    void this.save(actionId, accelerator);
  }

  private async save(actionId: string, accelerator: string | null): Promise<void> {
    this.showError(actionId, null);
    try {
      const saved = await bridge.setHotkey(actionId, accelerator);
      this.setHotkeys(saved.hotkeys);
    } catch (err) {
      this.showError(actionId, this.errorText(String(err)));
    }
  }

  private errorText(code: string): string {
    if (code.startsWith('conflict:')) {
      const other = HOTKEY_ACTIONS.find((a) => a.id === code.slice('conflict:'.length));
      return t('hotkeyErrorConflict', { action: other ? t(other.labelKey) : code.slice(9) });
    }
    if (code === 'needsModifier') return t('hotkeyErrorNeedsModifier');
    if (code === 'unavailable') return t('hotkeyErrorUnavailable');
    return t('hotkeyErrorInvalid');
  }

  private showError(actionId: string, text: string | null): void {
    const el = this.errors.get(actionId);
    if (!el) return;
    el.textContent = text ?? '';
    el.classList.toggle('is-visible', Boolean(text));
  }
}
