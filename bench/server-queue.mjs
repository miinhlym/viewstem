// node --expose-gc bench/server-queue.mjs [path/to/concurrency.mjs]
// Measure ticket handoff separately from HTTP, timer and policy costs.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate as turn } from 'node:timers/promises';

const source = process.argv[2] ?? 'packages/core/src/http/concurrency.mjs';
const { createTickets } = await import(pathToFileURL(resolve(source)));
function heap() {
  global.gc();
  global.gc();
  return process.memoryUsage().heapUsed;
}

function batch(ticket, depth, cancel) {
  const active = ticket();
  assert.equal(active.enter(), true);
  const waiters = Array.from({ length: depth }, ticket);
  for (const item of waiters) assert.ok(item.enter() instanceof Promise);
  assert.equal(ticket().enter(), false);
  const filled = heap();
  const start = performance.now();
  if (cancel) {
    // Remove every other waiter, then clear the remaining queue.
    for (let i = 1; i < depth; i += 2) waiters[i].withdraw();
    for (let i = 0; i < depth; i += 2) waiters[i].withdraw();
    active.finish();
  } else {
    active.finish();
    for (const item of waiters) item.finish();
  }
  return { ms: performance.now() - start, filled };
}

for (const depth of [1000, 16000, 32000, 64000]) {
  for (const cancel of [false, true]) {
    const ticket = createTickets(1, depth);
    batch(createTickets(1, 1000), 1000, cancel);
    await turn();
    const empty = heap();
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const { ms, filled } = batch(ticket, depth, cancel);
      await turn();
      const retained = heap() - empty;
      const probe = ticket();
      assert.equal(probe.enter(), true);
      probe.finish();
      samples.push({ ms, filledBytes: filled - empty, retainedBytes: retained });
    }
    console.log(JSON.stringify({ node: process.version, source, depth, cancel, samples }));
  }
}
