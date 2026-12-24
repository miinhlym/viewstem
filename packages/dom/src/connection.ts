import type { ComponentBinding, NodeSnapshot, PublicError, View } from '@viewstem/core';
import { createDiagnostic, createRenderError, equalComponentInputs, subscribeRenderProjection, type RenderEmission, type RenderProjection } from '@viewstem/core/renderer';
import type { ComponentConnector, MountedComponent } from './connector.js';
import type { BrowserDisplayOptions, MountedDisplayFallback } from './renderer.js';

type OnError = (cause: unknown, nodeId?: string) => void;
type Host = { readonly isOpen: () => boolean; readonly emit: RenderEmission; readonly reportDisposal: OnError; readonly collectDisposals?: boolean };
type Branch = { parent: HTMLElement; before: Node | null; nodes: Map<string, MountedNode>; isOpen: () => boolean };
type Slot = { branch: Branch };
type Fallback = { start: Comment; handle: MountedDisplayFallback | undefined; status: NodeSnapshot['status']; errorKey: string };
type Failure = { error: PublicError; inputs: NodeSnapshot['inputs']; observedInputs: NodeSnapshot['inputs']; status: NodeSnapshot['status']; retained: boolean };
type MountedNode = {
  key: string;
  snapshot: NodeSnapshot;
  start: Comment;
  end: Comment;
  lifetime: AbortController;
  handle: MountedComponent | undefined;
  binding: ComponentBinding | undefined;
  branch: Branch;
  children: Branch;
  slots: Map<string, Slot>;
  retiredSlots: Set<Branch>;
  acceptingSlots: boolean;
  pending: boolean;
  hasRenderedReady: boolean;
  fallback: Fallback | undefined;
  failure: Failure | undefined;
  lastReadyInputs: NodeSnapshot['inputs'] | undefined;
  pendingProjection: Pick<RenderProjection, 'generation' | 'sequence'> | undefined;
  tokens: Set<() => void>;
};
type Work = {
  projection: RenderProjection;
  controller: AbortController;
  failures: { cause: unknown; nodeId?: string }[];
  done: Promise<void>;
  phase: 'render' | 'collect' | 'diagnose' | 'done';
};
type Retry = { generation: number; targets: Map<MountedNode, Failure>; requests: Map<string, Promise<void>>; done: Promise<void> };

const cancelled = () => Object.freeze({ code: 'CANCELLED', message: 'CANCELLED' });
const branch = (parent: HTMLElement, before: Node | null, isOpen: () => boolean): Branch =>
  ({ parent, before, nodes: new Map(), isOpen });

// Keep the render failure for recovery, but surface any current input error first.
function displayError(snapshot: NodeSnapshot, renderError: PublicError | null) {
  return snapshot.status === 'error' ? snapshot.error : renderError;
}

function untilAborted(value: void | Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(cancelled());
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function clearRange(start: Comment, end: Comment) {
  let cursor = start.nextSibling;
  while (cursor && cursor !== end) {
    const next = cursor.nextSibling;
    cursor.parentNode?.removeChild(cursor);
    cursor = next;
  }
}

function moveRange(parent: HTMLElement, start: Comment, end: Comment, before: Node | null) {
  if (end.nextSibling === before) return;
  const active = parent.ownerDocument.activeElement;
  let wasFocused = false;
  const movable = parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
  const move = parent.isConnected && typeof movable.moveBefore === 'function' ? movable.moveBefore.bind(parent) : undefined;
  const field = !move && (active?.localName === 'input' || active?.localName === 'textarea') ? active as HTMLInputElement | HTMLTextAreaElement : undefined;
  const selection = field && { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  let cursor: Node | null = start;
  while (cursor) {
    const next: Node | null = cursor.nextSibling;
    if (move) move(cursor, before);
    else {
      wasFocused ||= active !== null && cursor.contains(active);
      parent.insertBefore(cursor, before);
    }
    if (cursor === end) break;
    cursor = next;
  }
  const elementType = parent.ownerDocument.defaultView?.HTMLElement;
  if (wasFocused && elementType && active instanceof elementType && active.isConnected
    && parent.ownerDocument.activeElement === parent.ownerDocument.body) {
    active.focus({ preventScroll: true });
    if (selection && selection.start !== null && selection.end !== null) field?.setSelectionRange(selection.start, selection.end, selection.direction ?? undefined);
  }
}

class BrowserConnection {
  readonly #root: Branch;
  readonly #stop: () => void;
  #work: Work | undefined;
  #closed = false;
  #cleanup: Promise<void> | undefined;
  readonly #dirtySlots = new Map<MountedNode, Set<string>>();
  readonly #failed = new Set<MountedNode>();
  readonly #pendingFailures = new Map<MountedNode, Failure>();
  #openTokens = 0;
  #resumeCollection: (() => void) | undefined;
  readonly #retired = new WeakMap<Branch, Promise<void>>();
  #retry: Retry | undefined;

  constructor(view: View, target: HTMLElement, readonly connectors: ReadonlyMap<string, ComponentConnector>,
    readonly options: BrowserDisplayOptions, readonly host: Host, readonly onError: OnError) {
    this.#root = branch(target, null, () => !this.#closed && this.host.isOpen());
    this.#stop = subscribeRenderProjection(view, projection => this.#schedule(projection));
    try { options.registerRetry?.(connectorId => this.#retryFailed(connectorId)); }
    catch (cause) {
      this.#closed = true;
      this.#stop();
      this.#work?.controller.abort();
      throw cause;
    }
  }

  #schedule(projection: RenderProjection, mode: 'projection' | 'collect' | 'retry' = 'projection', retry?: Retry) {
    if (!this.#root.isOpen()) return;
    const previous = this.#work;
    // Slot collection and retry are work within the same projection. The next
    // projection must still abort signals handed to earlier connector updates.
    const controller = mode === 'projection' ? new AbortController() : previous!.controller;
    const failures: Work['failures'] = [];
    const work: Work = { projection, controller, failures, phase: 'render', done: Promise.resolve().then(async () => {
      await previous?.done;
      if (!this.#current(work)) return;
      try {
        if (mode === 'projection') await this.#reconcile(this.#root, projection.snapshot.roots, work);
        else if (retry && retry.generation === projection.generation) {
          // Consume only this work's requests, after it has become current.
          // A superseding projection never inherits permission to retry.
          const targets = [...retry.targets];
          retry.targets.clear();
          await Promise.all(targets.map(([node, failure]) => {
            if (node.failure !== failure || !this.#live(node) || node.snapshot.status !== 'ready'
              || !this.#ancestorsReady(node)) return;
            // A connector can have queued a portal without committing it yet.
            // Revoke that attempt synchronously when its application is replaced.
            const revoke = () => {
              if (this.#work?.projection.generation === retry.generation || !this.#live(node)) return;
              this.#pendingFailures.set(node, failure);
              this.#cancelNode(node);
            };
            controller.signal.addEventListener('abort', revoke, { once: true });
            return this.#renderNode(node, work, failure).finally(() => controller.signal.removeEventListener('abort', revoke));
          }));
        }
        work.phase = 'collect';
        await this.#collect(work);
      }
      catch (cause) { this.#fail(work, cause); }
      work.phase = 'diagnose';
      for (const { cause, nodeId } of failures) {
        if (!this.#current(work)) break;
        this.onError(cause, nodeId);
      }
      for (const node of this.#failed) {
        if (!this.#current(work)) break;
        const failure = node.failure;
        if (!failure || !this.#live(node)) continue;
        work.failures.push({ cause: displayError(node.snapshot, failure.error), nodeId: node.snapshot.id });
      }
      work.phase = 'done';
      if (this.#current(work) && (this.#openTokens || this.#dirtySlots.size || this.#pendingFailures.size)) this.#schedule(projection, 'collect');
    }) };
    this.#work = work;
    if (mode === 'projection') previous?.controller.abort();
  }

  #owns(node: MountedNode) {
    return node.branch.isOpen() && node.branch.nodes.get(node.key) === node;
  }

  #live(node: MountedNode) {
    return this.#owns(node) && !node.lifetime.signal.aborted;
  }

  #requestCollect() {
    const work = this.#work;
    if (!work || !this.#root.isOpen()) return;
    if (work.phase === 'done') this.#schedule(work.projection, 'collect');
  }

  #beginRender(node: MountedNode) {
    if (!this.#live(node)) return () => {};
    const end = () => {
      if (!node.tokens.delete(end)) return;
      if (--this.#openTokens === 0) this.#resumeCollection?.();
    };
    node.tokens.add(end);
    this.#openTokens++;
    this.#requestCollect();
    return end;
  }

  #reportFailure(node: MountedNode, cause: unknown) {
    if (!this.#live(node) || node.failure || this.#pendingFailures.has(node)) return;
    const connector = node.binding && this.connectors.get(node.binding.connectorId);
    const failure: Failure = { error: createDiagnostic('render', cause).error,
      inputs: node.lastReadyInputs ?? node.snapshot.inputs, observedInputs: node.snapshot.inputs,
      status: node.snapshot.status, retained: !!connector?.retainFailure };
    this.#pendingFailures.set(node, failure);
    // Reconciliation may still be waiting for this connector or one of its slots.
    // Keep the failed range for fallback, but stop its work before collection.
    this.#cancelNode(node);
    // Delivery belongs to the observed occurrence, even if the next input
    // recovers before collection. Only the active display error is retained.
    this.onError(failure.error, node.snapshot.id);
    this.#resumeCollection?.();
    this.#requestCollect();
  }

  async #collect(work: Work) {
    while (this.#current(work)) {
      // Retire detached subtrees before waiting: their connector tokens cannot commit again.
      for (const node of this.#dirtySlots.keys()) await this.#clearRetiredSlots(node);
      if (!this.#current(work)) return;
      for (const node of this.#pendingFailures.keys()) {
        if (!this.#owns(node)) {
          this.#pendingFailures.delete(node);
          continue;
        }
        await this.#renderNode(node, work);
        if (!this.#current(work)) return;
      }
      // A failed parent may own the only way to cancel a child's open token.
      // Wake on failure as well as completion, then drain failures before waiting again.
      if (this.#openTokens) {
        const { signal } = work.controller;
        await new Promise<void>(resolve => {
          const resume = () => {
            signal.removeEventListener('abort', resume);
            resolve();
          };
          this.#resumeCollection = resume;
          signal.addEventListener('abort', resume, { once: true });
        });
        this.#resumeCollection = undefined;
        continue;
      }
      const dirty = [...this.#dirtySlots];
      this.#dirtySlots.clear();
      for (const [node, names] of dirty) {
        await this.#clearRetiredSlots(node);
        if (!this.#canRender(node, work) || node.snapshot.status !== 'ready' || node.failure
          || !this.#ancestorsReady(node)) continue;
        await Promise.all([...names].map(name => {
          const slot = node.slots.get(name);
          return slot && this.#reconcile(slot.branch, node.snapshot.slots[name] ?? [], work);
        }));
        if (!this.#canRender(node, work) || this.#dirtySlots.has(node)) continue;
        try { node.handle?.afterChildren?.(node.snapshot); }
        catch (cause) { this.#reportFailure(node, cause); }
      }
      if (!this.#openTokens && !this.#dirtySlots.size && !this.#pendingFailures.size) return;
    }
  }

  #retryFailed(connectorId: string): Promise<void> {
    if (!this.#root.isOpen() || !this.#work) return Promise.reject(cancelled());
    const generation = this.#work.projection.generation;
    let retry = this.#retry?.generation === generation ? this.#retry : undefined;
    const active = retry?.requests.get(connectorId);
    const eligible = (node: MountedNode) => node.failure?.retained && node.binding?.connectorId === connectorId
      && this.#live(node) && node.snapshot.status === 'ready' && this.#ancestorsReady(node);
    const targets = [...this.#failed].filter(eligible);
    if (!targets.length) return active ?? Promise.resolve();
    if (!retry) {
      retry = { generation, targets: new Map(), requests: new Map(), done: Promise.resolve() };
      const batch = retry;
      retry.done = Promise.resolve().then(() => this.#runRetry(batch));
      this.#retry = retry;
    }
    // Coalesce the same occurrence, but allow an explicit request for a new
    // failure while a sibling connector in this display is still rendering.
    for (const node of targets) {
      retry.targets.set(node, node.failure!);
    }
    if (active) return active;
    const request = retry.done.then(() => {});
    retry.requests.set(connectorId, request);
    return request;
  }

  async #runRetry(retry: Retry) {
    const { generation } = retry;
    let failure: { cause: unknown } | undefined;
    try {
      while (true) {
        failure = undefined;
        const observed = this.#work!;
        try { await this.whenRendered(generation, observed.projection.sequence); }
        catch (cause) {
          if (!this.#root.isOpen() || this.#work?.projection.generation !== generation) throw cancelled();
          failure = { cause };
        }
        if (!this.#root.isOpen() || this.#work?.projection.generation !== generation) throw cancelled();
        // A State write can queue a full projection in the same generation while
        // the wait resumes. Never replace that work with a targeted retry.
        if (this.#work !== observed) continue;
        if (!retry.targets.size) break;
        this.#schedule(observed.projection, 'retry', retry);
        // The next wait also collects requests that join while this attempt is rendering.
      }
      // Empty requests return before a batch starts. A newer projection may
      // have retried every target itself, but its display failure still counts.
      if (failure) throw failure.cause;
    } finally {
      if (this.#retry === retry) this.#retry = undefined;
    }
  }

  #ancestorsReady(node: MountedNode) {
    const visit = (owner: Branch, ready: boolean): boolean | undefined => {
      for (const current of owner.nodes.values()) {
        if (current === node) return ready;
        const next = ready && current.snapshot.status === 'ready' && !current.failure;
        const result = visit(current.children, next);
        if (result !== undefined) return result;
        for (const slot of current.slots.values()) {
          const found = visit(slot.branch, next);
          if (found !== undefined) return found;
        }
      }
      return undefined;
    };
    return visit(this.#root, true) === true;
  }

  #current(work: Work) {
    return this.#root.isOpen() && this.#work === work && !work.controller.signal.aborted;
  }

  #canRender(node: MountedNode, work: Work) {
    return this.#current(work) && this.#live(node);
  }

  #fail(work: Work, cause: unknown, nodeId?: string) {
    if (!this.#current(work)) return;
    work.failures.push({ cause: createDiagnostic('render', cause).error, ...(nodeId === undefined ? {} : { nodeId }) });
  }

  async whenRendered(generation: number, sequence: number) {
    while (this.#root.isOpen()) {
      const work = this.#work;
      if (!work || work.projection.generation !== generation || work.projection.sequence < sequence) break;
      await work.done;
      if (!this.#current(work)) continue;
      if (work.failures.length) throw work.failures[0]!.cause;
      return;
    }
    throw cancelled();
  }

  dispose() {
    if (this.#cleanup) return this.#cleanup;
    this.#closed = true;
    this.#stop();
    this.#work?.controller.abort();
    this.#cleanup = Promise.resolve(this.#work?.done).then(() => this.#clear(this.#root,
      this.host.collectDisposals ? this.host.reportDisposal : undefined));
    return this.#cleanup;
  }

  #createNode(key: string, item: NodeSnapshot, owner: Branch, binding: ComponentBinding | undefined,
    range?: Pick<MountedNode, 'start' | 'end'>): MountedNode {
    const { parent } = owner;
    const start = range?.start ?? parent.ownerDocument.createComment('viewstem');
    const end = range?.end ?? parent.ownerDocument.createComment('/viewstem');
    if (!range) {
      parent.insertBefore(start, owner.before);
      parent.insertBefore(end, owner.before);
    }
    const lifetime = new AbortController();
    return { key, snapshot: item, start, end, lifetime, binding, handle: undefined, branch: owner, fallback: undefined,
      children: branch(parent, end, () => owner.isOpen() && !lifetime.signal.aborted), slots: new Map(),
      acceptingSlots: false, retiredSlots: new Set(), pending: false, hasRenderedReady: false,
      failure: undefined, lastReadyInputs: undefined, pendingProjection: undefined, tokens: new Set() };
  }

  async #reconcile(owner: Branch, snapshots: readonly NodeSnapshot[], work: Work) {
    const byAddress = new Map(snapshots.flatMap((node, index) => node.address !== undefined || this.options.fallback
      ? [[node.address ?? `placeholder:${node.id}:${index}`, node] as const] : []));
    for (const [key, node] of owner.nodes) {
      const next = byAddress.get(key);
      const binding = next?.componentRef ? work.projection.componentBinding(next.componentRef) : undefined;
      if (next && next.generation === node.snapshot.generation && binding === node.binding) continue;
      owner.nodes.delete(key);
      await this.#remove(node, this.host.reportDisposal);
    }
    if (!this.#current(work) || !owner.isOpen()) return;
    let before = owner.before;
    const mounted: MountedNode[] = [];
    for (const [key, snapshot] of [...byAddress].reverse()) {
      let node = owner.nodes.get(key);
      if (!node) {
        node = this.#createNode(key, snapshot, owner, snapshot.componentRef ? work.projection.componentBinding(snapshot.componentRef) : undefined);
        owner.nodes.set(key, node);
      }
      node.snapshot = snapshot;
      moveRange(owner.parent, node.start, node.end, before);
      before = node.start;
      mounted.push(node);
    }
    await Promise.all(mounted.reverse().map(node => this.#renderNode(node, work)));
  }

  #provideSlot(node: MountedNode, name: string, host: HTMLElement, before?: Node | null) {
    if (node.lifetime.signal.aborted || !node.branch.isOpen()) return () => {};
    const type = host?.ownerDocument?.defaultView?.HTMLElement;
    if (!Object.hasOwn(node.binding?.contract.spec.slots ?? {}, name) || !type || !(host instanceof type) || host.ownerDocument !== node.start.ownerDocument
      || (before && before.parentNode !== host)) {
      throw new TypeError(`Invalid Viewstem slot: ${name}`);
    }
    const invalidate = () => {
      let dirty = this.#dirtySlots.get(node);
      if (!dirty) this.#dirtySlots.set(node, dirty = new Set());
      dirty.add(name);
      this.#requestCollect();
    };
    const previous = node.slots.get(name);
    const anchor = host === node.branch.parent ? node.end : before ?? null;
    const sameHost = previous?.branch.parent === host;
    const content: Branch = sameHost ? previous.branch
      : branch(host, anchor, () => node.slots.get(name)?.branch === content && node.children.isOpen());
    const changed = !sameHost || content.before !== anchor;
    content.before = anchor;
    if (previous && !sameHost) { node.retiredSlots.add(previous.branch); this.#cancelBranch(previous.branch); }
    const slot: Slot = { branch: content };
    node.slots.set(name, slot);
    if (changed) invalidate();
    return () => {
      if (node.slots.get(name) !== slot) return;
      node.slots.delete(name);
      node.retiredSlots.add(slot.branch);
      this.#cancelBranch(slot.branch);
      invalidate();
    };
  }

  #invalidate(node: MountedNode) {
    if (!node.acceptingSlots && !node.lifetime.signal.aborted && node.branch.isOpen() && this.#work) this.#schedule(this.#work.projection);
  }

  async #clearRetiredSlots(node: MountedNode) {
    for (const old of node.retiredSlots) {
      node.retiredSlots.delete(old);
      await this.#clearRetired(old);
    }
  }

  #cancelBranch(owner: Branch) {
    for (const node of owner.nodes.values()) this.#cancelNode(node);
  }

  #cancelNode(node: MountedNode) {
    node.lifetime.abort();
    for (const end of node.tokens) end();
    this.#cancelBranch(node.children);
    for (const slot of node.slots.values()) this.#cancelBranch(slot.branch);
    for (const old of node.retiredSlots) this.#cancelBranch(old);
  }

  #clearRetired(owner: Branch) {
    let cleanup = this.#retired.get(owner);
    if (!cleanup) {
      cleanup = Promise.resolve().then(() => this.#clear(owner, this.host.reportDisposal));
      this.#retired.set(owner, cleanup);
    }
    return cleanup;
  }

  async #fallback(node: MountedNode, error: PublicError | null, work: Work) {
    const render = this.options.fallback;
    if (!render) return;
    const parent = node.branch.parent;
    error = displayError(node.snapshot, error);
    const context = { parent, anchor: node.end, node: node.snapshot, error };
    const { status } = node.snapshot;
    const errorKey = JSON.stringify(error);
    const previous = node.fallback;
    if (previous?.handle && !previous.handle.update && (previous.status !== status || previous.errorKey !== errorKey)) {
      await this.#removeFallback(node, previous);
      if (!this.#canRender(node, work)) return;
    }
    if (!node.fallback) {
      const start = parent.ownerDocument.createComment('viewstem fallback');
      parent.insertBefore(start, node.end);
      node.fallback = { start, handle: undefined, status, errorKey };
    }
    const fallback = node.fallback;
    fallback.status = status;
    fallback.errorKey = errorKey;
    if (fallback.handle?.update) fallback.handle.update(context);
    else if (!fallback.handle) {
      clearRange(fallback.start, node.end);
      // Removing fallback DOM can close the display from a custom element callback.
      if (!this.#canRender(node, work)) return;
      fallback.handle = render(context) ?? undefined;
    }
    if (!this.#canRender(node, work)) return;
    const signal = AbortSignal.any([work.controller.signal, node.lifetime.signal]);
    if (fallback.handle?.whenRendered) await untilAborted(fallback.handle.whenRendered(), signal);
  }

  async #removeFallback(node: MountedNode, fallback: Fallback) {
    node.fallback = undefined;
    try { await fallback.handle?.dispose(); }
    catch (cause) { this.host.reportDisposal(cause, node.snapshot.id); }
    finally {
      clearRange(fallback.start, node.end);
      fallback.start.remove();
    }
  }

  async #replaceFailedNode(node: MountedNode, failure?: Failure) {
    // Keep the range in place while disposing the previous connector and its slots.
    const { branch: owner, snapshot, key } = node;
    const replacement = this.#createNode(key, snapshot, owner, node.binding, node);
    replacement.lastReadyInputs = node.lastReadyInputs;
    replacement.failure = failure;
    owner.nodes.set(key, replacement);
    if (failure) this.#failed.add(replacement);
    await this.#disposeContents(node, this.host.reportDisposal);
    return replacement;
  }

  async #replaceWithFallback(node: MountedNode, error: PublicError | null, work: Work, failure?: Failure) {
    const { branch: owner, snapshot, key } = node;
    if (!this.options.fallback && !failure) {
      owner.nodes.delete(key);
      await this.#remove(node, this.host.reportDisposal);
      return;
    }
    const replacement = await this.#replaceFailedNode(node, failure);
    if (!this.#canRender(replacement, work)) return;
    try { await this.#fallback(replacement, error, work); }
    catch (cause) { this.#fail(work, cause, snapshot.id); }
  }

  async #renderNode(node: MountedNode, work: Work, retryFailure?: Failure) {
    if (!this.#current(work) || !this.#owns(node)) return;
    const { snapshot, binding } = node;
    const signal = AbortSignal.any([work.controller.signal, node.lifetime.signal]);
    const connector = binding && this.connectors.get(binding.connectorId);
    const waiting = snapshot.status === 'pending';
    try {
      const queuedFailure = this.#pendingFailures.get(node);
      if (queuedFailure) {
        this.#pendingFailures.delete(node);
        const unchanged = queuedFailure.retained
          ? snapshot.status !== 'ready' || !binding || equalComponentInputs(binding.contract, queuedFailure.inputs, snapshot.inputs)
          : queuedFailure.status === snapshot.status && (!binding
            || equalComponentInputs(binding.contract, queuedFailure.observedInputs, snapshot.inputs));
        if (unchanged) {
          await this.#replaceWithFallback(node, queuedFailure.error, work, queuedFailure);
          return;
        }
        // A new input overtook error collection. The old boundary cannot accept updates.
        const replacement = await this.#replaceFailedNode(node);
        if (this.#canRender(replacement, work)) await this.#renderNode(replacement, work);
        return;
      }
      if (node.lifetime.signal.aborted) return;
      if (node.failure) {
        const same = binding && equalComponentInputs(binding.contract, node.failure.inputs, snapshot.inputs);
        if (node.failure.retained && (snapshot.status !== 'ready' || (same && retryFailure !== node.failure))) {
          await this.#fallback(node, node.failure.error, work);
          return;
        }
        this.#failed.delete(node);
        node.failure = undefined;
      }
      if (waiting && node.handle && node.hasRenderedReady) {
        node.acceptingSlots = true;
        try {
          if (!node.pending) {
            node.handle.setPending(true);
            node.pending = true;
            if (!this.#canRender(node, work)) return;
          }
          const { generation, sequence } = work.projection;
          if (node.handle.updatePending && (node.pendingProjection?.generation !== generation
            || node.pendingProjection.sequence !== sequence)) {
            node.pendingProjection = { generation, sequence };
            node.handle.updatePending(signal);
          }
          if (!this.#canRender(node, work)) return;
          if (node.handle.whenRendered) await untilAborted(node.handle.whenRendered(signal), signal);
        } finally { node.acceptingSlots = false; }
        if (this.#canRender(node, work)) await this.#clearRetiredSlots(node);
        return;
      }
      if (snapshot.status === 'error' && !connector?.renderUnready) {
        if (node.handle || node.children.nodes.size) await this.#replaceWithFallback(node, snapshot.error, work);
        else await this.#fallback(node, snapshot.error, work);
        return;
      }
      if (snapshot.status !== 'ready' && !connector?.renderUnready) {
        if (node.handle && !node.pending) node.handle.setPending(true);
        if (!node.handle) await this.#fallback(node, null, work);
        node.pending = true;
        return;
      }
      if (node.fallback) {
        await this.#removeFallback(node, node.fallback);
        if (!this.#canRender(node, work)) return;
      }
      const id = snapshot.componentRef;
      if (!id || !work.projection.isCodeComponent(id)) {
        await this.#reconcile(node.children, snapshot.children, work);
        return;
      }
      node.acceptingSlots = true;
      try {
        if (!node.handle) {
          if (!connector || !binding || !connector.accepts(binding.implementation)) {
            throw createRenderError(true, {
              componentId: id,
              connectorId: connector ? undefined : binding?.connectorId,
              instanceId: snapshot.instanceId,
            });
          }
          if (!this.#canRender(node, work)) return;
          const current = () => node.handle !== undefined && node.children.isOpen()
            && node.snapshot.status === 'ready' && !node.failure && !this.#pendingFailures.has(node)
            && this.#work?.projection.componentBinding(id) === binding;
          if (snapshot.status === 'ready') node.lastReadyInputs = snapshot.inputs;
          node.handle = connector.mount(binding.implementation, {
            node: snapshot, contract: binding.contract, parent: node.branch.parent, anchor: node.end, signal: node.lifetime.signal,
            hostContext: this.options.hostContext, invalidate: () => this.#invalidate(node),
            emit: (event, payload, isAttemptCurrent) => this.host.emit(node.snapshot, event, payload,
              () => current() && (isAttemptCurrent?.() ?? true)),
            beginRender: () => this.#beginRender(node),
            reportFailure: error => this.#reportFailure(node, error),
            projection: () => ({ generation: this.#work!.projection.generation, sequence: this.#work!.projection.sequence }),
            provideSlot: (name, element, before) => this.#provideSlot(node, name, element, before),
          });
        } else {
          if (snapshot.status === 'ready') node.lastReadyInputs = snapshot.inputs;
          node.handle.update(snapshot, signal);
        }
        if (!this.#canRender(node, work)) return;
        if (node.pending !== waiting) {
          node.handle.setPending(waiting);
          node.pending = waiting;
          if (!this.#canRender(node, work)) return;
        }
        node.hasRenderedReady ||= snapshot.status === 'ready';
        if (node.handle.whenRendered) await untilAborted(node.handle.whenRendered(signal), signal);
      } finally { node.acceptingSlots = false; }
      if (!this.#canRender(node, work)) return;
      await this.#clearRetiredSlots(node);
      if (!this.#canRender(node, work)) return;
      this.#dirtySlots.delete(node);
      await Promise.all([...node.slots].map(([name, slot]) => this.#reconcile(slot.branch, snapshot.slots[name] ?? [], work)));
      if (this.#canRender(node, work)) node.handle.afterChildren?.(snapshot);
    } catch (cause) {
      if (!this.#canRender(node, work)) return;
      this.#reportFailure(node, cause);
      const failure = this.#pendingFailures.get(node);
      if (failure) {
        this.#pendingFailures.delete(node);
        await this.#replaceWithFallback(node, failure.error, work, failure);
      }
    }
  }

  async #disposeContents(node: MountedNode, reportDisposal?: OnError) {
    node.lifetime.abort();
    for (const end of node.tokens) end();
    this.#pendingFailures.delete(node);
    this.#failed.delete(node);
    this.#dirtySlots.delete(node);
    const cleanup = [node.children, ...[...node.slots.values()].map(slot => slot.branch), ...node.retiredSlots];
    const results = await Promise.allSettled(cleanup.map(child => this.#retired.get(child) ?? this.#clear(child, reportDisposal)));
    try { await (node.handle ? node.handle.dispose() : node.fallback?.handle?.dispose()); }
    catch (cause) {
      if (!reportDisposal) throw cause;
      reportDisposal(cause, node.snapshot.id);
    }
    finally { clearRange(node.start, node.end); }
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  async #remove(node: MountedNode, reportDisposal?: OnError) {
    try { await this.#disposeContents(node, reportDisposal); }
    finally {
      node.start.remove();
      node.end.remove();
    }
  }

  async #clear(owner: Branch, reportDisposal?: OnError) {
    const nodes = [...owner.nodes.values()];
    owner.nodes.clear();
    const results = await Promise.allSettled(nodes.map(node => this.#remove(node, reportDisposal)));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

export function connectBrowser(view: View, target: HTMLElement, connectors: ReadonlyMap<string, ComponentConnector>,
  options: BrowserDisplayOptions, host: Host, onError: OnError) {
  return new BrowserConnection(view, target, connectors, options, host, onError);
}
