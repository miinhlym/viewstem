import { runInNewContext } from 'node:vm';
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { getEventListeners } from 'node:events';
import { createHttpExecutor as createHttpProbe } from '@viewstem/core/http';

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
class Clock {
  time = 0;
  timers = new Map();
  next = 0;
  now = () => this.time;
  set = (fn, ms) => { const id = ++this.next; this.timers.set(id, { at: this.time + ms, fn, ms }); return id; };
  clear = id => this.timers.delete(id);
  advance(ms) {
    const target = this.time + ms;
    for (;;) {
      const next = [...this.timers].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.time = next[1].at;
      this.timers.delete(next[0]);
      next[1].fn();
    }
    this.time = target;
  }
}
const fixtureSecret = 'fixture-secret-not-a-real-credential';
const loginPrivate = 'fixture-private-login-field';
const publicCaller = Object.freeze({ user: 'fixture-trusted-user' });
const ref = path => ({ '@path': path });
const bearer = { '@call': 'concat', args: ['Bearer ', ref('/auth/token')] };

async function fixture(config = {}) {
  const seen = [];
  const waiting = [];
  const releases = [];
  let token = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://fixture.invalid');
    seen.push({ path: url.pathname, query: [...url.searchParams], headers: req.headers, body, method: req.method });
    for (const waiter of waiting) if (seen.length >= waiter.count) waiter.resolve();
    const isLogin = url.pathname.endsWith('/login');
    const behavior = isLogin ? config.login ?? {} : config.data ?? {};
    if (behavior.hold) {
      const gate = deferred();
      releases.push(gate.resolve);
      await gate.promise;
    }
    const payload = isLogin ? { token: `fixture-token-${++token}`, private: loginPrivate }
      : behavior.echoHeader ? { echoedCredential: req.headers[behavior.echoHeader] } : { ok: true };
    res.writeHead(behavior.status ?? 200, {
      'content-type': behavior.type ?? 'application/json',
      ...(behavior.redirect ? { location: '/redirect-target' } : {}),
      ...behavior.headers,
    });
    if (behavior.holdBody) {
      res.flushHeaders();
      const gate = deferred();
      releases.push(gate.resolve);
      await gate.promise;
    }
    if (!res.destroyed) res.end(own(behavior, 'raw') ? behavior.raw : JSON.stringify(own(behavior, 'json') ? behavior.json : payload));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const origin = new URL(baseUrl).origin;
  const clock = new Clock();
  const secretCalls = [];
  const environment = {
    clock, caller: publicCaller,
    authorize: ({ caller, destination }) => caller === publicCaller && new URL(destination).origin === origin && new URL(destination).pathname.startsWith('/v1/'),
    resolveSecret: async (reference, context) => { secretCalls.push({ reference, ...context }); return fixtureSecret; },
  };
  const basePlan = () => ({ version: 1, requestId: 'fixture-call', datasource: { kind: 'Http', baseUrl }, request: { method: 'GET', path: '/data' }, inputs: { name: 'fixture-input' } });
  function loginPlan() {
    const plan = basePlan();
    plan.datasource.secrets = { password: 'fixture-reference' };
    plan.datasource.auth = {
      kind: 'Login', request: { method: 'POST', path: '/login', body: { password: ref('/secrets/password'), name: ref('/ports/name') } },
      token: ref('/response/body/token'),
    };
    plan.datasource.headers = { Authorization: bearer, 'X-Outer': 'outer' };
    plan.datasource.params = { outer: 'value' };
    return plan;
  }
  return {
    baseUrl, seen, clock, secretCalls, environment, basePlan, loginPlan, evidence: {},
    execute: options => createHttpProbe({ ...environment, ...options }),
    async waitFor(count) {
      if (seen.length >= count) return;
      let watchdog;
      try {
        await Promise.race([new Promise(resolve => waiting.push({ count, resolve })), new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error('Fixture did not receive request')), 5000); })]);
      } finally { clearTimeout(watchdog); }
    },
    release() { for (const release of releases.splice(0)) release(); },
    async close() {
      for (const release of releases.splice(0)) release();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const settle = promise => promise.then(value => ({ value }), error => ({ error }));
function errorIs(outcome, code) {
  assert.equal(outcome.error?.code, code);
  assert.deepEqual(Object.keys(outcome.error).sort(), ['code', 'message']);
  const serialized = JSON.stringify(outcome);
  for (const marker of [fixtureSecret, loginPrivate, 'fixture-token-', 'fixture-input']) assert.equal(serialized.includes(marker), false);
}
const cases = [];
const test = (id, config, run) => cases.push({ id, config, run });

test('P01-public-methods-and-current-definition', {}, async f => {
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const plan = f.basePlan(); plan.request.method = method;
    const result = await f.execute()(plan);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, method === 'HEAD' ? null : { ok: true });
  }
  assert.deepEqual(f.seen.map(item => item.method), ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
});
test('P02-secret-without-login', {}, async f => {
  const plan = f.basePlan(); plan.datasource.secrets = { key: 'fixture-reference' };
  plan.datasource.headers = { 'X-API-Key': ref('/secrets/key') };
  const result = await f.execute()(plan);
  assert.equal(f.seen[0].headers['x-api-key'], fixtureSecret);
  assert.equal(f.secretCalls[0].caller, publicCaller);
  assert.equal(f.secretCalls[0].destination, `${f.baseUrl}/data`);
  assert.equal(JSON.stringify(result).includes(fixtureSecret), false);
});
test('P03-login-isolation-and-request-overrides', {}, async f => {
  const plan = f.loginPlan();
  plan.request.headers = { 'x-outer': null, Authorization: 'fixture-request-override' };
  plan.request.params = { outer: null, empty: '', list: [true, 0, 'a b'] };
  const result = await f.execute()(plan);
  assert.deepEqual(result.body, { ok: true });
  const [login, api] = f.seen;
  assert.equal(login.path, '/v1/login');
  assert.equal(login.headers.authorization, undefined);
  assert.equal(login.headers['x-outer'], undefined);
  assert.deepEqual(login.query, []);
  assert.deepEqual(JSON.parse(login.body), { password: fixtureSecret, name: 'fixture-input' });
  assert.equal(api.headers.authorization, 'fixture-request-override');
  assert.equal(api.headers['x-outer'], undefined);
  assert.deepEqual(api.query, [['empty', ''], ['list', 'true'], ['list', '0'], ['list', 'a b']]);
  assert.equal(JSON.stringify(result).includes(loginPrivate), false);
});
test('P04-concurrent-login-no-sharing', {}, async f => {
  const execute = f.execute();
  await Promise.all([execute(f.loginPlan()), execute(f.loginPlan()), execute(f.loginPlan())]);
  assert.equal(f.seen.filter(item => item.path.endsWith('/login')).length, 3);
  assert.equal(new Set(f.seen.filter(item => item.path.endsWith('/data')).map(item => item.headers.authorization)).size, 3);
  await execute(f.loginPlan());
  assert.equal(f.seen.filter(item => item.path.endsWith('/login')).length, 4);
});
for (const [name, json] of [['missing', {}], ['number', { token: 42 }], ['empty', { token: '' }], ['control', { token: 'bad\r\ntoken' }]]) {
  test(`P05-invalid-token-${name}`, { login: { json } }, async f => {
    const outcome = await settle(f.execute()(f.loginPlan()));
    errorIs(outcome, name === 'missing' ? 'INPUT_NOT_READY' : 'HTTP_ERROR');
    assert.equal(f.seen.length, 1);
  });
}
for (const [name, login] of [['failure', { status: 401, raw: fixtureSecret }], ['redirect', { status: 302, redirect: true }]]) {
  test(`P06-login-${name}`, { login }, async f => { errorIs(await settle(f.execute()(f.loginPlan())), 'HTTP_ERROR'); assert.equal(f.seen.length, 1); });
}
test('P07-authority-not-from-plan', {}, async f => {
  const plan = f.loginPlan(); plan.caller = publicCaller;
  errorIs(await settle(f.execute({ caller: { user: 'untrusted' } })(plan)), 'EXECUTION_BLOCKED');
  assert.equal(f.seen.length, 0); assert.equal(f.secretCalls.length, 0);
  plan.datasource.auth.request.path = '/unauthorized';
  errorIs(await settle(f.execute({ authorize: () => false })(plan)), 'EXECUTION_BLOCKED');
  assert.equal(f.seen.length, 0);
});
for (const location of ['datasource', 'request', 'login']) {
  test(`P08-reserved-name-before-login-${location}`, {}, async f => {
    const plan = f.loginPlan();
    const target = location === 'login' ? plan.datasource.auth.request : plan[location];
    target.headers = { Host: null };
    errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
    assert.equal(f.seen.length, 0); assert.equal(f.secretCalls.length, 0);
  });
}
test('P09-timeout-during-login', { login: { hold: true } }, async f => {
  const pending = settle(f.execute({ requestTimeoutMs: 1000 })(f.loginPlan()));
  await f.waitFor(1); f.clock.advance(1000);
  errorIs(await pending, 'TIMEOUT'); f.release();
  assert.equal(f.seen.length, 1); assert.equal(f.clock.timers.size, 0);
});
test('P10-one-budget-login-plus-api', { login: { hold: true }, data: { hold: true } }, async f => {
  const pending = settle(f.execute({ requestTimeoutMs: 1000 })(f.loginPlan()));
  await f.waitFor(1); f.clock.advance(700); f.release();
  await f.waitFor(2); f.clock.advance(300);
  errorIs(await pending, 'TIMEOUT'); assert.equal(f.clock.timers.size, 0);
});
test('P11-cancel-before-start', {}, async f => {
  const controller = new AbortController(); controller.abort(new Error(fixtureSecret));
  errorIs(await settle(f.execute()(f.loginPlan(), { signal: controller.signal })), 'CANCELLED');
  assert.equal(f.seen.length, 0); assert.equal(f.secretCalls.length, 0);
});
for (const stage of ['login', 'data']) {
  test(`P12-cancel-${stage}`, { [stage]: { hold: true } }, async f => {
    const controller = new AbortController();
    const pending = settle(f.execute()(f.loginPlan(), { signal: controller.signal }));
    await f.waitFor(stage === 'login' ? 1 : 2); controller.abort();
    errorIs(await pending, 'CANCELLED'); assert.equal(f.clock.timers.size, 0);
  });
}
test('P13-ignore-abort-late-login-no-api', { login: { hold: true } }, async f => {
  const controller = new AbortController();
  const transported = deferred();
  let transportCalls = 0;
  const transport = async (url, options) => {
    transportCalls++;
    const response = await fetch(url, { ...options, signal: undefined });
    transported.resolve();
    return response;
  };
  const pending = settle(f.execute({ transport })(f.loginPlan(), { signal: controller.signal }));
  await f.waitFor(1); controller.abort(); errorIs(await pending, 'CANCELLED');
  f.release(); await transported.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(transportCalls, 1); assert.equal(f.seen.length, 1);
});
test('P14-cancel-during-secret-resolution', {}, async f => {
  const controller = new AbortController(); const started = deferred(); const gate = deferred();
  const pending = settle(f.execute({ resolveSecret: async () => { started.resolve(); await gate.promise; return fixtureSecret; } })(f.loginPlan(), { signal: controller.signal }));
  await started.promise; controller.abort(); errorIs(await pending, 'CANCELLED');
  gate.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.seen.length, 0);
});
test('P15-timeout-in-response-body', { data: { holdBody: true } }, async f => {
  const pending = settle(f.execute({ requestTimeoutMs: 1000 })(f.basePlan()));
  await f.waitFor(1); f.clock.advance(1000);
  errorIs(await pending, 'TIMEOUT');
});
test('P16-large-timeout-is-chunked', { data: { hold: true } }, async f => {
  const timeout = 2147483648;
  const pending = settle(f.execute({ requestTimeoutMs: timeout })(f.basePlan()));
  await f.waitFor(1); f.clock.advance(timeout - 1);
  assert.equal(f.clock.timers.size, 1); assert.equal([...f.clock.timers.values()][0].ms, 1);
  f.clock.advance(1); errorIs(await pending, 'TIMEOUT');
});
test('clock setup failures are sanitized and release the abort listener', {}, async f => {
  for (const method of ['now', 'set']) {
    const controller = new AbortController();
    const clock = { now: f.clock.now, set: f.clock.set, clear: f.clock.clear, [method]() { throw Error(fixtureSecret); } };
    errorIs(await settle(f.execute({ clock })(f.basePlan(), { signal: controller.signal })), 'HTTP_ERROR');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
  const controller = new AbortController();
  const clock = { now: f.clock.now, set() { controller.abort(); throw Error(fixtureSecret); }, clear: f.clock.clear };
  errorIs(await settle(f.execute({ clock })(f.basePlan(), { signal: controller.signal })), 'CANCELLED');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal(f.seen.length, 0);
  assert.equal(f.clock.timers.size, 0);
});
test('a clock failure when rearming settles and aborts the outstanding transport', {}, async f => {
  let sets = 0;
  const clock = {
    now: f.clock.now, clear: f.clock.clear,
    set(callback, ms) {
      if (++sets > 1) throw Error(fixtureSecret);
      return f.clock.set(callback, ms);
    },
  };
  const started = deferred(), release = deferred();
  const pending = settle(f.execute({
    clock, requestTimeoutMs: 2147483648,
    transport(_url, { signal }) { started.resolve(signal); return release.promise; },
  })(f.basePlan()));
  const signal = await started.promise;
  f.clock.advance(2147483647);
  errorIs(await pending, 'HTTP_ERROR');
  assert.equal(signal.aborted, true);
  assert.equal(f.clock.timers.size, 0);
  release.resolve(new Response(null, { status: 204 }));
});
for (const outcome of ['success', 'HTTP_ERROR', 'TIMEOUT', 'CANCELLED']) {
  test(`clock cleanup failures preserve ${outcome} and release execution resources`, {}, async f => {
    const controller = new AbortController();
    const started = deferred(), release = deferred();
    const clock = {
      now: f.clock.now, set: f.clock.set,
      clear(token) { f.clock.clear(token); throw Error(fixtureSecret); },
    };
    const execute = f.execute({
      clock, requestTimeoutMs: 1000,
      transport(_url, { signal }) { started.resolve(signal); return release.promise; },
    });
    const pending = settle(execute(f.basePlan(), { signal: controller.signal }));
    const requestSignal = await started.promise;
    if (outcome === 'TIMEOUT') f.clock.advance(1000);
    else if (outcome === 'CANCELLED') controller.abort();
    else release.resolve(new Response(null, { status: outcome === 'success' ? 204 : 500 }));
    const result = await pending;
    if (outcome === 'success') assert.deepEqual(result.value, { status: 204, headers: {}, body: null });
    else errorIs(result, outcome);
    assert.equal(requestSignal.aborted, true);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(f.clock.timers.size, 0);
    release.resolve(new Response(null, { status: 204 }));
  });
}
test('P17-body-encodings', {}, async f => {
  for (const [value, contentType, expected] of [[undefined, undefined, ''], [null, undefined, 'null'], ['abc', undefined, 'abc'], ['abc', 'application/json', '"abc"'], [{ a: ['', '한글'], skip: null }, 'application/x-www-form-urlencoded', 'a=&a=%ED%95%9C%EA%B8%80']]) {
    const plan = f.basePlan(); plan.request.method = 'POST';
    if (value !== undefined) plan.request.body = value;
    if (contentType) plan.request.headers = { 'Content-Type': contentType };
    await f.execute()(plan); assert.equal(f.seen.at(-1).body, expected);
  }
});
for (const [name, data] of [['redirect', { status: 302, redirect: true }], ['failure', { status: 500, raw: fixtureSecret }], ['invalid-json', { raw: '{invalid' }], ['non-finite-json', { raw: '{"value":1e309}' }], ['binary', { type: 'application/octet-stream', raw: 'binary' }]]) {
  test(`P18-response-${name}`, { data }, async f => { errorIs(await settle(f.execute()(f.basePlan())), 'HTTP_ERROR'); assert.equal(f.seen.length, 1); });
}
for (const status of [204, 205]) {
  test(`P19-empty-response-${status}`, { data: { status, type: 'application/octet-stream', raw: '' } }, async f => { assert.equal((await f.execute()(f.basePlan())).body, null); });
}
test('P20-transport-error-sanitized', {}, async f => {
  errorIs(await settle(f.execute({ transport: async () => { const error = new Error(fixtureSecret); error.stack = loginPrivate; throw error; } })(f.basePlan())), 'HTTP_ERROR');
  assert.equal(f.seen.length, 0);
});
test('P21-upstream-reflected-secret', { data: { echoHeader: 'x-api-key' } }, async f => {
  const plan = f.basePlan();
  plan.datasource.secrets = { key: 'fixture-reference' };
  plan.datasource.headers = { 'X-API-Key': ref('/secrets/key') };
  const outcome = await settle(f.execute()(plan));
  assert.equal(f.seen.length, 1);
  assert.equal(f.seen[0].headers['x-api-key'], fixtureSecret);
  // U21: API response content belongs to the API. No default secret substring filter.
  assert.equal(outcome.error, undefined);
  assert.deepEqual(outcome.value.body, { echoedCredential: fixtureSecret });
  assert.deepEqual(Object.keys(outcome.value).sort(), ['body', 'headers', 'status']);
  assert.equal(JSON.stringify(outcome.value.headers).includes(fixtureSecret), false);
});
test('P22-api-response-headers-belong-to-api', { data: { headers: { 'x-api-output': fixtureSecret } } }, async f => {
  const plan = f.basePlan(); plan.datasource.secrets = { key: 'fixture-reference' };
  plan.datasource.headers = { 'X-API-Key': ref('/secrets/key') };
  const result = await f.execute()(plan);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(result.headers['x-api-output'], fixtureSecret);
  assert.equal(f.seen[0].headers['x-api-key'], fixtureSecret);
});
test('P23-internal-login-data-not-added-or-logged', { login: { headers: { 'x-login-private': loginPrivate } } }, async f => {
  const plan = f.loginPlan();
  const before = structuredClone(plan);
  const logs = [];
  const originals = Object.fromEntries(['log', 'warn', 'error', 'debug', 'info'].map(key => [key, console[key]]));
  let result;
  try {
    for (const key of Object.keys(originals)) console[key] = (...args) => logs.push(args);
    result = await f.execute()(plan);
  } finally { for (const [key, fn] of Object.entries(originals)) console[key] = fn; }
  assert.deepEqual(Object.keys(result).sort(), ['body', 'headers', 'status']);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(result.headers['x-login-private'], undefined);
  for (const marker of [fixtureSecret, loginPrivate, 'fixture-token-']) {
    assert.equal(JSON.stringify(result).includes(marker), false);
    assert.equal(JSON.stringify(logs).includes(marker), false);
  }
  assert.deepEqual(plan, before);
});
for (const source of ['authorize', 'resolveSecret']) {
  test(`P24-${source}-error-sanitized`, {}, async f => {
    const error = new Error(fixtureSecret, { cause: new Error(loginPrivate) });
    error.code = 'EXECUTION_BLOCKED'; error.request = { token: 'fixture-token-private' };
    const outcome = await settle(f.execute({ [source]: async () => { throw error; } })(f.loginPlan()));
    errorIs(outcome, 'EXECUTION_BLOCKED');
    assert.equal(f.seen.length, 0);
  });
}
test('P25-denied-secret-reference-no-transport', {}, async f => {
  const plan = f.loginPlan(); plan.datasource.secrets.password = 'fixture-forbidden-reference';
  let resolverCalls = 0;
  const resolveSecret = async (reference, { caller, destination }) => {
    resolverCalls++;
    assert.equal(caller, publicCaller); assert.equal(destination, `${f.baseUrl}/login`);
    if (reference !== 'fixture-reference') throw { code: 'EXECUTION_BLOCKED', message: fixtureSecret };
    return fixtureSecret;
  };
  errorIs(await settle(f.execute({ resolveSecret })(plan)), 'EXECUTION_BLOCKED');
  assert.equal(resolverCalls, 1); assert.equal(f.seen.length, 0);
});
for (const stage of ['login', 'data']) {
  test(`P26-denied-destination-${stage}`, {}, async f => {
    const plan = f.loginPlan();
    const target = stage === 'login' ? plan.datasource.auth.request : plan.request;
    target.baseUrl = 'https://not-authorized.invalid';
    let forbiddenTransports = 0;
    const transport = (url, options) => {
      // Any guard failure is observed without connecting to an external service.
      if (new URL(url).origin !== new URL(f.baseUrl).origin) {
        forbiddenTransports++;
        throw new Error('Fixture blocked external transport');
      }
      return fetch(url, options);
    };
    errorIs(await settle(f.execute({ transport })(plan)), 'EXECUTION_BLOCKED');
    assert.equal(forbiddenTransports, 0);
    assert.equal(f.seen.length, stage === 'login' ? 0 : 1);
    assert.equal(f.secretCalls.length, stage === 'login' ? 0 : 1);
  });
}
test('P27-denied-path-on-allowed-origin', {}, async f => {
  const plan = f.basePlan(); plan.request.path = '/private';
  plan.datasource.secrets = { key: 'fixture-reference' };
  plan.datasource.headers = { 'X-API-Key': ref('/secrets/key') };
  const authorize = ({ caller, destination }) => caller === publicCaller && destination === `${f.baseUrl}/data`;
  errorIs(await settle(f.execute({ authorize })(plan)), 'EXECUTION_BLOCKED');
  assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
});
test('P28-final-query-policy-denial', {}, async f => {
  const plan = f.basePlan(); plan.request.params = { tenant: 'forbidden' };
  const authorize = ({ destination }) => destination === `${f.baseUrl}/data`;
  errorIs(await settle(f.execute({ authorize })(plan)), 'EXECUTION_BLOCKED');
  assert.equal(f.seen.length, 0);
});
for (const [stage, forbiddenPath] of [
  ['login-request', '/auth/token'],
  ['data-request', '/response/body/private'],
  ['token-extraction', '/ports/name'],
]) {
  test(`P29-context-denial-${stage}`, {}, async f => {
    const plan = f.loginPlan();
    if (stage === 'token-extraction') plan.datasource.auth.token = ref(forbiddenPath);
    else if (stage === 'login-request') plan.datasource.auth.request.headers = { 'X-Invalid': ref(forbiddenPath) };
    else plan.request.headers = { 'X-Invalid': ref(forbiddenPath) };
    errorIs(await settle(f.execute()(plan)), 'REFERENCE_NOT_FOUND');
    assert.equal(f.seen.length, stage === 'login-request' ? 0 : 1);
  });
}
test('P30-token-extraction-cannot-read-secrets', {}, async f => {
  const plan = f.loginPlan();
  // auth.token has the Login response context, not the request's secrets context.
  plan.datasource.auth.token = ref('/secrets/password');
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Reject forbidden token-extraction context; no second secret lookup or data request',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    secretLookupCount: f.secretCalls.length,
    emptyDestinationLookupCount: f.secretCalls.filter(call => call.destination === '').length,
    loginRequests: f.seen.filter(item => item.path.endsWith('/login')).length,
    dataRequests: f.seen.filter(item => item.path.endsWith('/data')).length,
    dataAuthorizationUsedSecretInsteadOfLoginToken: f.seen.some(item => item.path.endsWith('/data') && item.headers.authorization === `Bearer ${fixtureSecret}`),
  };
  errorIs(outcome, 'REFERENCE_NOT_FOUND');
  assert.equal(f.secretCalls.length, 1);
  assert.equal(f.seen.length, 1);
});
for (const root of ['secrets/password', 'ports/name', 'states/name', 'auth/token', 'responseLike/body/token']) {
  test(`P31-token-nested-context-denial-${root.split('/')[0]}`, {}, async f => {
    const plan = f.loginPlan();
    plan.datasource.auth.token = { '@call': 'concat', args: ['prefix-', ref(`/${root}`)] };
    errorIs(await settle(f.execute()(plan)), 'REFERENCE_NOT_FOUND');
    assert.equal(f.secretCalls.length, 1);
    assert.equal(f.secretCalls.every(call => call.destination === `${f.baseUrl}/login`), true);
    assert.equal(f.seen.length, 1);
  });
}
for (const [name, path] of [['relative', 'response/body/token'], ['fragment', '#/response/body/token'], ['bad-escape', '/response/body/to~2ken'], ['non-string', 42]]) {
  test(`P32-token-invalid-pointer-${name}`, {}, async f => {
    const plan = f.loginPlan(); plan.datasource.auth.token = ref(path);
    errorIs(await settle(f.execute()(plan)), 'INVALID_EXPRESSION');
    assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
  });
}
for (const [name, login, expression, token] of [
  ['escaped-key', { json: { 'a/b': { '~token': 'fixture-escaped-token' } } }, ref('/response/body/a~1b/~0token'), 'fixture-escaped-token'],
  ['response-header', { headers: { 'x-login-token': 'fixture-header-token' } }, ref('/response/headers/x-login-token'), 'fixture-header-token'],
  ['nested-function', {}, { '@call': 'concat', args: [ref('/response/body/token'), '-suffix'] }, 'fixture-token-1-suffix'],
  ['response-field-named-secrets', { json: { secrets: { password: 'fixture-response-token' } } }, ref('/response/body/secrets/password'), 'fixture-response-token'],
  ['returned-string-is-data', { json: { token: '@path:/secrets/password' } }, ref('/response/body/token'), '@path:/secrets/password'],
]) {
  test(`P33-token-response-read-${name}`, { login }, async f => {
    const plan = f.loginPlan(); plan.datasource.auth.token = expression;
    const result = await f.execute()(plan);
    assert.deepEqual(result.body, { ok: true });
    assert.equal(f.seen[1].headers.authorization, `Bearer ${token}`);
    assert.equal(f.secretCalls.length, 1);
    assert.equal(f.secretCalls[0].destination, `${f.baseUrl}/login`);
  });
}
for (const [name, thrown] of [
  ['undefined', undefined], ['null', null], ['string', fixtureSecret], ['number', 42],
  ['plain-object', { message: fixtureSecret, stack: loginPrivate, cause: { token: 'fixture-token-private' } }],
  ['unknown-code', { code: 'VENDOR_FAILURE', message: fixtureSecret }],
  ['non-string-code', { code: { detail: fixtureSecret }, message: loginPrivate }],
]) {
  test(`P34-resolver-opaque-error-${name}`, {}, async f => {
    const resolveSecret = async () => { throw thrown; };
    errorIs(await settle(f.execute({ resolveSecret })(f.loginPlan())), 'HTTP_ERROR');
    assert.equal(f.seen.length, 0);
  });
}
test('P35-resolver-error-code-accessor-throws', {}, async f => {
  // Host callbacks may reject with arbitrary exception objects. Reading their
  // metadata must not bypass the executor's public error/credential boundary.
  const exception = new Error('Fixture resolver failure');
  Object.defineProperty(exception, 'code', { get() { throw new Error(fixtureSecret); } });
  const resolveSecret = async () => { throw exception; };
  const outcome = await settle(f.execute({ resolveSecret })(f.loginPlan()));
  f.evidence = {
    expected: 'Sanitized HTTP_ERROR without internal values or native exception/stack',
    actualCode: outcome.error?.code ?? null,
    nativeErrorReturned: outcome.error instanceof Error,
    publicMessageContainsInternalSecret: outcome.error?.message?.includes(fixtureSecret) === true,
    publicStackContainsInternalSecret: outcome.error?.stack?.includes(fixtureSecret) === true,
    requests: f.seen.length,
  };
  errorIs(outcome, 'HTTP_ERROR');
  assert.equal(f.seen.length, 0);
});
for (const variant of ['own-getter', 'inherited-getter', 'proxy-get', 'proxy-descriptor-throws', 'revoked-proxy', 'code-coercion', 'symbol-code', 'poison-other-fields']) {
  test(`P36-error-metadata-${variant}`, {}, async f => {
    let executedUntrustedCode = 0;
    const explode = () => { executedUntrustedCode++; throw new Error(fixtureSecret); };
    let thrown;
    let expectedCode = 'HTTP_ERROR';
    if (variant === 'own-getter') thrown = Object.defineProperty({}, 'code', { get: explode });
    if (variant === 'inherited-getter') thrown = Object.create(Object.defineProperty({}, 'code', { get: explode }));
    if (variant === 'proxy-get') {
      thrown = new Proxy({ code: 'EXECUTION_BLOCKED' }, { get: explode });
      expectedCode = 'EXECUTION_BLOCKED';
    }
    if (variant === 'proxy-descriptor-throws') thrown = new Proxy({}, { getOwnPropertyDescriptor: explode });
    if (variant === 'revoked-proxy') { const pair = Proxy.revocable({}, {}); pair.revoke(); thrown = pair.proxy; }
    if (variant === 'code-coercion') thrown = { code: { [Symbol.toPrimitive]: explode, toString: explode, toJSON: explode } };
    if (variant === 'symbol-code') thrown = { code: Symbol(fixtureSecret) };
    if (variant === 'poison-other-fields') {
      thrown = { code: 'EXECUTION_BLOCKED' }; expectedCode = 'EXECUTION_BLOCKED';
      for (const key of ['message', 'stack', 'cause', 'toJSON']) Object.defineProperty(thrown, key, { get: explode });
    }
    errorIs(await settle(f.execute({ resolveSecret: async () => { throw thrown; } })(f.loginPlan())), expectedCode);
    assert.equal(executedUntrustedCode, variant === 'proxy-descriptor-throws' ? 1 : 0);
    assert.equal(f.seen.length, 0);
  });
}
for (const source of ['authorize', 'transport']) {
  test(`P37-error-boundary-${source}`, {}, async f => {
    const thrown = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error(fixtureSecret); } });
    errorIs(await settle(f.execute({ [source]: async () => { throw thrown; } })(f.basePlan())), 'HTTP_ERROR');
    assert.equal(f.seen.length, 0);
  });
}
for (const terminal of ['CANCELLED', 'TIMEOUT']) {
  test(`P38-late-opaque-error-preserves-${terminal}`, {}, async f => {
    const started = deferred(); const gate = deferred(); const controller = new AbortController();
    const thrown = Object.defineProperty({}, 'code', { get() { throw new Error(fixtureSecret); } });
    const execute = f.execute({ requestTimeoutMs: 1000, resolveSecret: async () => { started.resolve(); await gate.promise; throw thrown; } });
    const pending = settle(execute(f.loginPlan(), { signal: controller.signal }));
    await started.promise;
    if (terminal === 'CANCELLED') controller.abort(); else f.clock.advance(1000);
    errorIs(await pending, terminal);
    gate.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.seen.length, 0); assert.equal(f.clock.timers.size, 0);
  });
}
for (const [name, items, path, expected] of [
  ['array-index', ['first', 'second'], '/ports/items/1', 'second'],
  ['object-field-named-length', { length: 'ordinary-field' }, '/ports/items/length', 'ordinary-field'],
]) {
  test(`P39-pointer-valid-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.items = items;
    plan.request = { method: 'POST', path: '/data', body: { selected: ref(path) } };
    const result = await f.execute()(plan);
    assert.deepEqual(result.body, { ok: true });
    assert.deepEqual(JSON.parse(f.seen[0].body), { selected: expected });
  });
}
for (const segment of ['-', '01', '-1', '1.0', '2']) {
  test(`P40-pointer-invalid-array-index-${segment}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.items = ['first', 'second'];
    plan.request = { method: 'POST', path: '/data', body: { selected: ref(`/ports/items/${segment}`) } };
    const outcome = await settle(f.execute()(plan));
    assert.ok(['REFERENCE_NOT_FOUND', 'INVALID_EXPRESSION', 'TYPE_MISMATCH'].includes(outcome.error?.code));
    errorIs(outcome, outcome.error.code);
    assert.equal(f.seen.length, 0);
  });
}
test('P41-array-length-is-not-a-json-pointer-element', {}, async f => {
  const plan = f.basePlan(); plan.inputs.items = ['first', 'second'];
  plan.request = { method: 'POST', path: '/data', body: { selected: ref('/ports/items/length') } };
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Array traversal accepts existing integer elements only; reject length before transport',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    requests: f.seen.length,
    submittedBody: f.seen[0] ? JSON.parse(f.seen[0].body) : null,
  };
  assert.ok(['REFERENCE_NOT_FOUND', 'INVALID_EXPRESSION', 'TYPE_MISMATCH'].includes(outcome.error?.code), 'Array length metadata must not be exposed as a JSON Pointer element');
  assert.equal(f.seen.length, 0);
});


// Extra own properties survive structuredClone; they are still not array elements.
for (const segment of ['length', 'label', '01', '-1', '1.0', '1e0', '+1', ' 1', '', '4294967295', '9007199254740992']) {
  test(`P42-array-own-non-index-${JSON.stringify(segment)}`, {}, async f => {
    const items = ['first', 'second'];
    if (segment !== 'length') items[segment] = 'not-an-element';
    const plan = f.basePlan(); plan.inputs.items = items;
    plan.request = { method: 'POST', path: '/data', body: { selected: ref(`/ports/items/${segment}`) } };
    errorIs(await settle(f.execute()(plan)), 'REFERENCE_NOT_FOUND');
    assert.equal(f.seen.length, 0);
  });
}
for (const [name, items, path, expected] of [
  ['first-index', ['first', 'second'], '/ports/items/0', 'first'],
  ['nested-index', [['first', 'second']], '/ports/items/0/1', 'second'],
  ['object-length-after-index', [{ length: 7 }], '/ports/items/0/length', 7],
  ['object-numeric-looking-key', { '01': 'ordinary-key' }, '/ports/items/01', 'ordinary-key'],
  ['null-element', [null], '/ports/items/0', null],
]) {
  test(`P43-array-object-path-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.items = items;
    plan.request = { method: 'POST', path: '/data', body: { selected: ref(path) } };
    await f.execute()(plan);
    assert.deepEqual(JSON.parse(f.seen[0].body), { selected: expected });
  });
}
for (const [name, items, path] of [
  ['empty', [], '/ports/items/0'],
  ['nested-length', [['first']], '/ports/items/0/length'],
  ['nested-outside', [['first']], '/ports/items/0/1'],
]) {
  test(`P44-array-path-denial-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.items = items;
    plan.request = { method: 'POST', path: '/data', body: { selected: ref(path) } };
    errorIs(await settle(f.execute()(plan)), 'REFERENCE_NOT_FOUND');
    assert.equal(f.seen.length, 0);
  });
}


for (const [name, value, expected] of [
  ['repeated-value', { tag: ['a', 'b'] }, [['tag', 'a'], ['tag', 'b']]],
  ['null-removes-key', { tag: null }, []],
  ['empty-object', {}, []],
]) {
  test(`P45-params-object-from-port-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.filters = value;
    plan.request.params = ref('/ports/filters');
    await f.execute()(plan);
    assert.deepEqual(f.seen[0].query, expected);
  });
}
test('P46-params-container-array-is-not-a-map', {}, async f => {
  const plan = f.basePlan(); plan.inputs.filters = ['a', 'b'];
  plan.request.params = ref('/ports/filters');
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Reject a non-object params container before transport; arrays are allowed only as parameter values',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    requests: f.seen.length,
    submittedQuery: f.seen[0]?.query ?? null,
  };
  errorIs(outcome, 'INVALID_DEFINITION');
  assert.equal(f.seen.length, 0);
});


for (const location of ['datasource', 'request', 'login']) {
  for (const [name, value] of [
    ['array', ['a', 'b']], ['null', null], ['string', 'ab'], ['number', 0], ['boolean', false],
    ['map', new Map([['tag', 'a']])], ['set', new Set(['a'])], ['date', new Date('2026-10-30T00:00:00Z')],
  ]) {
    test(`P47-params-container-${location}-${name}`, {}, async f => {
      const plan = location === 'login' ? f.loginPlan() : f.basePlan();
      plan.inputs.filters = value;
      if (location === 'datasource') {
        plan.datasource.params = ref('/ports/filters');
        plan.request.params = { '0': null, '1': null }; // An override cannot hide the invalid container.
      } else if (location === 'request') {
        plan.datasource.params = { tag: 'common' };
        plan.request.params = ref('/ports/filters');
      } else plan.datasource.auth.request.params = ref('/ports/filters');
      errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
      assert.equal(f.seen.length, 0);
      assert.equal(f.secretCalls.length, 0);
    });
  }
  test(`P48-literal-params-array-${location}`, {}, async f => {
    const plan = location === 'login' ? f.loginPlan() : f.basePlan();
    const target = location === 'datasource' ? plan.datasource : location === 'request' ? plan.request : plan.datasource.auth.request;
    target.params = ['a', 'b'];
    errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
    assert.equal(f.seen.length, 0);
  });
}
for (const [name, common, request, expected] of [
  ['omitted', undefined, undefined, []],
  ['empty', {}, {}, []],
  ['merge-removal-order', { tag: ['old'], removed: 'old', kept: true }, { tag: ['a', 'b'], removed: null, empty: '', skipped: [] }, [['tag', 'a'], ['tag', 'b'], ['kept', 'true'], ['empty', '']]],
  ['object-prototype-looking-keys', JSON.parse('{"__proto__":"common","constructor":"ctor","toString":"str"}'), JSON.parse('{"__proto__":["a","b"]}'), [['__proto__', 'a'], ['__proto__', 'b'], ['constructor', 'ctor'], ['toString', 'str']]],
]) {
  test(`P49-valid-params-${name}`, {}, async f => {
    const plan = f.basePlan();
    if (common !== undefined) { plan.inputs.common = common; plan.datasource.params = ref('/ports/common'); }
    if (request !== undefined) { plan.inputs.request = request; plan.request.params = ref('/ports/request'); }
    const before = structuredClone(plan);
    await f.execute()(plan);
    assert.deepEqual(f.seen[0].query, expected);
    assert.deepEqual(plan, before);
  });
}


for (const location of ['datasource', 'request', 'login']) {
  test(`P50-header-value-reference-${location}`, {}, async f => {
    const plan = location === 'login' ? f.loginPlan() : f.basePlan();
    const target = location === 'datasource' ? plan.datasource : location === 'request' ? plan.request : plan.datasource.auth.request;
    plan.inputs.headerValue = 'ordinary-value';
    target.headers = { 'X-Custom': ref('/ports/headerValue') };
    await f.execute()(plan);
    assert.equal(f.seen[0].headers['x-custom'], 'ordinary-value');
  });
}
test('P51-header-object-reference-is-a-dynamic-value', {}, async f => {
  const plan = f.basePlan(); plan.inputs.requestHeaders = { 'X-Custom': 'ordinary-value' };
  plan.request.headers = ref('/ports/requestHeaders');
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Evaluate a header object reference, validate the resolved names/values, and send the allowed X-Custom header',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    requests: f.seen.length,
    receivedHeader: f.seen[0]?.headers['x-custom'] ?? null,
  };
  assert.equal(outcome.error, undefined);
  assert.equal(f.seen.length, 1);
  assert.equal(f.seen[0].headers['x-custom'], 'ordinary-value');
});


for (const location of ['datasource', 'request', 'login']) {
  test(`P52-header-object-reference-${location}`, {}, async f => {
    const plan = location === 'login' ? f.loginPlan() : f.basePlan();
    const target = location === 'datasource' ? plan.datasource : location === 'request' ? plan.request : plan.datasource.auth.request;
    plan.inputs.customHeaders = { 'X-Custom': 'ordinary-value' };
    target.headers = ref('/ports/customHeaders');
    await f.execute()(plan);
    assert.equal(f.seen[0].headers['x-custom'], 'ordinary-value');
  });
}
// Contract names enumerated independently; this checks the newly enabled path.
for (const name of [
  'Accept-Charset', 'Accept-Encoding', 'Access-Control-Request-Headers', 'Access-Control-Request-Method',
  'Connection', 'Content-Length', 'Cookie', 'Cookie2', 'Date', 'DNT', 'Expect', 'Host', 'Keep-Alive',
  'Origin', 'Referer', 'Set-Cookie', 'TE', 'Trailer', 'Transfer-Encoding', 'Upgrade', 'Via',
  'User-Agent', 'X-HTTP-Method', 'X-HTTP-Method-Override', 'X-Method-Override', 'Proxy-Authorization', 'Sec-Future-Header',
]) for (const value of ['fixture-only', null]) {
  test(`P53-dynamic-forbidden-${name}-${value === null ? 'null' : 'string'}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.customHeaders = { [name.toUpperCase()]: value };
    plan.request.headers = ref('/ports/customHeaders');
    errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
    assert.equal(f.seen.length, 0);
  });
}
for (const location of ['datasource', 'login']) for (const value of ['fixture-only', null]) {
  test(`P54-dynamic-forbidden-${location}-${value === null ? 'null' : 'string'}`, {}, async f => {
    const plan = location === 'login' ? f.loginPlan() : f.basePlan();
    const target = location === 'datasource' ? plan.datasource : plan.datasource.auth.request;
    plan.inputs.badHeaders = { hOsT: value };
    target.headers = ref('/ports/badHeaders');
    plan.inputs.removeHeaders = { HOST: null }; plan.request.headers = ref('/ports/removeHeaders');
    errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
    assert.equal(f.seen.length, 0); assert.equal(f.secretCalls.length, 0);
  });
}
for (const [name, value] of [
  ['array', []], ['null', null], ['string', 'ab'], ['number', 0],
  ['map', new Map([['X-Custom', 'a']])], ['set', new Set(['a'])], ['date', new Date('2026-10-30T00:00:00Z')],
  ['duplicate-case', { Accept: 'text/plain', accept: null }], ['crlf', { 'X-Custom': 'a\r\nInjected: b' }],
  ['non-string-value', { 'X-Custom': 7 }], ['invalid-name', { 'Bad Name': 'a' }],
]) {
  test(`P55-invalid-resolved-headers-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.customHeaders = value; plan.request.headers = ref('/ports/customHeaders');
    errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
    assert.equal(f.seen.length, 0);
  });
}
for (const [name, expression] of [
  ['mixed-data', { '@path': '/ports/customHeaders', Host: null }],
  ['relative', ref('ports/customHeaders')], ['bad-escape', ref('/ports/~2headers')], ['non-string', ref(42)],
]) {
  test(`P56-invalid-header-expression-${name}`, {}, async f => {
    const plan = f.loginPlan(); plan.inputs.customHeaders = {}; plan.request.headers = expression;
    errorIs(await settle(f.execute()(plan)), 'INVALID_EXPRESSION');
    assert.equal(f.seen.length, 0); assert.equal(f.secretCalls.length, 0);
  });
}
test('P57-dynamic-headers-merge-removal-and-data-string', {}, async f => {
  const plan = f.basePlan();
  plan.inputs.common = { 'X-Custom': 'old', 'X-Remove': 'old' };
  plan.inputs.request = { 'x-custom': ' \tnew\t ', 'x-remove': null, 'X-Literal': '@path:/secrets/password' };
  plan.datasource.headers = ref('/ports/common'); plan.request.headers = ref('/ports/request');
  const before = structuredClone(plan);
  await f.execute()(plan);
  assert.equal(f.seen[0].headers['x-custom'], 'new'); assert.equal(f.seen[0].headers['x-remove'], undefined);
  assert.equal(f.seen[0].headers['x-literal'], '@path:/secrets/password');
  assert.equal(f.secretCalls.length, 0); assert.deepEqual(plan, before);
});
test('P58-referenced-headers-are-data-not-expressions', {}, async f => {
  const plan = f.loginPlan(); delete plan.datasource.auth;
  plan.inputs.customHeaders = { Authorization: ref('/secrets/password') }; plan.request.headers = ref('/ports/customHeaders');
  delete plan.datasource.headers;
  errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
  assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
});
test('P59-static-forbidden-survives-dynamic-declaration', {}, async f => {
  const plan = f.loginPlan(); plan.inputs.customHeaders = { 'X-Custom': 'a' };
  plan.datasource.headers = ref('/ports/customHeaders'); plan.request.headers = { Host: null };
  errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
  assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
});
test('P60-dynamic-forbidden-after-login-blocks-api', {}, async f => {
  const plan = f.loginPlan(); plan.inputs.badHeaders = { Cookie: 'fixture-only' }; plan.request.headers = ref('/ports/badHeaders');
  errorIs(await settle(f.execute()(plan)), 'INVALID_DEFINITION');
  assert.equal(f.seen.length, 1); assert.equal(f.seen[0].path, '/v1/login');
});


test('P61-request-path-reference-is-a-dynamic-value', {}, async f => {
  const plan = f.basePlan(); plan.inputs.requestPath = '/data';
  plan.request.path = ref('/ports/requestPath');
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Evaluate the request path, preserve the base URL prefix, authorize the resolved destination, and send /v1/data',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    requests: f.seen.length,
    receivedPath: f.seen[0]?.path ?? null,
  };
  assert.equal(outcome.error, undefined);
  assert.equal(f.seen.length, 1);
  assert.equal(f.seen[0].path, '/v1/data');
});


for (const [name, inputs, expression, expected] of [
  ['relative', { requestPath: 'data' }, ref('/ports/requestPath'), '/v1/data'],
  ['leading-slash', { requestPath: '/data' }, ref('/ports/requestPath'), '/v1/data'],
  ['nested-escaped-key', { paths: { 'a/b': '/data' } }, ref('/ports/paths/a~1b'), '/v1/data'],
  ['concat', { segment: 'data' }, { '@call': 'concat', args: ['/', ref('/ports/segment')] }, '/v1/data'],
]) {
  test(`P62-dynamic-path-${name}`, {}, async f => {
    const plan = f.basePlan(); Object.assign(plan.inputs, inputs); plan.request.path = expression;
    const before = structuredClone(plan);
    await f.execute()(plan);
    assert.equal(f.seen[0].path, expected); assert.deepEqual(plan, before);
  });
}
for (const [name, value] of [['null', null], ['number', 7], ['boolean', true], ['array', ['/data']], ['object', { '@path': '/ports/name' }]]) {
  test(`P63-dynamic-path-type-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.requestPath = value; plan.request.path = ref('/ports/requestPath');
    let authorized = 0;
    errorIs(await settle(f.execute({ authorize: () => { authorized++; return true; } })(plan)), 'INVALID_DEFINITION');
    assert.equal(authorized, 0); assert.equal(f.seen.length, 0);
  });
}
for (const [name, value] of [
  ['absolute', 'https://fixture.invalid/data'], ['network', '//fixture.invalid/data'], ['query', '/data?q=1'],
  ['fragment', '/data#part'], ['parent', '../data'], ['embedded-parent', '/a/../data'], ['encoded-parent', '/%2e%2e/data'],
  ['encoded-slash', '/a%2fb'], ['encoded-backslash', '/a%5cb'], ['backslash', '/a\\b'],
  ['space', '/a b'], ['control', '/a\nb'], ['bad-percent', '/bad%xx'],
]) {
  test(`P64-dynamic-path-syntax-${name}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.requestPath = value; plan.request.path = ref('/ports/requestPath');
    plan.datasource.secrets = { key: 'fixture-reference' }; plan.request.headers = { 'X-Key': ref('/secrets/key') };
    let authorized = 0;
    errorIs(await settle(f.execute({ authorize: () => { authorized++; return true; } })(plan)), 'INVALID_DEFINITION');
    assert.equal(authorized, 0); assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
  });
}
test('P65-dynamic-path-authorized-destination-before-secret', {}, async f => {
  const plan = f.basePlan(); plan.inputs.requestPath = '/denied'; plan.request.path = ref('/ports/requestPath');
  plan.datasource.secrets = { key: 'fixture-reference' }; plan.request.headers = { 'X-Key': ref('/secrets/key') };
  const destinations = [];
  errorIs(await settle(f.execute({ authorize: ({ caller, destination }) => {
    assert.equal(caller, publicCaller); destinations.push(destination); return false;
  } })(plan)), 'EXECUTION_BLOCKED');
  assert.deepEqual(destinations, [`${f.baseUrl}/denied`]);
  assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
});
test('P66-dynamic-path-final-query-reauthorized', {}, async f => {
  const plan = f.basePlan(); plan.inputs.requestPath = '/data'; plan.request.path = ref('/ports/requestPath');
  plan.request.params = { mode: 'denied' }; const destinations = [];
  errorIs(await settle(f.execute({ authorize: ({ destination }) => {
    destinations.push(destination); return !new URL(destination).searchParams.has('mode');
  } })(plan)), 'EXECUTION_BLOCKED');
  assert.deepEqual(destinations, [`${f.baseUrl}/data`, `${f.baseUrl}/data?mode=denied`]);
  assert.equal(f.seen.length, 0);
});
test('P67-dynamic-path-resolver-destination-is-resolved', {}, async f => {
  const plan = f.basePlan(); plan.inputs.requestPath = '/records'; plan.request.path = ref('/ports/requestPath');
  plan.datasource.secrets = { key: 'fixture-reference' }; plan.request.headers = { 'X-Key': ref('/secrets/key') };
  const destinations = [];
  await f.execute({ authorize: ({ destination }) => { destinations.push(destination); return f.environment.authorize({ caller: publicCaller, destination }); } })(plan);
  assert.deepEqual(destinations, [`${f.baseUrl}/records`, `${f.baseUrl}/records`]);
  assert.equal(f.secretCalls[0].destination, `${f.baseUrl}/records`);
  assert.equal(f.seen[0].path, '/v1/records');
});
for (const allowed of [true, false]) {
  test(`P68-dynamic-login-path-${allowed ? 'allowed' : 'denied'}`, {}, async f => {
    const plan = f.loginPlan(); plan.inputs.loginPath = '/login'; plan.inputs.requestPath = '/data';
    plan.datasource.auth.request.path = ref('/ports/loginPath'); plan.request.path = ref('/ports/requestPath');
    const destinations = [];
    const outcome = await settle(f.execute({ authorize: ({ destination }) => { destinations.push(destination); return allowed; } })(plan));
    if (allowed) {
      assert.equal(outcome.error, undefined); assert.deepEqual(f.seen.map(r => r.path), ['/v1/login', '/v1/data']);
      assert.equal(f.secretCalls[0].destination, `${f.baseUrl}/login`);
    } else {
      errorIs(outcome, 'EXECUTION_BLOCKED'); assert.deepEqual(destinations, [`${f.baseUrl}/login`]);
      assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
    }
  });
}
for (const [name, expression, login] of [
  ['secret-direct', ref('/secrets/password'), false],
  ['secret-nested', { '@call': 'concat', args: ['/', ref('/secrets/password')] }, false],
  ['login-response', ref('/response/body/path'), false],
  ['token-before-login', ref('/auth/token'), true],
]) {
  test(`P69-path-context-${name}`, {}, async f => {
    const plan = login ? f.loginPlan() : f.basePlan(); plan.datasource.secrets = { password: 'fixture-reference' };
    (login ? plan.datasource.auth.request : plan.request).path = expression;
    errorIs(await settle(f.execute()(plan)), 'REFERENCE_NOT_FOUND');
    assert.equal(f.secretCalls.length, 0); assert.equal(f.seen.length, 0);
  });
}
for (const terminal of ['CANCELLED', 'TIMEOUT']) {
  test(`P70-path-evaluation-yield-${terminal}`, {}, async f => {
    const plan = f.basePlan(); plan.inputs.requestPath = '/data'; plan.request.path = ref('/ports/requestPath');
    const controller = new AbortController(); let authorized = 0;
    const pending = settle(f.execute({ requestTimeoutMs: 1000, authorize: () => { authorized++; return true; } })(plan, { signal: controller.signal }));
    if (terminal === 'CANCELLED') controller.abort(); else f.clock.advance(1000);
    errorIs(await pending, terminal);
    assert.equal(authorized, 0); assert.equal(f.seen.length, 0); assert.equal(f.clock.timers.size, 0);
  });
}


test('P71-datasource-base-url-reference-is-a-dynamic-value', {}, async f => {
  const plan = f.basePlan(); plan.inputs.baseUrl = f.baseUrl;
  plan.datasource.baseUrl = ref('/ports/baseUrl');
  const outcome = await settle(f.execute()(plan));
  f.evidence = {
    expected: 'Evaluate datasource.baseUrl from the input, preserve /v1, authorize the resolved URL, and send /v1/data',
    outcome: outcome.error ? { kind: 'error', code: outcome.error.code } : { kind: 'success', status: outcome.value.status },
    requests: f.seen.length,
    receivedPath: f.seen[0]?.path ?? null,
  };
  assert.equal(outcome.error, undefined);
  assert.equal(f.seen.length, 1);
  assert.equal(f.seen[0].path, '/v1/data');
});

for (const phase of ['login', 'data']) for (const source of ['static', 'dynamic']) {
  for (const method of ['GET', 'POST']) for (const policy of ['allow', 'get-only', 'deny-final']) {
    test(`P72-authorize-${phase}-${source}-${method}-${policy}`, {}, async f => {
      const login = phase === 'login';
      const plan = login ? f.loginPlan() : f.basePlan();
      plan.inputs.verb = method;
      plan.datasource.secrets = { key: 'fixture-reference' };
      const request = {
        method: source === 'dynamic' ? ref('/ports/verb') : method,
        path: `/${phase}`, params: { page: 1 }, headers: { 'X-Key': ref('/secrets/key') },
      };
      if (login) plan.datasource.auth.request = request;
      else plan.request = request;

      const destination = f.baseUrl + request.path;
      const checks = [];
      const outcome = await settle(f.execute({ authorize(context) {
        if (new URL(context.destination).pathname !== '/v1/' + phase) return true;
        checks.push(context);
        if (policy === 'get-only') return context.method === 'GET';
        return policy !== 'deny-final' || context.destination === destination;
      } })(plan));

      const early = policy === 'get-only' && method === 'POST';
      const denied = early || policy === 'deny-final';
      const expected = [{ caller: publicCaller, method, destination }];
      if (!early) expected.push({ caller: publicCaller, method, destination: destination + '?page=1' });
      assert.deepEqual(checks, expected);
      assert.equal(f.secretCalls.length, early ? 0 : 1);
      if (denied) errorIs(outcome, 'EXECUTION_BLOCKED');
      else assert.equal(outcome.value.status, 200);
      assert.deepEqual(f.seen.map(r => r.method), denied ? [] : login ? [method, 'GET'] : [method]);
    });
  }
}

for (const item of cases) nodeTest(item.id,async()=>{
  const f=await fixture(item.config);
  try{await item.run(f);}finally{await f.close();}
});

function bodyPlan(login = false, json = false) {
  const datasource = { kind: 'Http', baseUrl: 'https://example.com' };
  if (login) datasource.auth = { kind: 'Login', request: { method: 'POST', path: '/login' },
    token: ref(json ? '/response/body/token' : '/response/body') };
  return { version: 1, datasource, request: { method: 'GET', path: '/data' }, inputs: {} };
}

const bytes = value => new TextEncoder().encode(value);
function streamed(chunks, type = 'text/plain', length) {
  const headers = { 'content-type': type };
  if (length !== undefined) headers['content-length'] = length;
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }), { headers });
}

nodeTest('HTTP response limits validate on construction and preserve unbounded transports', async () => {
  for (const maxResponseBodyBytes of [null, false, '1', 0, -1, 0.5, NaN, Infinity, 2 ** 53]) {
    assert.throws(() => createHttpProbe({ maxResponseBodyBytes }), { code: 'INVALID_DEFINITION' });
  }
  for (const json of [false, true]) {
    const transport = async () => ({ status: 200, headers: new Headers({
      'content-type': json ? 'application/json' : 'text/plain',
    }), json: async () => 1, text: async () => '1' });
    for (const options of [{}, { maxResponseBodyBytes: undefined }]) {
      const response = await createHttpProbe({ transport, ...options })(bodyPlan());
      assert.equal(response.body, json ? 1 : '1');
    }
    await assert.rejects(createHttpProbe({ transport, maxResponseBodyBytes: 5 })(bodyPlan()), { code: 'HTTP_ERROR' });
    await assert.rejects(createHttpProbe({ transport: () => { throw { code: 'LIMIT_EXCEEDED' }; } })(bodyPlan()), { code: 'HTTP_ERROR' });
  }
});

for (const login of [false, true]) for (const json of [false, true]) {
  const name = (login ? 'Login' : 'data') + (json ? ' JSON' : ' text');
  const value = json ? { token: 'abc' } : 'abc';
  const raw = bytes(json ? JSON.stringify(value) : value);
  const type = json ? 'application/problem+json' : 'text/plain';
  async function run(response, limit, error) {
    let calls = 0;
    const execute = createHttpProbe({ maxResponseBodyBytes: limit, authorize: () => true,
      transport: async () => ++calls === 1 ? response : new Response('x'.repeat(limit)) });
    const result = execute(bodyPlan(login, json));
    if (error) await assert.rejects(result, e => {
      assert.equal(e.code, error);
      assert.deepEqual(Object.keys(e).sort(), ['code', 'message']);
      assert.ok(!e.message.includes('abc'));
      return true;
    });
    else assert.deepEqual((await result).body, login ? 'x'.repeat(limit) : value);
    assert.equal(calls, login && !error ? 2 : 1);
  }
  nodeTest(name + ' counts actual bytes independently and waits for EOF', async () => {
    for (const chunks of [[raw], [raw.slice(0, -1), raw.slice(-1)]]) {
      for (const length of [undefined, '1', '999']) for (const delta of [-1, 0, 1]) {
        await run(streamed(chunks, type, length), raw.length + delta, delta < 0 ? 'LIMIT_EXCEEDED' : null);
      }
    }
  });
  nodeTest(name + ' rejects disturbed streams even after release', async () => {
    for (const reads of [0, 1, 2]) {
      const response = streamed([bytes(String.fromCharCode(0xfeff)), raw], type);
      const reader = response.body.getReader();
      for (let i = 0; i < reads; i++) await reader.read();
      reader.releaseLock();
      assert.equal(response.bodyUsed, reads > 0);
      assert.equal(response.body.locked, false);
      const acquire = response.body.getReader.bind(response.body);
      let acquired = 0;
      response.body.getReader = () => { acquired++; return acquire(); };
      await run(response, raw.length + (reads ? 0 : 3), reads ? 'HTTP_ERROR' : null);
      assert.equal(acquired, reads ? 0 : 1);
    }
  });
}

nodeTest('limited decoding preserves Fetch text, JSON and empty response contracts', async () => {
  const read = (response, limit = Number.MAX_SAFE_INTEGER, method = 'GET') => {
    const plan = bodyPlan();
    plan.request.method = method;
    return createHttpProbe({ transport: () => response, maxResponseBodyBytes: limit })(plan);
  };
  for (const json of [false, true]) {
    const raw = bytes('\uFEFF' + (json ? '"한😀"' : '한😀'));
    const chunks = Array.from(raw, n => Uint8Array.of(n));
    const response = () => streamed(chunks, json ? 'application/json' : 'text/plain');
    assert.equal((await read(response(), raw.length)).body, '한😀');
    await assert.rejects(read(response(), raw.length - 1), { code: 'LIMIT_EXCEEDED' });
  }
  const foreign = runInNewContext('new Uint8Array([65])');
  assert.equal((await read(streamed([foreign]), 1)).body, 'A');
  assert.equal((await read(streamed([Uint8Array.of(0xe2)]))).body, '\uFFFD');
  for (const status of [204, 205]) assert.equal((await read(new Response(null, { status }))).body, null);
  assert.equal((await read(new Response('large'), 1, 'HEAD')).body, null);
  assert.equal((await read(new Response(null, { headers: { 'content-type': 'text/plain' } }))).body, '');
  const locked = new Response('locked');
  const lock = locked.body.getReader();
  for (const response of [locked, new Response('bad', { status: 400 }), streamed([], 'image/png'),
    streamed(['not bytes']), streamed([new Uint16Array(1)]), ...[null, '', '{', '1e999'].map(body =>
      new Response(body, { headers: { 'content-type': 'application/json' } }))]) {
    await assert.rejects(read(response), { code: 'HTTP_ERROR' });
  }
  lock.releaseLock();
});

nodeTest('limited reads stop once and retain the first failure despite cleanup', { timeout: 3000 }, async () => {
  for (const code of ['TIMEOUT', 'CANCELLED', 'LIMIT_EXCEEDED', 'HTTP_ERROR']) {
    for (const cleanup of ['throw', 'reject', 'pending']) {
      const clock = new Clock(), caller = new AbortController(), started = deferred(), pending = deferred();
      let reads = 0, cancels = 0, releases = 0;
      const reader = {
        read() { reads++; started.resolve(); return pending.promise; },
        cancel() {
          cancels++;
          caller.abort();
          pending.resolve({ done: true });
          if (cleanup === 'throw') throw Error('private');
          return cleanup === 'reject' ? Promise.reject(Error('private')) : new Promise(() => {});
        },
        releaseLock() { releases++; },
      };
      const execute = createHttpProbe({ clock, requestTimeoutMs: 10, maxResponseBodyBytes: 1,
        transport: () => ({ status: 200, headers: new Headers({ 'content-type': 'text/plain' }),
          body: { getReader: () => reader } }) });
      const result = execute(bodyPlan(), { signal: caller.signal });
      await started.promise;
      if (code === 'TIMEOUT') clock.advance(10);
      if (code === 'CANCELLED') caller.abort();
      if (code === 'LIMIT_EXCEEDED') pending.resolve({ done: false, value: bytes('private') });
      if (code === 'HTTP_ERROR') pending.resolve(Promise.reject(Error('private')));
      await assert.rejects(result, { code });
      assert.deepEqual([reads, cancels, releases, clock.timers.size], [1, 1, 1, 0]);
      assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
    }
  }
});

nodeTest('limited reads cancel late responses and check elapsed time before overflow', { timeout: 3000 }, async () => {
  for (const late of [false, true]) {
    const clock = new Clock(), sent = deferred(), response = deferred(), cancelled = deferred();
    const result = createHttpProbe({ clock, requestTimeoutMs: 10, maxResponseBodyBytes: 1,
      transport() { sent.resolve(); return response.promise; } })(bodyPlan());
    await sent.promise;
    if (late) {
      clock.advance(10);
      await assert.rejects(result, { code: 'TIMEOUT' });
    }
    let reads = 0;
    const body = new ReadableStream({
      pull(controller) { reads++; clock.time = 10; controller.enqueue(bytes('over')); },
      cancel() { cancelled.resolve(); },
    }, { highWaterMark: 0 });
    response.resolve(new Response(body, { headers: { 'content-type': 'text/plain' } }));
    await assert.rejects(result, { code: 'TIMEOUT' });
    await cancelled.promise;
    assert.equal(reads, late ? 0 : 1);
    assert.equal(body.locked, false);
    assert.equal(clock.timers.size, 0);
  }
});

nodeTest('limited reads count intrinsic chunk bytes even with shadowed properties', async () => {
  for (const limit of [5, 6]) {
    const first = runInNewContext('new Uint8Array([97, 98, 99])');
    let accesses = 0;
    for (const key of ['byteLength', 'byteOffset', 'buffer']) {
      Object.defineProperty(first, key, { get() { accesses++; return 1; } });
    }
    const last = bytes('def');
    Object.defineProperty(last, 'byteLength', { value: 1 });
    const execute = createHttpProbe({ maxResponseBodyBytes: limit, transport: () => streamed([first, last]) });
    if (limit === 5) await assert.rejects(execute(bodyPlan()), { code: 'LIMIT_EXCEEDED' });
    else assert.equal((await execute(bodyPlan())).body, 'abcdef');
    assert.equal(accesses, 0);
  }
  const wrongType = new Uint16Array([65]);
  Object.defineProperty(wrongType, Symbol.toStringTag, { value: 'Uint8Array' });
  const execute = createHttpProbe({ maxResponseBodyBytes: 2, transport: () => streamed([wrongType]) });
  await assert.rejects(execute(bodyPlan()), { code: 'HTTP_ERROR' });
});

nodeTest('limited reads distinguish one-shot clock errors from stream errors', async () => {
  for (const source of ['clock', 'stream']) {
    const clock = new Clock();
    const cause = { code: 'EXECUTION_BLOCKED', message: 'private detail' };
    let failOnce = false;
    clock.now = () => {
      if (failOnce) { failOnce = false; throw cause; }
      return 0;
    };
    const body = new ReadableStream({
      pull(controller) {
        if (source === 'stream') throw cause;
        controller.enqueue(bytes('abc'));
        failOnce = true;
      },
    }, { highWaterMark: 0 });
    const execute = createHttpProbe({ clock, maxResponseBodyBytes: 2,
      transport: () => new Response(body, { headers: { 'content-type': 'text/plain' } }) });
    await assert.rejects(execute(bodyPlan()), error => {
      assert.equal(error.code, source === 'clock' ? 'EXECUTION_BLOCKED' : 'HTTP_ERROR');
      assert.ok(!JSON.stringify(error).includes(cause.message));
      return true;
    });
    assert.equal(body.locked, false);
    assert.equal(clock.timers.size, 0);
  }
});

for (const code of ['TIMEOUT', 'CANCELLED']) {
  nodeTest(`${code} releases a pending Fetch reader even when cancel cannot end the read`, { timeout: 3000 }, async () => {
    for (const block of [false, true]) for (const mode of ['normal', 'throw', 'reject', 'pending']) {
      const clock = new Clock(), caller = new AbortController(), started = deferred();
      const body = new ReadableStream({ pull() { started.resolve(); } }, { highWaterMark: 0 });
      const response = new Response(body, { headers: { 'content-type': 'text/plain' } });
      const acquire = body.getReader.bind(body);
      let cancels = 0, releases = 0;
      body.getReader = () => {
        const reader = acquire();
        const cancel = reader.cancel.bind(reader);
        const release = reader.releaseLock.bind(reader);
        reader.releaseLock = () => { releases++; release(); };
        reader.cancel = () => {
          cancels++;
          if (mode === 'normal') return cancel();
          if (mode === 'throw') throw Error('private');
          return mode === 'reject' ? Promise.reject(Error('private')) : new Promise(() => {});
        };
        return reader;
      };
      const execute = createHttpProbe({ clock, requestTimeoutMs: 10, maxResponseBodyBytes: 1,
        transport: (_, { signal }) => {
          if (block) signal.addEventListener('abort', event => event.stopImmediatePropagation());
          return response;
        } });
      const result = execute(bodyPlan(), { signal: caller.signal });
      await started.promise;
      assert.equal(body.locked, true);
      if (code === 'TIMEOUT') clock.advance(10);
      else caller.abort();
      await assert.rejects(result, { code });
      assert.equal(body.locked, false);
      assert.deepEqual([cancels, releases, clock.timers.size], [1, 1, 0]);
      assert.equal(getEventListeners(caller.signal, 'abort').length, 0);
      await body.cancel();
    }
  });
}

nodeTest('abort releases only the active data reader and ignores late chunks', { timeout: 3000 }, async () => {
  const caller = new AbortController(), started = deferred(), late = deferred();
  const calls = [];
  const execute = createHttpProbe({ authorize: () => true, maxResponseBodyBytes: 8,
    transport(url, { signal }) {
      signal.addEventListener('abort', event => event.stopImmediatePropagation());
      const path = url.pathname;
      let first = true;
      const reader = {
        read() {
          calls.push('read ' + path);
          if (path === '/data') { started.resolve(); return late.promise; }
          if (!first) return { done: true };
          first = false;
          return { done: false, value: bytes('abc') };
        },
        cancel() { calls.push('cancel ' + path); },
        releaseLock() { calls.push('release ' + path); },
      };
      return { status: 200, headers: new Headers({ 'content-type': 'text/plain' }), body: { getReader: () => reader } };
    } });
  const result = execute(bodyPlan(true), { signal: caller.signal });
  await started.promise;
  caller.abort();
  await assert.rejects(result, { code: 'CANCELLED' });
  assert.deepEqual(calls, ['read /login', 'read /login', 'release /login', 'read /data', 'cancel /data', 'release /data']);
  late.resolve({ done: false, value: bytes('late') });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 6);
});

nodeTest('limited decoding matches host Fetch for split BOMs, UTF-8 and Login', async () => {
  const { checkHttpDecoding } = await import('./fixtures/http-decoding.mjs');
  assert.equal(await checkHttpDecoding(), 144);
});

nodeTest('limited decoding snapshots reused transport chunks', async () => {
  let i = 0;
  const chunk = new Uint8Array(1);
  const body = new ReadableStream({
    pull(controller) {
      if (i === 3) return controller.close();
      chunk[0] = 97 + i++;
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 });
  const execute = createHttpProbe({ maxResponseBodyBytes: 3,
    transport: () => new Response(body, { headers: { 'content-type': 'text/plain' } }) });
  assert.equal((await execute(bodyPlan())).body, 'abc');
});

nodeTest('limited reads copy only the checked range when shared storage grows', async () => {
  const Bytes = Uint8Array;
  const storage = new SharedArrayBuffer(4, { maxByteLength: 8 });
  const chunk = new Bytes(storage, 1);
  chunk.set(bytes('abc'));
  const response = streamed([chunk, bytes('d')]);
  const execute = createHttpProbe({ maxResponseBodyBytes: 4, transport: () => response });
  // Schedule growth at the copy boundary without relying on worker timing.
  globalThis.Uint8Array = new Proxy(Bytes, {
    construct(target, args) {
      if ((args[0] === chunk || args[0] === storage) && storage.byteLength === 4) {
        storage.grow(8);
        new Bytes(storage, 4).fill(120);
      }
      return Reflect.construct(target, args);
    },
  });
  try {
    const result = await execute(bodyPlan());
    assert.equal(chunk.byteLength, 7);
    assert.equal(result.body, 'abcd');
  } finally {
    globalThis.Uint8Array = Bytes;
  }
});

nodeTest('limited reads skip empty chunks before forwarding bytes to Fetch', { timeout: 3000 }, async t => {
  const empty = new Uint8Array();
  const response = streamed([...Array(100).fill(empty), bytes('a'), empty]);
  // The source is already populated. Observe only the forwarding stream.
  const enqueue = t.mock.method(ReadableStreamDefaultController.prototype, 'enqueue');
  const execute = createHttpProbe({ maxResponseBodyBytes: 1, transport: () => response });
  assert.equal((await execute(bodyPlan())).body, 'a');
  assert.deepEqual(enqueue.mock.calls.map(call => call.arguments[0].byteLength), [1]);
});

nodeTest('limited reads distinguish empty chunks from EOF and overflow', { timeout: 3000 }, async () => {
  const empty = new Uint8Array();
  const read = response => createHttpProbe({ maxResponseBodyBytes: 1, transport: () => response })(bodyPlan());
  assert.equal((await read(streamed([empty, empty]))).body, '');
  await assert.rejects(read(streamed([empty], 'application/json')), { code: 'HTTP_ERROR' });
  await assert.rejects(read(streamed([bytes('a'), empty, bytes('b')])), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(read(streamed([new Uint16Array()])), { code: 'HTTP_ERROR' });
});

nodeTest('limited reads stay cancellable while waiting after empty chunks', { timeout: 3000 }, async () => {
  for (const code of ['CANCELLED', 'TIMEOUT']) {
    const clock = new Clock(), caller = new AbortController(), waiting = deferred();
    let pulls = 0, cancels = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (++pulls <= 3) controller.enqueue(new Uint8Array());
        else waiting.resolve();
      },
      cancel() { cancels++; },
    }, { highWaterMark: 0 });
    const execute = createHttpProbe({ maxResponseBodyBytes: 1, clock, requestTimeoutMs: 10,
      transport: () => new Response(body, { headers: { 'content-type': 'text/plain' } }) });
    const result = execute(bodyPlan(), { signal: caller.signal });
    await waiting.promise;
    if (code === 'TIMEOUT') clock.advance(10);
    else caller.abort();
    await assert.rejects(result, { code });
    assert.deepEqual([pulls, cancels, body.locked, clock.timers.size], [4, 1, false, 0]);
  }
});

nodeTest('limited reads check the deadline on each empty chunk', { timeout: 3000 }, async () => {
  const clock = new Clock();
  const body = new ReadableStream({
    pull(controller) {
      clock.time++;
      if (clock.time > 5) controller.close();
      else controller.enqueue(new Uint8Array());
    },
  }, { highWaterMark: 0 });
  const execute = createHttpProbe({ maxResponseBodyBytes: 1, clock, requestTimeoutMs: 3,
    transport: () => new Response(body, { headers: { 'content-type': 'text/plain' } }) });
  await assert.rejects(execute(bodyPlan()), { code: 'TIMEOUT' });
  assert.equal(clock.time, 3);
  assert.equal(body.locked, false);
});
