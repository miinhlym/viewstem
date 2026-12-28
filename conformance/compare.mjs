import { sample } from './report.mjs';
import { validateResult } from './contract.mjs';

const own = (object, key) => Object.hasOwn(object, key);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const primitive = (value) => value === null || ['string', 'boolean', 'number'].includes(typeof value);
const sameKey = (left, right) => typeof left === typeof right && left === right;
const absent = '<missing>';

function printable(value) {
  if (value === undefined) return absent;
  if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0))) return Object.is(value, -0) ? '-0' : String(value);
  return value;
}

function safeNumbers(value, path, report) {
  if (typeof value === 'number') {
    const valid = Number.isFinite(value) && !Object.is(value, -0) && (!Number.isInteger(value) || Number.isSafeInteger(value));
    if (!valid) report(path, 'finite number; safe integers; no signed zero', value);
    return valid;
  }
  let valid = true;
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      const childPath = Array.isArray(value) ? `${path}[${key}]` : field(path, key);
      if (!safeNumbers(value[key], childPath, report)) valid = false;
    }
  }
  return valid;
}

function field(path, key) {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

// Contract v1 shares top-level collections only. Tag-shaped objects elsewhere
// are ordinary data, including Map values; no schema interpreter is needed.
function typedValue(payload, type, report) {
  if (!object(payload) || !own(payload, 'value')) return true;
  const value = payload.value;
  if (type === 'date') {
    const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00.000Z`) : NaN;
    const valid = Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
    if (!valid) report('$.value', 'canonical calendar date YYYY-MM-DD', value);
    return valid;
  }
  if (type !== 'set' && type !== 'map') return true;
  const tag = type === 'set' ? '$set' : '$map';
  if (!object(value) || Object.keys(value).length !== 1 || !own(value, tag) || !Array.isArray(value[tag])) {
    report('$.value', `typed ${type} encoded as {${tag}: [...]}`, value);
    return false;
  }
  let valid = true;
  const seen = new Set();
  for (const [i, entry] of value[tag].entries()) {
    const entryPath = `$.value.${tag}[${i}]`;
    if (type === 'map' && (!Array.isArray(entry) || entry.length !== 2)) {
      report(entryPath, 'map entry [key, value]', entry); valid = false; continue;
    }
    const key = type === 'set' ? entry : entry[0];
    const keyPath = type === 'set' ? entryPath : `${entryPath}[0]`;
    const supported = type === 'set' ? primitive(key)
      : typeof key === 'string' || (typeof key === 'number' && (Number.isSafeInteger(key) || key === 1.5));
    if (!supported) { report(keyPath, type === 'set' ? 'primitive Set member' : 'string or safe numeric Map key (fractional key 1.5 only)', key); valid = false; }
    else if (seen.has(key)) { report(keyPath, `unique typed ${type === 'set' ? 'Set member' : 'Map key'}`, key); valid = false; }
    else seen.add(key);
  }
  return valid;
}

function equalValue(expected, actual, path, report, valueType) {
  const type = path === '$.value' ? valueType : undefined;
  if (type === 'set') {
    if (expected.$set.length !== actual.$set.length) report(`${path}.$set.length`, expected.$set.length, actual.$set.length);
    for (const [i, member] of expected.$set.entries()) {
      if (!actual.$set.some((entry) => sameKey(entry, member))) report(`${path}.$set[${i}]`, member, absent);
    }
    for (const [i, member] of actual.$set.entries()) {
      if (!expected.$set.some((entry) => sameKey(entry, member))) report(`${path}.$set[${i}]`, absent, member);
    }
    return;
  }
  if (type === 'map') {
    if (expected.$map.length !== actual.$map.length) report(`${path}.$map.length`, expected.$map.length, actual.$map.length);
    for (const [i, [key, value]] of expected.$map.entries()) {
      const index = actual.$map.findIndex(([candidate]) => sameKey(candidate, key));
      if (index < 0) report(`${path}.$map[${i}][0]`, key, absent);
      else equalValue(value, actual.$map[index][1], `${path}.$map[${index}][1]`, report);
    }
    for (const [i, [key]] of actual.$map.entries()) {
      if (!expected.$map.some(([candidate]) => sameKey(candidate, key))) report(`${path}.$map[${i}][0]`, absent, key);
    }
    return;
  }
  if (expected === null || actual === null || typeof expected !== 'object' || typeof actual !== 'object') {
    if (!sameKey(expected, actual)) report(path, expected, actual);
    return;
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) { report(path, expected, actual); return; }
    if (expected.length !== actual.length) report(`${path}.length`, expected.length, actual.length);
    for (let i = 0; i < Math.min(expected.length, actual.length); i++) {
      equalValue(expected[i], actual[i], `${path}[${i}]`, report);
    }
    return;
  }
  for (const key of Object.keys(expected)) {
    if (!own(actual, key)) report(field(path, key), expected[key], absent);
    else equalValue(expected[key], actual[key], field(path, key), report, valueType);
  }
  for (const key of Object.keys(actual)) if (!own(expected, key)) report(field(path, key), absent, actual[key]);
}

/**
 * Reconcile independently specified cases against runner envelopes.
 * No result is inferred from another runner. The caller owns source validation
 * and process failures; result schemas and reconciliation are checked here.
 */
export function compare(cases, runners, results = []) {
  const diagnostics = sample();
  const rows = [];
  const metrics = Object.create(null);
  const add = (runner, id, step, path, expected, actual, code, message) => {
    diagnostics.add({ runner, id, step, path, expected: printable(expected), actual: printable(actual), code, message });
  };
  const caseMap = new Map();
  let invalidCases = false;
  for (const item of cases) {
    if (caseMap.has(item.id)) {
      add(null, item.id, null, '$.cases', 'unique case ID', item.id, 'DUPLICATE_CASE', 'Duplicate case ID');
      invalidCases = true;
    } else caseMap.set(item.id, item);
  }
  const runnerIds = new Set(runners);
  if (runnerIds.size !== runners.length) add(null, null, null, '$.runners', 'unique runner IDs', runners, 'DUPLICATE_RUNNER', 'Duplicate configured runner');
  const envelopes = new Map([...runnerIds].map((runner) => [runner, []]));
  if (!Array.isArray(results)) {
    add(null, null, null, '$', 'array of runner envelopes', results, 'INVALID_RESULTS', 'Results must be an array');
    results = [];
  }
  for (const result of results) {
    if (!object(result) || !runnerIds.has(result.runner)) {
      add(object(result) && typeof result.runner === 'string' ? result.runner : null, null, null, '$.runner', [...runnerIds], result?.runner, 'UNKNOWN_RUNNER', 'Missing or unknown result runner');
      continue;
    }
    envelopes.get(result.runner).push(result);
  }
  for (const runner of runnerIds) {
    metrics[runner] = { pass: 0, fail: 0, unsupported: 0, 'not-run': 0 };
    const batches = envelopes.get(runner);
    let invalidEnvelope = invalidCases;
    const returned = new Map();
    if (batches.length > 1) {
      add(runner, null, null, '$', 'one result envelope', batches.length, 'DUPLICATE_ENVELOPE', 'Runner returned multiple envelopes');
      invalidEnvelope = true;
    }
    for (const envelope of batches) {
      const invalid = (id, step, path, expected, actual, code = 'INVALID_RESULT') => {
        add(runner, id, step, path, expected, actual, code, 'Invalid runner output');
        invalidEnvelope = true;
      };
      try { validateResult(envelope, runner); }
      catch (error) {
        invalid(null, null, '$', 'contract v1 result envelope', error.message, envelope.contractVersion !== 1 ? 'WRONG_VERSION' : 'INVALID_RESULT');
        continue;
      }
      for (const row of envelope.rows) {
        const { id } = row;
        const specimen = caseMap.get(id);
        if (!specimen || !specimen.required.includes(runner)) invalid(id, null, '$.id', 'case required for this runner', id, 'UNKNOWN_CASE');
        if (returned.has(id)) invalid(id, null, '$.id', 'one row per case', id, 'DUPLICATE_ROW');
        else returned.set(id, row);
        for (const observation of row.observations) {
          const { step } = observation;
          safeNumbers(observation.actual, '$', (path, expected, actual) => invalid(id, step, path, expected, actual, 'INVALID_VALUE'));
        }
      }
    }
    for (const specimen of caseMap.values()) {
      let status;
      if (!specimen.required.includes(runner)) status = 'unsupported';
      else if (invalidEnvelope) status = 'fail';
      else if (batches.length === 0 || !returned.has(specimen.id)) {
        status = 'not-run';
        add(runner, specimen.id, null, '$', 'required result row', absent, 'MISSING_ROW', 'Required case was not run');
      } else {
        const observations = returned.get(specimen.id).observations;
        const expectedSteps = specimen.expected.map(({ step }) => step);
        const actualSteps = observations.map(({ step }) => step);
        const start = diagnostics.count;
        const emit = (step, path, expected, actual, code, message) => add(runner, specimen.id, step, path, expected, actual, code, message);
        const stepMap = new Map();
        for (const observation of observations) {
          if (stepMap.has(observation.step)) emit(observation.step, '$.observations', 'unique checkpoint', observation.step, 'DUPLICATE_CHECKPOINT', 'Duplicate checkpoint');
          else stepMap.set(observation.step, observation);
          if (!expectedSteps.includes(observation.step)) emit(observation.step, '$.observations', expectedSteps, observation.step, 'UNKNOWN_CHECKPOINT', 'Unknown checkpoint');
        }
        for (const step of expectedSteps) if (!stepMap.has(step)) emit(step, '$.observations', step, absent, 'MISSING_CHECKPOINT', 'Required checkpoint is missing');
        if (expectedSteps.length !== actualSteps.length || expectedSteps.some((step, index) => step !== actualSteps[index])) {
          emit(null, '$.observations', expectedSteps, actualSteps, 'CHECKPOINT_ORDER', 'Checkpoint sequence differs from the contract');
        }
        for (const { step, expected } of specimen.expected) {
          if (!stepMap.has(step)) continue;
          const actual = stepMap.get(step).actual;
          const type = specimen.kind === 'value' ? specimen.input.schema?.['x-viewstem-type'] : undefined;
          const expectedValid = safeNumbers(expected, '$', (path, wanted, got) => emit(step, path, wanted, got, 'INVALID_EXPECTATION', 'Invalid expected number'))
            && typedValue(expected, type, (path, wanted, got) => emit(step, path, wanted, got, 'INVALID_EXPECTATION', 'Invalid typed expectation'));
          const actualValid = typedValue(actual, type, (path, wanted, got) => emit(step, path, wanted, got, 'INVALID_VALUE', 'Invalid typed runner value'));
          if (expectedValid && actualValid) equalValue(expected, actual, '$', (path, wanted, got) => emit(step, path, wanted, got, 'MISMATCH', 'Observation differs from the specification'), type);
        }
        status = diagnostics.count === start ? 'pass' : 'fail';
      }
      rows.push({ runner, id: specimen.id, status });
      metrics[runner][status]++;
    }
  }
  return { ok: diagnostics.count === 0 && rows.every(({ status }) => status === 'pass' || status === 'unsupported'), rows, diagnostics: diagnostics.items, omittedDiagnostics: diagnostics.omitted, metrics };
}
