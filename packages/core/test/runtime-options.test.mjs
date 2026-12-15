import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime } from '@viewstem/core';
import { verifyCreation } from './fixtures/runtime-options.mjs';

test('Core applies every Runtime option across property forms', async () => {
  const count = await verifyCreation(options => {
    const runtime = createRuntime(options);
    return { runtime, dispose: () => runtime.dispose() };
  });
  assert.equal(count, 42);
});
