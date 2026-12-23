export type SvgElementKind =
  | 'rect'
  | 'circle'
  | 'ellipse'
  | 'polygon'
  | 'path'
  | 'text'
  | 'cover';

export type SvgAction =
  | 'none'
  | 'play_pause'
  | 'next'
  | 'prev'
  | 'seek_back'
  | 'seek_forward'
  | 'vol_up'
  | 'vol_down';

export type SvgAudioBinding =
  | 'none'
  | 'pulse_bass'
  | 'pulse_rms'
  | 'glow_beat'
  | 'rotate_play';

export type SvgFillBinding =
  | 'custom'
  | 'palette_dominant'
  | 'palette_vibrant'
  | 'palette_muted';

export type SvgTextBinding =
  | 'custom'
  | 'track_title'
  | 'track_artist'
  | 'track_album'
  | 'playback_status'
  | 'provider_name';

export interface SvgElementNode {
  id: string;
  name: string;
  kind: SvgElementKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rx?: number;
  /** Normalized SVG path commands in local 0..100 coordinates or absolute canvas path when isRawPath is false. */
  d?: string;
  /** Local polygon points string in 0..100 coordinates (e.g. "50,0 100,100 0,100"). */
  points?: string;
  /** Original viewBox size when using normalized local path/points (default 100x100). */
  localBox?: { width: number; height: number };
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  fillBinding: SvgFillBinding;
  action: SvgAction;
  audioBinding: SvgAudioBinding;
  textContent?: string;
  textBinding?: SvgTextBinding;
  fontSize?: number;
}

export interface SvgCanvasDocument {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string;
  elements: SvgElementNode[];
}

export type EditorTool =
  | 'select'
  | 'pen'
  | 'rect'
  | 'circle'
  | 'star'
  | 'text'
  | 'cover';
