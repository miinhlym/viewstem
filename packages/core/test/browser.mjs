import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const bundle=await build({entryPoints:[new URL('./browser-fixture.mjs',import.meta.url).pathname],bundle:true,platform:'browser',format:'iife',globalName:'Fixture',write:false});
import { sendOpenGzip } from './fixtures/gzip-response.mjs';
const gzipClosed = Promise.withResolvers();
const requests=[];
const server=createServer((req,res)=>{const url=new URL(req.url,'http://localhost');
 if (url.pathname === '/gzip') {
   res.once('close', gzipClosed.resolve);
   return sendOpenGzip(res);
 }
 if(url.pathname==='/api'){requests.push(url.searchParams.get('n'));res.setHeader('content-type','application/json');res.end(JSON.stringify({label:`result:${url.searchParams.get('n')}`}));}else if(url.pathname==='/bundle.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);}else{res.setHeader('content-type','text/html');res.end('<!doctype html><meta charset="utf-8"><title>Viewstem core adapter verification</title><label>Count <input id="count" type="number"></label><output id="double"></output><p id="result"></p><button id="confirm">Confirm</button><script src="/bundle.js"></script>');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true}),page=await browser.newPage(),pageErrors=[];page.on('pageerror',error=>pageErrors.push(error.message));
const checks=[];const check=async(name,fn)=>{await fn();checks.push(name);};
try{
 await page.goto(`${origin}/screen?external=%2f%2F&empty=&p.count=3#section`);
 await page.evaluate(async()=>{window.fixture=await Fixture.startBrowserFixture();await fixture.initialComplete;});
 await check('URL restore precedes actual first HTTP request and Derived CEL',async()=>{assert.deepEqual(requests,['3']);assert.equal(await page.locator('#count').inputValue(),'3');assert.equal(await page.locator('#double').textContent(),'6');assert.equal(await page.locator('#result').textContent(),'result:3');});
 await page.locator('#count').fill('4');await page.waitForFunction(()=>document.querySelector('#result').textContent==='result:4');
 await check('native input event → Action → shared StateStore → UI/HTTP',async()=>{assert.equal(await page.evaluate(()=>fixture.view.getState('count').read()),4);assert.equal(await page.locator('#double').textContent(),'8');assert.equal(await page.evaluate(()=>fixture.calls),1);});
 await check('History push owns exact key and preserves raw service bytes and hash',async()=>{assert.equal(new URL(page.url()).search,'?external=%2f%2F&empty=&p.count=4');assert.equal(new URL(page.url()).hash,'#section');assert.equal(await page.evaluate(()=>fixture.writes.length),1);});
 await page.goBack();await page.waitForFunction(()=>document.querySelector('#result').textContent==='result:3');
 await check('actual popstate restores baseline without pushing again',async()=>{assert.equal(await page.locator('#count').inputValue(),'3');assert.equal(await page.evaluate(()=>fixture.writes.length),1);});
 await page.locator('#confirm').click();await page.waitForFunction(()=>fixture.view.getSnapshot().actions.confirmed.status==='success');
 await check('native boolean false is observable success',async()=>assert.equal(await page.evaluate(()=>fixture.view.getSnapshot().actions.confirmed.data),false));
 await page.evaluate(()=>fixture.replace());await page.waitForFunction(()=>document.querySelector('#result').textContent==='result:7');
 await check('replacement removes old URL key, uses new initial, preserves service State',async()=>{assert.equal(new URL(page.url()).search,'?external=%2f%2F&empty=');assert.equal(await page.locator('#count').inputValue(),'7');assert.equal(await page.evaluate(()=>fixture.shared.read()),42);});
 await check('no runtime or browser errors',async()=>{assert.deepEqual(pageErrors,[]);assert.deepEqual(await page.evaluate(()=>window.errors),[]);});
 await check('limited decoding matches Chromium Fetch for split BOMs, UTF-8 and Login', async () => {
   assert.equal(await page.evaluate(() => Fixture.checkHttpDecoding()), 144);
 });
 await check('Fetch stops an open gzip response at the decoded byte limit', async () => {
   const code = await page.evaluate(async () => {
     const execute = Fixture.createHttpExecutor({ maxResponseBodyBytes: 100, requestTimeoutMs: 3000 });
     try {
       await execute({ version: 1, datasource: { kind: 'Http', baseUrl: location.origin },
         request: { method: 'GET', path: '/gzip' }, inputs: {} });
     } catch (error) { return error.code; }
   });
   assert.equal(code, 'LIMIT_EXCEEDED');
   let timer;
   try {
     await Promise.race([gzipClosed.promise, new Promise((_, reject) => {
       timer = setTimeout(() => reject(Error('gzip connection still open')), 5000);
     })]);
   } finally { clearTimeout(timer); }
 });
 await check('subscriber feedback yields a FIFO prefix, one diagnostic and independent browser recovery', async () => {
   let timer, result;
   try {
     // The timer runs in Node, so even an accidentally nonterminating browser
     // drain fails and reaches browser.close instead of hanging the suite.
     result = await Promise.race([page.evaluate(() => {
       const trips = [];
       const store = Fixture.createStateStore(), scope = store.createScope();
       const a = scope.registerState('a', { schema: { type: 'boolean' }, initial: false });
       const b = scope.registerState('b', { schema: { type: 'boolean' }, initial: false });
       for (let trip = 0; trip < 2; trip++) {
         let calls = 0, passive = 0;
         const stops = [store.subscribe(a.address, ({ changes }) => {
           if (!changes.length) return;
           if (++calls > 1500) throw Error('independent browser feedback cutoff');
           b.write(a.read());
         }), store.subscribe(b.address, ({ changes }) => {
           if (!changes.length) return;
           if (++calls > 1500) throw Error('independent browser feedback cutoff');
           a.write(!b.read());
         }), store.subscribe(null, ({ changes }) => { if (changes.length) passive++; })];
         a.write(true);
         trips.push({ calls, passive, values: [a.read(), b.read()], diagnostics: store.getDiagnostics() });
         stops.forEach(stop => stop()); a.write(false);
       }
       store.dispose();
       const queues = [];
       for (const shape of ['descendants', 'doubling', 'wide']) {
         const store = Fixture.createStateStore(), scope = store.createScope();
         const cell = scope.registerState('value', { schema: { type: 'integer' }, initial: 0 });
         let changes = 0, serial = 0;
         const seen = [];
         const write = () => cell.write(++serial);
         const stop = store.subscribe(cell.address, ({ changes: delta }) => {
           if (!delta.length) return;
           if (++changes > 30000) throw Error('independent browser queue cutoff');
           if (changes === 1) { for (let index = 0; index < (shape === 'wide' ? 10000 : 1); index++) write(); }
           else if (shape === 'doubling') { write(); write(); }
           else if (shape === 'wide') write();
           else if (changes === 2) for (let index = 0; index < 10001; index++) write();
         });
         store.subscribe(cell.address, ({ changes }) => { if (changes.length) seen.push(cell.read()); });
         cell.write(-1);
         queues.push({ shape, changes, fifo: seen.every((value, index) => value === (index ? index : -1)), diagnostics: store.getDiagnostics() });
         stop(); cell.write(0); queues.at(-1).recovered = cell.read(); store.dispose();
       }
       return { trips, queues };
     }), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('browser feedback deadline exceeded')), 10000); })]);
   } finally { clearTimeout(timer); }
   for (const [index, trip] of result.trips.entries()) {
     assert.equal(trip.calls, 513); assert.equal(trip.passive, 513); assert.deepEqual(trip.values, [true, false]);
     assert.equal(trip.diagnostics.length, index + 1); assert.equal(trip.diagnostics[index].code, 'LIMIT_EXCEEDED');
     const location = JSON.parse(trip.diagnostics[index].location);
     assert.equal(location.reason, 'rounds'); assert.equal(location.round, 513); assert.equal(location.state.name, 'a');
   }
   for (const queue of result.queues) {
     assert.equal(queue.changes, queue.shape === 'wide' ? 20001 : 10002); assert.equal(queue.fifo, true);
     assert.equal(queue.recovered, 0); assert.equal(queue.diagnostics.length, 1); assert.equal(queue.diagnostics[0].code, 'LIMIT_EXCEEDED');
     assert.equal(JSON.parse(queue.diagnostics[0].location).reason, 'work');
   }
 });
 await page.evaluate(()=>fixture.dispose());
 console.log(JSON.stringify({nodeVersion:process.version,chromium:browser.version(),checks,passed:checks.length,pageErrors,requests},null,2));
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
