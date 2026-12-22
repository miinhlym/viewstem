import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createHttpExecutor } from '@viewstem/core/http';

const baseUrl = 'https://weather.example.test';
const ref = path => ({ '@path': path });
const key = ref('/secrets/key'), token = ref('/auth/token');
const login = { kind: 'Login', request: { method: 'POST', path: '/login' }, token: ref('/response/body/token') };
const blocked = { code: 'EXECUTION_BLOCKED' };
function plan(params, extra = {}, request = {}) {
  return { version: 1, requestId: 'test', inputs: { format: '${/secrets/key}' },
    datasource: { kind: 'Http', baseUrl, secrets: { key: 'weather', alias: 'weather', admin: 'private' }, ...extra },
    request: { method: 'GET', path: '/forecast', params, ...request } };
}
function fixture(policy, options = {}) {
  const checks = [], decisions = [], reads = [], sends = [];
  const settings = {};
  if (policy !== undefined) settings.allowUrlCredentials = typeof policy === 'function'
    ? c => { decisions.push(c); return policy(c); } : policy;
  const run = createHttpExecutor({
    caller: 'user',
    authorize(c) { checks.push(c.destination); return true; },
    ...settings,
    resolveSecret(id) { reads.push(id); return 'sample'; },
    transport(url, init) { sends.push({ url, init }); return Response.json({ token: 'sample' }); },
    ...options,
  });
  return { run, decisions, reads, sends, checks, counts: () => [checks.length, decisions.length, reads.length, sends.length] };
}

test('only the mapped URL reference is approved, once per send, before resolution', async () => {
  const f = fixture(async c => c.reference === 'weather');
  const p = plan({ a: [key, ref('/secrets/alias')], page: 2 }, { params: { q: key } });
  await Promise.all([f.run(p), f.run(p)]);
  assert.deepEqual(f.counts(), [4, 2, 6, 2]);
  assert.deepEqual(f.decisions[0], { caller: 'user', destination: baseUrl + '/forecast', method: 'GET',
    source: 'secret', reference: 'weather' });
  assert.deepEqual(f.sends[0].url.searchParams.getAll('a'), ['sample', 'sample']);
  const g = fixture(c => c.reference === 'weather');
  await assert.rejects(g.run(plan({ q: key, other: ref('/secrets/admin') })), blocked);
  assert.deepEqual(g.counts(), [1, 2, 1, 0]);
  assert.deepEqual(g.reads, ['weather']);
});

test('denial covers Login params, shared overrides, arrays and evaluated expressions', async () => {
  for (const p of [
    plan({ q: key }), plan({ q: [key] }), plan({ q: 'override' }, { params: { q: key } }),
    plan({ q: { '@call': 'concat', args: ['prefix', key] } }),
    plan({ q: { '@call': 'formatString', args: { value: ref('/ports/format') } } }),
    plan({}, { auth: { ...login, request: { ...login.request, params: { q: key } } } }),
  ]) {
    const f = fixture(false);
    await assert.rejects(f.run(p), blocked);
    assert.deepEqual(f.counts(), [1, 0, 0, 0]);
  }
  const f = fixture(false);
  await assert.rejects(f.run(plan({ q: key }, { headers: { 'X-Key': key } })), blocked);
  assert.deepEqual(f.counts(), [1, 0, 1, 0]);
});

test('resolving a header Secret does not approve its use in the URL', async () => {
  const f = fixture(() => false);
  await assert.rejects(f.run(plan({ q: key }, { headers: { 'X-Key': key } })), blocked);
  assert.deepEqual(f.counts(), [1, 1, 1, 0]);
  assert.deepEqual(f.reads, ['weather']);
  assert.equal(f.decisions[0].reference, 'weather');
});

test('a Login grant is separate from Secret grants and covers the whole auth root', async () => {
  for (const p of [plan(ref('/auth'), { auth: login }), plan({}, { auth: login, params: ref('/auth') }),
    plan({ q: token }, { auth: login })]) {
    const f = fixture(c => c.source === 'secret');
    await assert.rejects(f.run(p), blocked);
    assert.deepEqual(f.counts(), [3, 1, 0, 1]);
    assert.deepEqual(f.decisions, [{ caller: 'user', destination: baseUrl + '/forecast', method: 'GET', source: 'login' }]);
  }
  const g = fixture(() => true);
  await g.run(plan({ a: token, b: token, c: key }, { auth: { ...login, request: { ...login.request, params: { q: key } } } }));
  assert.deepEqual(g.decisions.map(c => c.source), ['secret', 'login', 'secret']);
  assert.deepEqual(g.counts(), [4, 3, 2, 2]);
});

test('restricted addresses cannot use Login even with a params grant', async () => {
  for (const policy of [false, () => true]) {
    for (const field of ['baseUrl', 'path']) {
      const f = fixture(policy);
      await assert.rejects(f.run(plan({}, { auth: login }, { [field]: token })), blocked);
      assert.deepEqual(f.counts(), [2, 0, 0, 1]);
    }
    const g = fixture(policy);
    await g.run(plan({ q: 'sample' }, { baseUrl: token, auth: { ...login, request: { ...login.request, baseUrl } } }, { baseUrl }));
    assert.deepEqual(g.counts(), [4, 0, 0, 2]);
    await assert.rejects(g.run(plan({}, {}, { path: key })), { code: 'REFERENCE_NOT_FOUND' });
    await assert.rejects(g.run(plan({}, { auth: { ...login, request: { ...login.request, params: { q: token } } } })), { code: 'REFERENCE_NOT_FOUND' });
  }
});

test('invalid options and malformed restricted mappings fail before policy or resolution', async () => {
  for (const value of [null, 1, 'yes', {}]) assert.throws(() => fixture(value), { code: 'INVALID_DEFINITION' });
  for (const policy of [false, () => true]) {
    for (const secrets of [null, 'a', ['a'], { 0: 12 }]) {
      const f = fixture(policy);
      await assert.rejects(f.run(plan({ q: ref('/secrets/0') }, { secrets })), { code: 'INVALID_DEFINITION' });
      assert.deepEqual(f.counts(), [1, 0, 0, 0]);
    }
    await assert.rejects(fixture(policy).run(plan({ q: key }, { secrets: {} })), { code: 'REFERENCE_NOT_FOUND' });
  }
});

test('a numeric alias in a Secret record follows the URL policy', async () => {
  const p = plan({ q: ref('/secrets/0') }, { secrets: { 0: 'weather' } });
  const denied = fixture(false);
  await assert.rejects(denied.run(p), blocked);
  assert.deepEqual(denied.counts(), [1, 0, 0, 0]);

  const allowed = fixture(c => c.source === 'secret' && c.reference === 'weather');
  await allowed.run(p);
  assert.deepEqual(allowed.counts(), [2, 1, 1, 1]);
  assert.deepEqual(allowed.reads, ['weather']);
  assert.equal(allowed.sends[0].url.searchParams.get('q'), 'sample');
});

test('policy failure is sanitized and only explicit true approves', async () => {
  for (const policy of [() => false, () => 1, () => { throw { code: 'TIMEOUT', message: 'private' }; },
    async () => { throw new Error('private'); }]) {
    const f = fixture(policy);
    await assert.rejects(f.run(plan({ q: key })), e => {
      assert.deepEqual(e, { code: 'EXECUTION_BLOCKED', message: 'HTTP execution blocked' });
      return true;
    });
    assert.deepEqual(f.counts(), [1, 1, 0, 0]);
  }
});

test('late approval cannot resume a cancelled or expired request', async () => {
  for (const code of ['TIMEOUT', 'CANCELLED']) {
    const controller = new AbortController();
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    let now = 0, expire;
    const f = fixture(() => { started.resolve(); return gate.promise; }, {
      clock: { now: () => now, set(fn) { expire = fn; }, clear() {} }, requestTimeoutMs: 100,
    });
    const task = f.run(plan({ q: key }), { signal: controller.signal });
    await started.promise;
    if (code === 'TIMEOUT') { now = 100; expire(); } else controller.abort();
    await assert.rejects(task, { code });
    gate.resolve(true);
    await setImmediate();
    assert.deepEqual(f.counts(), [1, 1, 0, 0]);
  }
});

test('all authentication layouts preserve legacy behavior unless URL credentials are restricted', async () => {
  const auth = { ...login, request: { ...login.request, body: { password: key } } };
  const bearer = value => ({ '@call': 'concat', args: ['Bearer ', value] });
  const layouts = [
    [{}, 0], [{ headers: { 'X-Key': key } }, 1], [{ params: { k: key } }, 1, true],
    [{ headers: { Authorization: bearer(key) } }, 1],
    [{ auth, headers: { Authorization: bearer(token) } }, 1],
    [{ auth, headers: { 'X-Session': token } }, 1], [{ auth, params: { t: token } }, 1, true],
  ];
  for (const [config, reads, restricted] of layouts) {
    for (const options of [{}, { allowUrlCredentials: undefined }, { allowUrlCredentials: true }, { allowUrlCredentials: false }]) {
      const f = fixture(undefined, options);
      const task = f.run(plan({ page: 1 }, config));
      if (options.allowUrlCredentials === false && restricted) {
        await assert.rejects(task, blocked);
        assert.deepEqual(f.counts(), config.auth ? [3, 0, 1, 1] : [1, 0, 0, 0]);
      } else {
        await task;
        const legs = config.auth ? 2 : 1;
        assert.deepEqual(f.counts(), [2 * legs, 0, reads, legs]);
      }
    }
  }
});

test('destination authorization still runs before policy and after parameter composition', async () => {
  for (const denyAt of [1, 2]) {
    let checks = 0;
    const f = fixture(() => true, { authorize: () => ++checks !== denyAt });
    await assert.rejects(f.run(plan({ q: key })), blocked);
    assert.deepEqual([checks, f.decisions.length, f.reads.length, f.sends.length], [denyAt, denyAt - 1, denyAt - 1, 0]);
  }
  const f = fixture(c => c.destination === baseUrl + '/forecast' && c.method === 'GET' && c.reference === 'weather');
  for (const request of [{ path: '/other' }, { method: 'POST' }]) {
    await assert.rejects(f.run(plan({ q: key }, {}, request)), blocked);
  }
  await f.run({ ...plan({ q: 'sample' }, { auth: { ...login, request: ref('/ports/login') } }),
      inputs: { login: { method: 'POST', path: '/login', params: { q: 'literal' } } } });
  assert.deepEqual(f.counts(), [6, 2, 0, 2]);
});
