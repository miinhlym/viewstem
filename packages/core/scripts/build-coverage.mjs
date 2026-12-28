import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const json = async path => JSON.parse(await read(path));

async function contracts(path, count) {
  const rows = [...(await read(path)).matchAll(/^\| ([A-Z]+\d+) \|.*$/gm)]
    .map(([contract, id]) => ({ id, contract }));
  assert.equal(rows.length, count, `Unexpected acceptance inventory in ${path}`);
  return rows;
}

const core = await contracts('docs/acceptance.md', 216);
const charts = await contracts('docs/spec/11-optional-charts.md', 8);
const ids = new Set(core.map(row => row.id));
assert.equal(ids.size, core.length, 'Duplicate Core acceptance ID');
assert.deepEqual(charts.map(row => row.id), ['X01', 'X02', 'X03', 'X04', 'X05', 'X06', 'X07', 'X08']);

const evidence = new Map();
function add(id, entries) {
  assert(ids.has(id), `Unknown Core acceptance ID: ${id}`);
  for (const { file, tests } of entries) {
    assert(Array.isArray(tests) && tests.length > 0 && tests.every(name => typeof name === 'string' && name.trim()),
      `Invalid Core test names: ${id} (${file})`);
  }
  evidence.set(id, [...(evidence.get(id) ?? []), ...entries]);
}

for (const file of ['fixtures/state/core-acceptance-coverage.json', 'coverage-query-http.json', 'coverage-action.json']) {
  const source = await json(`packages/core/test/${file}`);
  for (const row of source.records) {
    add(row.id, row.evidence.map(item => ({
      file: item.file,
      tests: item.testNames ?? item.caseIds ?? [item.test],
    })));
  }
}
for (const row of (await json('packages/core/test/coverage-management-ui.json')).entries) {
  add(row.id, row.tests.map(item => ({ file: item.file, tests: [item.name] })));
}
for (const row of (await json('packages/core/test/coverage-runtime.json')).records) add(row.id, row.evidence);

const records = core.map(row => {
  const entries = evidence.get(row.id);
  assert(entries?.length, `Missing Core test evidence: ${row.id}`);
  return { ...row, status: 'verified-core', evidence: entries, remaining: '' };
});
for (const row of charts) {
  assert(!ids.has(row.id), `Duplicate chart ID: ${row.id}`);
  records.push({
    ...row, status: 'deferred-optional-chart', evidence: [],
    remaining: '선택 차트 제품 패키지는 후속 범위. 원래 독립 실험 증거는 보존한다.',
  });
}

const result = {
  schemaVersion: 1,
  sources: ['docs/acceptance.md', 'docs/spec/11-optional-charts.md'],
  scope: 'JS/TS core, including headless UI lifetime and test-only real browser adapters. No Svelte/Dart/optional-chart product implementation claim.',
  summary: { core: core.length, verifiedCore: evidence.size, optionalChartsDeferred: charts.length },
  records,
};
const output = 'docs/core-acceptance-coverage.json';
const content = JSON.stringify(result, null, 2) + '\n';
if (process.argv.includes('--check')) {
  assert(await read(output) === content, `Stale ${output}. Run node packages/core/scripts/build-coverage.mjs`);
} else {
  await writeFile(new URL(output, root), content);
}
console.log(`core acceptance: ${core.length} mapped; optional charts: ${charts.length} deferred`);
