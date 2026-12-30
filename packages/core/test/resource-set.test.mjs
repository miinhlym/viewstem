import assert from 'node:assert/strict';
import test from 'node:test';
import { createRegistry, createRuntime, defineCodeAction, defineResourceSet } from '@viewstem/core';
import { Registry } from '../src/registry.mjs';
import { defineResourceSet as declareSet, orderedResourceSets } from '../src/resource-set.mjs';

const set = (id, input = {}) => defineResourceSet({ id, version: '1', ...input });
const type = (id, schema = { type: 'string' }) => ({ kind: 'Type', id, spec: { schema } });
const contract = (id, spec = {}) => ({ kind: 'Component', id, spec });
const action = (id, spec = {}) => ({ kind: 'Action', id, spec });
const binding = (id, implementation = {}) => ({ contract: contract(id), connectorId: 'test', implementation });
const throwsCode = (fn, code = 'INVALID_DEFINITION') => assert.throws(fn, error => error.code === code);

test('a diamond of explicitly declared sets publishes definitions and trusted implementations together', async t => {
  const title = type('Shared');
  const component = binding('Shared');
  component.contract.spec.ports = { name: { kind: 'Value', required: true, typeRef: 'Shared' } };
  const read = action('Shared', { output: { typeRef: 'Shared' } });
  let calls = 0;
  const common = set('common', { resources: [title], actions: [{ definition: read, implementation: () => { calls++; return 'label'; } }] });
  const left = set('left', { dependencies: [common] });
  const right = set('right', { dependencies: [common], components: [component] });
  const root = set('root', { dependencies: [left, right] });
  title.spec.schema.type = 'number';
  delete component.contract.spec.ports;
  assert.equal(Object.isFrozen(root.dependencies), true);
  assert.equal(root.dependencies[0], left);
  assert.equal(Object.isFrozen(common.resources[0].spec.schema), true);
  assert.equal(right.components[0].implementation, component.implementation);
  assert.equal(Object.isFrozen(component.implementation), false);

  const registry = createRegistry();
  assert.equal(registry.registerResourceSet(root).registerResourceSet(common), registry);
  assert.equal(calls, 0);
  assert.equal(registry.isCode('Component', 'Shared'), true);
  assert.equal(registry.get('Type', 'Shared').spec.schema.type, 'string');
  assert.deepEqual(registry.list().map(({ kind }) => kind).sort(), ['Action', 'Component', 'Type']);
  const runtime = createRuntime({ registry });
  t.after(() => runtime.dispose());
  const view = await runtime.createView({ render: { id: 'text', componentRef: 'Shared', inputs: { name: 'label' } } });
  assert.equal(await view.invokeAction({ actionRef: 'Shared' }), 'label');
  assert.equal(calls, 1);
});

test('a rejected dependency, code binding collision or invalid reference leaves no part of the candidate in the Registry', () => {
  const view = componentRef => ({ kind: 'View', id: 'Settings', spec: { render: { id: 'root', componentRef } } });
  const source = createRegistry().registerResourceSet(set('existing', {
    components: [binding('Bound')], resources: [view('Bound')],
  }));
  const registry = source.fork();
  const cleanDependency = set('dep', { resources: [type('Unpublished')] });
  const code = { definition: action('Unpublished'), implementation() {} };
  const before = registry.list();
  for (const candidate of [
    set('root', { dependencies: [cleanDependency], actions: [code], components: [binding('Bound')] }),
    set('root', { dependencies: [cleanDependency], actions: [code, code] }),
    set('root', { dependencies: [cleanDependency], components: [binding('Twice'), binding('Twice')] }),
    set('root', { dependencies: [cleanDependency], actions: [{ ...code, definition: action('Unpublished', { output: { typeRef: 'Missing' } }) }] }),
  ]) {
    assert.throws(() => registry.registerResourceSet(candidate), error => ['INVALID_DEFINITION', 'REFERENCE_NOT_FOUND'].includes(error.code));
    assert.deepEqual(registry.list(), before);
    assert.equal(registry.isCode('Action', 'Unpublished'), false);
  }
  assert.throws(() => registry.registerResourceSet(set('existing', { version: '2' })), error =>
    error.code === 'INVALID_DEFINITION' && error.message.includes('(1, 2)'));
  throwsCode(() => registry.registerResourceSet(set('existing')));
  for (const [draft, expected] of [
    [view('Bound'), 'INVALID_DEFINITION'],
    [{ ...view('Missing'), id: 'Draft' }, 'REFERENCE_NOT_FOUND'],
  ]) {
    throwsCode(() => registry.registerResourceSet(set('draft', { resources: [type('Unpublished'), draft] })), expected);
    assert.deepEqual(registry.list(), before);
  }
  registry.registerResourceSet(set('root', { dependencies: [cleanDependency], actions: [code] }));
  assert.equal(registry.isCode('Action', 'Unpublished'), true);
  assert.deepEqual(source.list(), before);
});

test('forks isolate new sets and preserve the registrations at the time of each fork', () => {
  const base = set('app', { components: [binding('Panel')] });
  const original = createRegistry().registerResourceSet(base);
  const editingBase = original.fork();
  const first = editingBase.fork();
  const second = editingBase.fork();
  assert.equal(new Set([original, editingBase, first, second]).size, 4);
  const draft = version => set('draft', { version, dependencies: [base], resources: [{
    kind: 'View', id: 'NewSettings', name: version, spec: { render: { id: 'root', componentRef: 'Panel' } },
  }] });
  const firstDraft = draft('First');
  assert.equal(first.registerResourceSet(firstDraft).registerResourceSet(firstDraft), first);
  second.registerResourceSet(draft('Second'));

  original.registerResources([type('Later')]);
  throwsCode(() => first.registerResourceSet(draft('Conflict')));
  const registries = [original, editingBase, first, second, first.fork()];
  assert.deepEqual(registries.map(registry => registry.list('View').map(view => view.name)),
    [[], [], ['First'], ['Second'], ['First']]);
  assert.deepEqual(registries.map(registry => registry.list('Type').map(type => type.id)),
    [['Later'], [], [], [], []]);
});

test('discarding a settings preview preserves the production View and both other Action registrations', async t => {
  const text = { type: 'string' };
  const format = t.mock.fn(label => label.toUpperCase());
  const originalSave = t.mock.fn(({ capabilities }) => capabilities.settingsStorage);
  const previewSave = t.mock.fn(() => 'preview only');
  const save = defineCodeAction({ definition: action('saveSettings', { output: { schema: text } }), requires: ['settingsStorage'] });
  const settings = label => ({
    kind: 'View', id: 'SettingsView',
    spec: {
      states: {
        notifications: { kind: 'State', schema: { type: 'boolean' }, initial: true },
        status: { kind: 'Derived', schema: text, variableRef: 'Status' },
      },
      render: { id: 'save', componentRef: 'Button', inputs: { label, enabled: { '@path': '/states/notifications' } } },
    },
  });
  const button = binding('Button');
  button.contract.spec.ports = {
    label: { kind: 'Value', schema: text, required: true },
    enabled: { kind: 'Value', schema: { type: 'boolean' }, required: true },
  };
  const original = settings('Save settings');
  const source = createRegistry({ functions: [{ name: 'formatSettings', inputs: [text], output: text, run: format }] });
  const status = { kind: 'Variable', id: 'Status', spec: { expression: 'formatSettings("ready")' } };
  source.registerResourceSet(set('settings', {
    resources: [original, status], actions: [save.implement(originalSave)], components: [button],
  }));
  const runtime = (registry, settingsStorage) => {
    const instance = createRuntime({ registry, hostCapabilities: { settingsStorage } });
    t.after(() => instance.dispose());
    return instance;
  };
  const viewSource = { ref: 'SettingsView' };
  const request = { actionRef: 'saveSettings' };
  const productionRuntime = runtime(source, 'production');
  const production = await productionRuntime.createView(viewSource);
  production.getState('notifications').write(false);
  const productionBefore = production.getSnapshot();
  const formatCalls = format.mock.callCount();

  const candidate = source.fork();
  const siblingRuntime = runtime(source.fork(), 'sibling');
  assert.equal(candidate.isCode('Component', 'Button'), true);
  assert.equal(candidate.isCode('Action', 'saveSettings'), true);
  assert.throws(() => candidate.replaceResource({ action: { ...save.implement(previewSave), requires: [] } }),
    { code: 'TYPE_CONTRACT_MISMATCH', location: '/requires' });
  candidate.replaceResource({ resource: settings('Save preview') });
  assert.equal(format.mock.callCount(), formatCalls);
  assert.equal(originalSave.mock.callCount(), 0);
  assert.equal(previewSave.mock.callCount(), 0);

  const previewRuntime = runtime(candidate, 'preview');
  assert.equal(previewRuntime.registry, candidate);
  const preview = await previewRuntime.createView(viewSource);
  const label = () => preview.getSnapshot().roots[0].inputs.label;
  assert.equal(label(), 'Save preview');
  assert.equal(preview.getState('notifications').read(), true);
  assert.equal(preview.getState('status').read(), 'READY');
  assert.equal(await preview.invokeAction(request), 'preview');
  assert.equal(originalSave.mock.callCount(), 1);
  preview.getState('notifications').write(false);
  candidate.replaceResource({ action: save.implement(previewSave) });
  candidate.replaceResource({ resource: settings('Save revised preview') });
  assert.equal(label(), 'Save preview');
  await preview.replace(viewSource);
  assert.equal(label(), 'Save revised preview');
  assert.equal(preview.getState('notifications').read(), true);
  assert.equal(await preview.invokeAction(request), 'preview only');
  assert.equal(originalSave.mock.callCount(), 1);

  await previewRuntime.dispose();
  assert.deepEqual(source.get('View', 'SettingsView'), original);
  assert.deepEqual(production.getSnapshot(), productionBefore);
  assert.equal(production.getState('notifications').read(), false);
  assert.equal(await production.invokeAction(request), 'production');
  assert.equal(await productionRuntime.invokeAction(request), 'production');
  assert.equal(await siblingRuntime.invokeAction(request), 'sibling');
  assert.equal(previewSave.mock.callCount(), 1);
});

test('the declaration boundary requires branded dependencies and rejects wrappers with invalid implementations', () => {
  const valid = set('valid');
  throwsCode(() => createRegistry().registerResourceSet({ ...valid }));
  throwsCode(() => set('bad', { dependencies: [{ ...valid }] }));
  throwsCode(() => set('', {}));
  throwsCode(() => set('bad', { version: '' }));
  throwsCode(() => set('bad', { actions: [{ definition: action('f'), implementation() {}, requires: ['host', 'host'] }] }));
  throwsCode(() => set('bad', { components: [{ contract: contract('X'), connectorId: 'test' }] }));
  const first = { id: 'first', dependencies: [] }, second = { id: 'second', dependencies: [first] };
  first.dependencies.push(second);
  assert.throws(() => orderedResourceSets(first), error => error.code === 'INVALID_DEFINITION' && error.message.endsWith('first → second → first'));
});

test('explicit Action replacement keeps existing snapshots on the old function and rejects changes to the contract', async t => {
  const base = action('save', {
    ports: { title: { kind: 'Value', typeRef: 'Label', required: true } }, output: { typeRef: 'Label' },
  });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const save = defineCodeAction({ definition: base, requires: ['storage', 'clock'] });
  const registry = createRegistry().registerResourceSet(set('base', {
    resources: [type('Label')], components: [binding('Leaf')],
    actions: [save.implement(async ({ inputs }) => {
      started.resolve();
      await release.promise;
      return `old ${inputs.title}`;
    })],
  }));
  const hostCapabilities = { clock: {}, storage: {} };
  const a = createRuntime({ registry, hostCapabilities }), b = createRuntime({ registry, hostCapabilities }), c = createRuntime();
  t.after(() => Promise.all([a.dispose(), b.dispose(), c.dispose()]));
  throwsCode(() => c.registry.get('Action', 'save'), 'REFERENCE_NOT_FOUND');
  const source = { render: { id: 'leaf', componentRef: 'Leaf' } };
  const oldView = await a.createView(source);
  const request = { actionRef: 'save', inputs: { title: 'T' } };
  const running = a.invokeAction(request);
  await started.promise;
  const newHandler = ({ inputs }) => `new ${inputs.title}`;
  registry.replaceResource({ action: save.implement(newHandler) });
  release.resolve();
  assert.equal(await running, 'old T');
  assert.equal(await a.invokeAction(request), 'new T');
  for (const [definition, requires, location] of [
    [action('save', { ...base.spec, ports: {} }), ['clock', 'storage'], '/ports/title'],
    [action('save', { ...base.spec, output: { schema: { type: 'number' } } }), ['clock', 'storage'], '/output'],
    [base, ['clock'], '/requires'],
  ]) {
    const candidate = defineCodeAction({ definition, requires }).implement(newHandler);
    assert.throws(() => registry.replaceResource({ action: candidate }), error =>
      error.code === 'TYPE_CONTRACT_MISMATCH' && error.location === location);
    assert.equal(await a.invokeAction(request), 'new T');
  }
  throwsCode(() => registry.replaceResource({ resource: action('save', { steps: [] }) }));
  throwsCode(() => registry.replaceResource({ resource: type('Unknown') }), 'REFERENCE_NOT_FOUND');
  assert.equal(await oldView.invokeAction(request), 'old T');
  assert.equal(await (await b.createView(source)).invokeAction(request), 'new T');
  await oldView.replace(source);
  assert.equal(await oldView.invokeAction(request), 'new T');
});

test('a code Action contract captures its definition and requirements before binding implementations', () => {
  const definition = action('original', { output: { schema: { type: 'number' } } });
  const requires = ['storage'];
  const contract = defineCodeAction({ definition, requires });
  definition.id = 'mutated';
  definition.spec.output.schema.type = 'string';
  requires.push('other');
  const first = contract.implement(() => 1);
  const second = contract.implement(() => 2);
  assert.equal(first.definition.id, 'original');
  assert.equal(second.definition, first.definition);
  assert.equal(Object.isFrozen(first.definition.spec.output.schema), true);
  assert.deepEqual(second.requires, ['storage']);
  assert.notEqual(second.implementation, first.implementation);
  throwsCode(() => contract.implement(null));
});

test('direct registration of an authored Action preserves its required capabilities', async t => {
  const definition = action('load', { output: { schema: { type: 'string' } } });
  const entry = defineCodeAction({ definition, requires: ['storage'] }).implement(({ capabilities }) => capabilities.storage);
  const registry = createRegistry();
  assert.equal(registry.registerAction(entry), registry);
  const withoutStorage = createRuntime({ registry });
  const withStorage = createRuntime({ registry, hostCapabilities: { storage: 'saved' } });
  t.after(() => Promise.all([withoutStorage.dispose(), withStorage.dispose()]));
  await assert.rejects(withoutStorage.invokeAction({ actionRef: 'load' }), {
    code: 'REFERENCE_NOT_FOUND', location: '/capabilities/storage',
  });
  assert.equal(await withStorage.invokeAction({ actionRef: 'load' }), 'saved');
  assert.throws(() => registry.replaceResource({ action: { definition, implementation: () => 'other' } }), {
    code: 'TYPE_CONTRACT_MISMATCH', location: '/requires',
  });
});

test('retained code Component bindings keep their resolved port, event, and slot contracts', () => {
  const schema = { type: 'string' };
  const spec = {
    ports: { value: { kind: 'Value', typeRef: 'Label', required: true } },
    events: { change: { typeRef: 'Label' } },
    slots: { default: {} },
  };
  const original = { contract: contract('Leaf', spec), connectorId: 'test', implementation: {} };
  const registry = new Registry().registerResourceSet(declareSet({
    id: 'base', version: '1', resources: [type('Label', schema)], components: [original],
  }));
  const pinned = registry.fork();
  registry.updateResource({ ...original.contract, name: 'Display label' });
  for (const [change, location] of [
    [{ ...spec, ports: { value: { kind: 'Value', schema: { type: 'integer' }, required: true } } }, '/ports/value'],
    [{ ...spec, events: {} }, '/events/change'],
    [{ ...spec, slots: { default: { required: true } } }, '/slots/default'],
  ]) {
    assert.throws(() => registry.updateResource(contract('Leaf', change)), {
      code: 'TYPE_CONTRACT_MISMATCH', resource: { kind: 'Component', id: 'Leaf' }, location,
    });
  }
  assert.throws(() => registry.updateResource(type('Label', { type: 'integer' })), {
    code: 'TYPE_CONTRACT_MISMATCH', resource: { kind: 'Component', id: 'Leaf' }, location: '/ports/value',
  });
  assert.equal(registry.componentBinding('Leaf').implementation, original.implementation);
  assert.deepEqual(registry.get('Type', 'Label').spec.schema, schema);
  const replacement = { ...original, contract: contract('Leaf', { ...spec, events: {} }), implementation: {} };
  registry.replaceResource({ component: replacement });
  assert.equal(registry.componentBinding('Leaf').implementation, replacement.implementation);
  assert.equal(pinned.componentBinding('Leaf').implementation, original.implementation);
});

test('binding replacement is local to the new Registry and re-registering a dependency keeps the new binding', () => {
  const original = binding('Leaf');
  const base = declareSet({ id: 'base', version: '1', components: [original] });
  const registry = new Registry().registerResourceSet(base);
  const snapshot = registry.fork();
  const newer = binding('Leaf');
  registry.replaceResource({ component: newer });
  const replaced = registry.componentBinding('Leaf');
  registry.registerResourceSet(declareSet({ id: 'root', version: '1', dependencies: [base] }));
  assert.equal(registry.componentBinding('Leaf'), replaced);
  assert.equal(replaced.implementation, newer.implementation);
  assert.equal(snapshot.componentBinding('Leaf').implementation, original.implementation);
});
