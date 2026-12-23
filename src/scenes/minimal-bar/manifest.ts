import type { SceneManifest } from '@music-visualizer/protocol';

export const minimalBarManifest: SceneManifest = {
  id: 'minimal-bar',
  name: 'Barra Minimalista',
  description: 'Widget flutuante translúcido e discreto sempre no topo.',
  requiresAudioFft: false,
  window: {
    mode: 'mini-overlay',
    decorations: false,
    transparent: true,
    alwaysOnTop: true,
    defaultSize: { width: 420, height: 84 },
  },
  paramsSchema: [
    {
      key: 'opacity',
      label: 'Opacidade',
      type: 'range',
      min: 0.35,
      max: 1.0,
      step: 0.05,
      default: 0.88,
    },
    {
      key: 'showCover',
      label: 'Exibir Capa',
      type: 'boolean',
      default: true,
    },
  ],
};
