import type { SceneManifest, VisualSceneInstance } from '@music-visualizer/protocol';
import { editorialManifest } from './editorial/manifest';
import { EditorialScene } from './editorial/scene';
import { galaxy3dManifest } from './galaxy-3d/manifest';
import { Galaxy3DScene } from './galaxy-3d/scene';
import { spectrometerManifest } from './spectrometer/manifest';
import { SpectrometerScene } from './spectrometer/scene';
import { svgStudioManifest } from './svg-studio/manifest';
import { SvgStudioScene } from './svg-studio/scene';
import { vortex3dManifest } from './vortex-3d/manifest';
import { Vortex3DScene } from './vortex-3d/scene';

export interface SceneRegistryEntry {
  manifest: SceneManifest;
  create: () => VisualSceneInstance;
}

export const SCENE_REGISTRY: Record<string, SceneRegistryEntry> = {
  [galaxy3dManifest.id]: {
    manifest: galaxy3dManifest,
    create: () => new Galaxy3DScene(),
  },
  [editorialManifest.id]: {
    manifest: editorialManifest,
    create: () => new EditorialScene(),
  },
  [spectrometerManifest.id]: {
    manifest: spectrometerManifest,
    create: () => new SpectrometerScene(),
  },
  [vortex3dManifest.id]: {
    manifest: vortex3dManifest,
    create: () => new Vortex3DScene(),
  },
  [svgStudioManifest.id]: {
    manifest: svgStudioManifest,
    create: () => new SvgStudioScene(),
  },
};

export const SCENE_CATALOG: SceneManifest[] = Object.values(SCENE_REGISTRY).map(
  (entry) => entry.manifest,
);

const DYNAMIC_SCENE_IDS = new Set<string>();

export function getSceneCatalog(): SceneManifest[] {
  return Object.values(SCENE_REGISTRY).map((entry) => entry.manifest);
}

export function getDynamicSceneManifests(): SceneManifest[] {
  return Array.from(DYNAMIC_SCENE_IDS)
    .map((id) => SCENE_REGISTRY[id]?.manifest)
    .filter((manifest): manifest is SceneManifest => Boolean(manifest));
}

export function registerDynamicScene(
  manifest: SceneManifest,
  create: () => VisualSceneInstance,
): void {
  DYNAMIC_SCENE_IDS.add(manifest.id);
  SCENE_REGISTRY[manifest.id] = { manifest, create };
}

export function unregisterDynamicScene(sceneId: string): void {
  DYNAMIC_SCENE_IDS.delete(sceneId);
  delete SCENE_REGISTRY[sceneId];
}

export function getSceneEntry(sceneId: string): SceneRegistryEntry {
  return SCENE_REGISTRY[sceneId] ?? SCENE_REGISTRY[galaxy3dManifest.id];
}
