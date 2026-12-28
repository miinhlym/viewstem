import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const execute = promisify(execFile);
const rows = () => [{
  id: 'fixture.Button', family: 'controls',
  ports: { text: { kind: 'Value', schema: { type: 'string' }, required: true }, enabled: { kind: 'Value', schema: true } },
  slots: { children: {}, header: { required: true } },
  events: { click: { schema: { type: 'object', properties: { native: { type: 'boolean' } } } } },
}, { id: 'fixture.Label', family: 'text', ports: {}, slots: {}, events: {} }];
const cel = () => ({ upstream: ['size(value): int', 'string.size(): int', 'map.size(): int', 'list.exists(var, predicate): bool'], native: ['native.size(): int', 'date.today(): date'], notes: ['exists is a macro.'] });

function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
}

// Deliberately synthetic: these packages exercise tool plumbing and capability
// detection, rather than claiming to reproduce Core's DSL validation.
function coreSource(mode = 'accept') {
  return `import { appendFileSync } from 'node:fs';
appendFileSync(process.env.FIXTURE_CORE_IMPORT, 'core\\n');
export function createRuntime() { throw new Error('runtime executed'); }
export function createView() { throw new Error('view executed'); }
export function createRegistry(batch) {
  const mode = ${JSON.stringify(mode)};
  if (mode === 'throw') throw new Error('private fixture details');
  if (mode === 'consume-resources') batch.resources.splice(0);
  if (mode === 'consume-contracts') batch.componentContracts.splice(0);
  if (mode === 'rewrite-id') batch.resources[0].id = 'replacement';
  if (mode === 'unexpected') throw { code: 'EIO', message: 'private fixture details' };
  if (mode === 'internal') throw { code: 'INTERNAL_ERROR', message: 'private fixture details' };
  if (mode === 'ui-error') throw { code: 'INVALID_DEFINITION', resource: {kind:'Component',id:'fixture.Button'}, location:'/spec/ports/text', message:'incompatible built-in' };
  if (mode === 'ambiguous') throw { code:'REFERENCE_NOT_FOUND', message:'unresolved fixture' };
  for (const row of batch.resources) if (row.spec?.diagnostic) throw row.spec.diagnostic;
  const resources = mode === 'ignore-resources' ? [] : batch.resources;
  const contracts = mode === 'ignore-contracts' ? [] : batch.componentContracts;
  return {
    get(kind,id) { const row = [...resources,...contracts].find(r=>r.kind===kind&&r.id===id); return mode==='wrong-identity' ? {...row,id:'wrong'} : row; },
    isCode(kind,id) { return mode!=='not-code' && contracts.some(r=>r.kind===kind&&r.id===id); }
  };
}`;
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'viewstem-cli-synthetic-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skill = join(root, 'copied skill');
  cpSync(join(repository, 'skills/viewstem'), skill, { recursive: true });
  const cli = join(skill, 'scripts/viewstem.mjs');
  const app = join(root, 'selected app');
  write(join(app, 'package.json'), { name: 'synthetic-consumer', private: true, type: 'module' });
  const env = { ...process.env, FIXTURE_CORE_IMPORT: join(root, 'core-imports'), NODE_OPTIONS: '' };
  const run = (args, options = {}) => {
    let stdout;
    let status = 0;
    try { stdout = execFileSync(process.execPath, [cli, ...args], { cwd: app, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }); }
    catch (error) { assert.equal(error.signal, null); status = error.status; stdout = error.stdout; assert.equal(error.stderr, ''); }
    const lines = stdout.trim().split('\n');
    assert.equal(lines.length, 1, 'exactly one JSON result');
    const result = JSON.parse(lines[0]);
    assert.equal(result.ok, status === 0);
    assert.equal(Object.hasOwn(result, 'stack'), false);
    assert.equal(Object.hasOwn(result.error ?? {}, 'stack'), false);
    return { status, ...result };
  };
  return { root, app, skill, cli, env, run };
}

function install(app, name, { version = '9.1.0-synthetic', inventory, source, exports: entrypoints } = {}) {
  const dir = join(app, 'node_modules', '@viewstem', name);
  write(join(dir, 'package.json'), { name: `@viewstem/${name}`, version, type: 'module', exports: entrypoints ?? (name === 'core' ? { '.': './index.mjs', './cel-support.json': './cel-support.json' } : { '.': './index.mjs', './support.json': './support.json' }) });
  write(join(dir, 'index.mjs'), source ?? (name === 'core' ? coreSource() : "throw new Error('UI implementation imported');"));
  write(join(dir, name === 'core' ? 'cel-support.json' : 'support.json'), inventory ?? (name === 'core' ? cel() : rows()));
  return dir;
}

function error(result, code, status) {
  assert.equal(result.status, status);
  assert.equal(result.error.code, code);
}

function resource(app, value = { kind: 'View', id: 'example', spec: {} }, file = 'resource.json') {
  write(join(app, file), value);
  return file;
}

test('synthetic UI lookup returns only requested IDs, names and raw member definitions', t => {
  const f = fixture(t);
  install(f.app, 'ui');
  assert.deepEqual(f.run(['ui']).result, rows().map(({ id, family }) => ({ id, family })));
  assert.deepEqual(f.run(['ui', '--family', 'controls', '--search', 'BUTTON']).result, [{ id: 'fixture.Button', family: 'controls' }]);
  assert.deepEqual(f.run(['ui', 'fixture.Button']).result, { id: 'fixture.Button', family: 'controls', inputs: ['text', 'enabled'], slots: ['children', 'header'], events: ['click'] });
  assert.deepEqual(f.run(['ui', 'fixture.Button', '--input', 'text']).result, { id: 'fixture.Button', input: 'text', ...rows()[0].ports.text });
  assert.deepEqual(f.run(['ui', 'fixture.Button', '--input', 'enabled']).result, { id: 'fixture.Button', input: 'enabled', ...rows()[0].ports.enabled, required: false });
  assert.deepEqual(f.run(['ui', 'fixture.Button', '--slot', 'children']).result, { id: 'fixture.Button', slot: 'children', required: false });
  assert.deepEqual(f.run(['ui', 'fixture.Button', '--slot', 'header']).result, { id: 'fixture.Button', slot: 'header', required: true });
  assert.deepEqual(f.run(['ui', 'fixture.Button', '--event', 'click']).result, { id: 'fixture.Button', event: 'click', ...rows()[0].events.click });
  for (const args of [['ui', 'fixture.button'], ['ui', '--family', 'Controls'], ['ui', '--search', 'missing'], ['ui', 'fixture.Button', '--input', 'toString'], ['ui', 'fixture.Button', '--event', '__proto__']]) error(f.run(args), 'NO_MATCH', 1);
  assert.deepEqual(f.run(['ui']).versions, { ui: '9.1.0-synthetic' });
  assert.equal(existsSync(f.env.FIXTURE_CORE_IMPORT), false);
});

test('synthetic CEL lookup matches exact callable names, overloads and macro notes', t => {
  const f = fixture(t);
  install(f.app, 'core');
  assert.deepEqual(f.run(['cel', 'size']).result, { name: 'size', upstream: cel().upstream.slice(0, 3), native: ['native.size(): int'], notes: cel().notes });
  assert.deepEqual(f.run(['cel', 'exists']).result.upstream, ['list.exists(var, predicate): bool']);
  for (const name of ['SIZE', 'string.size', '.*', 'toString']) error(f.run(['cel', name]), 'NO_MATCH', 1);
  assert.deepEqual(f.run(['cel', 'today']).versions, { core: '9.1.0-synthetic' });
  assert.equal(existsSync(f.env.FIXTURE_CORE_IMPORT), false, 'metadata lookup never imports Core');
});

test('selected app, caller-relative project and app-relative input paths work with spaces', t => {
  const f = fixture(t);
  install(f.app, 'core', { version: '1.2.3-synthetic' });
  install(f.app, 'ui', { version: '4.5.6-synthetic' });
  const other = join(f.root, 'other app');
  write(join(other, 'package.json'), { name: 'other', type: 'module' });
  install(other, 'ui', { version: '7.8.9-synthetic', inventory: [{ ...rows()[1], id: 'other.Only' }] });
  install(other, 'core', { version: '7.0.0-synthetic', source: coreSource('ambiguous') });
  install(f.skill, 'ui', { version: '0.0.0-decoy', inventory: [{ ...rows()[1], id: 'decoy.Only' }] });
  const a = f.run(['ui', '--project', '../selected app'], { cwd: other });
  assert.equal(a.result[0].id, 'fixture.Button');
  assert.deepEqual(a.versions, { ui: '4.5.6-synthetic' });
  assert.deepEqual(f.run(['ui'], { cwd: other }).result, [{ id: 'other.Only', family: 'text' }]);
  const file = resource(f.app, undefined, 'inputs with spaces/view.json');
  const valid = f.run(['validate', file, '--project', '../selected app', '--ui'], { cwd: other });
  assert.equal(valid.status, 0);
  assert.deepEqual(valid.versions, { core: '1.2.3-synthetic', ui: '4.5.6-synthetic' });
  assert.deepEqual(valid.contracts, { ui: true, custom: 0 });
  resource(other);
  const contradictory = f.run(['validate', 'resource.json'], { cwd: other });
  error(contradictory, 'REFERENCE_NOT_FOUND', 1);
  assert.deepEqual(contradictory.versions, { core: '7.0.0-synthetic' });
  error(f.run(['ui', '--project', 'absent']), 'FILE_ERROR', 2);
  const child = join(f.app, 'without manifest');
  mkdirSync(child);
  error(f.run(['ui'], { cwd: child }), 'FILE_ERROR', 2);
});

test('workspace symlinks and ancestor dependencies use normal app resolution without enabling UI', t => {
  const f = fixture(t);
  const workspace = join(f.root, 'workspace packages');
  const ui = install(workspace, 'ui', { version: '2.0.0-workspace' });
  mkdirSync(join(f.app, 'node_modules/@viewstem'), { recursive: true });
  symlinkSync(ui, join(f.app, 'node_modules/@viewstem/ui'), 'dir');
  install(f.root, 'core', { version: '3.0.0-hoisted' });
  resource(f.app);
  assert.deepEqual(f.run(['ui']).versions, { ui: '2.0.0-workspace' });
  const plain = f.run(['validate', 'resource.json']);
  assert.deepEqual(plain.versions, { core: '3.0.0-hoisted' });
  assert.deepEqual(plain.contracts, { ui: false, custom: 0 });
});

test('nearest broken packages never fall back to a valid ancestor installation', async t => {
  const cases = [
    ['missing export', { exports: { '.': './index.mjs' } }, null, 'UNSUPPORTED_PACKAGE'],
    ['missing target', { exports: { './support.json': './absent.json' } }, null, 'BROKEN_PACKAGE'],
    ['wrong owner', {}, { name: '@viewstem/wrong', version: '1.0.0', exports: { './support.json': './support.json' } }, 'BROKEN_PACKAGE'],
    ['empty version', {}, { name: '@viewstem/ui', version: '', exports: { './support.json': './support.json' } }, 'BROKEN_PACKAGE'],
    ['malformed manifest', {}, '{', 'BROKEN_PACKAGE'],
  ];
  for (const [name, options, manifest, code] of cases) await t.test(name, sub => {
    const f = fixture(sub);
    install(f.root, 'ui', { version: '1.0.0-ancestor' });
    const dir = install(f.app, 'ui', options);
    if (manifest !== null) write(join(dir, 'package.json'), manifest);
    error(f.run(['ui']), code, 2);
  });
  await t.test('missing package is explicit', sub => {
    const f = fixture(sub);
    error(f.run(['ui']), 'PACKAGE_MISSING', 2);
    error(f.run(['cel', 'size']), 'PACKAGE_MISSING', 2);
  });
});

test('UI metadata minimum shape is enforced for lookup and validation', async t => {
  const cases = [
    ['empty inventory', []], ['non-array', {}], ['duplicate ID', [rows()[0], rows()[0]]],
    ['empty family', [{ ...rows()[0], family: '' }]], ['empty ID', [{ ...rows()[0], id: '' }]],
    ['null port', [{ ...rows()[0], ports: { bad: null } }]],
    ['missing port schema', [{ ...rows()[0], ports: { bad: { kind: 'Value' } } }]],
    ['wrong port kind', [{ ...rows()[0], ports: { bad: { kind: 'Action', schema: {} } } }]],
    ['array event', [{ ...rows()[0], events: { bad: [] } }]],
    ['missing event schema', [{ ...rows()[0], events: { bad: {} } }]],
    ['malformed slot', [{ ...rows()[0], slots: { bad: 3 } }]],
    ['invalid required', [{ ...rows()[0], slots: { bad: { required: 'yes' } } }]],
    ['array dictionary', [{ ...rows()[0], ports: [] }]], ['invalid JSON', '{'],
  ];
  for (const [name, inventory] of cases) await t.test(name, sub => {
    const f = fixture(sub);
    install(f.app, 'ui', { inventory });
    install(f.app, 'core');
    resource(f.app);
    for (const args of [['ui'], ['validate', 'resource.json', '--ui']]) {
      const result = f.run(args);
      error(result, 'UNSUPPORTED_PACKAGE', 2);
      assert.equal(Object.hasOwn(result, 'scope'), false);
    }
    assert.equal(existsSync(f.env.FIXTURE_CORE_IMPORT), false);
  });
});

test('malformed CEL inventories are rejected before filtering', async t => {
  for (const inventory of [{}, { ...cel(), native: null }, { ...cel(), upstream: ['size(value): int', 'unparseable'] }, { ...cel(), notes: [null] }, '{']) await t.test(JSON.stringify(inventory), sub => {
    const f = fixture(sub);
    install(f.app, 'core', { inventory });
    error(f.run(['cel', 'size']), 'UNSUPPORTED_PACKAGE', 2);
  });
});

test('strict CLI rejects repeated, unknown, empty and incompatible options', t => {
  const f = fixture(t);
  const cases = [[], ['unknown'], ['cel'], ['cel', 'size', 'extra'], ['ui', 'a', 'b'], ['validate'], ['ui', '--unknown'], ['ui', '--ui'], ['ui', '--project'], ['ui', '--project', ''], ['ui', '--project', '.', '--project', '.'], ['ui', '--family', 'x', '--family', 'x'], ['ui', '--input', 'text'], ['ui', 'fixture.Button', '--search', 'Button'], ['ui', 'fixture.Button', '--input', 'text', '--event', 'click'], ['ui', 'fixture.Button', '--slot', ''], ['cel', 'size', '--family', 'x'], ['validate', 'x.json', '--event', 'click'], ['validate', 'x.json', '--ui', '--ui'], ['validate', 'x.json', '--contracts', 'a.json', '--contracts', 'b.json']];
  for (const args of cases) error(f.run(args), 'USAGE', 2);
});

test('input envelopes and file failures are classified before Core import', t => {
  const f = fixture(t);
  install(f.app, 'core');
  for (const value of [null, 3, 'not a resource', [], [[{ kind: 'View', id: 'v' }]], [null], '{']) {
    // A string fixture is literal file text, so strings also test invalid JSON.
    write(join(f.app, 'bad.json'), value);
    const result = f.run(['validate', 'bad.json']);
    error(result, 'INVALID_INPUT', 1);
    for (const key of ['scope', 'contracts', 'unchecked']) assert.equal(Object.hasOwn(result, key), false);
  }
  error(f.run(['validate', 'absent.json']), 'FILE_ERROR', 2);
  mkdirSync(join(f.app, 'directory.json'));
  error(f.run(['validate', 'directory.json']), 'FILE_ERROR', 2);
  resource(f.app);
  write(join(f.app, 'contracts.mjs'), "throw new Error('must not run');");
  error(f.run(['validate', 'resource.json', '--contracts', 'contracts.mjs']), 'INVALID_INPUT', 1);
  assert.equal(existsSync(f.env.FIXTURE_CORE_IMPORT), false);
});

test('INVALID_INPUT follows the first bad file and array element before registration', t => {
  const f = fixture(t);
  install(f.app, 'core');
  const check = (args, source) => {
    const result = f.run(['validate', ...args]);
    error(result, 'INVALID_INPUT', 1);
    assert.deepEqual(result.source, source);
    for (const key of ['scope', 'contracts', 'unchecked']) assert.equal(Object.hasOwn(result, key), false);
  };
  const files = ['a.json', 'b.json'];
  for (const file of files) {
    for (const name of files) write(join(f.app, name), name === file ? '{' : {});
    check(files, { file });
  }
  for (const args of [files, ['a.json', '--contracts', 'b.json']]) {
    const file = 'b.json';
    for (const value of ['{', [], null, 42]) {
      write(join(f.app, file), value);
      check(args, { file });
    }
    for (const [index, value] of [[null, {}], [{}, null, 42], [{}, {}, []]].entries()) {
      write(join(f.app, file), value);
      check(args, { file, index });
    }
  }
  assert.equal(existsSync(f.env.FIXTURE_CORE_IMPORT), false);
});

test('synthetic successful registration checks all resources and custom code contracts', t => {
  const f = fixture(t);
  install(f.app, 'core');
  resource(f.app, [{ kind: 'View', id: 'a', spec: {} }, { kind: 'Type', id: 't', spec: {} }]);
  resource(f.app, { kind: 'View', id: 'b', spec: {} }, 'second.json');
  resource(f.app, [{ kind: 'Component', id: 'host.Label', spec: { ports: {} } }], 'contracts.json');
  const result = f.run(['validate', 'resource.json', 'second.json', '--contracts', 'contracts.json']);
  assert.equal(result.status, 0);
  assert.equal(result.scope, 'static');
  assert.deepEqual(result.result, { registered: 3 });
  assert.deepEqual(result.contracts, { ui: false, custom: 1 });
  assert.deepEqual(result.unchecked, ['render', 'dynamicValues', 'queries', 'actions', 'hostFunctions']);
  assert.deepEqual(result.versions, { core: '9.1.0-synthetic' });
});

test('Core capabilities and silently ignored options cannot produce false success', async t => {
  const modes = ['ignore-resources', 'ignore-contracts', 'consume-resources', 'consume-contracts', 'rewrite-id', 'wrong-identity', 'not-code'];
  for (const mode of modes) await t.test(mode, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source: coreSource(mode) });
    resource(f.app);
    resource(f.app, { kind: 'Component', id: 'host.Label', spec: {} }, 'contracts.json');
    const result = f.run(['validate', 'resource.json', '--contracts', 'contracts.json']);
    error(result, 'UNSUPPORTED_PACKAGE', 2);
    assert.equal(Object.hasOwn(result, 'scope'), false);
  });
  for (const source of ['export const createRegistry = 3;', 'export function createRegistry() { return {}; }', 'export function createRegistry() { return {get(){return undefined},isCode(){return true}}; }']) await t.test(source, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source });
    resource(f.app);
    error(f.run(['validate', 'resource.json']), 'UNSUPPORTED_PACKAGE', 2);
  });
});

test('registration probes distinguish missing capabilities from internal failures', async t => {
  const get = 'get(kind, id) { return { kind, id }; }';
  const missing = "throw { code: 'REFERENCE_NOT_FOUND', message: 'private fixture details' };";
  const internal = "throw { code: 'INTERNAL_ERROR', message: 'private fixture details' };";
  const unexpected = "throw new Error('private fixture details');";
  for (const [name, methods, code] of [
    ['missing isCode', get, 'UNSUPPORTED_PACKAGE'],
    ['missing registration', `get() { ${missing} }`, 'UNSUPPORTED_PACKAGE'],
    ['get throws Error', `get() { ${unexpected} }`, 'INTERNAL_ERROR'],
    ['get throws internal diagnostic', `get() { ${internal} }`, 'INTERNAL_ERROR'],
    ['isCode throws Error', `${get}, isCode() { ${unexpected} }`, 'INTERNAL_ERROR'],
    ['isCode throws internal diagnostic', `${get}, isCode() { ${internal} }`, 'INTERNAL_ERROR'],
    ['isCode has no missing-reference contract', `${get}, isCode() { ${missing} }`, 'INTERNAL_ERROR'],
  ]) await t.test(name, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source: `export function createRegistry() { return { ${methods} }; }` });
    resource(f.app);
    resource(f.app, { kind: 'Component', id: 'host.Label', spec: {} }, 'contracts.json');
    const result = f.run(['validate', 'resource.json', '--contracts', 'contracts.json']);
    error(result, code, 2);
    assert.equal(JSON.stringify(result).includes('private fixture details'), false);
    assert.deepEqual(result.versions, { core: '9.1.0-synthetic' });
    assert.equal(Object.hasOwn(result, 'scope'), false);
  });
});

test('Core diagnostics retain first code, data and uniquely mapped origin without invented location', t => {
  const f = fixture(t);
  install(f.app, 'core');
  const diagnostic = { code: 'REFERENCE_NOT_FOUND', resource: { kind: 'View', id: 'missing-host' }, location: '/spec/queries/result/queryRef', input: 'host.query', message: 'Unresolved host reference' };
  resource(f.app, [{ kind: 'Type', id: 'unrelated' }, { kind: 'View', id: 'missing-host', spec: { diagnostic } }]);
  let result = f.run(['validate', 'resource.json']);
  error(result, 'REFERENCE_NOT_FOUND', 1);
  assert.deepEqual(result.error, diagnostic);
  assert.deepEqual(result.source, { file: 'resource.json', index: 1 });
  assert.equal(result.scope, 'static');
  const noLocation = { code: 'INVALID_DEFINITION', resource: { kind: 'View', id: 'duplicate' }, message: 'Duplicate definition' };
  resource(f.app, [{ kind: 'View', id: 'duplicate', spec: { diagnostic: noLocation } }, { kind: 'View', id: 'duplicate', spec: {} }]);
  result = f.run(['validate', 'resource.json']);
  assert.deepEqual(result.error, noLocation);
  assert.equal(result.source, null);
  assert.equal(Object.hasOwn(result.error, 'location'), false);
});

test('registration codes survive even when Core omits resource and location', t => {
  const f = fixture(t);
  install(f.app, 'core');
  for (const code of ['INVALID_EXPRESSION', 'TYPE_MISMATCH', 'TYPE_CONTRACT_MISMATCH', 'LIMIT_EXCEEDED']) {
    const diagnostic = { code, message: 'Registration failed' };
    resource(f.app, { kind: 'View', id: 'test', spec: { diagnostic } });
    const result = f.run(['validate', 'resource.json']);
    error(result, code, 1);
    assert.deepEqual(result.error, diagnostic);
    assert.equal(result.source, null);
  }
});

test('built-in, user-collision and ambiguous diagnostics preserve attribution boundaries', async t => {
  for (const mode of ['ui-error', 'ambiguous']) await t.test(mode, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source: coreSource(mode) });
    install(f.app, 'ui');
    resource(f.app);
    const result = f.run(['validate', 'resource.json', '--ui']);
    if (mode === 'ui-error') {
      error(result, 'UNSUPPORTED_PACKAGE', 2);
      assert.equal(result.error.cause.code, 'INVALID_DEFINITION');
      assert.equal(Object.hasOwn(result, 'scope'), false);
    } else {
      error(result, 'REFERENCE_NOT_FOUND', 1);
      assert.equal(result.source, null);
      assert.equal(result.scope, 'static');
    }
  });
  for (const custom of [false, true]) await t.test(`ambiguous UI collision with ${custom ? 'contract' : 'resource'}`, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source: coreSource('ui-error') });
    install(f.app, 'ui');
    resource(f.app);
    resource(f.app, { kind: 'Component', id: 'fixture.Button', spec: {} }, 'duplicate.json');
    const result = f.run(['validate', 'resource.json', '--ui', ...(custom ? ['--contracts'] : []), 'duplicate.json']);
    error(result, 'INVALID_DEFINITION', 1);
    assert.equal(result.source, null);
    assert.equal(result.error.location, '/spec/ports/text');
    assert.equal(result.scope, 'static');
  });
});

test('unexpected Core failures are redacted tool errors and preserve established versions', async t => {
  for (const [mode, code] of [['throw', 'INTERNAL_ERROR'], ['internal', 'INTERNAL_ERROR'], ['unexpected', 'INTERNAL_ERROR'], ['import', 'BROKEN_PACKAGE']]) await t.test(mode, sub => {
    const f = fixture(sub);
    install(f.app, 'core', { source: mode === 'import' ? "throw new Error('private fixture details')" : coreSource(mode) });
    resource(f.app);
    const result = f.run(['validate', 'resource.json']);
    error(result, code, 2);
    assert.deepEqual(result.versions, { core: '9.1.0-synthetic' });
    assert.equal(JSON.stringify(result).includes('private fixture details'), false);
    assert.equal(Object.hasOwn(result, 'scope'), false);
  });
});

function snapshot(root) {
  const result = {};
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else result[path.slice(root.length)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  }
  walk(root);
  return result;
}

test('controlled fixtures do not execute app, UI, Action, secret or network paths or modify the app', async t => {
  const f = fixture(t);
  let requests = 0;
  const server = createServer((request, response) => { requests++; response.end('fixture'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const effects = join(f.root, 'forbidden-effects');
  const secret = join(f.app, 'host-secret.txt');
  write(secret, 'controlled secret sentinel');
  const forbidden = `import {appendFileSync,readFileSync} from 'node:fs';
import {get} from 'node:http';
appendFileSync(${JSON.stringify(effects)}, readFileSync(${JSON.stringify(secret)}));
get('http://127.0.0.1:${server.address().port}/forbidden', r=>r.resume());`;
  write(join(f.app, 'app.mjs'), forbidden);
  write(join(f.app, 'action.mjs'), forbidden);
  write(join(f.app, 'package.json'), { name: 'side-effect-app', type: 'module', main: './app.mjs', scripts: { pretest: 'node app.mjs', prepare: 'node app.mjs' } });
  install(f.app, 'core');
  install(f.app, 'ui', { source: forbidden });
  resource(f.app, [{ kind: 'View', id: 'v', spec: { render: { componentRef: 'fixture.Button' }, actions: { host: { actionRef: 'host.action' } } } }, { kind: 'Action', id: 'host.action', spec: { script: './action.mjs' } }]);
  const before = snapshot(f.app);
  for (const args of [['ui'], ['ui', 'fixture.Button', '--event', 'click'], ['cel', 'size'], ['validate', 'resource.json', '--ui']]) {
    const { stdout, stderr } = await execute(process.execPath, [f.cli, ...args], { cwd: f.app, env: f.env });
    assert.equal(stderr, '');
    assert.equal(JSON.parse(stdout).ok, true);
  }
  assert.equal(readFileSync(f.env.FIXTURE_CORE_IMPORT, 'utf8'), 'core\n', 'only validate imports the trusted Core');
  assert.equal(existsSync(effects), false);
  assert.equal(requests, 0);
  assert.deepEqual(snapshot(f.app), before);
});
