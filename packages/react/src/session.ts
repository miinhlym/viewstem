import { createRuntime, type InitialReport, type PublicError, type Runtime, type View, type ViewApplication, type ViewOptions } from '@viewstem/core';
import { createDiagnostic, type RenderAttachment, type RendererDiagnostic } from '@viewstem/core/renderer';
import { createRenderer, type BrowserRenderer } from '@viewstem/dom';
import type { ViewstemHandle, ViewstemViewProps } from './types.js';
import { cancelled, deferred, invalid, validateParent } from './errors.js';
import { PortalStore } from './portal-store.js';
import { createReactConnector, REACT_CONNECTOR_ID } from './connector.js';
import { hasCreationOptions } from './settings.js';

export type SessionPhase = { readonly status: 'pending' | 'ready' | 'closed' } | { readonly status: 'error'; readonly error: PublicError };
// Observers cannot take ownership of preparation or cleanup, even when async.
function notify<T>(listener: ((value: T) => void) | undefined, value: T) {
  if (!listener) return;
  try { void Promise.resolve(listener(value)).catch(() => {}); } catch {}
}

let nextSession = 0;
export class Session implements ViewstemHandle {
  readonly key = ++nextSession;
  readonly store = new PortalStore((cause, nodeId) => this.report(createDiagnostic('dispose', cause, { nodeId })));
  open = true;
  latest: ViewstemViewProps;
  private runtime: Runtime | undefined;
  private renderer: BrowserRenderer | undefined;
  private attachment: RenderAttachment | undefined;
  private view: View | undefined;
  private retry: ((id: string) => Promise<void>) | undefined;
  private controller = new AbortController();
  private ready = deferred<RenderAttachment>();
  private firstCommit = deferred<void>();
  private committed = false;
  private cleanup: Promise<void> | undefined;
  private preparation: Promise<void> | undefined;
  private stopped: Promise<void> | undefined;
  private released: Promise<void> | undefined;
  private lastDisposalListener: ViewstemViewProps['onError'];
  constructor(readonly settings: ViewstemViewProps, readonly phase: (phase: SessionPhase) => void) { this.latest = settings; }
  report = (diagnostic: RendererDiagnostic) => {
    const listener = this.open ? this.latest.onError : this.lastDisposalListener;
    if (!this.open && diagnostic.phase !== 'dispose') return;
    notify(listener, diagnostic);
  };
  async start(target: HTMLDivElement) {
    if (!this.open) return;
    this.preparation = this.prepare(target);
    await this.preparation;
  }
  private async prepare(target: HTMLDivElement) {
    try {
      const props = this.settings;
      const owns = props.source !== undefined;
      if (owns === (props.view !== undefined) || (!owns && hasCreationOptions(props))) {
        throw invalid('ViewstemView requires either source settings or a borrowed view.');
      }
      if (props.resourceSets !== undefined && !Array.isArray(props.resourceSets)) throw invalid('resourceSets must be an array.');
      if (props.connectors !== undefined && !Array.isArray(props.connectors)) throw invalid('connectors must be an array.');
      validateParent(target.parentElement);
      this.runtime = createRuntime();
      if (owns) for (const set of props.resourceSets ?? []) this.runtime.registry.registerResourceSet(set);
      this.renderer = createRenderer({
        runtime: this.runtime,
        connectors: [createReactConnector(this.store), ...(props.connectors ?? [])],
        onError: this.report,
        onDisposal: this.report,
        onViewClosed: () => { void this.close().catch(() => {}); },
      });
      if (owns) {
        const options: ViewOptions = { signal: this.controller.signal,
          ...(props.inputs === undefined ? {} : { inputs: props.inputs }), ...(props.url === undefined ? {} : { url: props.url }) };
        this.view = await this.runtime.createView(props.source!, options);
      } else this.view = props.view;
      if (!this.open) { if (owns) await this.view?.dispose(); return; }
      if (!this.view) throw invalid('ViewstemView requires a view.');
      this.attachment = this.renderer.attach(this.view, target, {
        registerRetry: retry => { this.retry = retry; },
      });
      this.ready.resolve(this.attachment);
      this.phase({ status: 'ready' });
      if (this.open) notify(this.latest.onReady, this.view);
    } catch (cause) {
      if (!this.open) return;
      const diagnostic = createDiagnostic('prepare', cause);
      this.ready.reject(diagnostic.error);
      if (diagnostic.error.code === 'CANCELLED') { void this.close().catch(() => {}); return; }
      this.phase({ status: 'error', error: diagnostic.error });
      this.report(diagnostic);
      // Preserve the preparation error while releasing partially created resources.
      await this.release();
    }
  }
  private async connection() {
    if (!this.open) throw cancelled();
    const attachment = await this.ready.promise;
    if (!this.open) throw cancelled();
    return attachment;
  }
  markReadyCommit() {
    this.committed = true;
    this.firstCommit.resolve();
  }
  async whenRendered(): Promise<void> {
    // Register against the current application before a same-turn setInputs().
    const attachment = this.attachment ?? await this.connection();
    if (!this.open) throw cancelled();
    if (this.committed) return attachment.whenRendered();
    const generation = this.view!.getSnapshot().generation;
    await this.firstCommit.promise;
    if (!this.open || this.view!.getSnapshot().generation !== generation) throw cancelled();
    // A same-generation update can replace the projection while pending is visible.
    await attachment.whenRendered();
  }
  async whenSettled(application: ViewApplication): Promise<InitialReport> {
    const attachment = await this.connection();
    // Core caches the first success. Do not let it cache an application superseded
    // while React is still showing this connection's preparation UI.
    if (!this.committed) await this.firstCommit.promise;
    if (!this.open) throw cancelled();
    return attachment.whenSettled(application);
  }
  async retryFailed(): Promise<void> {
    if (!this.attachment) await this.connection();
    if (!this.open) throw cancelled();
    if (this.retry) await this.retry(REACT_CONNECTOR_ID);
  }
  private stopDisplay(): Promise<void> {
    // detach() revokes events from every connector before React cleanup can
    // call a saved emit. Keep portal boundaries alive until cleanup commits.
    // The renderer reports individual detach failures through onDisposal.
    return this.stopped ??= Promise.allSettled([this.attachment?.detach(), this.store.close()]).then(([, portals]) => {
      if (portals.status === 'rejected') this.report(createDiagnostic('dispose', portals.reason));
    });
  }
  private release(): Promise<void> {
    return this.released ??= this.releaseResources();
  }
  private async releaseResources() {
    await this.stopDisplay();
    const cleanup = [this.renderer?.dispose()];
    if (this.settings.source !== undefined) cleanup.push(this.view?.dispose());
    const [, ownedResult] = await Promise.allSettled(cleanup);
    if (ownedResult?.status === 'rejected') this.report(createDiagnostic('dispose', ownedResult.reason));
    if (this.runtime) {
      const runtime = this.runtime;
      this.runtime = undefined;
      try { await runtime.dispose(); } catch (cause) { this.report(createDiagnostic('dispose', cause)); }
    }
  }
  close(): Promise<void> {
    if (this.cleanup) return this.cleanup;
    this.lastDisposalListener = this.latest.onError;
    this.open = false;
    void this.stopDisplay();
    this.controller.abort();
    this.ready.reject(cancelled());
    this.firstCommit.reject(cancelled());
    this.retry = undefined;
    this.phase({ status: 'closed' });
    this.cleanup = Promise.resolve().then(async () => {
      await this.preparation;
      await this.release();
      this.lastDisposalListener = undefined;
    });
    return this.cleanup;
  }
}
