import { bindTestComponents } from './fixtures/components.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, createStateStore } from '@viewstem/core';
import { createRuntime } from './fixtures/runtime-operations.mjs';
import { FakeClock } from './query-fixtures.mjs';
import { memoryUrl, link, tick, withUrlStartBudget } from './fixtures/state/url-adapter.mjs';
const integer = { type: 'integer' }, path = value => ({ '@path': value });
function fixture(endpoint = memoryUrl(), stateStore, options) {
  const registry = createRegistry(); bindTestComponents(registry, [{ kind: 'Component', id: 'Text', spec: { ports: { value: { kind: 'Value', schema: true } } } }]);
  const requests = [], runtime = createRuntime({ registry, ...(stateStore ? { stateStore } : {}), ...options, requestExecutor: async plan => { requests.push(plan); return { status: 200, headers: {}, body: requests.length }; } });
  const view = (initial = 1, extra = {}) => ({ states: { value: { kind: 'State', schema: integer, initial }, ...extra.states }, ...extra,
    render: { id: 'text', componentRef: 'Text', inputs: { value: path('/states/value') } } });
  const url = { adapter: endpoint.adapter, bindings: [{ state: 'value', key: 'owned' }] };
  return { ...endpoint, endpoint, registry, runtime, requests, spec: view, url };
}

test('L02/C11/K18 actual View restores URL before first Query and suppresses initial/restore reactions', async () => {
  const f = fixture(memoryUrl(link({ owned: 2, selected: 8 })));
  f.registry.registerResources([{ kind: 'Query', id: 'q', spec: { ports: { value: { kind: 'Value', schema: integer, required: true }, selected: { kind: 'Value', schema: integer, required: true } }, sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: 'items', params: { value: path('/ports/value'), selected: path('/ports/selected') } } } }, transform: { input: path('/sources/main') } } }]);
  const spec = f.spec(1, { states: { value: { kind: 'State', schema: integer, initial: 1 }, selected: { kind: 'State', schema: integer, initial: 7 } }, reactions: [{ watch: [path('/states/value')], target: path('/states/selected'), value: 0 }], queries: { data: { queryRef: 'q', inputs: { value: path('/states/value'), selected: path('/states/selected') } } } });
  const { view, initialComplete: initial } = await f.runtime.createView({ view: spec, url: { adapter: f.adapter, bindings: [{ state: 'value', key: 'owned' }, { state: 'selected', key: 'selected' }] } }); await initial; await tick();
  assert.equal(view.getState('value').read(), 2); assert.equal(view.getState('selected').read(), 8); assert.equal(f.requests.length, 1); assert.deepEqual({ ...f.requests[0].inputs }, { value: 2, selected: 8 }); assert.equal(f.commits.length, 0);
  f.navigate(link({ owned: 4, selected: 9 })); await tick(); assert.equal(view.getState('selected').read(), 9); assert.deepEqual({ ...f.requests.at(-1).inputs }, { value: 4, selected: 9 }); assert.equal(f.commits.length, 0);
  view.getState('value').write(5); await tick(); assert.equal(view.getState('selected').read(), 0); assert.deepEqual({ ...f.requests.at(-1).inputs }, { value: 5, selected: 0 }); f.runtime.dispose();
});
test('L07/M05 actual View replacement removes old owned keys and uses new initial without reimporting old URL', async () => {
  const f = fixture(memoryUrl('https://example.test/path?owned=8&external=%2f#hash'));
  const { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial; const old = view.getState('value'); assert.equal(old.read(), 8);
  const result = await view.replace({ view: f.spec(3), url: f.url }); await result.initialComplete;
  assert.equal(view.getState('value').read(), 3); assert.throws(() => old.read(), { code: 'CANCELLED' });
  const url = new URL(f.read()); assert.equal(url.searchParams.has('owned'), false); assert.equal(url.searchParams.get('external'), '/'); assert.equal(url.pathname, '/path'); assert.equal(url.hash, '#hash'); assert.equal(f.commits.length, 1); assert.equal(f.commits[0].mode, 'replace');
  view.getState('value').write(4); await tick(); assert.equal(JSON.parse(new URL(f.read()).searchParams.get('owned')), 4); f.runtime.dispose();
});

test('L07 replacement adding URL sync publishes State written during the commit notification', async t => {
  const store = createStateStore();
  const f = fixture(memoryUrl('https://example.test/path?owned=8&external=%2f#hash'), store);
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  await initialComplete;
  const stop = store.subscribe(null, ({ changes }) => {
    if (changes.some(change => change.kind === 'added' && change.target.name === 'value')) {
      view.getState('value').write(9);
    }
  });
  t.after(() => { stop(); f.runtime.dispose(); store.dispose(); });

  const url = { ...f.url, bindings: [{ state: 'value', key: 'owned', history: 'push' }] };
  const replacement = await view.replace({ view: f.spec(3), url });
  await replacement.initialComplete;

  assert.equal(view.getState('value').read(), 9);
  assert.equal(f.read(), 'https://example.test/path?external=%2f&owned=9#hash');
  assert.deepEqual(f.attempts.map(({ patch, options }) => [patch, options.mode]), [[{ owned: '9' }, 'push']]);
});

for (const previousUrl of [false, true]) {
  test(`L07 replacement publishes the latest State after adapter subscription (previous URL: ${previousUrl})`, async t => {
    const store = createStateStore();
    const f = fixture(memoryUrl('https://example.test/path?owned=8&external=%2f#hash'), store);
    let view;
    const adapter = {
      ...f.adapter,
      subscribe(listener) {
        if (view) view.getState('value').write(10);
        return f.adapter.subscribe(listener);
      },
    };
    const url = { adapter, bindings: [{ state: 'value', key: 'owned', history: 'push' }] };
    const initial = await f.runtime.createView({ view: f.spec(1), ...(previousUrl && { url }) });
    view = initial.view;
    await initial.initialComplete;
    const stop = store.subscribe(null, ({ changes }) => {
      if (changes.some(change => change.kind === 'added' && change.target.name === 'value')) view.getState('value').write(9);
    });
    t.after(() => { stop(); f.runtime.dispose(); store.dispose(); });

    const queries = { rows: { query: {
      ports: { value: { kind: 'Value', schema: integer, required: true } },
      sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/rows' } } },
      transform: { input: path('/sources/main') },
    }, inputs: { value: path('/states/value') } } };
    const replacement = await view.replace({ view: f.spec(3, { queries }), url });
    await replacement.initialComplete;

    assert.equal(view.getState('value').read(), 10);
    assert.equal(f.read(), 'https://example.test/path?external=%2f&owned=10#hash');
    assert.deepEqual(f.attempts.map(({ patch, options }) => [patch, options.mode]), [
      ...(previousUrl ? [[{ owned: null }, 'replace']] : []),
      [{ owned: '10' }, 'push'],
    ]);
    assert.deepEqual(f.requests.map(request => request.inputs.value), [10]);
  });
}

test('L07 replacement captures reaction changes and ignores a write of the existing value', async t => {
  const store = createStateStore();
  const f = fixture(memoryUrl(link({ owned: 8 })), store);
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  await initialComplete;
  const stop = store.subscribe(null, ({ changes }) => {
    if (changes.some(change => change.kind === 'added' && change.target.name === 'value')) {
      store.writeBatch([[view.getState('value'), 3], [view.getState('trigger'), 1]]);
    }
  });
  t.after(() => { stop(); f.runtime.dispose(); store.dispose(); });

  const states = Object.fromEntries(Object.entries({ value: 3, trigger: 0, selection: 7 }).map(([name, initial]) =>
    [name, { kind: 'State', schema: integer, initial }]));
  const replacement = await view.replace({
    view: f.spec(3, { states, reactions: [{ watch: [path('/states/trigger')], target: path('/states/selection'), value: 0 }] }),
    url: { adapter: f.adapter, bindings: [
      { state: 'value', key: 'owned', history: 'push' },
      { state: 'trigger', key: 'trigger' },
      { state: 'selection', key: 'selection', history: 'push' },
    ] },
  });
  await replacement.initialComplete;
  assert.equal(view.getState('selection').read(), 0);
  assert.equal(new URL(f.read()).searchParams.get('owned'), '8');
  assert.deepEqual(f.attempts.map(({ patch, options }) => [patch, options.mode]), [[{ trigger: '1', selection: '0' }, 'push']]);
});

test('L07 cancelling during adapter subscription releases the key before the callback returns', async t => {
  const store = createStateStore(), otherStore = createStateStore();
  const f = fixture(memoryUrl(link({ owned: 8 })), store);
  const external = otherStore.createScope().registerState('external', { schema: integer, initial: 1 });
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  await initialComplete;
  let connectAgain, stopCalls = 0, reads = 0;
  const adapter = {
    ...f.adapter,
    read() { reads++; return f.read(); },
    subscribe(listener) {
      const stop = f.adapter.subscribe(listener);
      if (!connectAgain) {
        view.getState('value').write(10);
        view.dispose();
        connectAgain = true;
        otherStore.connectUrl({ adapter, bindings: [{ target: external, key: 'owned' }], restore: false });
        return () => { stopCalls++; stop(); };
      }
      return stop;
    },
  };
  t.after(() => { f.runtime.dispose(); store.dispose(); otherStore.dispose(); });

  const replacement = await view.replace({ view: f.spec(3, { queries: { rows: { query: {
    sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/rows' } } },
    transform: { input: path('/sources/main') },
  } } } }), url: { adapter, bindings: f.url.bindings } });
  await assert.rejects(replacement.initialComplete, { code: 'CANCELLED' });
  assert.equal(stopCalls, 1);
  assert.equal(reads, 0);
  assert.equal(f.attempts.length, 0);
  assert.equal(f.requests.length, 0);
  assert.equal(f.listeners.size, 1);
  external.write(11);
  assert.equal(new URL(f.read()).searchParams.get('owned'), '11');
});

test('L07 replacement releases old-only keys before starting the new adapter subscription', async t => {
  const store = createStateStore(), otherStore = createStateStore();
  const f = fixture(memoryUrl(link({ owned: 8 })), store);
  const external = otherStore.createScope().registerState('external', { schema: integer, initial: 1 });
  let onSubscribe, oldKey, newKeyError;
  const adapter = {
    ...f.adapter,
    subscribe(listener) {
      onSubscribe?.();
      return f.adapter.subscribe(listener);
    },
  };
  const url = { adapter, bindings: f.url.bindings };
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1), url });
  t.after(() => { f.runtime.dispose(); store.dispose(); otherStore.dispose(); });
  await initialComplete;
  onSubscribe = () => {
    onSubscribe = undefined;
    try { otherStore.connectUrl({ adapter, bindings: [{ target: external, key: 'next' }], restore: false }); }
    catch (error) { newKeyError = error.code; }
    oldKey = otherStore.connectUrl({ adapter, bindings: [{ target: external, key: 'owned' }], restore: false });
  };
  const replacement = await view.replace({ view: f.spec(3), url: { adapter, bindings: [{ state: 'value', key: 'next' }] } });
  await replacement.initialComplete;

  assert.equal(newKeyError, 'INVALID_DEFINITION');
  assert.ok(oldKey);
  assert.deepEqual(f.attempts.map(({ patch }) => patch), [{ owned: null }]);
  external.write(11);
  view.getState('value').write(4);
  assert.deepEqual(Object.fromEntries(new URL(f.read()).searchParams), { owned: '11', next: '4' });
});

test('L10 View commit preserves a service URL connection installed during adapter validation', async t => {
  const store = createStateStore();
  const f = fixture(memoryUrl(link({ owned: 8 })), store);
  const serviceUrl = memoryUrl();
  const serviceState = store.createScope().registerState('service', { schema: integer, initial: 1 });
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  t.after(() => { f.runtime.dispose(); store.dispose(); });
  await initialComplete;
  const original = view.getState('value');
  const adapter = {
    ...f.adapter,
    get read() {
      store.connectUrl({ adapter: serviceUrl.adapter, bindings: [{ target: serviceState }], restore: false });
      return f.adapter.read;
    },
  };
  await assert.rejects(view.replace({ view: f.spec(3), url: { adapter, bindings: f.url.bindings } }), { code: 'INVALID_DEFINITION' });

  assert.equal(view.getState('value'), original);
  assert.equal(original.read(), 1);
  assert.equal(f.listeners.size, 0);
  serviceState.write(2);
  assert.equal(new URL(serviceUrl.read()).searchParams.get('p.service'), '2');
});

test('L07 URL connection sees an initial State settled during old URL cleanup', async t => {
  const store = createStateStore(), seed = store.createScope().registerState('seed', { schema: integer });
  const f = fixture(memoryUrl(link({ owned: 8 }), { delayed: true }), store);
  t.after(() => { f.runtime.dispose(); store.dispose(); });
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1), url: f.url });
  await initialComplete;
  const replacement = await view.replace({ view: f.spec(undefined, {
    ports: { seed: { kind: 'State', schema: integer, required: true } },
    states: { value: { kind: 'State', schema: integer, initial: path('/ports/seed') } },
    queries: { rows: { query: { sources: {}, transform: { input: 1 } } } },
  }), url: f.url, inputs: { seed } });
  assert.equal(f.pending.length, 1);
  seed.write(3);
  assert.equal(view.getState('value').read(), 3);
  f.release();
  await replacement.initialComplete;
  assert.equal(view.getQuery('rows').getSnapshot().status, 'success');
  assert.equal(f.attempts.length, 1);
});

test('L07 cleanup failure still completes new View, preserves new baseline and reports error', async () => {
  const f = fixture(memoryUrl('https://example.test/view?owned=8'));
  const { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial; f.failNext();
  const replacement = await view.replace({ view: f.spec(3), url: f.url }); await replacement.initialComplete;
  assert.equal(view.getState('value').read(), 3); assert.equal(new URL(f.read()).searchParams.get('owned'), '8');
  assert.ok(view.getSnapshot().errors.some(error => error.kind === 'replace-cleanup' && error.code === 'HTTP_ERROR'));
  view.getState('value').write(4); await tick(); assert.equal(new URL(f.read()).searchParams.get('owned'), '4'); f.runtime.dispose();
});
test('L07/M05 invalid replacement schema preserves existing tree/state/URL before cleanup', async () => {
  const f = fixture(memoryUrl('https://example.test/view?owned=8'));
  const { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial; const old = view.getState('value'), snapshot = view.getSnapshot(), href = f.read();
  await assert.rejects(view.replace({ view: f.spec('wrong'), url: f.url }), { code: 'INVALID_DEFINITION' });
  assert.equal(view.getState('value'), old); assert.equal(old.read(), 8); assert.equal(view.getSnapshot().generation, snapshot.generation); assert.equal(f.read(), href); assert.equal(f.attempts.length, 0); f.runtime.dispose();
});
const invalidUrlConfigurations = [
  ['adapter', f => ({ adapter: { read: f.adapter.read }, bindings: [{ state: 'value', key: 'owned' }] })],
  ['history', f => ({ ...f.url, bindings: [{ state: 'value', key: 'owned', history: 'invalid' }] })],
  ['duplicate-state', f => ({ ...f.url, bindings: [{ state: 'value', key: 'owned' }, { state: 'value', key: 'second' }] })],
  ['limits', f => ({ ...f.url, limits: { maxValueBytes: 0 } })],
  ['missing-state', f => ({ ...f.url, bindings: [{ state: 'absent', key: 'owned' }] })],
];
for (const [name, invalid] of invalidUrlConfigurations) test(`L07/M05 URL replacement preflight/${name}`, async () => {
  const f = fixture(memoryUrl('https://example.test/view?owned=8')), { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial;
  const old = view.getState('value'), href = f.read();
  await assert.rejects(view.replace({ view: f.spec(3), url: invalid(f) }));
  assert.equal(view.getState('value'), old); assert.equal(old.read(), 8); assert.equal(f.read(), href); assert.equal(f.attempts.length, 0); f.runtime.dispose();
});
test('L09/K20 superseded cleanup checks currentness immediately before actual commit', async () => {
  const f = fixture(memoryUrl('https://example.test/view?owned=8', { delayed: true }));
  const { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial;
  const first = await view.replace({ view: f.spec(2), url: f.url });
  const second = view.replace({ view: f.spec(3), url: f.url });
  await tick();
  assert.equal(f.pending.length, 1);
  assert.equal(view.getState('value').read(), 2);
  assert.equal(f.pending[0].options.isCurrent(), true);
  f.release(0);
  const latest = await second;
  await tick();
  assert.equal(f.pending.length, 1);
  assert.equal(f.pending[0].options.isCurrent(), true);
  f.release(0);
  await latest.initialComplete;
  await first.initialComplete.catch(() => {});
  assert.equal(view.getState('value').read(), 3);
  assert.equal(f.attempts.length, 2);
  assert.equal(f.commits.length, 1);
  f.runtime.dispose();
});

test('L09/K20 disposing View invalidates in-flight cleanup and preserves old URL', async () => {
  const f = fixture(memoryUrl('https://example.test/view?owned=8', { delayed: true }));
  const { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(1), url: f.url }); await initial;
  const replacement = await view.replace({ view: f.spec(2), url: f.url });
  const rejected = assert.rejects(replacement.initialComplete, { code: 'CANCELLED' });
  await tick(); assert.equal(f.pending.length, 1); view.dispose(); assert.equal(f.pending[0].options.isCurrent(), false);
  f.release(); await rejected; assert.equal(f.commits.length, 0); assert.equal(new URL(f.read()).searchParams.get('owned'), '8'); f.runtime.dispose();
});
test('L10/M05 service Store connection rejects View convenience URL before old screen changes', async () => {
  const stateStore = createStateStore(), service = stateStore.createScope(), selected = service.registerState('selected', { schema: integer, initial: 1 }), endpoint = memoryUrl(), shared = stateStore.connectUrl({ adapter: endpoint.adapter, bindings: [{ target: selected }] });
  const f = fixture(endpoint, stateStore), { view, initialComplete: initial } = await f.runtime.createView({ view: f.spec(7) }); await initial; const old = view.getState('value');
  await assert.rejects(view.replace({ view: f.spec(3), url: f.url }), { code: 'INVALID_DEFINITION' });
  assert.equal(view.getState('value'), old); assert.equal(old.read(), 7); assert.equal(selected.read(), 1); assert.equal(f.attempts.length, 0);
  view.dispose(); selected.write(2); await tick(); assert.equal(new URL(f.read()).searchParams.get('p.selected'), '2'); shared.dispose(); service.dispose(); f.runtime.dispose();
});

test('timed-out URL cleanup invalidates late writes and releases the queued update', async t => {
  const clock = new FakeClock();
  const f = fixture(memoryUrl('https://example.test/view?owned=8&keep=%2f', { delayed: true }), undefined,
    { clock, urlCleanupTimeoutMs: 10 });
  t.after(() => f.runtime.dispose());
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1), url: f.url });
  await initialComplete;
  const replacement = await view.replace({ view: f.spec(2), url: f.url });
  const update = view.update(f.spec(3), { states: { value: 5 } });
  await tick();
  assert.equal(f.pending[0].options.isCurrent(), true);
  await clock.advance(10);
  assert.equal(f.pending[0].options.isCurrent(), false);
  f.release();
  const applied = await update;
  await applied.initialComplete;
  await replacement.initialComplete.catch(() => {});
  assert.equal(view.getState('value').read(), 5);
  assert.ok(view.getSnapshot().errors.some(error => error.kind === 'replace-cleanup' && error.code === 'TIMEOUT'));
  assert.equal(new URL(f.read()).searchParams.get('owned'), '8');
  assert.equal(new URL(f.read()).searchParams.get('keep'), '/');
});

for (const feedbackFirst of [true, false]) test(`terminal URL feedback denial preserves View and releases Query readiness (feedback first: ${feedbackFirst})`, async t => {
  const store = createStateStore(), scope = store.createScope(), f = fixture(memoryUrl(link({ owned: 8 })), store);
  const trigger = scope.registerState('round', { schema: integer, initial: 0 });
  const subscribeFeedback = () => store.subscribe(trigger.address, ({ changes }) => {
    if (!changes.length) return;
    if (trigger.read() < 513) trigger.write(trigger.read() + 1);
    else f.navigate(link({ owned: 9 }));
  });
  let stop;
  if (feedbackFirst) stop = subscribeFeedback();
  const queries = { rows: { query: {
    ports: { value: { kind: 'Value', schema: integer, required: true } },
    sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/rows' } } },
    transform: { input: path('/sources/main') },
  }, inputs: { value: path('/states/value') } } };
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1, { queries }), url: f.url });
  await initialComplete;
  if (!feedbackFirst) stop = subscribeFeedback();
  t.after(() => { stop(); f.runtime.dispose(); store.dispose(); });
  trigger.write(1);
  await tick();
  assert.equal(view.getState('value').read(), 8);
  assert.equal(store.getDiagnostics().length, 1);
  assert.equal(JSON.parse(store.getDiagnostics()[0].location).round, 513);
  assert.equal(f.listeners.size, 0);
  assert.deepEqual(view.getSnapshot().errors.filter(item => item.code === 'LIMIT_EXCEEDED').map(item => item.kind), ['connect']);
  view.getState('value').write(11);
  await tick();
  assert.equal(f.requests.at(-1).inputs.value, 11);
  assert.equal(f.attempts.length, 0);
  const replacement = await view.replace({ view: f.spec(3, { queries }), url: f.url });
  await replacement.initialComplete;
  assert.equal(f.listeners.size, 1);
  assert.equal(view.getState('value').read(), 3);
  assert.equal(f.requests.at(-1).inputs.value, 3);
});

test('View startup denial in final adapter write reports connect and runs the next queued update', async t => {
  const store = createStateStore(), scope = store.createScope(), f = fixture(memoryUrl(), store);
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  await initialComplete;
  let listener, queued, stops = 0;
  const adapter = { ...f.adapter,
    subscribe(callback) {
      listener = callback;
      view.getState('value').write(10);
      return () => { stops++; };
    },
    writeOwned(patch, options) {
      const result = f.adapter.writeOwned(patch, options);
      queued = view.update(f.spec(3), { states: { value: 12 } });
      withUrlStartBudget({ store, scope }, 0, () => listener());
      return result;
    },
  };
  t.after(() => { f.runtime.dispose(); store.dispose(); });
  const replacement = await view.replace({ view: f.spec(3), url: { adapter, bindings: f.url.bindings } });
  const applied = await queued;
  await applied.initialComplete;
  await replacement.initialComplete.catch(() => {});
  assert.equal(stops, 1);
  assert.equal(view.getState('value').read(), 12);
  assert.equal(store.getDiagnostics().length, 1);
  assert.deepEqual(view.getSnapshot().errors.filter(item => item.code === 'LIMIT_EXCEEDED').map(item => item.kind), ['connect']);
});

test('View-owned startup ignores adapter signals delivered before subscribe returns', async t => {
  const store = createStateStore(), scope = store.createScope(), f = fixture(memoryUrl(link({ owned: 8 })), store);
  const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1) });
  await initialComplete;
  const adapter = { ...f.adapter, subscribe(listener) {
    withUrlStartBudget({ store, scope }, 0, () => { listener(); listener(); });
    return f.adapter.subscribe(listener);
  } };
  t.after(() => { f.runtime.dispose(); store.dispose(); });
  const replacement = await view.replace({ view: f.spec(3), url: { adapter, bindings: f.url.bindings } });
  await replacement.initialComplete;
  assert.equal(store.getDiagnostics().length, 0);
  assert.equal(view.getState('value').read(), 3);
  assert.equal(f.listeners.size, 1);
});

test('feedback limits preserve final View reconciliation and Query inputs without exempting View listeners', async t => {
  for (const mode of ['fit', 'work', 'rounds']) {
    const store = createStateStore(), scope = store.createScope(), f = fixture(memoryUrl(), store);
    t.after(() => { f.runtime.dispose(); store.dispose(); });
    const probe = scope.registerState('probe', { schema: integer, initial: 0 });
    const queries = { rows: { query: {
      ports: { value: { kind: 'Value', schema: integer, required: true } },
      sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/rows' } } },
      transform: { input: path('/sources/main') },
    }, inputs: { value: path('/states/value') } } };
    const { view, initialComplete } = await f.runtime.createView({ view: f.spec(1, { queries }) });
    await initialComplete;
    const value = view.getState('value');
    let first, denied;
    view.subscribe(snapshot => {
      if (snapshot.roots[0]?.inputs.value !== 7 || mode === 'fit' || denied) return;
      try { probe.write(42); } catch (error) { denied = error; }
    });
    if (mode === 'rounds') {
      const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
      store.subscribe(trigger.address, ({ changes }) => {
        if (!changes.length) return;
        if (trigger.read() < 512) trigger.write(trigger.read() + 1);
        else value.write(7);
      });
      trigger.write(1);
    } else withUrlStartBudget({ store, scope }, 1, () => {
      value.write(7);
      if (mode === 'work') try { probe.write(3); } catch (error) { first = error; }
    });
    assert.equal(view.getSnapshot().roots[0].inputs.value, 7, mode);
    assert.equal(probe.read(), 0);
    if (mode === 'fit') assert.deepEqual(store.getDiagnostics(), []);
    else {
      assert.equal(denied.code, 'LIMIT_EXCEEDED');
      assert.equal(JSON.parse(denied.location).reason, mode);
      if (mode === 'work') assert.equal(denied, first);
      assert.equal(store.getDiagnostics().length, 1);
    }
    await tick();
    assert.equal(f.requests.at(-1).inputs.value, 7);
    assert.deepEqual(view.getSnapshot().errors, []);
    value.write(9);
    assert.equal(view.getSnapshot().roots[0].inputs.value, 9);
  }
});

test('a final accepted View update can create child State and retire it on recovery', async t => {
  const store = createStateStore(), scope = store.createScope(), registry = createRegistry();
  bindTestComponents(registry, [
    { kind: 'Component', id: 'Parent', spec: { slots: { default: {} } } },
    { kind: 'Component', id: 'Leaf', spec: { ports: { n: { kind: 'Value', schema: integer } } } },
  ]);
  registry.registerResources([{ kind: 'Component', id: 'Child', spec: {
    states: { n: { kind: 'State', schema: integer, initial: 12 } },
    render: { id: 'leaf', componentRef: 'Leaf', inputs: { n: path('/states/n') } },
  } }]);
  const runtime = createRuntime({ registry, stateStore: store });
  t.after(() => { runtime.dispose(); store.dispose(); });
  const { view, initialComplete } = await runtime.createView({ view: {
    states: { show: { kind: 'State', schema: { type: 'boolean' }, initial: false } },
    render: { id: 'parent', componentRef: 'Parent', slots: { default: [
      { id: 'child', componentRef: 'Child', when: path('/states/show') },
    ] } },
  } });
  await initialComplete;
  const show = view.getState('show');
  withUrlStartBudget({ store, scope }, 1, () => {
    show.write(true);
    assert.throws(() => show.write(false), { code: 'LIMIT_EXCEEDED' });
  });
  const children = () => view.getSnapshot().roots[0].children;
  assert.equal(children()[0].children[0].inputs.n, 12);
  assert.deepEqual(view.getSnapshot().errors, []);
  show.write(false);
  assert.equal(children().length, 0);
});
