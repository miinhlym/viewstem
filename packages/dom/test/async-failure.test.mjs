import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const source = `
import { createRuntime, defineResourceSet } from '@viewstem/core';
import { createRenderer } from '@viewstem/dom';
const path = value => ({ '@path': value });
const text = { kind: 'Value', required: true, schema: { type: 'string' } };
const code = promise => promise.then(() => 'success', error => error.code);
const binding = (id, spec, mount, connectorId = 'async') => ({
  contract: { kind: 'Component', id, spec }, connectorId, implementation: { mount },
});
const connector = { id: 'async', retainFailure: true, accepts: value => typeof value?.mount === 'function',
  mount: (value, context) => value.mount(context) };
const target = document.querySelector('main');
const root = () => binding('Root', { slots: { default: {} } }, ctx => {
  ctx.provideSlot('default', ctx.parent, ctx.anchor);
  return { update() {}, setPending() {}, dispose() {} };
});

globalThis.unretainedSynchronousFailure = async mode => {
  const runtime = createRuntime(), errors = [];
  let mounts = 0;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'sync-failure', version: '1', components: [
    binding('Chart', { ports: { value: text } }, context => {
      mounts++;
      context.reportFailure({ code: 'INTERNAL_ERROR', message: 'synchronous failure' });
      return { update() {}, setPending() {}, dispose() {} };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [{ ...connector, retainFailure: false, renderUnready: true }] });
  const mounted = renderer.mount({ target, inputs: mode === 'pending' ? {} : { value: mode === 'error' ? 42 : 'A' },
    source: { ports: { value: { kind: 'Value', schema: true } },
      render: { id: 'chart', componentRef: 'Chart', inputs: { value: path('/ports/value') } } },
    onError: diagnostic => errors.push(diagnostic.error.code) });
  await mounted.ready;
  const outcome = await code(mounted.whenRendered());
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { outcome, mounts, errors };
};

globalThis.fastRecoveryDiagnostic = async mode => {
  const runtime = createRuntime(), errors = [];
  let context;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'fast-recovery', version: '1', components: [
    binding('Chart', { ports: { value: text } }, ctx => {
      context = ctx;
      const output = document.createElement('output');
      output.textContent = ctx.node.inputs.value;
      ctx.parent.insertBefore(output, ctx.anchor);
      return { update(node) { output.textContent = node.inputs.value; }, setPending() {}, dispose() { output.remove(); } };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'A' }, onError: e => errors.push([e.nodeId, e.error.code]), source: {
    ports: { value: { kind: 'Value', schema: true } },
    states: { value: { kind: 'State', schema: { type: 'string' }, initial: 'A' } },
    render: { id: 'chart', componentRef: 'Chart', inputs: { value: path(mode === 'state' ? '/states/value' : '/ports/value') } },
  } });
  const view = await mounted.ready;
  await mounted.whenRendered();
  const end = context.beginRender();
  context.reportFailure({ code: 'INTERNAL_ERROR', message: 'A failed' });
  end();
  if (mode === 'state') view.getState('value').write('B');
  else await view.setInputs({ value: 'B' });
  const recovered = await code(mounted.whenRendered());
  const first = target.textContent;
  if (mode === 'state') view.getState('value').write('C');
  else await view.setInputs({ value: 'C' });
  const later = await code(mounted.whenRendered());
  const result = { recovered, first, later, last: target.textContent, errors };
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.parentFailure = async delayed => {
  const runtime = createRuntime(), errors = [];
  let parent, child, sibling, disposed = 0;
  const handle = () => ({ update() {}, setPending() {}, dispose() {} });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'failure', version: '1', components: [
    root(),
    binding('Parent', { slots: { main: {} } }, ctx => {
      parent = ctx;
      ctx.provideSlot('main', ctx.parent, ctx.anchor);
      return handle();
    }),
    binding('Child', {}, ctx => {
      child = ctx;
      return { ...handle(), dispose() { disposed++; } };
    }),
    binding('Sibling', {}, ctx => { sibling = ctx; return handle(); }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, onError: e => errors.push(e.nodeId),
    source: { render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'parent', componentRef: 'Parent', slots: { main: [{ id: 'child', componentRef: 'Child' }] } },
      { id: 'sibling', componentRef: 'Sibling' },
    ] } } } });
  await mounted.ready;
  await mounted.whenRendered();
  child.signal.addEventListener('abort', child.beginRender(), { once: true });
  if (delayed) await new Promise(resolve => setTimeout(resolve, 0));
  const end = parent.beginRender();
  parent.reportFailure({ code: 'INTERNAL_ERROR', message: 'parent' });
  end();
  const result = await code(mounted.whenRendered());
  const state = { result, disposed, errors, aborted: child.signal.aborted, sibling: sibling.signal.aborted };
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return state;
};

globalThis.rotatePending = async count => {
  const runtime = createRuntime();
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'rotate', version: '1', components: [
    root(), binding('Child', { ports: { value: text } }, ctx => ({
      ...(Number(ctx.node.id.slice(1)) % 2 ? { updatePending() {} } : {}),
      update() {}, setPending() {}, dispose() {},
    })),
  ] }));
  const keys = Array.from({ length: count }, (_, index) => 'v' + index);
  const inputs = Object.fromEntries(keys.map(key => [key, 'ready']));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs, source: {
    ports: Object.fromEntries(keys.map(key => [key, { kind: 'Value', schema: true }])),
    render: { id: 'root', componentRef: 'Root', slots: { default: keys.map(id => ({
      id, componentRef: 'Child', inputs: { value: path('/ports/' + id) },
    })) } },
  } });
  const view = await mounted.ready;
  await mounted.whenRendered();
  for (const key of keys) {
    const next = { ...inputs };
    delete next[key];
    await view.setInputs(next); await mounted.whenRendered();
    await view.setInputs(inputs); await mounted.whenRendered();
  }
  globalThis.mounted = mounted;
};

globalThis.cancelledMount = async supersede => {
  const runtime = createRuntime(), errors = [];
  const cancellation = { code: 'CANCELLED', message: 'mount interrupted' };
  let rejectOld, started;
  const waiting = new Promise(resolve => { started = resolve; });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'cancel', version: '1', components: [
    binding('Child', { ports: { value: text } }, () => {
      if (!supersede) throw cancellation;
      let first = true;
      return { update() {}, setPending() {}, dispose() {}, whenRendered() {
        if (!first) return;
        first = false;
        started();
        return new Promise((_, reject) => { rejectOld = reject; });
      } };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'first' }, onError: e => errors.push(e.error.code),
    source: { ports: { value: { kind: 'Value', schema: true } },
      render: { id: 'child', componentRef: 'Child', inputs: { value: path('/ports/value') } } } });
  const view = await mounted.ready;
  let application = view.initial;
  if (supersede) {
    await waiting;
    application = await view.setInputs({ value: 'second' });
    rejectOld(cancellation);
  }
  const result = [await code(mounted.whenRendered()), await code(mounted.whenSettled(application)), errors, target.textContent];
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.slotOnly = async () => {
  const runtime = createRuntime();
  let changeSlot, fail, savedEmit, releaseCleanup;
  let siblingUpdates = 0, siblingWaits = 0, childMounts = 0, childDisposals = 0;
  let cleanupStarted;
  const cleanup = new Promise(resolve => { releaseCleanup = resolve; });
  const started = new Promise(resolve => { cleanupStarted = resolve; });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'slots', version: '1', components: [
    root(),
    binding('Parent', { slots: { main: {} }, events: { click: { schema: true } } }, ctx => {
      const section = document.createElement('section');
      ctx.parent.insertBefore(section, ctx.anchor);
      let withdraw;
      savedEmit = () => ctx.emit('click', null);
      fail = () => { const end = ctx.beginRender(); ctx.reportFailure({ code: 'INTERNAL_ERROR', message: 'late failure' }); end(); };
      changeSlot = present => {
        const end = ctx.beginRender();
        Promise.resolve().then(() => {
          withdraw?.();
          if (present) { const div = document.createElement('div'); section.append(div); withdraw = ctx.provideSlot('main', div); }
          else withdraw = undefined;
          end();
        });
      };
      return { update() {}, setPending() {}, dispose() { withdraw?.(); section.remove(); } };
    }),
    binding('Child', {}, ctx => {
      childMounts++;
      const span = document.createElement('span'); span.textContent = 'child'; ctx.parent.insertBefore(span, ctx.anchor);
      return { update() {}, setPending() {}, async dispose() { childDisposals++; cleanupStarted(); await cleanup; span.remove(); } };
    }),
    binding('Sibling', {}, () => ({ update() { siblingUpdates++; }, setPending() {}, whenRendered() {
      siblingWaits++;
      if (siblingWaits > 1) return new Promise(() => {});
    }, dispose() {} })),
  ] }));
  const errors = [];
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, source: { render: { id: 'root', componentRef: 'Root', slots: { default: [
    { id: 'parent', componentRef: 'Parent', slots: { main: [{ id: 'child', componentRef: 'Child' }] } },
    { id: 'sibling', componentRef: 'Sibling' },
  ] } } }, onError: error => errors.push(error.error.message) });
  await mounted.ready; await mounted.whenRendered();
  changeSlot(true); await mounted.whenRendered();
  const shown = target.textContent;
  changeSlot(false);
  let settled = false;
  const removal = mounted.whenRendered().then(() => { settled = true; });
  await started;
  const waitedForDisposal = !settled;
  releaseCleanup(); await removal;
  fail();
  const failed = await code(mounted.whenRendered());
  const oldEvent = await code(savedEmit());
  const result = { shown, waitedForDisposal, childMounts, childDisposals, siblingUpdates, siblingWaits, failed, oldEvent, errors };
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.retainedFailure = async () => {
  const runtime = createRuntime();
  let attempts = 0, siblingUpdates = 0, broken = true, fail, savedEmit;
  const errors = [];
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'failure', version: '1', components: [
    root(),
    binding('Chart', { ports: { value: text }, events: { click: { schema: true } } }, ctx => {
      attempts++;
      savedEmit = () => ctx.emit('click', null);
      fail = () => { const end = ctx.beginRender(); ctx.reportFailure({ code: 'INTERNAL_ERROR', message: 'late' }); end(); };
      if (broken) throw { code: 'INTERNAL_ERROR', message: 'chart' };
      const span = document.createElement('span'); span.textContent = ctx.node.inputs.value; ctx.parent.insertBefore(span, ctx.anchor);
      return { update(next) { span.textContent = next.inputs.value; }, setPending() {}, dispose() { span.remove(); } };
    }),
    binding('Sibling', {}, () => ({ update() { siblingUpdates++; }, setPending() {}, dispose() {} })),
  ] }));
  let retry;
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'A' }, source: {
    ports: { value: { kind: 'Value', schema: true } },
    render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'chart', componentRef: 'Chart', inputs: { value: path('/ports/value') } }, { id: 'sibling', componentRef: 'Sibling' },
    ] } },
  }, registerRetry(value) { retry = value; }, onError: error => errors.push([error.phase, error.error.code]) });
  const view = await mounted.ready;
  const first = await code(mounted.whenRendered());
  const initialEmit = savedEmit;
  await view.setInputs({});
  const pending = await code(mounted.whenRendered());
  await view.setInputs({ value: 42 });
  const inputError = await code(mounted.whenRendered());
  await retry('async');
  const attemptsDuringError = attempts;
  await view.setInputs({ value: 'A' });
  const same = await code(mounted.whenRendered());
  const attemptsAfterSame = attempts;
  broken = false;
  await view.setInputs({ value: 'B' });
  const changed = await code(mounted.whenRendered());
  const afterChanged = [attempts, target.textContent];
  fail();
  const late = await code(mounted.whenRendered());
  const beforeRetry = siblingUpdates;
  const one = retry('async'), two = retry('async');
  const coalesced = one === two;
  const recovered = await code(one);
  const oldEvent = await code(initialEmit());
  const result = { first, pending, inputError, same, changed, late, recovered, attemptsDuringError, attemptsAfterSame,
    afterChanged, attempts, siblingRetryUpdates: siblingUpdates - beforeRetry, coalesced, oldEvent, errors };
  await mounted.unmount();
  result.closedRetry = await code(retry('async'));
  await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.unrelatedFailure = async () => {
  const runtime = createRuntime();
  let retry, broken = true, chartMounts = 0, ordinaryMounts = 0;
  const ordinary = { ...connector, id: 'ordinary', retainFailure: false };
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'mixed-errors', version: '1', components: [
    root(),
    binding('Chart', {}, () => {
      chartMounts++;
      if (broken) throw Error('chart');
      return { update() {}, setPending() {}, dispose() {} };
    }),
    binding('Ordinary', {}, () => { ordinaryMounts++; throw { code: 'REFERENCE_NOT_FOUND' }; }, 'ordinary'),
  ] }));
  const errors = [];
  const renderer = createRenderer({ runtime, connectors: [connector, ordinary] });
  const mounted = renderer.mount({ target, registerRetry(value) { retry = value; }, onError: value => errors.push(value.nodeId),
    source: { render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'chart', componentRef: 'Chart' }, { id: 'ordinary', componentRef: 'Ordinary' },
    ] } } } });
  await mounted.ready; await code(mounted.whenRendered());
  broken = false;
  const recoveredChart = await code(retry('async'));
  const noTargets = await code(retry('async'));
  const result = { chartMounts, ordinaryMounts, recoveredChart, noTargets, errors };
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.retryAncestor = async action => {
  const runtime = createRuntime();
  let retry, withdraw, fail, attempts = 0;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'ancestors', version: '1', components: [
    root(),
    binding('Owner', { slots: { body: {} } }, ctx => {
      withdraw = ctx.provideSlot('body', ctx.parent, ctx.anchor);
      fail = () => ctx.reportFailure({ code: 'INTERNAL_ERROR', message: 'owner' });
      return { update() {}, setPending() {}, dispose() {} };
    }),
    binding('Leaf', {}, () => {
      if (++attempts === 1) throw Error('leaf');
      return { update() {}, setPending() {}, dispose() {} };
    }),
  ] }));
  let render = { id: 'leaf', componentRef: 'Leaf' };
  for (let i = 0; i < 12; i++) render = { id: 'nested' + i, componentRef: 'Root', slots: { default: [render] } };
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, registerRetry: fn => { retry = fn; },
    source: { render: { id: 'owner', componentRef: 'Owner', slots: { body: [render] } } } });
  await mounted.ready;
  const first = await code(mounted.whenRendered());
  const result = code(retry('async'));
  if (action === 'withdraw') withdraw();
  if (action === 'fail') fail();
  await result;
  const final = await code(mounted.whenRendered());
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { first, final, attempts };
};

globalThis.pendingAncestor = async () => {
  const runtime = createRuntime();
  let swap, parentPending, childMounts = 0, disposals = 0;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'nested', version: '1', components: [
    binding('Parent', { ports: { value: text }, slots: { main: {} } }, ctx => {
      const section = document.createElement('section'); ctx.parent.insertBefore(section, ctx.anchor);
      ctx.provideSlot('main', section);
      return { update() {}, setPending(value) { parentPending = value; }, dispose() { section.remove(); } };
    }),
    binding('Nested', { slots: { inner: {} } }, ctx => {
      const article = document.createElement('article'); ctx.parent.insertBefore(article, ctx.anchor);
      let host = document.createElement('div'); article.append(host);
      let withdraw = ctx.provideSlot('inner', host);
      swap = () => {
        const end = ctx.beginRender();
        withdraw(); host.remove();
        host = document.createElement('div'); article.append(host);
        withdraw = ctx.provideSlot('inner', host);
        end();
      };
      return { update() {}, setPending() {}, dispose() { withdraw(); article.remove(); } };
    }),
    binding('Leaf', {}, ctx => {
      childMounts++;
      const span = document.createElement('span'); span.textContent = 'leaf'; ctx.parent.insertBefore(span, ctx.anchor);
      // A token with no later completion must be closed when the old slot is withdrawn.
      let open;
      globalThis.holdLeaf = () => { open = ctx.beginRender(); };
      return { update() {}, setPending() {}, dispose() { disposals++; open?.(); span.remove(); } };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'ready' }, source: {
    ports: { value: { kind: 'Value', schema: true } },
    render: { id: 'parent', componentRef: 'Parent', inputs: { value: path('/ports/value') }, slots: {
      main: [{ id: 'nested', componentRef: 'Nested', slots: { inner: [{ id: 'leaf', componentRef: 'Leaf' }] } }],
    } },
  } });
  const view = await mounted.ready; await mounted.whenRendered();
  await view.setInputs({}); await mounted.whenRendered();
  globalThis.holdLeaf();
  swap(); await mounted.whenRendered();
  const waiting = [parentPending, childMounts, disposals, target.textContent];
  await view.setInputs({ value: 'ready' }); await mounted.whenRendered();
  const ready = [parentPending, childMounts, disposals, target.textContent];
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { waiting, ready };
};

globalThis.disposalDiagnostics = async () => {
  const runtime = createRuntime(), errors = [], disposed = [], closed = [];
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'dispose', version: '1', components: [root(),
    binding('Leaf', { ports: { label: text } }, ctx => ({ update() {}, setPending() {}, dispose() {
      disposed.push(ctx.node.inputs.label); throw Error('dispose ' + ctx.node.inputs.label);
    } })),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector],
    onDisposal: value => errors.push([value.phase, value.nodeId]), onViewClosed: view => closed.push(view) });
  const mounted = renderer.mount({ target, source: { render: { id: 'root', componentRef: 'Root', slots: { default: [
    { id: 'one', componentRef: 'Leaf', inputs: { label: 'one' } },
    { id: 'two', componentRef: 'Leaf', inputs: { label: 'two' } },
  ] } } } });
  const view = await mounted.ready; await mounted.whenRendered();
  await view.dispose();
  const result = await code(mounted.unmount());
  await renderer.dispose(); await runtime.dispose();
  return { result, errors: errors.sort(), disposed: disposed.sort(), closed: closed.length, correctView: closed[0] === view,
    empty: target.childNodes.length === 0 };
};

globalThis.retireWaitingSlot = async (mode, action) => {
  const runtime = createRuntime();
  let changeSlot, started, hold = mode === 'mount', mounts = 0, disposals = 0, aborted = 0;
  let siblingUpdates = 0, siblingWaits = 0, siblingSignal, receivedSignal;
  const waiting = new Promise(resolve => { started = resolve; });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'retirement', version: '1', components: [root(),
    binding('Parent', { slots: { main: {} } }, ctx => {
      const section = document.createElement('section'); ctx.parent.insertBefore(section, ctx.anchor);
      let withdraw = ctx.provideSlot('main', section);
      changeSlot = () => {
        const end = ctx.beginRender();
        if (action === 'failure') ctx.reportFailure({ code: 'INTERNAL_ERROR', message: 'parent' });
        else withdraw();
        if (action === 'replacement') { const next = document.createElement('div'); section.append(next); withdraw = ctx.provideSlot('main', next); }
        end();
      };
      return { update() {}, setPending() {}, dispose() { withdraw(); section.remove(); } };
    }),
    binding('Leaf', { ports: { value: text } }, ctx => {
      mounts++;
      const span = document.createElement('span'); span.textContent = 'leaf'; ctx.parent.insertBefore(span, ctx.anchor);
      return {
        update(node, signal) { receivedSignal = signal; },
        updatePending(signal) { receivedSignal = signal; }, setPending() {},
        whenRendered(signal) {
          if (!hold) return;
          started();
          return new Promise(resolve => signal.addEventListener('abort', () => { aborted++; resolve(); }, { once: true }));
        },
        dispose() { disposals++; span.remove(); },
      };
    }),
    binding('Sibling', {}, ctx => {
      siblingSignal ??= ctx.signal;
      return { update() { siblingUpdates++; }, setPending() {}, whenRendered() { siblingWaits++; }, dispose() {} };
    }),
  ] }));
  const errors = [];
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'A' }, onError: value => errors.push(value.error.code), source: {
    ports: { value: { kind: 'Value', schema: true } },
    render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'parent', componentRef: 'Parent', slots: { main: [
        { id: 'leaf', componentRef: 'Leaf', inputs: { value: path('/ports/value') } },
      ] } }, { id: 'sibling', componentRef: 'Sibling' },
    ] } },
  } });
  const view = await mounted.ready;
  let application = view.initial;
  if (mode !== 'mount') {
    await mounted.whenRendered();
    hold = true;
    application = await view.setInputs(mode === 'pending' ? {} : { value: 'B' });
  }
  await waiting;
  const before = [siblingUpdates, siblingWaits];
  hold = false;
  changeSlot();
  const waits = await Promise.all([code(mounted.whenRendered()), code(mounted.whenSettled(application))]);
  const result = { waits, mounts, disposals, aborted, signalAborted: mode === 'mount' || receivedSignal.aborted,
    siblingAborted: siblingSignal.aborted,
    text: target.textContent, siblingUpdates: siblingUpdates - before[0], siblingWaits: siblingWaits - before[1], errors };
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.emptyRetry = async () => {
  const runtime = createRuntime();
  let retry, started, release;
  const waiting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'empty-retry', version: '1', components: [
    binding('Slow', {}, () => ({ update() {}, setPending() {}, whenRendered() { started(); return blocked; }, dispose() {} })),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, registerRetry(value) { retry = value; }, source: {
    render: { id: 'slow', componentRef: 'Slow' },
  } });
  await mounted.ready; await waiting;
  const result = await code(retry('async'));
  release(); await mounted.whenRendered();
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return result;
};

globalThis.distinctRetries = async late => {
  const runtime = createRuntime(), attempts = [0, 0];
  const again = late === 'again';
  let retry, broken = true, started, release;
  const waiting = new Promise(resolve => { started = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const leaf = index => () => {
    attempts[index]++;
    if (broken || (again && index === 0 && attempts[index] === 2)) throw Error('broken ' + index);
    return { update() {}, setPending() {}, dispose() {}, whenRendered() {
      if (late && index === (again ? 1 : 0)) { started(); return blocked; }
    } };
  };
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'distinct-retries', version: '1', components: [
    root(), binding('One', {}, leaf(0)), binding('Two', {}, leaf(1), 'other'),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector, { ...connector, id: 'other' }] });
  const mounted = renderer.mount({ target, registerRetry(value) { retry = value; }, source: {
    render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'one', componentRef: 'One' }, { id: 'two', componentRef: 'Two' },
    ] } },
  } });
  await mounted.ready; await code(mounted.whenRendered());
  broken = false;
  const first = retry('async');
  if (late && !again) await waiting;
  const second = retry('other');
  if (again) await waiting;
  const same = retry('async') === first;
  release();
  const results = await Promise.all([code(first), code(second)]);
  const display = await code(mounted.whenRendered());
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { attempts, results, same, distinct: first !== second, display };
};

globalThis.supersededRetry = async () => {
  const runtime = createRuntime();
  let retry, started, attempts = 0;
  const waiting = new Promise(resolve => { started = resolve; });
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'superseded-retry', version: '1', components: [root(),
    binding('Chart', { ports: { value: text } }, () => { attempts++; throw Error('chart'); }),
    binding('Slow', { ports: { value: text } }, ctx => {
      let value = ctx.node.inputs.value;
      return { update(node) { value = node.inputs.value; }, setPending() {}, dispose() {}, whenRendered(signal) {
        if (value !== 'B') return;
        started();
        return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      } };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'A' }, registerRetry(value) { retry = value; }, source: {
    ports: { value: { kind: 'Value', schema: true } },
    render: { id: 'root', componentRef: 'Root', slots: { default: [
      { id: 'chart', componentRef: 'Chart', inputs: { value: path('/ports/value') } },
      { id: 'slow', componentRef: 'Slow', inputs: { value: path('/ports/value') } },
    ] } },
  } });
  const view = await mounted.ready; await code(mounted.whenRendered());
  await view.setInputs({ value: 'B' }); await waiting;
  const pending = retry('async');
  await view.setInputs({ value: 'C' });
  const result = await code(pending), display = await code(mounted.whenRendered());
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { attempts, result, display };
};

globalThis.queuedFailure = async () => {
  const runtime = createRuntime();
  let leaf;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'queued', version: '1', components: [
    binding('Leaf', { ports: { value: text } }, ctx => {
      leaf = ctx;
      return { update() {}, setPending() {}, dispose() {} };
    }),
  ] }));
  const renderer = createRenderer({ runtime, connectors: [connector] });
  const mounted = renderer.mount({ target, inputs: { value: 'A' }, source: {
    ports: { value: { kind: 'Value', schema: true } },
    render: { id: 'leaf', componentRef: 'Leaf', inputs: { value: path('/ports/value') } },
  }, fallback({ parent, anchor, error }) {
    const span = document.createElement('span');
    span.textContent = error?.code;
    parent.insertBefore(span, anchor);
  } });
  const view = await mounted.ready;
  await mounted.whenRendered();
  const end = leaf.beginRender();
  leaf.reportFailure({ code: 'INTERNAL_ERROR', message: 'chart' });
  await view.setInputs({ value: 42 });
  end();
  const invalid = [await code(mounted.whenRendered()), target.textContent];
  await view.setInputs({ value: 'A' });
  const restored = [await code(mounted.whenRendered()), target.textContent];
  await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
  return { invalid, restored };
};

globalThis.failedRegistration = async () => {
  const runtime = createRuntime();
  let mounts = 0, savedRetry;
  runtime.registry.registerResourceSet(defineResourceSet({ id: 'registration', version: '1', components: [
    binding('Leaf', {}, ctx => {
      mounts++;
      const span = document.createElement('span'); span.textContent = 'leaf'; ctx.parent.insertBefore(span, ctx.anchor);
      return { update() {}, setPending() {}, dispose() { span.remove(); } };
    }),
  ] }));
  const view = await runtime.createView({ render: { id: 'leaf', componentRef: 'Leaf' } });
  const renderer = createRenderer({ runtime, connectors: [connector] }), failures = [], listeners = [];
  for (let index = 0; index < 3; index++) {
    try { renderer.attach(view, target, { registerRetry(retry) { savedRetry = retry; throw Error('registration'); } }); }
    catch (error) { failures.push(error.code); }
    listeners.push(globalThis.projectionListeners());
    // Failed Core attachments finish releasing the target asynchronously.
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const closedRetry = await code(savedRetry('async'));
  const mounted = renderer.attach(view, target);
  await mounted.whenRendered();
  const successful = [mounts, target.textContent, globalThis.projectionListeners()];
  await mounted.detach(); await renderer.dispose();
  const after = globalThis.projectionListeners();
  const borrowedAlive = await code(view.setInputs({}));
  await view.dispose(); await runtime.dispose();
  return { failures, listeners, closedRetry, successful, after, borrowedAlive, empty: target.childNodes.length === 0 };
};
`;

async function browserPage(t, observeSubscriptions = false) {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL('../../../', import.meta.url)), contents: source },
    bundle: true, platform: 'browser', format: 'iife', write: false,
    plugins: observeSubscriptions ? [{ name: 'observe-subscriptions', setup(builder) {
      builder.onLoad({ filter: /core\/dist\/renderer\.js$/ }, ({ path }) => {
        const source = readFileSync(path, 'utf8');
        const original = 'return rendererView(view).subscribeRenderProjection(listener);';
        assert.ok(source.includes(original));
        return { contents: source.replace(original,
          'globalThis.projectionListeners = () => rendererView(view).renderListeners.size; ' +
          'globalThis.projections = []; return rendererView(view).subscribeRenderProjection(projection => {' +
          'globalThis.projections.push(new WeakRef(projection)); listener(projection); });') };
      });
    } }] : [],
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return page;
}

for (const mode of ['ready', 'pending', 'error']) {
  test('unretained synchronous ' + mode + ' failure does not remount in the same projection', { timeout: 10_000 }, async t => {
    const page = await browserPage(t);
    assert.deepEqual(await page.evaluate(mode => globalThis.unretainedSynchronousFailure(mode), mode), {
      outcome: mode === 'error' ? 'TYPE_MISMATCH' : 'INTERNAL_ERROR', mounts: 1,
      errors: mode === 'error' ? ['TYPE_MISMATCH', 'INTERNAL_ERROR'] : ['INTERNAL_ERROR'],
    });
  });
}

for (const mode of ['state', 'inputs']) {
  test('fast ' + mode + ' recovery reports the original render failure once', { timeout: 10_000 }, async t => {
    const page = await browserPage(t);
    assert.deepEqual(await page.evaluate(mode => globalThis.fastRecoveryDiagnostic(mode), mode), {
      recovered: 'success', first: 'B', later: 'success', last: 'C', errors: [['chart', 'INTERNAL_ERROR']],
    });
  });
}

for (const delayed of [false, true]) {
  test('parent failure cancels child work ' + (delayed ? 'during collection' : 'in the same turn'), { timeout: 10_000 }, async t => {
    const page = await browserPage(t);
    assert.deepEqual(await page.evaluate(value => globalThis.parentFailure(value), delayed), {
      result: 'INTERNAL_ERROR', disposed: 1, errors: ['parent'], aborted: true, sibling: false,
    });
  });
}

test('recovered nodes release historical projections while mounted', { timeout: 10_000 }, async t => {
  const page = await browserPage(t, true);
  await page.evaluate(() => globalThis.rotatePending(16));
  const session = await page.context().newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage');
  const counts = await page.evaluate(() => {
    const refs = globalThis.projections;
    return [refs.length, refs.filter(ref => ref.deref()).length];
  });
  assert.ok(counts[0] > 16);
  assert.equal(counts[1], 1);
  await page.evaluate(() => globalThis.mounted.unmount());
});

test('active mount cancellation rejects both waits but obsolete work is ignored', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.cancelledMount(false)),
    ['CANCELLED', 'CANCELLED', [], '']);
  assert.deepEqual(await page.evaluate(() => globalThis.cancelledMount(true)), ['success', 'success', [], '']);
});

test('later slot commits touch only that slot and await retired children', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.slotOnly()), {
    shown: 'child', waitedForDisposal: true, childMounts: 1, childDisposals: 1,
    siblingUpdates: 0, siblingWaits: 1, failed: 'INTERNAL_ERROR', oldEvent: 'CANCELLED', errors: ['INTERNAL_ERROR'],
  });
});

test('render failures survive pending and input errors, recover for new ready inputs and retry locally', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  const result = await page.evaluate(() => globalThis.retainedFailure());
  assert.deepEqual(result, {
    first: 'INTERNAL_ERROR', pending: 'INTERNAL_ERROR', inputError: 'TYPE_MISMATCH', same: 'INTERNAL_ERROR',
    changed: 'success', late: 'INTERNAL_ERROR', recovered: 'success', attemptsDuringError: 1, attemptsAfterSame: 1,
    afterChanged: [2, 'B'], attempts: 3, siblingRetryUpdates: 0, coalesced: true, oldEvent: 'CANCELLED', closedRetry: 'CANCELLED',
    errors: [['render', 'INTERNAL_ERROR'], ['node', 'TYPE_MISMATCH'], ['render', 'INTERNAL_ERROR']],
  });
});

test('retry keeps other connectors unresolved without revisiting them and no targets succeeds', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.unrelatedFailure()), {
    chartMounts: 2, ordinaryMounts: 1, recoveredChart: 'REFERENCE_NOT_FOUND', noTargets: 'success', errors: ['chart', 'ordinary'],
  });
});

for (const action of ['ready', 'withdraw', 'fail']) {
  test('retry revalidates a deep slot ancestry before mounting: ' + action, { timeout: 10_000 }, async t => {
    const page = await browserPage(t);
    assert.deepEqual(await page.evaluate(mode => globalThis.retryAncestor(mode), action), {
      first: 'INTERNAL_ERROR', final: action === 'fail' ? 'INTERNAL_ERROR' : 'success', attempts: action === 'ready' ? 2 : 1,
    });
  });
}

test('nested slot retirement closes outstanding tokens while a parent waits for inputs', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.pendingAncestor()), {
    waiting: [true, 1, 1, ''], ready: [false, 2, 1, 'leaf'],
  });
});

test('external view close notifies once and reports every failing DOM disposal', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.disposalDiagnostics()), {
    result: 'INTERNAL_ERROR', errors: [['dispose', 'one'], ['dispose', 'two']], disposed: ['one', 'two'],
    closed: 1, correctView: true, empty: true,
  });
});

for (const mode of ['mount', 'update', 'pending']) {
  for (const action of ['withdrawal', 'replacement', 'failure']) {
    test((action === 'failure' ? 'parent failure' : 'slot ' + action) + ' aborts an in-flight ' + mode, { timeout: 10_000 }, async t => {
      const page = await browserPage(t);
      const replace = action === 'replacement';
      const failure = action === 'failure';
      assert.deepEqual(await page.evaluate(({ mode, action }) => globalThis.retireWaitingSlot(mode, action), { mode, action }), {
        waits: failure ? ['INTERNAL_ERROR', 'INTERNAL_ERROR'] : ['success', 'success'],
        mounts: replace && mode !== 'pending' ? 2 : 1, disposals: 1, aborted: 1, signalAborted: true,
        text: replace && mode !== 'pending' ? 'leaf' : '', siblingUpdates: 0, siblingWaits: 0, siblingAborted: false,
        errors: failure ? ['INTERNAL_ERROR'] : [],
      });
    });
  }
}

test('retry without confirmed targets finishes while the display is still rendering', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.equal(await page.evaluate(() => globalThis.emptyRetry()), 'success');
});

for (const late of [false, true, 'again']) {
  test('distinct connector retries survive ' + (late === 'again' ? 'a new failure during another retry' : late ? 'an active attempt' : 'the same call turn'), { timeout: 10_000 }, async t => {
    const page = await browserPage(t);
    assert.deepEqual(await page.evaluate(late => globalThis.distinctRetries(late), late), {
      attempts: [late === 'again' ? 3 : 2, 2], results: ['success', 'success'], same: true, distinct: true, display: 'success',
    });
  });
}

test('a new input application cancels queued retries without restarting its replacement failure', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.supersededRetry()), {
    attempts: 3, result: 'CANCELLED', display: 'INTERNAL_ERROR',
  });
});

test('failed retry registration rolls back subscriptions and permits the next attachment', { timeout: 10_000 }, async t => {
  const page = await browserPage(t, true);
  assert.deepEqual(await page.evaluate(() => globalThis.failedRegistration()), {
    failures: ['INTERNAL_ERROR', 'INTERNAL_ERROR', 'INTERNAL_ERROR'], listeners: [0, 0, 0], closedRetry: 'CANCELLED',
    successful: [1, 'leaf', 1], after: 0, borrowedAlive: 'success', empty: true,
  });
});

test('fallback and display wait agree when invalid inputs overtake a render failure', { timeout: 10_000 }, async t => {
  const page = await browserPage(t);
  assert.deepEqual(await page.evaluate(() => globalThis.queuedFailure()), {
    invalid: ['TYPE_MISMATCH', 'TYPE_MISMATCH'], restored: ['INTERNAL_ERROR', 'INTERNAL_ERROR'],
  });
});
