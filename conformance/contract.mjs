import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';

const readText = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const read = path => JSON.parse(readText(path));
const ajv = new Ajv({ strict: true, ownProperties: true });
const schema = read('./schema/case.json');
const manifestSchema = ajv.compile(schema);
const caseSchema = ajv.compile(schema.definitions.resolved);
const resultSchema = ajv.compile(read('./schema/result.json'));

function validate(check, value, label) {
  if (!check(value)) throw Error(`${label}: ${ajv.errorsText(check.errors)}`);
}

export function validateResult(result, runner) {
  validate(resultSchema, result, runner);
  assert.equal(result.runner, runner, 'wrong runner');
}

// Step order is part of the contract. The order in which cases finish is not.
const procedures = {
  value: { fields: ['op', 'schema', 'value'], steps: ['snapshot'] },
  state: { fields: ['name', 'declaration', 'accepted', 'rejected'], steps: ['before', 'accepted', 'rejected', 'after'] },
  derived: { fields: ['view', 'outputState', 'write'], steps: ['initial', 'updated'] },
  cycle: { fields: ['controlView', 'cycleBinding', 'outputState'], steps: ['control', 'apply'] },
  cel: { fields: ['expression', 'bindings'], steps: ['evaluate'] },
  budget: { fields: ['expression', 'bindings', 'options'], steps: ['evaluate'] },
  query: { fields: ['resources', 'view', 'query', 'reply'], steps: ['request', 'settled'] },
  action: { fields: ['action', 'view', 'call'], steps: ['invoke', 'calls'] },
};

function exactFields(row, names, id) {
  assert.deepEqual(Object.keys(row).sort(), [...names].sort(), `${id}: unexpected or missing fields`);
}

const supportedNumber = value => (Number.isSafeInteger(value) && !Object.is(value, -0)) || value === 1.5;

function checkNumbers(value, id) {
  if (typeof value === 'number') assert(supportedNumber(value), `${id}: unsupported number`);
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) checkNumbers(child, id);
  }
}

// Preserve the purpose of each procedure even if its data and expected
// result are edited together. The actual values still belong to the fixture.
function checkOutcomes(kind, { id, input, expected }) {
  const results = Object.fromEntries(expected.map(o => [o.step, o.expected]));
  const ready = value => value?.status === 'ready' && Object.hasOwn(value, 'value');
  switch (kind) {
    case 'state':
      assert.equal(typeof input.rejected, 'string', id);
      assert(Number.isSafeInteger(Number(input.rejected)) && input.rejected.trim() !== '', id);
      assert.deepEqual(results.before, { status: 'missing' });
      assert(ready(results.accepted) && results.rejected.code === 'TYPE_MISMATCH', id);
      assert.deepEqual(results.after, results.accepted);
      break;
    case 'derived': {
      exactFields(input.write, ['state', 'value'], id);
      const states = input.view?.states;
      const output = states?.[input.outputState];
      assert.equal(states?.[input.write.state]?.kind, 'State', id);
      assert.equal(output?.kind, 'Derived', id);
      const { ports, expression } = output.variable ?? {};
      assert(typeof expression === 'string' && expression.trim(), id);
      assert(Object.entries(ports ?? {}).some(([name, port]) =>
        port?.kind === 'Value' && output.inputs?.[name]?.['@path'] === `/states/${input.write.state}`
      ), `${id}: expected a Variable port bound to the written State`);
      assert(ready(results.initial) && ready(results.updated), id);
      assert.notDeepEqual(results.initial, results.updated);
      break;
    }
    case 'cycle':
      assert(ready(results.control) && results.apply.code === 'INVALID_DEFINITION', id);
      break;
    case 'budget':
      assert.deepEqual(results.evaluate, { code: 'LIMIT_EXCEEDED' });
      break;
    case 'query': {
      const failed = Object.hasOwn(input.reply, 'error');
      exactFields(input.reply, [failed ? 'error' : 'response'], id);
      exactFields(input.view.queries[input.query], ['queryRef'], id);
      if (failed) {
        exactFields(input.reply.error, ['code', 'message'], id);
        assert.equal(input.reply.error.code, 'HTTP_ERROR');
      } else {
        exactFields(input.reply.response, ['status', 'headers', 'body'], id);
        assert.equal(input.reply.response.status, 200);
      }
      exactFields(results.request, ['count', 'method', 'path', 'datasource'], id);
      const { datasource } = results.request;
      assert(datasource && typeof datasource === 'object', `${id}: missing request datasource`);
      exactFields(datasource, ['kind', 'baseUrl'], id);
      assert(datasource.kind === 'Http' && typeof datasource.baseUrl === 'string' && datasource.baseUrl.length, id);
      assert(results.request.count === 1 && results.settled.count === 1, id);
      assert.equal(results.settled.status, failed ? 'error' : 'success');
      assert(failed ? results.settled.code === 'HTTP_ERROR' : Object.hasOwn(results.settled, 'data'), id);
      break;
    }
    case 'action':
      if (Object.hasOwn(results.invoke, 'code')) {
        exactFields(input.call, ['actionRef', 'inputs'], id);
        exactFields(input.call.inputs, ['label'], id);
        assert.equal(typeof input.call.inputs.label, 'number');
        assert(results.invoke.code === 'TYPE_MISMATCH' && results.calls === 0, id);
      } else {
        exactFields(input.call, ['actionRef'], id);
        assert(Object.hasOwn(results.invoke, 'value') && results.calls === 1, id);
      }
      break;
  }
}

function unique(rows, label) {
  const index = new Map();
  for (const row of rows) {
    assert(typeof row.id === 'string' && row.id && !index.has(row.id), `${label}: invalid or duplicate ID ${row.id}`);
    index.set(row.id, row);
  }
  return index;
}

function primitive(value) {
  return value === null || ['string', 'boolean'].includes(typeof value)
    || (Number.isSafeInteger(value) && !Object.is(value, -0));
}

// U14 calendar dates use Gregorian years 0001–9999. JS Date also accepts year zero.
export function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

// The probe decodes recursively and constructs native collections. Reject
// ambiguities before native constructors can discard duplicates or tags.
function valueCase(row) {
  const { id, op, schema, input, expected } = row;
  exactFields(row, ['id', 'op', 'schema', 'input', 'expected'], id);
  exactFields(expected, ['status', 'value'], id);
  assert.equal(op, 'accept');
  assert(schema && typeof schema === 'object' && !Array.isArray(schema), id);
  assert(ajv.validateSchema(schema), `${id}: invalid value schema`);
  assert.equal(expected.status, 'ready');
  const type = schema['x-viewstem-type'];
  if (type === 'set') {
    assert.deepEqual(input, { $fixture: 'set', values: input.values });
    const members = input.values;
    assert(Array.isArray(members) && members.every(primitive) && new Set(members).size === members.length, id);
  } else if (type === 'map') {
    assert.deepEqual(input, { $fixture: 'map', entries: input.entries });
    assert(Array.isArray(input.entries), id);
    const seen = new Set();
    for (const pair of input.entries) {
      assert(Array.isArray(pair) && pair.length === 2 && primitive(pair[1]), id);
      const key = pair[0];
      assert(typeof key === 'string' || (typeof key === 'number' && (primitive(key) || key === 1.5)), id);
      assert(!seen.has(key), `${id}: duplicate key`);
      seen.add(key);
    }
  } else if (type === 'date') {
    assert(isCalendarDate(input), `${id}: invalid calendar date`);
  } else {
    assert(type === undefined && primitive(input), `${id}: unsupported shared value`);
  }
  return { id, input: { op, schema, value: input }, expected: [{ step: 'snapshot', expected }] };
}

function celCase(row) {
  const { id, expression, bindings, expected } = row;
  exactFields(row, ['id', 'expression', 'bindings', 'expected'], id);
  exactFields(expected, ['type', 'value'], id);
  assert.deepEqual(bindings, {});
  assert.equal(expected.type, 'int');
  assert.equal(typeof expression, 'string');
  const value = Number(expected.value);
  assert(primitive(value) && String(value) === expected.value, `${id}: unsafe CEL integer`);
  return { id, input: { expression, bindings }, expected: [{ step: 'evaluate', expected: { value } }] };
}

export function loadManifest() {
  const manifest = read('./manifest.json');
  validate(manifestSchema, manifest, 'manifest');
  unique(manifest.cases, 'manifest');
  return manifest;
}

// Compare decimal digits and scale without expanding exponents. The only
// supported v2 numbers (safe integers and 1.5) have exact decimal strings.
function decimalKey(text) {
  const [mantissa, exponent = '0'] = text.split(/[eE]/);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = (whole + fraction).replace(/^-?0*/, '');
  if (!digits) return '0';
  const position = digits.length - fraction.length + Number(exponent);
  return `${text.startsWith('-') ? '-' : ''}${digits.replace(/0+$/, '')}e${position}`;
}

function parseCases(text, source, manifest) {
  const selected = new Set(manifest.cases.filter(c => c.source === source).map(c => c.id));
  // The reviver visits numbers before their enclosing case, so retain the
  // source by container and key until the manifest can identify the row.
  const literals = new WeakMap();
  const data = JSON.parse(text, function (key, value, context) {
    if (typeof value === 'number') {
      if (!literals.has(this)) literals.set(this, new Map());
      literals.get(this).set(key, context.source);
    }
    return value;
  });
  if (source === 'values') assert.equal(data.format, 'private-host-fixture-v1-not-production-wire');
  const rows = source === 'values' ? data.cases : data;

  function checkLiteral(parent, key, path) {
    const value = parent[key];
    if (typeof value === 'number') {
      const literal = literals.get(parent).get(key);
      assert(supportedNumber(value) && decimalKey(literal) === decimalKey(String(value)),
        `${path}: inexact or unsupported number`);
    } else if (value && typeof value === 'object') {
      for (const field of Object.keys(value)) {
        checkLiteral(value, field, Array.isArray(value) ? `${path}[${field}]` : `${path}.${field}`);
      }
    }
  }
  for (const row of rows) {
    if (!selected.has(row.id)) continue;
    for (const key of ['input', 'expected']) checkLiteral(row, key, `${row.id}: ${key}`);
  }
  return rows;
}

export function loadSources({
  valuesText = readText('./cases/values.json'),
  runtimeText = readText('./cases/runtime.json'),
} = {}) {
  const manifest = loadManifest();
  return {
    manifest,
    values: parseCases(valuesText, 'values', manifest),
    cel: read('../packages/core/test/cel-golden.json'),
    runtime: parseCases(runtimeText, 'runtime', manifest),
  };
}

export function resolve({ manifest, values, cel, runtime } = loadSources()) {
  validate(manifestSchema, manifest, 'manifest');
  const { runners, contractVersion } = manifest;
  unique(manifest.cases, 'manifest');
  const sources = { values: unique(values, 'values'), cel: unique(cel, 'cel'), runtime: unique(runtime, 'runtime') };
  const cases = manifest.cases.map(({ id, kind, source, required }) => {
    assert(Object.hasOwn(procedures, kind), `${id}: unknown kind`);
    assert.equal(source, kind === 'value' ? 'values' : kind === 'cel' ? 'cel' : 'runtime', id);
    assert(required.includes('js-core') && required.every(r => runners.includes(r)), id);
    assert.equal(required.includes('dart-values-experiment'), kind === 'value', id);
    const row = sources[source].get(id);
    assert(row, `${id}: missing source`);
    checkNumbers(row, id);
    const data = source === 'values' ? valueCase(row) : source === 'cel' ? celCase(row) : row;
    validate(caseSchema, data, id);
    const { fields, steps } = procedures[kind];
    exactFields(data.input, fields, id);
    assert.deepEqual(data.expected.map(o => o.step), steps, `${id}: checkpoints`);
    checkOutcomes(kind, data);
    if (kind === 'cycle') {
      // A malformed literal can produce the same JS code as a cycle.
      const { controlView, outputState, cycleBinding } = data.input;
      assert.equal(outputState, 'total');
      assert.deepEqual(controlView.states.n.inputs.n, { '@path': '/states/base' });
      assert.deepEqual(controlView.states.total.inputs.n, { '@path': '/states/n' });
      assert.deepEqual(cycleBinding, { state: 'n', port: 'n', value: { '@path': '/states/total' } });
    }
    return { ...data, kind, required };
  });
  for (const kind of Object.keys(procedures)) assert(cases.some(c => c.kind === kind), `missing kind ${kind}`);
  const selected = new Set(manifest.cases.filter(c => c.source === 'runtime').map(c => c.id));
  for (const id of sources.runtime.keys()) assert(selected.has(id), `unselected runtime case ${id}`);
  for (const kind of ['query', 'action']) {
    const outcomes = cases.filter(c => c.kind === kind).map(c => {
      const result = c.expected[kind === 'query' ? 1 : 0].expected;
      return Object.hasOwn(result, 'code') ? 'failure' : 'success';
    });
    assert.equal(new Set(outcomes).size, 2, `${kind}: require success and failure`);
  }
  return { runners, contractVersion, cases };
}
