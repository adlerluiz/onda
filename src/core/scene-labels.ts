import type { SceneManifest, SceneParamSchema } from '@music-visualizer/protocol';
import { t, type TranslationKey } from './i18n';

// Os manifestos trazem os textos em português; aqui ficam as traduções das cenas do app.
// Cenas de plugins não estão nestas listas e aparecem como o autor escreveu.
const SCENE_NAMES: Record<string, TranslationKey> = {
  'galaxy-3d': 'sceneGalaxy',
  'vortex-3d': 'sceneVortex',
  spectrometer: 'sceneSpectrometer',
};

const PARAM_LABELS: Record<string, TranslationKey> = {
  starDensity: 'tuneStarDensity',
  rotationSpeed: 'tuneRotationSpeed',
  armTightness: 'tuneArmTightness',
  bulgeGlow: 'tuneCoreGlow',
  diskOpacity: 'tuneDiskOpacity',
  armContrast: 'tuneArmContrast',
  armMotion: 'tuneArmMotion',
  starBrightness: 'tuneStarBrightness',
  bloomStrength: 'tuneBloomStrength',
  bloomThreshold: 'tuneBloomThreshold',
  cameraDistance: 'tuneCameraDistance',
  reactToBass: 'tuneReactToBass',
  colorMode: 'tuneColorMode',
  intensity: 'tuneIntensity',
  filamentGlow: 'tuneFilamentGlow',
  swirlSpeed: 'tuneSwirlSpeed',
  ribbonWidth: 'tuneRibbonWidth',
  nebulaOpacity: 'tuneNebulaOpacity',
  coreGlow: 'tuneCoreGlow',
  particleBrightness: 'tuneParticleBrightness',
  exposure: 'tuneExposure',
  paletteMode: 'tunePalette',
};

const OPTION_LABELS: Record<string, TranslationKey> = {
  palette: 'tuneColorCover',
  cosmic: 'tuneColorCosmic',
  solar: 'tuneColorSolar',
  onda: 'tuneColorOnda',
  crimson: 'tuneColorCrimson',
};

export function sceneName(scene: Pick<SceneManifest, 'id' | 'name'>): string {
  const key = SCENE_NAMES[scene.id];
  return key ? t(key) : scene.name;
}

export function sceneParamLabel(param: Pick<SceneParamSchema, 'key' | 'label'>): string {
  const key = PARAM_LABELS[param.key];
  return key ? t(key) : param.label;
}

export function sceneOptionLabel(option: { value: string; label: string }): string {
  const key = OPTION_LABELS[option.value];
  return key ? t(key) : option.label;
}
