import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cwd = new URL('./dart-values/', import.meta.url);
const maxBuffer = 8 * 1024 * 1024;

async function probe(input, output) {
  await exec('dart', ['run', 'bin/probe.dart', input, output], { cwd, timeout: 60_000, maxBuffer });
}

// Preserve probe validation codes, but never forward exception messages or stacks.
function snapshot(row) {
  const { actual } = row;
  if (Object.keys(row).length === 2 && actual && Object.keys(actual).length === 2) {
    if (actual.status === 'ready' && Object.hasOwn(actual, 'value')) return actual;
    if (actual.status === 'error' && typeof actual.category === 'string' && /^[A-Z][A-Z0-9_]*$/.test(actual.category)) {
      return actual;
    }
  }
  return { status: 'internal' };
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
      observations.push({ id: row.id, observations: [{ step: 'snapshot', actual: snapshot(row) }] });
    }
    return observations;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
