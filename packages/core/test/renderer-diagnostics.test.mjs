import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestRuntime as createRuntime } from './fixtures/components.mjs';
import { attachHostedView, createRendererHost } from '@viewstem/core/renderer';

const component = { kind: 'Component', id: 'Leaf', spec: {
  ports: { text: { kind: 'Value', required: true, schema: { type: 'string' } } },
} };
const render = { id: 'leaf', componentRef: 'Leaf', inputs: { text: 'ok' } };
const querySource = { render, queries: { q: { query: {
  sources: { data: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/data' } } },
  transform: { input: { '@path': '/sources/data' } },
} } } };
const turn = () => new Promise(resolve => setImmediate(resolve));

function host(runtime, options) {
  return createRendererHost(runtime, {
    ownsRuntime: false, validateTarget: target => target !== null,
    connect: () => ({ dispose() {}, whenRendered() {} }), ...options,
  });
}

test('live and replayed Query diagnostics share one occurrence across hosts and callbacks', async t => {
  const requests = [];
  const runtime = createRuntime({ componentContracts: [component], requestExecutor() {
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  } });
  const global = [], left = [], right = [], late = [];
  const log = diagnostic => global.push(diagnostic);
  const first = host(runtime, { onError: log });
  const second = host(runtime, { onError: log });
  t.after(async () => { await Promise.all([first.dispose(), second.dispose()]); runtime.dispose(); });
  const view = await runtime.createView(querySource);
  first.attach(view, {}, { onError: log });
  first.attach(view, {}, { onError: diagnostic => left.push(diagnostic) });
  second.attach(view, {}, { onError: diagnostic => right.push(diagnostic) });
  requests[0].reject(new Error('private'));
  await view.whenSettled(view.initial);
  await turn();
  second.attach(view, {}, { onError: diagnostic => late.push(diagnostic) });
  assert.equal(global.length, 1);
  assert.deepEqual([left, right, late], [[global[0]], [global[0]], [global[0]]]);
  assert.equal(left[0], global[0]);
  assert.equal(late[0], global[0]);
  assert.equal(global[0].error.location, '/query/sources/data');
  assert.equal(global[0].error.cause.code, 'HTTP_ERROR');
  assert.equal(global[0].application, view.initial);
  assert.equal(Object.isFrozen(global[0]), true);
  assert.equal(JSON.stringify(global).includes('private'), false);

  const retried = assert.rejects(view.getQuery('q').retry(), { code: 'HTTP_ERROR' });
  requests[1].reject(new Error('private again'));
  await retried;
  await turn();
  assert.equal(global.length, 2);
  assert.notEqual(global[1], global[0]);
  assert.equal(late[1], global[1]);
});

test('a failed Query is reported when the next queued execution immediately replaces its snapshot', async t => {
  const requests = [];
  const runtime = createRuntime({ componentContracts: [component], requestExecutor() {
    return new Promise((resolve, reject) => requests.push({ resolve, reject }));
  } });
  const live = [], replay = [];
  const renderer = host(runtime, { onError: diagnostic => live.push(diagnostic) });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const view = await runtime.createView(querySource);
  renderer.attach(view, {});
  const queued = view.getQuery('q').refresh();
  requests[0].reject(new Error('first failed'));
  await turn();
  assert.equal(requests.length, 2);
  assert.equal(view.getQuery('q').getSnapshot().status, 'running');
  renderer.attach(view, {}, { onError: diagnostic => replay.push(diagnostic) });
  assert.deepEqual(live.map(diagnostic => diagnostic.phase), ['query']);
  assert.deepEqual(replay, []);
  requests[1].resolve({ status: 200, headers: {}, body: 'ok' });
  await queued;
});

test('node replay sees the recovered projection and a connection added from a callback sees the current occurrence', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const live = [], replay = [], afterRecovery = [];
  const renderer = host(runtime, { onError(diagnostic) {
    live.push(diagnostic);
    renderer.attach(view, {}, { onError: entry => replay.push(entry) });
  } });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const view = await runtime.createView({ render, states: { value: { kind: 'State', schema: true, initial: 'ok' } } });
  const application = await view.updateDefinition({
    ...view.exportDefinition(), render: { ...render, inputs: { text: { '@path': '/states/value' } } },
  });
  await view.whenSettled(application);
  renderer.attach(view, {});
  const cell = view.getState('value');
  cell.write(5);
  assert.equal(live.length, 1);
  assert.equal(replay.length, 1);
  assert.equal(replay[0], live[0]);
  const off = view.subscribe(snapshot => {
    if (!snapshot.roots[0].error) renderer.attach(view, {}, { onError: entry => afterRecovery.push(entry) });
  });
  cell.write('ok');
  off();
  assert.deepEqual(afterRecovery, []);
});

test('prepare diagnostics isolate observers and preserve the error after automatic cleanup', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const diagnostics = [];
  const renderer = host(runtime, { onError(diagnostic) {
    assert.equal(Reflect.set(diagnostic, 'phase', 'render'), false);
    assert.equal(Reflect.set(diagnostic.error.resource, 'id', 'changed'), false);
    return Promise.reject(new Error('observer failed'));
  } });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const screen = renderer.mount({ target: {}, source: { render: { ...render, inputs: { text: 5 } } },
    onError: diagnostic => diagnostics.push(diagnostic),
  });
  await assert.rejects(screen.ready, error => {
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].phase, 'prepare');
    assert.equal(diagnostics[0].error, error);
    assert.equal(error.resource.id, 'Leaf');
    return true;
  });
});

test('a renderer disposed by its first prepare observer skips the screen observer', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const events = [];
  const renderer = host(runtime, { onError() { events.push('renderer'); void renderer.dispose(); } });
  t.after(() => runtime.dispose());
  const screen = renderer.mount({ target: {}, source: { render: { id: 'bad', componentRef: 'Absent' } },
    onError() { events.push('screen'); },
  });
  await assert.rejects(screen.ready, { code: 'REFERENCE_NOT_FOUND' });
  await renderer.dispose();
  assert.deepEqual(events, ['renderer']);
});

test('hosted diagnostics check the connection after reading the current observer and report teardown once', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const events = [];
  let reportDisposal, closing;
  const renderer = host(runtime, {
    onError: diagnostic => events.push(['renderer', diagnostic.phase, diagnostic.nodeId]),
    connect(_view, _target, _options, _onError, connection) {
      reportDisposal = connection.reportDisposal;
      return { whenRendered() {}, dispose() { throw new Error('display cleanup failed'); } };
    },
  });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  const view = await runtime.createView({ render });
  const display = attachHostedView(renderer, view, {}, {}, {
    isOpen: () => true, isRendererOpen: () => true, closeWithRenderer: false,
    getErrorListener() {
      closing ??= display.detach();
      return diagnostic => events.push(['screen', diagnostic.phase, diagnostic.nodeId]);
    },
  });
  reportDisposal(new Error('node cleanup failed'), 'leaf');
  await assert.rejects(closing, { code: 'INTERNAL_ERROR' });
  assert.equal(display.detach(), closing);
  assert.deepEqual(events, [
    ['renderer', 'dispose', 'leaf'],
    ['renderer', 'dispose', undefined],
    ['screen', 'dispose', undefined],
  ]);
});

test('missing references reject preparation with authored positions and a single diagnostic', async t => {
  const leaf = { ...component, spec: { ...component.spec, events: { click: { schema: true } } } };
  const runtime = createRuntime({ componentContracts: [leaf] });
  runtime.registry.registerAction({ kind: 'Action', id: 'increment', spec: {
    ports: { count: { kind: 'State', required: true, schema: { type: 'integer' } } },
  } }, () => assert.fail('the Action must not run'));
  const diagnostics = [];
  const renderer = host(runtime, { onError: diagnostic => diagnostics.push(diagnostic) });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const states = { count: { kind: 'State', schema: { type: 'integer' } } };
  for (const [overrides, location, message, code] of [
    [{ componentRef: 'Absent' }, '/render/componentRef', 'Unknown Component "Absent".'],
    [{ on: { click: { actionRef: 'incremnt' } } }, '/render/on/click/actionRef', 'Unknown Action "incremnt".'],
    [{ on: { clik: { actionRef: 'increment' } } }, '/render/on/clik', 'Unknown event "clik" on Component "Leaf".', 'INVALID_DEFINITION'],
    [{ inputs: { text: { '@path': '/states/coutn' } } }, '/render/inputs/text/@path', 'Unknown State "coutn".'],
    [{ on: { click: { actionRef: 'increment', inputs: { count: { '@path': '/states/coutn' } } } } },
      '/render/on/click/inputs/count/@path', 'Unknown State "coutn".'],
  ]) {
    const screen = renderer.mount({ target: {}, source: { states, render: { ...render, ...overrides } } });
    const expected = { code: code ?? 'REFERENCE_NOT_FOUND', location, message };
    await Promise.all([assert.rejects(screen.ready, expected), assert.rejects(screen.whenRendered(), expected)]);
    assert.equal(diagnostics.length, 1);
    const diagnostic = diagnostics.pop();
    assert.equal(diagnostic.phase, 'prepare');
    const { input, ...error } = diagnostic.error;
    assert.deepEqual(error, expected);
    assert.equal(input, overrides.inputs ? 'text' : overrides.on?.click?.inputs ? 'count' : undefined);
  }
});

test('declared inputs wait and report value errors on their own node after preparation', async t => {
  const runtime = createRuntime({ componentContracts: [
    component, { kind: 'Component', id: 'Group', spec: { slots: { default: {} } } },
  ] });
  const diagnostics = [];
  const renderer = host(runtime, { onError: diagnostic => diagnostics.push(diagnostic) });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const screen = renderer.mount({ target: {}, source: {
    states: { label: { kind: 'State', schema: true } },
    render: { id: 'group', componentRef: 'Group', slots: { default: [
      { ...render, inputs: { text: { '@path': '/states/label' } } }, { ...render, id: 'sibling' },
    ] } },
  } });
  const view = await screen.ready;
  const children = () => view.getSnapshot().roots[0].slots.default;
  assert.deepEqual(children().map(node => node.status), ['pending', 'ready']);
  assert.equal(diagnostics.length, 0);
  const generation = children()[0].generation;
  view.getState('label').write(5);
  assert.deepEqual(children().map(node => node.status), ['error', 'ready']);
  assert.equal(diagnostics.length, 1);
  assert.deepEqual([diagnostics[0].phase, diagnostics[0].nodeId, diagnostics[0].error.code], ['node', 'leaf', 'TYPE_MISMATCH']);
  view.getState('label').write('ready');
  assert.deepEqual(children().map(node => node.status), ['ready', 'ready']);
  assert.equal(children()[0].generation, generation);
  assert.equal(children()[0].inputs.text, 'ready');
});

test('render waits preserve a Core input error without diagnosing the same cause as a render error', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const diagnostics = [];
  const renderer = host(runtime, {
    onError: diagnostic => diagnostics.push(diagnostic),
    connect(view) {
      return { dispose() {}, whenRendered() {
        const node = view.getSnapshot().roots[0];
        if (node.error) throw node.error;
      } };
    },
  });
  t.after(async () => { await renderer.dispose(); await runtime.dispose(); });
  const screen = renderer.mount({ target: {}, source: {
    states: { label: { kind: 'State', schema: true, initial: 'ok' } },
    render: { ...render, inputs: { text: { '@path': '/states/label' } } },
  } });
  const view = await screen.ready;
  await screen.whenRendered();
  view.getState('label').write(5);
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(screen.whenRendered(), { code: 'TYPE_MISMATCH' });
  view.getState('label').write(6);
  await assert.rejects(screen.whenRendered(), { code: 'TYPE_MISMATCH' });
  assert.deepEqual(diagnostics.map(diagnostic => [diagnostic.phase, diagnostic.error.code]), [['node', 'TYPE_MISMATCH']]);
});

test('missing resolver dependencies point to the fetched declaration that uses them', async t => {
  let inner = { id: 'inner', componentRef: 'Missing' };
  const runtime = createRuntime({
    componentContracts: [component],
    resourceResolver(kind, id) {
      if (kind === 'Component' && id === 'Panel') return { kind, id, spec: { render: inner } };
    },
  });
  t.after(() => runtime.dispose());
  const source = { render: { id: 'panel', componentRef: 'Panel' } };
  await assert.rejects(runtime.createView(source), {
    code: 'REFERENCE_NOT_FOUND', message: 'Unknown Component "Missing".',
    location: '/spec/render/componentRef', resource: { kind: 'Component', id: 'Panel' },
  });
  assert.throws(() => runtime.registry.get('Component', 'Panel'), { code: 'REFERENCE_NOT_FOUND' });
  inner = render;
  const view = await runtime.createView(source);
  assert.equal(view.getSnapshot().roots[0].children[0].inputs.text, 'ok');
  assert.equal(runtime.registry.get('Component', 'Panel').id, 'Panel');
});

test('the first render only suppresses an already reported failure with the same identity', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  t.after(() => runtime.dispose());
  for (const same of [true, false]) {
    const events = [];
    const reported = { code: 'INTERNAL_ERROR' };
    const thrown = same ? reported : { code: 'INTERNAL_ERROR' };
    const renderer = host(runtime, { onError: diagnostic => events.push(diagnostic), connect(_view, _target, _options, report) {
      report(reported);
      return { dispose() {}, whenRendered() { throw thrown; } };
    } });
    const display = renderer.mount({ target: {}, source: { render } });
    const view = await display.ready;
    await assert.rejects(display.whenRendered(), { code: 'INTERNAL_ERROR' });
    assert.deepEqual(view.exportDefinition(), { render });
    assert.equal(events.length, same ? 1 : 2);
    assert.ok(events.every(diagnostic => diagnostic.phase === 'render'));
    await renderer.dispose();
  }
});

test('initial URL diagnostics keep their metadata and replay only for the current application', async t => {
  const runtime = createRuntime({ componentContracts: [component] });
  const live = [], replay = [], afterReplacement = [];
  const renderer = host(runtime, { onError: diagnostic => live.push(diagnostic) });
  t.after(async () => { await renderer.dispose(); runtime.dispose(); });
  const screen = renderer.mount({
    target: {},
    source: { render, states: { label: { kind: 'State', schema: { type: 'string' }, initial: 'initial' } } },
    url: {
      adapter: { read: () => 'https://example.test/?label=wrong', subscribe: () => () => {}, writeOwned() {} },
      bindings: [{ state: 'label', key: 'label' }],
    },
  });
  const view = await screen.ready;
  renderer.attach(view, {}, { onError: diagnostic => replay.push(diagnostic) });
  assert.equal(live.length, 1);
  assert.equal(replay[0], live[0]);
  assert.equal(live[0].phase, 'url');
  assert.equal(live[0].error.kind, 'restore');
  assert.equal(live[0].error.key, 'label');
  assert.equal(live[0].application, view.initial);
  await view.replace({ render });
  renderer.attach(view, {}, { onError: diagnostic => afterReplacement.push(diagnostic) });
  assert.deepEqual(afterReplacement, []);
});
