import { resolve } from 'node:path';
import { catalog } from './inspect.mjs';
import { Failure, readJSON, record } from './project.mjs';

function inputs(root, file, output) {
  let value;
  try { value = readJSON(resolve(root, file), 'INVALID_INPUT'); }
  catch (error) {
    if (error instanceof Failure && error.error.code === 'INVALID_INPUT') output.source = { file };
    throw error;
  }
  const batch = Array.isArray(value) ? value : [value];
  const index = batch.findIndex(item => !record(item));
  if (!batch.length || index !== -1) {
    output.source = Array.isArray(value) && index !== -1 ? { file, index } : { file };
    throw new Failure('INVALID_INPUT', 'Expected a resource object or nonempty array of objects.', 1);
  }
  return batch.map((definition, index) => ({ definition, file, ...(Array.isArray(value) ? { index } : {}) }));
}

// Core exposes no public predicate for registration diagnostics.
const definitionCodes = new Set([
  'INVALID_DEFINITION', 'REFERENCE_NOT_FOUND', 'INVALID_EXPRESSION',
  'TYPE_MISMATCH', 'TYPE_CONTRACT_MISMATCH', 'LIMIT_EXCEEDED',
]);

const same = (a, b) => a.kind === b.kind && a.id === b.id;
const unsupported = () => new Failure('UNSUPPORTED_PACKAGE', 'Core does not support the requested Registry operations.');

export async function validate(paths, files, contractsFile, output) {
  const resources = files.flatMap(file => inputs(paths.root, file, output));
  const custom = contractsFile ? inputs(paths.root, contractsFile, output) : [];
  const ui = paths.ui ? catalog(paths.ui).map(({ id, ports, slots, events }) =>
    ({ kind: 'Component', id, spec: { ports, slots, events } })) : [];
  const batch = {
    resources: resources.map(row => row.definition),
    componentContracts: [...ui, ...custom.map(row => row.definition)],
  };
  // A factory can consume the arrays or normalize the definitions in place.
  const expected = [
    ...resources.map(({ definition: { kind, id }, file, index }) => ({ kind, id, file, index })),
    ...ui.map(({ kind, id }) => ({ kind, id, contract: true })),
    ...custom.map(({ definition: { kind, id }, file, index }) => ({ kind, id, file, index, contract: true })),
  ];
  let core;
  try { core = await import(paths.core.href); }
  catch { throw new Failure('BROKEN_PACKAGE', 'Cannot import installed Core.'); }
  if (typeof core.createRegistry !== 'function') throw unsupported();
  const context = {
    scope: 'static', contracts: { ui: Boolean(paths.ui), custom: custom.length },
    unchecked: ['render', 'dynamicValues', 'queries', 'actions', 'hostFunctions'],
  };
  let registry;
  try { registry = core.createRegistry(batch); }
  catch (cause) {
    if (!record(cause) || cause instanceof Error || !Object.hasOwn(cause, 'code') || !definitionCodes.has(cause.code)
      || !Object.hasOwn(cause, 'message') || typeof cause.message !== 'string') {
      throw new Failure('INTERNAL_ERROR', 'Core registration failed.');
    }
    const origins = cause.resource ? expected.filter(row => same(row, cause.resource)) : [];
    const diagnostic = {};
    for (const key of ['code', 'resource', 'location', 'input', 'message']) {
      if (Object.hasOwn(cause, key)) diagnostic[key] = cause[key];
    }
    if (origins.length === 1 && !origins[0].file) {
      const failure = new Failure('UNSUPPORTED_PACKAGE', 'Core rejected a default UI contract.');
      failure.error.cause = diagnostic;
      throw failure;
    }
    Object.assign(output, context);
    if (origins.length === 1) {
      const { file, index } = origins[0];
      output.source = { file, index };
    } else output.source = null;
    const failure = new Failure(cause.code, cause.message, 1);
    failure.error = diagnostic;
    throw failure;
  }
  // Older or incompatible factories may silently ignore an options field.
  if (typeof registry?.get !== 'function') throw unsupported();
  for (const row of expected) {
    let registered;
    try { registered = registry.get(row.kind, row.id); }
    catch (cause) {
      // Only get() signals a missing registration with REFERENCE_NOT_FOUND.
      if (record(cause) && !(cause instanceof Error) && cause.code === 'REFERENCE_NOT_FOUND') throw unsupported();
      throw cause;
    }
    if (!record(registered) || !same(row, registered)) throw unsupported();
    if (row.contract && (typeof registry.isCode !== 'function' || registry.isCode('Component', row.id) !== true)) throw unsupported();
  }
  Object.assign(output, context);
  return { registered: resources.length };
}
