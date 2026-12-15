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
function runtimeFor(t, { functions, ...options }) {
  const registry = createRegistry({ functions });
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

test('a sibling failure stops a queued request even after a slot was handed off', async t => {
  const { runtime, calls, paths } = controlled(t, 2);
  const view = await open(runtime, composite);
  await setImmediate();
  const independent = await open(runtime, single('/independent'));
  await setImmediate();
  assert.deepEqual(paths(), ['/xa', '/xb']);

  // The first completion transfers a slot before the failed plan's await resumes.
  calls[0].reply();
  queueMicrotask(() => calls[1].reject({ code: 'HTTP_ERROR' }));
  const { queryErrors } = await settled(view);
  assert.equal(queryErrors[0].error.code, 'HTTP_ERROR');
  assert.match(queryErrors[0].error.location, /\/sources\/x$/);
  assert.match(queryErrors[0].error.cause.location, /\/sources\/x\/query\/sources\/b$/);
  await setImmediate();
  assert.deepEqual(paths(), ['/xa', '/xb', '/independent']);
  calls[2].reply();
  assert.deepEqual((await settled(independent)).queryErrors, []);
});

test('a child transform failure prevents a queued sibling from replacing the first error', async t => {
  const events = [];
  const runtime = runtimeFor(t, {
    maxConcurrentQueryRequests: 1,
    functions: [{ name: 'failTransform', inputs: [], output: { type: 'number' }, run() {
      events.push('transform');
      throw Error('invalid output');
    } }],
    requestExecutor: ({ request }) => {
      events.push(request.path);
      if (request.path === '/c') throw { code: 'HTTP_ERROR' };
      return Promise.resolve({ body: 1 });
    },
  });
  const view = await open(runtime, query({
    x: { query: { ...single('/a'), transform: { input: { '@call': 'failTransform', args: [] } } } },
    y: { query: query({ b: source('/b'), c: source('/c') }) },
  }));
  const { queryErrors } = await settled(view);
  assert.deepEqual(events, ['/a', '/b', 'transform']);
  assert.equal(queryErrors[0].error.code, 'TYPE_MISMATCH');
  assert.match(queryErrors[0].error.cause.location, /\/sources\/x\/query\/transform\/input$/);
});

test('child port validation stops an admitted sibling before its executor starts', async t => {
  const calls = [];
  const runtime = runtimeFor(t, {
    maxConcurrentQueryRequests: 1,
    requestExecutor: ({ request }) => {
      calls.push(request.path);
      if (request.path === '/b') throw { code: 'HTTP_ERROR' };
      // Align the handoff with the child's asynchronous input evaluation.
      return Promise.resolve({ body: 1 }).then(x => x).then(x => x);
    },
  });
  const port = schema => ({ kind: 'Value', schema, required: true });
  const child = { ports: { v: port({ type: 'number' }) }, sources: {}, transform: { input: 1 } };
  const spec = { ports: { v: port(true) }, ...query({
    a: source('/a'), b: source('/b'), child: { query: child, inputs: { v: { '@path': '/ports/v' } } },
  }) };
  const view = await runtime.createView({
    queries: { results: { query: spec, inputs: { v: 'bad' } } }, render: { id: 'empty', componentRef: 'Empty' },
  });
  const { queryErrors } = await settled(view);
  assert.deepEqual(calls, ['/a']);
  assert.equal(queryErrors[0].error.code, 'TYPE_MISMATCH');
  assert.match(queryErrors[0].error.location, /\/sources\/child$/);
  assert.equal(queryErrors[0].error.cause.code, 'TYPE_MISMATCH');
});

test('response overflow publishes no partial Query data and releases the Runtime slot', { timeout: 3000 }, async t => {
  const runtime = runtimeFor(t, {
    maxConcurrentQueryRequests: 1,
    requestExecutor: createHttpExecutor({ maxResponseBodyBytes: 2,
      transport: async url => new Response(url.pathname === '/large' ? 'abc' : 'ok') }),
  });
  const failed = await open(runtime, query({ first: source('/ok'), second: source('/large') }));
  assert.equal((await settled(failed)).queryErrors[0].error.code, 'LIMIT_EXCEEDED');
  assert.equal(failed.getQuery('results').getSnapshot().data, undefined);
  const next = await open(runtime, single('/ok'));
  await settled(next);
  assert.equal(next.getQuery('results').getSnapshot().data.item, 'ok');
});
