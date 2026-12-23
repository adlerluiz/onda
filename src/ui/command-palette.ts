import { t, type TranslationKey } from '../core/i18n';

const RECENTS_KEY = 'onda.palette_recents';
const MAX_RECENTS = 4;

export type PaletteGroup = 'playback' | 'sources' | 'views' | 'plugins' | 'scenes' | 'settings';

const GROUPS: Array<{ id: PaletteGroup; labelKey: TranslationKey }> = [
  { id: 'playback', labelKey: 'paletteGroupPlayback' },
  { id: 'sources', labelKey: 'paletteGroupSources' },
  { id: 'views', labelKey: 'paletteGroupViews' },
  { id: 'plugins', labelKey: 'paletteGroupPlugins' },
  { id: 'scenes', labelKey: 'paletteGroupScenes' },
  { id: 'settings', labelKey: 'paletteGroupSettings' },
];

export interface PaletteCommand {
  id: string;
  group: PaletteGroup;
  title: string;
  /** SVG estático do próprio app; nunca conteúdo externo. */
  iconSvg: string;
  accent?: string;
  /** Estado atual, mostrado à direita. */
  badge?: string;
  active?: boolean;
  /** Termos extras para a busca, que não aparecem na tela. */
  keywords?: string;
  /** Depende do texto digitado, então não entra nos recentes. */
  transient?: boolean;
  run: () => void | Promise<void>;
}

export interface PaletteNowPlaying {
  title: string;
  artist: string;
  coverUrl: string | null;
  playing: boolean;
}

export interface CommandPaletteOptions {
  getCommands: () => PaletteCommand[];
  /** Buscas de música para o texto digitado; a primeira também roda com Ctrl/Cmd+Enter. */
  getSearchCommands: (query: string) => PaletteCommand[];
  getNowPlaying: () => PaletteNowPlaying | null;
  onPrevious: () => void;
  onToggle: () => void;
  onNext: () => void;
  onOpenChange: (open: boolean) => void;
  /** Executado depois do comando escolhido, com a paleta já fechada. */
  onAfterRun: () => void;
}

const icon = (body: string, size = 16): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const solid = (path: string, size = 16): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`;

const PREV_PATH = 'M6 6h2v12H6zm3.5 6 8.5 6V6z';
const NEXT_PATH = 'M16 6h2v12h-2zM6 18l8.5-6L6 6z';
const PLAY_PATH = 'M8 5v14l11-7z';
const PAUSE_PATH = 'M7 5h3.5v14H7zm6.5 0H17v14h-3.5z';

export const PALETTE_ICONS = {
  search: icon('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2"/>'),
  play: solid(PLAY_PATH),
  pause: solid(PAUSE_PATH),
  previous: solid(PREV_PATH),
  next: solid(NEXT_PATH),
  like: icon(
    '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z"/>',
  ),
  shuffle: icon(
    '<polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/>',
  ),
  repeat: icon(
    '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  ),
  grid: icon(
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  ),
  stats: icon(
    '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  ),
  scene: icon('<path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z"/><path d="M19 16v4M17 18h4"/>'),
  toggle: icon('<rect x="2" y="6" width="20" height="12" rx="6"/><circle cx="16" cy="12" r="2.5"/>'),
} as const;

const SEARCH_ICON = icon('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.2" y2="16.2"/>', 18);
const ENTER_ICON = icon('<polyline points="9 10 4 15 9 20"/><path d="M20 4v7a4 4 0 0 1-4 4H4"/>', 13);
const NOTE_ICON = icon('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>', 18);

/** Minúsculas e sem acentos, mantendo um caractere por caractere do original. */
export function foldText(text: string): string {
  return Array.from(text)
    .map((char) => {
      const folded = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      return folded.length === char.length ? folded : char;
    })
    .join('');
}

export interface FuzzyMatch {
  score: number;
  /** Posições do título que casaram, para o destaque. */
  positions: number[];
  /** Toda palavra buscada inicia uma palavra do título ou dos termos extras, ou o abrevia. */
  named: boolean;
}

/**
 * Procura todas as palavras da busca no título ou nos termos extras. Uma palavra que não
 * aparece inteira ainda casa com o título se as letras surgirem na ordem ("ytm" → YouTube Music).
 */
export function matchCommand(query: string, title: string, keywords = ''): FuzzyMatch | null {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  const foldedTitle = foldText(title);
  const foldedKeywords = foldText(keywords);
  const positions = new Set<number>();
  let score = 0;
  let named = true;

  for (const word of words) {
    const boundary = foldedTitle.search(
      new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'),
    );
    const at = boundary >= 0 ? foldedTitle.indexOf(word, boundary) : foldedTitle.indexOf(word);
    const keyword = ` ${foldedKeywords}`.includes(` ${word}`);
    // Até três letras, uma abreviação como "ytm" também vale como nome.
    if (boundary < 0 && !keyword && (at >= 0 || word.length > 3)) named = false;
    if (at >= 0) {
      score += at === 0 ? 100 : boundary >= 0 ? 80 : 50;
      for (let i = 0; i < word.length; i++) positions.add(at + i);
      continue;
    }
    if (foldedKeywords.includes(word)) {
      score += 30;
      continue;
    }
    // A primeira letra precisa iniciar uma palavra; sem isso quase tudo casaria.
    const start = word.length < 2 ? -1 : (` ${foldedTitle}`).indexOf(` ${word[0]}`);
    if (start < 0) return null;
    const letters: number[] = [];
    let from = start;
    for (const char of word) {
      const found = foldedTitle.indexOf(char, from);
      if (found < 0) return null;
      letters.push(found);
      from = found + 1;
    }
    score += 10;
    letters.forEach((position) => positions.add(position));
  }
  return { score: score - title.length * 0.05, positions: [...positions].sort((a, b) => a - b), named };
}

function loadRecents(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecent(id: string): void {
  try {
    const next = [id, ...loadRecents().filter((item) => item !== id)].slice(0, MAX_RECENTS);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    // sem armazenamento local, a paleta só não lembra os recentes
  }
}

interface RenderedRow {
  command: PaletteCommand;
  element: HTMLDivElement;
}

export class CommandPalette {
  readonly element: HTMLDivElement;
  private readonly options: CommandPaletteOptions;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLDivElement;
  private readonly emptyEl: HTMLDivElement;
  private readonly strip: HTMLDivElement;
  private readonly glow: HTMLDivElement;
  private readonly coverImg: HTMLImageElement;
  private readonly stripTitle: HTMLDivElement;
  private readonly stripArtist: HTMLDivElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly translators: Array<() => void> = [];
  private rows: RenderedRow[] = [];
  private selected = 0;
  private opened = false;
  private previousFocus: HTMLElement | null = null;
  private signature = '';
  private coverUrl: string | null = null;

  constructor(options: CommandPaletteOptions) {
    this.options = options;

    this.element = document.createElement('div');
    this.element.className = 'ui-palette-backdrop ui-interactive';
    this.element.addEventListener('pointerdown', (event) => {
      if (event.target === this.element) this.close();
    });

    const panel = document.createElement('div');
    panel.className = 'ui-palette';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');

    this.glow = document.createElement('div');
    this.glow.className = 'ui-palette-glow';

    const search = document.createElement('div');
    search.className = 'ui-palette-search';
    search.innerHTML = SEARCH_ICON;
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'ui-palette-input';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.setAttribute('role', 'combobox');
    this.input.setAttribute('aria-expanded', 'true');
    this.input.setAttribute('aria-controls', 'ui-palette-list');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.addEventListener('input', () => {
      this.selected = 0;
      this.renderList();
      this.list.scrollTop = 0;
    });
    const escKey = document.createElement('kbd');
    escKey.className = 'ui-kbd';
    escKey.textContent = 'Esc';
    search.append(this.input, escKey);

    this.strip = document.createElement('div');
    this.strip.className = 'ui-palette-now';
    const cover = document.createElement('div');
    cover.className = 'ui-palette-cover';
    cover.innerHTML = NOTE_ICON;
    this.coverImg = document.createElement('img');
    this.coverImg.alt = '';
    this.coverImg.draggable = false;
    this.coverImg.addEventListener('error', () => this.showCover(null));
    cover.appendChild(this.coverImg);
    const meta = document.createElement('div');
    meta.className = 'ui-palette-meta';
    this.stripTitle = document.createElement('div');
    this.stripTitle.className = 'ui-palette-track';
    this.stripArtist = document.createElement('div');
    this.stripArtist.className = 'ui-palette-artist';
    meta.append(this.stripTitle, this.stripArtist);
    const controls = document.createElement('div');
    controls.className = 'ui-palette-controls';
    const prevBtn = this.createControl(solid(PREV_PATH, 18), 'paletteCmdPrevious', options.onPrevious);
    this.toggleBtn = this.createControl(solid(PLAY_PATH, 18), 'paletteCmdPlay', options.onToggle);
    this.toggleBtn.classList.add('is-main');
    const nextBtn = this.createControl(solid(NEXT_PATH, 18), 'paletteCmdNext', options.onNext);
    controls.append(prevBtn, this.toggleBtn, nextBtn);
    this.strip.append(cover, meta, controls);

    this.list = document.createElement('div');
    this.list.className = 'ui-palette-list';
    this.list.id = 'ui-palette-list';
    this.list.setAttribute('role', 'listbox');

    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'ui-palette-empty';

    const footer = document.createElement('div');
    footer.className = 'ui-palette-footer';
    const hint = (keys: string[], labelKey: TranslationKey): HTMLElement => {
      const wrap = document.createElement('span');
      for (const key of keys) {
        const kbd = document.createElement('kbd');
        kbd.className = 'ui-kbd';
        kbd.textContent = key;
        wrap.appendChild(kbd);
      }
      const label = document.createElement('span');
      this.translators.push(() => {
        label.textContent = t(labelKey);
      });
      wrap.appendChild(label);
      return wrap;
    };
    footer.append(
      hint(['↑', '↓'], 'paletteHintNavigate'),
      hint(['Enter'], 'paletteHintRun'),
      hint([paletteSearchShortcutLabel()], 'paletteHintSearch'),
      hint([paletteShortcutLabel()], 'paletteHintToggle'),
    );

    panel.append(this.glow, search, this.strip, this.list, this.emptyEl, footer);
    this.element.appendChild(panel);
    this.element.addEventListener('keydown', (event) => this.handleKeyDown(event));

    this.translators.push(() => {
      panel.setAttribute('aria-label', t('paletteTitle'));
      this.list.setAttribute('aria-label', t('paletteTitle'));
      this.input.placeholder = t('palettePlaceholder');
    });
    this.applyTranslations();
  }

  get isOpen(): boolean {
    return this.opened;
  }

  applyTranslations(): void {
    this.translators.forEach((update) => update());
    this.refresh();
  }

  open(): void {
    if (this.opened) {
      this.input.focus();
      return;
    }
    this.opened = true;
    this.previousFocus = document.activeElement as HTMLElement | null;
    this.input.value = '';
    this.selected = 0;
    this.element.classList.add('is-open');
    this.refresh(true);
    this.list.scrollTop = 0;
    this.options.onOpenChange(true);
    this.input.focus();
  }

  close(): void {
    if (!this.hide()) return;
    this.options.onOpenChange(false);
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  /** Atualiza música e estados enquanto a paleta está aberta. */
  refresh(force = false): void {
    if (!this.opened) return;
    this.renderNowPlaying();
    const signature = this.options
      .getCommands()
      .map((command) => `${command.id}|${command.title}|${command.badge ?? ''}|${command.active ?? ''}`)
      .join('\n');
    if (!force && signature === this.signature) return;
    this.signature = signature;
    this.renderList();
  }

  private hide(): boolean {
    if (!this.opened) return false;
    this.opened = false;
    this.element.classList.remove('is-open');
    this.previousFocus?.focus?.();
    this.previousFocus = null;
    if (this.element.contains(document.activeElement)) this.input.blur();
    return true;
  }

  private createControl(
    iconSvg: string,
    labelKey: TranslationKey,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-palette-control';
    button.innerHTML = iconSvg;
    // O foco fica sempre na busca; os mesmos comandos estão na lista.
    button.tabIndex = -1;
    button.addEventListener('pointerdown', (event) => event.preventDefault());
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', onClick);
    this.translators.push(() => button.setAttribute('aria-label', t(labelKey)));
    return button;
  }

  private showCover(url: string | null): void {
    if (url) this.coverImg.src = url;
    else this.coverImg.removeAttribute('src');
    this.coverImg.hidden = !url;
    this.glow.style.backgroundImage = url ? `url("${CSS.escape(url)}")` : '';
    this.glow.classList.toggle('has-cover', Boolean(url));
  }

  private renderNowPlaying(): void {
    const now = this.options.getNowPlaying();
    this.strip.hidden = !now;
    const coverUrl = now?.coverUrl ?? null;
    if (coverUrl !== this.coverUrl || !coverUrl) {
      this.coverUrl = coverUrl;
      this.showCover(coverUrl);
    }
    if (!now) return;
    this.stripTitle.textContent = now.title;
    this.stripArtist.textContent = now.artist;
    this.strip.classList.toggle('is-playing', now.playing);
    this.toggleBtn.innerHTML = solid(now.playing ? PAUSE_PATH : PLAY_PATH, 18);
    this.toggleBtn.setAttribute('aria-label', t(now.playing ? 'paletteCmdPause' : 'paletteCmdPlay'));
  }

  private renderList(): void {
    const keepId = this.rows[this.selected]?.command.id;
    const keepSelection = this.selected > 0;
    const query = this.input.value.trim();
    const commands = this.options.getCommands();
    this.list.replaceChildren();
    this.rows = [];

    if (query) {
      const matches = commands
        .map((command) => ({ command, match: matchCommand(query, command.title, command.keywords) }))
        .filter((item): item is { command: PaletteCommand; match: FuzzyMatch } => item.match !== null)
        .sort((a, b) => b.match.score - a.match.score);
      // Um comando citado pelo nome vem antes; senão, o mais provável é ser uma música.
      const named = matches.filter(({ match }) => match.named);
      const others = matches.filter(({ match }) => !match.named);
      for (const { command, match } of named) this.addRow(command, match.positions);
      this.options.getSearchCommands(query).forEach((command) => this.addRow(command, []));
      for (const { command, match } of others) this.addRow(command, match.positions);
    } else {
      const recents = loadRecents()
        .map((id) => commands.find((command) => command.id === id))
        .filter((command): command is PaletteCommand => command !== undefined);
      if (recents.length > 0) {
        this.addHeading(t('paletteGroupRecent'));
        recents.forEach((command) => this.addRow(command, []));
      }
      for (const group of GROUPS) {
        const items = commands.filter(
          (command) => command.group === group.id && !recents.includes(command),
        );
        if (items.length === 0) continue;
        this.addHeading(t(group.labelKey));
        items.forEach((command) => this.addRow(command, []));
      }
    }

    const empty = this.rows.length === 0;
    this.list.hidden = empty;
    this.emptyEl.hidden = !empty;
    this.emptyEl.textContent = empty ? t('paletteEmpty', { query }) : '';

    const kept = keepSelection ? this.rows.findIndex((row) => row.command.id === keepId) : -1;
    this.select(kept >= 0 ? kept : 0, false);
  }

  private addHeading(text: string): void {
    const heading = document.createElement('div');
    heading.className = 'ui-palette-heading';
    heading.setAttribute('role', 'presentation');
    heading.textContent = text;
    this.list.appendChild(heading);
  }

  private addRow(command: PaletteCommand, positions: number[]): void {
    const index = this.rows.length;
    const row = document.createElement('div');
    row.className = 'ui-palette-item';
    row.id = `ui-palette-item-${index}`;
    row.setAttribute('role', 'option');
    if (command.accent) row.style.setProperty('--item-accent', command.accent);

    const iconBox = document.createElement('span');
    iconBox.className = 'ui-palette-icon';
    iconBox.innerHTML = command.iconSvg;

    const title = document.createElement('span');
    title.className = 'ui-palette-label';
    const marked = new Set(positions);
    Array.from(command.title).forEach((char, position) => {
      if (marked.has(position)) {
        const mark = document.createElement('mark');
        mark.textContent = char;
        title.appendChild(mark);
      } else {
        title.append(char);
      }
    });

    row.append(iconBox, title);
    if (command.badge) {
      const badge = document.createElement('span');
      badge.className = `ui-palette-badge${command.active ? ' is-active' : ''}`;
      badge.textContent = command.badge;
      row.appendChild(badge);
    }
    const enter = document.createElement('span');
    enter.className = 'ui-palette-enter';
    enter.innerHTML = ENTER_ICON;
    row.appendChild(enter);

    // `pointermove`, e não `pointerenter`: rolar a lista com o teclado não muda a seleção.
    row.addEventListener('pointermove', () => {
      if (this.selected !== index) this.select(index, false);
    });
    row.addEventListener('mousedown', (event) => event.preventDefault());
    row.addEventListener('click', () => void this.run(command));
    this.rows.push({ command, element: row });
    this.list.appendChild(row);
  }

  private select(index: number, scroll = true): void {
    this.rows[this.selected]?.element.classList.remove('is-selected');
    this.rows[this.selected]?.element.removeAttribute('aria-selected');
    this.selected = index;
    const row = this.rows[index]?.element;
    if (!row) {
      this.input.removeAttribute('aria-activedescendant');
      return;
    }
    row.classList.add('is-selected');
    row.setAttribute('aria-selected', 'true');
    this.input.setAttribute('aria-activedescendant', row.id);
    if (!scroll) return;
    // No primeiro item, mostra também o título do grupo.
    if (index === 0) this.list.scrollTop = 0;
    else row.scrollIntoView({ block: 'nearest' });
  }

  private handleKeyDown(event: KeyboardEvent): void {
    const count = this.rows.length;
    switch (event.key) {
      case 'ArrowDown':
        if (count > 0) this.select((this.selected + 1) % count);
        break;
      case 'ArrowUp':
        if (count > 0) this.select((this.selected - 1 + count) % count);
        break;
      case 'PageDown':
        if (count > 0) this.select(Math.min(count - 1, this.selected + 6));
        break;
      case 'PageUp':
        if (count > 0) this.select(Math.max(0, this.selected - 6));
        break;
      case 'Enter': {
        // Enter que confirma um acento ou ideograma não executa o comando.
        if (event.isComposing) return;
        const command =
          event.ctrlKey || event.metaKey
            ? this.options.getSearchCommands(this.input.value.trim())[0]
            : this.rows[this.selected]?.command;
        if (command && !event.repeat) void this.run(command);
        break;
      }
      case 'Escape':
        this.close();
        break;
      case 'Tab':
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  private async run(command: PaletteCommand): Promise<void> {
    if (!this.hide()) return;
    if (!command.transient) saveRecent(command.id);
    try {
      await command.run();
    } catch (err) {
      console.error(`Failed to run palette command ${command.id}`, err);
    } finally {
      this.options.onAfterRun();
    }
  }
}

export function paletteShortcutLabel(): string {
  return /Mac/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
}

export function paletteSearchShortcutLabel(): string {
  return /Mac/i.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter';
}
