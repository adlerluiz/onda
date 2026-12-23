import type { SceneManifest } from '@music-visualizer/protocol';

export const spectrometerManifest: SceneManifest = {
  id: 'spectrometer',
  name: 'Espectrômetro',
  description: 'Analisador espectral de precisão com barras, picos flutuantes e curva de frequência reativa.',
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
      key: 'barCount',
      label: 'Bandas',
      type: 'range',
      min: 32,
      max: 96,
      step: 8,
      default: 64,
    },
    {
      key: 'showPeaks',
      label: 'Picos Flutuantes',
      type: 'boolean',
      default: true,
    },
    {
      key: 'mirrorFloor',
      label: 'Reflexo Inferior',
      type: 'boolean',
      default: true,
    },
  ],
};
