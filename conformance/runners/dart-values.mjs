import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cwd = new URL('../../experiments/t1-dart-values/', import.meta.url);
const maxBuffer = 8 * 1024 * 1024;

async function probe(input, output) {
  await exec('dart', ['run', 'bin/probe.dart', input, output], { cwd, timeout: 60_000, maxBuffer });
}

export async function runDart(cases, execute = probe) {
  const dir = await mkdtemp(join(tmpdir(), 'viewstem-values-'));
  const input = join(dir, 'input.json');
  const output = join(dir, 'result.json');
  try {
    const batch = cases.map(({ id, input: { op, schema, value } }) => ({ id, op, schema, input: value }));
    await writeFile(input, JSON.stringify({ cases: batch }));
    await execute(input, output);
    assert((await stat(output)).size <= maxBuffer, 'Dart output exceeds 8 MiB');
    const { rows } = JSON.parse(await readFile(output, 'utf8'));
    assert(Array.isArray(rows), 'missing Dart rows');
    return rows.map(({ id, actual, ...extra }) => {
      // Only ready snapshots are eligible for this probe. Keep the ID and
      // siblings on failure, without forwarding an experimental stack trace.
      const valid = !Object.keys(extra).length && actual?.status === 'ready' && Object.hasOwn(actual, 'value');
      return { id, observations: [{ step: 'snapshot', actual: valid ? actual : { status: 'internal' } }] };
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
