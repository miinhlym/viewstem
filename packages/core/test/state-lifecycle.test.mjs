// Expectations promoted from https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t3-state/run.mjs; execution uses production modules only.
import assert from 'node:assert/strict';
import { StateStore, keyOf } from '../src/state.mjs';
import test from 'node:test';
import { execFileSync } from 'node:child_process';

const integer = { type: 'integer' }, number = { type: 'number' };
const set = items => ({ 'x-viewstem-type': 'set', items });
const map = values => ({ 'x-viewstem-type': 'map', keys: { type: ['string', 'number'] }, values });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const fixture = () => { const store = new StateStore(); return { store, scope: store.createScope() }; };
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
function rejectedWrite(cell, value) { const before = cell.getSnapshot(); assert.throws(() => cell.write(value)); assert.equal(cell.getSnapshot(), before); }
const plain = value => JSON.parse(JSON.stringify(value));

// A parent process deadline can stop a synchronous drain regression; node:test's
// timeout cannot interrupt the JavaScript stack being exercised here.
function feedbackProcess(run) {
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { StateStore, keyOf } from ${JSON.stringify(new URL('../src/state.mjs', import.meta.url).href)};
    (${run.toString()})();
  `], { timeout: 20000, stdio: 'pipe' });
}

await test('feedback inverse listeners keep the FIFO committed prefix, diagnose once, and recover twice', () => feedbackProcess(() => {
  const store = new StateStore(), scope = store.createScope();
  const a = scope.registerState('a', { schema: { type: 'boolean' }, initial: false });
  const b = scope.registerState('b', { schema: { type: 'boolean' }, initial: false });
  for (let trip = 0; trip < 2; trip++) {
    const seen = [], denied = [];
    let callbacks = 0;
    const forward = store.subscribe(a.address, ({ changes, values }) => {
      if (!changes.length) return;
      if (++callbacks > 1500) throw Error('independent feedback cutoff');
      try { b.write(values[keyOf(a.address)]); } catch (error) { denied.push(error); }
    });
    const inverse = store.subscribe(b.address, ({ changes, values }) => {
      if (!changes.length) return;
      if (++callbacks > 1500) throw Error('independent feedback cutoff');
      try { a.write(!values[keyOf(b.address)]); } catch (error) { denied.push(error); }
    });
    const passive = store.subscribe(null, ({ changes }) => {
      if (changes.length) seen.push([changes[0].target.name, a.read(), b.read()]);
    });
    assert.doesNotThrow(() => a.write(true));
    assert.equal(callbacks, 513);
    assert.equal(seen.length, 513);
    for (let index = 0; index < seen.length; index++) {
      assert.deepEqual(seen[index], [index % 2 ? 'b' : 'a', index % 4 < 2, index % 4 === 1 || index % 4 === 2]);
    }
    assert.deepEqual([a.read(), b.read()], [true, false]);
    assert.equal(denied.length, 1);
    const diagnostics = store.getDiagnostics();
    assert.equal(diagnostics.length, trip + 1);
    assert.equal(diagnostics[trip].code, 'LIMIT_EXCEEDED');
    assert.deepEqual(JSON.parse(diagnostics[trip].location), { reason: 'rounds', round: 513, state: a.address });
    forward(); inverse(); passive();
    const recovered = [];
    const fresh = store.subscribe(a.address, ({ values }) => recovered.push(values[keyOf(a.address)]));
    assert.doesNotThrow(() => a.write(false));
    assert.equal(a.read(), false);
    assert.deepEqual(recovered, [true, false]); fresh();
  }
  store.dispose();
}));

await test('terminating copy listeners and removal preserve ordinary feedback behavior', () => feedbackProcess(() => {
  for (const remove of [false, true]) {
    const store = new StateStore(), scope = store.createScope();
    const a = scope.registerState('a', { schema: true, initial: false });
    const b = scope.registerState('b', { schema: true, initial: false });
    const seen = [];
    store.subscribe(a.address, ({ changes }) => { if (changes.length) remove ? scope.removeState('b') : b.write(a.read()); });
    store.subscribe(b.address, ({ changes }) => { if (changes.some(change => change.kind === 'updated')) a.write(b.read()); });
    store.subscribe(null, ({ changes }) => { if (changes.length) seen.push(changes.map(change => change.target.name)); });
    a.write(true);
    assert.deepEqual(seen, [['a'], ['b']]);
    assert.deepEqual(store.getDiagnostics(), []);
    if (remove) assert.throws(() => b.read(), { code: 'CANCELLED' });
    else assert.deepEqual([a.read(), b.read()], [true, true]);
    store.dispose();
  }
  const store = new StateStore(), scope = store.createScope();
  const a = scope.registerState('a', { schema: true, initial: false });
  const b = scope.registerState('b', { schema: true, initial: false });
  let changes = 0;
  store.subscribe(a.address, ({ changes }) => { if (changes.length) b.write(a.read()); });
  const inverse = store.subscribe(b.address, ({ changes }) => { if (changes.length) a.write(!b.read()); });
  store.subscribe(a.address, ({ changes: delta }) => { if (delta.length) changes++; });
  inverse(); a.write(true);
  assert.equal(changes, 1); assert.equal(b.read(), true); assert.deepEqual(store.getDiagnostics(), []);
  store.dispose();
}));

await test('passive observers and a single large batch never debit per observer or changed value', () => feedbackProcess(() => {
  {
    const store = new StateStore(), scope = store.createScope();
    const trigger = scope.registerState('trigger', { schema: { type: 'integer' }, initial: 0 });
    const lane = scope.registerState('lane', { schema: { type: 'integer' }, initial: 0 });
    let passive = 0;
    for (let index = 0; index < 10001; index++) store.subscribe(lane.address, ({ changes }) => { if (changes.length) passive++; });
    store.subscribe(trigger.address, ({ changes }) => { if (changes.length) lane.write(1); });
    trigger.write(1);
    assert.equal(passive, 10001); assert.deepEqual(store.getDiagnostics(), []); store.dispose();
  }
  const store = new StateStore(), scope = store.createScope();
  const trigger = scope.registerState('trigger', { schema: { type: 'integer' }, initial: 0 });
  const lane = scope.registerState('lane', { schema: { type: 'integer' }, initial: 0 });
  let finalBatch;
  const cells = Array.from({ length: 10001 }, (_, index) => scope.registerState(`batch-${index}`, { schema: { type: 'integer' }, initial: 0 }));
  store.subscribe(trigger.address, ({ changes }) => { if (changes.length) lane.write(1); });
  store.subscribe(lane.address, ({ changes }) => { if (changes.length) store.writeBatch(cells.map(cell => [cell, 1])); });
  store.subscribe(cells.map(cell => cell.address), ({ changes }) => { if (changes.length) finalBatch = changes; });
  trigger.write(1);
  assert.equal(finalBatch.length, 10001);
  assert.ok(cells.every(cell => cell.read() === 1)); assert.deepEqual(store.getDiagnostics(), []);
  store.dispose();
}));

await test('serial round boundaries and nested initial deliveries count starts without dropping observers', () => feedbackProcess(() => {
  for (const length of [257, 511, 512, 513]) {
    const store = new StateStore(), scope = store.createScope();
    const cell = scope.registerState('value', { schema: { type: 'integer' }, initial: 0 });
    let changes = 0, passive = 0;
    const stop = store.subscribe(cell.address, ({ changes: delta }) => {
      if (!delta.length) return;
      if (++changes > 1500) throw Error('independent serial cutoff');
      if (cell.read() <= length) cell.write(cell.read() + 1);
    });
    store.subscribe(cell.address, ({ changes }) => { if (changes.length) passive++; });
    cell.write(1);
    assert.equal(cell.read(), Math.min(length + 1, 513));
    assert.equal(passive, Math.min(length + 1, 513));
    const errors = store.getDiagnostics();
    assert.equal(errors.length, length === 513 ? 1 : 0);
    if (errors.length) assert.deepEqual(JSON.parse(errors[0].location), { reason: 'rounds', round: 513, state: cell.address });
    stop(); cell.write(0); assert.equal(cell.read(), 0); store.dispose();
  }
  const store = new StateStore(), scope = store.createScope();
  const cell = scope.registerState('value', { schema: { type: 'integer' }, initial: 0 });
  const unsubs = []; let calls = 0;
  unsubs.push(store.subscribe(cell.address, ({ changes }) => {
    if (!changes.length) return;
    if (++calls > 1500) throw Error('independent initial cutoff');
    unsubs.push(store.subscribe(cell.address, ({ changes: initial }) => { if (!initial.length) cell.write(cell.read() + 1); }));
  }));
  cell.write(1);
  assert.equal(calls, 513); assert.equal(cell.read(), 513);
  assert.equal(store.getDiagnostics().length, 1);
  assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'rounds', round: 513, state: cell.address });
  for (const stop of unsubs) stop(); cell.write(0); assert.equal(cell.read(), 0); store.dispose();
}));

await test('work boundaries retain unrestricted first siblings and bounded FIFO descendants', () => feedbackProcess(() => {
  for (const shape of ['siblings', 'descendants-9999', 'descendants-10000', 'descendants-10001', 'doubling', 'wide']) {
    const store = new StateStore(), scope = store.createScope();
    const cell = scope.registerState('value', { schema: { type: 'integer' }, initial: 0 });
    let serial = 0, changes = 0, denial;
    const seen = [];
    const write = () => { try { cell.write(++serial); } catch (error) { denial ??= error; } };
    const stop = store.subscribe(cell.address, ({ changes: delta }) => {
      if (!delta.length) return;
      if (++changes > 30000) throw Error('independent queue cutoff');
      if (changes === 1) {
        const width = shape === 'siblings' ? 10001 : shape === 'wide' ? 10000 : 1;
        for (let index = 0; index < width; index++) write();
      } else if (shape.startsWith('descendants') && changes === 2) {
        for (let index = 0; index < Number(shape.split('-')[1]); index++) write();
      } else if (shape === 'doubling') { write(); write(); }
      else if (shape === 'wide') write();
    });
    store.subscribe(cell.address, ({ changes, values }) => { if (changes.length) seen.push(values[keyOf(cell.address)]); });
    cell.write(-1);
    const admitted = shape === 'siblings' ? 10001 : shape === 'wide' ? 20000
      : shape === 'doubling' ? 10001 : 1 + Math.min(Number(shape.split('-')[1]), 10000);
    assert.equal(changes, admitted + 1, shape);
    assert.deepEqual(seen, [-1, ...Array.from({ length: admitted }, (_, index) => index + 1)], shape);
    const limited = ['descendants-10001', 'doubling', 'wide'].includes(shape);
    assert.equal(store.getDiagnostics().length, limited ? 1 : 0, shape);
    assert.equal(!!denial, limited, shape);
    if (limited) {
      const location = JSON.parse(store.getDiagnostics()[0].location);
      assert.equal(location.reason, 'work'); assert.equal(location.round, shape === 'doubling' ? 14 : shape === 'wide' ? 3 : 2);
      assert.deepEqual(location.state, cell.address);
    }
    stop(); cell.write(0); assert.equal(cell.read(), 0); store.dispose();
  }
}));

await test('initial feedback starts at round one and round refusal takes precedence over exhausted work', () => feedbackProcess(() => {
  for (const initial of [true, false]) {
    const store = new StateStore(), scope = store.createScope();
    const cell = scope.registerState('value', { schema: { type: 'integer' }, initial: 0 });
    let changes = 0;
    const stop = store.subscribe(cell.address, ({ changes: delta }) => {
      if (!delta.length) { if (initial) cell.write(1); return; }
      if (++changes > 1500) throw Error('independent initial delivery cutoff');
      // 9489 no-op starts plus 511 continuations exhaust work exactly when
      // the final permitted round is delivered. Rounds must win the tie.
      if (!initial && cell.read() === 2) for (let index = 0; index < 9489; index++) store.transaction(() => {});
      cell.write(cell.read() + 1);
    });
    if (!initial) cell.write(1);
    assert.equal(changes, initial ? 512 : 513);
    assert.equal(cell.read(), changes);
    assert.equal(store.getDiagnostics().length, 1);
    assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'rounds', round: 513, state: cell.address });
    stop(); cell.write(0); assert.equal(cell.read(), 0); store.dispose();
  }
}));

await test('internal stage and pending initialization are refused before iterators or thenables attach', () => feedbackProcess(() => {
  const store = new StateStore(), scope = store.createScope();
  const trigger = scope.registerState('trigger', { schema: { type: 'integer' }, initial: 0 });
  const lane = scope.registerState('lane', { schema: { type: 'integer' }, initial: 0 });
  let calls = 0, effects = 0, first;
  store.subscribe(trigger.address, ({ changes }) => { if (changes.length) lane.write(1); });
  store.subscribe(lane.address, ({ changes }) => {
    if (!changes.length) return;
    for (let index = 0; index < 10000; index++) store.transaction(() => {});
    const refuse = operation => { try { operation(); } catch (error) { first ??= error; if (error !== first) throw Error('internal denial identity changed'); calls++; } };
    refuse(() => store.stageBatch({ [Symbol.iterator]() { effects++; return [][Symbol.iterator](); } }));
    const declaration = { schema: { type: 'integer' }, pendingInitial: { get then() { effects++; return () => {}; } } };
    refuse(() => scope.registerState('pending', declaration));
    refuse(() => scope.replaceState('lane', declaration));
  });
  trigger.write(1);
  assert.equal(calls, 3); assert.equal(effects, 0); assert.equal(lane.read(), 1);
  assert.equal(store.getDiagnostics().length, 1);
  assert.deepEqual(JSON.parse(store.getDiagnostics()[0].location), { reason: 'work', round: 2, state: lane.address });
  assert.throws(() => scope.getState('pending'), { code: 'REFERENCE_NOT_FOUND' }); store.dispose();
}));

await test('computed rebind uses the latest callback and rejects a changed dependency cycle', () => {
  const { store, scope } = fixture();
  const source = scope.registerState('source', { schema: integer, initial: 1 });
  const first = scope.registerState('first', { schema: integer });
  const second = scope.registerState('second', { schema: integer });
  const ready = value => ({ status: 'ready', value });

  store.computed(first, [source], () => ready(source.read() + 1));
  store.computed(second, [first], () => ready(first.read() + 1));
  store.computed(first, [source], () => ready(source.read() + 10), { recompute: false });
  assert.equal(second.read(), 3);
  assert.throws(() => store.computed(first, [second], () => ready(0), { recompute: false }), { code: 'INVALID_DEFINITION' });

  source.write(2);
  assert.equal(first.read(), 12);
  assert.equal(second.read(), 13);
  store.dispose();
});

await test('structural changes evaluate only affected computed cells and propagate changed snapshots', () => {
  const { store, scope } = fixture(), unrelated = store.createScope();
  const source = scope.registerState('source', { schema: integer, initial: 1 });
  const first = scope.registerState('first', { schema: integer });
  const downstream = scope.registerState('downstream', { schema: integer });
  const calls = { first: 0, downstream: 0 };
  const compute = offset => () => {
    calls.first++;
    return { status: 'ready', value: source.read() + offset };
  };
  store.computed(first, [source], compute(1));
  store.computed(downstream, [first], () => {
    calls.downstream++;
    return { status: 'ready', value: first.read() + 1 };
  });
  const original = downstream.getSnapshot();

  unrelated.registerState('other', { schema: integer, initial: 0 });
  unrelated.replaceState('other', { schema: integer, initial: 1 });
  unrelated.removeState('other');
  unrelated.dispose();
  assert.deepEqual(calls, { first: 1, downstream: 1 });

  store.computed(first, [source], compute(1));
  assert.deepEqual(calls, { first: 2, downstream: 1 });
  assert.equal(downstream.getSnapshot(), original);
  store.computed(first, [source], compute(2));
  assert.equal(downstream.read(), 4);
  assert.deepEqual(calls, { first: 3, downstream: 2 });

  const ready = downstream.getSnapshot();
  assert.throws(() => store.transaction(() => {
    scope.removeState('source');
    assert.throws(() => downstream.read(), { code: 'CANCELLED' });
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(downstream.getSnapshot(), ready);
  scope.replaceState('source', { schema: integer, initial: 1 });
  assert.throws(() => first.read(), { code: 'CANCELLED' });
  assert.throws(() => downstream.read(), { code: 'CANCELLED' });
  store.dispose();
});

await test('suspension propagates the restored committed value to surviving computations', () => {
  const { store, scope } = fixture();
  const first = scope.registerState('first', { schema: integer, initial: 0 });
  const second = scope.registerState('second', { schema: integer, initial: 10 });
  const seen = scope.registerState('seen', { schema: integer });
  const dependent = scope.registerState('dependent', { schema: integer });
  const bind = (cell, input) => store.computed(cell, [input], () => ({ status: 'ready', value: input.read() }));
  bind(seen, first);
  bind(dependent, seen);
  const observations = [];
  const unsubscribe = store.subscribe(dependent.address, () => observations.push([seen.read(), dependent.read()]));
  store.transaction(() => {
    bind(seen, second);
    assert.equal(dependent.read(), 10);
    store.suspendComputations([seen]);
  }, undefined, { viewCandidate: true });
  assert.deepEqual([seen.read(), dependent.read()], [0, 0]);
  assert.deepEqual(observations, [[0, 0]]);
  first.write(1);
  assert.deepEqual(observations, [[0, 0], [1, 1]]);
  unsubscribe();
  store.dispose();
});

await test('V31-V35/missing-null-falsy-reference', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true });
  assert.equal(cell.read(), undefined); assert.deepEqual(cell.getSnapshot(), { status: 'missing' });
  rejectedWrite(cell, cell.read());
  assert.throws(() => scope.getState('absent'), { code: 'REFERENCE_NOT_FOUND' });
  for (const value of ['device-1', null, 0, false, '']) { cell.write(value); assert.equal(cell.read(), value); }
  rejectedWrite(cell, undefined); cell.reset(); assert.equal(cell.read(), undefined);
});
await test('V13-V18/object-normalization-and-atomic-failure', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: { type: 'object' }, initial: {} });
  const source = { name: undefined, age: 20, profile: { name: undefined } }; cell.write(source);
  assert.deepEqual(plain(cell.read()), { age: 20, profile: {} }); assert.ok(Object.hasOwn(source, 'name')); assert.equal(Object.isFrozen(source), false);
  cell.write({}); const snapshot = cell.getSnapshot(); cell.write({ name: undefined }); assert.equal(cell.getSnapshot(), snapshot);
  const required = scope.registerState('required', { schema: { properties: { name: { type: 'string' } }, required: ['name'] }, initial: { name: 'old' } });
  rejectedWrite(required, { name: undefined }); rejectedWrite(required, { name: null });
  const optional = scope.registerState('optional', { schema: { properties: { name: nullable({ type: 'string' }) } } });
  optional.write({ name: null }); assert.equal(optional.read().name, null);
  cell.write({ rows: [{ name: undefined }] }); assert.deepEqual(plain(cell.read()), { rows: [{}] });
});
await test('V19-V22/arrays-and-positions', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: { type: 'array', items: nullable(integer) }, initial: [10, null, 30] });
  assert.deepEqual([...cell.read()], [10, null, 30]);
  for (const value of [[10, undefined, 30], [10, , 30], new Array(2)]) {
    const keys = Object.keys(value), length = value.length; rejectedWrite(cell, value); assert.deepEqual(Object.keys(value), keys); assert.equal(value.length, length);
  }
  cell.write([]); assert.equal(cell.read().length, 0);
  const nonnull = scope.registerState('nonnull', { schema: { type: 'array', items: integer }, initial: [1] }); rejectedWrite(nonnull, [10, null, 30]);
  const nested = scope.registerState('nested', { schema: true, initial: { saved: true } }); rejectedWrite(nested, { rows: [[10, undefined]] });
});
await test('V23-V26/sets-undefined-null-identity', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: set(nullable(integer)), initial: new Set([1]) });
  const source = new Set([1, undefined]); rejectedWrite(cell, source); assert.equal(source.size, 2); assert.ok(source.has(undefined));
  cell.write(new Set([null])); assert.deepEqual([...cell.read()], [null]);
  const nonnull = scope.registerState('nonnull', { schema: set(integer), initial: new Set([1]) }); rejectedWrite(nonnull, new Set([null]));
  const nested = scope.registerState('nested', { schema: true, initial: 1 }); rejectedWrite(nested, [{ selected: new Set([undefined]) }]);
  const object = { name: undefined }, objects = scope.registerState('objects', { schema: set({ type: 'object' }), initial: new Set([{}, object]) });
  assert.equal(objects.read().size, 2); assert.ok([...objects.read()].every(item => Object.keys(item).length === 0)); assert.ok(Object.hasOwn(object, 'name'));
});
await test('V27-V30/maps-undefined-null-objects', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: map(nullable(integer)), initial: new Map([['old', 1]]) });
  const source = new Map([['a', undefined]]); rejectedWrite(cell, source); assert.equal(source.size, 1); assert.ok(source.has('a'));
  cell.write(new Map([['a', null]])); assert.ok(cell.read().has('a')); assert.equal(cell.read().get('a'), null);
  const nonnull = scope.registerState('nonnull', { schema: map(integer), initial: new Map() }); rejectedWrite(nonnull, new Map([['a', null]]));
  const object = { name: undefined }, nested = scope.registerState('nested', { schema: true, initial: new Map([['a', object]]) });
  assert.deepEqual(plain(nested.read().get('a')), {}); assert.ok(Object.hasOwn(object, 'name')); rejectedWrite(nested, { lookup: new Map([['a', undefined]]) });
});
await test('V36-V40/nonfinite-recursive-and-map-keys', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: 0 });
  for (const value of [NaN, Infinity, -Infinity]) for (const input of [value, { value }, [value], new Set([value]), new Map([['value', value]]), new Map([[value, 1]])]) rejectedWrite(cell, input);
  for (const value of [0, -1, 1.25, 'NaN', 'Infinity']) { cell.write(value); assert.equal(cell.read(), value); }
  cell.write(new Map([['Infinity', 1]])); assert.equal(cell.read().get('Infinity'), 1);
});
await test('V41-V45/safe-integer-recursive', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: integer, initial: 0 });
  for (const value of [-9007199254740991, 0, 9007199254740991]) { cell.write(value); assert.equal(cell.read(), value); }
  for (const value of [-9007199254740992, 9007199254740992, 1.5, '42']) rejectedWrite(cell, value);
  for (const [name, schema, initial, invalid] of [
    ['object', { properties: { count: integer } }, { count: 1 }, { count: 9007199254740992 }],
    ['array', { type: 'array', items: integer }, [1], [9007199254740992]],
  ]) rejectedWrite(scope.registerState(name, { schema, initial }), invalid);
  const text = scope.registerState('text', { schema: { type: 'string' }, initial: '9007199254740993' }); assert.equal(text.read(), '9007199254740993');
});
await test('V46-V49/binary64-preserved', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: 0 });
  for (const value of [0.1 + 0.2, 0.3, 1e100]) { cell.write(value); assert.equal(cell.read(), value); }
  const number = 0.1 + 0.2; cell.write({ object: { number }, array: [number], set: new Set([number]), map: new Map([[number, number]]) });
  assert.equal(cell.read().object.number, number); assert.equal(cell.read().array[0], number); assert.ok(cell.read().set.has(number)); assert.equal(cell.read().map.get(number), number);
  rejectedWrite(cell, Number.MAX_VALUE * 2); rejectedWrite(scope.registerState('int', { schema: integer, initial: 0 }), 1e100);
});
await test('V50-V55/negative-zero-and-notifications', () => {
  const { store, scope } = fixture(), cell = scope.registerState('value', { schema: number, initial: -0 });
  let notices = 0; store.subscribe(cell.address, () => notices++);
  assert.equal(Object.is(cell.read(), -0), false); cell.write(-0); assert.equal(notices, 1);
  for (const value of [Math.round(-0.1), -0.0001]) { cell.write(value); assert.equal(Object.is(cell.read(), -0), false); }
  const all = scope.registerState('all', { schema: true, initial: { n: -0, a: [-0], m: new Map([[-0, -0], ['-0', 'text']]), s: new Set([{ x: -0 }, { x: 0 }]) } });
  assert.equal(Object.is(all.read().n, -0), false); assert.equal(Object.is(all.read().a[0], -0), false); assert.equal(Object.is(all.read().m.get(0), -0), false); assert.equal(all.read().m.get('-0'), 'text'); assert.equal(all.read().s.size, 2);
  const positive = scope.registerState('positive', { schema: { ...number, exclusiveMinimum: 0 }, initial: 1 }); rejectedWrite(positive, -0);
});
await test('V56/unsupported-values-not-executed', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: 'old' });
  let calls = 0; const fn = () => calls++;
  for (const value of [1n, Symbol('x'), fn, Promise.resolve(1), new WeakMap(), new WeakSet(), new Date()]) {
    for (const input of [value, { value }, [value], new Set([value]), new Map([['value', value]])]) rejectedWrite(cell, input);
  }
  assert.equal(calls, 0);
});
await test('V58-V59/cycles-and-shared-graph', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: 'old' });
  const object = {}; object.self = object; const array = []; array.push(array); const set = new Set(); set.add(set); const map = new Map(); map.set('self', map);
  const a = {}, b = { a }; a.b = b;
  for (const value of [object, array, set, map, a]) rejectedWrite(cell, value);
  const shared = { n: 1 }; cell.write([shared, shared]); assert.equal(cell.read().length, 2); assert.equal(cell.read()[0].n, 1);
  shared.n = 2; assert.equal(cell.read()[0].n, 1);
});
await test('V60-V62/equality-coercion-default-extra', () => {
  const { store, scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: 0.3 });
  let notices = 0; store.subscribe(cell.address, () => notices++); cell.write(0.30000000000000004); assert.equal(notices, 2);
  cell.write({ a: 1, b: 2 }); const snapshot = cell.getSnapshot(); cell.write({ b: 2, a: 1 }); assert.equal(cell.getSnapshot(), snapshot);
  rejectedWrite(scope.registerState('number', { schema: number, initial: 1 }), '42'); rejectedWrite(scope.registerState('boolean', { schema: { type: 'boolean' }, initial: false }), 'false');
  const strict = scope.registerState('strict', { schema: { type: 'object', properties: { n: { ...integer, default: 1 } }, required: ['n'], additionalProperties: false }, initial: { n: 0 } });
  rejectedWrite(strict, {}); rejectedWrite(strict, { n: 1, extra: true });
  const optional = scope.registerState('optional', { schema: { properties: { n: { default: 1 } } }, initial: {} }); assert.equal(Object.hasOwn(optional.read(), 'n'), false);
});
await test('V05-V07/content-and-native-membership', () => {
  const { scope } = fixture(), cell = scope.registerState('value', { schema: true, initial: new Set([{ x: 1 }, { x: 1 }]) });
  const saved = cell.getSnapshot(), items = [...cell.read()]; assert.ok(cell.read().has(items[0])); assert.equal(cell.read().has({ x: 1 }), false);
  cell.write(new Set([items[1], items[0]])); assert.equal(cell.getSnapshot(), saved);
  cell.write(new Set([{ x: 1 }, { x: 1 }])); assert.notEqual(cell.getSnapshot(), saved);
  cell.write(new Map([[1, { a: 1 }], ['1', { b: 2 }]])); const mapSnapshot = cell.getSnapshot(); cell.write(new Map([['1', { b: 2 }], [1, { a: 1 }]])); assert.equal(cell.getSnapshot(), mapSnapshot);
  for (const key of [true, null, {}, undefined]) rejectedWrite(cell, new Map([[key, 1]]));
  cell.write([1, 2]); const arraySnapshot = cell.getSnapshot(); cell.write([2, 1]); assert.notEqual(cell.getSnapshot(), arraySnapshot);
});
await test('V08-V09/S06/protected-stable-snapshots', () => {
  const { store, scope } = fixture(), source = { list: [{ x: 1 }], set: new Set([{ x: 1 }]), map: new Map([[1, { x: 1 }]]) };
  const cell = scope.registerState('value', { schema: true, initial: source }), old = cell.read();
  source.list[0].x = 2; source.set.add(2); source.map.set(1, 2); assert.equal(old.list[0].x, 1); assert.equal(old.set.size, 1); assert.equal(old.map.get(1).x, 1); assert.equal(Object.isFrozen(source), false);
  for (const action of [() => old.list.push(1), () => { old.list[0].x = 2; }, () => old.set.add(2), () => old.set.delete([...old.set][0]), () => old.map.set(1, 2), () => old.map.clear(),
    () => Object.defineProperty(old.set, 'x', { value: 1 }), () => Set.prototype.add.call(old.set, 2), () => Map.prototype.set.call(old.map, 1, 2), () => old.set.valueOf().clear()]) assert.throws(action);
  old.set.forEach((_value, _key, exposed) => assert.equal(exposed, old.set)); old.map.forEach((_value, _key, exposed) => assert.equal(exposed, old.map));
  assert.equal(cell.read(), old); let payload; store.subscribe(cell.address, value => { payload = value; });
  assert.ok(payload.values[keyOf(cell.address)].set instanceof Set); assert.ok(payload.values[keyOf(cell.address)].map instanceof Map);
  cell.write({ next: true }); assert.equal(old.list[0].x, 1); assert.equal(old.set.size, 1);
});
await test('S01-S05/atomic-scoped-observation-and-generations', () => {
  const { store, scope } = fixture(), a = scope.registerState('a', { schema: true, initial: null }), b = scope.registerState('b', { schema: integer, initial: 0 });
  const all = [], pair = [], single = []; store.subscribe(null, value => all.push(value)); store.subscribe([a.address, b.address], value => pair.push(value)); const unsubscribe = store.subscribe(a.address, value => single.push(value));
  assert.equal(single.length, 1); assert.deepEqual(single[0].changes, []); assert.equal(single[0].values[keyOf(a.address)], null);
  store.writeBatch([[a, 1], [b, 2]]); assert.equal(pair.length, 2); assert.equal(pair[1].changes.length, 2); assert.equal(pair[1].values[keyOf(b.address)], 2); assert.equal(single.length, 2);
  b.write(3); assert.equal(single.length, 2); assert.equal(pair.at(-1).values[keyOf(a.address)], 1);
  scope.removeState('a'); assert.equal(Object.hasOwn(pair.at(-1).values, keyOf(a.address)), false); assert.equal(pair.at(-1).changes[0].kind, 'removed');
  const newA = scope.registerState('a', { schema: true, initial: 1 }); assert.equal(pair.at(-1).changes[0].kind, 'added'); assert.throws(() => a.write(9), { code: 'CANCELLED' });
  const replaced = scope.replaceState('a', { schema: true, initial: 1 }); assert.equal(pair.at(-1).changes[0].kind, 'replaced'); assert.notEqual(replaced.generation, newA.generation); assert.throws(() => newA.read(), { code: 'CANCELLED' });
  const count = single.length; unsubscribe(); replaced.write(4); assert.equal(single.length, count);
  assert.equal(all.at(-1).values[keyOf(b.address)], 3);
});
await test('S03/reentrant-writes-next-batch', () => {
  const { store, scope } = fixture(), cell = scope.registerState('value', { schema: integer, initial: 0 }), seen = [];
  store.subscribe(cell.address, payload => { if (payload.values[keyOf(cell.address)] === 1) cell.write(2); });
  store.subscribe(cell.address, payload => seen.push([payload.values[keyOf(cell.address)], cell.read()]));
  cell.write(1); assert.deepEqual(seen, [[0, 0], [1, 1], [2, 2]]);
});
await test('C08-C09/initial-write-race-reset-baseline', async () => {
  const { scope } = fixture(), deferred = defer(), cell = scope.registerState('value', { schema: integer, pendingInitial: deferred.promise });
  assert.equal(cell.getSnapshot().status, 'pending'); assert.throws(() => cell.read(), { code: 'VALUE_PENDING' });
  cell.write(9); assert.equal(cell.read(), 9); assert.throws(() => cell.reset(), { code: 'VALUE_PENDING' }); assert.equal(cell.read(), 9);
  deferred.resolve(3); await tick(); assert.equal(cell.read(), 9); cell.reset(); assert.equal(cell.read(), 3); cell.write(4); cell.reset(); assert.equal(cell.read(), 3);
  const other = defer(), replaced = scope.registerState('old', { schema: integer, pendingInitial: other.promise }); scope.replaceState('old', { schema: integer, initial: 7 });
  other.resolve(100); await tick(); assert.equal(scope.getState('old').read(), 7); assert.throws(() => replaced.read(), { code: 'CANCELLED' });
});
await test('K08/initial-error-and-snapshot-status', async () => {
  const { scope } = fixture(), deferred = defer(), cell = scope.registerState('value', { schema: integer, pendingInitial: deferred.promise });
  deferred.reject(Object.assign(new Error('internal'), { code: 'TYPE_MISMATCH' })); await tick();
  assert.equal(cell.getSnapshot().status, 'error'); assert.equal(Object.hasOwn(cell.getSnapshot(), 'value'), false); assert.throws(() => cell.read());
});
await test('C11-C13/reaction-explicit-priority-and-atomic-derived', () => {
  const { store, scope } = fixture(), org = scope.registerState('org', { schema: integer, initial: 1 }), selection = scope.registerState('selection', { schema: integer, initial: 7 });
  const derived = scope.registerState('total', { schema: integer, dependencies: [org, selection], derived: (a, b) => a + b });
  store.registerReaction(scope, { watch: [org], target: selection, value: 0 });
  assert.throws(() => store.registerReaction(store.createScope(), { watch: [org], target: selection, value: 1 }), { code: 'INVALID_DEFINITION' });
  const observed = []; store.subscribe(null, payload => observed.push(payload));
  store.writeBatch([[org, 2], [selection, 7]]); assert.equal(selection.read(), 7); assert.equal(derived.read(), 9); assert.equal(observed.length, 2);
  org.write(3); assert.equal(selection.read(), 0); assert.equal(derived.read(), 3); assert.equal(observed.length, 3);
  store.writeBatch([[org, 4], [selection, 8]], { origin: 'url' }); assert.equal(selection.read(), 8); assert.equal(derived.read(), 12);
  org.write(4); assert.equal(selection.read(), 8);
});
await test('C10/derived-failure-and-cycle', () => {
  const { store, scope } = fixture(), source = scope.registerState('source', { schema: integer, initial: 1 }), unrelated = scope.registerState('other', { schema: integer, initial: 7 });
  const derived = scope.registerState('derived', { schema: integer, dependencies: [source], derived: value => { if (!value) throw Error('bad'); return 10 / value; } });
  source.write(0); assert.equal(source.read(), 0); assert.equal(derived.getSnapshot().status, 'error'); assert.equal(unrelated.read(), 7); assert.throws(() => derived.write(1), { code: 'TYPE_MISMATCH' });
  assert.throws(() => store.registerReaction(scope, { watch: [derived], target: source, value: 1 }), { code: 'INVALID_DEFINITION' });
  source.write(2); assert.equal(derived.read(), 5);
});
await test('C06-C07-C15/scope-ownership-and-shared-handles', () => {
  const { store, scope: service } = fixture(), first = store.createScope(), second = store.createScope();
  const shared = service.registerState('selected', { schema: integer, initial: 1 }), a = first.registerState('local', { schema: integer, initial: 1 }), b = second.registerState('local', { schema: integer, initial: 1 });
  const portsA = { selected: shared }, portsB = { selected: shared }; portsA.selected.write(4); assert.equal(portsB.selected.read(), 4);
  a.write(3); assert.equal(b.read(), 1); first.dispose(); first.dispose(); assert.throws(() => a.read(), { code: 'CANCELLED' }); assert.equal(shared.read(), 4); assert.equal(b.read(), 1);
});
await test('atomic/reject-whole-batch-and-replacement', () => {
  const { store, scope } = fixture(), a = scope.registerState('a', { schema: integer, initial: 1 }), b = scope.registerState('b', { schema: integer, initial: 2 });
  const aBefore = a.getSnapshot(), bBefore = b.getSnapshot(); assert.throws(() => store.writeBatch([[a, 3], [b, 'bad']])); assert.equal(a.getSnapshot(), aBefore); assert.equal(b.getSnapshot(), bBefore);
  assert.throws(() => scope.replaceState('a', { schema: integer, initial: 'bad' })); assert.equal(scope.getState('a'), a); assert.equal(a.read(), 1);
});
await test('lifecycle/removed-dependency-cannot-retain-stale-success', () => {
  const { store, scope } = fixture(), other = store.createScope(), source = scope.registerState('source', { schema: integer, initial: 1 });
  const derived = other.registerState('derived', { schema: integer, dependencies: [source], derived: x => x * 2 }), observed = [];
  store.subscribe(null, value => observed.push(value)); scope.removeState('source');
  assert.equal(derived.getSnapshot().status, 'error'); assert.equal(derived.getSnapshot().error.code, 'CANCELLED');
  assert.equal(observed.length, 2); assert.equal(observed[1].changes.length, 2);
  scope.registerState('source', { schema: integer, initial: 3 }); assert.equal(derived.getSnapshot().status, 'error');
});
await test('lifecycle/replaced-and-disposed-dependency-invalidates-atomically', () => {
  for (const action of ['replace', 'dispose']) {
    const { store, scope } = fixture(), other = store.createScope(), source = scope.registerState('source', { schema: integer, initial: 1 });
    const derived = other.registerState('derived', { schema: integer, dependencies: [source], derived: x => x + 1 });
    if (action === 'replace') scope.replaceState('source', { schema: integer, initial: 2 }); else scope.dispose();
    assert.equal(derived.getSnapshot().status, 'error'); assert.equal(derived.getSnapshot().error.code, 'CANCELLED');
    assert.throws(() => source.read(), { code: 'CANCELLED' });
  }
});
await test('errors/hostile-initial-error-does-not-stay-pending', async () => {
  let getters = 0; const getter = Object.defineProperty({}, 'code', { get() { getters++; throw Error('secret'); } });
  const revoked = Proxy.revocable({}, {}); revoked.revoke();
  for (const error of [getter, revoked.proxy, Object.create({ code: 'TYPE_MISMATCH' }), { code: 'private-secret' }, null, false, 0, 'secret']) {
    const { scope } = fixture(), deferred = defer(), cell = scope.registerState('value', { schema: true, pendingInitial: deferred.promise });
    deferred.reject(error); await tick();
    assert.equal(cell.getSnapshot().status, 'error'); assert.equal(cell.getSnapshot().error.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(cell.getSnapshot()).includes('secret'), false);
  }
  assert.equal(getters, 0);
});
await test('errors/observer-failure-cannot-prevent-other-observers', () => {
  const { store, scope } = fixture(), source = scope.registerState('value', { schema: integer, initial: 0 }), seen = [];
  let getters = 0; const hostile = Object.defineProperty({}, 'code', { get() { getters++; throw Error('secret'); } });
  store.subscribe(source.address, value => { if (value.changes.length) throw hostile; });
  store.subscribe(source.address, value => seen.push(value.values[keyOf(source.address)]));
  source.write(1); source.write(2); assert.deepEqual(seen, [0, 1, 2]); assert.equal(getters, 0);
  assert.ok(store.getDiagnostics().every(error => error.code === 'INTERNAL_ERROR'));
});
await test('observation/initial-listener-isolation-and-reentrancy', () => {
  const { store, scope } = fixture(), source = scope.registerState('value', { schema: integer, initial: 0 }), seen = [];
  store.subscribe(source.address, value => seen.push(value.values[keyOf(source.address)]));
  assert.doesNotThrow(() => store.subscribe(source.address, () => { throw Error('secret'); }));
  const initial = [];
  store.subscribe(source.address, value => { initial.push(value.values[keyOf(source.address)]); if (!value.changes.length) { source.write(1); assert.equal(source.read(), 0); } });
  assert.deepEqual(initial, [0, 1]); assert.deepEqual(seen, [0, 1]); assert.equal(source.read(), 1);
});

test('transaction subscriptions start once with the outer committed snapshot, including net zero', () => {
  for (const end of [0, 2]) {
    const { store, scope } = fixture();
    const x = scope.registerState('x', { schema: integer, initial: 0 });
    const events = [];
    const log = name => ({ values, changes }) => events.push([name, values[keyOf(x.address)], changes.length]);
    store.subscribe(x.address, log('old'));
    store.observe(() => events.push('settled'));
    events.length = 0;
    store.transaction(() => {
      x.write(1);
      const selector = [x.address];
      store.transaction(() => store.subscribe(selector, log('new')));
      selector.length = 0;
      x.write(end);
      assert.deepEqual(events, []);
    });
    assert.deepEqual(events, end ? [['old', 2, 1], ['new', 2, 0], 'settled'] : [['new', 0, 0]]);
    store.dispose();
  }
});

test('transaction subscriptions capture keys, resolve replacements and respect cancellation through delivery', () => {
  const { store, scope } = fixture();
  const initial = { schema: integer, initial: 0 };
  const x = scope.registerState('x', initial), y = scope.registerState('y', initial);
  const seen = [], record = ({ values }) => seen.push(Object.values(values));
  let cancel;
  store.subscribe(x.address, ({ changes }) => { if (changes.length) cancel(); });
  store.transaction(() => {
    store.subscribe(x.address, record);
    store.subscribe(y.address, record);
    store.subscribe([], record);
    store.subscribe(null, record);
    cancel = store.subscribe(x.address, record);
    const stop = store.subscribe(null, record);
    stop(); stop();
    scope.replaceState('x', { schema: integer, initial: 3 });
    scope.removeState('y');
    scope.registerState('z', { schema: integer, initial: 4 });
  });
  assert.deepEqual(seen, [[3], [], [], [3, 4]]);
  store.dispose();
});

test('transaction subscriptions discard aborted registrations without reviving cancelled observers', () => {
  const { store, scope } = fixture();
  const x = scope.registerState('x', { schema: integer, initial: 0 });
  let calls = 0;
  const stop = store.subscribe(null, () => calls++);
  for (let i = 0; i < 100; i++) {
    assert.throws(() => store.transaction(() => {
      stop();
      store.transaction(() => store.subscribe(null, () => calls++));
      throw Error('abort');
    }), /abort/);
  }
  assert.throws(() => store.transaction(() => {
    store.subscribe(null, () => calls++);
    return Promise.resolve();
  }), { code: 'INVALID_DEFINITION' });
  x.write(1);
  assert.equal(calls, 1);
  store.dispose();
});

test('transaction subscriptions preserve cleanup, immediate registration, baseline and listener isolation', () => {
  const { store, scope } = fixture(), events = [];
  const x = scope.registerState('x', { schema: integer });
  const t = scope.registerState('clock', { schema: integer, initial: 0 });
  scope.connectClock(t, { now: () => 0, subscribe: () => () => {
    store.subscribe(x.address, p => events.push(['cleanup', x.read(), p.changes.length]));
  } });
  store.observe(() => events.push('settled'));
  store.observeBaseline(() => events.push('baseline'));
  store.transaction(() => {
    store.subscribe(x.address, () => { throw Error('listener'); });
    store.subscribe(x.address, p => events.push(['body', x.read(), p.changes.length]));
    store.initialize(x, { status: 'ready', value: 1 });
    scope.removeState('clock');
  });
  assert.deepEqual(events, [['cleanup', 1, 0], ['cleanup', 1, 1], ['body', 1, 0], 'settled', 'baseline']);
  assert.equal(store.getDiagnostics().length, 1);
  store.dispose();
});

test('transaction subscriptions are invalidated by disposal before and during publication', () => {
  for (const when of ['body', 'cleanup', 'listener']) {
    const { store, scope } = fixture();
    const t = scope.registerState('t', { schema: integer, initial: 0 });
    let calls = 0;
    if (when === 'cleanup') scope.connectClock(t, { now: () => 0, subscribe: () => () => store.dispose() });
    store.transaction(() => {
      if (when === 'listener') store.subscribe(null, () => store.dispose());
      store.subscribe(null, () => calls++);
      if (when === 'body') store.dispose();
      if (when === 'cleanup') scope.removeState('t');
    });
    assert.equal(calls, 0);
    store.subscribe(null, () => calls++)();
    assert.equal(calls, 1);
    store.dispose();
  }
});

test('transaction subscriptions preserve round 512 and reject 513', () => feedbackProcess(() => {
  const store = new StateStore();
  let calls = 0;
  function next() {
    if (++calls < 520) store.transaction(() => store.subscribe([], next));
  }
  store.subscribe([], next);
  assert.equal(calls, 513);
  const errors = store.getDiagnostics();
  assert.equal(errors.length, 1);
  assert.equal(JSON.parse(errors[0].location).reason, 'rounds');
  store.transaction(() => store.subscribe([], () => calls++));
  assert.equal(calls, 514);
  store.dispose();
}));
