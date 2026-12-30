import { mkdir,mkdtemp,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../../../',import.meta.url)),pkg=fileURLToPath(new URL('../',import.meta.url));
const directory=await mkdtemp(join(tmpdir(),'viewstem-package-consumer-'));
const execute=(command,args,cwd=directory)=>execFileSync(command,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});

function verifyAuthoringRun({ example: result, execution }, version) {
  const valueCalls = ['concat', 'formatString'];
  const headers = {
    whole: ['/ports/headerMap'], values: ['/ports/label', '/secrets/key'], valueCalls,
  };
  const params = {
    whole: ['/ports/headerMap', '/ports/paramMap'], values: ['/ports/label', '/ports/limit', '/secrets/key'], valueCalls,
  };
  const withAuth = field => ({ ...field, whole: [...field.whole, '/auth'], values: [...field.values, '/auth/token'] });
  assert.deepEqual(result.paths, {
    topLevel: ['/ports/outerLabel', '/ports/a~01b', '/sources/outerItems', '/sources/nested'],
    inline: ['/ports/text', '/ports/group~1label~0v', '/sources/innerItems'],
    login: { headers, params },
    queryWithAuth: { headers: withAuth(headers), params: withAuth(params) },
    queryWithoutAuth: { headers, params },
    loginAddress: ['/ports/label'],
    queryAddress: ['/ports/label', '/auth/token'],
  });
  assert.deepEqual(result.conditions, {
    topLevel: { paths: ['/ports/ready'], builtIn: [], host: ['isReady', 'isEnabled'] },
    stringArgument: { paths: [], builtIn: valueCalls, host: ['formatLabel'] },
  });
  const text = { paths: ['/ports/label', '/ports/a~01b', '/ports/a~1b', '/ports/group~1label~0v'],
    builtIn: valueCalls, host: ['formatLabel'],
  };
  const array = { paths: ['/ports/rows', '/ports/labels'], builtIn: [], host: ['makeRows', 'makeLabels'] };
  const inputs = { whole: { paths: ['/ports/bindings'], builtIn: [], host: ['makeInputs'] }, value: text };
  assert.deepEqual(result.collections, {
    joinRight: { paths: ['/ports/rows'], builtIn: [], host: ['makeRows'] },
    joinRow: { paths: ['/ports/row'], builtIn: [], host: [] },
    joinValue: text,
    concatArray: array, concatValue: text,
    repeatItems: array, repeatValue: text, repeatKey: text,
    queryInputs: inputs, renderInputs: inputs,
  });
  const empty = { paths: [], builtIn: [], host: [] };
  for (const [name, status] of [['functionExcluded', 'notSelected'], ['functionUnregistered', 'notRegistered']]) {
    assert.deepEqual(result.partial[name], {
      readyStatus: status, buttonStatus: 'available', paths: result.paths, collections: result.collections,
      conditions: { topLevel: { paths: ['/ports/ready'], builtIn: [], host: ['isEnabled'] }, stringArgument: empty },
    }, name);
  }
  for (const [name, status] of [['componentExcluded', 'notSelected'], ['componentUnregistered', 'notRegistered'],
    ['textPortAbsent', 'available']]) {
    assert.deepEqual(result.partial[name], {
      readyStatus: 'available', buttonStatus: status, paths: result.paths, conditions: result.conditions,
      collections: { ...result.collections, renderInputs: { whole: empty, value: empty } },
    }, name);
  }
  assert.deepEqual(result.partial.sourceSchemasAbsent, {
    readyStatus: 'available', buttonStatus: 'available', paths: result.paths, conditions: result.conditions,
    collections: result.collections,
  });
  assert.deepEqual(result.before.components.map(({id}) => id), ['app.Button', 'app.Chart']);
  assert.equal(result.before.components[0].ports.text.schema.type, 'string');
  assert.equal(result.before.components[0].events.click.schema.type, 'string');
  assert.equal(result.before.celFunctions.host[0].inputs[0].type, 'string');
  assert.equal(result.otherHost.components[0].ports.text.schema.type, 'number');
  assert.equal(result.otherHost.components[0].events.click.schema.type, 'number');
  assert.equal(result.otherHost.celFunctions.host[0].inputs[0].type, 'number');
  assert.equal(result.before.components[1].status, 'notRegistered');
  assert.equal(result.after.components[1].status, 'available');
  assert.ok(Object.values(result.calls).every(count => count === 0));
  assert.equal(result.before.coreVersion, version);
  assert.equal(result.frozen, true);
  assert.deepEqual(execution, { http: 43, conditions: 6, collections: { query: 30, view: 27 },
    inputContracts: { query: 21, view: 21 },
  });
}

async function verifyBrowserAuthoringExample(version) {
  const { build } = await import('esbuild');
  const { chromium } = await import('playwright');
  const bundle = await build({
    absWorkingDir: directory, bundle: true,
    stdin: { contents: `
      import { authoringExample } from './authoring.mjs';
      import { runAuthoringChecks } from './fixtures/authoring-execution.mjs';
      export const run = () => runAuthoringChecks(authoringExample);
    `, resolveDir: directory },
    platform: 'browser', format: 'iife', globalName: 'InstalledAuthoring', write: false,
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    verifyAuthoringRun(await page.evaluate(() => InstalledAuthoring.run()), version);
    assert.deepEqual(pageErrors, []);
    return browser.version();
  } finally {
    await browser.close();
  }
}

try {
 const [packed]=JSON.parse(execute('npm',['pack',pkg,'--pack-destination',directory,'--ignore-scripts','--json'],root));
 const paths=packed.files.map(file=>file.path),chunks=paths.filter(path=>path.startsWith('dist/chunks/'));
 assert.ok(chunks.length>0);assert.ok(chunks.every(path=>/^dist\/chunks\/chunk-[A-Z0-9]+\.js(?:\.map)?$/.test(path)));
 for(const path of chunks.filter(path=>path.endsWith('.js')))assert.ok(chunks.includes(`${path}.map`));
 assert.deepEqual(paths.filter(path=>!chunks.includes(path)).sort(),['LICENSE','README.md','README.ko.md','package.json',...['cel-support.json','cel.d.ts','cel.js','cel.js.map','http.d.ts','http.js','http.js.map','index.d.ts','index.js','index.js.map','renderer.d.ts','renderer.js','renderer.js.map','THIRD-PARTY-NOTICES.txt'].map(name=>`dist/${name}`)].sort());
 await writeFile(join(directory,'package.json'),JSON.stringify({private:true,type:'module'}));
 execute('npm',['install',join(directory,packed.filename),'--ignore-scripts','--no-audit','--no-fund']);
 const installed=join(directory,'node_modules/@viewstem/core');
 for(const [file,locale] of [['README.md',''],['README.ko.md','ko/']]){
  const readme=await readFile(join(installed,file),'utf8');
  assert.ok(readme.includes(`](https://viewstem.miinhlym.workers.dev/${locale}docs/react/)`),file);
 }
 assert.equal(JSON.parse(await readFile(join(installed,'package.json'),'utf8')).license,'MIT');
 assert.equal(await readFile(join(installed,'LICENSE'),'utf8'),await readFile(join(root,'LICENSE'),'utf8'));
 assert.ok((await readFile(join(installed,'dist/THIRD-PARTY-NOTICES.txt'),'utf8')).includes(await readFile(join(pkg,'vendor/cel-js/LICENSE'),'utf8')));
 await writeFile(join(directory,'consumer.mjs'),`import assert from 'node:assert/strict';
import {createRegistry,createRuntime,createStateStore,defineResourceSet} from '@viewstem/core';
import {createHttpExecutor} from '@viewstem/core/http';
import {compileCel} from '@viewstem/core/cel';
import support from '@viewstem/core/cel-support.json' with {type:'json'};
const registry=createRegistry();
registry.registerResourceSet(defineResourceSet({id:'answers',version:'1',components:[{contract:{kind:'Component',id:'Leaf',spec:{}},connectorId:'test',implementation:{}}],actions:[{
  definition:{kind:'Action',id:'answer',spec:{output:{schema:{type:'boolean'}}}},implementation:()=>false,
}]}));
const runtime=createRuntime({registry}),view=await runtime.createView({render:{id:'leaf',componentRef:'Leaf'}});await view.whenSettled(view.initial);
assert.equal(await view.invokeAction({actionRef:'answer'}),false);
assert.equal(compileCel('x+1',{inputs:{x:{type:'integer'}}})({x:2}),3);
const store=createStateStore(),scope=store.createScope(),cell=scope.registerState('n',{schema:{type:'integer'},initial:1});assert.equal(store.transaction(()=>{cell.write(2);return cell.read();}),2);
assert.equal(typeof createHttpExecutor(),'function');assert.ok(support);store.dispose();runtime.dispose();console.log('isolated package runtime passed');
`);
 execute(process.execPath,['consumer.mjs']);
 await mkdir(join(directory,'fixtures'));
 await writeFile(join(directory,'fixtures/components.mjs'),await readFile(join(pkg,'test/fixtures/components.mjs')));
 const example = join(directory, 'authoring.mjs');
 await writeFile(example, await readFile(join(pkg, 'examples/authoring.mjs')));
 const probe = join(directory, 'fixtures/authoring-execution.mjs');
 await writeFile(probe, await readFile(join(pkg, 'test/fixtures/authoring-execution.mjs')));
 const { authoringExample } = await import(pathToFileURL(example).href);
 const { runAuthoringChecks } = await import(pathToFileURL(probe).href);
 const authoring = await runAuthoringChecks(authoringExample);
 verifyAuthoringRun(authoring, packed.version);
 const authoringExecution = authoring.execution;
 const authoringChromium = process.argv.includes('--browser') ? await verifyBrowserAuthoringExample(packed.version) : null;
 // Run the package-boundary suite from the isolated installation as well: it
 // must resolve only shipped exports, never workspace source or an alias.
 await writeFile(join(directory,'public-api.test.mjs'),await readFile(join(pkg,'test/public-api.test.mjs')));
 await writeFile(join(directory,'owned-lifetime.test.mjs'),await readFile(join(pkg,'test/owned-lifetime.test.mjs')));
 await writeFile(join(directory,'renderer-diagnostics.test.mjs'),await readFile(join(pkg,'test/renderer-diagnostics.test.mjs')));
 await writeFile(join(directory,'renderer-lifecycle.test.mjs'),await readFile(join(pkg,'test/renderer-lifecycle.test.mjs')));
 await writeFile(join(directory,'runtime-http.test.mjs'),await readFile(join(pkg,'test/runtime-http.test.mjs')));
 const boundaryTests = execute(process.execPath,['--test','--test-reporter=tap','public-api.test.mjs','owned-lifetime.test.mjs','renderer-diagnostics.test.mjs','renderer-lifecycle.test.mjs','runtime-http.test.mjs']);
 const publicBoundaryTests = Number(/^# tests (\d+)$/m.exec(boundaryTests)?.[1]);
 assert.ok(publicBoundaryTests > 0);
 await writeFile(join(directory,'public-api.ts'),await readFile(join(pkg,'test/types/public-api.ts')));
 await writeFile(join(directory,'code-action-authoring.ts'),await readFile(join(pkg,'test/types/code-action-authoring.ts')));
 await writeFile(join(directory,'code-action-ports.ts'),await readFile(join(pkg,'test/types/code-action-ports.ts')));
 await writeFile(join(directory,'server-http.ts'),await readFile(join(pkg,'test/types/server-http.ts')));
 await writeFile(join(directory,'consumer.ts'),`import {createRegistry,createRuntime,createStateStore,getAuthoringRules,getAuthoringContracts,type View} from '@viewstem/core';
import {createHttpExecutor} from '@viewstem/core/http';
import {compileCel} from '@viewstem/core/cel';
const registry=createRegistry();const store=createStateStore();
const cell=store.createScope().registerState('n',{schema:{type:'integer'} as const,initial:1});cell.write(2);
const answer:number=store.transaction(()=>42);
declare const view:View;const node=view.getSnapshot().roots[0];if(node)await view.emit(node,'click',{});
// @ts-expect-error schema-inferred integer rejects strings
cell.write('wrong');
const runtime=createRuntime({registry,stateStore:store,requestExecutor:createHttpExecutor()});runtime.dispose();
const rules = getAuthoringRules('Query');
// @ts-expect-error the resource kind is checked
getAuthoringRules('Widget');
// @ts-expect-error static rules are readonly
rules.expressionRules.push({ syntax: 'cel', schemaPointer: '/example' });
const contracts = getAuthoringContracts(registry, { components: ['Button'], celFunctions: ['formatLabel'] });
// @ts-expect-error the host selection requires names
getAuthoringContracts(registry, { celFunctions: [7] });
for (const entry of contracts.components) {
  if (entry.status !== 'available') continue;
  const port = entry.ports.text;
  if (port?.kind !== 'Value' || typeof port.schema !== 'object') continue;
  // @ts-expect-error nested schema fields are readonly
  port.schema.type = 'number';
}
`);
 const compiler = [join(root,'node_modules/typescript/bin/tsc'),'--strict','--noUncheckedIndexedAccess','--target','ES2022','--module','NodeNext','--moduleResolution','NodeNext','--lib','ES2022,DOM','--typeRoots',join(directory,'node_modules/@types')];
 const typecheck = [...compiler,'--noEmit','consumer.ts','public-api.ts','code-action-ports.ts','server-http.ts'];
 execute(process.execPath,[...typecheck,'--exactOptionalPropertyTypes']);
 execute(process.execPath,typecheck);
 // Downstream authors publish declarations for both contracts and implemented entries.
 execute(process.execPath,[...compiler,'--exactOptionalPropertyTypes','--declaration','--emitDeclarationOnly','--outDir','action-exports','code-action-authoring.ts']);
 await writeFile(join(directory,'action-exports/public-api.ts'),await readFile(join(directory,'public-api.ts')));
 execute(process.execPath,[...compiler,'--exactOptionalPropertyTypes','--noEmit','action-exports/public-api.ts']);
 console.log(JSON.stringify({nodeVersion:process.version,package:packed.name,version:packed.version,files:packed.files.map(file=>file.path),integrity:packed.integrity,bytes:packed.size,unpackedBytes:packed.unpackedSize,license:'MIT; installed text and vendored CEL notice verified',runtime:'passed',publicBoundaryTests,types:'passed',actionDeclarations:'emitted and consumed',authoringExample:'passed',authoringExecution,authoringChromium},null,2));
}finally{await rm(directory,{recursive:true,force:true});}
