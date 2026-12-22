import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';
import { createRegistry, createRuntime } from '@viewstem/core';
import { createHttpExecutor, createServerExecutor } from '@viewstem/core/http';
import { createTestRuntime } from './fixtures/components.mjs';

const baseUrl = 'https://example.test';
function query(extra = {}, headers = {}) {
  return {
    sources: { item: {
      datasource: { kind: 'Http', baseUrl, ...extra },
      request: { method: 'GET', path: '/data', params: { page: '1' }, headers },
    } },
    transform: { input: { '@path': '/sources' } },
  };
}
const invoke = (runtime, spec = query(), signal) => runtime.invokeAction({ signal, action: { steps: [{ kind: 'Query', spec }] } });

test('http requires a policy at construction and rejects conflicting options', () => {
  let calls = 0;
  const count = () => ++calls;
  const hooks = { transport: count, resolveSecret: count };
  for (const http of [undefined, null, false, {}, hooks, { ...hooks, authorize: 'private' }]) {
    assert.throws(() => createRuntime({ http }), {
      code: 'INVALID_DEFINITION', location: '/http/authorize', message: 'http.authorize must be a function',
    });
  }
  const settings = { get http() { delete this.http; return hooks; } };
  assert.throws(() => createRuntime(settings), { code: 'INVALID_DEFINITION', location: '/http/authorize' });
  const http = { ...hooks, authorize: count };
  assert.throws(() => createRuntime({ http, requestExecutor: count }), { code: 'INVALID_DEFINITION', location: '/requestExecutor' });
  assert.throws(() => createRuntime({ http: { ...http, requestTimeoutMs: 1 } }), { code: 'INVALID_DEFINITION', location: '/http/requestTimeoutMs' });
  assert.equal(calls, 0);
});

test('Runtime authorization gates Actions but both query paths check HTTP destinations', async t => {
  for (const allowAction of [true, false]) for (const denyAt of [1, 2, 0]) {
    const checks = [];
    let sends = 0, actions = 0;
    const http = {
      authorize({ destination }) { return checks.push(destination) !== denyAt; },
      transport() { sends++; return Response.json({}); },
    };
    const runtime = createTestRuntime({
      componentContracts: [{ kind: 'Component', id: 'Leaf', spec: {} }],
      authorize() { actions++; return allowAction; }, http,
    });
    t.after(() => runtime.dispose());
    http.authorize = () => true;
    const view = await runtime.createView({ queries: { result: { query: query() } }, render: { id: 'leaf', componentRef: 'Leaf' } });
    const report = await view.whenSettled(view.initial);
    assert.deepEqual(report.queryErrors.map(item => item.error.code), denyAt ? ['EXECUTION_BLOCKED'] : []);
    const expected = [baseUrl + '/data', baseUrl + '/data?page=1'].slice(0, denyAt || 2);
    assert.deepEqual(checks, expected);
    assert.equal(actions, 0);
    assert.equal(sends, denyAt ? 0 : 1);

    checks.length = 0;
    sends = 0;
    if (allowAction && !denyAt) await invoke(runtime);
    else await assert.rejects(invoke(runtime), { code: 'EXECUTION_BLOCKED' });
    assert.equal(actions, 1);
    assert.deepEqual(checks, allowAction ? expected : []);
    assert.equal(sends, allowAction && !denyAt ? 1 : 0);
  }
});

test('late HTTP approval cannot resume a cancelled or timed-out Action query', async t => {
  const spec = query({ secrets: { key: 'ref' } }, { 'X-Key': { '@path': '/secrets/key' } });
  for (const stage of [1, 2]) for (const code of ['CANCELLED', 'TIMEOUT']) {
    const entered = Promise.withResolvers();
    const approval = Promise.withResolvers();
    const controller = new AbortController();
    let checks = 0, secrets = 0, sends = 0, now = 0, expire;
    const runtime = createRuntime({ requestTimeoutMs: 30000, http: {
      clock: {
        now: () => now,
        set(callback, delay) { expire = () => { now += delay; callback(); }; return 1; },
        clear() { expire = undefined; },
      },
      authorize() {
        if (++checks !== stage) return true;
        entered.resolve();
        return approval.promise;
      },
      resolveSecret() { secrets++; return 'value'; },
      transport() { sends++; return Response.json({}); },
    } });
    t.after(() => runtime.dispose());
    const pending = invoke(runtime, spec, controller.signal);
    await Promise.race([entered.promise, pending]);
    assert.equal(checks, stage);
    if (code === 'CANCELLED') controller.abort();
    else expire();
    await assert.rejects(pending, { code });
    approval.resolve(true);
    // Drain the policy continuation and any subsequent request microtasks.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(expire, undefined);
    assert.deepEqual([checks, secrets, sends], [stage, stage - 1, 0]);
  }
});

test('HTTP policy throws and rejections do not expose private diagnostics', async t => {
  for (const stage of [1, 2]) for (const asyncFailure of [true, false]) {
    let checks = 0, sends = 0;
    const runtime = createRuntime({ http: {
      authorize() {
        if (++checks !== stage) return true;
        const error = new Error('private-policy-detail');
        if (asyncFailure) return Promise.reject(error);
        throw error;
      },
      transport() { sends++; return Response.json({}); },
    } });
    t.after(() => runtime.dispose());
    await assert.rejects(invoke(runtime), error => {
      assert.equal(error.code, 'HTTP_ERROR');
      assert.doesNotMatch(inspect(error, { showHidden: true, depth: null }), /private-policy-detail/);
      return true;
    });
    assert.deepEqual([checks, sends], [stage, 0]);
  }
});

test('only literal true authorizes each stage of an Action query', async t => {
  let decision, denyAt, checks, sends = 0;
  const runtime = createRuntime({
    authorize: () => true,
    http: {
      authorize: () => ++checks === denyAt ? decision : true,
      transport() { sends++; return Response.json({}); },
    },
  });
  t.after(() => runtime.dispose());
  for (denyAt of [1, 2]) {
    for (decision of [false, 1, 'false', null, undefined, Promise.resolve({}), Promise.resolve(false)]) {
      checks = 0;
      await assert.rejects(invoke(runtime), { code: 'EXECUTION_BLOCKED' });
      assert.equal(checks, denyAt);
      assert.equal(sends, 0);
    }
  }
  checks = 0;
  decision = Promise.resolve(true);
  await invoke(runtime);
  assert.equal(sends, 1);
});

test('Login and data authorize separately with the original caller before secrets and dispatch', async t => {
  const caller = {};
  const spec = query({
    secrets: { key: 'ref' },
    auth: {
      kind: 'Login', request: { method: 'POST', path: '/login', body: { '@path': '/secrets/key' } },
      token: { '@path': '/response/body/token' },
    },
  }, { 'X-Key': { '@path': '/secrets/key' } });
  // Denial phase, secret reads, requests sent. Zero means both requests pass.
  for (const [denyAt, reads, sent] of [[1, 0, 0], [2, 1, 0], [3, 1, 1], [4, 2, 1], [0, 2, 2]]) {
    const checks = [], secrets = [], sends = [], identities = [];
    const runtime = createRuntime({ http: {
      caller,
      async authorize(context) {
        identities.push(context.caller);
        return checks.push([context.method, context.destination]) !== denyAt;
      },
      resolveSecret(ref, context) {
        identities.push(context.caller);
        secrets.push([ref, context.destination]);
        return 'value';
      },
      transport(url) { sends.push(url.pathname); return Response.json({ token: 'ok' }); },
    } });
    t.after(() => runtime.dispose());
    if (denyAt) await assert.rejects(invoke(runtime, spec), { code: 'EXECUTION_BLOCKED' });
    else await invoke(runtime, spec);
    const login = baseUrl + '/login', data = baseUrl + '/data';
    assert.deepEqual(checks, [['POST', login], ['POST', login], ['GET', data], ['GET', data + '?page=1']].slice(0, denyAt || 4));
    assert.deepEqual(secrets, [['ref', login], ['ref', data]].slice(0, reads));
    assert.deepEqual(sends, ['/login', '/data'].slice(0, sent));
    for (const identity of identities) assert.equal(identity, caller);
  }
});

test('http forwards the response limit and HTTP clock with the Runtime timeout', async t => {
  const timers = [];
  const runtime = createRuntime({ requestTimeoutMs: 1234, http: {
    authorize: () => true, maxResponseBodyBytes: 1, transport: () => Response.json({}),
    clock: { now: () => 0, set(fn, delay) { timers.push(delay); return 1; }, clear() {} },
  } });
  t.after(() => runtime.dispose());
  await assert.rejects(invoke(runtime), { code: 'LIMIT_EXCEEDED' });
  assert.deepEqual(timers, [1234]);
});

test('omitting http uses fetch for a public query by default', async t => {
  const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const runtime = createRuntime();
  t.after(() => runtime.dispose());
  await invoke(runtime);
  assert.equal(transport.mock.callCount(), 1);
});

test('omitting http honors the injected executor at both authorization stages', async t => {
  const transport = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const destinations = [];
  const requestExecutor = createHttpExecutor({
    authorize({ destination }) {
      destinations.push(destination);
      return true;
    },
  });
  const runtime = createRuntime({ requestExecutor });
  t.after(() => runtime.dispose());
  await invoke(runtime);
  assert.deepEqual(destinations, [baseUrl + '/data', baseUrl + '/data?page=1']);
  assert.equal(transport.mock.callCount(), 1);
});

// The host owns HTTP parsing and must reject ambiguous input before calling Core.
function catalogAdapter(execute, caller, counts) {
  return async (target, { method = 'GET', body } = {}) => {
    if (method !== 'GET' || body != null || target.length > 256 || !/^\/data\/catalog\/[A-Za-z0-9_-]+(?:\?[A-Za-z0-9_=&-]+)?$/.test(target)) {
      return new Response(null, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
    }
    const url = new URL(target, 'https://app.example.test');
    const params = Object.create(null);
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(params, key)) return new Response(null, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
      params[key] = value;
    }
    counts.calls++;
    try {
      const result = await execute({ datasourceRef: 'catalog', path: url.pathname.slice('/data/catalog'.length), params }, { caller });
      return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch {
      return new Response(null, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
    }
  };
}

test('host rejects ambiguous raw requests before invoking the server executor', async () => {
  const counts = { calls: 0 };
  const adapter = catalogAdapter(() => { throw new Error('must not execute'); }, {}, counts);
  for (const [target, options] of [
    ['/data/catalog/%70roducts', {}], ['/data/catalog//products', {}],
    ['/data/catalog/products?color=red&color=blue', {}],
    ['/data/catalog/products?color=%72ed', {}],
    ['/data/catalog/products?' + 'a'.repeat(257), {}],
    ['/data/catalog/products', { method: 'POST' }], ['/data/catalog/products', { body: 'x' }],
  ]) {
    assert.equal((await adapter(target, options)).status, 400);
  }
  assert.equal(counts.calls, 0);
});

test('public browser queries use the server catalog and never share caller results', async t => {
  const registry = createRegistry();
  registry.registerResources([{ kind: 'Datasource', id: 'catalog', spec: {
    kind: 'Http', baseUrl: 'https://upstream.example.test/api', headers: { 'X-Key': 'server-key' },
  } }]);
  const approvals = [], upstream = [], counts = { calls: 0 }, writes = [];
  const execute = createServerExecutor({ registry, datasources: { catalog: {
    '/products': { ports: { color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } } }, select: (body, { caller }) => body.filter(row => row.owner === caller) },
    '/categories': { select: (body, { caller }) => body.filter(row => row.owner === caller) },
  } }, authorize: context => { approvals.push(context); return context.caller !== 'denied'; },
  http: { authorize: () => true, maxResponseBodyBytes: 4096, transport(url, init) {
    upstream.push([url.toString(), new Headers(init.headers).get('x-key')]);
    return Response.json([{ owner: 'alice' }, { owner: 'bob' }]);
  } }, requestTimeoutMs: 5000 });
  const publicSource = { kind: 'Http', baseUrl: 'https://app.example.test/data/catalog' };
  const spec = {
    ports: {
      color: { kind: 'Value', schema: { type: 'string' }, default: 'red' },
      privateNote: { kind: 'Value', schema: { type: 'string' }, default: 'local-only' },
    },
    sources: {
      products: { datasourceRef: 'catalog', request: {
        method: 'GET', path: '/products', params: { color: { '@path': '/ports/color' } },
      } },
      categories: { datasourceRef: 'catalog', request: { method: 'GET', path: '/categories' } },
    },
    transform: { input: { '@path': '/sources' } },
  };
  const nested = {
    sources: { lookup: { queryRef: 'lookup' } },
    transform: { input: { '@path': '/sources/lookup' } },
  };
  for (const caller of ['alice', 'bob', 'denied']) {
    const adapter = catalogAdapter(execute, caller, counts);
    const ingress = [];
    const runtime = createTestRuntime({
      resources: [
        { kind: 'Datasource', id: 'catalog', spec: publicSource },
        { kind: 'Query', id: 'lookup', spec },
      ],
      componentContracts: [{ kind: 'Component', id: 'Leaf', spec: {} }],
      http: { authorize: () => true, async transport(url, init) {
        ingress.push([url.href, init.method, init.body]);
        const response = await adapter(url.pathname + url.search, init);
        if (!response.headers.get('cache-control')?.includes('no-store')) writes.push(url.href);
        return response;
      } },
    });
    t.after(() => runtime.dispose());
    if (caller === 'denied') {
      await assert.rejects(invoke(runtime, spec), { code: 'HTTP_ERROR' });
      continue;
    }
    const view = await runtime.createView({
      queries: { result: { query: nested } }, render: { id: 'leaf', componentRef: 'Leaf' },
    });
    assert.deepEqual((await view.whenSettled(view.initial)).queryErrors, []);
    const data = view.getQuery('result').getSnapshot().data;
    assert.deepEqual(data.products.map(row => row.owner), [caller]);
    assert.deepEqual(data.categories.map(row => row.owner), [caller]);
    assert.deepEqual(ingress.sort(), [
      [publicSource.baseUrl + '/categories', 'GET', undefined],
      [publicSource.baseUrl + '/products?color=red', 'GET', undefined],
    ]);
    await invoke(runtime, { sources: { item: { datasource: publicSource, request: {
      method: 'GET', path: '/categories', params: { unused: null },
    } } }, transform: { input: { '@path': '/sources/item' } } });
    assert.deepEqual(ingress.at(-1), [publicSource.baseUrl + '/categories', 'GET', undefined]);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual([...new Set(approvals.map(item => item.caller))], ['alice', 'bob', 'denied']);
  assert.equal(upstream.length, 6);
  assert.equal(upstream.filter(([url]) => url.endsWith('/products?color=red')).length, 2);
  for (const [url, key] of upstream) {
    assert.ok(['https://upstream.example.test/api/products?color=red', 'https://upstream.example.test/api/categories'].includes(url));
    assert.equal(key, 'server-key');
  }
});

const credentialQuery = () => query({ secrets: { key: 'weather' }, params: { id: { '@path': '/secrets/key' } } });

test('Runtime snapshots inherited and nonenumerable URL policies for Actions and automatic Queries', async t => {
  for (const inherited of [false, true]) for (const allow of [false, true]) {
    let reads = 0, sends = 0;
    const policy = Object.defineProperty({}, 'allowUrlCredentials', { get() {
      reads++;
      return allow ? c => c.caller === 'user' && c.reference === 'weather' : false;
    } });
    const http = Object.assign(inherited ? Object.create(policy) : policy, {
      caller: 'user', authorize: () => true, resolveSecret: () => 'sample',
      transport() { sends++; return Response.json({}); },
    });
    const runtime = createTestRuntime({ componentContracts: [{ kind: 'Component', id: 'Leaf', spec: {} }], http });
    t.after(() => runtime.dispose());
    const view = await runtime.createView({ queries: { result: { query: credentialQuery() } }, render: { id: 'leaf', componentRef: 'Leaf' } });
    const report = await view.whenSettled(view.initial);
    assert.deepEqual(report.queryErrors.map(item => item.error.code), allow ? [] : ['EXECUTION_BLOCKED']);
    if (allow) await invoke(runtime, credentialQuery());
    else await assert.rejects(invoke(runtime, credentialQuery()), { code: 'EXECUTION_BLOCKED' });
    assert.deepEqual([reads, sends], [1, allow ? 2 : 0]);
  }
});

test('cancelling pending URL approval releases the Runtime slot for an independent Query', { timeout: 3000 }, async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let sends = 0, resolutions = 0;
  const runtime = createTestRuntime({ maxConcurrentQueryRequests: 1, http: {
    authorize: () => true,
    allowUrlCredentials() { started.resolve(); return gate.promise; },
    resolveSecret() { resolutions++; return 'sample'; },
    transport() { sends++; return Response.json({}); },
  } });
  t.after(() => runtime.dispose());
  const controller = new AbortController();
  const active = invoke(runtime, credentialQuery(), controller.signal);
  await started.promise;
  const control = invoke(runtime);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends, 0);
  controller.abort();
  await assert.rejects(active, { code: 'CANCELLED' });
  await control;
  gate.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([resolutions, sends], [0, 1]);
});
