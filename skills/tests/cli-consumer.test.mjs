import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (directory, name, value) => writeFile(join(directory, name), JSON.stringify(value));
const execute = (command, args, cwd) => execFileSync(command, args, {
  cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60_000,
  stdio: ['ignore', 'pipe', 'pipe'],
});
const resource = (kind, id, spec) => ({ kind, id, spec });
const label = resource('Component', 'app.Label', {
  ports: { text: { kind: 'Value', schema: { type: 'string' }, required: true } },
  slots: { body: {} }, events: { change: { schema: { type: 'string' } } },
});
const view = (id = 'demo', componentRef = 'app.Label', inputs = { text: 'Save' }) =>
  resource('View', id, { render: { id: 'label', componentRef, inputs } });
const unchecked = ['render', 'dynamicValues', 'queries', 'actions', 'hostFunctions'];

// Each app is outside the checkout. Seed ordinary npm resolution with the repository
// lock so this regression does not silently upgrade transitive test dependencies.
test('copied CLI checks installed tarballs and a separate Core-only consumer', { timeout: 180_000 }, async t => {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'viewstem-cli-consumer-')));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const packDirectory = join(temporary, 'tarballs');
  await mkdir(packDirectory);
  const packed = JSON.parse(execute('npm', ['pack', './packages/core', './packages/dom', './packages/ui',
    '--pack-destination', packDirectory, '--ignore-scripts', '--json'], workspace));
  assert.deepEqual(packed.map(pack => pack.name).sort(), ['@viewstem/core', '@viewstem/dom', '@viewstem/ui']);
  const versions = Object.fromEntries(packed.map(({ name, version }) => [name, version]));
  const lock = await read(join(workspace, 'package-lock.json'));
  const lockedVersions = new Set(Object.entries(lock.packages)
    .filter(([path, entry]) => path.includes('node_modules/') && !entry.link)
    .map(([path, entry]) => `${path.split('node_modules/').at(-1)}@${entry.version}`));

  async function install(name, packages) {
    const directory = join(temporary, name);
    await mkdir(directory);
    const dependencies = Object.fromEntries(packages.map(name => {
      const pack = packed.find(pack => pack.name === name);
      return [name, `file:${join(packDirectory, pack.filename)}`];
    }));
    const manifest = { name: name.replaceAll(' ', '-'), private: true, type: 'module', dependencies };
    await write(directory, 'package.json', manifest);
    await write(directory, 'package-lock.json', {
      name: manifest.name, lockfileVersion: 3, requires: true,
      packages: { '': manifest, ...Object.fromEntries(Object.entries(lock.packages)
        .filter(([path, entry]) => path.startsWith('node_modules/') && !entry.link)) },
    });
    execute('npm', ['install', ...Object.values(dependencies).map(value => value.slice(5)),
      '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], directory);
    const installedLock = await read(join(directory, 'package-lock.json'));
    assert.deepEqual(Object.keys(installedLock.packages).filter(path => /node_modules\/@viewstem\//.test(path)).sort(),
      packages.map(name => `node_modules/${name}`).sort());
    for (const [path, entry] of Object.entries(installedLock.packages)) {
      if (!path || path.includes('node_modules/@viewstem/')) continue;
      const name = path.split('node_modules/').at(-1);
      assert.ok(lockedVersions.has(`${name}@${entry.version}`), `Unpinned external dependency: ${name}@${entry.version}`);
    }
    for (const name of packages) {
      const installed = await read(join(directory, 'node_modules', name, 'package.json'));
      assert.equal(installed.name, name);
      assert.equal(installed.version, versions[name]);
      const pack = packed.find(pack => pack.name === name);
      const origin = installedLock.packages[`node_modules/${name}`].resolved;
      assert.ok(origin.startsWith('file:'));
      assert.equal(await realpath(resolve(directory, origin.slice(5))),
        await realpath(join(packDirectory, pack.filename)));
    }
    return directory;
  }

  const app = await install('full app with spaces', ['@viewstem/core', '@viewstem/dom', '@viewstem/ui']);
  const coreOnly = await install('core only app', ['@viewstem/core']);
  const copiedSkill = join(temporary, 'copied skill');
  await cp(join(workspace, 'skills/viewstem'), copiedSkill, { recursive: true });
  const cli = join(copiedSkill, 'scripts/viewstem.mjs');
  const shell = join(temporary, 'unrelated caller');
  await mkdir(shell);
  const run = (directory, args, status = 0) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--project', directory], {
      cwd: shell, encoding: 'utf8', timeout: 20_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, status, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
    assert.equal(result.stderr, '');
    const lines = result.stdout.trim().split('\n');
    assert.equal(lines.length, 1, 'Exactly one JSON response');
    const output = JSON.parse(lines[0]);
    assert.equal(output.ok, status === 0);
    for (const [name, version] of Object.entries(output.versions)) assert.equal(version, versions[`@viewstem/${name}`]);
    return output;
  };
  const validate = (directory, args, status = 0, expected = {}) => {
    const output = run(directory, ['validate', ...args], status);
    if (status < 2) {
      assert.equal(output.scope, 'static');
      assert.deepEqual(output.unchecked, unchecked);
      assert.deepEqual(output.contracts, { ui: args.includes('--ui'), custom: args.includes('--contracts') ? 1 : 0, ...expected });
      assert.equal(output.versions.core, versions['@viewstem/core']);
    }
    return output;
  };

  await t.test('all 357 support contracts equal actual public UI registration; peers select local packs', async () => {
    // The test deliberately imports UI here. The delivered command must only read its JSON.
    const evidence = JSON.parse(execute(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { readFileSync, realpathSync } from 'node:fs';
      import { dirname, join } from 'node:path';
      import { fileURLToPath } from 'node:url';
      import { createRegistry } from '@viewstem/core';
      import { ui } from '@viewstem/ui';
      const support = JSON.parse(readFileSync(new URL(import.meta.resolve('@viewstem/ui/support.json')), 'utf8'));
      const registry = createRegistry();
      registry.registerResourceSet(ui);
      assert.equal(support.length, 357);
      assert.equal(new Set(support.map(row => row.family)).size, 66);
      assert.deepEqual(registry.list('Component').map(row => row.id).sort(), support.map(row => row.id).sort());
      for (const { id, ports, slots, events } of support) {
        const actual = registry.exportResource('Component', id);
        assert.deepEqual(actual, { kind: 'Component', id, spec: { ports, slots, events } });
        assert.equal(registry.isCode('Component', id), true);
      }
      const root = specifier => {
        let directory = dirname(realpathSync(fileURLToPath(import.meta.resolve(specifier))));
        while (true) {
          try { const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
            if (manifest.name === specifier) return { directory, version: manifest.version }; } catch {}
          const parent = dirname(directory); assert.notEqual(parent, directory); directory = parent;
        }
      };
      const roots = Object.fromEntries(['@viewstem/core','@viewstem/dom','@viewstem/ui'].map(name => [name,root(name)]));
      console.log(JSON.stringify({ count: support.length, roots }));
    `], app));
    assert.equal(evidence.count, 357);
    for (const [name, entry] of Object.entries(evidence.roots)) {
      assert.equal(entry.directory, await realpath(join(app, 'node_modules', name)));
      assert.equal(entry.version, versions[name]);
    }
    for (const from of ['@viewstem/ui', '@viewstem/dom']) {
      const selected = JSON.parse(execute(process.execPath, ['--input-type=module', '-e',
        'console.log(JSON.stringify(process.argv.slice(1).map(name => import.meta.resolve(name))))',
        '@viewstem/core', ...(from.endsWith('/ui') ? ['@viewstem/dom'] : [])], join(app, 'node_modules', from)));
      for (const [index, name] of ['@viewstem/core', ...(from.endsWith('/ui') ? ['@viewstem/dom'] : [])].entries()) {
        assert.ok((await realpath(fileURLToPath(selected[index]))).startsWith(`${await realpath(join(app, 'node_modules', name))}/`));
      }
    }
    t.diagnostic(`External consumers use local packs: ${JSON.stringify(versions)}; all external dependency versions match repository lock`);
  });

  await t.test('UI lookup preserves names, required ports, native events and exact own members', async () => {
    const catalog = await read(join(app, 'node_modules/@viewstem/ui/dist/support.json'));
    const list = run(app, ['ui']);
    assert.deepEqual(list.versions, { ui: versions['@viewstem/ui'] });
    assert.deepEqual(list.result, catalog.map(({ id, family }) => ({ id, family })));
    assert.deepEqual(run(app, ['ui', '--family', 'button', '--search', 'BUTTON']).result,
      catalog.filter(row => row.family === 'button' && row.id.toLowerCase().includes('button')).map(({ id, family }) => ({ id, family })));
    const required = catalog.find(row => Object.values(row.ports).some(port => port.required));
    const native = catalog.find(row => row.id.includes('Calendar') && Object.keys(row.events).length);
    for (const row of [catalog.find(row => row.id === 'shadcn.Button'), required, native]) {
      assert.ok(row);
      assert.deepEqual(run(app, ['ui', row.id]).result, {
        id: row.id, family: row.family, inputs: Object.keys(row.ports), slots: Object.keys(row.slots), events: Object.keys(row.events),
      });
      for (const [selector, dictionary] of [['input', row.ports], ['slot', row.slots], ['event', row.events]]) {
        const names = Object.keys(dictionary);
        const memberName = names.find(name => dictionary[name].required) ?? names[0];
        if (!memberName) continue;
        const member = dictionary[memberName];
        const found = run(app, ['ui', row.id, `--${selector}`, memberName]).result;
        assert.deepEqual(found, { ...member, id: row.id, [selector]: memberName,
          ...(selector === 'event' ? {} : { required: member.required ?? false }) });
      }
    }
    for (const args of [['ui', 'shadcn.button'], ['ui', '--family', 'BUTTON'],
      ['ui', 'shadcn.Button', '--input', 'constructor'], ['ui', 'shadcn.Button', '--slot', '__proto__'],
      ['ui', 'shadcn.Button', '--event', 'toString']]) assert.equal(run(app, args, 1).error.code, 'NO_MATCH');
  });

  await t.test('Core-only CEL inventory retains size receiver overloads and macro notes', async () => {
    const inventory = await read(join(coreOnly, 'node_modules/@viewstem/core/dist/cel-support.json'));
    const output = run(coreOnly, ['cel', 'size']);
    assert.deepEqual(output.versions, { core: versions['@viewstem/core'] });
    for (const group of ['upstream', 'native']) assert.deepEqual(output.result[group],
      inventory[group].filter(signature => /(?:^|\.)size\(/.test(signature)));
    assert.ok(output.result.upstream.includes('string.size(): int'));
    assert.deepEqual(output.result.notes, inventory.notes);
    assert.equal(run(coreOnly, ['cel', 'missingHostFunction'], 1).error.code, 'NO_MATCH');
    assert.equal(run(coreOnly, ['ui'], 2).error.code, 'PACKAGE_MISSING');
  });

  await t.test('Button repair, explicit UI registration, literal diagnostics and dynamic limits', async () => {
    await write(app, 'button.json', view('demo', 'shadcn.Button', { text: 12 }));
    const missing = validate(app, ['button.json'], 1);
    assert.equal(missing.error.code, 'REFERENCE_NOT_FOUND');
    const bad = validate(app, ['button.json', '--ui'], 1);
    assert.equal(bad.error.code, 'INVALID_DEFINITION');
    assert.equal(bad.error.location, '/spec/render/inputs/text');
    assert.deepEqual(bad.error.resource, { kind: 'View', id: 'demo' });
    assert.equal(bad.source.file, 'button.json');
    await write(app, 'button.json', view('demo', 'shadcn.Button', { text: 'Save' }));
    validate(app, ['button.json', '--ui']);
    await write(app, 'dynamic.json', resource('View', 'dynamic', {
      states: { text: { kind: 'State', schema: true, initial: 12 } },
      render: { id: 'button', componentRef: 'shadcn.Button', inputs: { text: { '@path': '/states/text' } } },
    }));
    validate(app, ['dynamic.json', '--ui']);
  });

  await t.test('invalid UTF-8 is rejected in resources and contracts while literal U+FFFD is valid', async () => {
    const button = view('utf8', 'shadcn.Button', { text: '한글\uFFFD' });
    const args = ['utf8.json', '--ui', '--contracts', 'utf8-contracts.json'];
    await write(app, 'utf8.json', button);
    await write(app, 'utf8-contracts.json', label);
    validate(app, args);
    for (const [file, value, marker] of [
      ['utf8.json', button, '한글'],
      ['utf8-contracts.json', label, 'Label'],
    ]) {
      const bytes = Buffer.from(JSON.stringify(value));
      const offset = bytes.indexOf(marker);
      assert.ok(offset >= 0);
      bytes[offset] = 0xff;
      await writeFile(join(app, file), bytes);
      const output = run(app, ['validate', ...args], 1);
      assert.equal(output.error.code, 'INVALID_INPUT');
      assert.deepEqual(output.source, { file });
      assert.equal(Object.hasOwn(output, 'scope'), false);
      await write(app, file, value);
    }
  });

  await t.test('custom-only exported code contract round trip and unordered cross-file Type references', async () => {
    await write(coreOnly, 'label-source.json', label);
    const exported = JSON.parse(execute(process.execPath, ['--input-type=module', '-e', `
      import { createRegistry } from '@viewstem/core';
      import { readFileSync } from 'node:fs';
      const registry = createRegistry();
      registry.registerComponentContract(JSON.parse(readFileSync('label-source.json', 'utf8')));
      console.log(JSON.stringify(registry.exportResource('Component', 'app.Label')));
    `], coreOnly));
    assert.deepEqual(exported, label);
    await write(coreOnly, 'contracts.json', exported);
    await write(coreOnly, 'view.json', view());
    validate(coreOnly, ['view.json', '--contracts', 'contracts.json']);
    const typed = structuredClone(label);
    typed.spec.ports.text = { kind: 'Value', typeRef: 'Text', required: true };
    await write(coreOnly, 'typed-contract.json', typed);
    const missing = validate(coreOnly, ['view.json', '--contracts', 'typed-contract.json'], 1);
    assert.equal(missing.error.code, 'REFERENCE_NOT_FOUND');
    await write(coreOnly, 'types.json', resource('Type', 'Text', { schema: { type: 'string' } }));
    validate(coreOnly, ['view.json', 'types.json', '--contracts', 'typed-contract.json']);
    validate(coreOnly, ['types.json', 'view.json', '--contracts', 'typed-contract.json']);
    await write(coreOnly, 'batch.json', [resource('Type', 'Text', { schema: { type: 'string' } }), view()]);
    validate(coreOnly, ['batch.json', '--contracts', 'typed-contract.json']);
    await write(coreOnly, 'wrong.json', view('wrong', 'app.Label', { text: 1 }));
    const wrong = validate(coreOnly, ['wrong.json', '--contracts', 'contracts.json'], 1);
    assert.equal(wrong.error.location, '/spec/render/inputs/text');
    assert.equal(wrong.source.file, 'wrong.json');
    await write(app, 'contracts.json', label);
    await write(app, 'custom.json', view());
    validate(app, ['custom.json', '--contracts', 'contracts.json', '--ui']);
  });

  await t.test('duplicate identities and UI collisions retain Core errors without invented locations', async () => {
    const definition = resource('Type', 'duplicate', { schema: true });
    await write(coreOnly, 'duplicates.json', [definition, definition]);
    const duplicate = validate(coreOnly, ['duplicates.json'], 1);
    assert.equal(duplicate.error.code, 'INVALID_DEFINITION');
    assert.equal(Object.hasOwn(duplicate.error, 'location'), false);
    assert.equal(duplicate.source, null);
    await write(app, 'collision.json', resource('Component', 'shadcn.Button', { ports: {} }));
    const collision = validate(app, ['button.json', '--ui', '--contracts', 'collision.json'], 1);
    assert.equal(collision.error.code, 'INVALID_DEFINITION');
    await write(coreOnly, 'array-error.json', [resource('Type', 'valid', { schema: true }), view('bad', 'absent')]);
    const array = validate(coreOnly, ['array-error.json'], 1);
    assert.equal(array.error.code, 'REFERENCE_NOT_FOUND');
    assert.deepEqual(array.source, { file: 'array-error.json', index: 1 });
  });

  await t.test('#57 query.ok and query.fail are registration-only cases; missing q has an exact path', async () => {
    const cases = await read(join(workspace, 'conformance/cases/runtime.json'));
    await write(coreOnly, 'query-contract.json', resource('Component', 'ConformanceLeaf', {}));
    for (const name of ['query.ok', 'query.fail']) {
      const scenario = cases.find(entry => entry.id === name);
      assert.ok(scenario);
      const named = resource('View', name, scenario.input.view);
      await write(coreOnly, `${name}.json`, [named, ...scenario.input.resources]);
      validate(coreOnly, [`${name}.json`, '--contracts', 'query-contract.json']);
      await write(coreOnly, `${name}-missing.json`, named);
      const output = validate(coreOnly, [`${name}-missing.json`, '--contracts', 'query-contract.json'], 1);
      assert.equal(output.error.code, 'REFERENCE_NOT_FOUND');
      assert.equal(output.error.location, '/spec/queries/result/queryRef');
    }
  });

  await t.test('host Action and CEL references stay unresolved without executing host code', async () => {
    await write(coreOnly, 'host-action.json', resource('View', 'hostAction', {
      render: { id: 'label', componentRef: 'app.Label', inputs: { text: 'Save' }, on: { change: { actionRef: 'host.save' } } },
    }));
    const action = validate(coreOnly, ['host-action.json', '--contracts', 'contracts.json'], 1);
    assert.equal(action.error.code, 'REFERENCE_NOT_FOUND');
    await write(coreOnly, 'host-cel.json', resource('Variable', 'hostCel', { expression: 'hostSecret(1)' }));
    assert.equal(validate(coreOnly, ['host-cel.json'], 1).error.code, 'INVALID_DEFINITION');
  });

  await t.test('CLI rejects malformed JSON and invalid input shapes before registration', async () => {
    const invalid = (args, source) => {
      const output = run(coreOnly, ['validate', ...args], 1);
      assert.equal(output.error.code, 'INVALID_INPUT');
      assert.deepEqual(output.source, source);
      for (const key of ['scope', 'contracts', 'unchecked']) assert.equal(Object.hasOwn(output, key), false);
    };
    await writeFile(join(coreOnly, 'malformed.json'), '{');
    invalid(['malformed.json'], { file: 'malformed.json' });
    for (const value of [null, 3, 'hello', [], [null], [[resource('Type', 't', { schema: true })]]]) {
      await write(coreOnly, 'invalid.json', value);
      invalid(['invalid.json'], Array.isArray(value) && value.length ? { file: 'invalid.json', index: 0 } : { file: 'invalid.json' });
    }
    await writeFile(join(coreOnly, 'contracts.mjs'), 'throw new Error("must never execute");');
    invalid(['view.json', '--contracts', 'contracts.mjs'], { file: 'contracts.mjs' });
  });

  await t.test('Core checks the content of objects during static registration', async () => {
    for (const value of [{}, { render: {} }, { kind: 'View', id: 'missingSpec' }]) {
      await write(coreOnly, 'definition.json', value);
      const output = validate(coreOnly, ['definition.json'], 1);
      assert.equal(output.error.code, 'INVALID_DEFINITION');
    }
  });

  await t.test('missing inputs and packages remain tool failures', () => {
    assert.equal(run(coreOnly, ['validate', 'missing.json'], 2).error.code, 'FILE_ERROR');
    assert.equal(run(coreOnly, ['validate', 'view.json', '--ui'], 2).error.code, 'PACKAGE_MISSING');
  });
});
