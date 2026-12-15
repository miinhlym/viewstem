import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';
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
const invoke = (runtime, spec = query()) => runtime.invokeAction({ action: { steps: [{ kind: 'Query', spec }] } });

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

test('automatic View queries check both destinations independently of Runtime authorization', async t => {
  for (const denyAt of [1, 2, 0]) {
    const checks = [];
    let sends = 0, actions = 0;
    const http = {
      authorize({ destination }) { return checks.push(destination) !== denyAt; },
      transport() { sends++; return Response.json({}); },
    };
    const runtime = createTestRuntime({
      componentContracts: [{ kind: 'Component', id: 'Leaf', spec: {} }],
      authorize() { actions++; return false; }, http,
    });
    t.after(() => runtime.dispose());
    http.authorize = () => true;
    const view = await runtime.createView({ queries: { result: { query: query() } }, render: { id: 'leaf', componentRef: 'Leaf' } });
    const report = await view.whenSettled(view.initial);
    assert.deepEqual(report.queryErrors.map(item => item.error.code), denyAt ? ['EXECUTION_BLOCKED'] : []);
    assert.deepEqual(checks, [baseUrl + '/data', baseUrl + '/data?page=1'].slice(0, denyAt || 2));
    assert.equal(actions, 0);
    await assert.rejects(invoke(runtime), { code: 'EXECUTION_BLOCKED' });
    assert.equal(actions, 1);
    assert.equal(checks.length, denyAt || 2);
    assert.equal(sends, denyAt ? 0 : 1);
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

test('omitting http preserves public fetch and injected executor behavior', async t => {
  let sends = 0;
  t.mock.method(globalThis, 'fetch', async () => { sends++; return Response.json({}); });
  for (const options of [{}, { requestExecutor: createHttpExecutor({ authorize: () => 1 }) }]) {
    const runtime = createRuntime(options);
    t.after(() => runtime.dispose());
    await invoke(runtime);
  }
  assert.equal(sends, 2);
});
