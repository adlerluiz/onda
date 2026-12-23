import type {
  AudioFrame,
  PlayerSnapshot,
  ProviderId,
  VisualSceneInstance,
} from '@music-visualizer/protocol';
import { bridge } from '../../core/bridge';
import { onLocaleChange, t, type TranslationKey } from '../../core/i18n';
import { interpolatePositionMs } from '../../core/store';
import {
  buildFreehandPathNode,
  createPolygonPoints,
  createStarPoints,
  exportDocumentToSvg,
  importSvgString,
  type Point2D,
} from './geometry';
import { cloneTemplate } from './templates';
import type {
  EditorTool,
  SvgAction,
  SvgAudioBinding,
  SvgCanvasDocument,
  SvgElementNode,
  SvgFillBinding,
  SvgTextBinding,
} from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STORAGE_KEY = 'music-hub.svg-studio.doc.v1';

const PROVIDER_LABELS: Record<ProviderId, string> = {
  'os-media': 'Global (Auto)',
  spotify: 'Spotify',
  youtube: 'YouTube',
  'youtube-music': 'YouTube Music',
  'apple-music': 'Apple Music',
  'amazon-music': 'Amazon Music',
  tidal: 'Tidal',
  deezer: 'Deezer',
  qobuz: 'Qobuz',
  soundcloud: 'SoundCloud',
  local: 'Local / Demo',
};

const ACTION_OPTIONS: Array<{ value: SvgAction; label: TranslationKey }> = [
  { value: 'none', label: 'svgNone' },
  { value: 'play_pause', label: 'svgActionPlayPause' },
  { value: 'next', label: 'svgActionNext' },
  { value: 'prev', label: 'svgActionPrev' },
  { value: 'seek_back', label: 'svgActionSeekBack' },
  { value: 'seek_forward', label: 'svgActionSeekForward' },
  { value: 'vol_up', label: 'svgActionVolUp' },
  { value: 'vol_down', label: 'svgActionVolDown' },
];

const AUDIO_OPTIONS: Array<{ value: SvgAudioBinding; label: TranslationKey }> = [
  { value: 'none', label: 'svgNone' },
  { value: 'pulse_bass', label: 'svgAudioBass' },
  { value: 'pulse_rms', label: 'svgAudioVolume' },
  { value: 'glow_beat', label: 'svgAudioBeat' },
  { value: 'rotate_play', label: 'svgAudioRotate' },
];

const FILL_BINDING_OPTIONS: Array<{ value: SvgFillBinding; label: TranslationKey }> = [
  { value: 'custom', label: 'svgFillCustom' },
  { value: 'palette_vibrant', label: 'svgFillVibrant' },
  { value: 'palette_dominant', label: 'svgFillDominant' },
  { value: 'palette_muted', label: 'svgFillMuted' },
];

const TEXT_BINDING_OPTIONS: Array<{ value: SvgTextBinding; label: TranslationKey }> = [
  { value: 'custom', label: 'svgTextCustom' },
  { value: 'track_title', label: 'svgSongTitle' },
  { value: 'track_artist', label: 'svgArtist' },
  { value: 'track_album', label: 'svgAlbum' },
  { value: 'playback_status', label: 'svgTextStatus' },
  { value: 'provider_name', label: 'svgActiveSource' },
];

// Os elementos são salvos com o nome padrão em português; a tradução acontece só na exibição,
// então desenhos já salvos acompanham o idioma e nomes escolhidos pelo usuário não mudam.
const DEFAULT_NAMES: Record<string, TranslationKey> = {
  'Desenho Livre': 'svgFreehand',
  Retângulo: 'svgRect',
  Círculo: 'svgCircle',
  Elipse: 'svgEllipse',
  Estrela: 'svgStar',
  Polígono: 'svgPolygon',
  'Texto Dinâmico': 'svgDynamicText',
  Capa: 'svgCover',
  'Capa do Álbum': 'svgAlbumCover',
  'Path Importado': 'svgImportedPath',
  'Título da Música': 'svgSongTitle',
  Título: 'svgTitle',
  Artista: 'svgArtist',
  'Provedor Ativo': 'svgActiveSource',
  'Halo de Fundo': 'svgBackgroundHalo',
  'Folha da Maçã': 'svgAppleLeaf',
  'Maçã (Play/Pause)': 'svgApple',
  'Botão Anterior': 'svgPrevButton',
  'Botão Próxima': 'svgNextButton',
  'Disco de Vinil': 'svgVinyl',
  'Sulco Reativo': 'svgGroove',
  'Capa Central': 'svgCenterCover',
  Anterior: 'svgPrev',
  Próxima: 'svgNext',
  'Pad Anterior': 'svgPadPrev',
  'Pad Play (Estrela)': 'svgPadPlay',
  'Pad Próxima': 'svgPadNext',
  'Voltar 10s': 'svgActionSeekBack',
  'Avançar 10s': 'svgActionSeekForward',
};

function displayName(name: string): string {
  const [, base, number = ''] = /^(.+?)( \d+)?$/.exec(name) ?? [name, name];
  const key = Object.hasOwn(DEFAULT_NAMES, base) ? DEFAULT_NAMES[base] : undefined;
  return key ? t(key) + number : name;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS(SVG_NS, tag);
}

export class SvgStudioScene implements VisualSceneInstance {
  private container: HTMLElement | null = null;
  private rootEl: HTMLDivElement | null = null;
  private svgEl: SVGSVGElement | null = null;
  private defsEl: SVGDefsElement | null = null;
  private gridLayerEl: SVGGElement | null = null;
  private contentLayerEl: SVGGElement | null = null;
  private overlayLayerEl: SVGGElement | null = null;
  private previewPathEl: SVGPathElement | null = null;

  private modeToggleBtn: HTMLButtonElement | null = null;
  private stopLocaleListener: (() => void) | null = null;
  private toolbarEl: HTMLDivElement | null = null;
  private inspectorEl: HTMLDivElement | null = null;
  private fileInputEl: HTMLInputElement | null = null;

  private snapshot: PlayerSnapshot | null = null;
  private doc: SvgCanvasDocument = cloneTemplate('apple-player');
  private activeTemplateId = 'apple-player';
  private mode: 'player' | 'editor' = 'player';
  private showGrid = true;
  private audioReactive = true;

  private activeTool: EditorTool = 'select';
  private selectedId: string | null = null;

  private dragState:
    | { kind: 'move'; nodeId: string; startPt: Point2D; origX: number; origY: number }
    | { kind: 'resize'; nodeId: string; startPt: Point2D; origW: number; origH: number }
    | { kind: 'draw'; points: Point2D[] }
    | null = null;

  private nodeDomMap = new Map<string, SVGGElement>();
  private rafId = 0;
  private lastAudioFrame: AudioFrame | null = null;
  private smoothBass = 0;
  private smoothRms = 0;
  private beatPulse = 0;
  private rotationDeg = 0;
  private lastTickTime = performance.now();

  mount(container: HTMLElement, initialState: PlayerSnapshot): void {
    this.container = container;
    this.snapshot = initialState;

    const saved = this.loadSavedDoc();
    if (saved) {
      this.doc = saved;
    }

    this.applyParams(initialState);
    this.buildDom(container);
    this.renderDocument();
    this.syncDynamicBindings();
    this.startLoop();
  }

  onStateChange(state: PlayerSnapshot): void {
    const prevTemplate = this.activeTemplateId;
    this.snapshot = state;
    this.applyParams(state);

    if (prevTemplate !== this.activeTemplateId) {
      this.doc = cloneTemplate(this.activeTemplateId);
      this.selectedId = null;
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
    } else {
      this.syncDynamicBindings();
    }
    this.syncModeUi();
  }

  onAudioFrame(frame: AudioFrame): void {
    this.lastAudioFrame = frame;
    if (frame.isBeat) {
      this.beatPulse = 1;
    }
  }

  onResize(_width: number, _height: number): void {
    // SVG viewBox scales responsively.
  }

  destroy(): void {
    this.stopLocaleListener?.();
    this.stopLocaleListener = null;
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.nodeDomMap.clear();
    if (this.container) {
      this.container.innerHTML = '';
    }
    this.container = null;
    this.rootEl = null;
    this.svgEl = null;
  }

  private applyParams(state: PlayerSnapshot): void {
    const params = state.scene.params;
    const modeParam = params.mode === 'editor' ? 'editor' : 'player';
    this.mode = modeParam;
    if (typeof params.template === 'string' && params.template !== this.activeTemplateId) {
      this.activeTemplateId = params.template;
    }
    this.showGrid = params.showGrid !== false;
    this.audioReactive = params.audioReactive !== false;
  }

  private loadSavedDoc(): SvgCanvasDocument | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SvgCanvasDocument;
      if (parsed && Array.isArray(parsed.elements)) {
        return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return null;
  }

  private saveDoc(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.doc));
    } catch {
      // ignore storage errors
    }
  }

  private buildDom(container: HTMLElement): void {
    container.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'svg-studio-root';
    this.rootEl = root;

    // Quick mode toggle pill (top-left)
    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'svg-studio-mode-btn';
    modeBtn.addEventListener('click', () => {
      const nextMode = this.mode === 'player' ? 'editor' : 'player';
      void bridge.sendCommand({
        type: 'scene.setParam',
        key: 'mode',
        value: nextMode,
      });
    });
    this.modeToggleBtn = modeBtn;

    // Editor toolbar (left)
    const toolbar = document.createElement('div');
    toolbar.className = 'svg-studio-toolbar';
    this.toolbarEl = toolbar;
    this.buildToolbar(toolbar);

    // Hidden file input for SVG import
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.svg,image/svg+xml';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      void file.text().then((text) => {
        const imported = importSvgString(text, this.doc.elements.length + 1);
        if (imported.length > 0) {
          this.doc.elements.push(...imported);
          this.selectedId = imported[imported.length - 1].id;
          this.saveDoc();
          this.renderDocument();
          this.renderInspector();
        }
      });
      fileInput.value = '';
    });
    this.fileInputEl = fileInput;

    // SVG Stage
    const stageWrap = document.createElement('div');
    stageWrap.className = 'svg-studio-stage';

    const svg = createSvgEl('svg');
    svg.setAttribute('viewBox', `0 0 ${this.doc.width} ${this.doc.height}`);
    svg.setAttribute('class', 'svg-studio-canvas');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    const defs = createSvgEl('defs');
    const gridPattern = createSvgEl('pattern');
    gridPattern.setAttribute('id', 'svg-studio-grid-pat');
    gridPattern.setAttribute('width', '25');
    gridPattern.setAttribute('height', '25');
    gridPattern.setAttribute('patternUnits', 'userSpaceOnUse');
    const gridPath = createSvgEl('path');
    gridPath.setAttribute('d', 'M 25 0 L 0 0 0 25');
    gridPath.setAttribute('fill', 'none');
    gridPath.setAttribute('stroke', 'rgba(255,255,255,0.07)');
    gridPath.setAttribute('stroke-width', '1');
    gridPattern.appendChild(gridPath);
    defs.appendChild(gridPattern);

    const gridLayer = createSvgEl('g');
    const gridRect = createSvgEl('rect');
    gridRect.setAttribute('width', String(this.doc.width));
    gridRect.setAttribute('height', String(this.doc.height));
    gridRect.setAttribute('fill', 'url(#svg-studio-grid-pat)');
    gridLayer.appendChild(gridRect);

    const contentLayer = createSvgEl('g');
    const overlayLayer = createSvgEl('g');
    const previewPath = createSvgEl('path');
    previewPath.setAttribute('fill', 'none');
    previewPath.setAttribute('stroke', '#38bdf8');
    previewPath.setAttribute('stroke-width', '4');
    previewPath.setAttribute('stroke-linecap', 'round');
    previewPath.setAttribute('stroke-linejoin', 'round');

    svg.append(defs, gridLayer, contentLayer, overlayLayer, previewPath);
    stageWrap.appendChild(svg);

    this.svgEl = svg;
    this.defsEl = defs;
    this.gridLayerEl = gridLayer;
    this.contentLayerEl = contentLayer;
    this.overlayLayerEl = overlayLayer;
    this.previewPathEl = previewPath;

    svg.addEventListener('pointerdown', (e) => this.onSvgPointerDown(e));
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);

    // Inspector (right)
    const inspector = document.createElement('div');
    inspector.className = 'svg-studio-inspector';
    this.inspectorEl = inspector;

    root.append(modeBtn, toolbar, stageWrap, inspector, fileInput);
    container.appendChild(root);

    this.stopLocaleListener = onLocaleChange(() => {
      this.buildToolbar(toolbar);
      this.syncModeUi();
      this.renderInspector();
      this.syncDynamicBindings();
    });
    this.syncModeUi();
    this.renderInspector();
  }

  private buildToolbar(toolbar: HTMLDivElement): void {
    toolbar.innerHTML = '';

    const tools: Array<{ id: EditorTool; label: string }> = [
      { id: 'select', label: t('svgToolSelect') },
      { id: 'pen', label: t('svgFreehand') },
      { id: 'rect', label: `+ ${t('svgRect')}` },
      { id: 'circle', label: `+ ${t('svgCircle')}` },
      { id: 'star', label: `+ ${t('svgStar')}` },
      { id: 'text', label: `+ ${t('svgText')}` },
      { id: 'cover', label: `+ ${t('svgCover')}` },
    ];

    for (const tool of tools) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'svg-studio-tool-btn';
      btn.dataset.tool = tool.id;
      btn.textContent = tool.label;
      btn.addEventListener('click', () => {
        this.activeTool = tool.id;
        this.syncToolbarActive();
      });
      toolbar.appendChild(btn);
    }

    const divider = document.createElement('div');
    divider.className = 'svg-studio-divider';
    toolbar.appendChild(divider);

    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'svg-studio-tool-btn';
    importBtn.textContent = t('svgToolImport');
    importBtn.addEventListener('click', () => this.fileInputEl?.click());

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'svg-studio-tool-btn';
    exportBtn.textContent = t('svgToolExport');
    exportBtn.addEventListener('click', () => this.downloadSvg());

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'svg-studio-tool-btn';
    resetBtn.textContent = t('svgToolReset');
    resetBtn.addEventListener('click', () => {
      this.doc = cloneTemplate(this.activeTemplateId);
      this.selectedId = null;
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'svg-studio-tool-btn is-danger';
    clearBtn.textContent = t('svgToolClear');
    clearBtn.addEventListener('click', () => {
      this.doc.elements = [];
      this.selectedId = null;
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
    });

    toolbar.append(importBtn, exportBtn, resetBtn, clearBtn);
    this.syncToolbarActive();
  }

  private syncToolbarActive(): void {
    if (!this.toolbarEl) return;
    for (const el of Array.from(this.toolbarEl.querySelectorAll<HTMLButtonElement>('[data-tool]'))) {
      el.classList.toggle('is-active', el.dataset.tool === this.activeTool);
    }
  }

  private syncModeUi(): void {
    const isEditor = this.mode === 'editor';
    if (this.rootEl) {
      this.rootEl.classList.toggle('is-editor', isEditor);
    }
    if (this.modeToggleBtn) {
      this.modeToggleBtn.textContent = t(isEditor ? 'svgStudioPlayer' : 'svgStudioEdit');
    }
    if (this.toolbarEl) {
      this.toolbarEl.style.display = isEditor ? 'flex' : 'none';
    }
    if (this.inspectorEl) {
      this.inspectorEl.style.display = isEditor ? 'flex' : 'none';
    }
    if (this.gridLayerEl) {
      this.gridLayerEl.style.display = isEditor && this.showGrid ? 'inline' : 'none';
    }
    if (this.svgEl) {
      this.svgEl.style.cursor =
        isEditor && this.activeTool === 'pen' ? 'crosshair' : 'default';
    }
    this.renderSelectionOverlay();
  }

  private clientToSvgPoint(clientX: number, clientY: number): Point2D {
    if (!this.svgEl) return { x: 0, y: 0 };
    const rect = this.svgEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    const x = ((clientX - rect.left) / rect.width) * this.doc.width;
    const y = ((clientY - rect.top) / rect.height) * this.doc.height;
    return { x, y };
  }

  private onSvgPointerDown(e: PointerEvent): void {
    if (this.mode !== 'editor') return;
    const pt = this.clientToSvgPoint(e.clientX, e.clientY);

    if (this.activeTool === 'pen') {
      this.dragState = { kind: 'draw', points: [pt] };
      this.updatePreviewPath([pt]);
      return;
    }

    if (
      this.activeTool === 'rect' ||
      this.activeTool === 'circle' ||
      this.activeTool === 'star' ||
      this.activeTool === 'text' ||
      this.activeTool === 'cover'
    ) {
      const newNode = this.createNodeForTool(this.activeTool, pt);
      this.doc.elements.push(newNode);
      this.selectedId = newNode.id;
      this.activeTool = 'select';
      this.syncToolbarActive();
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
      return;
    }

    // In select mode, clicking empty canvas deselects
    const target = e.target as Element | null;
    if (target === this.svgEl || target?.closest('[data-node-id]') === null) {
      if (!target?.getAttribute('data-resize-handle')) {
        this.selectedId = null;
        this.renderSelectionOverlay();
        this.renderInspector();
      }
    }
  }

  private readonly onWindowPointerMove = (e: PointerEvent): void => {
    if (!this.dragState) return;
    const pt = this.clientToSvgPoint(e.clientX, e.clientY);

    if (this.dragState.kind === 'draw') {
      this.dragState.points.push(pt);
      this.updatePreviewPath(this.dragState.points);
      return;
    }

    const dragNodeId = this.dragState.nodeId;
    const node = this.doc.elements.find((n) => n.id === dragNodeId);
    if (!node) return;

    if (this.dragState.kind === 'move') {
      const dx = pt.x - this.dragState.startPt.x;
      const dy = pt.y - this.dragState.startPt.y;
      node.x = Math.round(this.dragState.origX + dx);
      node.y = Math.round(this.dragState.origY + dy);
      this.updateNodeGeometry(node);
      this.renderSelectionOverlay();
    } else if (this.dragState.kind === 'resize') {
      const dx = pt.x - this.dragState.startPt.x;
      const dy = pt.y - this.dragState.startPt.y;
      node.width = Math.max(24, Math.round(this.dragState.origW + dx));
      node.height = Math.max(24, Math.round(this.dragState.origH + dy));
      this.updateNodeGeometry(node);
      this.renderSelectionOverlay();
    }
  };

  private readonly onWindowPointerUp = (): void => {
    if (!this.dragState) return;

    if (this.dragState.kind === 'draw') {
      const built = buildFreehandPathNode(this.dragState.points);
      this.updatePreviewPath([]);
      if (built) {
        const node: SvgElementNode = {
          id: `draw-${Date.now()}`,
          name: 'Desenho Livre',
          kind: 'path',
          x: built.x,
          y: built.y,
          width: built.width,
          height: built.height,
          d: built.d,
          localBox: built.localBox,
          fill: 'transparent',
          stroke: '#38bdf8',
          strokeWidth: 4,
          opacity: 1,
          fillBinding: 'custom',
          action: 'play_pause',
          audioBinding: 'pulse_bass',
        };
        this.doc.elements.push(node);
        this.selectedId = node.id;
        this.activeTool = 'select';
        this.syncToolbarActive();
        this.renderDocument();
        this.renderInspector();
      }
    }

    this.dragState = null;
    this.saveDoc();
  };

  private updatePreviewPath(points: Point2D[]): void {
    if (!this.previewPathEl) return;
    if (points.length < 2) {
      this.previewPathEl.setAttribute('d', '');
      return;
    }
    const d = points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    this.previewPathEl.setAttribute('d', d);
  }

  private createNodeForTool(tool: EditorTool, pt: Point2D): SvgElementNode {
    const id = `${tool}-${Date.now()}`;
    const x = Math.round(pt.x - 55);
    const y = Math.round(pt.y - 55);

    switch (tool) {
      case 'rect':
        return {
          id,
          name: 'Retângulo',
          kind: 'rect',
          x,
          y,
          width: 120,
          height: 80,
          rx: 16,
          fill: '#7c5cff',
          stroke: '#ffffff',
          strokeWidth: 2,
          opacity: 0.92,
          fillBinding: 'palette_vibrant',
          action: 'play_pause',
          audioBinding: 'none',
        };
      case 'circle':
        return {
          id,
          name: 'Círculo',
          kind: 'circle',
          x,
          y,
          width: 110,
          height: 110,
          fill: '#ec4899',
          stroke: '#ffffff',
          strokeWidth: 2,
          opacity: 0.92,
          fillBinding: 'custom',
          action: 'play_pause',
          audioBinding: 'pulse_bass',
        };
      case 'star':
        return {
          id,
          name: 'Estrela',
          kind: 'polygon',
          x,
          y,
          width: 120,
          height: 120,
          points: createStarPoints(5, 48, 21),
          localBox: { width: 100, height: 100 },
          fill: '#f59e0b',
          stroke: '#ffffff',
          strokeWidth: 2,
          opacity: 0.95,
          fillBinding: 'custom',
          action: 'next',
          audioBinding: 'glow_beat',
        };
      case 'text':
        return {
          id,
          name: 'Texto Dinâmico',
          kind: 'text',
          x: Math.round(pt.x - 140),
          y: Math.round(pt.y - 20),
          width: 280,
          height: 40,
          fill: '#ffffff',
          stroke: 'transparent',
          strokeWidth: 0,
          opacity: 1,
          fillBinding: 'custom',
          action: 'none',
          audioBinding: 'none',
          textContent: t('svgText'),
          textBinding: 'track_title',
          fontSize: 24,
        };
      case 'cover':
      default:
        return {
          id,
          name: 'Capa do Álbum',
          kind: 'cover',
          x,
          y,
          width: 130,
          height: 130,
          rx: 20,
          fill: '#1e1b4b',
          stroke: '#ffffff',
          strokeWidth: 2,
          opacity: 1,
          fillBinding: 'custom',
          action: 'play_pause',
          audioBinding: 'none',
        };
    }
  }

  private renderDocument(): void {
    if (!this.contentLayerEl || !this.defsEl || !this.svgEl) return;

    this.svgEl.style.background = this.doc.background;
    this.contentLayerEl.innerHTML = '';
    this.nodeDomMap.clear();

    // Clean old cover clipPaths
    for (const old of Array.from(this.defsEl.querySelectorAll('[data-cover-clip]'))) {
      old.remove();
    }

    for (const node of this.doc.elements) {
      const g = createSvgEl('g');
      g.setAttribute('data-node-id', node.id);
      g.style.transformBox = 'fill-box';
      g.style.transformOrigin = 'center';

      const shapeEl = this.createShapeElement(node);
      g.appendChild(shapeEl);

      g.addEventListener('pointerdown', (e) => {
        if (this.mode === 'editor' && this.activeTool === 'select') {
          e.stopPropagation();
          this.selectedId = node.id;
          const pt = this.clientToSvgPoint(e.clientX, e.clientY);
          this.dragState = {
            kind: 'move',
            nodeId: node.id,
            startPt: pt,
            origX: node.x,
            origY: node.y,
          };
          this.renderSelectionOverlay();
          this.renderInspector();
        }
      });

      g.addEventListener('click', (e) => {
        if (this.mode === 'player' && node.action !== 'none') {
          e.stopPropagation();
          this.triggerAction(node.action);
          g.classList.remove('svg-node-clicked');
          void g.getBoundingClientRect();
          g.classList.add('svg-node-clicked');
        }
      });

      this.contentLayerEl.appendChild(g);
      this.nodeDomMap.set(node.id, g);
      this.updateNodeGeometry(node);
    }

    this.syncDynamicBindings();
    this.renderSelectionOverlay();
  }

  private createShapeElement(node: SvgElementNode): SVGElement {
    if (node.kind === 'cover') {
      const group = createSvgEl('g');
      const clipId = `clip-${node.id}`;
      if (this.defsEl) {
        const clip = createSvgEl('clipPath');
        clip.setAttribute('id', clipId);
        clip.setAttribute('data-cover-clip', 'true');
        const clipRect = createSvgEl('rect');
        clip.appendChild(clipRect);
        this.defsEl.appendChild(clip);
      }
      const bg = createSvgEl('rect');
      const img = createSvgEl('image');
      img.setAttribute('clip-path', `url(#${clipId})`);
      img.setAttribute('preserveAspectRatio', 'xMidYMid slice');
      const border = createSvgEl('rect');
      border.setAttribute('fill', 'none');
      group.append(bg, img, border);
      return group;
    }

    if (node.kind === 'circle') return createSvgEl('circle');
    if (node.kind === 'ellipse') return createSvgEl('ellipse');
    if (node.kind === 'polygon') return createSvgEl('polygon');
    if (node.kind === 'path') return createSvgEl('path');
    if (node.kind === 'text') return createSvgEl('text');
    return createSvgEl('rect');
  }

  private updateNodeGeometry(node: SvgElementNode): void {
    const g = this.nodeDomMap.get(node.id);
    if (!g) return;

    g.setAttribute('opacity', String(node.opacity));
    g.style.cursor =
      this.mode === 'player'
        ? node.action !== 'none'
          ? 'pointer'
          : 'default'
        : this.activeTool === 'select'
          ? 'grab'
          : 'crosshair';

    const resolvedFill = this.resolveFill(node);

    if (node.kind === 'cover') {
      const inner = g.firstElementChild as SVGGElement;
      const [bg, img, border] = Array.from(inner.children);
      const rx = String(node.rx ?? 16);
      const clipRect = this.defsEl?.querySelector(`#clip-${node.id} rect`);
      if (clipRect) {
        clipRect.setAttribute('x', String(node.x));
        clipRect.setAttribute('y', String(node.y));
        clipRect.setAttribute('width', String(node.width));
        clipRect.setAttribute('height', String(node.height));
        clipRect.setAttribute('rx', rx);
      }
      for (const rect of [bg, border]) {
        rect.setAttribute('x', String(node.x));
        rect.setAttribute('y', String(node.y));
        rect.setAttribute('width', String(node.width));
        rect.setAttribute('height', String(node.height));
        rect.setAttribute('rx', rx);
      }
      bg.setAttribute('fill', resolvedFill);
      border.setAttribute('stroke', node.stroke);
      border.setAttribute('stroke-width', String(node.strokeWidth));
      img.setAttribute('x', String(node.x));
      img.setAttribute('y', String(node.y));
      img.setAttribute('width', String(node.width));
      img.setAttribute('height', String(node.height));
      return;
    }

    const el = g.firstElementChild as SVGElement;
    if (!el) return;

    if (node.kind === 'rect') {
      el.setAttribute('x', String(node.x));
      el.setAttribute('y', String(node.y));
      el.setAttribute('width', String(node.width));
      el.setAttribute('height', String(node.height));
      el.setAttribute('rx', String(node.rx ?? 12));
      el.setAttribute('fill', resolvedFill);
      el.setAttribute('stroke', node.stroke);
      el.setAttribute('stroke-width', String(node.strokeWidth));
    } else if (node.kind === 'circle') {
      const r = Math.min(node.width, node.height) / 2;
      el.setAttribute('cx', String(node.x + node.width / 2));
      el.setAttribute('cy', String(node.y + node.height / 2));
      el.setAttribute('r', String(r));
      el.setAttribute('fill', resolvedFill);
      el.setAttribute('stroke', node.stroke);
      el.setAttribute('stroke-width', String(node.strokeWidth));
    } else if (node.kind === 'ellipse') {
      el.setAttribute('cx', String(node.x + node.width / 2));
      el.setAttribute('cy', String(node.y + node.height / 2));
      el.setAttribute('rx', String(node.width / 2));
      el.setAttribute('ry', String(node.height / 2));
      el.setAttribute('fill', resolvedFill);
      el.setAttribute('stroke', node.stroke);
      el.setAttribute('stroke-width', String(node.strokeWidth));
    } else if (node.kind === 'polygon' && node.points) {
      const lb = node.localBox ?? { width: 100, height: 100 };
      const sx = node.width / lb.width;
      const sy = node.height / lb.height;
      el.setAttribute('points', node.points);
      el.setAttribute('transform', `translate(${node.x}, ${node.y}) scale(${sx}, ${sy})`);
      el.setAttribute('fill', resolvedFill);
      el.setAttribute('stroke', node.stroke);
      el.setAttribute('stroke-width', String(node.strokeWidth));
      el.setAttribute('vector-effect', 'non-scaling-stroke');
    } else if (node.kind === 'path' && node.d) {
      const lb = node.localBox ?? { width: 100, height: 100 };
      const sx = node.width / lb.width;
      const sy = node.height / lb.height;
      el.setAttribute('d', node.d);
      el.setAttribute('transform', `translate(${node.x}, ${node.y}) scale(${sx}, ${sy})`);
      el.setAttribute('fill', resolvedFill);
      el.setAttribute('stroke', node.stroke);
      el.setAttribute('stroke-width', String(node.strokeWidth));
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('vector-effect', 'non-scaling-stroke');
    } else if (node.kind === 'text') {
      el.setAttribute('x', String(node.x + node.width / 2));
      el.setAttribute('y', String(node.y + node.height / 2));
      el.setAttribute('text-anchor', 'middle');
      el.setAttribute('dominant-baseline', 'central');
      el.setAttribute('font-size', String(node.fontSize ?? 24));
      el.setAttribute('font-family', 'Inter, system-ui, sans-serif');
      el.setAttribute('font-weight', '600');
      el.setAttribute('fill', resolvedFill);
    }
  }

  private resolveFill(node: SvgElementNode): string {
    const palette = this.snapshot?.track?.palette;
    if (!palette || node.fillBinding === 'custom') return node.fill;
    if (node.fillBinding === 'palette_vibrant') return palette.vibrant;
    if (node.fillBinding === 'palette_dominant') return palette.dominant;
    if (node.fillBinding === 'palette_muted') return palette.muted;
    return node.fill;
  }

  private syncDynamicBindings(): void {
    for (const node of this.doc.elements) {
      const g = this.nodeDomMap.get(node.id);
      if (!g) continue;

      if (node.kind === 'cover') {
        const inner = g.firstElementChild as SVGGElement | null;
        const img = inner?.children[1] as SVGImageElement | undefined;
        if (img) {
          const url = this.snapshot?.track?.coverUrl ?? '';
          if (url) {
            img.setAttribute('href', url);
            img.style.display = 'inline';
          } else {
            img.style.display = 'none';
          }
        }
      }

      if (node.kind === 'text') {
        const textEl = g.firstElementChild as SVGTextElement | null;
        if (textEl) {
          textEl.textContent = this.resolveText(node);
        }
      }

      this.updateNodeGeometry(node);
    }
  }

  private resolveText(node: SvgElementNode): string {
    const binding = node.textBinding ?? 'custom';
    const track = this.snapshot?.track;
    switch (binding) {
      case 'track_title':
        return track?.title || t('noTrackPlaying');
      case 'track_artist':
        return track?.artist || t('waitingForMedia');
      case 'track_album':
        return track?.album || '';
      case 'playback_status':
        return this.snapshot?.playback.status === 'playing'
          ? t('svgStatusPlaying')
          : t('svgStatusPaused');
      case 'provider_name':
        return this.snapshot ? PROVIDER_LABELS[this.snapshot.provider] : 'Global (Auto)';
      case 'custom':
      default:
        return node.textContent ?? '';
    }
  }

  private renderSelectionOverlay(): void {
    if (!this.overlayLayerEl) return;
    this.overlayLayerEl.innerHTML = '';

    if (this.mode !== 'editor' || !this.selectedId) return;
    const node = this.doc.elements.find((n) => n.id === this.selectedId);
    if (!node) return;

    const box = createSvgEl('rect');
    box.setAttribute('x', String(node.x - 4));
    box.setAttribute('y', String(node.y - 4));
    box.setAttribute('width', String(node.width + 8));
    box.setAttribute('height', String(node.height + 8));
    box.setAttribute('fill', 'none');
    box.setAttribute('stroke', '#38bdf8');
    box.setAttribute('stroke-width', '2');
    box.setAttribute('stroke-dasharray', '6 4');
    box.style.pointerEvents = 'none';

    const handle = createSvgEl('rect');
    handle.setAttribute('x', String(node.x + node.width - 3));
    handle.setAttribute('y', String(node.y + node.height - 3));
    handle.setAttribute('width', '14');
    handle.setAttribute('height', '14');
    handle.setAttribute('rx', '3');
    handle.setAttribute('fill', '#38bdf8');
    handle.setAttribute('stroke', '#090910');
    handle.setAttribute('stroke-width', '2');
    handle.setAttribute('data-resize-handle', 'se');
    handle.style.cursor = 'nwse-resize';

    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const pt = this.clientToSvgPoint(e.clientX, e.clientY);
      this.dragState = {
        kind: 'resize',
        nodeId: node.id,
        startPt: pt,
        origW: node.width,
        origH: node.height,
      };
    });

    this.overlayLayerEl.append(box, handle);
  }

  private renderInspector(): void {
    if (!this.inspectorEl) return;
    this.inspectorEl.innerHTML = '';

    const title = document.createElement('div');
    title.className = 'svg-studio-inspector-title';
    title.textContent = t('svgPropsTitle');
    this.inspectorEl.appendChild(title);

    const node = this.doc.elements.find((n) => n.id === this.selectedId);
    if (!node) {
      const empty = document.createElement('div');
      empty.className = 'svg-studio-inspector-empty';
      empty.textContent = t('svgPropsEmpty');
      this.inspectorEl.appendChild(empty);
      return;
    }

    const addField = (labelText: string, control: HTMLElement): void => {
      const row = document.createElement('label');
      row.className = 'svg-studio-field';
      const lbl = document.createElement('span');
      lbl.textContent = labelText;
      row.append(lbl, control);
      this.inspectorEl?.appendChild(row);
    };

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = displayName(node.name);
    nameInput.addEventListener('input', () => {
      node.name = nameInput.value;
      this.saveDoc();
    });
    addField(t('svgPropName'), nameInput);

    // Shape conversion for basic shapes
    if (node.kind !== 'path' && node.kind !== 'text' && node.kind !== 'cover') {
      const shapeSelect = document.createElement('select');
      const shapeOpts = [
        { value: 'rect', label: t('svgRect') },
        { value: 'circle', label: t('svgCircle') },
        { value: 'ellipse', label: t('svgEllipse') },
        { value: 'star', label: t('svgStar') },
        { value: 'hexagon', label: t('svgHexagon') },
      ];
      for (const opt of shapeOpts) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        shapeSelect.appendChild(o);
      }
      shapeSelect.value = node.kind === 'polygon' ? 'star' : node.kind;
      shapeSelect.addEventListener('change', () => {
        const v = shapeSelect.value;
        if (v === 'star') {
          node.kind = 'polygon';
          node.points = createStarPoints(5, 48, 21);
          node.localBox = { width: 100, height: 100 };
        } else if (v === 'hexagon') {
          node.kind = 'polygon';
          node.points = createPolygonPoints(6, 46, 0);
          node.localBox = { width: 100, height: 100 };
        } else {
          node.kind = v as 'rect' | 'circle' | 'ellipse';
        }
        this.saveDoc();
        this.renderDocument();
      });
      addField(t('svgPropShape'), shapeSelect);
    }

    // Action binding
    const actionSelect = document.createElement('select');
    for (const opt of ACTION_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = t(opt.label);
      actionSelect.appendChild(o);
    }
    actionSelect.value = node.action;
    actionSelect.addEventListener('change', () => {
      node.action = actionSelect.value as SvgAction;
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropAction'), actionSelect);

    // Audio binding
    const audioSelect = document.createElement('select');
    for (const opt of AUDIO_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = t(opt.label);
      audioSelect.appendChild(o);
    }
    audioSelect.value = node.audioBinding;
    audioSelect.addEventListener('change', () => {
      node.audioBinding = audioSelect.value as SvgAudioBinding;
      this.saveDoc();
    });
    addField(t('svgPropAudio'), audioSelect);

    // Fill binding
    const fillBindSelect = document.createElement('select');
    for (const opt of FILL_BINDING_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = t(opt.label);
      fillBindSelect.appendChild(o);
    }
    fillBindSelect.value = node.fillBinding;
    fillBindSelect.addEventListener('change', () => {
      node.fillBinding = fillBindSelect.value as SvgFillBinding;
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropDynamicColor'), fillBindSelect);

    const fillInput = document.createElement('input');
    fillInput.type = 'color';
    fillInput.value = node.fill.startsWith('#') ? node.fill : '#7c5cff';
    fillInput.addEventListener('input', () => {
      node.fill = fillInput.value;
      node.fillBinding = 'custom';
      fillBindSelect.value = 'custom';
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropFill'), fillInput);

    const strokeInput = document.createElement('input');
    strokeInput.type = 'color';
    strokeInput.value = node.stroke.startsWith('#') ? node.stroke : '#ffffff';
    strokeInput.addEventListener('input', () => {
      node.stroke = strokeInput.value;
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropStroke'), strokeInput);

    const strokeWInput = document.createElement('input');
    strokeWInput.type = 'range';
    strokeWInput.min = '0';
    strokeWInput.max = '12';
    strokeWInput.step = '1';
    strokeWInput.value = String(node.strokeWidth);
    strokeWInput.addEventListener('input', () => {
      node.strokeWidth = Number(strokeWInput.value);
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropStrokeWidth'), strokeWInput);

    const opacityInput = document.createElement('input');
    opacityInput.type = 'range';
    opacityInput.min = '0.1';
    opacityInput.max = '1';
    opacityInput.step = '0.05';
    opacityInput.value = String(node.opacity);
    opacityInput.addEventListener('input', () => {
      node.opacity = Number(opacityInput.value);
      this.saveDoc();
      this.updateNodeGeometry(node);
    });
    addField(t('svgPropOpacity'), opacityInput);

    if (node.kind === 'text') {
      const textBindSelect = document.createElement('select');
      for (const opt of TEXT_BINDING_OPTIONS) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = t(opt.label);
        textBindSelect.appendChild(o);
      }
      textBindSelect.value = node.textBinding ?? 'custom';
      textBindSelect.addEventListener('change', () => {
        node.textBinding = textBindSelect.value as SvgTextBinding;
        this.saveDoc();
        this.syncDynamicBindings();
      });
      addField(t('svgPropTextSource'), textBindSelect);

      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.value = node.textContent ?? '';
      textInput.addEventListener('input', () => {
        node.textContent = textInput.value;
        this.saveDoc();
        this.syncDynamicBindings();
      });
      addField(t('svgPropCustomText'), textInput);
    }

    // Layer / Delete actions
    const actionsRow = document.createElement('div');
    actionsRow.className = 'svg-studio-inspector-actions';

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.textContent = t('svgDuplicate');
    dupBtn.addEventListener('click', () => {
      const copy: SvgElementNode = {
        ...structuredClone(node),
        id: `${node.kind}-${Date.now()}`,
        name: `${displayName(node.name)} (${t('svgCopySuffix')})`,
        x: node.x + 24,
        y: node.y + 24,
      };
      this.doc.elements.push(copy);
      this.selectedId = copy.id;
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'is-danger';
    delBtn.textContent = t('svgDelete');
    delBtn.addEventListener('click', () => {
      this.doc.elements = this.doc.elements.filter((n) => n.id !== node.id);
      this.selectedId = null;
      this.saveDoc();
      this.renderDocument();
      this.renderInspector();
    });

    actionsRow.append(dupBtn, delBtn);
    this.inspectorEl.appendChild(actionsRow);
  }

  private triggerAction(action: SvgAction): void {
    switch (action) {
      case 'play_pause':
        void bridge.sendCommand({ type: 'playback.toggle' });
        break;
      case 'next':
        void bridge.sendCommand({ type: 'playback.next' });
        break;
      case 'prev':
        void bridge.sendCommand({ type: 'playback.prev' });
        break;
      case 'seek_back': {
        const pos = interpolatePositionMs(this.snapshot);
        void bridge.sendCommand({
          type: 'playback.seek',
          positionMs: Math.max(0, pos - 10000),
        });
        break;
      }
      case 'seek_forward': {
        const pos = interpolatePositionMs(this.snapshot);
        const dur = this.snapshot?.track?.durationMs ?? pos + 10000;
        void bridge.sendCommand({
          type: 'playback.seek',
          positionMs: Math.min(dur, pos + 10000),
        });
        break;
      }
      case 'vol_up': {
        const vol = this.snapshot?.playback.volume ?? 0.8;
        void bridge.sendCommand({
          type: 'playback.volume',
          value: Math.min(1, vol + 0.1),
        });
        break;
      }
      case 'vol_down': {
        const vol = this.snapshot?.playback.volume ?? 0.8;
        void bridge.sendCommand({
          type: 'playback.volume',
          value: Math.max(0, vol - 0.1),
        });
        break;
      }
      case 'none':
        break;
    }
  }

  private downloadSvg(): void {
    const svgText = exportDocumentToSvg(this.doc);
    const blob = new Blob([svgText], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.doc.id || 'custom-player'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private startLoop(): void {
    const tick = (now: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this.lastTickTime) / 1000);
      this.lastTickTime = now;

      const targetBass = this.lastAudioFrame?.bass ?? 0;
      const targetRms = this.lastAudioFrame?.rms ?? 0;
      this.smoothBass += (targetBass - this.smoothBass) * 0.22;
      this.smoothRms += (targetRms - this.smoothRms) * 0.22;
      this.beatPulse = Math.max(0, this.beatPulse - dt * 3.5);

      const isPlaying = this.snapshot?.playback.status === 'playing';
      if (isPlaying) {
        this.rotationDeg = (this.rotationDeg + dt * 24) % 360;
      }

      if (!this.audioReactive || this.mode === 'editor') {
        for (const g of this.nodeDomMap.values()) {
          g.style.transform = '';
          g.style.filter = '';
        }
        return;
      }

      for (const node of this.doc.elements) {
        const g = this.nodeDomMap.get(node.id);
        if (!g) continue;

        if (node.audioBinding === 'pulse_bass') {
          const s = 1 + this.smoothBass * 0.14;
          g.style.transform = `scale(${s.toFixed(4)})`;
          g.style.filter = '';
        } else if (node.audioBinding === 'pulse_rms') {
          const s = 1 + this.smoothRms * 0.12;
          g.style.transform = `scale(${s.toFixed(4)})`;
          g.style.filter = '';
        } else if (node.audioBinding === 'glow_beat') {
          const glow = (this.beatPulse * 14).toFixed(1);
          g.style.transform = '';
          g.style.filter =
            this.beatPulse > 0.05 ? `drop-shadow(0 0 ${glow}px rgba(124, 92, 255, 0.9))` : '';
        } else if (node.audioBinding === 'rotate_play') {
          g.style.transform = `rotate(${this.rotationDeg.toFixed(2)}deg)`;
          g.style.filter = '';
        } else {
          g.style.transform = '';
          g.style.filter = '';
        }
      }
    };

    this.lastTickTime = performance.now();
    this.rafId = requestAnimationFrame(tick);
  }
}
