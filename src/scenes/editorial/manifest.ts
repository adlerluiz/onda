import type { SceneManifest } from '@music-visualizer/protocol';

export const editorialManifest: SceneManifest = {
  id: 'editorial',
  name: 'Editorial',
  description: 'Fundo fluido dinâmico baseado na capa, tipografia expressiva e letras sincronizadas.',
  requiresAudioFft: true,
  window: {
    mode: 'standard',
    decorations: true,
    transparent: false,
    alwaysOnTop: false,
    defaultSize: { width: 1280, height: 800 },
  },
  paramsSchema: [
    {
      key: 'showLyrics',
      label: 'Exibir Letras (LRC)',
      type: 'boolean',
      default: true,
    },
    {
      key: 'fluidIntensity',
      label: 'Intensidade Fluida',
      type: 'range',
      min: 0.0,
      max: 1.5,
      step: 0.05,
      default: 0.85,
    },
    {
      key: 'typographyScale',
      label: 'Escala Tipográfica',
      type: 'range',
      min: 0.8,
      max: 1.4,
      step: 0.05,
      default: 1.0,
    },
  ],
};
