import type { ComponentContract, NodeSnapshot, PublicError } from '@viewstem/core';

export interface ComponentMountContext {
  /** Contract captured by the registered resource set. */
  readonly contract?: ComponentContract;
  readonly parent: HTMLElement;
  readonly anchor: Node;
  readonly node: NodeSnapshot;
  readonly signal: AbortSignal;
  readonly hostContext?: unknown;
  readonly invalidate: () => void;
  readonly emit: (event: string, payload: unknown, isAttemptCurrent?: () => boolean) => Promise<unknown>;
  /** Register later asynchronous commits before making their slot changes. End once committed. */
  readonly beginRender?: () => () => void;
  readonly reportFailure?: (error: PublicError) => void;
  readonly projection?: () => { generation: number; sequence: number };
  readonly provideSlot: (name: string, host: HTMLElement, before?: Node | null) => () => void;
}

export interface MountedComponent {
  update(node: NodeSnapshot, signal: AbortSignal): void;
  setPending(pending: boolean): void;
  /** Refresh capability snapshots while keeping the last ready inputs. */
  updatePending?(signal: AbortSignal): void;
  /** Report completion when the connector updates its own DOM asynchronously. */
  whenRendered?(signal: AbortSignal): void | Promise<void>;
  afterChildren?(node: NodeSnapshot): void;
  dispose(): void | Promise<void>;
}

export interface ComponentConnector {
  readonly id: string;
  readonly renderUnready?: boolean;
  /** Keep a failed node until its ready inputs change or this connection explicitly retries it. */
  readonly retainFailure?: boolean;
  accepts(implementation: unknown): boolean;
  mount(implementation: unknown, context: ComponentMountContext): MountedComponent;
}
