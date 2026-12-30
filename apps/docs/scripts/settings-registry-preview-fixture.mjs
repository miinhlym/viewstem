import { createRegistry, defineCodeAction, defineResourceSet } from '@viewstem/core';

const text = { kind: 'Value', required: true, schema: { type: 'string' } };
const settings = (label, revision) => ({
  kind: 'View', id: 'SettingsView',
  spec: {
    ports: { account: text },
    render: {
      id: 'save', componentRef: 'SaveButton', inputs: { label },
      on: { click: { actionRef: 'saveSettings', inputs: { account: { '@path': '/ports/account' }, revision } } },
    },
  },
});
const save = defineCodeAction({
  definition: { kind: 'Action', id: 'saveSettings', spec: { ports: { account: text, revision: text } } },
  requires: ['settingsStorage'],
});

export const result = { previewCalls: 0, productionCalls: 0, saved: [] };
export const selectedAccount = 'demo-account';
export const previewStorage = { save(settings) { result.saved.push(settings); } };
export const previewSaveSettings = save.implement(({ capabilities, inputs }) => {
  result.previewCalls++;
  capabilities.settingsStorage.save(inputs);
});
export const revisedSettingsView = settings('Save revised preview', 'revised');
export const appRegistry = createRegistry().registerResourceSet(defineResourceSet({
  id: 'settings', version: '1',
  resources: [settings('Save settings', 'production')],
  actions: [save.implement(() => { result.productionCalls++; })],
  components: [{
    contract: {
      kind: 'Component', id: 'SaveButton',
      spec: {
        ports: { label: text },
        events: { click: { schema: { type: 'object', additionalProperties: false } } },
      },
    },
    connectorId: 'docs-fixture', implementation: {},
  }],
}));
