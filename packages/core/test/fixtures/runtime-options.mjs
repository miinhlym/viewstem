// @ts-check
// Shared by the Node Core suite and the browser bundle of the public Svelte renderer.
import { createRegistry, createStateStore, defineCodeAction, defineResourceSet } from '@viewstem/core';

/** @typedef {import('@viewstem/core').Runtime} Runtime */
/** @typedef {import('@viewstem/core').RuntimeOptions} Options */
/** @template T @typedef {T extends unknown ? keyof T : never} KeysOfUnion */
/** @typedef {KeysOfUnion<Options>} RuntimeKey */
/** @typedef {{runtime: Runtime, dispose: () => Promise<void>}} Host */
/** @typedef {(options: Options) => Host} Factory */
/** @typedef {(value: unknown, extra?: Options) => Host} Open */
/** @typedef {(open: Open) => Promise<void>} OptionTest */

/** @param {unknown} actual @param {unknown} expected */
function equal(actual, expected) {
  if (actual !== expected) throw Error(`Expected ${expected}, got ${actual}`);
}

const turn = () => new Promise(resolve => setTimeout(resolve, 0));
const render = { id: 'leaf', componentRef: 'Leaf' };
const contract = /** @type {const} */ ({ kind: 'Component', id: 'Leaf', spec: {} });
const query = /** @type {const} */ ({
  sources: { item: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: '/data' } } },
  transform: { input: { '@path': '/sources/item' } },
});
const action = /** @type {const} */ ({
  steps: [{ kind: 'Query', id: 'q', spec: query }],
  output: { schema: true, value: { '@path': '/steps/q' } },
});
const response = () => ({ status: 200, headers: {}, body: 42 });
const answer = /** @type {const} */ ({
  kind: 'Action', id: 'answer', spec: { steps: [{ kind: 'Assert', condition: true }], output: { schema: true, value: 42 } },
});

/** @param {Runtime} runtime */
function bind(runtime) {
  runtime.registry.registerResourceSet(defineResourceSet({
    id: 'fixture', version: '1', components: [{ contract, connectorId: 'test', implementation: {} }],
  }));
}

/** @param {Promise<unknown>} promise */
async function errorCode(promise) {
  try { await promise; } catch (error) { return /** @type {import('@viewstem/core').PublicError} */ (error).code; }
  return undefined;
}

function timer() {
  let now = 0;
  /** @type {Map<unknown, {run: () => void, delay: number}>} */
  const tasks = new Map();
  const clock = {
    now: () => now,
    /** @param {() => void} run @param {number} delay */
    setTimeout(run, delay) { tasks.set(run, { run, delay }); return run; },
    /** @param {unknown} token */
    clearTimeout(token) { tasks.delete(token); },
  };
  return {
    clock, http: { now: clock.now, set: clock.setTimeout, clear: clock.clearTimeout },
    /** @param {number} delay */
    expect(delay) {
      const task = [...tasks.values()].find(task => task.delay === delay);
      if (!task) throw Error(`Missing timer for ${delay}ms`);
      return () => { now += delay; task.run(); };
    },
  };
}

/** @param {Open} open */
async function http(open) {
  let secrets = 0, sends = 0;
  const hooks = { resolveSecret() { secrets++; return 'secret'; }, transport() { sends++; return Response.json(42); } };
  for (const invalid of [undefined, {}, hooks, { ...hooks, authorize: 1 }]) {
    try { open(invalid); throw Error('Missing policy accepted'); }
    catch (error) {
      const failure = /** @type {import('@viewstem/core').PublicError} */ (error);
      equal(failure.code, 'INVALID_DEFINITION');
      equal(failure.location, '/http/authorize');
      equal(failure.message, 'http.authorize must be a function');
    }
  }
  equal(secrets, 0);
  equal(sends, 0);
  for (const auto of [true, false]) for (const denied of [0, 1, 2]) {
    let checks = 0, actions = 0;
    sends = 0;
    const { runtime } = open({ ...hooks, authorize: () => ++checks !== denied }, {
      authorize: () => { actions++; return true; },
    });
    let code;
    if (auto) {
      bind(runtime);
      const view = await runtime.createView({ render, queries: { result: { query } } });
      const report = await view.whenSettled(view.initial);
      equal(report.queryErrors.length, denied ? 1 : 0);
      code = report.queryErrors[0]?.error.code;
    } else code = await errorCode(runtime.invokeAction({ action }));
    equal(code, denied ? 'EXECUTION_BLOCKED' : undefined);
    equal(actions, auto ? 0 : 1);
    equal(checks, denied || 2);
    equal(sends, denied ? 0 : 1);
  }
}

/** @satisfies {Record<RuntimeKey, OptionTest>} */
const tests = {
  async registry(open) {
    const registry = createRegistry();
    const host = open(registry);
    equal(host.runtime.registry, registry);
    await host.dispose();
    registry.registerResources([answer]);
    equal(registry.get('Action', 'answer').id, 'answer');
  },
  async stateStore(open) {
    const store = createStateStore();
    const host = open(store);
    equal(host.runtime.stateStore, store);
    await host.dispose();
    equal(store.createScope().registerState('value', { schema: true, initial: 42 }).read(), 42);
    store.dispose();
  },
  async resources(open) {
    equal(await open([answer]).runtime.invokeAction({ actionRef: 'answer' }), 42);
  },
  async componentContracts(open) {
    equal(open([contract]).runtime.registry.get('Component', 'Leaf').id, 'Leaf');
  },
  async functions(open) {
    const { runtime } = open([{ name: 'answer', inputs: [], output: { type: 'number' }, run: () => 42 }]);
    equal(await runtime.invokeAction({ action: {
      steps: [{ kind: 'Variable', id: 'v', spec: { expression: 'answer()' } }],
      output: { schema: true, value: { '@path': '/steps/v' } },
    } }), 42);
  },
  async hostCapabilities(open) {
    const { runtime } = open({ read: () => 42 });
    runtime.registry.registerAction(defineCodeAction({
      definition: { kind: 'Action', id: 'read', spec: { output: { schema: { type: 'number' } } } },
      requires: ['read'],
    }).implement(({ capabilities }) => /** @type {() => number} */ (capabilities.read)()));
    equal(await runtime.invokeAction({ actionRef: 'read' }), 42);
  },
  async resourceResolver(open) {
    const { runtime } = open(() => ({ kind: 'View', id: 'remote', spec: { render } }));
    bind(runtime);
    equal((await runtime.createView({ ref: 'remote' })).exportDefinition().render.id, 'leaf');
  },
  async authorize(open) {
    let checks = 0, sends = 0;
    const { runtime } = open(() => false, { http: {
      authorize: () => { checks++; return true; }, transport: async () => { sends++; return Response.json(42); },
    } });
    equal(await errorCode(runtime.invokeAction({ action })), 'EXECUTION_BLOCKED');
    equal(checks, 0);
    equal(sends, 0);
  },
  async requestExecutor(open) {
    equal(await open(async () => response()).runtime.invokeAction({ action }), 42);
  },
  async maxConcurrentQueryRequests(open) {
    let started = 0;
    let release = () => {};
    const gate = new Promise(resolve => { release = () => resolve(undefined); });
    const { runtime } = open(1, { requestExecutor: async () => { started++; await gate; return response(); } });
    const requests = [runtime.invokeAction({ action }), runtime.invokeAction({ action })];
    await turn();
    const before = started;
    release();
    await Promise.all(requests);
    equal(before, 1);
    equal(started, 2);
  },
  async requestTimeoutMs(open) {
    const outer = timer(), inner = timer();
    const { runtime } = open(1234, { clock: outer.clock, http: {
      clock: inner.http, authorize: () => true, transport: () => new Promise(() => {}),
    } });
    const result = errorCode(runtime.invokeAction({ action }));
    await turn();
    outer.expect(1234);
    inner.expect(1234)();
    equal(await result, 'TIMEOUT');
  },
  async clock(open) {
    const fake = timer();
    const { runtime } = open(fake.clock, { requestTimeoutMs: 1234, requestExecutor: () => new Promise(() => {}) });
    const result = errorCode(runtime.invokeAction({ action }));
    await turn();
    fake.expect(1234)();
    equal(await result, 'TIMEOUT');
  },
  async urlCleanupTimeoutMs(open) {
    const fake = timer();
    const { runtime } = open(10, { clock: fake.clock });
    bind(runtime);
    let current = () => false, release = () => {};
    const pending = new Promise(resolve => { release = () => resolve(undefined); });
    /** @type {import('@viewstem/core').ViewOptions} */
    const options = { url: { bindings: [{ state: 'value', key: 'owned' }], adapter: {
      read: () => 'https://example.test/?owned=8', subscribe: () => () => {},
      async writeOwned(_, context) { current = context.isCurrent; await pending; },
    } } };
    const source = /** @type {const} */ ({ render, states: { value: { kind: 'State', schema: { type: 'integer' }, initial: 1 } } });
    const view = await runtime.createView(source, options);
    await view.whenSettled(view.initial);
    await view.replace(source, options);
    await turn();
    equal(current(), true);
    fake.expect(10)();
    await turn();
    equal(current(), false);
    release();
  },
  http,
};

const forms = ['own', 'hidden', 'inherited'];
/** @param {object} base @param {string} key @param {string} form @param {() => unknown} get */
function settings(base, key, form, get) {
  const target = form === 'inherited' ? Object.create(Object.defineProperty({}, key, { get })) : {};
  if (form !== 'inherited') Object.defineProperty(target, key, { get, enumerable: form === 'own' });
  return Object.assign(target, base);
}

/** @param {(key: string, form: string, test: OptionTest) => Promise<void>} run */
async function matrix(run) {
  const seen = new Set();
  for (const [key, test] of Object.entries(tests)) for (const form of forms) {
    try { await run(key, form, test); }
    catch (error) { throw Error(`${key}/${form}: ${JSON.stringify(error)} ${String(error)}`, { cause: error }); }
    seen.add(key + '/' + form);
  }
  equal(seen.size, Object.keys(tests).length * 3);
  return seen.size;
}

/** @param {Factory} create */
export async function verifyCreation(create) {
  return matrix(async (key, form, test) => {
    const original = globalThis.fetch;
    let sends = 0, opened = 0;
    globalThis.fetch = async () => { sends++; return Response.json(null); };
    /** @type {Host[]} */
    const hosts = [];
    try {
      await test((value, extra = {}) => {
        let reads = 0;
        const options = settings(extra, key, form, () => { reads++; return value; });
        Object.defineProperty(options, 'unrelated', { enumerable: true, get() { throw Error('Unrelated getter'); } });
        const host = create(options);
        hosts.push(host);
        opened++;
        equal(reads, 1);
        return host;
      });
      if (!opened) throw Error('Option not exercised');
      equal(sends, 0);
    } finally {
      globalThis.fetch = original;
      for (const host of hosts) await host.dispose();
    }
  });
}

/** @param {(options: {runtime: Runtime}) => Host} renderer @param {() => Runtime} create */
export async function verifyInjection(renderer, create) {
  return matrix(async (key, form) => {
    const runtime = create();
    try {
      runtime.registry.registerResources([answer]);
      let reads = 0;
      const options = settings({ runtime }, key, form, () => { reads++; throw Error('Conflicting getter'); });
      let code;
      try { renderer(options); } catch (error) { code = /** @type {import('@viewstem/core').PublicError} */ (error).code; }
      equal(code, 'INVALID_DEFINITION');
      equal(reads, 0);
      equal(await runtime.invokeAction({ actionRef: 'answer' }), 42);
      const control = { runtime, connectors: [], onError() {} };
      const borrowed = renderer(control);
      equal(borrowed.runtime, runtime);
      await borrowed.dispose();
      equal(await runtime.invokeAction({ actionRef: 'answer' }), 42);
    } finally { await runtime.dispose(); }
  });
}
