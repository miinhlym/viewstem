import { sample, preview, serialize } from './report.mjs';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadManifest, resolve } from './contract.mjs';
import { compare } from './compare.mjs';
import { runJS } from './runners/js.mjs';
import { runDart } from './runners/dart-values.mjs';

export async function observeJS(job, run = runJS, milliseconds = 5000) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = Error(`${job.id}: JS case timed out`);
      controller.abort(error);
      reject(error);
    }, milliseconds);
  });
  try {
    return { id: job.id, observations: await Promise.race([run(job, controller.signal), deadline]) };
  } finally {
    clearTimeout(timer);
  }
}

const adapters = {
  'js-core': async (jobs, onFailure) => {
    const rows = [];
    for (const job of jobs) {
      try {
        rows.push(await observeJS(job));
      } catch (error) {
        onFailure(job.id, error);
      }
    }
    return rows;
  },
  'dart-values-experiment': (jobs, onFailure) => runDart(jobs, undefined, onFailure),
};

export async function execute({ runners, cases, contractVersion }, launch = adapters) {
  const results = [], errors = sample();
  for (const runner of runners) {
    try {
      if (!Object.hasOwn(launch, runner)) throw Error('unknown runner');
      const jobs = cases.filter(c => c.required.includes(runner))
        .map(({ id, kind, input }) => ({ id, kind, input: structuredClone(input) }));
      if (!jobs.length) throw Error('empty selection');
      const onFailure = (id, error) => errors.add({ runner, id, message: error?.message ?? String(error) });
      const result = { contractVersion, runner, rows: await launch[runner](jobs, onFailure) };
      if (Buffer.byteLength(JSON.stringify(result)) > 8 * 1024 * 1024) {
        onFailure(null, Error('result exceeds 8 MiB'));
        result.rows = null;
      }
      results.push(result);
    } catch (error) {
      errors.add({ runner, message: error?.message ?? String(error) });
    }
  }
  const report = compare(cases, runners, results);
  return { ...report, contractVersion, errors: errors.items, omittedErrors: errors.omitted, ok: report.ok && errors.count === 0 };
}

export async function main(load = resolve, launch = adapters, selfTest) {
  let report;
  try {
    report = await execute(load(), launch);
  } catch (error) {
    report = { ok: false, errors: [{ message: preview(error.message) }] };
    // Source loading can fail before dispatch. Only a valid manifest lets
    // us name the assignments which did not run.
    try {
      const { cases, runners, contractVersion } = loadManifest();
      const { rows, metrics } = compare(cases, runners, []);
      Object.assign(report, { contractVersion, rows, metrics });
    } catch (manifestError) {
      report.manifestError = preview(manifestError.message);
    }
  }
  // A failing self-test must never hide a more specific product mismatch.
  if (selfTest && report.ok) {
    try { selfTest(); }
    catch (error) {
      report.ok = false;
      report.errors.push({ message: preview(error.message) });
    }
  }
  if (!report.ok) process.exitCode = 1;
  const json = serialize(report);
  const metrics = report.ok && JSON.stringify(report.metrics);
  console.log(metrics && Buffer.byteLength(metrics) < 1024 * 1024 ? metrics : json);
  if (process.env.CONFORMANCE_REPORT) {
    await mkdir(dirname(process.env.CONFORMANCE_REPORT), { recursive: true });
    await writeFile(process.env.CONFORMANCE_REPORT, json + '\n');
  }
}

function verify() {
  const cwd = new URL('.', import.meta.url);
  const tests = readdirSync(cwd).filter(file => file.endsWith('.test.mjs'));
  if (!tests.length) throw Error('Missing conformance tests');
  const result = spawnSync(process.execPath, ['--test', ...tests], { cwd, stdio: 'inherit', timeout: 30_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Conformance self-tests failed. See test output.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(resolve, adapters, process.argv.includes('--verify') ? verify : undefined);
}
