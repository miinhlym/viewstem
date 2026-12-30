import support from './cel/supported-functions.json' with { type: 'json' };
import { coreVersion } from './authoring-rules.mjs';
import { freeze, record } from './definition.mjs';
import { fail } from './errors.mjs';

const invalid = location => fail('INVALID_DEFINITION', { location });

function selection(options) {
  if (!record(options)) invalid('');
  const lists = {};
  for (const key of Reflect.ownKeys(options)) {
    const location = typeof key === 'string' ? '/' + key.replaceAll('~', '~0').replaceAll('/', '~1') : '';
    if (key !== 'components' && key !== 'celFunctions') invalid(location);
    const value = Object.getOwnPropertyDescriptor(options, key).value;
    if (!Array.isArray(value)) invalid(location);
    const entries = new Set();
    for (let index = 0; index < value.length; index++) {
      const item = Object.getOwnPropertyDescriptor(value, index)?.value;
      if (typeof item !== 'string' || item.length === 0) invalid(location + '/' + index);
      entries.add(item);
    }
    lists[key] = [...entries];
  }
  return lists;
}

function inputTypes(parameters) {
  const types = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < parameters.length; index++) {
    const char = parameters[index];
    if (char === '<') depth++;
    else if (char === '>') depth--;
    else if (char === ',' && depth === 0) {
      types.push(parameters.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (parameters.length) types.push(parameters.slice(start).trim());
  return types;
}

function builtInSignature(signature) {
  const [, target, parameters, output] = /^([^(]+)\(([^)]*)\):\s*(.+)$/.exec(signature);
  const separator = target.lastIndexOf('.');
  const inputs = inputTypes(parameters);
  return {
    name: target.slice(separator + 1),
    ...(separator >= 0 && { receiver: target.slice(0, separator) }),
    inputs,
    output,
    kind: inputs.includes('ast') ? 'macro' : 'function',
  };
}

const builtIn = freeze([...support.upstream, ...support.native].map(builtInSignature));

function componentContract(registry, id) {
  const definition = registry.findDefinition('Component', id);
  if (!definition) return { id, status: 'notRegistered' };
  const { name, spec } = definition;
  const ports = Object.fromEntries(Object.entries(spec.ports ?? {}).map(([key, port]) => [key, {
    kind: port.kind,
    required: port.required === true,
    hasDefault: Object.hasOwn(port, 'default'),
    ...(port.kind !== 'Query' && { schema: structuredClone(registry.schema(port)) }),
  }]));
  const slots = Object.fromEntries(Object.entries(spec.slots ?? {}).map(([key, slot]) => [key, {
    required: slot.required === true,
  }]));
  const events = Object.fromEntries(Object.entries(spec.events ?? {}).map(([key, event]) => [key, {
    schema: structuredClone(registry.schema(event)),
  }]));
  return { id, status: 'available', ...(name !== undefined && { name }), ports, slots, events };
}

export function registryAuthoringContracts(registry, options = {}) {
  const { components = [], celFunctions = [] } = selection(options);
  const functions = new Map(registry.functions.map(entry => [entry.name, entry]));
  const host = celFunctions.map(name => {
    const entry = functions.get(name);
    if (!entry) return { name, status: 'notRegistered' };
    return {
      name,
      status: 'available',
      inputs: structuredClone(entry.inputs),
      output: structuredClone(entry.output),
    };
  });
  return freeze({
    coreVersion,
    components: components.map(id => componentContract(registry, id)),
    celFunctions: { builtIn, host },
  });
}
