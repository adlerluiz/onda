// Lista única de ações (src/core/actions.ts): barra do topo, menu "⋯", paleta e plugins.
// Roda com `npm run test:actions` (Node 24 executa o TypeScript direto).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ActionRegistry,
  actionTitle,
  MAX_PINNED,
  ONDA_SOURCE,
  pluginActionId,
} from '../../src/core/actions.ts';

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
}

const app = (id, extra = {}) => ({
  id,
  title: id,
  iconSvg: '<svg/>',
  group: 'views',
  source: ONDA_SOURCE,
  run: () => {},
  ...extra,
});

const plugin = (pluginId, id, extra = {}) => ({
  id: pluginActionId(pluginId, id),
  title: id,
  iconSvg: '<svg/>',
  group: 'plugins',
  source: pluginId,
  sourceLabel: `Plugin ${pluginId}`,
  run: () => {},
  ...extra,
});

/** Como o Onda registra hoje: três modos fixados e um no menu. */
function ondaRegistry(storage = memoryStorage()) {
  const registry = new ActionRegistry(storage);
  registry.register(app('view.immersive', { pinnedByDefault: true }));
  registry.register(app('view.stats', { pinnedByDefault: true }));
  registry.register(app('view.miniplayer', { pinnedByDefault: true }));
  registry.register(app('view.detach'));
  return registry;
}

const ids = (list) => list.map((action) => action.id);

test('a barra começa com os três modos do app e o resto vai para o menu', () => {
  const registry = ondaRegistry();
  assert.deepEqual(ids(registry.pinned()), ['view.immersive', 'view.stats', 'view.miniplayer']);
  assert.deepEqual(ids(registry.overflow()), ['view.detach']);
});

test('plugin nunca entra direto na barra, nem pedindo', () => {
  const registry = ondaRegistry();
  for (let i = 0; i < 10; i++) {
    registry.register(plugin('p', `a${i}`, { pinnedByDefault: true }));
  }
  assert.equal(registry.pinned().length, MAX_PINNED);
  assert.ok(registry.pinned().every((action) => action.source === ONDA_SOURCE));
  assert.equal(registry.overflow().length, 11);
});

test('a barra nunca passa do limite, mesmo com várias ações do app fixadas por padrão', () => {
  const registry = new ActionRegistry(memoryStorage());
  for (let i = 0; i < 6; i++) registry.register(app(`a${i}`, { pinnedByDefault: true }));
  assert.deepEqual(ids(registry.pinned()), ['a0', 'a1', 'a2']);
  assert.deepEqual(ids(registry.overflow()), ['a3', 'a4', 'a5']);
});

test('fixar com a barra cheia é recusado sem mudar nada', () => {
  const storage = memoryStorage();
  const registry = ondaRegistry(storage);
  registry.register(plugin('hud', 'toggle'));
  assert.equal(registry.setPinned('plugin.hud.toggle', true), false);
  assert.deepEqual(ids(registry.pinned()), ['view.immersive', 'view.stats', 'view.miniplayer']);
  assert.equal(storage.data.size, 0);
});

test('o usuário troca uma ação da barra por uma de plugin, e a escolha é lembrada', () => {
  const storage = memoryStorage();
  const registry = ondaRegistry(storage);
  registry.register(plugin('hud', 'toggle'));
  assert.equal(registry.setPinned('view.miniplayer', false), true);
  assert.equal(registry.setPinned('plugin.hud.toggle', true), true);
  assert.deepEqual(ids(registry.pinned()), ['view.immersive', 'view.stats', 'plugin.hud.toggle']);
  assert.deepEqual(ids(registry.overflow()), ['view.miniplayer', 'view.detach']);

  // Reabrindo o app: mesma barra, inclusive com o plugin carregando depois.
  const reopened = ondaRegistry(storage);
  assert.deepEqual(ids(reopened.pinned()), ['view.immersive', 'view.stats']);
  reopened.register(plugin('hud', 'toggle'));
  assert.deepEqual(ids(reopened.pinned()), ['view.immersive', 'view.stats', 'plugin.hud.toggle']);
});

test('desligar o plugin tira a ação de todo lugar e libera a vaga na barra', () => {
  const registry = ondaRegistry();
  registry.setPinned('view.miniplayer', false);
  const remove = registry.register(plugin('hud', 'toggle'));
  registry.setPinned('plugin.hud.toggle', true);
  remove();
  assert.equal(registry.get('plugin.hud.toggle'), undefined);
  assert.deepEqual(ids(registry.pinned()), ['view.immersive', 'view.stats']);
  assert.ok(!ids(registry.list()).includes('plugin.hud.toggle'));
  // Remover de novo não apaga outra ação que reusou o id.
  registry.register(plugin('hud', 'toggle'));
  remove();
  assert.ok(registry.get('plugin.hud.toggle'));
});

test('ids iguais são recusados; plugins diferentes podem usar o mesmo id interno', () => {
  const registry = ondaRegistry();
  assert.throws(() => registry.register(app('view.stats')));
  registry.register(plugin('a', 'toggle'));
  registry.register(plugin('b', 'toggle'));
  assert.throws(() => registry.register(plugin('a', 'toggle')));
  assert.equal(registry.list().length, 6);
});

test('ação escondida some da barra, do menu e da paleta, e a vaga vai para a próxima', () => {
  let playing = false;
  const registry = new ActionRegistry(memoryStorage());
  registry.register(app('mini', { pinnedByDefault: true, isVisible: () => playing }));
  registry.register(app('a', { pinnedByDefault: true }));
  registry.register(app('broken', { isVisible: () => { throw new Error('x'); } }));
  assert.deepEqual(ids(registry.pinned()), ['a']);
  assert.deepEqual(ids(registry.list()), ['a']);
  playing = true;
  assert.deepEqual(ids(registry.pinned()), ['mini', 'a']);
});

test('as ações do app vêm antes das de plugin, na ordem de registro', () => {
  const registry = new ActionRegistry(memoryStorage());
  registry.register(plugin('p', 'x'));
  registry.register(app('a'));
  registry.register(app('b'));
  assert.deepEqual(ids(registry.list()), ['a', 'b', 'plugin.p.x']);
});

test('quem acompanha a lista é avisado de registro, remoção e fixação', () => {
  const registry = ondaRegistry();
  let calls = 0;
  const stop = registry.subscribe(() => calls++);
  const remove = registry.register(plugin('p', 'x'));
  registry.setPinned('view.stats', false);
  registry.setPinned('view.stats', false); // já solto: nada muda
  remove();
  assert.equal(calls, 3);
  stop();
  registry.notify();
  assert.equal(calls, 3);
});

test('título pode seguir o idioma', () => {
  let locale = 'pt';
  const action = app('x', { title: () => (locale === 'pt' ? 'Estatísticas' : 'Stats') });
  assert.equal(actionTitle(action), 'Estatísticas');
  locale = 'en';
  assert.equal(actionTitle(action), 'Stats');
});

test('preferência salva corrompida não quebra o app', () => {
  const storage = memoryStorage();
  storage.setItem('onda.header_actions', '{isto não é json');
  assert.deepEqual(ids(ondaRegistry(storage).pinned()), ['view.immersive', 'view.stats', 'view.miniplayer']);
  storage.setItem('onda.header_actions', JSON.stringify({ pinned: [1, 'view.detach'], unpinned: 'x' }));
  assert.deepEqual(ids(ondaRegistry(storage).pinned()), ['view.immersive', 'view.stats', 'view.miniplayer']);
});
