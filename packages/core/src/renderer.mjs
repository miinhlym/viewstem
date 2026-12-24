import { disposeRendererRuntime, prepareOwnedView, rendererView } from './api.mjs';
export { prepareOwnedView, runtimeOwnsView } from './api.mjs';
import { error, fail, safeError } from './errors.mjs';
import { createDiagnostic, notifyDiagnostic } from './diagnostics.mjs';
import { equal } from './schema.mjs';
import { samePortTarget } from './ports.mjs';
export { createDiagnostic, createPreparationError, createRenderError, notifyDiagnostic } from './diagnostics.mjs';

const targets = new WeakMap();
const hostAttachments = new WeakMap();

/** Compare prepared inputs without exposing or invoking their capabilities. */
export function equalComponentInputs(contract, a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => {
    if (!Object.hasOwn(b, key)) return false;
    const kind = contract.spec.ports?.[key]?.kind;
    if (kind === 'Value') return equal(a[key], b[key]);
    if (kind === 'State' || kind === 'Query') return samePortTarget(kind, a[key], b[key]);
    return false;
  });
}

export function attachHostedView(renderer, view, target, options, owner) {
  const attach = hostAttachments.get(renderer);
  if (!attach) fail('INVALID_DEFINITION', { message: 'A hosted display requires a renderer host.' });
  return attach(view, target, options, owner);
}

export function subscribeRenderProjection(view, listener) {
  return rendererView(view).subscribeRenderProjection(listener);
}
export function createRenderWaiter(view, render, {
  onError, getErrorListener, deliverDiagnostic, onClose, isOpen = () => true, onRenderFailure,
} = {}) {
  const engine = rendererView(view);
  const settled = new WeakMap();
  let alive = true;
  const waiting = new Set();
  const open = () => alive && engine.alive && isOpen();
  function whileConnected(value, watchApplication = false) {
    const result = Promise.resolve(value);
    if (!open()) { void result.catch(() => {}); return Promise.reject(error('CANCELLED')); }
    return new Promise((resolve, reject) => {
      const remove = () => { waiting.delete(cancel); engine.renderWaiters.delete(cancel); };
      const cancel = cause => { remove(); reject(cause); };
      waiting.add(cancel);
      if (watchApplication) engine.renderWaiters.add(cancel);
      result.then(value => { remove(); resolve(value); }, cause => { remove(); reject(cause); });
    });
  }
  const diagnosticListener = deliverDiagnostic ?? (getErrorListener || onError
    ? diagnostic => notifyDiagnostic(diagnostic, { listener: onError, getListener: getErrorListener, isOpen: open })
    : undefined);
  const stopDiagnostic = diagnosticListener ? engine.onDiagnostic(diagnostic => {
    if (open()) diagnosticListener(diagnostic);
  }) : () => {};
  let stopClose = () => {};
  try {
    stopClose = engine.onClose(() => {
      dispose();
      onClose?.();
    });
  } catch (cause) {
    stopDiagnostic();
    throw cause;
  }
  if (diagnosticListener) {
    for (const diagnostic of [...engine.activeDiagnostics()]) {
      if (!open()) break;
      diagnosticListener(diagnostic);
    }
  }
  function dispose() {
    if (!alive) return;
    alive = false;
    for (const cancel of waiting) cancel(error('CANCELLED'));
    stopDiagnostic();
    stopClose();
  }
  async function wait(generation, sequence) {
    if (!open()) fail('CANCELLED');
    await whileConnected(engine.whenProjected(generation, sequence));
    if (!open() || engine.generation !== generation) fail('CANCELLED');
    try {
      const rendering = render(generation, sequence);
      if (engine.generation !== generation) {
        void Promise.resolve(rendering).catch(() => {});
        fail('CANCELLED');
      }
      await whileConnected(rendering, true);
    }
    catch (cause) {
      if (!open() || engine.generation !== generation) fail('CANCELLED');
      onRenderFailure?.(cause);
      throw safeError(cause);
    }
    if (!open() || engine.generation !== generation) fail('CANCELLED');
  }
  return {
    emit: (target, event, payload, current = () => true) => engine.emit(target, event, payload, () => open() && current()),
    async whenRendered() {
      const { generation, requested } = engine.projection();
      await wait(generation, requested);
    },
    async whenSettled(application) {
      if (!open()) fail('CANCELLED');
      const record = engine.applicationRecord(application);
      if (settled.has(application)) return settled.get(application);
      const report = await whileConnected(record.promise);
      await wait(record.generation, record.sequence);
      if (!open()) fail('CANCELLED');
      settled.set(application, report);
      return report;
    },
    dispose,
  };
}

export function createRendererHost(runtime, { ownsRuntime, onError, onDisposal, onViewClosed, validateTarget, connect, disposeOwned }) {
  const entries = new Set();
  let disposed;
  let closing = false;

  function supportsTarget(target) {
    try { return validateTarget(target); }
    catch (cause) { throw safeError(cause, 'INVALID_DEFINITION'); }
  }

  function entry(target, options, owner) {
    if (closing) fail('CANCELLED');
    const valid = supportsTarget(target);
    if (closing) fail('CANCELLED');
    if (!valid) fail('INVALID_DEFINITION', { message: 'This renderer does not support the supplied target.' });
    if (targets.has(target)) fail('INVALID_DEFINITION', { message: 'The render target already has a Viewstem connection. Wait for its cleanup before reusing it.' });
    const token = {};
    targets.set(target, token);
    const controller = new AbortController();
    let adapter, waiter, engine, closeView, stopped, preparing, connecting = false, explicitlyClosed = false;
    let finishConnecting;
    const connected = new Promise(resolve => { finishConnecting = resolve; });
    const closeWithRenderer = !owner || owner.closeWithRenderer;
    const isTargetOpen = () => !stopped && (!closeWithRenderer || !closing) && targets.get(target) === token
      && (owner?.isOpen() ?? true);
    // The view can depend on the target owner. That owner must never depend on the view.
    const isOpen = () => isTargetOpen() && (engine?.alive ?? true);
    const diagnostics = (diagnostic, open = isOpen) => notifyDiagnostic(diagnostic,
      { listener: onError, isOpen: () => !closing && (owner?.isRendererOpen() ?? true) && open() },
      owner ? { getListener: owner.getErrorListener, isOpen: open } : { listener: options.onError, isOpen: open });
    const collectDisposals = typeof onDisposal === 'function';
    let disposalFinished = false, collectingNodeDisposals = false, nodeDisposalFailed = false, firstNodeDisposalFailure;
    const disposalDiagnostic = diagnostic => {
      if (!disposalFinished) notifyDiagnostic(diagnostic, { listener: onDisposal });
    };
    // Key by the failure value that the adapter reports and later throws.
    const reportedRenderFailures = new WeakSet();
    const isObject = value => value !== null && (typeof value === 'object' || typeof value === 'function');
    const renderError = (cause, nodeId) => {
      const diagnostic = createDiagnostic('render', cause, { nodeId });
      if (isObject(cause)) reportedRenderFailures.add(cause);
      diagnostics(diagnostic);
    };
    function check() {
      if (!isOpen()) fail('CANCELLED');
      const valid = supportsTarget(target);
      if (!isOpen()) fail('CANCELLED');
      if (!valid) fail('INVALID_DEFINITION', { message: 'This renderer does not support the supplied target.' });
    }
    function start(view, viewEngine) {
      engine = viewEngine;
      check();
      connecting = true;
      try {
        waiter = createRenderWaiter(view, (generation, sequence) => adapter.whenRendered(generation, sequence), {
          deliverDiagnostic: diagnostic => diagnostics(diagnostic),
          onRenderFailure(cause) {
            // A refreshed node can carry a new error object while Core retains
            // its existing equivalent diagnostic occurrence.
            const projectedInputFailure = node => node.error === cause || node.children.some(projectedInputFailure);
            const alreadyReported = isObject(cause) && (reportedRenderFailures.has(cause)
              || [...engine.activeDiagnostics()].some(diagnostic =>
                (diagnostic.phase === 'node' || diagnostic.phase === 'query') && diagnostic.error === cause)
              || engine.renderProjection?.snapshot.roots.some(projectedInputFailure));
            if (!alreadyReported) renderError(cause);
          },
          isOpen,
          onClose() {
            if (stopped || (!owner && closing)) return;
            const cleanup = stop();
            try { void Promise.resolve(onViewClosed?.(view)).catch(() => {}); } catch {}
            if (!owner) void cleanup.catch(cause => {
              if (!collectDisposals) diagnostics(createDiagnostic('dispose', cause), () => !closing && !explicitlyClosed);
            });
          },
        });
        check();
        adapter = connect(view, target, options, renderError, {
          isOpen, emit: waiter.emit, collectDisposals,
          reportDisposal(cause, nodeId) {
            const diagnostic = createDiagnostic('dispose', cause, { nodeId });
            if (!collectDisposals) { diagnostics(diagnostic); return; }
            if (disposalFinished) return;
            if (collectingNodeDisposals && !nodeDisposalFailed) {
              nodeDisposalFailed = true;
              firstNodeDisposalFailure = cause;
            }
            disposalDiagnostic(diagnostic);
          },
        });
        check();
      } finally {
        connecting = false;
        finishConnecting();
      }
    }
    function close() {
      explicitlyClosed = true;
      return stop();
    }
    function stop() {
      if (stopped) return stopped;
      const { promise, resolve, reject } = Promise.withResolvers();
      stopped = promise;
      collectingNodeDisposals = collectDisposals;
      // A framework attachment's teardown is observed even after the component has been removed.
      if (owner) void stopped.catch(cause => {
        if (!collectDisposals) diagnostics(createDiagnostic('dispose', cause), () => true);
      });
      waiter?.dispose();
      let viewCleanup;
      try { viewCleanup = closeView?.(); }
      catch (cause) { viewCleanup = Promise.reject(cause); }
      controller.abort();
      void (async () => {
        try {
          if (connecting) await connected;
          waiter?.dispose();
          const results = await Promise.allSettled([
            viewCleanup, preparing?.catch(() => {}), Promise.resolve().then(() => adapter?.dispose())
              .finally(() => { collectingNodeDisposals = false; }),
          ]);
          if (collectDisposals) {
            const [viewResult, , adapterResult] = results;
            for (const result of [viewResult, adapterResult]) {
              if (result.status === 'rejected') disposalDiagnostic(createDiagnostic('dispose', result.reason));
            }
            if (viewResult.status === 'rejected') reject(safeError(viewResult.reason));
            else if (nodeDisposalFailed) reject(safeError(firstNodeDisposalFailure));
            else if (adapterResult.status === 'rejected') reject(safeError(adapterResult.reason));
            else resolve();
          } else {
            const failed = results.find(result => result.status === 'rejected');
            if (failed) reject(safeError(failed.reason)); else resolve();
          }
        } catch (cause) { reject(safeError(cause)); }
        finally {
          disposalFinished = true;
          entries.delete(close);
          if (targets.get(target) === token) targets.delete(target);
        }
      })();
      return stopped;
    }
    if (closeWithRenderer) entries.add(close);
    return {
      start, stop, close, isOpen,
      reportedRenderFailure: failure => isObject(failure) && reportedRenderFailures.has(failure),
      prepare(source, options) {
        // Publish the internal preparation before reading any host-provided data.
        let resolve, reject;
        preparing = new Promise((yes, no) => { resolve = yes; reject = no; });
        try {
          resolve(prepareOwnedView(runtime, source, options, check)(controller.signal, {
            isOpen: isTargetOpen, onCreate(close) { closeView = close; },
          }));
        } catch (cause) { reject(cause); }
        return preparing;
      },
      reportFailure(diagnostic) { diagnostics(diagnostic, () => !closing && !explicitlyClosed); },
      whenRendered: () => waiter.whenRendered(),
      whenSettled: application => waiter.whenSettled(application),
    };
  }

  function attach(view, target, options, owner) {
    const engine = rendererView(view);
    const task = entry(target, options, owner);
    try { task.start(view, engine); }
    catch (cause) { void task.stop().catch(() => {}); throw safeError(cause); }
    return { detach: task.close, whenRendered: task.whenRendered, whenSettled: task.whenSettled };
  }

  const renderer = {
    runtime,
    mount({ target, source, inputs, url, ...options }) {
      const task = entry(target, options);
      let connected = false;
      const ready = (async () => {
        let phase = 'prepare';
        try {
          const view = await task.prepare(source, { inputs, url });
          phase = 'render';
          task.start(view, rendererView(view));
          connected = true;
          return view;
        } catch (cause) {
          const failure = task.isOpen() ? safeError(cause) : error('CANCELLED');
          await task.stop().catch(() => {});
          if (failure.code !== 'CANCELLED' && (phase === 'prepare' || !task.reportedRenderFailure(cause))) {
            task.reportFailure(createDiagnostic(phase, failure));
          }
          throw failure;
        }
      })();
      ready.catch(() => {});
      return {
        ready, unmount: task.close,
        whenRendered() { return connected ? task.whenRendered() : ready.then(() => task.whenRendered()); },
        whenSettled(application) { return connected ? task.whenSettled(application) : ready.then(() => task.whenSettled(application)); },
      };
    },
    attach(view, target, options = {}) {
      return attach(view, target, options);
    },
    dispose() {
      if (disposed) return disposed;
      closing = true;
      let resolve, reject;
      disposed = new Promise((yes, no) => { resolve = yes; reject = no; });
      const cleanup = [];
      if (ownsRuntime) {
        try { cleanup.push(disposeRendererRuntime(runtime)); }
        catch (cause) { cleanup.push(Promise.reject(safeError(cause))); }
      }
      for (const stop of entries) cleanup.push(stop());
      if (disposeOwned) {
        try { cleanup.push(disposeOwned()); }
        catch (cause) { cleanup.push(Promise.reject(safeError(cause))); }
      }
      void Promise.allSettled(cleanup).then(results => {
        const failure = results.find(result => result.status === 'rejected');
        if (failure) reject(failure.reason); else resolve();
      });
      return disposed;
    },
  };
  hostAttachments.set(renderer, attach);
  return renderer;
}
