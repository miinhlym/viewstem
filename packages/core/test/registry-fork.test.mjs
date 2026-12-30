import assert from 'node:assert/strict';
import test from 'node:test';
import { createRegistry, createRuntime, defineCodeAction, defineResourceSet } from '@viewstem/core';

const text = { type: 'string' };
const flag = { type: 'boolean' };
const button = {
  contract: {
    kind: 'Component', id: 'Button', spec: { ports: {
      label: { kind: 'Value', schema: text, required: true },
      enabled: { kind: 'Value', schema: flag, required: true },
    } },
  },
  connectorId: 'test',
  implementation: {},
};
const settings = (id, label) => ({
  kind: 'View', id, spec: {
    states: { notifications: { kind: 'State', schema: flag, initial: true } },
    render: { id: 'save', componentRef: 'Button', inputs: {
      label, enabled: { '@path': '/states/notifications' },
    } },
  },
});
const type = id => ({ kind: 'Type', id, spec: { schema: text } });
const hasCode = expected => error => error.code === expected;

test('nested Registry forks validate alternative settings sets against separate copies of the same registrations', () => {
  const base = defineResourceSet({ id: 'app', version: '1', components: [button] });
  const source = createRegistry().registerResourceSet(base);
  const editingBase = source.fork();
  const first = editingBase.fork();
  const second = editingBase.fork();
  assert.equal(new Set([source, editingBase, first, second]).size, 4);

  const draft = (version, label) => defineResourceSet({
    id: 'settings-draft', version, dependencies: [base],
    resources: [settings('NewSettings', label)],
  });
  const firstDraft = draft('1', 'Save first draft');
  assert.equal(first.registerResourceSet(firstDraft).registerResourceSet(firstDraft), first);
  assert.equal(second.registerResourceSet(draft('2', 'Save second draft')), second);
  assert.equal(first.get('View', 'NewSettings').spec.render.inputs.label, 'Save first draft');
  assert.equal(second.get('View', 'NewSettings').spec.render.inputs.label, 'Save second draft');
  for (const registry of [source, editingBase]) {
    assert.throws(() => registry.get('View', 'NewSettings'), hasCode('REFERENCE_NOT_FOUND'));
  }

  const firstBefore = first.list();
  const missing = settings('InvalidSettings', 'Broken');
  missing.spec.render.componentRef = 'UnknownButton';
  const invalidSets = [
    [draft('2', 'Duplicate set'), 'INVALID_DEFINITION'],
    [defineResourceSet({ id: 'duplicate', version: '1', resources: [
      type('Unpublished'), settings('NewSettings', 'Duplicate View'),
    ] }), 'INVALID_DEFINITION'],
    [defineResourceSet({ id: 'missing', version: '1', resources: [
      type('Unpublished'), missing,
    ] }), 'REFERENCE_NOT_FOUND'],
  ];
  for (const [set, errorCode] of invalidSets) {
    assert.throws(() => first.registerResourceSet(set), hasCode(errorCode));
    assert.deepEqual(first.list(), firstBefore);
  }

  source.registerResources([type('AddedToAppLater')]);
  first.registerResources([type('AddedToFirstDraft')]);
  assert.throws(() => source.get('Type', 'AddedToFirstDraft'), hasCode('REFERENCE_NOT_FOUND'));
  for (const registry of [editingBase, first, second]) {
    assert.throws(() => registry.get('Type', 'AddedToAppLater'), hasCode('REFERENCE_NOT_FOUND'));
  }
  assert.ok(first.fork().get('Type', 'AddedToFirstDraft'));
  assert.throws(() => second.get('Type', 'AddedToFirstDraft'), hasCode('REFERENCE_NOT_FOUND'));
});

test('settings preview replacement and disposal leave the open production View and its Action intact', async t => {
  const originalSave = t.mock.fn(({ capabilities }) => capabilities.settingsStorage);
  const previewSave = t.mock.fn(() => 'preview only');
  const format = t.mock.fn(label => label.toUpperCase());
  const saveSettings = defineCodeAction({
    definition: { kind: 'Action', id: 'saveSettings', spec: { output: { schema: text } } },
    requires: ['settingsStorage'],
  });
  const settingsWithStatus = label => {
    const resource = settings('SettingsView', label);
    resource.spec.states.status = { kind: 'Derived', schema: text, variableRef: 'Status' };
    return resource;
  };
  const original = settingsWithStatus('Save settings');
  const source = createRegistry({
    functions: [{ name: 'formatSettings', inputs: [text], output: text, run: format }],
  }).registerResourceSet(defineResourceSet({
    id: 'settings', version: '1', components: [button],
    resources: [original, { kind: 'Variable', id: 'Status', spec: { expression: 'formatSettings("ready")' } }],
    actions: [saveSettings.implement(originalSave)],
  }));
  const productionRuntime = createRuntime({ registry: source, hostCapabilities: { settingsStorage: 'production' } });
  t.after(() => productionRuntime.dispose());
  const viewSource = { ref: 'SettingsView' };
  const production = await productionRuntime.createView(viewSource);
  production.getState('notifications').write(false);
  const productionBefore = production.getSnapshot();
  const formatCalls = format.mock.callCount();

  const candidate = productionRuntime.registry.fork();
  const siblingRuntime = createRuntime({
    registry: productionRuntime.registry.fork(),
    hostCapabilities: { settingsStorage: 'sibling' },
  });
  t.after(() => siblingRuntime.dispose());
  assert.equal(candidate.isCode('Component', 'Button'), true);
  assert.equal(candidate.isCode('Action', 'saveSettings'), true);
  assert.throws(() => candidate.replaceResource({ action: {
    ...saveSettings.implement(previewSave), requires: [],
  } }), { code: 'TYPE_CONTRACT_MISMATCH', location: '/requires' });
  candidate.replaceResource({ resource: settingsWithStatus('Save preview') });
  assert.equal(format.mock.callCount(), formatCalls);
  assert.equal(originalSave.mock.callCount(), 0);
  assert.equal(previewSave.mock.callCount(), 0);

  const previewRuntime = createRuntime({ registry: candidate, hostCapabilities: { settingsStorage: 'preview' } });
  t.after(() => previewRuntime.dispose());
  assert.equal(previewRuntime.registry, candidate);
  const preview = await previewRuntime.createView(viewSource);
  const previewLabel = () => preview.getSnapshot().roots[0].inputs.label;
  assert.equal(previewLabel(), 'Save preview');
  assert.equal(preview.getState('notifications').read(), true);
  assert.equal(preview.getState('status').read(), 'READY');
  assert.equal(await preview.invokeAction({ actionRef: 'saveSettings' }), 'preview');
  assert.equal(originalSave.mock.callCount(), 1);
  preview.getState('notifications').write(false);

  candidate.replaceResource({ action: saveSettings.implement(previewSave) });
  candidate.replaceResource({ resource: settingsWithStatus('Save revised preview') });
  assert.equal(previewLabel(), 'Save preview');
  await preview.replace(viewSource);
  assert.equal(previewLabel(), 'Save revised preview');
  assert.equal(preview.getState('notifications').read(), true);
  assert.equal(await preview.invokeAction({ actionRef: 'saveSettings' }), 'preview only');
  assert.equal(originalSave.mock.callCount(), 1);

  await previewRuntime.dispose();
  assert.deepEqual(source.get('View', 'SettingsView'), original);
  assert.deepEqual(production.getSnapshot(), productionBefore);
  assert.equal(production.getState('notifications').read(), false);
  assert.equal(await production.invokeAction({ actionRef: 'saveSettings' }), 'production');
  assert.equal(await productionRuntime.invokeAction({ actionRef: 'saveSettings' }), 'production');
  assert.equal(await siblingRuntime.invokeAction({ actionRef: 'saveSettings' }), 'sibling');
  assert.equal(previewSave.mock.callCount(), 1);
});
