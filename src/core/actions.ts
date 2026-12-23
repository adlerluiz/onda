/**
 * Lista única das ações do app: o que aparece na barra do topo, no menu "⋯" e na paleta (Ctrl+K).
 *
 * Um recurso novo, do Onda ou de um plugin, se registra aqui uma vez e não ganha um botão próprio
 * na barra. A barra mostra no máximo {@link MAX_PINNED} ações fixadas; o resto fica no menu "⋯",
 * onde o usuário escolhe o que fixar. Plugins entram sempre soltos: só o usuário fixa um deles.
 *
 * Sem DOM nem imports de valor, para os testes rodarem direto no Node.
 */

/** Quantas ações cabem fixadas na barra, além de Configurações. */
export const MAX_PINNED = 3;

/** Origem das ações do próprio app; as de plugin usam o id do plugin. */
export const ONDA_SOURCE = 'onda';

const PREFS_KEY = 'onda.header_actions';

export type ActionGroup = 'views' | 'plugins';

export interface AppAction {
  /** Único em todo o app. Ações de plugin ganham o prefixo `plugin.<id do plugin>.`. */
  id: string;
  /** Texto, ou função para seguir o idioma atual. */
  title: string | (() => string);
  /** SVG do próprio app ou do plugin instalado. */
  iconSvg: string;
  group: ActionGroup;
  /** `onda` ou o id do plugin que registrou. */
  source: string;
  /** Nome de quem registrou, mostrado no menu para ações de plugin. */
  sourceLabel?: string;
  /** Termos extras para a busca da paleta. */
  keywords?: string;
  /** Fixada na barra até o usuário mudar. Ignorado em ações de plugin. */
  pinnedByDefault?: boolean;
  isActive?: () => boolean;
  /** Bolinha de aviso no botão. */
  hasBadge?: () => boolean;
  /** Fora da barra, do menu e da paleta enquanto devolver `false`. */
  isVisible?: () => boolean;
  run: () => void | Promise<void>;
}

interface PinPrefs {
  pinned: string[];
  unpinned: string[];
}

export interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function actionTitle(action: AppAction): string {
  return typeof action.title === 'function' ? action.title() : action.title;
}

export function pluginActionId(pluginId: string, id: string): string {
  return `plugin.${pluginId}.${id}`;
}

function defaultStorage(): PrefsStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export class ActionRegistry {
  private readonly actions = new Map<string, AppAction>();
  private readonly listeners = new Set<() => void>();
  private readonly storage: PrefsStorage | null;
  private prefs: PinPrefs;

  constructor(storage: PrefsStorage | null = defaultStorage()) {
    this.storage = storage;
    this.prefs = this.loadPrefs();
  }

  /** Registra uma ação e devolve a função que a remove. Um id repetido é recusado. */
  register(action: AppAction): () => void {
    if (!action.id || this.actions.has(action.id)) {
      throw new Error(`Ação "${action.id}" já registrada`);
    }
    const stored = action.source === ONDA_SOURCE ? action : { ...action, pinnedByDefault: false };
    this.actions.set(action.id, stored);
    this.notify();
    return () => {
      if (this.actions.get(action.id) !== stored) return;
      this.actions.delete(action.id);
      this.notify();
    };
  }

  get(id: string): AppAction | undefined {
    return this.actions.get(id);
  }

  /** Ações visíveis, as do app primeiro, na ordem em que foram registradas. */
  list(): AppAction[] {
    const all = [...this.actions.values()].filter((action) => this.visible(action));
    return [
      ...all.filter((action) => action.source === ONDA_SOURCE),
      ...all.filter((action) => action.source !== ONDA_SOURCE),
    ];
  }

  /** Escolha do usuário; sem escolha, o padrão da ação. */
  isPinned(id: string): boolean {
    if (this.prefs.pinned.includes(id)) return true;
    if (this.prefs.unpinned.includes(id)) return false;
    return this.actions.get(id)?.pinnedByDefault === true;
  }

  /** O que vai na barra: as fixadas visíveis, até {@link MAX_PINNED}. */
  pinned(): AppAction[] {
    return this.list()
      .filter((action) => this.isPinned(action.id))
      .slice(0, MAX_PINNED);
  }

  /** O que vai no menu "⋯": tudo que não coube na barra. */
  overflow(): AppAction[] {
    const onBar = new Set(this.pinned().map((action) => action.id));
    return this.list().filter((action) => !onBar.has(action.id));
  }

  /** Fixa ou solta. Devolve `false`, sem mudar nada, quando a barra já está cheia. */
  setPinned(id: string, pinned: boolean): boolean {
    const onBar = this.pinned().some((action) => action.id === id);
    if (pinned ? onBar : !this.isPinned(id)) return true;
    if (pinned && this.pinned().length >= MAX_PINNED) return false;
    this.prefs = {
      pinned: this.prefs.pinned.filter((item) => item !== id),
      unpinned: this.prefs.unpinned.filter((item) => item !== id),
    };
    if (pinned) this.prefs.pinned.push(id);
    else this.prefs.unpinned.push(id);
    this.savePrefs();
    this.notify();
    return true;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Avisa a barra e o menu: estado de uma ação mudou (ativa, aviso, visível). */
  notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        console.error('Action listener failed', err);
      }
    }
  }

  private visible(action: AppAction): boolean {
    try {
      return action.isVisible?.() ?? true;
    } catch {
      return false;
    }
  }

  private loadPrefs(): PinPrefs {
    try {
      const raw: unknown = JSON.parse(this.storage?.getItem(PREFS_KEY) ?? '{}');
      const list = (value: unknown): string[] =>
        Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      const prefs = raw as Partial<PinPrefs>;
      return { pinned: list(prefs?.pinned), unpinned: list(prefs?.unpinned) };
    } catch {
      return { pinned: [], unpinned: [] };
    }
  }

  private savePrefs(): void {
    try {
      this.storage?.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // sem armazenamento, a escolha vale só até fechar o app
    }
  }
}

export const actions = new ActionRegistry();
