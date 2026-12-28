import assert from 'node:assert/strict';
import test from 'node:test';
import { serialize } from './report.mjs';
import { compare } from './compare.mjs';

const runners = ['js-core', 'dart-values-experiment'];
const snapshot = (value) => ({ status: 'ready', value });
const specimen = (id, value, schema = {}, required = runners) => ({
  id, kind: 'value', input: { schema }, required,
  expected: [{ step: 'snapshot', expected: snapshot(value) }],
});
const envelope = (runner, cases) => ({
  contractVersion: 2, runner,
  rows: cases.filter(({ required }) => required.includes(runner)).map(({ id, expected }) => ({
    id, observations: expected.map(({ step, expected: value }) => ({ step, actual: structuredClone(value) })),
  })),
});
const allResults = (cases) => runners.map((runner) => envelope(runner, cases));
function single(expected, actual, schema = {}) {
  const cases = [specimen('example', expected, schema, ['js-core'])];
  const result = envelope('js-core', cases);
  result.rows[0].observations[0].actual = snapshot(actual);
  return compare(cases, ['js-core'], [result]);
}
const has = (report, code) => report.diagnostics.some((diagnostic) => diagnostic.code === code);

test('matches cases by ID, and reports the full required/unsupported matrix', () => {
  const cases = [specimen('null', null), specimen('js-only', 2, {}, ['js-core'])];
  const results = allResults(cases);
  results[0].rows.reverse();
  const report = compare(cases, runners, results.reverse());
  assert.equal(report.ok, true);
  assert.deepEqual(report.rows, [
    { runner: 'js-core', id: 'null', status: 'pass' },
    { runner: 'js-core', id: 'js-only', status: 'pass' },
    { runner: 'dart-values-experiment', id: 'null', status: 'pass' },
    { runner: 'dart-values-experiment', id: 'js-only', status: 'unsupported' },
  ]);
  assert.deepEqual(report.metrics['js-core'], { pass: 2, fail: 0, unsupported: 0, 'not-run': 0 });
  assert.deepEqual(report.metrics['dart-values-experiment'], { pass: 1, fail: 0, unsupported: 1, 'not-run': 0 });
  assert.deepEqual(report.diagnostics, []);
});

test('missing envelopes and missing rows from either required runner are not-run', () => {
  const cases = [specimen('required', null)];
  for (const missing of runners) {
    const report = compare(cases, runners, allResults(cases).filter(({ runner }) => runner !== missing));
    assert.equal(report.ok, false);
    assert.equal(report.rows.find(({ runner }) => runner === missing).status, 'not-run');
    assert.equal(report.metrics[missing]['not-run'], 1);
    assert.equal(report.metrics[missing].pass, 0);
  }
  const results = allResults(cases);
  for (const result of results) result.rows = [];
  const empty = compare(cases, runners, results);
  assert.equal(empty.ok, false);
  assert.ok(empty.rows.every(({ status }) => status === 'not-run'));
  assert.equal(empty.diagnostics.filter(({ code }) => code === 'MISSING_ROW').length, 2);
});

test('a registered stub required runner with no rows cannot pass', () => {
  const cases = [specimen('required', false, {}, ['js-core', 'stub'])];
  const report = compare(cases, ['js-core', 'stub'], [envelope('js-core', cases), { contractVersion: 2, runner: 'stub', rows: [] }]);
  assert.equal(report.ok, false);
  assert.deepEqual(report.metrics.stub, { pass: 0, fail: 0, unsupported: 0, 'not-run': 1 });
});

test('unknown runners and wrong contract versions fail even with otherwise correct values', () => {
  const cases = [specimen('required', 0)];
  for (const version of [undefined, 0, 1, 3, '2']) {
    const results = allResults(cases);
    results[0].contractVersion = version;
    const report = compare(cases, runners, results);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'WRONG_VERSION'));
    assert.equal(report.metrics['js-core'].fail, 1);
  }
  const results = allResults(cases);
  results[0].runner = 'wrong-runner';
  const report = compare(cases, runners, results);
  assert.equal(report.ok, false);
  assert.ok(has(report, 'UNKNOWN_RUNNER'));
  assert.equal(report.metrics['js-core']['not-run'], 1);
});

test('unknown and duplicate rows invalidate a runner batch before it receives passes', () => {
  const cases = [specimen('first', 1), specimen('second', 2)];
  for (const mode of ['duplicate', 'unknown', 'unsupported']) {
    const selected = structuredClone(cases);
    if (mode === 'unsupported') selected.push(specimen('dart-only', 3, {}, ['dart-values-experiment']));
    const results = allResults(selected);
    const extra = structuredClone(results[0].rows[0]);
    if (mode === 'unknown') extra.id = 'unknown';
    if (mode === 'unsupported') extra.id = 'dart-only';
    results[0].rows.push(extra);
    const report = compare(selected, runners, results);
    assert.equal(report.ok, false);
    assert.ok(has(report, mode === 'duplicate' ? 'DUPLICATE_ROW' : 'UNKNOWN_CASE'));
    assert.equal(report.metrics['js-core'].pass, 0);
    assert.equal(report.metrics['js-core'].fail, 2);
    assert.equal(report.metrics['dart-values-experiment'].fail, 0);
  }
});

test('duplicate envelopes and duplicate source case IDs never pass', () => {
  const cases = [specimen('same', 1)];
  const results = allResults(cases);
  assert.ok(has(compare(cases, runners, [...results, structuredClone(results[0])]), 'DUPLICATE_ENVELOPE'));
  const duplicate = compare([...cases, structuredClone(cases[0])], runners, results);
  assert.equal(duplicate.ok, false);
  assert.ok(has(duplicate, 'DUPLICATE_CASE'));
  assert.equal(duplicate.metrics['js-core'].pass, 0);
});

test('rejects malformed envelopes and extra fields through the shared result schema', () => {
  const cases = [specimen('required', null)];
  const mutations = [
    (result) => { delete result.rows; },
    (result) => { result.rows = {}; },
    (result) => { result.extra = true; },
    (result) => { result.rows[0].extra = true; },
    (result) => { result.rows[0].observations = null; },
    (result) => { result.rows[0].observations[0].extra = true; },
    (result) => { delete result.rows[0].observations[0].actual; },
    (result) => { result.rows[0].observations[0].step = 2; },
    (result) => { result.rows[0].observations[0] = null; },
  ];
  for (const mutate of mutations) {
    const results = allResults(cases);
    mutate(results[0]);
    const report = compare(cases, runners, results);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_RESULT'));
    assert.equal(report.metrics['js-core'].fail, 1);
  }
  assert.equal(compare(cases, runners, null).ok, false);
  assert.equal(compare(cases, runners, [null]).ok, false);
});

test('explicit null actual is present and compared as a value', () => {
  const cases = [{ id: 'null-payload', kind: 'action', input: {}, required: ['js-core'], expected: [{ step: 'invoke', expected: null }] }];
  assert.equal(compare(cases, ['js-core'], [envelope('js-core', cases)]).ok, true);
});

const state = () => ({
  id: 'state.write', kind: 'state', input: {}, required: ['js-core'], expected: [
    { step: 'before', expected: { status: 'missing' } },
    { step: 'accepted', expected: snapshot(2) },
    { step: 'rejected', expected: { code: 'TYPE_MISMATCH' } },
    { step: 'after', expected: snapshot(2) },
  ],
});

test('missing, duplicate, unknown and reversed checkpoints fail', () => {
  const cases = [state()];
  const mutations = [
    ['MISSING_CHECKPOINT', (observations) => observations.splice(1, 1)],
    ['DUPLICATE_CHECKPOINT', (observations) => observations.push(structuredClone(observations[0]))],
    ['UNKNOWN_CHECKPOINT', (observations) => observations.push({ step: 'unexpected', actual: {} })],
    ['CHECKPOINT_ORDER', (observations) => observations.reverse()],
  ];
  for (const [code, mutate] of mutations) {
    const results = [envelope('js-core', cases)];
    mutate(results[0].rows[0].observations);
    const report = compare(cases, ['js-core'], results);
    assert.equal(report.ok, false);
    assert.ok(has(report, code));
    assert.equal(report.metrics['js-core'].fail, 1);
  }
});

test('rejected writes must preserve the prior value and return the exact error at the designated checkpoint', () => {
  const cases = [state()];
  assert.equal(compare(cases, ['js-core'], [envelope('js-core', cases)]).ok, true);
  for (const [index, actual, expectedPath] of [
    [2, { code: 'INTERNAL_ERROR' }, '$.code'],
    [3, snapshot('3'), '$.value'],
    [0, snapshot(null), '$.status'],
  ]) {
    const results = [envelope('js-core', cases)];
    results[0].rows[0].observations[index].actual = actual;
    const report = compare(cases, ['js-core'], results);
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some(({ path }) => path === expectedPath));
  }
  const results = [envelope('js-core', cases)];
  [results[0].rows[0].observations[1].actual, results[0].rows[0].observations[2].actual] =
    [results[0].rows[0].observations[2].actual, results[0].rows[0].observations[1].actual];
  assert.equal(compare(cases, ['js-core'], results).ok, false);
});

test('both runners agreeing on a wrong result still fails with complete diagnostics', () => {
  const cases = [specimen('truth-from-spec', 3)];
  const results = allResults(cases);
  for (const result of results) result.rows[0].observations[0].actual.value = 4;
  const report = compare(cases, runners, results);
  assert.equal(report.ok, false);
  assert.deepEqual(report.diagnostics.map(({ runner, id, step, path, expected, actual }) => ({ runner, id, step, path, expected, actual })), runners.map((runner) => ({
    runner, id: 'truth-from-spec', step: 'snapshot', path: '$.value', expected: 3, actual: 4,
  })));
  assert.ok(runners.every((runner) => report.metrics[runner].fail === 1));
});

test('missing differs from ready null; zero differs from false; primitive types stay exact', () => {
  assert.equal(single(0, false).ok, false);
  assert.equal(single(1, '1').ok, false);
  assert.equal(single('', null).ok, false);
  const cases = [state()];
  const result = envelope('js-core', cases);
  result.rows[0].observations[0].actual = { status: 'missing', value: null };
  assert.equal(compare(cases, ['js-core'], [result]).ok, false);
  const nullCase = [specimen('null', null, {}, ['js-core'])];
  const noValue = envelope('js-core', nullCase);
  delete noValue.rows[0].observations[0].actual.value;
  assert.equal(compare(nullCase, ['js-core'], [noValue]).ok, false);
});

test('arrays are ordered, length-sensitive; ordinary object field order is irrelevant', () => {
  assert.equal(single([1, 2], [2, 1]).ok, false);
  assert.equal(single([1], [1, 2]).ok, false);
  assert.equal(single([], {}).ok, false);
  assert.equal(single({ a: 1, b: [2] }, { b: [2], a: 1 }).ok, true);
  assert.equal(single({ a: 1 }, { a: 1, b: 2 }).ok, false);
  assert.equal(single({ a: null }, {}).ok, false);
});

const setSchema = { 'x-viewstem-type': 'set', items: {} };
const mapSchema = { 'x-viewstem-type': 'map', keys: {}, values: {} };

test('typed Sets compare primitive membership independently of insertion order', () => {
  assert.equal(single({ $set: [null, false, 0, '0', 1.5] }, { $set: ['0', 1.5, 0, null, false] }, setSchema).ok, true);
  assert.equal(single({ $set: [1] }, { $set: ['1'] }, setSchema).ok, false);
  assert.equal(single({ $set: [1] }, { $set: [1, 2] }, setSchema).ok, false);
});

test('typed Maps compare typed keys without insertion order and recursively compare values', () => {
  const expected = { $map: [[1, { data: [1, 2] }], ['1', null], [1.5, false]] };
  const reordered = { $map: [[1.5, false], ['1', null], [1, { data: [1, 2] }]] };
  assert.equal(single(expected, reordered, mapSchema).ok, true);
  assert.equal(single({ $map: [[1, 'number']] }, { $map: [['1', 'number']] }, mapSchema).ok, false);
  const wrong = structuredClone(reordered);
  wrong.$map[2][1].data.reverse();
  assert.equal(single(expected, wrong, mapSchema).ok, false);
  assert.equal(single({ $map: [] }, { $map: [['extra', 1]] }, mapSchema).ok, false);
});

test('rejects malformed tags, pairs, duplicate members/typed keys and object identities', () => {
  const invalidSets = [
    [], { $set: 'bad' }, { $set: [1], extra: true }, { $set: [1, 1] },
    { $set: [{ id: 1 }] }, { $set: [[1]] }, { $fixture: 'set', values: [1] },
  ];
  for (const value of invalidSets) {
    const report = single({ $set: [1] }, value, setSchema);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_VALUE'));
  }
  const invalidMaps = [
    { $map: [[1, 'a'], [1, 'b']] }, { $map: [['a']] }, { $map: [['a', 1, 2]] },
    { $map: [{ key: 'a', value: 1 }] }, { $map: [[{}, 1]] }, { $map: [[0.1, 'fraction']] }, { $map: [[null, 1]] }, { $map: [[false, 1]] },
  ];
  for (const value of invalidMaps) {
    const report = single({ $map: [] }, value, mapSchema);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_VALUE'));
  }
  assert.ok(has(single({ $set: [1, 1] }, { $set: [1] }, setSchema), 'INVALID_EXPECTATION'));
});

test('tag-shaped ordinary objects remain literal, including inside Map values', () => {
  assert.equal(single({ $set: [1, 2] }, { $set: [2, 1] }).ok, false);
  assert.equal(single({ $map: [['a', 1], ['b', 2]] }, { $map: [['b', 2], ['a', 1]] }).ok, false);
  assert.equal(single({ $set: [{ id: 1 }] }, { $set: [{ id: 1 }] }).ok, true);
  assert.equal(single({ $fixture: 'set', values: [1, 2] }, { values: [1, 2], $fixture: 'set' }).ok, true);
  assert.equal(single({ $map: [['a', { $set: [1, 2] }]] }, { $map: [['a', { $set: [2, 1] }]] }, mapSchema).ok, false);
});

test('accepts exact safe integer boundaries; rejects unsafe and nonfinite numbers anywhere', () => {
  for (const value of [-9007199254740991, 9007199254740991, 1.5]) assert.equal(single(value, value).ok, true);
  for (const value of [9007199254740992, -9007199254740992, NaN, Infinity, -Infinity, -0]) {
    const report = single({ nested: [0] }, { nested: [value] });
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_VALUE'));
    assert.ok(report.diagnostics.some(({ path }) => path === '$.value.nested[0]'));
    assert.doesNotThrow(() => JSON.stringify(report));
  }
  assert.ok(has(single(9007199254740992, 1), 'INVALID_EXPECTATION'));
});

test('validates canonical calendar dates rather than treating native Date as JSON', () => {
  const schema = { 'x-viewstem-type': 'date' };
  assert.equal(single('2026-10-29', '2026-10-29', schema).ok, true);
  for (const value of ['2026-10-29T00:00:00Z', '2026-02-30', '2026-1-01', new Date('2026-10-29')]) {
    const report = single('2026-10-29', value, schema);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_VALUE'));
  }
  assert.equal(single('2026-10-29', '2026-10-30', schema).ok, false);
});

test('matching date observations cannot validate an out-of-range year', () => {
  const schema = { 'x-viewstem-type': 'date' };
  for (const value of ['0001-01-01', '9999-12-31']) {
    assert.equal(single(value, value, schema).ok, true);
  }
  for (const value of ['0000-01-01', '10000-01-01']) {
    const report = single(value, value, schema);
    assert.equal(report.ok, false);
    assert.ok(has(report, 'INVALID_EXPECTATION'));
    assert.ok(has(report, 'INVALID_VALUE'));
  }
});

test('does not mutate inputs or use the first runner as the expected baseline', () => {
  const cases = [specimen('unchanged', { a: [1] })];
  const results = allResults(cases);
  const before = JSON.stringify({ cases, results });
  assert.equal(compare(cases, runners, results).ok, true);
  assert.equal(JSON.stringify({ cases, results }), before);
  const changedExpectation = structuredClone(cases);
  changedExpectation[0].expected[0].expected.value.a[0] = 2;
  assert.equal(compare(changedExpectation, runners, results).ok, false);
  assert.equal(JSON.stringify({ cases, results }), before);
});

test('large Set differences keep the first mismatch and count failures after truncation', () => {
  const cases = [
    specimen('set', { $set: [null] }, { 'x-viewstem-type': 'set' }),
    specimen('later', 1), specimen('valid', 2),
  ];
  const result = envelope('js-core', cases);
  result.rows[0].observations[0].actual.value.$set = Array.from({ length: 1000 }, (_, i) => i);
  result.rows[1].observations[0].actual.value = 0;
  const report = compare(cases, ['js-core'], [result]);
  assert.deepEqual(report.rows.map(r => r.status), ['fail', 'fail', 'pass']);
  assert.equal(report.diagnostics[0].path, '$.value.$set.length');
  assert.equal(report.diagnostics[0].actual, 1000);
  assert.equal(report.diagnostics.length, 32);
  assert.equal(report.omittedDiagnostics, 1003 - 32);
  assert(Buffer.byteLength(JSON.stringify(report)) < 16384);
});

test('large individual payloads and repeated invalid rows cannot fill the report', () => {
  const cases = [specimen('large', 1)];
  const result = envelope('js-core', cases);
  result.rows[0].observations[0].actual.value = '값'.repeat(100000);
  const mismatch = compare(cases, ['js-core'], [result]);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.diagnostics[0].path, '$.value');
  assert.match(mismatch.diagnostics[0].actual, /truncated/);
  assert(Buffer.byteLength(JSON.stringify(mismatch)) < 4096);
  result.rows = Array(10000).fill({ id: 'unknown', observations: [{ step: 'snapshot', actual: null }] });
  const invalid = compare(cases, ['js-core'], [result]);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.omittedDiagnostics + invalid.diagnostics.length, 19999);
});

test('the serialized report stays bounded even with oversized manifest labels', () => {
  const huge = '가'.repeat(400000);
  const report = single(1, 2);
  report.rows[0].id = huge;
  const summary = JSON.parse(serialize(report));
  assert.equal(summary.omittedRows, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.metrics['js-core'].fail, 1);
  assert.deepEqual(summary.diagnostics, report.diagnostics);
  report.metrics[huge] = {};
  const json = serialize(report);
  assert(Buffer.byteLength(json) < 1024 * 1024);
  assert.equal(JSON.parse(json).omittedMetrics, 2);
});
