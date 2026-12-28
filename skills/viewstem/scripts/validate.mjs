import { resolve } from 'node:path';
import { catalog } from './inspect.mjs';
import { Failure, readJSON, record } from './project.mjs';

function inputs(root, file) {
  const value = readJSON(resolve(root, file), 'INVALID_INPUT');
  const batch = Array.isArray(value) ? value : [value];
  if (!batch.length || !batch.every(record)) throw new Failure('INVALID_INPUT', 'Expected a resource object or nonempty array of objects.', 1);
  return batch.map((definition, index) => ({ definition, file, ...(Array.isArray(value) ? { index } : {}) }));
}

const same = (a, b) => a.kind === b.kind && a.id === b.id;
const unsupported = () => new Failure('UNSUPPORTED_PACKAGE', 'Core does not support the requested Registry operations.');

export async function validate(paths, files, contractsFile, output) {
  const resources = files.flatMap(file => inputs(paths.root, file));
  const custom = contractsFile ? inputs(paths.root, contractsFile) : [];
  const ui = paths.ui ? catalog(paths.ui).map(({ id, ports, slots, events }) =>
    ({ kind: 'Component', id, spec: { ports, slots, events } })) : [];
  const batch = {
    resources: resources.map(row => row.definition),
    componentContracts: [...ui, ...custom.map(row => row.definition)],
  };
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
    if (!record(cause) || typeof cause.code !== 'string' || typeof cause.message !== 'string'
      || cause.code === 'INTERNAL_ERROR' || cause instanceof Error) throw new Failure('INTERNAL_ERROR', 'Core registration failed.');
    const origins = cause.resource ? [...resources, ...custom].filter(row => same(row.definition, cause.resource)) : [];
    const diagnostic = {};
    for (const key of ['code', 'resource', 'location', 'input', 'message']) {
      if (Object.hasOwn(cause, key)) diagnostic[key] = cause[key];
    }
    if (!origins.length && cause.resource && ui.some(item => same(item, cause.resource))) {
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
  try {
    for (const row of [...batch.resources, ...batch.componentContracts]) {
      if (!same(row, registry.get(row.kind, row.id))) throw unsupported();
    }
    for (const row of batch.componentContracts) {
      if (!registry.isCode('Component', row.id)) throw unsupported();
    }
  } catch { throw unsupported(); }
  Object.assign(output, context);
  return { registered: resources.length };
}
