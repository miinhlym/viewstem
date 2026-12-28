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

export async function runDart(cases, execute = probe, onFailure = (_, error) => { throw error; }) {
  const dir = await mkdtemp(join(tmpdir(), 'viewstem-values-'));
  const input = join(dir, 'input.json');
  const output = join(dir, 'result.json');
  try {
    const batch = cases.map(({ id, input: { op, schema, value } }) => ({ id, op, schema, input: value }));
    await writeFile(input, JSON.stringify({ cases: batch }));
    await execute(input, output);
    // A present but unusable file is an invalid batch. A missing file throws
    // before this point and the coordinator records the absent observations.
    if ((await stat(output)).size > maxBuffer) {
      onFailure(null, Error('Dart output exceeds 8 MiB'));
      return null;
    }
    const contents = await readFile(output, 'utf8');
    let rows;
    try {
      rows = JSON.parse(contents)?.rows;
      if (!Array.isArray(rows)) throw Error('missing Dart rows');
    } catch (error) {
      onFailure(null, error);
      return null;
    }
    const observations = [];
    for (const [index, row] of rows.entries()) {
      if (typeof row?.id !== 'string' || !row.id) {
        onFailure(null, Error(`Dart row ${index} has no case ID`));
        continue;
      }
      const { id, actual, ...extra } = row;
      // Only ready snapshots are eligible for this probe. Keep the ID and
      // siblings on failure, without forwarding an experimental stack trace.
      const valid = !Object.keys(extra).length && actual?.status === 'ready' && Object.hasOwn(actual, 'value');
      observations.push({ id, observations: [{ step: 'snapshot', actual: valid ? actual : { status: 'internal' } }] });
    }
    return observations;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
