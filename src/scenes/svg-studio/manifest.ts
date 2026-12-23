import type { SceneManifest } from '@music-visualizer/protocol';

export const svgStudioManifest: SceneManifest = {
  id: 'svg-studio',
  name: 'SVG Studio',
  description:
    'Canvas 100% SVG personalizável: arraste formas, desenhe livremente e conecte qualquer elemento a ações do player e áudio em tempo real.',
  requiresAudioFft: true,
  window: {
    mode: 'standard',
    decorations: true,
    transparent: false,
    alwaysOnTop: false,
    defaultSize: {
      width: 1280,
      height: 800,
    },
  },
  paramsSchema: [
    {
      key: 'mode',
      label: 'Modo',
      type: 'select',
      options: [
        { label: 'Player', value: 'player' },
        { label: 'Editor Canvas', value: 'editor' },
      ],
      default: 'player',
    },
    {
      key: 'template',
      label: 'Template Base',
      type: 'select',
      options: [
        { label: 'Maçã Play (Desenho)', value: 'apple-player' },
        { label: 'Vinil Minimal', value: 'vinyl-minimal' },
        { label: 'Neon Pads', value: 'neon-pad' },
      ],
      default: 'apple-player',
    },
    {
      key: 'audioReactive',
      label: 'Reativo ao Áudio',
      type: 'boolean',
      default: true,
    },
    {
      key: 'showGrid',
      label: 'Grade no Editor',
      type: 'boolean',
      default: true,
    },
  ],
};
