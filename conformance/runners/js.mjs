import { createRegistry, createRuntime, createStateStore } from '@viewstem/core';
import { compileCel } from '@viewstem/core/cel';
import { bindTestComponents } from '../../packages/core/test/fixtures/components.mjs';

const observation = (step, actual) => ({ step, actual });
const errorCode = error => {
  if (typeof error?.code !== 'string') throw error;
  return { code: error.code };
};

// These tags exist only in the shared fixture transport, never in product DSL.
function decodeValue(schema, value) {
  const type = schema?.['x-viewstem-type'];
  // The shared contract validates transport tags and duplicates before dispatch.
  if (type === 'set') return new Set(value.values);
  if (type === 'map') return new Map(value.entries);
  return value;
}

function encodeSnapshot(snapshot, schema) {
  if (snapshot.status !== 'ready') return snapshot;
  const type = schema?.['x-viewstem-type'];
  if (type === 'set') {
    if (!(snapshot.value instanceof Set)) return { status: 'wrong-type', received: Object.prototype.toString.call(snapshot.value) };
    return { status: 'ready', value: { $set: [...snapshot.value] } };
  }
  if (type === 'map') {
    if (!(snapshot.value instanceof Map)) return { status: 'wrong-type', received: Object.prototype.toString.call(snapshot.value) };
    return { status: 'ready', value: { $map: [...snapshot.value] } };
  }
  return snapshot;
}

function value(input) {
  const store = createStateStore();
  let scope;
  try {
    scope = store.createScope();
    const state = scope.registerState('value', {
      schema: input.schema, initial: decodeValue(input.schema, input.value),
    });
    return [observation('snapshot', encodeSnapshot(state.getSnapshot(), input.schema))];
  } finally { scope?.dispose(); store.dispose(); }
}

function state(input) {
  const store = createStateStore();
  let scope;
  try {
    scope = store.createScope();
    const cell = scope.registerState(input.name, input.declaration);
    const rows = [observation('before', cell.getSnapshot())];
    cell.write(input.accepted);
    rows.push(observation('accepted', cell.getSnapshot()));
    let rejected = { accepted: true };
    try { cell.write(input.rejected); }
    catch (error) { rejected = errorCode(error); }
    rows.push(observation('rejected', rejected), observation('after', cell.getSnapshot()));
    return rows;
  } finally { scope?.dispose(); store.dispose(); }
}

async function withRuntime(input, run, options = {}, signal) {
  const store = createStateStore();
  const views = [];
  let runtime;
  try {
    const registry = createRegistry();
    bindTestComponents(registry, [{ kind: 'Component', id: 'ConformanceLeaf', spec: {} }]);
    if (input.resources) registry.registerResources(input.resources);
    runtime = createRuntime({ registry, stateStore: store,
      requestExecutor() { throw Error('Unexpected transport outside controlled Query'); }, ...options });
    const createView = async definition => {
      const view = await runtime.createView(definition, { signal });
      views.push(view);
      return view;
    };
    return await run({ registry, createView });
  } finally {
    for (const view of views.reverse()) view.dispose();
    runtime?.dispose();
    store.dispose();
  }
}

async function derived(input, signal) {
  return withRuntime(input, async ({ createView }) => {
    const view = await createView(input.view);
    await view.whenSettled(view.initial);
    const rows = [observation('initial', view.getState(input.outputState).getSnapshot())];
    view.getState(input.write.state).write(input.write.value);
    rows.push(observation('updated', view.getState(input.outputState).getSnapshot()));
    return rows;
  }, {}, signal);
}

async function cycle(input, signal) {
  const control = await withRuntime(input, async ({ createView }) => {
    const view = await createView(input.controlView);
    await view.whenSettled(view.initial);
    return observation('control', view.getState(input.outputState).getSnapshot());
  }, {}, signal);
  const candidate = structuredClone(input.controlView);
  const { state, port, value } = input.cycleBinding;
  candidate.states[state].inputs[port] = value;
  const apply = await withRuntime(input, async ({ createView }) => {
    try { await createView(candidate); return { created: true }; }
    catch (error) { return errorCode(error); }
  }, {}, signal);
  return [control, observation('apply', apply)];
}

function cel(input, budget = false) {
  // Compilation/setup failures cannot satisfy the evaluation-error checkpoint.
  const evaluate = compileCel(input.expression, budget ? input.options : undefined);
  let actual;
  try { actual = { value: evaluate(input.bindings) }; }
  catch (error) { if (!budget) throw error; actual = errorCode(error); }
  return [observation('evaluate', actual)];
}

export function settledQuery(snapshot, count) {
  const actual = { count, status: snapshot.status };
  if (snapshot.status === 'error') Object.assign(actual, errorCode(snapshot.error));
  if (snapshot.data !== undefined) actual.data = snapshot.data;
  return observation('settled', actual);
}

async function query(input, signal) {
  const started = Promise.withResolvers(), reply = Promise.withResolvers(), requests = [];
  // An abort may precede createView returning and reaching the request wait.
  started.promise.catch(() => {});
  const abort = () => {
    started.reject(signal.reason);
    reply.resolve({ status: 200, headers: {}, body: null });
  };
  signal?.addEventListener('abort', abort, { once: true });
  const timers = new Set();
  const clock = {
    now: 0,
    setTimeout(callback, milliseconds) { const token = { callback, milliseconds }; timers.add(token); return token; },
    clearTimeout(token) { timers.delete(token); },
  };
  try {
    return await withRuntime(input, async ({ createView }) => {
      const view = await createView(input.view);
      await started.promise;
      signal?.throwIfAborted();
      const { request, datasource } = requests[0];
      const rows = [observation('request', {
        count: requests.length, method: request.method, path: request.path,
        ...(request.baseUrl === undefined ? {} : { baseUrl: request.baseUrl }),
        datasource: { kind: datasource?.kind, baseUrl: datasource?.baseUrl },
      })];
      if (Object.hasOwn(input.reply, 'error')) reply.reject(input.reply.error);
      else reply.resolve(input.reply.response);
      await view.whenSettled(view.initial);
      signal?.throwIfAborted();
      // Extra requests were rejected by the executor. Keep their count for comparison.
      const snapshot = view.getQuery(input.query).getSnapshot();
      rows.push(settledQuery(snapshot, requests.length));
      return rows;
    }, { clock, requestExecutor(plan) {
      requests.push(plan);
      if (requests.length !== 1) throw Error('Unexpected additional controlled request');
      started.resolve();
      return reply.promise;
    } }, signal);
  } finally {
    signal?.removeEventListener('abort', abort);
    reply.resolve({ status: 200, headers: {}, body: null });
    timers.clear();
  }
}

async function action(input, signal) {
  return withRuntime(input, async ({ registry, createView }) => {
    let calls = 0;
    registry.registerAction(input.action, ({ inputs }) => { calls++; return inputs.label; });
    const view = await createView(input.view);
    await view.whenSettled(view.initial);
    let actual;
    try { actual = { value: await view.invokeAction(input.call) }; }
    catch (error) { actual = errorCode(error); }
    return [observation('invoke', actual), observation('calls', calls)];
  }, {}, signal);
}

const procedures = { value, state, derived, cycle, cel: input => cel(input), budget: input => cel(input, true), query, action };

export async function runJS({ id, kind, input }, signal) {
  signal?.throwIfAborted();
  if (!Object.hasOwn(procedures, kind)) throw Error(`Unsupported JS procedure ${kind} for ${id}`);
  return procedures[kind](input, signal);
}
