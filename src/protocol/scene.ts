import type { AudioFrame } from './audio';
import type { PlayerSnapshot } from './state';

export type WindowMode = 'standard' | 'fullscreen' | 'mini-overlay';

export interface WindowSize {
  width: number;
  height: number;
}

export interface WindowProfile {
  mode: WindowMode;
  decorations: boolean;
  transparent: boolean;
  alwaysOnTop: boolean;
  defaultSize?: WindowSize;
}

export interface SceneParamSelectOption {
  label: string;
  value: string;
}

export type SceneParamSchema =
  | {
      key: string;
      label: string;
      type: 'range';
      min: number;
      max: number;
      step: number;
      default: number;
    }
  | {
      key: string;
      label: string;
      type: 'boolean';
      default: boolean;
    }
  | {
      key: string;
      label: string;
      type: 'select';
      options: SceneParamSelectOption[];
      default: string;
    };

export interface SceneManifest {
  id: string;
  name: string;
  description: string;
  requiresAudioFft: boolean;
  window: WindowProfile;
  paramsSchema: SceneParamSchema[];
}

export interface VisualSceneInstance {
  mount(container: HTMLElement, initialState: PlayerSnapshot): void;
  onStateChange(state: PlayerSnapshot): void;
  onAudioFrame(frame: AudioFrame): void;
  onResize(width: number, height: number): void;
  destroy(): void;
}
