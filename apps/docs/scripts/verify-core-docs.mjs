import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventory } from './core-docs-inventory.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const content = path.join(root, 'apps/docs/src/content/docs');
const publicBindings = inventory();
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const expected = {
  'room-executor.mjs': [''],
  'run-view.mjs': ['Hello','Updated'],
  'settings-registry-preview.mjs': [JSON.stringify({
    previewCalls: 1, productionCalls: 0, saved: [{ account: 'demo-account', revision: 'revised' }],
  })],
  'state-url.mjs': ['', 'archived', 'true'],
  'http-action.mjs': ['0','Project','Hello, Viewstem'],
  'query-plan-inputs.mjs': [
    '{"color":"red","caption":"Featured"}',
    'https://api.example.test/products?color=red',
    '{"title":"Featured","items":["shirt"]}',
    '{"color":"red"}',
    'https://api.example.test/products?color=red',
    '{"title":"Featured","items":["shirt"]}',
  ],
  'merge-url.mjs': ['https://example.test/?campaign=a%20b&filter=active#list'],
  'catalog-lookup.mjs': [
    'GET /data/catalog/products?color=red 200',
    '[{"name":"Shirt"}]',
    'GET /data/catalog/products?color=red 403',
    'HTTP_ERROR',
    'GET /data/catalog/products?color=green 403',
    'HTTP_ERROR',
    'Upstream calls: 1',
  ],
  'bounded-lookup.mjs': [''],
  'server-executor.mjs': ['[{"name":"Keyboard"}]'],
  'http-executor.mjs': ['{ ok: true }'],
  'cel-evaluation.mjs': ['3','5'],
  'grid-layout.mjs': ['{ rowSpan: 1, columnSpan: 6, row: 1, column: 7 }'],
};
function settingsRegistryPreviewExample(code) {
  const fixture = new URL('./settings-registry-preview-fixture.mjs', import.meta.url).href;
  return `
import { createSettingsRegistryPreviewFixture } from ${JSON.stringify(fixture)};
const {
  appRegistry, selectedAccount, previewStorage, previewSaveSettings, result,
  editedSettingsView, revisedSettingsView,
} = createSettingsRegistryPreviewFixture();
${code}
console.log(JSON.stringify(result));
`;
}

function verifyQueuedCaller(code, target, file) {
  // Reuse the published lookup and policies. Replace only the demo driver and
  // wrap the executor to hold the first request while the second waits.
  const start = code.indexOf('const session =');
  assert.ok(start > 0, file);
  const setup = code.slice(0, start).replace('createServerExecutor(', 'createQueuedExecutor(');
  assert.notEqual(setup, code.slice(0, start), file);
  fs.writeFileSync(target, `
    import assert from 'node:assert/strict';
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const approvals = [];
    let sends = 0;
    function createQueuedExecutor(options) {
      const authorize = options.authorize;
      options.authorize = context => {
        const { tenant, roles } = context.caller;
        approvals.push([tenant, [...roles]]);
        return authorize(context);
      };
      const transport = options.http.transport;
      options.http.transport = async (...args) => {
        sends++;
        started.resolve();
        await release.promise;
        return transport(...args);
      };
      return createServerExecutor({ ...options, concurrency: { maxActive: 1, maxQueued: 1 } });
    }
    ${setup}
    const session = { tenant: 'A', roles: ['catalog:read'] };
    const first = lookupProducts(session, 'red');
    await started.promise;
    session.tenant = 'B';
    session.roles.length = 0;
    const queued = lookupProducts(session, 'red');
    session.roles.push('catalog:read');
    assert.deepEqual(approvals, [['A', ['catalog:read']]]);
    release.resolve();
    await assert.rejects(queued, { code: 'EXECUTION_BLOCKED' }, ${JSON.stringify(file)});
    assert.deepEqual(approvals, [['A', ['catalog:read']], ['B', []]]);
    assert.equal(JSON.stringify(await first), '[{"name":"Keyboard"}]');
    assert.equal(sends, 1);
  `);
  execFileSync(process.execPath, [target], { timeout: 15000 });
}

const temp = fs.mkdtempSync(path.join(root, 'node_modules/.viewstem-docs-'));
const runs=[];
try {
  for (const locale of ['docs','ko/docs']) {
    const names=[];
    for (const file of walk(path.join(content, locale, 'core'))) {
      const markdown=fs.readFileSync(file,'utf8');
      for (const [,name,code] of markdown.matchAll(/```js title="([^"]+\.mjs)"\n([\s\S]*?)\n```/g)) {
        assert.ok(expected[name], `Add assertions for ${name}`);
        if (name === 'room-executor.mjs') {
          const source = path.join(root, 'apps/docs/src/examples', name);
          assert.equal(code, fs.readFileSync(source, 'utf8').trimEnd(), file);
        }
        const target = path.join(temp, name);
        const executable = name === 'settings-registry-preview.mjs' ? settingsRegistryPreviewExample(code) : code;
        fs.writeFileSync(target, executable);
        const output=execFileSync(process.execPath,[target],{encoding:'utf8',timeout:15000});
        assert.deepEqual(output.trimEnd().split('\n'),expected[name],file);
        if (name === 'server-executor.mjs') verifyQueuedCaller(code, target, file);
        names.push(name);runs.push({file:path.relative(root,file),example:name,output:output.trimEnd()});
      }
    }
    assert.deepEqual(names.sort(),Object.keys(expected).sort(),`${locale}: example coverage`);
  }
  if(!process.argv.includes('--examples-only')) {
    for (const locale of ['', 'ko/']) {
      const typeIndex = fs.readFileSync(path.join(content, locale, 'docs/core/types.md'), 'utf8');
      const indexedNames = new Set([...typeIndex.matchAll(/^\| <a id="[^"]+"><\/a>\x60(\w+)(?=[<\x60])/gm)].map(match => match[1]));
      for (const item of publicBindings) {
        const route = locale + item.route.slice(1);
        const file = path.join(content, route.replace(/\/$/, '.md'));
        assert.ok(fs.existsSync(file) || fs.existsSync(path.join(content, route, 'index.md')), `Missing reference for ${item.name}: ${route}`);
        assert.ok(indexedNames.has(item.name), `Missing export in ${locale}docs/core/types: ${item.name}`);
      }
    }
  }
  console.log(JSON.stringify({examples:runs.length,publicBindings:publicBindings.length,runs},null,2));
} finally { fs.rmSync(temp,{recursive:true,force:true}); }
