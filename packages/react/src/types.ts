import type { ComponentType, ReactNode, Ref } from 'react';
import type { ComponentContract, ComponentInputs, InitialReport, PublicError, ResourceSet, View, ViewApplication, ViewOptions, ViewSource } from '@viewstem/core';
import type { ComponentConnector } from '@viewstem/dom';
import type { RendererDiagnostic } from '@viewstem/core/renderer';

export interface ReactComponentProps<C extends ComponentContract = ComponentContract> {
  readonly inputs: ComponentInputs<C>;
  readonly pending: boolean;
  readonly emit: (event: string, payload: unknown) => Promise<unknown>;
}
export type ReactComponent<C extends ComponentContract = ComponentContract> = ComponentType<ReactComponentProps<C>>;
export interface ViewstemHandle {
  whenRendered(): Promise<void>;
  whenSettled(application: ViewApplication): Promise<InitialReport>;
  retryFailed(): Promise<void>;
}
export interface ViewstemCommonProps {
  readonly pending?: ReactNode;
  readonly renderError?: (error: PublicError) => ReactNode;
  readonly onReady?: (view: View) => void;
  readonly onError?: (diagnostic: RendererDiagnostic) => void;
  readonly ref?: Ref<ViewstemHandle>;
  readonly connectors?: readonly ComponentConnector[];
}
export interface ViewstemSourceProps extends ViewstemCommonProps {
  readonly source: ViewSource;
  readonly inputs?: ViewOptions['inputs'];
  readonly url?: ViewOptions['url'];
  readonly resourceSets?: readonly ResourceSet[];
  readonly view?: never;
}
export interface ViewstemAttachedProps extends ViewstemCommonProps {
  readonly view: View;
  readonly source?: never;
  readonly inputs?: never;
  readonly url?: never;
  readonly resourceSets?: never;
}
export type ViewstemViewProps = ViewstemSourceProps | ViewstemAttachedProps;
