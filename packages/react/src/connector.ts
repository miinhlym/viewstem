import type { ComponentBinding, ComponentContract } from '@viewstem/core';
import type { ComponentConnector } from '@viewstem/dom';
import type { ComponentType } from 'react';
import type { ReactComponent, ReactComponentProps } from './types.js';
import { invalid } from './errors.js';
import { PortalInstance, PortalStore, type ReactImplementation } from './portal-store.js';

export const REACT_CONNECTOR_ID = 'react';
const implementations = new WeakSet<object>();
export function reactComponent<const C extends ComponentContract>(contract: C, component: ComponentType<ReactComponentProps<NoInfer<C>>>): ComponentBinding {
  if (typeof component !== 'function') throw invalid('Pass a React function or class component. Wrap memo and lazy components in a function.');
  const implementation: ReactImplementation = { component: component as unknown as ReactComponent };
  implementations.add(implementation);
  return { contract, connectorId: REACT_CONNECTOR_ID, implementation };
}
export function createReactConnector(store: PortalStore): ComponentConnector {
  return {
    id: REACT_CONNECTOR_ID,
    retainFailure: true,
    accepts: value => typeof value === 'object' && value !== null && implementations.has(value),
    mount(value, context) {
      if (!context.contract) throw invalid('The renderer must provide the registered component contract.');
      const instance = new PortalInstance(store, value as ReactImplementation, context, context.contract);
      return {
        update: node => instance.update(node),
        setPending: pending => instance.setPending(pending),
        updatePending: () => instance.update(instance.node),
        whenRendered: signal => instance.whenRendered(signal),
        dispose: () => instance.dispose(),
      };
    },
  };
}
