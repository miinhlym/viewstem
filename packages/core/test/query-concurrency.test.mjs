import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createRegistry, createRuntime } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';
import { bindTestComponents } from './fixtures/components.mjs';

const source = path => ({
  datasource: { kind: 'Http', baseUrl: 'https://example.test' },
  request: { method: 'GET', path },
});
const query = sources => ({ sources, transform: { input: { '@path': '/sources' } } });
const single = path => query({ item: source(path) });
const composite = query({
  x: { query: query({ a: source('/xa'), b: source('/xb') }) },
  y: { query: query({ a: source('/ya'), b: source('/yb') }) },
});
function runtimeFor(t, options) {
  const registry = createRegistry();
  bindTestComponents(registry, [{ kind: 'Component', id: 'Empty', spec: {} }]);
  const runtime = createRuntime({ registry, ...options });
  t.after(() => runtime.dispose());
  return runtime;
}
const open = (runtime, spec) => runtime.createView({
  queries: { results: { query: spec } }, render: { id: 'empty', componentRef: 'Empty' },
});
const settled = view => view.whenSettled(view.initial);
const action = (runtime, path, signal) => runtime.invokeAction({
  action: { steps: [{ kind: 'Query', spec: single(path) }] }, signal,
});

test('Runtime rejects invalid Query concurrency limits', () => {
  for (const maxConcurrentQueryRequests of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, null, '2']) {
    assert.throws(() => createRuntime({ maxConcurrentQueryRequests }), { code: 'INVALID_DEFINITION' });
  }
});

for (const [limit, capacity, peak] of [[undefined, 4, 4], [undefined, 2, 4], [2, 2, 2], [1, 2, 1]]) {
  test(`nested Query limit ${limit} with HTTP capacity ${capacity}`, { timeout: 3000 }, async t => {
    let active = 0, maximum = 0;
    const paths = [];
    const runtime = runtimeFor(t, {
      maxConcurrentQueryRequests: limit,
      requestExecutor: createHttpExecutor({ transport: async url => {
        paths.push(url.pathname);
        maximum = Math.max(maximum, ++active);
        const overloaded = active > capacity;
        await setImmediate();
        active--;
        return Response.json(url.pathname, { status: overloaded ? 429 : 200 });
      } }),
    });
    const view = await open(runtime, composite);
    const report = await settled(view);
    assert.equal(maximum, peak);
    assert.deepEqual(paths.sort(), ['/xa', '/xb', '/ya', '/yb']);
    const snapshot = view.getQuery('results').getSnapshot();
    if (peak > capacity) {
      assert.equal(report.queryErrors[0].error.code, 'HTTP_ERROR');
      assert.equal(snapshot.status, 'error');
      assert.equal(snapshot.data, undefined);
    } else {
      assert.deepEqual(report.queryErrors, []);
      assert.deepEqual(JSON.parse(JSON.stringify(snapshot.data)), { x: { a: '/xa', b: '/xb' }, y: { a: '/ya', b: '/yb' } });
    }
  });
}

function controlled(t, limit = 1) {
  const calls = [];
  const runtime = runtimeFor(t, {
    maxConcurrentQueryRequests: limit,
    requestExecutor: (plan, { signal }) => new Promise((resolve, reject) => {
      calls.push({ path: plan.request.path, signal, reject, reply: () => resolve({ body: plan.request.path }) });
    }),
  });
  return { runtime, calls, paths: () => calls.map(call => call.path) };
}

test('Views and Action Queries share FIFO slots only within their own Runtime', async t => {
  const { runtime, calls, paths } = controlled(t);
  const other = controlled(t);
  const first = await open(runtime, single('/first'));
  const cancelled = new AbortController();
  const skipped = action(runtime, '/skip', cancelled.signal);
  await setImmediate();
  const second = await open(runtime, single('/second'));
  const last = action(runtime, '/last');
  const separate = await open(other.runtime, single('/separate'));
  await setImmediate();
  assert.deepEqual(paths(), ['/first']);
  assert.deepEqual(other.paths(), ['/separate']);
  cancelled.abort();
  await assert.rejects(skipped, { code: 'CANCELLED' });
  other.calls[0].reply();
  await settled(separate);
  first.dispose();
  await setImmediate();
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(paths(), ['/first', '/second']);
  calls[0].reply(); // An executor ignoring abort must not free the same slot twice.
  await setImmediate();
  assert.equal(calls.length, 2);
  calls[1].reply();
  await settled(second);
  await setImmediate();
  assert.deepEqual(paths(), ['/first', '/second', '/last']);
  calls[2].reply();
  await last;
});

for (const limit of [1, 2]) {
  test(`nested failure cancels active and queued siblings before reuse at limit ${limit}`, async t => {
    const { runtime, calls, paths } = controlled(t, limit);
    const view = await open(runtime, composite);
    await setImmediate();
    const pending = await open(runtime, single('/independent'));
    await setImmediate();
    assert.equal(calls.length, limit);
    const started = paths();
    calls[0].reject({ code: 'EXECUTION_BLOCKED' });
    const report = await settled(view);
    assert.equal(report.queryErrors[0].error.code, 'EXECUTION_BLOCKED');
    assert.equal(view.getQuery('results').getSnapshot().data, undefined);
    await setImmediate();
    assert.deepEqual(paths(), [...started, '/independent']);
    assert.ok(calls.slice(0, limit).every(call => call.signal.aborted));
    calls[limit].reply();
    assert.deepEqual((await settled(pending)).queryErrors, []);
  });
}
