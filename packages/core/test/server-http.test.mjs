import assert from 'node:assert/strict';
import test from 'node:test';
import { capture } from '../src/http/result.mjs';
import { createRegistry } from '@viewstem/core';
import { createHttpExecutor, createServerExecutor } from '@viewstem/core/http';

const baseUrl = 'https://private.example.test/api';
const path = '/products';
const ref = value => ({ '@path': value });
const port = { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } };
const lookup = { datasourceRef: 'catalog', path, params: { color: 'red' } };
const user = { caller: 'alice' };
const identity = value => value;
const login = {
  secrets: { key: 'catalog-key' },
  auth: {
    kind: 'Login',
    request: { method: 'POST', path: '/login', body: { key: ref('/secrets/key') } },
    token: ref('/response/body/token'),
  },
  headers: { Authorization: { '@call': 'concat', args: ['Bearer ', ref('/auth/token')] }, 'X-Key': ref('/secrets/key') },
};
function resource(extra) {
  return { kind: 'Datasource', id: 'catalog', spec: { kind: 'Http', baseUrl, ...extra } };
}
function options(extra = {}, select = identity) {
  return {
    registry: createRegistry([resource(extra)]),
    datasources: { catalog: { [path]: { ports: { color: port }, select } } },
    authorize: () => true, requestTimeoutMs: 5000,
    http: { authorize: () => true, maxResponseBodyBytes: 1024, transport: () => Response.json([]) },
  };
}

test('server publication rejects incomplete policies, ambiguous connections and invalid port profiles', () => {
  const invalid = configure => {
    const config = options();
    configure(config);
    assert.throws(() => createServerExecutor(config), { code: 'INVALID_DEFINITION' });
  };
  for (const key of ['registry', 'datasources', 'authorize', 'http', 'requestTimeoutMs']) invalid(o => delete o[key]);
  for (const key of ['authorize', 'maxResponseBodyBytes']) invalid(o => delete o.http[key]);
  invalid(o => { o.http.allowUrlCredentials = true; });
  for (const key of ['caller', 'requestTimeoutMs']) invalid(o => { o.http[key] = 1; });
  for (const value of [0, Infinity, 1.5]) {
    invalid(o => { o.requestTimeoutMs = value; });
    invalid(o => { o.http.maxResponseBodyBytes = value; });
  }
  invalid(o => { o.registry = createRegistry(); });
  invalid(o => { o.registry = { get() { throw Error('private'); } }; });
  invalid(o => { delete o.datasources.catalog[path].select; });
  for (const route of ['/a//b', '/a/', '/', '/a?b', '/a%20b', 'relative', '/a/..']) {
    invalid(o => { o.datasources.catalog[route] = { select: identity }; });
  }
  for (const p of [{ ...port, default: 'red' }, { kind: 'Value', typeRef: 'color' },
    { ...port, schema: { type: 'number' } }, { ...port, schema: { type: 'string', enum: [1] } },
    { ...port, schema: { type: 'string', pattern: 'a' } }]) {
    invalid(o => { o.datasources.catalog[path].ports.color = p; });
  }
  const format = { '@call': 'formatString', args: { value: '${/ports/color}' } };
  for (const extra of [
    { baseUrl: ref('/ports/server') }, { params: { color: 'fixed' } },
    { params: { tenant: ref('/ports/tenant') } }, { headers: { 'X-Color': format } },
    { headers: { 'X-Foo': { '@call': 'concat', args: ['prefix', ref('/ports/value')] } } },
    { ...login, auth: { ...login.auth, request: { ...login.auth.request, body: { x: [format] } } } },
  ]) {
    const config = options(extra);
    config.http.resolveSecret = () => 'key';
    assert.throws(() => createServerExecutor(config), { code: 'INVALID_DEFINITION' });
  }
  assert.throws(() => createServerExecutor(options(login)), { code: 'INVALID_DEFINITION' });
});

for (const stage of ['Login', 'data']) {
  test(`server publication rejects invalid literal ${stage} headers before any effects`, () => {
    for (const value of ['a\nb', 'a\rb', '\u0000', '\u0100', 42, false, ['a'], { key: 'a' }]) {
      const source = structuredClone(login);
      const target = stage === 'Login' ? source.auth.request : source;
      target.headers = { ...target.headers, 'X-Key': ref('/secrets/key'), 'X-Label': value };
      const config = options(source);
      let effects = 0;
      config.http.resolveSecret = config.http.transport = () => { effects++; };
      assert.throws(() => createServerExecutor(config), { code: 'INVALID_DEFINITION' });
      assert.equal(effects, 0);
    }
  });

  test(`server validates dynamic ${stage} headers only after resolving them`, async () => {
    const source = structuredClone(login);
    const target = stage === 'Login' ? source.auth.request : source;
    target.headers = { ...target.headers, 'X-Key': ref('/secrets/key'), 'X-Label': ' ok ', 'X-Removed': null };
    const config = options(source);
    const sent = [];
    let secret = 'a\nb';
    config.http.resolveSecret = () => secret;
    config.http.transport = (url, init) => {
      sent.push(url.pathname);
      if (url.pathname.endsWith('/login') === (stage === 'Login')) {
        assert.equal(init.headers['x-key'], 'valid');
        assert.equal(init.headers['x-label'], 'ok');
        assert.ok(!Object.hasOwn(init.headers, 'x-removed'));
      }
      return Response.json(url.pathname.endsWith('/login') ? { token: 'token' } : []);
    };
    const execute = createServerExecutor(config);
    await assert.rejects(execute(lookup, user), { code: 'INVALID_DEFINITION' });
    assert.deepEqual(sent, stage === 'Login' ? [] : ['/api/login']);
    sent.length = 0;
    secret = 'valid';
    assert.deepEqual(await execute(lookup, user), []);
    assert.deepEqual(sent, ['/api/login', '/api/products']);
  });
}

test('server checks a whole header expression at execution without sending invalid headers', async () => {
  const config = options({ secrets: login.secrets, headers: ref('/secrets/key') });
  const calls = [];
  config.http.resolveSecret = () => { calls.push('resolve'); return 'not a header map'; };
  config.http.transport = () => { calls.push('send'); return Response.json([]); };
  const execute = createServerExecutor(config);
  assert.deepEqual(calls, []);
  await assert.rejects(execute(lookup, user), { code: 'INVALID_DEFINITION' });
  assert.deepEqual(calls, ['resolve']);
});

test('invalid or unapproved operations cannot start HTTP, Login or Secret resolution', async () => {
  const config = options(login);
  let effects = 0, admissions = 0;
  config.http.authorize = config.http.resolveSecret = config.http.transport = () => { effects++; };
  config.authorize = () => { admissions++; return true; };
  const execute = createServerExecutor(config);
  const blocked = { code: 'EXECUTION_BLOCKED' };
  for (const input of [
    null, {}, { ...lookup, datasourceRef: 'constructor' }, { ...lookup, path: '/unknown' },
    ...['request', 'datasource', 'headers', 'auth', 'baseUrl', 'caller', 'method', 'version'].map(key => ({ ...lookup, [key]: 'extra' })),
    ...[null, [], {}, { color: 'green' }, { color: ['red'] }, { color: ref('/secrets/key') },
      { color: 'red', extra: 'x' }, { color: 1 }].map(params => ({ ...lookup, params })),
    { ...lookup, get params() { effects++; return {}; } },
  ]) await assert.rejects(execute(input, user), blocked);
  await assert.rejects(execute(lookup, {}), blocked);
  await assert.rejects(createServerExecutor({ ...config, datasources: {} })(lookup, user), blocked);
  assert.equal(admissions, 0);
  for (const authorize of [() => 1, async () => false, () => { throw Error('private'); }]) {
    await assert.rejects(createServerExecutor({ ...config, authorize })(lookup, user), blocked);
  }
  assert.equal(effects, 0);
});

test('server approves each Login and data destination before secrets and before sending', async () => {
  const expected = ['operation', '/api/login', 'secret', '/api/login', 'POST', '/api/products', 'secret', '/api/products?color=red', 'GET'];
  for (const deny of [1, 3, 5, 7, -1]) {
    const calls = [];
    const config = options(login);
    config.authorize = () => { calls.push('operation'); return true; };
    config.http.authorize = async ({ destination }) => {
      calls.push(destination.slice(new URL(destination).origin.length));
      return calls.length - 1 === deny ? 'truthy' : true;
    };
    config.http.resolveSecret = () => { calls.push('secret'); return 'key'; };
    config.http.transport = (_, { method }) => { calls.push(method); return Response.json({ token: 'ok' }); };
    const run = createServerExecutor(config)(lookup, user);
    if (deny === -1) await run;
    else await assert.rejects(run, { code: 'EXECUTION_BLOCKED' });
    assert.deepEqual(calls, deny === -1 ? expected : expected.slice(0, deny + 1));
  }
});

test('server pins configuration and literal input before async approval', async () => {
  const config = options({ params: { tenant: 'fixed' } });
  const route = config.datasources.catalog[path];
  route.ports.color = { kind: 'Value', schema: { type: 'string' } };
  const urls = [];
  config.http.transport = url => { urls.push(url.href); return Response.json('ok'); };
  const gate = Promise.withResolvers();
  config.authorize = async context => {
    assert.ok(Object.isFrozen(context.params));
    await gate.promise;
    return true;
  };
  const execute = createServerExecutor(config);
  const value = '${/secrets/key}';
  const input = { ...lookup, params: { color: value } };
  const pending = execute(input, user);
  input.params.color = 'changed';
  config.registry.updateResource(resource({ baseUrl: 'https://new.example.test' }));
  route.select = () => 'replacement';
  const replacement = createServerExecutor(config);
  gate.resolve();
  assert.equal(await pending, 'ok');
  assert.equal(await replacement({ datasourceRef: 'catalog', path }, user), 'replacement');
  assert.deepEqual(urls, [baseUrl + path + '?tenant=fixed&color=%24%7B%2Fsecrets%2Fkey%7D', 'https://new.example.test/products']);
});

test('concurrent callers keep distinct Login tokens, credentials and selected rows', async () => {
  const gate = Promise.withResolvers();
  const config = options(login, async (body, { caller }) => body.filter(row => row.owner === caller));
  config.http.resolveSecret = async (_, { caller }) => {
    if (caller === 'alice') await gate.promise;
    else gate.resolve();
    return caller;
  };
  config.http.transport = (_, init) => {
    if (init.method === 'POST') return Response.json({ token: JSON.parse(init.body).key });
    const headers = new Headers(init.headers);
    const owner = headers.get('X-Key');
    assert.equal(headers.get('Authorization'), 'Bearer ' + owner);
    return Response.json([{ owner }, { owner: 'private' }]);
  };
  const execute = createServerExecutor(config);
  const results = await Promise.all(['alice', 'bob'].map(caller => execute(lookup, { caller })));
  assert.deepEqual(results, [[{ owner: 'alice' }], [{ owner: 'bob' }]]);
});

test('server selects JSON only and bounds Login, data and selected UTF-8 separately', async () => {
  for (const value of [null, 'text']) {
    const config = options();
    config.http.transport = () => Response.json(value);
    assert.equal(await createServerExecutor(config)(lookup, user), value);
  }
  for (const response of [new Response('null'), new Response(null, { status: 204 }),
    new Response(null, { status: 205 }), new Response('', { headers: { 'Content-Type': 'application/json' } }),
    new Response(null, { status: 302, headers: { Location: '/other' } })]) {
    let selected = false, sends = 0;
    const config = options({}, () => { selected = true; });
    config.http.transport = (_, init) => { sends++; assert.equal(init.redirect, 'manual'); return response; };
    await assert.rejects(createServerExecutor(config)(lookup, user), { code: 'HTTP_ERROR' });
    assert.equal(selected, false);
    assert.equal(sends, 1);
  }
  for (const stage of ['login', 'data', 'select']) for (const overflow of [false, true]) {
    const value = overflow ? '한a' : '한'; // 6 vs 5 bytes including JSON quotes
    const config = options(stage === 'login' ? { ...login, headers: {}, auth: { ...login.auth, token: ref('/response/body') } } : {},
      () => stage === 'select' ? value : null);
    config.http.maxResponseBodyBytes = 5;
    config.http.resolveSecret = () => 'key';
    config.http.transport = (_, { method }) => Response.json(stage === 'data' || method === 'POST' ? value : null);
    const run = createServerExecutor(config)(lookup, user);
    if (overflow) await assert.rejects(run, { code: 'LIMIT_EXCEEDED' });
    else assert.equal(await run, stage === 'select' ? value : null);
  }
  for (const select of [() => undefined, () => new Map(), () => { throw Error('private'); }]) {
    await assert.rejects(createServerExecutor(options({}, select))(lookup, user), error =>
      error.code === 'HTTP_ERROR' && !JSON.stringify(error).includes('private'));
  }
});

test('one deadline covers admission through selection and late approval cannot restart transport', async () => {
  for (const stage of ['abort', 'authorize', 'transport', 'select']) {
    let now = 0, sends = 0, timer;
    const controller = new AbortController();
    const gate = Promise.withResolvers();
    const config = options({}, () => { if (stage === 'select') now = 5; return []; });
    config.requestTimeoutMs = 5;
    config.http.clock = { now: () => now, set(fn) { timer = fn; }, clear() { timer = undefined; } };
    config.authorize = () => { now = 0.25; return stage === 'abort' || stage === 'authorize' ? gate.promise : true; };
    config.http.authorize = () => { if (stage === 'transport') now = 5; return true; };
    config.http.transport = () => { sends++; return Response.json([]); };
    const run = createServerExecutor(config)(lookup, { ...user, signal: controller.signal });
    if (stage === 'abort') controller.abort();
    if (stage === 'authorize') { now = 5; timer(); }
    await assert.rejects(run, { code: stage === 'abort' ? 'CANCELLED' : 'TIMEOUT' });
    gate.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sends, stage === 'select' ? 1 : 0);
    assert.equal(timer, undefined);
  }
});

test('a failed server Secret lookup or Login redirect never starts a data request', async () => {
  for (const redirect of [true, false]) {
    const config = options(login);
    const sends = [];
    config.http.resolveSecret = () => {
      if (!redirect) throw Error('sensitive resolver detail');
      return 'test-only';
    };
    config.http.transport = (url, init) => {
      sends.push([url.pathname, init.redirect]);
      return new Response(null, { status: 302, headers: { Location: '/other' } });
    };
    await assert.rejects(createServerExecutor(config)(lookup, user), error =>
      error.code === 'HTTP_ERROR' && !JSON.stringify(error).includes('sensitive'));
    assert.deepEqual(sends, redirect ? [['/api/login', 'manual']] : []);
  }
});

test('host checks upstream aliases before publishing and no string changes during encoding', async () => {
  const config = options({ params: { Tenant: 'fixed' } });
  const publish = settings => {
    const fixed = settings.registry.get('Datasource', 'catalog').spec.params;
    const names = new Set(Object.keys(fixed).map(key => key.toLowerCase()));
    for (const route of Object.values(settings.datasources.catalog)) {
      if (Object.keys(route.ports).some(key => names.has(key.toLowerCase()))) throw Error('alias collision');
    }
    return createServerExecutor(settings);
  };
  const ports = config.datasources.catalog[path].ports;
  ports.tenant = port;
  assert.throws(() => publish(config), /alias collision/);
  delete ports.tenant;
  ports.color = { kind: 'Value', schema: { type: 'string' } };
  let approvals = 0;
  config.authorize = () => { approvals++; return true; };
  await assert.rejects(publish(config)({ ...lookup, params: { color: '\ud800' } }, user), { code: 'EXECUTION_BLOCKED' });
  assert.equal(approvals, 0);
});

test('cancelling between HTTP checks prevents the final policy call and transport', async () => {
  const config = options();
  const controller = new AbortController();
  let approvals = 0, sends = 0;
  config.http.authorize = () => {
    approvals++;
    // Let the initial approval settle, then abort during async request preparation.
    queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => controller.abort())));
    return true;
  };
  config.http.transport = () => { sends++; return Response.json([]); };
  await assert.rejects(createServerExecutor(config)(lookup, { ...user, signal: controller.signal }), { code: 'CANCELLED' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(approvals, 1);
  assert.equal(sends, 0);
});

test('missing Login token is an upstream failure only on the server path', async () => {
  const config = options(login);
  const sends = [];
  config.http.resolveSecret = () => 'test-key';
  config.http.transport = url => { sends.push(url.pathname); return Response.json({}); };
  await assert.rejects(createServerExecutor(config)(lookup, user), { code: 'HTTP_ERROR' });
  await assert.rejects(createHttpExecutor(config.http)({
    version: 1, requestId: 'direct', datasource: resource(login).spec,
    request: { method: 'GET', path }, inputs: {},
  }), { code: 'INPUT_NOT_READY' });
  assert.deepEqual(sends, ['/api/login', '/api/login']);
});

test('a per-call identity snapshot stays consistent while the host session changes', async () => {
  const session = { tenant: 'A' };
  const caller = Object.freeze({ tenant: session.tenant });
  const seen = [];
  const config = options(login, (_, context) => { seen.push(context.caller); return context.caller.tenant; });
  config.authorize = context => { seen.push(context.caller); return true; };
  config.http.authorize = context => { seen.push(context.caller); return true; };
  config.http.resolveSecret = (_, context) => { seen.push(context.caller); return 'key'; };
  config.http.transport = () => Response.json({ token: 'ok' });
  const running = createServerExecutor(config)(lookup, { caller });
  session.tenant = 'B';
  assert.equal(await running, 'A');
  assert.equal(seen.length, 8);
  assert.ok(seen.every(value => value === caller));
});

for (const queued of [false, true]) {
  test(`host snapshots isolate tenant and role changes ${queued ? 'while queued' : 'during approval'}`, async () => {
    const gate = Promise.withResolvers();
    const approvals = [], destinations = [], secrets = [], selections = [];
    const config = options(login, (_, { caller }) => {
      selections.push(caller);
      return caller.tenant;
    });
    if (queued) config.concurrency = { maxActive: 1, maxQueued: 3 };
    config.authorize = async ({ caller }) => {
      approvals.push(caller);
      await gate.promise;
      return caller.roles.includes('read');
    };
    config.http.authorize = ({ caller }) => { destinations.push(caller); return true; };
    config.http.resolveSecret = (_, { caller }) => { secrets.push(caller); return 'key'; };
    let sends = 0;
    config.http.transport = () => { sends++; return Response.json({ token: 'ok' }); };
    const execute = createServerExecutor(config);
    const session = { tenant: 'A', roles: ['read'] };
    const run = () => {
      const caller = Object.freeze({ tenant: session.tenant, roles: Object.freeze([...session.roles]) });
      return { caller, result: execute(lookup, { caller }) };
    };

    const holder = queued ? run() : undefined;
    const first = run();
    session.tenant = 'B';
    session.roles.push('edit');
    const second = run();
    session.roles.length = 0;
    const denied = run();
    const rejection = assert.rejects(denied.result, { code: 'EXECUTION_BLOCKED' });
    session.roles.push('read');
    assert.deepEqual(approvals, queued ? [holder.caller] : [first.caller, second.caller, denied.caller]);
    gate.resolve();
    if (holder) await holder.result;
    assert.deepEqual(await Promise.all([first.result, second.result]), ['A', 'B']);
    assert.deepEqual(first.caller.roles, ['read']);
    assert.deepEqual(second.caller.roles, ['read', 'edit']);

    await rejection;
    const allowed = queued ? [holder.caller, first.caller, second.caller] : [first.caller, second.caller];
    assert.equal(approvals.at(-1), denied.caller);
    assert.equal(sends, allowed.length * 2);
    for (const [calls, count] of [[approvals.slice(0, -1), 1], [destinations, 4], [secrets, 2], [selections, 1]]) {
      assert.equal(calls.length, allowed.length * count);
      for (const caller of allowed) assert.equal(calls.filter(value => value === caller).length, count);
    }
  });
}

// No timer can fire while a synchronous host callback occupies the event loop.
for (const stage of ['initial denial', 'final denial', 'policy exception', 'selector exception']) {
  test(`server deadline takes precedence over a late ${stage}`, async () => {
    for (const elapsed of [4.75, 5, 10]) {
      let now = 0, checks = 0, sends = 0;
      const config = options({}, () => {
        now = elapsed;
        throw Error('selection failed');
      });
      config.requestTimeoutMs = 5;
      config.http.clock = { now: () => now, set() {}, clear() {} };
      config.http.authorize = () => {
        checks++;
        if (stage === 'selector exception' || (stage === 'final denial' && checks === 1)) return true;
        now = elapsed;
        if (stage === 'policy exception') throw Error('policy failed');
        return false;
      };
      config.http.transport = () => { sends++; return Response.json([]); };
      const selecting = stage === 'selector exception';
      const original = selecting ? 'HTTP_ERROR' : 'EXECUTION_BLOCKED';
      await assert.rejects(createServerExecutor(config)(lookup, user), { code: elapsed >= 5 ? 'TIMEOUT' : original });
      assert.equal(checks, selecting || stage === 'final denial' ? 2 : 1);
      assert.equal(sends, selecting ? 1 : 0);
    }
  });
}

test('a settled cancellation wins over later expiry and direct HTTP keeps its denial contract', async () => {
  const controller = new AbortController();
  let now = 0;
  const config = options();
  config.requestTimeoutMs = 5;
  config.http.clock = { now: () => now, set() {}, clear() {} };
  config.http.authorize = () => {
    controller.abort();
    now = 10;
    return false;
  };
  const execute = createServerExecutor(config);
  await assert.rejects(execute(lookup, { ...user, signal: controller.signal }), { code: 'CANCELLED' });
  now = 0;
  const direct = createHttpExecutor({ ...config.http, requestTimeoutMs: 5 });
  await assert.rejects(direct({
    version: 1, requestId: 'direct', datasource: resource().spec, request: { method: 'GET', path }, inputs: {},
  }), { code: 'EXECUTION_BLOCKED' });
});

test('completed direct and server requests reuse one private cancellation signal per source', async t => {
  const any = t.mock.method(AbortSignal, 'any');
  const signal = new AbortController().signal;
  const plan = { version: 1, requestId: 'shared', datasource: resource().spec, request: { method: 'GET', path }, inputs: {} };
  for (let i = 0; i < 8; i++) {
    const config = options();
    await createHttpExecutor(config.http)(plan, { signal });
    await createServerExecutor(config)(lookup, { ...user, signal });
  }
  assert.equal(any.mock.calls.filter(call => call.arguments[0].includes(signal)).length, 1);
});

for (const mode of ['server', 'direct']) {
  test(`${mode} HTTP cancels only pending requests sharing the aborted signal`, async () => {
    const shared = new AbortController();
    const other = new AbortController();
    shared.signal.addEventListener('abort', event => event.stopImmediatePropagation());
    const config = options();
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const signals = [];
    config.http.transport = (_, { signal }) => {
      signals.push(signal);
      if (signals.length === 1) return Response.json([]);
      if (signals.length === 18) started.resolve();
      return pending.promise.then(() => Response.json([]));
    };
    const execute = mode === 'server' ? createServerExecutor(config) : createHttpExecutor(config.http);
    const input = mode === 'server' ? lookup : {
      version: 1, requestId: 'direct', datasource: resource().spec, request: { method: 'GET', path }, inputs: {},
    };
    const run = signal => execute(input, { ...user, signal });
    await run(shared.signal);
    const independent = run(other.signal);
    const cancelled = Promise.all(Array.from({ length: 16 }, () =>
      assert.rejects(run(shared.signal), { code: 'CANCELLED' })));
    await started.promise;
    shared.abort();
    await cancelled;
    assert.equal(signals.filter(signal => !signal.aborted).length, 1);
    await assert.rejects(run(shared.signal), { code: 'CANCELLED' });
    assert.equal(signals.length, 18);
    pending.resolve();
    await independent;
  });

  test(`${mode} HTTP observes caller abort even when another listener stops propagation`, async () => {
    const controller = new AbortController();
    controller.signal.addEventListener('abort', event => event.stopImmediatePropagation());
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const effects = [];
    const wait = () => { started.resolve(); return pending.promise; };
    const config = options(login);
    config.authorize = wait;
    config.http.authorize = mode === 'direct' ? wait : () => { effects.push('authorize'); return true; };
    config.http.resolveSecret = () => { effects.push('secret'); return 'key'; };
    config.http.transport = (_, init) => { effects.push(init.method); return Response.json({ token: 'ok' }); };
    const context = { ...user, signal: controller.signal };
    const run = mode === 'server' ? createServerExecutor(config)(lookup, context)
      : createHttpExecutor(config.http)({
        version: 1, requestId: 'direct', datasource: resource(login).spec, request: { method: 'GET', path }, inputs: {},
      }, context);
    await started.promise;
    const outcome = run.then(() => 'resolved', error => error.code);
    controller.abort();
    // The caller must be released even if the pending policy never settles.
    const early = await Promise.race([outcome, new Promise(resolve => setImmediate(resolve, 'waiting'))]);
    pending.resolve(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(effects, []);
    assert.equal(early, 'CANCELLED');
    assert.equal(await outcome, 'CANCELLED');
  });
}

test('an interrupted abort event during selection cannot release a late result', async () => {
  const controller = new AbortController();
  controller.signal.addEventListener('abort', event => event.stopImmediatePropagation());
  const config = options({}, (_, { signal }) => {
    controller.abort();
    return { aborted: signal.aborted };
  });
  await assert.rejects(createServerExecutor(config)(lookup, { ...user, signal: controller.signal }), { code: 'CANCELLED' });
});

for (const stage of ['Login', 'data']) {
  test(`server validates fixed ${stage} parameter strings before URL encoding`, async () => {
    const configure = value => {
      const source = structuredClone(login);
      const target = stage === 'Login' ? source.auth.request : source;
      target.params = { fixed: value, omitted: null, empty: [] };
      return options(source);
    };
    for (const value of ['x\ud800', '\udfff', ['ok', '\ud800'], ['\udc00', 'ok']]) {
      const config = configure(value);
      let effects = 0;
      config.authorize = config.http.authorize = config.http.resolveSecret = config.http.transport = () => { effects++; };
      assert.throws(() => createServerExecutor(config), { code: 'INVALID_DEFINITION' });
      assert.equal(effects, 0);
    }
    const config = configure(['한', '😀', '', false, 0]);
    config.http.resolveSecret = () => 'key';
    let params;
    config.http.transport = (url, { method }) => {
      if ((method === 'POST') === (stage === 'Login')) params = url.searchParams;
      return Response.json({ token: 'ok' });
    };
    await createServerExecutor(config)(lookup, user);
    assert.deepEqual(params.getAll('fixed'), ['한', '😀', '', 'false', '0']);
    assert.equal(params.has('omitted') || params.has('empty'), false);
  });
}

function selected(value, limit) {
  const config = options({}, () => value);
  config.http.maxResponseBodyBytes = limit;
  config.http.transport = () => Response.json(0);
  return createServerExecutor(config)(lookup, user);
}

test('selected JSON charges exact compact UTF-8 bytes including shared occurrences', async () => {
  const shared = JSON.parse('{"__proto__":{"ok":true}}');
  const key = 'x'.repeat(1023) + '😀';
  for (const value of [null, false, true, -0, 1e-7, 1e25, '', '\b\t\n\f\r"\\\u0000\u001f/\x7f\x80\u07ff\u0800',
    '\ud800x\udfff', key, { [key]: ['한', '😀'] }, [shared, shared], Object.assign(Object.create(null), { x: 1 })]) {
    const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes > 1) await assert.rejects(selected(value, bytes - 1), { code: 'LIMIT_EXCEEDED' });
    for (const limit of [bytes, bytes + 1]) {
      const result = await selected(value, limit);
      assert.deepEqual(result, structuredClone(value));
      if (Object.is(value, -0)) assert.ok(Object.is(result, -0));
      if (Array.isArray(value)) {
        assert.equal(result[0], result[1]);
        assert.notEqual(result[0], shared);
        assert.ok(Object.hasOwn(result[0], '__proto__'));
      }
    }
  }
});

test('selected arrays require dense indices only and invalid data is never delivered', async () => {
  const cycle = {};
  cycle.self = cycle;
  let reads = 0;
  const getter = { get value() { reads++; return 0; } };
  for (const value of [cycle, Array(1), Object.assign([], { extra: 1 }), Object.assign(Array(1), { extra: 1 }),
    { [Symbol()]: 0 }, { x: undefined }, [NaN], Infinity, [getter], Object.defineProperty({}, 'x', { value: 0 })]) {
    await assert.rejects(selected(value, 64), { code: 'HTTP_ERROR' });
  }
  assert.equal(reads, 0);
  await assert.rejects(selected({ get then() { reads++; throw Error(); } }, 64), { code: 'HTTP_ERROR' });
  assert.equal(reads, 1);
});

test('selected result stops at proven overflow without inspecting the remaining subtree', async () => {
  let visits = 0;
  const tail = new Proxy({ x: 1 }, {
    getOwnPropertyDescriptor(target, key) { visits++; return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  await assert.rejects(selected(['long string', tail], 8), { code: 'LIMIT_EXCEEDED' });
  assert.equal(visits, 0);
  assert.deepEqual(await selected([tail], 16), [{ x: 1 }]);
  assert.ok(visits > 0);
  await assert.rejects(selected([undefined, 'long string'], 8), { code: 'HTTP_ERROR' });
  await assert.rejects(selected(['long string', undefined], 8), { code: 'LIMIT_EXCEEDED' });
  await assert.rejects(selected(Array(100), 16), { code: 'LIMIT_EXCEEDED' });
  let shared = 0;
  for (let i = 0; i < 18; i++) shared = [shared, shared];
  await assert.rejects(selected(shared, 16), { code: 'LIMIT_EXCEEDED' });
});

test('selected results support deep nesting without recursive inspection or cloning', async () => {
  let value = 0;
  for (let i = 0; i < 20000; i++) value = [value];
  await assert.rejects(selected(value, 40000), { code: 'LIMIT_EXCEEDED' });
  let result = await selected(value, 40001);
  for (let i = 0; i < 20000; i++) result = result[0];
  assert.equal(result, 0);
});

test('selection captures before queued mutations and never shares snapshots across calls', async () => {
  const source = { item: 1 };
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const run = createServerExecutor(options({}, () => { started.resolve(); return pending.promise; }));
  const first = run(lookup, user);
  await started.promise;
  pending.resolve(source);
  queueMicrotask(() => { source.item = 2; });
  const result = await first;
  assert.equal(source.item, 2);
  assert.deepEqual(await run(lookup, user), { item: 2 });
  assert.deepEqual(result, { item: 1 });
});

test('capture rejects extra array fields and inspects then without promise assimilation', () => {
  let reads = 0;
  const overflow = () => assert.fail('unexpected overflow');
  for (const value of [Object.assign([], { extra: 'abc' }), { get then() { reads++; } }]) {
    assert.throws(() => capture(value, Array.isArray(value) ? 2 : 32, () => {}, overflow), TypeError);
  }
  assert.equal(reads, 0);
});

test('clock checks during selection cannot change a captured descriptor', async () => {
  let armed = false, reads = 0;
  const source = { first: 'ok', later: new Proxy({}, { ownKeys() { armed = true; return []; } }) };
  const config = options({}, () => source);
  config.http.clock = {
    now() {
      if (armed) {
        armed = false;
        Object.defineProperty(source, 'first', { get() { reads++; return 'changed'; } });
      }
      return 0;
    },
    set() {}, clear() {},
  };
  assert.deepEqual(await createServerExecutor(config)(lookup, user), { first: 'ok', later: {} });
  assert.ok(Object.getOwnPropertyDescriptor(source, 'first').get);
  assert.equal(reads, 0);
});

test('long selected strings and collections check the deadline and cancellation during capture', async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let capturing = false, ticks = 0;
    const config = options({}, () => {
      capturing = true;
      return cancel ? Array(512).fill(0) : 'x'.repeat(4096);
    });
    config.http.maxResponseBodyBytes = 2048;
    config.http.clock = {
      now() {
        if (capturing && ++ticks === (cancel ? 3 : 2)) {
          if (cancel) controller.abort();
          else return config.requestTimeoutMs;
        }
        return 0;
      },
      set() {}, clear() {},
    };
    await assert.rejects(createServerExecutor(config)(lookup, { ...user, signal: controller.signal }),
      { code: cancel ? 'CANCELLED' : 'TIMEOUT' });
  }
});

test('synchronous selection snapshots nested data before another caller can reuse it', async () => {
  const shared = { rows: [{ owner: '' }] };
  const run = createServerExecutor(options({}, (_, { caller }) => {
    shared.rows[0].owner = caller;
    return shared;
  }));
  const callers = ['alice', 'bob'];
  const results = await Promise.all(callers.map(caller => run(lookup, { caller })));
  assert.deepEqual(results, callers.map(owner => ({ rows: [{ owner }] })));
});

test('synchronous selection captures arrays and ordinary then fields before queued changes', async () => {
  for (const source of [[1], { then: 'text' }, { then: 0 }, { then: null }]) {
    const expected = structuredClone(source);
    const run = createServerExecutor(options({}, () => {
      queueMicrotask(() => { source[0] = 2; });
      return source;
    }));
    assert.deepEqual(await run(lookup, user), expected);
    assert.equal(source[0], 2);
  }
});

test('selection preserves PromiseLike receivers, single getter reads and sanitized rejection', async () => {
  let reads = 0;
  const thenable = {
    get then() {
      reads++;
      return function (resolve) { resolve(this === thenable); };
    },
  };
  assert.equal(await selected(thenable, 16), true);
  assert.equal(reads, 1);
  const inherited = Object.create({ then(resolve) { resolve('ok'); } });
  assert.equal(await selected(inherited, 16), 'ok');
  await assert.rejects(selected({ then(_, reject) { reject(Error('private')); } }, 16), { code: 'HTTP_ERROR' });
});

test('server publication rejects malformed enum strings even among valid choices', async () => {
  const configure = choices => {
    const config = options();
    config.datasources.catalog[path].ports.color = { ...port, schema: { type: 'string', enum: choices } };
    return config;
  };
  for (const choices of [['\ud800'], ['red', 'x\udfff'], ['\ud800x', 'blue']]) {
    assert.throws(() => createServerExecutor(configure(choices)), { code: 'INVALID_DEFINITION' });
  }
  const config = configure(['한', '😀']);
  config.http.transport = url => Response.json(url.searchParams.get('color'));
  const run = createServerExecutor(config);
  for (const color of ['한', '😀']) assert.equal(await run({ ...lookup, params: { color } }, user), color);
});

test('direct HTTP keeps URLSearchParams conversion while server publication requires well-formed strings', async () => {
  const params = { tag: ['x\ud800', false, 0, ''], skip: null };
  const config = options({ params });
  assert.throws(() => createServerExecutor(config), { code: 'INVALID_DEFINITION' });
  const direct = createHttpExecutor({ transport: url => Response.json([...url.searchParams]) });
  const plan = { version: 1, datasource: resource({ params }).spec, request: { method: 'GET', path }, inputs: {} };
  const { body } = await direct(plan);
  assert.deepEqual(body, [['tag', 'x\ufffd'], ['tag', 'false'], ['tag', '0'], ['tag', '']]);
});

const single = { maxActive: 1, maxQueued: 1 };
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('concurrency validates both own limits and snapshots them once per executor', async () => {
  const invalid = [null, [], {}, { maxActive: 1 }, { maxQueued: 1 }, { ...single, extra: 1 },
    Object.assign(Object.setPrototypeOf([], null), single),
    { ...single, get maxActive() { throw Error(); } }, { ...single, maxActive: 0 }];
  for (const value of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '1', NaN]) {
    invalid.push({ ...single, maxActive: value }, { ...single, maxQueued: value });
  }
  for (const concurrency of invalid) {
    assert.throws(() => createServerExecutor({ ...options(), concurrency }), { code: 'INVALID_DEFINITION' });
  }
  let reads = 0, capacity = 1;
  const run = createServerExecutor({ ...options(), get concurrency() {
    reads++;
    return { get maxActive() { reads++; return capacity; }, get maxQueued() { reads++; return 0; } };
  } });
  capacity = 2;
  const first = run(lookup, user);
  await assert.rejects(run(lookup, user), { code: 'QUEUE_FULL' });
  await first;
  assert.equal(reads, 3);
  const unlimited = createServerExecutor({ ...options(), concurrency: undefined });
  await Promise.all(Array.from({ length: 8 }, () => unlimited(lookup, user)));
});

test('2+2 shares FIFO across routes, isolates Login and rejects overflow before any policy', async () => {
  const seen = [], effects = [], gates = new Map();
  let active = 0, peak = 0;
  const config = options(login, (body, { caller, params }) => {
    effects.push(caller);
    return [body.owner, params.color];
  });
  config.datasources.catalog['/other'] = config.datasources.catalog[path];
  config.concurrency = { maxActive: 2, maxQueued: 2 };
  config.authorize = ({ caller }) => { seen.push(caller); return true; };
  config.http.authorize = ({ caller }) => { effects.push(caller); return true; };
  config.http.resolveSecret = (_, { caller }) => { effects.push(caller); return caller; };
  config.http.transport = async (_, init) => {
    if (init.method === 'POST') return Response.json({ token: JSON.parse(init.body).key });
    const headers = new Headers(init.headers);
    const owner = headers.get('X-Key');
    assert.equal(headers.get('Authorization'), 'Bearer ' + owner);
    const gate = Promise.withResolvers();
    gates.set(owner, gate);
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return Response.json({ owner });
  };
  const run = createServerExecutor(config);
  const input = structuredClone(lookup);
  const results = Promise.all(['a', 'b', 'c', 'd'].map(caller => run(
    caller === 'c' ? input : { ...lookup, path: '/other' }, { caller })));
  input.params.color = 'blue';
  const abort = new AbortController();
  const full = run(lookup, { caller: 'e', signal: abort.signal });
  abort.abort();
  await assert.rejects(full, { code: 'QUEUE_FULL', message: 'Server execution queue is full' });
  await nextTurn();
  assert.deepEqual(seen, ['a', 'b']);
  for (const caller of ['b', 'a', 'c', 'd']) {
    gates.get(caller).resolve();
    await nextTurn();
  }
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
  assert.deepEqual(await results, seen.map(name => [name, 'red']));
  assert.equal(effects.includes('e'), false);
  assert.equal(peak, 2);
});

function manualClock() {
  const timers = new Set();
  return {
    time: 0, timers,
    now() { return this.time; },
    set(callback) { timers.add(callback); return callback; },
    clear(callback) { timers.delete(callback); },
    fire(callback) { timers.delete(callback); callback(); },
  };
}

test('waiting cancellation immediately makes space and shared abort leaves unrelated calls intact', async () => {
  const gate = Promise.withResolvers(), seen = [];
  const run = createServerExecutor({ ...options(), concurrency: single, authorize({ caller }) {
    seen.push(caller);
    return caller === 'hold' ? gate.promise : true;
  } });
  const group = new AbortController(), other = new AbortController();
  const a = run(lookup, { caller: 'hold', signal: group.signal });
  const b = run(lookup, { caller: 'waiting', signal: other.signal });
  other.abort();
  const c = run(lookup, { caller: 'also waiting', signal: group.signal });
  group.abort();
  for (const result of await Promise.allSettled([a, b, c])) assert.equal(result.reason.code, 'CANCELLED');
  await run(lookup, user);
  gate.resolve(true);
  await nextTurn();
  assert.deepEqual(seen, ['hold', 'alice']);
});

test('expired waiters free space on observation and cannot authorize even with delayed timers', async () => {
  for (const waiterFirst of [true, false]) {
    const clock = manualClock(), seen = [];
    const config = options();
    config.http.clock = clock;
    const run = createServerExecutor({ ...config, concurrency: single, requestTimeoutMs: 5, authorize({ caller }) {
      seen.push(caller);
      return caller === 'a' ? new Promise(() => {}) : true;
    } });
    const a = run(lookup, { caller: 'a' });
    clock.time = 1;
    const b = run(lookup, { caller: 'b' });
    const [expireA, expireB] = clock.timers;
    clock.time = 6;
    await assert.rejects(run(lookup, user), { code: 'QUEUE_FULL' });
    if (waiterFirst) clock.fire(expireB);
    const d = waiterFirst && run(lookup, user);
    clock.fire(expireA);
    await Promise.all([a, b].map(call => assert.rejects(call, { code: 'TIMEOUT' })));
    await (d || run(lookup, user));
    assert.deepEqual(seen, ['a', 'alice']);
    assert.equal(clock.timers.size, 0);
  }
});

test('stalled approval, transfer and selection release seats before late completion', async () => {
  for (const stage of ['approve', 'send', 'select']) for (const timeout of [false, true]) {
    const gate = Promise.withResolvers(), clock = manualClock(), abort = new AbortController();
    let starts = 0, sends = 0, selections = 0;
    const config = options({}, () => ++selections === 1 && stage === 'select' ? gate.promise : []);
    config.http.clock = clock;
    config.authorize = () => ++starts === 1 && stage === 'approve' ? gate.promise : true;
    config.http.transport = () => ++sends === 1 && stage === 'send' ? gate.promise : Response.json([]);
    const run = createServerExecutor({ ...config, concurrency: single, requestTimeoutMs: 5 });
    const first = run(lookup, { ...user, signal: abort.signal });
    await nextTurn();
    clock.time = 2;
    const second = run(lookup, user);
    if (timeout) {
      clock.time = 5;
      clock.fire([...clock.timers][0]);
      abort.abort();
    } else abort.abort();
    await assert.rejects(first, { code: timeout ? 'TIMEOUT' : 'CANCELLED' });
    await second;
    if (timeout) gate.reject(Error('late'));
    else gate.resolve(stage === 'approve' ? true : stage === 'send' ? Response.json([]) : []);
    await nextTurn();
    assert.equal(starts, 2);
    assert.equal(sends, stage === 'approve' ? 1 : 2);
    assert.equal(selections, stage === 'select' ? 2 : 1);
    assert.equal(clock.timers.size, 0);
  }
});

test('waiting consumes the original deadline through selection', async () => {
  const clock = manualClock();
  const config = options({}, (_, { caller }) => {
    clock.time = caller === 'a' ? 4 : 5;
    return [];
  });
  config.http.clock = clock;
  const run = createServerExecutor({ ...config, concurrency: single, requestTimeoutMs: 5 });
  const first = run(lookup, { caller: 'a' });
  const second = run(lookup, user);
  await first;
  await assert.rejects(second, { code: 'TIMEOUT' });
});

test('policy and upstream failures cannot forge saturation or block the next caller', async () => {
  for (const stage of ['approval', 'secret', 'login', 'upstream', 'transport', 'select']) {
    let failed = false;
    function failOnce(where) {
      if (where !== stage || failed) return false;
      failed = true;
      if (where === 'login' || where === 'upstream') return true;
      throw { code: 'QUEUE_FULL' };
    }
    const config = options(login, () => { failOnce('select'); return []; });
    config.authorize = () => { failOnce('approval'); return true; };
    config.http.resolveSecret = () => { failOnce('secret'); return 'key'; };
    config.http.transport = (_, { method }) => {
      failOnce('transport');
      if (failOnce(method === 'POST' ? 'login' : 'upstream')) return new Response(null, { status: 503 });
      return Response.json({ token: 'ok' });
    };
    const run = createServerExecutor({ ...config, concurrency: single });
    const first = run(lookup, user);
    const second = run(lookup, user);
    await assert.rejects(first, { code: stage === 'approval' ? 'EXECUTION_BLOCKED' : 'HTTP_ERROR' });
    assert.deepEqual(await second, []);
  }
});

test('handoff reserves before clock cleanup, including cancellation before resumption', async () => {
  for (const cancel of [false, true]) {
    const config = options(), clock = manualClock(), abort = new AbortController();
    const seen = [];
    config.http.clock = clock;
    config.authorize = ({ caller }) => { seen.push(caller); return true; };
    const run = createServerExecutor({ ...config, concurrency: single });
    let nested;
    const clear = clock.clear;
    clock.clear = function (id) {
      clear.call(clock, id);
      clock.clear = clear;
      nested = run(lookup, { caller: 'c' });
      if (cancel) abort.abort();
    };
    const a = run(lookup, { caller: 'a' });
    const b = run(lookup, { caller: 'b', signal: abort.signal });
    await a;
    if (cancel) await assert.rejects(b, { code: 'CANCELLED' });
    else await b;
    await nested;
    assert.deepEqual(seen, cancel ? ['a', 'c'] : ['a', 'b', 'c']);
  }
});

test('clock reentry orders calls by admission and final cleanup sees a free seat', async () => {
  const config = options(), clock = manualClock();
  const seen = [];
  config.authorize = ({ caller }) => { seen.push(caller); return true; };
  config.http.clock = clock;
  const run = createServerExecutor({ ...config, concurrency: { maxActive: 1, maxQueued: 0 } });
  let ticks = 0, nested, after;
  clock.now = () => {
    if (++ticks === 4) nested = run(lookup, { caller: 'nested' });
    return 0;
  };
  await assert.rejects(run(lookup, user), { code: 'QUEUE_FULL' });
  await nested;
  const clear = clock.clear;
  clock.clear = id => {
    clock.clear = clear;
    clear.call(clock, id);
    after = run(lookup, { caller: 'after' });
  };
  await run(lookup, user);
  await after;
  assert.deepEqual(seen, ['nested', 'alice', 'after']);
});

test('abort reentry still counts the active seat and does not block another instance', async () => {
  const abort = new AbortController();
  let nested;
  const config = { ...options(), concurrency: { maxActive: 1, maxQueued: 0 } };
  const independent = createServerExecutor(config);
  config.authorize = ({ signal }) => {
    signal.addEventListener('abort', () => { nested = run(lookup, user); });
    return new Promise(() => {});
  };
  const run = createServerExecutor(config);
  const first = run(lookup, { ...user, signal: abort.signal });
  await independent(lookup, user);
  abort.abort();
  await assert.rejects(nested, { code: 'QUEUE_FULL' });
  await assert.rejects(first, { code: 'CANCELLED' });
});

test('a replacement queues synchronously after abort and succeeds when the holder finishes', async () => {
  const seen = [], gate = Promise.withResolvers(), abort = new AbortController();
  const run = createServerExecutor({ ...options(), concurrency: single, authorize({ caller }) {
    seen.push(caller);
    return caller === 'holder' ? gate.promise : true;
  } });
  const holder = run(lookup, { caller: 'holder' });
  const waiting = run(lookup, { caller: 'cancelled', signal: abort.signal });
  abort.abort();
  const replacement = run(lookup, user);
  await assert.rejects(waiting, { code: 'CANCELLED' });
  assert.deepEqual(seen, ['holder']);
  gate.resolve(true);
  await Promise.all([holder, replacement]);
  assert.deepEqual(seen, ['holder', 'alice']);
});

test('server context failures cannot impersonate saturation or expose foreign details', async () => {
  const forged = { code: 'QUEUE_FULL', message: 'foreign', secret: 'private' };
  const brokenSignal = new AbortController().signal;
  let reads = 0;
  Object.defineProperty(brokenSignal, 'aborted', { get() {
    if (++reads > 1) throw forged;
    return false;
  } });
  for (const concurrency of [undefined, { maxActive: 1, maxQueued: 0 }]) {
    let approvals = 0;
    const run = createServerExecutor({ ...options(), concurrency, authorize() { approvals++; return true; } });
    reads = 0;
    for (const context of [
      { get caller() { throw forged; } },
      { ...user, get signal() { throw forged; } },
      new Proxy(user, { getOwnPropertyDescriptor() { throw forged; } }),
      { ...user, signal: {} },
      { ...user, signal: brokenSignal },
    ]) {
      await assert.rejects(run(lookup, context), error => {
        assert.deepEqual(error, { code: 'HTTP_ERROR', message: 'HTTP execution failed' });
        return true;
      });
    }
    await assert.rejects(run(lookup, {}), { code: 'EXECUTION_BLOCKED' });
    assert.equal(approvals, 0);
    await run(lookup, user);
    assert.equal(approvals, 1);
  }
});

test('denied waiter skips every downstream step and hands the seat to the next caller', async () => {
  const gate = Promise.withResolvers();
  const approvals = [], destinations = [], secrets = [], transfers = [], selections = [];
  const config = options(login, (body, { caller }) => {
    selections.push(caller);
    return { caller, owner: body.owner };
  });
  config.concurrency = { maxActive: 1, maxQueued: 2 };
  config.authorize = ({ caller }) => {
    approvals.push(caller);
    return caller === 'a' ? gate.promise : caller !== 'b';
  };
  config.http.authorize = ({ caller }) => { destinations.push(caller); return true; };
  config.http.resolveSecret = (_, { caller }) => { secrets.push(caller); return caller; };
  config.http.transport = (_, { method, body, headers }) => {
    const owner = method === 'POST' ? JSON.parse(body).key : new Headers(headers).get('X-Key');
    transfers.push([method, owner]);
    return Response.json(method === 'POST' ? { token: owner } : { owner });
  };
  const run = createServerExecutor(config);
  const [a, b, c] = ['a', 'b', 'c'].map(caller => run(lookup, { caller }));
  assert.deepEqual(approvals, ['a']);
  gate.resolve(true);
  await assert.rejects(b, { code: 'EXECUTION_BLOCKED' });
  assert.deepEqual(await Promise.all([a, c]), [{ caller: 'a', owner: 'a' }, { caller: 'c', owner: 'c' }]);
  assert.deepEqual(approvals, ['a', 'b', 'c']);
  assert.equal(destinations.includes('b'), false);
  assert.equal(secrets.includes('b'), false);
  assert.deepEqual(transfers, [['POST', 'a'], ['GET', 'a'], ['POST', 'c'], ['GET', 'c']]);
  assert.deepEqual(selections, ['a', 'c']);
});
