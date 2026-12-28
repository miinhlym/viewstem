import { parseArgs } from 'node:util';
import { Failure, project } from './project.mjs';
import { inspectCEL, inspectUI } from './inspect.mjs';
import { validate } from './validate.mjs';

function usage() {
  throw new Failure('USAGE', 'Use ui [ID], cel NAME or validate FILE... with optional --project DIR.');
}

function argumentsFor(args) {
  const strings = ['project', 'search', 'family', 'input', 'slot', 'event', 'contracts'];
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
      ...Object.fromEntries(strings.map(name => [name, { type: 'string' }])), ui: { type: 'boolean' },
    } });
  } catch { usage(); }
  const { values, positionals: [command, ...items], tokens } = parsed;
  const selectors = ['input', 'slot', 'event'];
  const allowed = ['project'];
  if (command === 'ui') {
    if (items.length > 1 || selectors.filter(key => values[key]).length > 1) usage();
    allowed.push(...(items.length ? selectors : ['family', 'search']));
  } else if (command === 'cel' && items.length === 1) {
    // Only --project applies.
  } else if (command === 'validate' && items.length) allowed.push('ui', 'contracts');
  else usage();
  if (items.some(item => !item.trim()) || Object.keys(values).some(key =>
    !allowed.includes(key) || !String(values[key]).trim() || tokens.filter(t => t.kind === 'option' && t.name === key).length > 1)) usage();
  return { command, items, values };
}

const output = { ok: false, command: null, versions: {} };
try {
  const { command, items, values } = argumentsFor(process.argv.slice(2));
  output.command = command;
  const paths = project(values.project ?? '.', command, values.ui, output.versions);
  if (command === 'ui') output.result = inspectUI(paths.ui, items[0], values);
  if (command === 'cel') output.result = inspectCEL(paths.core, items[0]);
  if (command === 'validate') output.result = await validate(paths, items, values.contracts, output);
  output.ok = true;
} catch (error) {
  const failure = error instanceof Failure ? error : new Failure('INTERNAL_ERROR', 'Unexpected tool failure.');
  output.error = failure.error;
  process.exitCode = failure.exit;
}
console.log(JSON.stringify(output));
