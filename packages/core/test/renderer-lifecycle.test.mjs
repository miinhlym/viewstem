import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestRuntime as createRuntime } from './fixtures/components.mjs';
import { createStateStore } from '@viewstem/core';
import { attachHostedView, createRendererHost, equalComponentInputs } from '@viewstem/core/renderer';

const component = { kind: 'Component', id: 'Leaf', spec: {} };
const source = { render: { id: 'leaf', componentRef: 'Leaf' } };
const cancelled = { code: 'CANCELLED' };
const host = (runtime, options) => createRendererHost(runtime, {
  ownsRuntime: false, validateTarget: () => true,
  connect: () => ({ dispose() {}, whenRendered() {} }), ...options,
});

test('renderer input equality uses own keys, ordered arrays and unordered Map and Set values', () => {
  const contract = { kind: 'Component', id: 'Chart', spec: { ports: { input: { kind: 'Value', schema: true } } } };
  const left = { input: { values: [1, 2], map: new Map([['a', [1]], ['b', 2]]), set: new Set(['x', 'y']) } };
  const right = { input: { values: [1, 2], map: new Map([['b', 2], ['a', [1]]]), set: new Set(['y', 'x']) } };
  assert.equal(equalComponentInputs(contract, left, right), true);
  assert.equal(equalComponentInputs(contract, left, { input: { ...right.input, values: [2, 1] } }), false);
  assert.equal(equalComponentInputs(contract, { input: undefined }, {}), false);
  assert.equal(equalComponentInputs(contract, {}, { input: undefined }), false);
  assert.equal(equalComponentInputs(contract, { input: 1 }, Object.create({ input: 1 })), false);
  assert.equal(equalComponentInputs(contract, { unknown: 1 }, { unknown: 1 }), false);
});

test('installed renderer and runtime share the State port target comparison', async t => {
  const store = createStateStore();
  const cell = store.createScope().registerState('cell', { schema: { type: 'integer' }, initial: 1 });
  const port = { kind: 'State', schema: { type: 'integer' }, required: true };
  const contract = { kind: 'Component', id: 'Chart', spec: { ports: { cell: port } } };
  const runtime = createRuntime({ stateStore: store, componentContracts: [contract] });
  t.after(async () => { await runtime.dispose(); store.dispose(); });
  const view = await runtime.createView({ ports: { cell: port }, render: {
    id: 'chart', componentRef: 'Chart', inputs: { cell: { '@path': '/ports/cell' } },
  } }, { inputs: { cell } });
  const first = view.getSnapshot().roots[0].inputs;
  await view.setInputs({ cell });
  const second = view.getSnapshot().roots[0].inputs;
  assert.equal(equalComponentInputs(contract, first, second), true);
});

test('View closure during attach diagnostic replay notifies before the handle can return', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const events = [];
  const view = await runtime.createView({
    ...source,
    queries: { broken: { query: {
      sources: { data: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/' } } },
      transform: { input: { '@path': '/sources/data' } },
    } } },
  });
  await view.whenSettled(view.initial);
  const renderer = host(runtime, {
    onError() { events.push('diagnostic'); void view.dispose(); },
    onViewClosed(closed) { assert.equal(closed, view); events.push('closed'); },
    connect() { events.push('connect'); return { dispose() {}, whenRendered() {} }; },
  });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  assert.throws(() => renderer.attach(view, {}), cancelled);
  await renderer.dispose();
  assert.deepEqual(events, ['diagnostic', 'closed']);
});

for (const mode of ['mount', 'attach', 'hosted']) test(`${mode} observes external View closure once before cleanup settles`, async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const cleanup = Promise.withResolvers();
  const events = [];
  let view, attachment;
  const renderer = host(runtime, {
    onViewClosed(closed) {
      events.push(['close', closed]);
      // Reentrant host teardown must join the already-installed stop promise.
      void renderer.dispose();
      throw Error('observer failure');
    },
    connect: () => ({ whenRendered() { return new Promise(() => {}); }, dispose() { events.push(['dispose']); return cleanup.promise; } }),
  });
  t.after(async () => { cleanup.resolve(); await renderer.dispose(); await runtime.dispose(); });
  if (mode === 'mount') { attachment = renderer.mount({ target: {}, source }); view = await attachment.ready; }
  else {
    view = await runtime.createView(source);
    attachment = mode === 'attach' ? renderer.attach(view, {}) : attachHostedView(renderer, view, {}, {}, {
      isOpen: () => true, isRendererOpen: () => true, closeWithRenderer: true, getErrorListener: () => undefined,
    });
  }
  const rendered = assert.rejects(attachment.whenRendered(), cancelled);
  const settled = assert.rejects(attachment.whenSettled(view.initial), cancelled);
  await view.dispose();
  assert.deepEqual(events[0], ['close', view]);
  assert.equal(events.filter(([name]) => name === 'close').length, 1);
  await Promise.all([rendered, settled]);
  cleanup.resolve();
  await renderer.dispose();
  assert.equal(events.filter(([name]) => name === 'dispose').length, 1);
  await assert.rejects(attachment.whenRendered(), cancelled);
});

test('explicit teardown suppresses View-close notification and preserves borrowed Views', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  let closes = 0;
  const renderer = host(runtime, { onViewClosed() { closes++; } });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  const owned = renderer.mount({ target: {}, source });
  const ownedView = await owned.ready;
  await owned.unmount();
  await ownedView.dispose();
  const borrowed = await runtime.createView(source);
  await renderer.attach(borrowed, {}).detach();
  assert.equal(borrowed.getSnapshot().roots[0].id, 'leaf');
  await borrowed.dispose();
  assert.equal(closes, 0);
});

for (const mode of ['mount', 'attach', 'hosted']) test(`${mode} collects resource failures once and retains the first teardown failure`, async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const diagnostics = [], ordinary = [], shared = Error('shared');
  let report, collect;
  const renderer = host(runtime, {
    onError: diagnostic => ordinary.push(diagnostic),
    onDisposal(diagnostic) { diagnostics.push(diagnostic); throw Error('observer failed'); },
    connect(_view, _target, _options, _report, connection) {
      report = connection.reportDisposal;
      collect = connection.collectDisposals;
      return { whenRendered() {}, dispose() {
        connection.reportDisposal(shared, 'first');
        connection.reportDisposal(shared, 'second');
        throw { code: 'HTTP_ERROR', message: 'independent adapter failure' };
      } };
    },
  });
  t.after(async () => { await renderer.dispose().catch(() => {}); await runtime.dispose(); });
  let attachment;
  if (mode === 'mount') { attachment = renderer.mount({ target: {}, source }); await attachment.ready; }
  else {
    const view = await runtime.createView(source);
    attachment = mode === 'attach' ? renderer.attach(view, {}) : attachHostedView(renderer, view, {}, {}, {
      isOpen: () => true, isRendererOpen: () => true, closeWithRenderer: true,
      getErrorListener: () => diagnostic => ordinary.push(diagnostic),
    });
  }
  assert.equal(collect, true);
  report({ code: 'TYPE_MISMATCH' }, 'active');
  const close = mode === 'mount' ? attachment.unmount : attachment.detach;
  const stopped = close();
  assert.equal(close(), stopped);
  await assert.rejects(stopped, { code: 'INTERNAL_ERROR' });
  assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.phase, diagnostic.nodeId, diagnostic.error.code]), [
    ['dispose', 'active', 'TYPE_MISMATCH'], ['dispose', 'first', 'INTERNAL_ERROR'],
    ['dispose', 'second', 'INTERNAL_ERROR'], ['dispose', undefined, 'HTTP_ERROR'],
  ]);
  assert.deepEqual(ordinary, []);
  report(shared, 'late');
  assert.equal(diagnostics.length, 4);
});

test('an undefined resource rejection is a failure and is retained through renderer disposal', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const diagnostics = [];
  const renderer = host(runtime, {
    onDisposal: diagnostic => diagnostics.push(diagnostic),
    connect(_view, _target, _options, _report, connection) {
      return { whenRendered() {}, dispose() { connection.reportDisposal(undefined, 'leaf'); } };
    },
  });
  t.after(() => runtime.dispose());
  const screen = renderer.mount({ target: {}, source });
  await screen.ready;
  await assert.rejects(renderer.dispose(), { code: 'INTERNAL_ERROR' });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].nodeId, 'leaf');
});

test('legacy hosts leave collection disabled and retain adapter rejection behavior', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const diagnostics = [];
  let collect;
  const renderer = host(runtime, {
    onError: diagnostic => diagnostics.push(diagnostic),
    connect(_view, _target, _options, _report, connection) {
      collect = connection.collectDisposals;
      return { whenRendered() {}, dispose() { throw { code: 'HTTP_ERROR' }; } };
    },
  });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  const screen = renderer.mount({ target: {}, source });
  await screen.ready;
  assert.equal(collect, false);
  await assert.rejects(screen.unmount(), { code: 'HTTP_ERROR' });
  assert.deepEqual(diagnostics, []);
});

test('settled success survives later render failure while closure cancels every waiter', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  let failure;
  const renderer = host(runtime, { connect: () => ({ dispose() {}, whenRendered() { if (failure) throw failure; } }) });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  const screen = renderer.mount({ target: {}, source });
  const view = await screen.ready;
  const report = await screen.whenSettled(view.initial);
  failure = { code: 'INTERNAL_ERROR' };
  await assert.rejects(screen.whenRendered(), failure);
  assert.equal(await screen.whenSettled(view.initial), report);
  await view.dispose();
  await assert.rejects(screen.whenSettled(view.initial), cancelled);
});
