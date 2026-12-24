import type { ComponentContract, NodeSnapshot, PublicError } from '@viewstem/core';
import { createRenderError, equalComponentInputs } from '@viewstem/core/renderer';
import type { ComponentMountContext } from '@viewstem/dom';
import type { ReactComponent } from './types.js';
import { cancelled, deferred, validateParent } from './errors.js';

export interface ReactImplementation { readonly component: ReactComponent; readonly contract: ComponentContract }
export interface PortalEntry { readonly retiring?: boolean; readonly instance: PortalInstance; readonly version: number; readonly node: NodeSnapshot; readonly pending: boolean }
const empty: readonly PortalEntry[] = Object.freeze([]);
let nextKey = 0;
export class PortalStore {
  constructor(readonly onDisposal?: (cause: unknown, nodeId: string) => void) {}
  private entries: readonly PortalEntry[] = empty;
  private listeners = new Set<() => void>();
  private removals = new Map<PortalInstance, ReturnType<typeof deferred<void>>>();
  closed = false;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.finishRemovals();
    };
  };
  snapshot = () => this.entries;
  serverSnapshot = () => empty;
  private notify() { for (const listener of this.listeners) listener(); }
  publish(instance: PortalInstance) {
    if (this.closed || !instance.alive) return;
    const entry = { instance, version: instance.version, node: instance.node, pending: instance.pending };
    const index = this.entries.findIndex(item => item.instance === instance);
    this.entries = index < 0 ? [...this.entries, entry] : this.entries.map((item, at) => at === index ? entry : item);
    this.notify();
  }
  remove(instance: PortalInstance): Promise<void> {
    const pending = this.removals.get(instance);
    if (pending) return pending.promise;
    if (!this.listeners.size || !this.entries.some(entry => entry.instance === instance)) {
      instance.host.remove();
      this.entries = this.entries.filter(entry => entry.instance !== instance);
      return Promise.resolve();
    }
    // Commit an empty boundary before dropping the portal itself. React can
    // still deliver cleanup errors to that boundary during this commit.
    const done = deferred<void>();
    this.removals.set(instance, done);
    this.entries = this.entries.map(entry => entry.instance === instance ? { ...entry, retiring: true } : entry);
    this.notify();
    return done.promise;
  }
  committed(entries: readonly PortalEntry[]) {
    if (this.removals.size) this.finishRemovals(entries);
  }
  private finishRemovals(entries?: readonly PortalEntry[]) {
    const finished = new Set<PortalInstance>();
    for (const { instance, retiring } of entries ?? this.entries) {
      if (entries && !retiring) continue;
      const done = this.removals.get(instance);
      if (!done) continue;
      this.removals.delete(instance);
      instance.host.remove();
      finished.add(instance);
      done.resolve();
    }
    if (finished.size) {
      this.entries = this.entries.filter(entry => !finished.has(entry.instance));
      this.notify();
    }
  }
  async close() {
    this.closed = true;
    await Promise.all(this.entries.map(entry => entry.instance.dispose()));
  }
}

export class PortalInstance {
  readonly key = ++nextKey;
  readonly host: HTMLDivElement;
  alive = true;
  version = 0;
  node: NodeSnapshot;
  pending = false;
  failure: PublicError | undefined;
  private rendered = deferred<void>();
  private scheduled = false;
  private endRender: (() => void) | undefined;
  private slots = new Map<object, { name: string; host: HTMLDivElement }>();
  private provided = new Map<string, { host: HTMLDivElement; release: () => void }>();
  private attempt = { active: true };
  private projection: { generation: number; sequence: number } | undefined;
  private disposal: Promise<void> | undefined;
  readonly emit = (event: string, payload: unknown): Promise<unknown> => {
    const attempt = this.attempt;
    if (!this.alive || this.pending || !attempt.active || this.failure) return Promise.reject(cancelled());
    const result = this.context.emit(event, payload, () => this.alive && !this.pending && attempt.active && !this.failure);
    void result.catch(() => {});
    return result;
  };
  constructor(readonly store: PortalStore, readonly implementation: ReactImplementation, readonly context: ComponentMountContext) {
    validateParent(context.parent);
    this.host = context.parent.ownerDocument.createElement('div');
    this.host.dataset.viewstemReact = String(this.key);
    context.parent.insertBefore(this.host, context.anchor);
    this.node = context.node;
    this.projection = context.projection?.();
    this.startRender();
    store.publish(this);
  }
  private startRender() { this.endRender ??= this.context.beginRender?.(); }
  update(node: NodeSnapshot) {
    if (!this.alive) return;
    const projection = this.context.projection?.();
    const capabilities = Object.values(this.implementation.contract.spec.ports ?? {}).some(port => port.kind === 'State' || port.kind === 'Query');
    const changed = !equalComponentInputs(this.implementation.contract, this.node.inputs, node.inputs);
    const projected = capabilities && (projection?.generation !== this.projection?.generation || projection?.sequence !== this.projection?.sequence);
    this.projection = projection;
    if (!changed && !projected) { this.node = node; return; }
    this.node = node;
    this.nextVersion();
  }
  setPending(pending: boolean) {
    if (this.pending === pending || !this.alive) return;
    this.pending = pending;
    this.nextVersion();
  }
  private nextVersion() {
    this.startRender();
    this.rendered.reject(cancelled());
    this.rendered = deferred<void>();
    ++this.version;
    this.store.publish(this);
  }
  commit(version: number) { if (this.alive && version === this.version) this.schedule(); }
  register(token: object, name: string, host: HTMLDivElement) {
    if (!this.alive) return () => {};
    this.slots.set(token, { name, host });
    this.startRender();
    this.schedule();
    return () => {
      if (!this.slots.delete(token) || !this.alive) return;
      this.startRender();
      // Revoke the old branch during layout cleanup, before a saved event
      // handler can run. Resolve replacement and duplicate slots at commit.
      const previous = this.provided.get(name);
      if (previous?.host === host) {
        this.provided.delete(name);
        previous.release();
      }
      this.schedule();
    };
  }
  fail(version: number) {
    if (!this.alive || version !== this.version || this.failure) return;
    this.startRender();
    this.attempt.active = false;
    this.failure = createRenderError(false, { componentId: this.node.componentRef, instanceId: this.node.instanceId, connectorId: 'react' });
    this.context.reportFailure?.(this.failure);
    this.rendered.reject(this.failure);
    this.schedule();
  }
  private schedule() {
    if (this.scheduled || !this.alive) return;
    this.scheduled = true;
    const version = this.version;
    const run = () => {
      this.scheduled = false;
      if (!this.alive) return;
      if (version !== this.version) { this.schedule(); return; }
      if (!this.failure) {
        const active = new Map<string, HTMLDivElement>();
        try {
          for (const { name, host } of this.slots.values()) {
            validateParent(host.parentElement);
            if (!Object.hasOwn(this.implementation.contract.spec.slots ?? {}, name) || active.has(name)) throw new Error('Invalid React slot.');
            active.set(name, host);
          }
          for (const [name, provided] of this.provided) {
            if (active.get(name) !== provided.host) { provided.release(); this.provided.delete(name); }
          }
          for (const [name, host] of active) {
            if (!this.provided.has(name)) this.provided.set(name, { host, release: this.context.provideSlot(name, host) });
          }
        } catch { this.fail(version); }
      }
      if (this.failure) {
        for (const provided of this.provided.values()) provided.release();
        this.provided.clear();
        this.rendered.reject(this.failure);
      } else this.rendered.resolve();
      this.endRender?.();
      this.endRender = undefined;
    };
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); run(); };
    channel.port2.postMessage(null);
  }
  whenRendered(signal: AbortSignal): Promise<void> {
    if (!this.alive || signal.aborted) return Promise.reject(cancelled());
    if (this.failure) return Promise.reject(this.failure);
    const pending = this.rendered.promise;
    return new Promise<void>((resolve, reject) => {
      const abort = () => { cleanup(); reject(cancelled()); };
      const cleanup = () => signal.removeEventListener('abort', abort);
      signal.addEventListener('abort', abort, { once: true });
      void pending.then(() => { cleanup(); resolve(); }, cause => { cleanup(); reject(cause); });
    });
  }
  reportDisposal(cause: unknown) {
    this.store.onDisposal?.(cause, this.node.id);
  }
  stop() {
    if (!this.alive) return;
    this.alive = false;
    this.attempt.active = false;
    this.rendered.reject(cancelled());
    for (const provided of this.provided.values()) provided.release();
    this.provided.clear();
    this.slots.clear();
    this.endRender?.();
    this.endRender = undefined;
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.stop();
    return this.disposal = this.store.remove(this);
  }
}
