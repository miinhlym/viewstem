import { createRegistry, defineCodeAction, defineResourceSet } from '@viewstem/core';

const requiredText = { kind: 'Value', required: true, schema: { type: 'string' } };

function settingsView(label, revision) {
  return {
    kind: 'View',
    id: 'SettingsView',
    spec: {
      ports: { account: requiredText },
      render: {
        id: 'save',
        componentRef: 'SaveButton',
        inputs: { label },
        on: {
          click: {
            actionRef: 'saveSettings',
            inputs: { account: { '@path': '/ports/account' }, revision },
          },
        },
      },
    },
  };
}

export function createSettingsRegistryPreviewFixture() {
  const result = { previewCalls: 0, productionCalls: 0, saved: [] };
  const selectedAccount = 'demo-account';
  const previewStorage = {
    save(settings) { result.saved.push(settings); },
  };
  const saveSettings = defineCodeAction({
    definition: {
      kind: 'Action', id: 'saveSettings',
      spec: { ports: { account: requiredText, revision: requiredText } },
    },
    requires: ['settingsStorage'],
  });
  const previewSaveSettings = saveSettings.implement(({ capabilities, inputs }) => {
    result.previewCalls++;
    capabilities.settingsStorage.save({ account: inputs.account, revision: inputs.revision });
  });
  const appRegistry = createRegistry().registerResourceSet(defineResourceSet({
    id: 'settings', version: '1',
    resources: [settingsView('Save settings', 'production')],
    actions: [saveSettings.implement(() => { result.productionCalls++; })],
    components: [{
      contract: {
        kind: 'Component', id: 'SaveButton',
        spec: { ports: { label: requiredText }, events: { click: { schema: true } } },
      },
      connectorId: 'docs-fixture',
      implementation: {},
    }],
  }));
  return {
    appRegistry, selectedAccount, previewStorage, previewSaveSettings, result,
    editedSettingsView: settingsView('Save preview', 'draft'),
    revisedSettingsView: settingsView('Save revised preview', 'revised'),
  };
}
