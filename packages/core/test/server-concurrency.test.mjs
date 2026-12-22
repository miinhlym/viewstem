import test from 'node:test';
import assert from 'node:assert/strict';
import { createTickets } from '../src/http/concurrency.mjs';

test('FIFO seats stay reserved across cancellation before resumption and duplicate cleanup', async () => {
  const ticket = createTickets(2, 2);
  const [a, b, c, d, e, f] = Array.from({ length: 6 }, ticket);
  assert.equal(a.enter(), true);
  assert.equal(b.enter(), true);
  const first = c.enter(), second = d.enter();
  assert.equal(e.enter(), false);
  e.finish();
  a.finish();
  a.finish();
  const last = f.enter();
  assert.ok(last instanceof Promise);
  c.withdraw();
  c.finish();
  assert.equal(await first, true);
  assert.equal(await second, true);
  b.finish();
  assert.equal(await last, true);
  d.finish();
  f.finish();
  const x = ticket(), y = ticket();
  assert.equal(x.enter(), true);
  assert.equal(y.enter(), true);
  x.finish();
  y.finish();
});

test('withdrawal frees exactly one waiting position without releasing the active seat', async () => {
  for (const index of [0, 1, 2]) {
    const ticket = createTickets(1, 3);
    const active = ticket();
    active.enter();
    const queue = [ticket(), ticket(), ticket()];
    const wakes = queue.map(item => item.enter());
    queue[index].withdraw();
    queue[index].finish();
    assert.equal(await wakes[index], false);
    const replacement = ticket();
    const wake = replacement.enter();
    assert.ok(wake instanceof Promise);
    assert.equal(ticket().enter(), false);
    active.finish();
    for (const item of queue) item.finish();
    assert.equal(await wake, true);
    replacement.finish();
    assert.equal(ticket().enter(), true);
  }
});

test('zero wait and cleanup before entry never create spare seats', () => {
  const ticket = createTickets(1, 0);
  const active = ticket(), unused = ticket();
  assert.equal(active.enter(), true);
  unused.withdraw();
  unused.finish();
  assert.equal(ticket().enter(), false);
  active.finish();
  assert.equal(ticket().enter(), true);
});

test('deep FIFO survives repeated cancellation, refill and drain on one executor', async () => {
  const depth = 4096;
  const ticket = createTickets(1, depth);
  for (let round = 0; round < 3; round++) {
    let holder = ticket();
    assert.equal(holder.enter(), true);
    const order = [];
    function enqueue(id) {
      const item = ticket();
      const result = item.enter().then(granted => {
        if (granted) order.push(id);
        return granted;
      });
      return { item, result, id };
    }
    const queue = Array.from({ length: depth }, (_, id) => enqueue(id));
    const cancelled = new Set([0, depth - 1]);
    for (let i = depth - 2; i > 0; i -= 3) cancelled.add(i);
    for (const i of cancelled) queue[i].item.withdraw();
    const survivors = queue.filter(({ id }) => !cancelled.has(id));
    for (let i = 0; i < cancelled.size; i++) survivors.push(enqueue(depth + i));
    assert.equal(ticket().enter(), false);
    for (const i of cancelled) assert.equal(await queue[i].result, false);
    for (const { item } of survivors) {
      holder.finish();
      holder = item;
    }
    holder.finish();
    await Promise.all(survivors.map(entry => entry.result));
    assert.deepEqual(order, survivors.map(entry => entry.id));
  }
});

test('removing the final waiter leaves the queue reusable while the seat stays held', async () => {
  const ticket = createTickets(1, 2);
  const holder = ticket();
  holder.enter();
  for (let i = 0; i < 8; i++) {
    const a = ticket(), b = ticket();
    const results = [a.enter(), b.enter()];
    a.withdraw();
    b.withdraw();
    assert.deepEqual(await Promise.all(results), [false, false]);
  }
  const last = ticket();
  const ready = last.enter();
  holder.finish();
  assert.equal(await ready, true);
  last.finish();
  assert.equal(ticket().enter(), true);
});
