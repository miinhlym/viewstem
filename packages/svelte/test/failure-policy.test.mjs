import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { chromium } from 'playwright';

test('Svelte failures preserve the adapter pending and input-error UI without opting into retention', { timeout: 20_000 }, async t => {
  const bundle = await build({
    stdin: { resolveDir: fileURLToPath(new URL('.', import.meta.url)), contents: `
      import { createRuntime, defineResourceSet } from '@viewstem/core';
      import { createRenderer, svelteComponent } from '@viewstem/svelte';
      import FailureStatus from './fixtures/FailureStatus.svelte';
      const outcome = promise => promise.then(() => 'success', error => error.code);
      globalThis.failurePolicy = async mode => {
        const runtime = createRuntime(), errors = [];
        const text = { kind: 'Value', required: true, schema: { type: 'string' } };
        runtime.registry.registerResourceSet(defineResourceSet({ id: 'failure', version: '1', components: [
          svelteComponent({ kind: 'Component', id: 'Chart', spec: { ports: { value: text } } }, FailureStatus),
        ] }));
        const renderer = createRenderer({ runtime });
        const target = document.querySelector('main');
        const mounted = renderer.mount({ target, inputs: { value: 'A' }, onError: error => errors.push(error.error.code), source: {
          ports: { value: { kind: 'Value', schema: true } },
          render: { id: 'chart', componentRef: 'Chart', inputs: { value: { '@path': '/ports/value' } } },
        } });
        const view = await mounted.ready;
        const initial = await outcome(mounted.whenRendered());
        await view.setInputs(mode === 'pending' ? {} : { value: 42 });
        const unready = await outcome(mounted.whenRendered());
        const status = target.querySelector('output')?.dataset.failureStatus;
        await view.setInputs({ value: 'A' });
        const same = await outcome(mounted.whenRendered());
        await view.setInputs({ value: 'B' });
        const recovered = await outcome(mounted.whenRendered());
        const result = { initial, unready, status, same, recovered, shown: target.querySelector('output')?.textContent, errors };
        await mounted.unmount(); await renderer.dispose(); await runtime.dispose();
        return result;
      };` },
    bundle: true, write: false, platform: 'browser', format: 'iife', conditions: ['svelte', 'browser'],
    plugins: [{ name: 'svelte-failure-consumer', setup(builder) {
      builder.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
        contents: compile(await readFile(path, 'utf8'), { filename: path, generate: 'client', css: 'injected' }).js.code,
      }));
    } }],
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const mode of ['pending', 'error']) {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.setContent('<main></main>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    assert.deepEqual(await page.evaluate(mode => globalThis.failurePolicy(mode), mode), {
      initial: 'INTERNAL_ERROR', unready: 'success', status: mode, same: 'INTERNAL_ERROR', recovered: 'success', shown: 'B',
      errors: mode === 'pending' ? ['INTERNAL_ERROR', 'INTERNAL_ERROR'] : ['INTERNAL_ERROR', 'TYPE_MISMATCH', 'INTERNAL_ERROR'],
    });
    assert.deepEqual(pageErrors, []);
    await page.close();
  }
});
