import { memoryUrl, withUrlStartBudget } from './fixtures/state/url-adapter.mjs';
import { bindTestComponents } from './fixtures/components.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, createStateStore } from '@viewstem/core';
import { createRuntime } from './fixtures/runtime-operations.mjs';
import { compilePorts, stateValue } from '../src/ports.mjs';
import { compileCel } from '@viewstem/core/cel';
const integer = { type: 'integer' }, string = { type: 'string' }, date = { 'x-viewstem-type': 'date' };
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

// The trigger's queued write enters round 1; only starts made by its delivery
// consume the work counter. Keep the callbacks finite independently of limits.
function atFeedbackStart(run, used = 9999, prepare = () => ({})) {
  const store = createStateStore(), scope = store.createScope();
  const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
  const queued = scope.registerState('queued', { schema: integer, initial: 0 });
  const prepared = prepare({ store, scope, trigger, queued });
  let result, caught, ran = false;
  const start = store.subscribe(trigger.address, ({ changes }) => { if (changes.length) queued.write(1); });
  const execute = store.subscribe(queued.address, ({ changes }) => {
    if (!changes.length || ran) return;
    ran = true;
    for (let index = 0; index < used; index++) store.transaction(() => {});
    try { result = run({ store, scope, trigger, queued, ...prepared }); } catch (error) { caught = error; }
  });
  trigger.write(1);
  start(); execute();
  // Assertions in isolated listeners would otherwise become Store diagnostics.
  if (caught) throw caught;
  return { store, scope, trigger, queued, result };
}

test('feedback charges failed and empty transactions at entry, and batches transaction internals once', () => {
  for (const mode of ['empty', 'throw', 'writeBatch', 'transaction', 'invalid']) {
    const sentinel = Error('rollback');
    let failure, refusal, finalValue, created;
    const { store, queued } = atFeedbackStart(({ store, scope, queued }) => {
      if (mode === 'empty') store.transaction(() => {});
      if (mode === 'throw') try { store.transaction(() => { queued.write(7); throw sentinel; }); } catch (error) { failure = error; }
      if (mode === 'writeBatch') store.writeBatch([[queued, 7]]);
      if (mode === 'transaction') store.transaction(() => {
        queued.write(7); queued.write(8); store.transaction(() => {});
        created = store.createScope(); created.registerState('nested', { schema: integer, initial: 9 });
      });
      if (mode === 'invalid') try { queued.write('bad'); } catch (error) { failure = error; }
      try { store.transaction(() => { finalValue = 'must not run'; }); } catch (error) { refusal = error; }
    });
    assert.equal(finalValue, undefined, mode);
    if (mode === 'invalid') assert.equal(failure.code, 'TYPE_MISMATCH');
    else assert.equal(failure, mode === 'throw' ? sentinel : undefined);
    assert.equal(refusal.code, 'LIMIT_EXCEEDED');
    assert.equal(queued.read(), mode === 'writeBatch' ? 7 : mode === 'transaction' ? 8 : 1);
    if (created) assert.equal(created.getState('nested').read(), 9);
    assert.equal(store.getDiagnostics().length, 1);
    assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'work', round: 2, state: queued.address });
    queued.write(2); assert.equal(queued.read(), 2); store.dispose();
  }
});

test('the final admitted operation owns preparation despite independent getter reentry', () => {
  let reentrant, denied, iterations = 0;
  const { store, queued } = atFeedbackStart(({ store, queued }) => {
    store.writeBatch({ [Symbol.iterator]() {
      iterations++;
      try { queued.write(99); } catch (error) { reentrant = error; }
      return [[queued, 7]][Symbol.iterator]();
    } });
    try { queued.reset(); } catch (error) { denied = error; }
  });
  assert.equal(iterations, 1); assert.equal(queued.read(), 7);
  assert.equal(reentrant.code, 'LIMIT_EXCEEDED'); assert.equal(denied, reentrant);
  assert.equal(store.getDiagnostics().length, 1); store.dispose();
});

test('refused entry points have no preparation, initialization or acquisition effects', async () => {
  let denial, touched = 0, calls = 0;
  const { store, scope, queued } = atFeedbackStart(({ store, scope, queued }) => {
    const refuse = operation => { try { operation(); } catch (error) { denial ??= error; if (error !== denial) throw Error('denial identity changed'); calls++; } };
    const changes = { [Symbol.iterator]() { touched++; return [][Symbol.iterator](); } };
    const declaration = { get schema() { touched++; return integer; }, initial: 5 };
    refuse(() => queued.write(5)); refuse(() => queued.reset());
    refuse(() => store.writeBatch(changes)); refuse(() => scope.removeState('queued'));
    refuse(() => scope.registerState('refused', declaration)); refuse(() => scope.replaceState('queued', declaration));
    refuse(() => store.transaction(() => touched++)); refuse(() => store.createScope());
    refuse(() => store.registerReaction(scope, { get watch() { touched++; return [queued]; }, target: queued, value: 0 }));
    refuse(() => scope.connectClock(queued, { now() { touched++; return 5; }, subscribe() { touched++; return () => {}; } }));
  }, 10000);
  await tick();
  assert.equal(calls, 10); assert.equal(touched, 0); assert.equal(queued.read(), 1);
  assert.throws(() => scope.getState('refused'), { code: 'REFERENCE_NOT_FOUND' });
  assert.equal(store.getDiagnostics().length, 1); assert.equal(denial.code, 'LIMIT_EXCEEDED'); store.dispose();
});

test('initial and subsequent notifications keep the internal subscriber private', () => {
  const store = createStateStore(), scope = store.createScope();
  const state = scope.registerState('count', { schema: integer, initial: 0 });
  const receivers = [], observed = [];
  store.subscribe(state.address, function () {
    receivers.push(this);
    if (this) this.selector = 'unrelated';
  });
  store.subscribe(state.address, ({ changes }) => {
    if (changes.length) observed.push(state.read());
  });
  state.write(1);
  state.write(2);
  assert.deepEqual(receivers, [undefined, undefined, undefined]);
  assert.deepEqual(observed, [1, 2]);
  assert.deepEqual(store.getDiagnostics(), []);
  store.dispose();
});

test('queued URL errors share the feedback denial and only charge independent callback writes', () => {
  for (const mode of ['sealed', 'exact', 'spare']) {
    const store = createStateStore(), scope = store.createScope();
    const target = scope.registerState('target', { schema: integer, initial: 0 });
    const probe = scope.registerState('probe', { schema: integer, initial: 0 });
    const events = [];
    let first, second;
    store.subscribe(probe.address, ({ changes }) => { if (changes.length) events.push(probe.read()); });
    const connection = store.connectUrl({
      adapter: memoryUrl('?p.target=bad').adapter, bindings: [{ target }], restore: false,
      onError() {
        events.push('start');
        try { probe.write(42); } catch (error) { second = error; }
        events.push('end');
      },
    });
    withUrlStartBudget({ store, scope }, mode === 'spare' ? 2 : 1, () => {
      connection.restore();
      if (mode === 'sealed') try { probe.write(3); } catch (error) { first = error; }
    });
    assert.equal(connection.isReady(), true);
    if (mode === 'spare') {
      assert.deepEqual(events, ['start', 42, 'end']);
      assert.deepEqual(store.getDiagnostics(), []);
    } else {
      assert.deepEqual(events, ['start', 'end']);
      assert.equal(probe.read(), 0);
      assert.equal(second.code, 'LIMIT_EXCEEDED');
      if (mode === 'sealed') assert.equal(second, first);
      assert.equal(store.getDiagnostics().length, 1);
      assert.equal(store.getDiagnostics()[0], second);
    }
    probe.write(5); assert.equal(probe.read(), 5);
    store.dispose();
  }
});

async function feedbackView(store, inputs, registerActions) {
  const registry = createRegistry(), ports = {}, bindings = {};
  for (const key of Object.keys(inputs)) {
    ports[key] = { kind: 'State', schema: integer };
    bindings[key] = { '@path': '/ports/' + key };
  }
  registerActions?.(registry, ports);
  bindTestComponents(registry, [{ kind: 'Component', id: 'Leaf', spec: { ports } }]);
  const runtime = createRuntime({ registry, stateStore: store });
  const { view, initialComplete } = await runtime.createView({
    view: { ports, render: { id: 'leaf', componentRef: 'Leaf', inputs: bindings } }, inputs,
  });
  await initialComplete;
  return { runtime, view, linked: view.getSnapshot().roots[0].inputs };
}

test('direct, nested View and Action State calls spend one feedback start before validation', async () => {
  for (const path of ['direct', 'view', 'action', 'cancelled']) {
    const store = createStateStore(), scope = store.createScope();
    const count = scope.registerState('count', { schema: integer, initial: 1 });
    const probe = scope.registerState('probe', { schema: integer, initial: 0 });
    const ready = Promise.withResolvers(), release = Promise.withResolvers();
    const { runtime, view, linked } = await feedbackView(store, { count }, (registry, ports) => {
      registry.registerAction({ kind: 'Action', id: 'hold', spec: { ports } }, async ({ inputs }) => {
        ready.resolve(inputs.count);
        await release.promise;
      });
    });
    let handle = path === 'direct' ? count : linked.count, running;
    try {
      if (path === 'action' || path === 'cancelled') {
        running = runtime.invokeAction({ owner: view, actionRef: 'hold', inputs: { count: linked.count } });
        handle = await Promise.race([ready.promise, running]);
        if (path === 'cancelled') {
          const rejected = assert.rejects(running, { code: 'CANCELLED' });
          view.dispose();
          running = rejected;
          await rejected;
        }
      }
      for (const remaining of [1, 0, 2]) for (const op of ['invalid', 'write', 'same', 'reset']) {
        const label = [path, remaining, op].join('/');
        count.write(2); probe.write(0);
        const before = store.getDiagnostics().length;
        let error, next;
        withUrlStartBudget({ store, scope: store.createScope() }, remaining, () => {
          if (path !== 'cancelled') { handle.read(); handle.getSnapshot(); }
          try {
            if (op === 'reset') handle.reset();
            else handle.write(op === 'invalid' ? 'bad' : op === 'same' ? 2 : 3);
          } catch (caught) { error = caught; }
          try { probe.write(42); } catch (caught) { next = caught; }
        });
        const cancelled = path === 'cancelled', denied = remaining <= (cancelled ? 0 : 1);
        assert.equal(error?.code, cancelled ? 'CANCELLED' : !remaining ? 'LIMIT_EXCEEDED' : op === 'invalid' ? 'TYPE_MISMATCH' : undefined, label);
        assert.equal(next?.code, denied ? 'LIMIT_EXCEEDED' : undefined, label);
        assert.equal(count.read(), cancelled || !remaining ? 2 : op === 'reset' ? 1 : op === 'write' ? 3 : 2, label);
        assert.equal(probe.read(), denied ? 0 : 42, label);
        const added = store.getDiagnostics().slice(before);
        assert.equal(added.length, Number(denied), label);
        if (denied) {
          assert.equal(added[0], next);
          assert.equal(JSON.parse(next.location).reason, 'work');
          if (!remaining && !cancelled) assert.equal(error, next);
        }
        probe.write(7); assert.equal(probe.read(), 7);
      }
    } finally {
      release.resolve(); await running;
      runtime.dispose(); store.dispose();
    }
  }
});

test('a transaction started by a replay callback gets one start and restores admission on exit', async () => {
  for (const mode of ['sealed', 'fit', 'next', 'throw']) {
    const store = createStateStore(), scope = store.createScope();
    const register = name => scope.registerState(name, { schema: integer, initial: 0 });
    const target = register('target'), a = register('a'), b = register('b'), probe = register('probe');
    const { runtime, linked } = await feedbackView(store, { a, b });
    const seen = [], failure = Error('exit');
    let reads = 0, first, nested, next;
    store.subscribe([a.address, b.address], ({ changes }) => { if (changes.length) seen.push([a.read(), b.read()]); });
    const connection = store.connectUrl({
      adapter: { ...memoryUrl().adapter, read: () => ++reads === 1 ? '?p.target=1' : '?p.target=bad' },
      bindings: [{ target }], restore: false,
      onError() {
        try {
          store.transaction(() => {
            if (mode === 'throw') throw failure;
            linked.a.write(1);
            store.transaction(() => linked.b.write(2));
          });
        } catch (error) { nested = error; }
        if (mode !== 'fit') try { probe.write(42); } catch (error) { next = error; }
      },
    });
    withUrlStartBudget({ store, scope }, mode === 'sealed' ? 1 : 2, () => {
      store.transaction(() => connection.restore());
      if (mode === 'sealed') try { probe.write(3); } catch (error) { first = error; }
    });
    assert.equal(reads, 2);
    assert.deepEqual(seen, mode === 'sealed' || mode === 'throw' ? [] : [[1, 2]]);
    assert.equal(nested, mode === 'sealed' ? first : mode === 'throw' ? failure : undefined);
    assert.equal(probe.read(), 0);
    if (mode === 'fit') assert.deepEqual(store.getDiagnostics(), []);
    else {
      assert.equal(next.code, 'LIMIT_EXCEEDED');
      if (mode === 'sealed') assert.equal(next, first);
      assert.equal(store.getDiagnostics().length, 1);
    }
    probe.write(7); assert.equal(probe.read(), 7);
    runtime.dispose(); store.dispose();
  }
});

test('queued adapter reads can catch a denied write or propagate it as a terminal failure', () => {
  for (const external of [false, true]) for (const propagate of [false, true]) {
    const store = createStateStore(), scope = store.createScope(), endpoint = memoryUrl();
    const target = scope.registerState('target', { schema: integer, initial: 0 });
    const probe = scope.registerState('probe', { schema: integer, initial: 0 });
    let refusal, caught;
    const connection = store.connectUrl({
      adapter: { ...endpoint.adapter, read() {
        try { probe.write(42); } catch (error) { caught = error; if (propagate) throw error; }
        return '?p.target=8';
      } },
      bindings: [{ target }], restore: false,
    });
    withUrlStartBudget({ store, scope }, 1, () => {
      if (external) endpoint.navigate('?p.target=8');
      else connection.restore();
      try { probe.write(3); } catch (error) { refusal = error; }
    });
    assert.equal(refusal.code, 'LIMIT_EXCEEDED'); assert.equal(caught, refusal);
    assert.equal(probe.read(), 0); assert.equal(target.read(), propagate ? 0 : 8);
    assert.equal(connection.isReady(), !propagate);
    assert.equal(endpoint.listeners.size, propagate ? 0 : 1);
    assert.deepEqual(connection.getDiagnostics().map(item => item.kind), propagate ? ['connect'] : []);
    assert.equal(store.getDiagnostics().length, 1);
    store.dispose();
  }
});

test('sparse selectors preserve initial delivery, diagnostic context and unsubscribe during feedback', () => {
  for (const empty of [false, true]) {
    const seen = [];
    const { store, trigger, queued, result: stop } = atFeedbackStart(({ store, trigger, queued }) => {
      const selector = new Array(2);
      if (!empty) selector.push(trigger.address, queued.address);
      return store.subscribe(selector, ({ changes }) => {
        seen.push(changes.length);
        if (!changes.length) trigger.write(9);
      });
    }, 10000);
    assert.deepEqual(seen, [0]);
    assert.equal(typeof stop, 'function');
    assert.equal(trigger.read(), 1);
    const diagnostics = store.getDiagnostics();
    assert.deepEqual(diagnostics.map(error => error.code), ['LIMIT_EXCEEDED']);
    assert.deepEqual(JSON.parse(diagnostics[0].location).state, empty ? queued.address : trigger.address);
    trigger.write(2);
    stop();
    trigger.write(3);
    assert.deepEqual(seen, empty ? [0] : [0, 1]);
    store.dispose();
  }
});

test('filtered listener address and unrelated failures survive atomic batch refusal', () => {
  const store = createStateStore(), scope = store.createScope();
  const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
  const a = scope.registerState('a', { schema: integer, initial: 0 });
  const b = scope.registerState('b', { schema: integer, initial: 0 });
  const seen = [], unrelated = { code: 'ASSERTION_FAILED' };
  store.subscribe(trigger.address, ({ changes }) => { if (changes.length) store.writeBatch([[a, 1], [b, 1]]); });
  store.subscribe(b.address, ({ changes }) => {
    if (!changes.length) return;
    for (let index = 0; index < 10000; index++) store.transaction(() => {});
    b.write(2);
  });
  store.subscribe(b.address, ({ changes }) => { if (changes.length) throw unrelated; });
  store.subscribe([a.address, b.address], ({ changes }) => { if (changes.length) seen.push([changes.map(change => change.target.name), a.read(), b.read()]); });
  assert.doesNotThrow(() => trigger.write(1));
  assert.deepEqual(seen, [[['a', 'b'], 1, 1]]);
  assert.deepEqual(store.getDiagnostics().map(error => error.code), ['LIMIT_EXCEEDED', 'ASSERTION_FAILED']);
  assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'work', round: 2, state: b.address });
  store.dispose();
});

test('accepted final Clock initialization buffers once and rejects independent reentrant acquisition', () => {
  let reentrant, stops = 0, subscriptions = 0, ticks, stop;
  const { store, scope, queued } = atFeedbackStart(({ scope, queued }) => {
    stop = scope.connectClock(queued, {
      now() { try { scope.connectClock(queued, { now: () => 99, subscribe: () => () => {} }); } catch (error) { reentrant = error; } return 5; },
      subscribe(listener) { subscriptions++; ticks = listener; listener(6); return () => stops++; },
    });
  });
  assert.equal(reentrant.code, 'LIMIT_EXCEEDED'); assert.equal(subscriptions, 1);
  assert.equal(queued.read(), 6); assert.equal(store.getDiagnostics().length, 1);
  ticks(7); assert.equal(queued.read(), 7);
  scope.dispose(); stop(); assert.equal(stops, 1); ticks(8); store.dispose();
});

test('Scope and Reaction acquisition cost a start while direct repeated cleanup remains available', () => {
  for (const kind of ['scope', 'reaction']) {
    let release, denial, acquired;
    const { store, scope, trigger, queued } = atFeedbackStart(({ store, scope, trigger, queued }) => {
      if (kind === 'scope') { acquired = store.createScope(); release = () => acquired.dispose(); }
      else release = store.registerReaction(scope, { watch: [trigger], target: queued, value: 4 });
      try { store.createScope(); } catch (error) { denial = error; }
      for (let index = 0; index < 10000; index++) release();
    });
    assert.equal(denial.code, 'LIMIT_EXCEEDED'); assert.equal(store.getDiagnostics().length, 1);
    if (kind === 'scope') assert.throws(() => acquired.registerState('late', { schema: integer }), { code: 'CANCELLED' });
    else { trigger.write(2); assert.equal(queued.read(), 1); }
    scope.dispose(); store.dispose();
  }
});

test('cleanup after refusal cannot acquire new Scope or mutate, and Clock stop diagnoses only independent failures', () => {
  let stopDenial, stopCalls = 0;
  const store = createStateStore(), scope = store.createScope(), owner = store.createScope();
  const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
  const queued = scope.registerState('queued', { schema: integer, initial: 0 });
  const stops = [], failure = { code: 'ASSERTION_FAILED' };
  stops.push(owner.connectClock(queued, { now: () => 0, subscribe: () => () => {
    stopCalls++; try { store.createScope(); } catch (error) { stopDenial = error; } queued.write(8);
  } }));
  stops.push(owner.connectClock(queued, { now: () => 0, subscribe: () => () => { stopCalls++; throw failure; } }));
  store.subscribe(trigger.address, ({ changes }) => { if (changes.length) queued.write(1); });
  const unsubscribe = store.subscribe(queued.address, ({ changes }) => {
    if (!changes.length) return;
    for (let index = 0; index < 10000; index++) store.transaction(() => {});
    try { queued.write(7); } catch {}
    owner.dispose(); owner.dispose();
  });
  trigger.write(1); unsubscribe();
  assert.equal(stopCalls, 2); assert.equal(stopDenial.code, 'LIMIT_EXCEEDED');
  assert.equal(queued.read(), 1);
  assert.deepEqual(store.getDiagnostics().map(error => error.code), ['LIMIT_EXCEEDED', 'ASSERTION_FAILED']);
  for (const stop of stops) stop(); assert.equal(stopCalls, 2);
  queued.write(9); assert.equal(queued.read(), 9); store.dispose();
});

test('Clock rollback cannot grow its own cleanup list or start another mutation', () => {
  for (const mode of ['direct', 'replay', 'sealed']) {
    let starts = 0, stops = 0, now = 0, denial, refused, ran = false;
    const attach = (store, scope, target) => {
      const clock = {
        now() { now++; return 8; },
        subscribe() {
          starts++;
          return () => {
            // Bound the failure independently, even if every stop adds another Clock.
            if (++stops >= 8) return;
            try { store.transaction(() => { ran = true; }); } catch (error) { refused = error; }
            scope.connectClock(target, clock);
          };
        },
      };
      scope.connectClock(target, clock);
      scope.connectClock(target, clock);
    };
    let store, queued;
    if (mode === 'direct') {
      store = createStateStore();
      const scope = store.createScope(), failure = Error('abort');
      queued = scope.registerState('queued', { schema: integer, initial: 1 });
      assert.throws(() => store.transaction(() => { attach(store, scope, queued); throw failure; }), e => e === failure);
    } else {
      ({ store, queued } = atFeedbackStart(({ store, scope, trigger, queued }) => {
        scope.replaceState('trigger', { schema: integer, initial: 2 });
        store.transaction(() => { trigger.write(9); attach(store, scope, queued); });
        if (mode === 'sealed') try { queued.write(3); } catch (error) { denial = error; }
      }, mode === 'sealed' ? 9998 : 0));
    }
    assert.deepEqual([now, starts, stops, ran, queued.read()], [2, 2, 2, false, 1], mode);
    if (mode === 'sealed') {
      assert.equal(denial.code, 'LIMIT_EXCEEDED');
      assert.equal(refused, denial);
    } else assert.equal(refused.code, 'CANCELLED');
    assert.deepEqual(store.getDiagnostics().map(e => e.code), mode === 'sealed'
      ? ['LIMIT_EXCEEDED', 'CANCELLED'] : Array(mode === 'direct' ? 2 : 3).fill('CANCELLED'));
    queued.write(2); assert.equal(queued.read(), 2);
    store.dispose(); assert.equal(stops, 2);
  }
});

test('failed public operations consume the last start before validation and reuse the denial', () => {
  for (const kind of ['duplicate', 'register', 'replace', 'remove', 'batch', 'reaction']) {
    let touched = 0;
    const { store, queued } = atFeedbackStart(({ store, queued, attempt }) => {
      const expected = ['register', 'replace', 'remove'].includes(kind) ? 'CANCELLED' : 'INVALID_DEFINITION';
      assert.throws(attempt, { code: expected });
      let denial;
      try { queued.write(3); } catch (error) { denial = error; }
      assert.equal(denial?.code, 'LIMIT_EXCEEDED', kind);
      assert.throws(attempt, error => error === denial);
    }, 9999, ({ store, queued }) => {
      const closed = store.createScope();
      closed.dispose();
      if (kind === 'duplicate') store.connectUrl({
        adapter: { read: () => 'https://example.org/', subscribe: () => () => {}, writeOwned() {} },
        bindings: [{ target: queued }], restore: false,
      });
      const attempt = {
        duplicate: () => store.connectUrl({ get adapter() { touched++; } }),
        register: () => closed.registerState('x', { schema: integer }),
        replace: () => closed.replaceState('x', { schema: integer }),
        remove: () => closed.removeState('x'),
        batch: () => store.writeBatch([], {}),
        reaction: () => store.registerReaction({}, { get watch() { touched++; } }),
      }[kind];
      return { attempt };
    });
    assert.equal(touched, 0); assert.equal(queued.read(), 1);
    assert.deepEqual(store.getDiagnostics().map(e => e.code), ['LIMIT_EXCEEDED']);
    queued.write(4); assert.equal(queued.read(), 4); store.dispose();
  }
});

test('a final admitted stale replay retains atomic rollback and releases tentative Clock resources', () => {
  let stops = 0, created, denial;
  const { store, scope, queued } = atFeedbackStart(({ store, scope, trigger, queued }) => {
    scope.replaceState('trigger', { schema: integer, initial: 2 });
    for (let index = 0; index < 9998; index++) store.transaction(() => {});
    store.transaction(() => {
      queued.write(9); trigger.write(9);
      created = store.createScope();
      created.connectClock(queued, { now: () => 8, subscribe: () => () => stops++ });
    });
    try { store.createScope(); } catch (error) { denial = error; }
  }, 0);
  assert.equal(denial.code, 'LIMIT_EXCEEDED'); assert.equal(queued.read(), 1);
  assert.equal(scope.getState('trigger').read(), 2); assert.equal(stops, 1);
  assert.throws(() => created.registerState('late', { schema: integer }), { code: 'CANCELLED' });
  assert.deepEqual(store.getDiagnostics().map(error => error.code), ['LIMIT_EXCEEDED', 'CANCELLED']);
  queued.write(2); assert.equal(queued.read(), 2); store.dispose();
});

test('tentative Scope disposal rolls back at the final start without stopping its Clock', () => {
  let owner, stop, tickClock, stops = 0, caught, denial;
  const rollback = Error('tentative rollback');
  const { store, queued } = atFeedbackStart(({ store }) => {
    try { store.transaction(() => { owner.dispose(); throw rollback; }); } catch (error) { caught = error; }
    try { store.createScope(); } catch (error) { denial = error; }
  }, 9999, ({ store, queued }) => {
    owner = store.createScope();
    stop = owner.connectClock(queued, { now: () => 0, subscribe(listener) { tickClock = listener; return () => stops++; } });
    return {};
  });
  assert.equal(caught, rollback); assert.equal(denial.code, 'LIMIT_EXCEEDED');
  assert.equal(stops, 0); assert.equal(queued.read(), 1); tickClock(2); assert.equal(queued.read(), 2);
  owner.dispose(); stop(); assert.equal(stops, 1); assert.equal(store.getDiagnostics().length, 1); store.dispose();
});

test('Clock cleanup with no enclosing listener records its known mutation target', () => {
  let owner, stops = 0;
  const { store, queued } = atFeedbackStart(({ store }) => store.transaction(() => owner.dispose()), 9999, ({ store, queued }) => {
    owner = store.createScope();
    owner.connectClock(queued, { now: () => 0, subscribe: () => () => { stops++; queued.write(9); } });
    return {};
  });
  assert.equal(stops, 1); assert.equal(queued.read(), 1); assert.equal(store.getDiagnostics().length, 1);
  assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'work', round: 3, state: queued.address });
  queued.write(2); assert.equal(queued.read(), 2); store.dispose();
});

for (const mode of ['clock', 'untrusted', 'restore', 'external', 'remove', 'multiple']) {
  test(`cleanup denial reports a known target without calling host getters (${mode})`, async () => {
    let owner, touched = 0, removal;
    const { store, queued } = atFeedbackStart(({ store }) => store.transaction(() => owner.dispose()), 9999,
      ({ store, scope, trigger, queued }) => {
        owner = store.createScope();
        const time = scope.registerState('time', { schema: integer, initial: 0 });
        const endpoint = memoryUrl();
        const bindings = [{ target: queued }];
        if (mode === 'multiple' || mode === 'remove') bindings.unshift({ target: trigger });
        const connection = store.connectUrl({ adapter: endpoint.adapter, bindings, restore: false });
        const clock = { get now() { touched++; return () => 0; }, subscribe: () => () => {} };
        owner.connectClock(time, { now: () => 0, subscribe: () => () => {
          if (mode === 'clock') scope.connectClock(queued, clock);
          else if (mode === 'untrusted') scope.connectClock({ get address() { touched++; return queued.address; } }, clock);
          else if (mode === 'external') endpoint.navigate('?p.queued=8');
          else if (mode === 'remove') removal = connection.removeOwned([queued]);
          else connection.restore();
        } });
        return {};
      });
    if (mode === 'remove') assert.deepEqual(await removal, { applied: false });
    assert.equal(touched, 0, mode);
    assert.equal(queued.read(), 1, mode);
    const errors = store.getDiagnostics();
    assert.deepEqual(errors.map(error => error.code), ['LIMIT_EXCEEDED'], mode);
    const expected = { reason: 'work', round: 3 };
    if (mode !== 'untrusted' && mode !== 'multiple') expected.state = queued.address;
    assert.deepEqual(JSON.parse(errors[0].location), expected, mode);
    queued.write(2); assert.equal(queued.read(), 2);
    store.dispose();
  });
}

test('the observed State takes precedence over a denied Clock target', () => {
  const { store, queued } = atFeedbackStart(({ scope, trigger }) => {
    assert.throws(() => scope.connectClock(trigger, { now: () => 9, subscribe: () => () => {} }), { code: 'LIMIT_EXCEEDED' });
  }, 10000);
  assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location).state, queued.address);
  store.dispose();
});

test('C03 expected-kind registry lookup never falls back to Component', () => {
  const registry = createRegistry(); bindTestComponents(registry, [{ kind: 'Component', id: 'same', spec: {} }]);
  assert.throws(() => registry.get('Query', 'same'), { code: 'REFERENCE_NOT_FOUND' });
  assert.throws(() => registry.get('Query', 'absent'), { code: 'REFERENCE_NOT_FOUND' });
});
test('C14 library Store injection accepts real capability and rejects method-shaped fake', () => {
  const registry = createRegistry(), stateStore = createStateStore(), runtime = createRuntime({ registry, stateStore });
  assert.equal(runtime.stateStore, stateStore);
  assert.throws(() => createRuntime({ registry, stateStore: Object.fromEntries(['subscribe', "writeBatch", 'createScope', 'transaction', 'dispose'].map(method => [method, () => {}])) }), { code: 'INVALID_DEFINITION' });
  runtime.dispose(); const scope = stateStore.createScope(); assert.equal(scope.registerState('service', { schema: integer, initial: 1 }).read(), 1); scope.dispose();
});
test('C06/C13 same cell connects twice; equal local names have independent reactions', async () => {
  const store = createStateStore(), scope = store.createScope(), other = store.createScope();
  const one = scope.registerState('value', { schema: integer, initial: 1 }), two = other.registerState('value', { schema: integer, initial: 2 });
  const ports = { one: { kind: 'State', schema: integer }, two: { kind: 'State', schema: integer } };
  const registry = createRegistry(); bindTestComponents(registry, [{ kind: 'Component', id: 'Pair', spec: { ports } }]);
  const runtime = createRuntime({ registry, stateStore: store });
  const { view, initialComplete: initial } = await runtime.createView({ view: { ports, render: { id: 'pair', componentRef: 'Pair', inputs: { one: { '@path': '/ports/one' }, two: { '@path': '/ports/two' } } } }, inputs: { one, two: one } }); await initial;
  const linked = view.getSnapshot().roots[0].inputs;
  linked.one.write(3); assert.equal(linked.two.read(), 3);
  const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
  store.registerReaction(scope, { watch: [trigger], target: one, value: 0 }); store.registerReaction(other, { watch: [trigger], target: two, value: 0 });
  trigger.write(1); assert.equal(one.read(), 0); assert.equal(two.read(), 0);
  runtime.dispose(); store.dispose();
});
test('S02/S03 transaction batches final notifications and rolls back structural/value failures', () => {
  const store = createStateStore(), scope = store.createScope(), a = scope.registerState('a', { schema: integer, initial: 1 }), b = scope.registerState('b', { schema: integer, initial: 2 }), changes = [];
  store.subscribe(null, payload => changes.push(payload));
  store.transaction(() => { a.write(3); b.write(4); });
  assert.equal(changes.length, 2); assert.equal(changes[1].changes.length, 2); assert.equal(a.read(), 3); assert.equal(b.read(), 4);
  const beforeA = a.getSnapshot(), beforeB = b.getSnapshot();
  assert.throws(() => store.transaction(() => { a.write(5); scope.removeState('b'); scope.registerState('new', { schema: integer, initial: 8 }); throw { code: 'ASSERTION_FAILED' }; }), { code: 'ASSERTION_FAILED' });
  assert.equal(a.getSnapshot(), beforeA); assert.equal(b.getSnapshot(), beforeB); assert.equal(scope.getState('b'), b); assert.throws(() => scope.getState('new'), { code: 'REFERENCE_NOT_FOUND' }); assert.equal(changes.length, 2);
  store.transaction(() => { scope.removeState('b'); scope.registerState('b', { schema: integer, initial: 4 }); });
  assert.equal(changes.at(-1).changes[0].kind, 'replaced'); assert.throws(() => b.read(), { code: 'CANCELLED' });
});
test('S02 transaction with no net value change emits no extra snapshot', () => {
  const store = createStateStore(), scope = store.createScope(), value = scope.registerState('value', { schema: integer, initial: 1 }), snapshots = [];
  store.subscribe(value.address, payload => snapshots.push(payload)); const before = value.getSnapshot();
  store.transaction(() => { value.write(2); value.write(1); });
  assert.equal(snapshots.length, 1); assert.equal(value.getSnapshot(), before);
});

test('a transaction publishes final generations and immutable structural changes', () => {
  const store = createStateStore(), scope = store.createScope();
  const old = scope.registerState('existing', { schema: integer, initial: 1 });
  const removed = scope.registerState('removed', { schema: integer, initial: 2 });
  const observations = [];
  store.subscribe(null, observation => observations.push(observation));
  const [replaced, added] = store.transaction(() => {
    const next = scope.replaceState('existing', { schema: integer, initial: 0 });
    next.write(1);
    const fresh = scope.registerState('added', { schema: integer, initial: 0 });
    fresh.write(3);
    scope.replaceState('removed', { schema: integer, initial: 0 }).write(7);
    scope.removeState('removed');
    scope.registerState('transient', { schema: integer, initial: 0 });
    scope.removeState('transient');
    return [next, fresh];
  });
  assert.equal(observations.length, 2);
  assert.deepEqual(observations[1].changes, [
    { kind: 'replaced', target: old.address, generation: replaced.generation },
    { kind: 'added', target: added.address, generation: added.generation },
    { kind: 'removed', target: removed.address, generation: removed.generation },
  ]);
  assert.ok(observations[1].changes.every(change => Object.isFrozen(change) && Object.isFrozen(change.target)));
  assert.deepEqual(Object.values(observations[1].values), [1, 3]);
  store.dispose();
});

test('reaction chains use the final explicit transaction values regardless of write order', () => {
  for (const reverse of [false, true]) {
    const store = createStateStore(), scope = store.createScope();
    const source = scope.registerState('source', { schema: integer, initial: 0 });
    const chosen = scope.registerState('chosen', { schema: integer, initial: 1 });
    const dependent = scope.registerState('dependent', { schema: integer, initial: 2 });
    store.registerReaction(scope, { watch: [source], target: chosen, value: 9 });
    store.registerReaction(scope, { watch: [chosen], target: dependent, value: 8 });

    const writeChoice = () => chosen.reset();
    const writeSource = () => source.write(1);
    const writes = reverse ? [writeSource, writeChoice] : [writeChoice, writeSource];
    store.transaction(() => { for (const write of writes) write(); });
    assert.deepEqual([chosen.read(), dependent.read()], [1, 2]);
    store.transaction(() => { source.write(2); source.write(1); });
    assert.deepEqual([chosen.read(), dependent.read()], [1, 2]);
    store.transaction(() => { source.write(3); });
    assert.deepEqual([chosen.read(), dependent.read()], [9, 8]);
    store.dispose();
  }
});

test('S03 subscriber transactions roll back or publish once after earlier queued writes', () => {
  for (const fail of [true, false]) {
    const store = createStateStore(), scope = store.createScope();
    const a = scope.registerState('a', { schema: integer, initial: 0 });
    const b = scope.registerState('b', { schema: integer, initial: 0 });
    const c = scope.registerState('c', { schema: integer, initial: 0 });
    const abort = Error('rollback');
    let created, transactionError, staged;
    const observations = [];
    store.subscribe(a.address, ({ changes }) => {
      if (!changes.length) return;
      b.write(1);
      try {
        store.transaction(() => {
          b.write(9);
          scope.removeState('c');
          const next = store.createScope();
          created = next.registerState('d', { schema: integer, initial: 3 });
          created.write(2);
          staged = [b.read(), created.read()];
          if (fail) throw abort;
        });
      } catch (error) { transactionError = error; }
    });
    store.subscribe(null, ({ changes, states }) => {
      if (changes.length) observations.push([changes.map(change => change.target.name), b.read(),
        Object.hasOwn(states, JSON.stringify([scope.scopeId, 'c'])) ? c.read() : null]);
    });
    a.write(1);
    assert.deepEqual(staged, [9, 2]);
    assert.equal(transactionError, fail ? abort : undefined);
    assert.deepEqual(observations, [
      [['a'], 0, 0],
      [['b'], 1, 0],
      ...(fail ? [] : [[['b', 'c', 'd'], 9, null]]),
    ]);
    if (fail) {
      assert.equal(scope.getState('c'), c);
      assert.throws(() => created.read(), error => ['CANCELLED', 'REFERENCE_NOT_FOUND'].includes(error.code));
    } else {
      assert.equal(created.read(), 2);
      created.reset();
      assert.equal(created.read(), 3);
    }
    assert.deepEqual(store.getDiagnostics(), []);
    store.dispose();
  }
});

test('S03 subscriber transaction cannot partially apply after a queued cell replacement', () => {
  const store = createStateStore(), scope = store.createScope();
  const trigger = scope.registerState('trigger', { schema: integer, initial: 0 });
  const old = scope.registerState('old', { schema: integer, initial: 0 });
  const other = scope.registerState('other', { schema: integer, initial: 0 });
  store.subscribe(trigger.address, ({ changes }) => {
    if (!changes.length) return;
    scope.replaceState('old', { schema: integer, initial: 1 });
    store.transaction(() => { other.write(9); old.write(9); });
  });
  trigger.write(1);
  assert.equal(scope.getState('old').read(), 1);
  assert.equal(other.read(), 0);
  assert.deepEqual(store.getDiagnostics().map(error => error.code), ['CANCELLED']);
  store.dispose();
});
test('V57 registered async Action is executable while function/Promise data remain rejected', async () => {
  const registry = createRegistry(), store = createStateStore(); let executions = 0;
  const run = async () => { executions++; return 7; };
  registry.registerAction({ kind: 'Action', id: 'code', spec: { output: { schema: integer } } }, run);
  bindTestComponents(registry, [{ kind: 'Component', id: 'Leaf', spec: {} }]);
  const runtime = createRuntime({ registry, stateStore: store });
  const { view, initialComplete: initial } = await runtime.createView({ view: { render: { id: 'leaf', componentRef: 'Leaf' } } }); await initial;
  assert.equal(await runtime.invokeAction({ owner: view, actionRef: 'code' }), 7); assert.equal(executions, 1);
  const value = store.createScope().registerState('value', { schema: true, initial: 1 }), before = value.getSnapshot();
  assert.throws(() => value.write(run), { code: 'TYPE_MISMATCH' }); assert.throws(() => value.write(Promise.resolve(7)), { code: 'TYPE_MISMATCH' });
  assert.equal(value.getSnapshot(), before); assert.equal(executions, 1); runtime.dispose(); store.dispose();
});
test('V01/C09/K24 explicit Clock drives dependent CEL only, reset keeps initial baseline and owner disposal unsubscribes', async () => {
  const store = createStateStore(), scope = store.createScope(), listeners = new Set(); let now = Date.parse('2026-10-29T23:30:00Z');
  const clock = { now: () => now, subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); }, tick(value) { now = value; for (const callback of [...listeners]) callback(value); } };
  const current = scope.registerState('now', { schema: integer, initial: now }), tz = scope.registerState('zone', { schema: string, initial: 'Asia/Seoul' });
  const connected = scope.connectClock(current, clock); let calls = 0, nextCalls = 0;
  const registry = createRegistry({ functions: [
    { name: 'observeDay', inputs: [string], output: string, run: day => { calls++; return day; } },
    { name: 'observeTomorrow', inputs: [string], output: string, run: day => { nextCalls++; return day; } },
  ] }); bindTestComponents(registry, [{ kind: 'Component', id: 'Leaf', spec: {} }]);
  const runtime = createRuntime({ registry, stateStore: store });
  const { view, initialComplete: initial } = await runtime.createView({ view: {
    ports: { now: { kind: 'State', schema: integer }, zone: { kind: 'State', schema: string } },
    states: {
      today: { kind: 'Derived', schema: date, variable: { ports: { now: { kind: 'Value', schema: integer, required: true }, zone: { kind: 'Value', schema: string, required: true } }, expression: 'observeDay(localDate(now, zone))' }, inputs: { now: { '@path': '/ports/now' }, zone: { '@path': '/ports/zone' } } },
      tomorrow: { kind: 'Derived', schema: date, variable: { ports: { day: { kind: 'Value', schema: date, required: true } }, expression: 'observeTomorrow(addDate(dateText(day), 1))' }, inputs: { day: { '@path': '/states/today' } } },
    }, render: { id: 'leaf', componentRef: 'Leaf' },
  }, inputs: { now: current, zone: tz } }); await initial;
  const day = view.getState('today'), tomorrow = view.getState('tomorrow');
  const selected = scope.registerState('selected', { schema: date, initial: day.read() }), other = scope.registerState('other', { schema: integer, initial: 7 }), counts = [calls, nextCalls];
  other.write(8); assert.deepEqual([calls, nextCalls], counts);
  clock.tick(Date.parse('2026-10-30T23:30:00Z')); assert.equal(day.read(), '2026-10-31'); assert.equal(tomorrow.read(), '2026-11-01'); assert.equal(other.read(), 8);
  assert.deepEqual([calls, nextCalls], counts.map(count => count + 1));
  const afterClock = [calls, nextCalls]; other.write(9); assert.deepEqual([calls, nextCalls], afterClock);
  clock.tick(now + 60_000); assert.deepEqual([calls, nextCalls], [afterClock[0] + 1, afterClock[1]]);
  tz.write('America/Los_Angeles'); assert.equal(day.read(), '2026-10-30'); assert.equal(tomorrow.read(), '2026-10-31');
  tz.write('Asia/Seoul'); assert.equal(day.read(), '2026-10-31'); assert.equal(tomorrow.read(), '2026-11-01');
  selected.write('2026-11-10'); selected.reset(); assert.equal(selected.read(), '2026-10-30');
  const before = current.read(); for (const bad of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => clock.tick(bad), { code: 'TYPE_MISMATCH' }); assert.equal(current.read(), before);
  assert.equal(listeners.size, 1); scope.dispose(); assert.equal(listeners.size, 0); clock.tick(0);
  if (typeof connected === 'function') connected(); else connected?.dispose();
  runtime.dispose(); store.dispose();
});

test('Clock setup does not publish an initial value when the host subscription fails', () => {
  const store = createStateStore(), scope = store.createScope();
  const target = scope.registerState('now', { schema: integer, initial: 0 });
  const observed = [];
  store.subscribe(target.address, observation => observed.push(observation));
  const failure = Error('clock subscription failed');
  let tick;
  assert.throws(() => scope.connectClock(target, { now: () => 5, subscribe(listener) {
    tick = listener;
    listener(6);
    throw failure;
  } }), failure);
  tick(7);
  assert.equal(target.read(), 0);
  assert.equal(observed.length, 1);
  store.dispose();
});

test('Clock cleanup follows the owning Scope and the target generation', () => {
  for (const retire of [scope => scope.removeState('now'), scope => scope.replaceState('now', { schema: integer, initial: 1 }), scope => scope.dispose()]) {
    const store = createStateStore(), owner = store.createScope(), targetScope = store.createScope();
    const target = targetScope.registerState('now', { schema: integer, initial: 0 });
    let tick, stops = 0;
    const stop = owner.connectClock(target, { now: () => 5, subscribe(listener) {
      tick = listener;
      listener(6);
      return () => stops++;
    } });
    assert.equal(target.read(), 6);
    const rollback = Error('rollback');
    assert.throws(() => store.transaction(() => { retire(targetScope); throw rollback; }), rollback);
    assert.equal(stops, 0);
    tick(7);
    assert.equal(target.read(), 7);
    retire(targetScope);
    assert.equal(stops, 1);
    assert.doesNotThrow(() => tick(8));
    owner.dispose();
    stop();
    assert.equal(stops, 1);
    store.dispose();
  }
});

test('Clock cleanup is installed before a subscriber can retire the connection', () => {
  const store = createStateStore(), scope = store.createScope();
  const target = scope.registerState('now', { schema: integer, initial: 0 });
  let stops = 0;
  store.subscribe(target.address, ({ changes }) => { if (changes.length) scope.dispose(); });
  const stop = scope.connectClock(target, { now: () => 5, subscribe: () => () => stops++ });
  assert.equal(stops, 1);
  stop();
  assert.equal(stops, 1);
  store.dispose();
});

test('Clock setup releases a host subscription returned after the owning Scope disposes', () => {
  const store = createStateStore(), owner = store.createScope();
  const target = store.createScope().registerState('now', { schema: integer, initial: 0 });
  let stops = 0;
  assert.throws(() => owner.connectClock(target, { now: () => 5, subscribe(listener) {
    owner.dispose();
    listener(6);
    return () => stops++;
  } }), { code: 'CANCELLED' });
  assert.equal(target.read(), 0);
  assert.equal(stops, 1);
  store.dispose();
});
test('K33 explicit timezone required definition, waiting input and invalid value remain distinct', () => {
  assert.throws(() => compileCel('localDate(now)', { inputs: { now: integer } }));
  const store = createStateStore(), scope = store.createScope(), zone = scope.registerState('zone', { schema: string }), ports = compilePorts({ resourceKind: 'Variable', ports: { now: { kind: 'Value', schema: integer, required: true }, zone: { kind: 'Value', schema: string, required: true } } });
  const inputs = { now: Date.parse('2026-10-30T00:30:00Z'), zone: stateValue(zone) };
  assert.equal(ports.prepare(inputs, { mode: 'automatic' }).status, 'waiting'); assert.throws(() => ports.prepare(inputs), { code: 'INPUT_NOT_READY', input: 'zone' });
  const run = compileCel('localDate(now, zone)', { inputs: { now: integer, zone: string }, output: date });
  for (const bad of ['', 'Unknown/Zone', '+09:00']) assert.throws(() => run({ now: inputs.now, zone: bad }), { code: 'TYPE_MISMATCH' });
  assert.equal(run({ now: inputs.now, zone: 'America/Los_Angeles' }), '2026-10-29'); assert.equal(run({ now: inputs.now, zone: 'Asia/Seoul' }), '2026-10-30');
});
test('V39-V45 calculated nonfinite and unsafe integer results reject atomically through actual CEL and State', () => {
  const store = createStateStore(), scope = store.createScope(), cell = scope.registerState('value', { schema: integer, initial: 7 });
  for (const expression of ['1.0 / 0.0', '0.0 / 0.0', '1e308 * 1e308', '9007199254740992']) {
    const evaluate = compileCel(expression), before = cell.getSnapshot(); assert.throws(() => cell.write(evaluate({}))); assert.equal(cell.getSnapshot(), before);
  }
  for (const [schema, initial, invalid] of [
    [{ 'x-viewstem-type': 'set', items: integer }, new Set([1]), new Set([9007199254740992])],
    [{ 'x-viewstem-type': 'map', keys: string, values: integer }, new Map([['x', 1]]), new Map([['x', 9007199254740992]])],
    [{ 'x-viewstem-type': 'map', keys: integer, values: integer }, new Map([[1, 1]]), new Map([[9007199254740992, 1]])],
  ]) {
    const item = scope.registerState(`nested-${scope.scopeId}-${scopeNames++}`, { schema, initial }), before = item.getSnapshot(); assert.throws(() => item.write(invalid), { code: 'TYPE_MISMATCH' }); assert.equal(item.getSnapshot(), before);
  }
});
let scopeNames = 0;
test('V51 negative zero avoids downstream CEL/reaction/Query requests', async () => {
  let calculations = 0, requests = 0;
  const registry = createRegistry({ functions: [{ name: 'observeNumber', inputs: [{ type: 'number' }], output: { type: 'number' }, run: n => { calculations++; return n; } }] }), store = createStateStore(), scope = store.createScope(), source = scope.registerState('source', { schema: { type: 'number' }, initial: 0 }), selected = scope.registerState('selected', { schema: integer, initial: 9 });
  store.registerReaction(scope, { watch: [source], target: selected, value: 0 });
  registry.registerResources([{ kind: 'Query', id: 'q', spec: { ports: { n: { kind: 'Value', schema: { type: 'number' }, required: true } }, sources: { main: { datasource: { kind: 'Http', baseUrl: 'https://example.test' }, request: { method: 'GET', path: 'items' } } }, transform: { input: { '@path': '/sources/main' } } } }]);
  bindTestComponents(registry, [{ kind: 'Component', id: 'Leaf', spec: {} }]);
  const runtime = createRuntime({ registry, stateStore: store, requestExecutor: async () => { requests++; return { status: 200, headers: {}, body: 1 }; } });
  const { initialComplete: initial } = await runtime.createView({ view: {
    ports: { source: { kind: 'State', schema: { type: 'number' } } },
    states: { derived: { kind: 'Derived', schema: { type: 'number' }, variable: { ports: { source: { kind: 'Value', schema: { type: 'number' }, required: true } }, expression: 'observeNumber(source + 1.0)' }, inputs: { source: { '@path': '/ports/source' } } } },
    queries: { result: { queryRef: 'q', inputs: { n: { '@path': '/ports/source' } } } },
    render: { id: 'leaf', componentRef: 'Leaf' },
  }, inputs: { source } });
  await initial; const before = calculations; source.write(-0); await tick();
  assert.equal(calculations, before); assert.equal(selected.read(), 9); assert.equal(requests, 1); assert.equal(Object.is(source.read(), -0), false); runtime.dispose(); store.dispose();
});

test('transaction subscriptions retain FIFO slots and defer writes from first delivery', () => {
  const store = createStateStore(), scope = store.createScope(), events = [];
  const x = scope.registerState('x', { schema: integer, initial: 0 });
  store.subscribe([], () => {
    x.write(4);
    store.transaction(() => {
      store.subscribe(x.address, ({ changes }) => {
        events.push(['A', x.read(), changes.length]);
        if (!changes.length) x.write(6);
      });
      store.subscribe([], () => events.push(['peer', x.read()]));
    });
    x.write(5);
    store.transaction(() => store.subscribe(x.address, ({ changes }) => events.push(['B', x.read(), changes.length])));
    events.push('returned');
  });
  assert.deepEqual(events, ['returned', ['A', 4, 0], ['peer', 4], ['A', 5, 1], ['B', 5, 0], ['A', 6, 1], ['B', 6, 1]]);
  store.dispose();
});

test('transaction subscriptions respect cancellation and disposal while queued', () => {
  for (const mode of ['cancel', 'dispose']) {
    const store = createStateStore();
    let calls = 0;
    store.subscribe([], () => {
      const stop = store.transaction(() => store.subscribe(null, () => calls++));
      if (mode === 'cancel') stop();
      else store.dispose();
    });
    assert.equal(calls, 0);
    store.dispose();
  }
});

test('transaction subscriptions follow replay registrations and abort together on a stale write', () => {
  for (const mode of ['both', 'cancel', 'stale']) {
    const store = createStateStore(), scope = store.createScope(), events = [];
    const initial = { schema: integer, initial: 0 };
    const target = scope.registerState('target', initial), x = scope.registerState('x', initial);
    let reads = 0, stops = 0;
    const connection = store.connectUrl({
      adapter: { ...memoryUrl().adapter, read: () => ++reads === 1 ? '?p.target=1' : '?p.target=bad' },
      bindings: [{ target }], restore: false,
      onError() { store.subscribe(target.address, () => events.push('B')); },
    });
    store.subscribe([], () => {
      if (mode === 'stale') scope.replaceState('x', initial);
      const cancel = store.transaction(() => {
        const off = store.subscribe(target.address, () => events.push('A'));
        connection.restore();
        scope.connectClock(x, { now: () => 0, subscribe: () => () => stops++ });
        x.write(0);
        return off;
      });
      if (mode === 'cancel') cancel();
    });
    assert.equal(reads, 2);
    assert.deepEqual(events, mode === 'stale' ? [] : mode === 'cancel' ? ['B'] : ['A', 'B']);
    if (mode === 'stale') {
      assert.equal(stops, 1);
      target.write(2);
      assert.deepEqual(events, []);
    }
    store.dispose();
    assert.equal(stops, 1);
  }
});

test('transaction subscriptions share admission with replay but charge first callback writes', () => {
  for (const remaining of [0, 1, 2]) {
    let bodies = 0, calls = 0, denied, second;
    const { store, queued } = atFeedbackStart(({ store, queued }) => {
      try {
        store.transaction(() => {
          bodies++;
          store.subscribe(queued.address, ({ changes }) => {
            if (changes.length) return;
            calls++;
            try { queued.write(2); } catch (error) { denied = error; }
            if (denied) try { queued.write(3); } catch (error) { second = error; }
          });
        });
      } catch (error) {
        denied = error;
        try { queued.write(3); } catch (error) { second = error; }
      }
    }, 10000 - remaining);
    assert.equal(bodies, Math.min(1, remaining));
    assert.equal(calls, bodies);
    assert.equal(queued.read(), remaining === 2 ? 2 : 1);
    assert.equal(store.getDiagnostics().length, remaining === 2 ? 0 : 1);
    if (remaining < 2) {
      assert.equal(denied, second);
      assert.equal(denied.code, 'LIMIT_EXCEEDED');
      assert.equal(JSON.parse(denied.location).reason, 'work');
      assert.deepEqual(JSON.parse(denied.location).state, queued.address);
    }
    queued.write(4);
    assert.equal(queued.read(), 4);
    store.dispose();
  }
});
