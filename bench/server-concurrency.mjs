// Run in fresh processes with node --expose-gc bench/server-concurrency.mjs <dist> <mode>.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';

const [, , dist, mode] = process.argv;
const load = name => import(pathToFileURL(resolve(dist, name + '.js')));
const { createRegistry } = await load('index');
const { createServerExecutor } = await load('http');
const request = { datasourceRef: 'api', path: '/items' };
let starts = 0;
const timers = new Set();
function executor(concurrency, approve = () => true, clock) {
  return createServerExecutor({
    registry: createRegistry([{ kind: 'Datasource', id: 'api', spec: { kind: 'Http', baseUrl: 'https://example.test' } }]),
    datasources: { api: { '/items': { select: value => value } } },
    authorize(context) { starts++; return approve(context); },
    requestTimeoutMs: 300000,
    http: { authorize: () => true, maxResponseBodyBytes: 128, transport: () => Response.json([1]), clock },
    ...(concurrency ? { concurrency } : {}),
  });
}
async function measure(execute, width, count) {
  const times = [];
  const start = performance.now();
  for (let i = 0; i < count; i += width) {
    await Promise.all(Array.from({ length: width }, async (_, caller) => {
      const before = performance.now();
      await execute(request, { caller });
      times.push(performance.now() - before);
    }));
  }
  const elapsed = performance.now() - start;
  assert.equal(times.length, count);
  times.sort((a, b) => a - b);
  return { perSecond: 1000 * count / elapsed, p95Ms: times[Math.ceil(count * .95) - 1] };
}
async function retention(shared) {
  const clock = {
    now: () => performance.now(),
    set(fn, ms) { const id = setTimeout(fn, ms); timers.add(id); return id; },
    clear(id) { timers.delete(id); clearTimeout(id); },
  };
  const gate = Promise.withResolvers();
  const execute = executor({ maxActive: 1, maxQueued: 512 }, ({ caller }) => caller === 'hold' ? gate.promise : true, clock);
  const active = new AbortController();
  const blocker = execute(request, { caller: 'hold', signal: active.signal });
  async function batch() {
    const group = new AbortController();
    const controllers = Array.from({ length: 512 }, () => shared ? group : new AbortController());
    const pending = controllers.map(({ signal }, caller) => execute(request, { caller, signal }));
    for (const controller of new Set(controllers)) controller.abort();
    for (const result of await Promise.allSettled(pending)) assert.equal(result.reason?.code, 'CANCELLED');
    assert.equal(timers.size, 1);
  }
  const heap = [];
  for (let i = 0; i < 20; i++) {
    await batch();
    await turn();
    global.gc();
    global.gc();
    heap.push(process.memoryUsage().heapUsed);
  }
  assert.equal(starts, 1);
  gate.resolve(true);
  await blocker;
  await execute(request, { caller: 'probe', signal: active.signal });
  assert.equal(starts, 2);
  assert.equal(timers.size, 0);
  return { heap, timers: timers.size };
}
// Hold one approval, queue the rest, then deny each without issuing HTTP.
async function drain(depth) {
  const gate = Promise.withResolvers();
  const execute = executor({ maxActive: 1, maxQueued: depth }, ({ caller }) =>
    caller === 0 ? gate.promise : false);
  const calls = Array.from({ length: depth + 1 }, (_, caller) => execute(request, { caller }));
  assert.equal(starts, 1);
  const settled = Promise.allSettled(calls);
  const start = performance.now();
  gate.resolve(false);
  const results = await settled;
  const ms = performance.now() - start;
  assert.equal(starts, depth + 1);
  for (const result of results) assert.equal(result.reason?.code, 'EXECUTION_BLOCKED');
  return { depth, ms };
}

async function run() {
  if (mode === 'drain') {
    const depth = Number(process.argv[4] ?? 32000);
    assert.ok(Number.isSafeInteger(depth) && depth > 0);
    return drain(depth);
  }
  if (mode === 'shared' || mode === 'individual') return retention(mode === 'shared');
  if (mode === 'full') {
    const gate = Promise.withResolvers();
    const execute = executor({ maxActive: 1, maxQueued: 0 }, () => gate.promise);
    const pending = execute(request, { caller: 'hold' });
    const stats = await measure((...args) => assert.rejects(execute(...args), { code: 'QUEUE_FULL' }), 8, 10000);
    gate.resolve(true);
    await pending;
    assert.equal(starts, 1);
    return stats;
  }
  assert.ok(['omitted', 'enabled'].includes(mode));
  const execute = executor(mode === 'enabled' && { maxActive: 8, maxQueued: 8 });
  await measure(execute, 8, 2000);
  const stats = await measure(execute, 8, 10000);
  assert.equal(starts, 12000);
  return stats;
}
console.log(JSON.stringify({ node: process.version, dist, mode, ...await run() }));
