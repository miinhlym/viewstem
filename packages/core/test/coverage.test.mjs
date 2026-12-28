import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';

test('coverage generation rejects empty or malformed test names before replacing the map', async t => {
  const results = new URL('./results/', import.meta.url);
  await mkdir(results, { recursive: true });
  const dir = await mkdtemp(new URL('coverage-', results));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = 'packages/core/scripts/build-coverage.mjs';
  const source = 'packages/core/test/coverage-query-http.json';
  for (const path of [
    script, 'docs/acceptance.md', 'docs/spec/11-optional-charts.md', source,
    'packages/core/test/fixtures/state/core-acceptance-coverage.json',
    'packages/core/test/coverage-action.json', 'packages/core/test/coverage-management-ui.json',
    'packages/core/test/coverage-runtime.json',
  ]) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await copyFile(new URL('../../../' + path, import.meta.url), join(dir, path));
  }
  const generate = () => spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8' });
  const valid = generate();
  assert.equal(valid.status, 0, valid.stderr);
  const map = join(dir, 'docs/core-acceptance-coverage.json');
  const baseline = await readFile(map, 'utf8');
  const input = JSON.parse(await readFile(join(dir, source), 'utf8'));
  const entry = input.records.find(row => row.id === 'Q02').evidence[0];
  for (const names of [[], ['valid', '  '], [null], 'invalid']) {
    entry.testNames = names;
    await writeFile(join(dir, source), JSON.stringify(input));
    const result = generate();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid Core test names: Q02/);
    assert.equal(await readFile(map, 'utf8'), baseline);
  }
});
