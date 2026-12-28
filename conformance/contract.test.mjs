import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { loadSources, resolve, validateResult } from './contract.mjs';
import { execute, observeJS } from './run.mjs';
import { settledQuery } from './runners/js.mjs';
import { runDart } from './runners/dart-values.mjs';

test('manifest references point to existing spec sections or decision IDs', async () => {
  for (const { spec } of loadSources().manifest.cases) {
    const [path, section] = spec.split('#');
    const source = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert(source.includes(section), spec);
  }
});

test('v2 obligations and checkpoint coverage are independent of observed rows', () => {
  const { cases } = resolve();
  assert.equal(cases.length, 20);
  assert.equal(cases.filter(c => c.required.includes('dart-values-experiment')).length, 11);
  for (const mutate of [
    s => s.manifest.contractVersion++,
    s => s.manifest.contractVersion = 1,
    s => delete s.runtime.find(c => c.id === 'query.ok').expected[0].expected.datasource,
    s => delete s.runtime.find(c => c.id === 'query.fail').expected[0].expected.datasource.kind,
    s => s.manifest.cases.push(s.manifest.cases[0]),
    s => s.manifest.cases[0].required = s.manifest.cases[0].required.filter(r => r !== 'dart-values-experiment'),
    s => s.values[0].unexpected = true,
    s => s.values[0].schema.type = 42,
    s => s.runtime.find(c => c.id === 'derived.total').input.write.extra = 1,
    s => s.runtime.find(c => c.id === 'state.write').input.rejected = false,
    s => s.cel[0].expected.error = 'unexpected',
    s => s.runtime.find(c => c.id === 'action.default').input.call.inputs = { label: 'fallback' },
    s => s.runtime.find(c => c.id === 'action.invalid').input.call.inputs.label = -0,
    s => s.runtime.find(c => c.id === 'query.fail').input.reply.error = null,
    s => s.runtime.find(c => c.id === 'query.ok').input.reply.extra = true,
    s => s.runtime.find(c => c.id === 'query.ok').input.view.queries.result.intervalMs = 50,
    s => s.manifest.cases[0].source = 'runtime',
    s => s.manifest.cases[0].id = 'missing',
    s => s.values.push(s.values[0]),
    s => s.runtime[0].expected.pop(),
    s => s.runtime.find(c => c.id === 'derived.cycle').input.cycleBinding.value = 'bad',
    s => s.runtime.find(c => c.id === 'cel.limit').expected[0].expected = { value: true },
    s => delete s.runtime[0].input.accepted,
    s => s.cel[0].expected.value = '9007199254740992',
    s => s.runtime.find(c => c.id === 'query.fail').expected[1].expected = { status: 'success' },
  ]) {
    const sources = loadSources();
    mutate(sources);
    assert.throws(() => resolve(sources), mutate.toString());
  }
  assert.throws(() => validateResult({ contractVersion: 2, runner: 'other', rows: [] }, 'js-core'));
  assert.throws(() => validateResult({ contractVersion: 2, runner: 'js-core', rows: [{}] }, 'js-core'));
});

test('reject ambiguous shared inputs before either native decoder can erase evidence', () => {
  for (const [id, input] of [
    ['D01/null-explicit', { $fixture: 'undefined' }],
    ['D02/falsy-zero', -0],
    ['D02/falsy-zero', 2 ** 53],
    ['D12/Set-null', { $fixture: 'set', values: [null, null] }],
    ['D12/Set-null', { $fixture: 'set', values: [{}] }],
    ['D16/Map-null-value', { $fixture: 'map', entries: [[1, 0], [1, 1]] }],
    ['D16/Map-null-value', { $fixture: 'map', entries: [['a', { $fixture: 'nan' }]] }],
    ['D30/date-valid-49', '2026-02-30'],
  ]) {
    const sources = loadSources();
    sources.values.find(c => c.id === id).input = input;
    assert.throws(() => resolve(sources), `invalid input for ${id}`);
  }
});

function resolveValueText(edit) {
  const { values } = loadSources();
  edit(id => values.find(row => row.id === id), values);
  const text = JSON.stringify({ format: 'private-host-fixture-v1-not-production-wire', cases: values });
  return resolve(loadSources({ valuesText: text }));
}

test('selected value numbers keep their exact meaning before runner dispatch', () => {
  for (const [id, field, edit] of [
    ['D20/safe-integer-9007199254740991', 'input', row => row.input = JSON.rawJSON('9007199254740991.1')],
    ['D02/falsy-zero', 'input', row => row.input = JSON.rawJSON('1e-400')],
    ['D02/falsy-zero', 'expected.value', row => row.expected.value = JSON.rawJSON('1e-400')],
    ['D18/Map-string-number-fraction', 'input.entries[2][0]', row => row.input.entries[2][0] = JSON.rawJSON('1.5000000000000001')],
    ['D18/Map-string-number-fraction', 'expected.value.$map[2][0]', row => row.expected.value.$map[2][0] = JSON.rawJSON('1.5000000000000001')],
  ]) {
    assert.throws(() => resolveValueText(get => edit(get(id))),
      err => err.message.includes(`${id}: ${field}: inexact or unsupported number`));
  }
});

test('equivalent decimal forms and unselected value rows do not change shared cases', () => {
  const result = resolveValueText((get, values) => {
    values.push({ id: 'unused', input: JSON.rawJSON('1e-400') });
    get('D20/safe-integer--9007199254740991').input = JSON.rawJSON('-90071992547409910e-1');
    get('D02/falsy-zero').input = JSON.rawJSON('0.00e-400');
    const map = get('D18/Map-string-number-fraction');
    map.input.entries[2][0] = JSON.rawJSON('15e-1');
    map.expected.value.$map[2][0] = JSON.rawJSON('1.50');
  });
  assert.deepEqual(result, resolve());
});

test('runtime literals preserve exact inputs and nested expectations before dispatch', () => {
  function readRuntime(edit) {
    const { runtime } = loadSources();
    edit(runtime.find(row => row.id === 'state.write'));
    return resolve(loadSources({ runtimeText: JSON.stringify(runtime) }));
  }
  const rounded = JSON.rawJSON('2.0000000000000001');
  assert.throws(() => readRuntime(row => row.input.accepted = rounded),
    /state\.write: input\.accepted: inexact or unsupported number/);
  assert.throws(() => readRuntime(row => row.expected[1].expected.value = rounded),
    /state\.write: expected\[1\]\.expected\.value: inexact or unsupported number/);
  assert.deepEqual(readRuntime(row => row.input.accepted = JSON.rawJSON('2e0')), resolve());
});

test('shared date inputs accept only four-digit years from 0001 through 9999', () => {
  const sources = loadSources();
  const row = sources.values.find(c => c.id === 'D30/date-valid-49');
  for (const value of ['0001-01-01', '9999-12-31']) {
    row.input = row.expected.value = value;
    assert.doesNotThrow(() => resolve(sources));
  }
  for (const value of ['0000-01-01', '10000-01-01']) {
    row.input = value;
    assert.throws(() => resolve(sources), /invalid calendar date/);
  }
});

test('one input-only Dart batch preserves explicit null, op and schema', async () => {
  const cases = resolve().cases.filter(c => c.kind === 'value');
  let launches = 0;
  const rows = await runDart(cases, async (input, output) => {
    launches++;
    const batch = JSON.parse(await readFile(input, 'utf8')).cases;
    assert.equal(batch.length, cases.length);
    assert(batch.every(c => !Object.hasOwn(c, 'expected')));
    const { expected, ...fixture } = loadSources().values.find(c => c.id === 'D01/null-explicit');
    assert.deepEqual(batch.find(c => c.id === fixture.id), fixture);
    await writeFile(output, JSON.stringify({ rows: [{ id: fixture.id, actual: { status: 'ready', value: fixture.input } }] }));
  });
  assert.equal(launches, 1);
  assert.equal(rows[0].observations[0].actual.value, null);
});

test('process success cannot hide a probe error, invalid output or missing file', async () => {
  const runner = 'dart-values-experiment';
  const cases = resolve().cases.filter(c => c.kind === 'value').slice(0, 3);
  for (const row of [{ actual: { status: 'internal' } }, { unexpected: 'boom', actual: { status: 'ready', value: 0 } }, {}]) {
    const report = await execute({ contractVersion: 2, runners: [runner], cases }, {
      [runner]: (jobs, onFailure) => runDart(jobs, (_, output) => writeFile(output, JSON.stringify({ rows: [
        null,
        { id: cases[0].id, actual: { status: 'ready', value: null } },
        { id: cases[1].id, ...row },
      ] })), onFailure),
    });
    assert.equal(report.ok, false);
    assert.match(report.errors[0].message, /row 0 has no case ID/);
    assert.deepEqual(report.rows.map(r => r.status), ['pass', 'fail', 'not-run']);
    assert(report.diagnostics.some(d => d.id === cases[1].id && d.step === 'snapshot'));
  }
  await assert.rejects(runDart([], () => {}), { code: 'ENOENT' });
  await assert.rejects(runDart([], () => { throw Error('probe timeout'); }), /probe timeout/);
  await assert.rejects(observeJS({ id: 'stuck' }, () => new Promise(() => {}), 5), /stuck: JS case timed out/);
});

test('invalid Dart files fail the batch while absent files leave it unexecuted', async () => {
  const runner = 'dart-values-experiment';
  const cases = resolve().cases.filter(c => c.kind === 'value');
  for (const file of ['{', '{}', ' '.repeat(8 * 1024 * 1024 + 1), undefined]) {
    const report = await execute({ contractVersion: 2, runners: [runner], cases }, {
      [runner]: (jobs, onFailure) => runDart(jobs, (_, output) =>
        file === undefined ? undefined : writeFile(output, file), onFailure),
    });
    assert.equal(report.ok, false);
    assert.equal(report.metrics[runner][file === undefined ? 'not-run' : 'fail'], cases.length);
  }
});

test('a required new runner cannot pass without producing results', async () => {
  const job = resolve();
  job.runners.push('new');
  job.cases[0].required.push('new');
  const report = await execute(job, Object.fromEntries(job.runners.map(id => [id, async () => []])));
  assert.equal(report.ok, false);
  assert.equal(report.metrics.new['not-run'], 1);
});

test('setup failures cannot stand in for expected public errors', async () => {
  const { cases } = resolve();
  const control = cases.find(c => c.kind === 'cycle');
  control.input.controlView.render.componentRef = 'UnknownComponent';
  await assert.rejects(observeJS(control));
  const budget = cases.find(c => c.kind === 'budget');
  budget.input.options.cost = 0;
  await assert.rejects(observeJS(budget), { code: 'INVALID_LIMIT' });
  const ok = cases.find(c => c.kind === 'state');
  const report = await execute({ runners: ['js-core'], contractVersion: 2, cases: [control, ok, budget] });
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors.map(e => e.id), [control.id, budget.id]);
  assert.equal(report.metrics['js-core'].pass, 1);
});

for (const [target, path] of [['datasource', '$.datasource.baseUrl'], ['request', '$.baseUrl']]) {
  test(`Query detects a changed ${target}.baseUrl before either controlled reply`, async () => {
    const sources = loadSources();
    for (const id of ['query.ok', 'query.fail']) {
      const { input } = sources.runtime.find(c => c.id === id);
      input.resources[0].spec.sources.main[target].baseUrl = 'https://different.test';
    }
    const { cases, contractVersion } = resolve(sources);
    const report = await execute({ cases: cases.filter(c => c.kind === 'query'), contractVersion, runners: ['js-core'] });
    assert.equal(report.ok, false);
    assert.deepEqual(report.errors, []);
    assert.equal(report.diagnostics.length, 2);
    for (const id of ['query.ok', 'query.fail']) {
      assert(report.diagnostics.some(d => d.id === id && d.step === 'request' &&
        d.path === path && d.code === 'MISMATCH' &&
        d.expected === (target === 'request' ? '<missing>' : 'https://example.test') &&
        d.actual === 'https://different.test'));
    }
  });
}

test('a failed Query distinguishes absent data from null, false and zero', async () => {
  const { cases, contractVersion } = resolve();
  const job = cases.find(c => c.id === 'query.fail');
  const { observations: [request] } = await observeJS(job);
  for (const data of [undefined, null, false, 0]) {
    const settled = settledQuery({ status: 'error', error: job.input.reply.error, data }, 1);
    const report = await execute({ cases: [job], contractVersion, runners: ['js-core'] }, {
      'js-core': async () => [{ id: job.id, observations: [request, settled] }],
    });
    assert.deepEqual(report.errors, []);
    assert.equal(report.ok, data === undefined);
    if (data !== undefined) {
      assert.equal(report.diagnostics.length, 1);
      const [d] = report.diagnostics;
      assert(d.step === 'settled' && d.path === '$.data' && d.code === 'MISMATCH' && d.actual === data);
    }
  }
});

test('a settled Query with a duplicate request fails at the observed count', async () => {
  for (const id of ['query.ok', 'query.fail']) {
    const sources = loadSources();
    const { input } = sources.runtime.find(c => c.id === id);
    input.view.queries.extra = { ...input.view.queries[input.query] };
    const { cases, contractVersion } = resolve(sources);
    const report = await execute({ cases: cases.filter(c => c.id === id), contractVersion, runners: ['js-core'] });
    assert.equal(report.ok, false);
    assert.deepEqual(report.metrics['js-core'], { pass: 0, fail: 1, unsupported: 0, 'not-run': 0 });
    assert.deepEqual(report.errors, []);
    assert(report.diagnostics.some(d => d.id === id && d.step === 'settled' &&
      d.path === '$.count' && d.expected === 1 && d.actual === 2 && d.code === 'MISMATCH'));
    assert(report.diagnostics.every(d => d.path === '$.count'));
  }
});

test('a Query that never reaches the executor cannot hang the suite', async () => {
  const query = resolve().cases.find(c => c.kind === 'query');
  delete query.input.view.queries;
  await assert.rejects(observeJS(query, undefined, 100), /JS case timed out/);
});

test('a source failure reports assignments without dispatching either runner', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { loadSources, resolve } from './contract.mjs';
    import { main } from './run.mjs';
    const data = loadSources();
    data.values[0].schema.type = 42;
    await main(() => resolve(data), new Proxy({}, { getOwnPropertyDescriptor() { process.exit(2); } }));
  `], { cwd: new URL('.', import.meta.url), encoding: 'utf8', env: { ...process.env, CONFORMANCE_REPORT: '' } });
  assert.equal(child.status, 1, child.stderr);
  const { metrics } = JSON.parse(child.stdout);
  assert.equal(metrics['js-core']['not-run'], 20);
  assert.equal(metrics['dart-values-experiment']['not-run'], 11);
});

test('an independent changed expectation fails the CLI with an actionable diff', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { resolve } from './contract.mjs';
    import { main } from './run.mjs';
    const job = resolve();
    job.cases = job.cases.filter(c => c.id === 'state.write');
    job.runners = ['js-core'];
    job.cases[0].expected.at(-1).expected.value = 99;
    await main(() => job, undefined, () => { throw Error('must not mask the mismatch'); });
  `], { cwd: new URL('.', import.meta.url), encoding: 'utf8', env: { ...process.env, CONFORMANCE_REPORT: '' } });
  assert.equal(child.status, 1, child.stderr);
  const { diagnostics } = JSON.parse(child.stdout);
  assert(diagnostics.some(d => d.runner === 'js-core' && d.id === 'state.write' && d.step === 'after'
    && d.path.includes('value') && d.expected === 99 && d.actual === 2), child.stdout);
});

test('derived coverage requires an inline Variable bound to the written State', () => {
  for (const mutate of [
    ({ input, expected }) => {
      delete input.view.states.total;
      input.outputState = 'n';
      expected[0].expected.value = 2;
      expected[1].expected.value = 3;
    },
    ({ input }) => delete input.view.states.total.variable,
    ({ input }) => delete input.view.states.total.variable.ports.n,
    ({ input }) => input.view.states.total.inputs.n = { '@path': '/states/other' },
    ({ input }) => input.write.state = 'total',
  ]) {
    const sources = loadSources();
    mutate(sources.runtime.find(c => c.id === 'derived.total'));
    assert.throws(() => resolve(sources), /derived.total/);
  }
});

test('runner errors are sampled separately even when all observations pass', async () => {
  const cases = resolve().cases.slice(0, 1);
  const report = await execute({ cases, contractVersion: 2, runners: ['js-core'] }, {
    'js-core': (_, onFailure) => {
      const error = Error('unexpected '.repeat(1000));
      for (let i = 0; i < 500; i++) onFailure(cases[0].id, error);
      return [{ id: cases[0].id, observations: [{ step: 'snapshot', actual: cases[0].expected[0].expected }] }];
    },
  });
  assert.equal(report.ok, false);
  assert.equal(report.metrics['js-core'].pass, 1);
  assert.equal(report.errors.length, 32);
  assert.equal(report.omittedErrors, 468);
  assert.match(report.errors[0].message, /unexpected .*truncated/);
  assert(Buffer.byteLength(JSON.stringify(report)) < 32768);
});

test('Dart validation errors retain the category without forwarding internal or malformed details', async () => {
  const runner = 'dart-values-experiment';
  const cases = resolve().cases.filter(c => c.id === 'D30/date-valid-55');
  assert.equal(cases.length, 1);
  const validation = { status: 'error', category: 'DATE_INVALID' };
  for (const [row, status] of [
    [{ actual: validation }, 'error'],
    [{ actual: { status: 'internal' }, unexpected: 'private', stack: 'private' }, 'internal'],
    [{ actual: { status: 'error', category: 'private message' } }, 'internal'],
    [{ actual: { ...validation, stack: 'private' } }, 'internal'],
    [{ actual: { status: 'ready', value: '2000-02-29', stack: 'private' } }, 'internal'],
    [{ actual: validation, unexpected: 'private' }, 'internal'],
  ]) {
    const report = await execute({ contractVersion: 2, runners: [runner], cases }, {
      [runner]: jobs => runDart(jobs, (_, output) => writeFile(output, JSON.stringify({
        rows: [{ id: cases[0].id, ...row }],
      }))),
    });
    assert.equal(report.ok, false);
    assert.equal(report.rows[0].status, 'fail');
    const actual = path => report.diagnostics.find(d => d.path === path)?.actual;
    assert.equal(actual('$.status'), status);
    assert.equal(actual('$.category'), status === 'error' ? 'DATE_INVALID' : undefined);
    assert.doesNotMatch(JSON.stringify(report), /private/);
  }
});
