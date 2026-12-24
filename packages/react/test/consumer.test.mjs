import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const packages = ['core', 'dom', 'svelte', 'ui', 'react'];
const versions = [['19.0.0', '19.0.0', '19.0.0'], ['19.3.1', '19.3.4', '19.3.0']];

for (const [version, types, domTypes] of versions) {
  test('React ' + version + ' installed dashboard', { timeout: 120000 }, async t => {
    // Use a fresh install, then reject any bundle input resolved from the workspace.
    const dir = await mkdtemp(join(root, 'node_modules/.consumer-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const packs = JSON.parse(run(root, 'npm', 'pack', ...packages.map(name => './packages/' + name),
      '--json', '--ignore-scripts', '--pack-destination', dir));
    for (const pack of packs) {
      assert.ok(pack.files.some(file => file.path === 'LICENSE'));
      assert.ok(!pack.files.some(file => /^(test|src|example)\//.test(file.path)));
    }
    await writeFile(join(dir, 'package.json'), '{"private":true,"type":"module"}');
    run(dir, 'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', ...packs.map(p => './' + p.filename),
      'react@' + version, 'react-dom@' + version, '@types/react@' + types, '@types/react-dom@' + domTypes, 'svelte@5.57.3');
    const lock = JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8'));
    assert.equal(Object.keys(lock.packages).filter(k => k.endsWith('node_modules/@viewstem/core')).length, 1);
    assert.equal(Object.keys(lock.packages).filter(k => k.endsWith('node_modules/@viewstem/react')).length, 1);
    for (const file of ['../example/dashboard.tsx', '../example/main.tsx', 'fixture.tsx', 'types.tsx', 'sessions.tsx', 'SharedChart.svelte', '../../dom/test/fixtures/public-consumer/Layout.svelte']) {
      await copyFile(new URL(file, import.meta.url), join(dir, file.split('/').at(-1)));
    }
    try {
      run(dir, process.execPath, join(root, 'node_modules/typescript/bin/tsc'), '--strict', '--noEmit', '--exactOptionalPropertyTypes',
        '--module', 'NodeNext', '--target', 'ES2022', '--jsx', 'react-jsx', '--types', 'react,react-dom', 'main.tsx', 'types.tsx');
    } catch (error) { throw new Error(error.stdout, { cause: error }); }
    const server = run(dir, process.execPath, '--input-type=module', '-e', `
      import { createElement } from 'react';
      import { renderToString } from 'react-dom/server';
      import { ViewstemView } from '@viewstem/react';
      console.log(renderToString(createElement(ViewstemView, { source: {}, pending: 'Preparing' })));
    `);
    assert.match(server, /Preparing/);
    const require = createRequire(join(dir, 'package.json'));
    const { compile } = require('svelte/compiler');
    // Build the chart library independently. Its adapter and Context must resolve in the app.
    const library = await build({
      absWorkingDir: dir, entryPoints: ['dashboard.tsx'], outfile: 'dashboard.js',
      bundle: true, packages: 'external', format: 'esm', jsx: 'automatic', metafile: true,
    });
    assert.deepEqual(Object.keys(library.metafile.inputs), ['dashboard.tsx']);
    const bundle = await build({
      absWorkingDir: dir, entryPoints: ['fixture.tsx'], outfile: 'app.js', write: false,
      bundle: true, jsx: 'automatic', conditions: ['svelte', 'browser'], metafile: true,
      plugins: [{ name: 'mixed', setup(builder) {
        builder.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
          contents: compile(await readFile(path, 'utf8'), { filename: path, generate: 'client' }).js.code,
        }));
      } }],
    });
    assert.ok(bundle.metafile.inputs['dashboard.js']);
    for (const name of packages) assert.ok(Object.keys(bundle.metafile.inputs).some(k => k.startsWith('node_modules/@viewstem/' + name + '/dist/')));
    assert.ok(!Object.keys(bundle.metafile.inputs).some(k => k.startsWith('../')));
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 300)); });
    await page.setContent('<main data-viewstem-ui></main>');
    for (const file of bundle.outputFiles) {
      if (file.path.endsWith('.css')) await page.addStyleTag({ content: file.text });
      else await page.addScriptTag({ content: file.text });
    }
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.runChecks());
    assert.deepEqual(errors, []);
  });
}

test('portal batches keep snapshot order, last updates and committed removals', async () => {
  const { PortalStore } = await import('../dist/portal-store.js');
  const store = new PortalStore();
  let notifications = 0, removed = 0;
  const unsubscribe = store.subscribe(() => notifications++);
  const charts = Array.from({ length: 100 }, (_, id) => ({
    alive: true, version: 1, node: { id }, pending: false, host: { remove() { removed++; } },
  }));
  for (const chart of charts) store.publish(chart);
  const first = charts[0];
  first.version++;
  store.publish(first);
  assert.equal(store.snapshot().length, 0);
  await Promise.resolve();
  const batch = store.snapshot();
  assert.equal(notifications, 1);
  assert.deepEqual(batch.map(entry => entry.instance), charts);
  assert.equal(batch[0].version, 2);
  first.version++;
  store.publish(first);
  assert.equal(store.snapshot(), batch);
  await Promise.resolve();
  assert.equal(notifications, 2);
  assert.equal(batch[0].version, 2);
  assert.equal(store.snapshot()[0].version, 3);
  assert.equal(store.snapshot()[1], batch[1]);
  const done = Promise.all(charts.map(chart => store.remove(chart)));
  await Promise.resolve();
  assert.equal(notifications, 3);
  store.committed(batch);
  assert.equal(removed, 0);
  assert.ok(store.snapshot().every(entry => entry.retiring));
  store.committed(store.snapshot());
  await done;
  assert.equal(removed, charts.length);
  assert.equal(store.snapshot().length, 0);
  assert.equal(notifications, 4);
  unsubscribe();
});
