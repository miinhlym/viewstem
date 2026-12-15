---
title: "Connect HTTP and code Actions"
description: "Inject an HTTP executor and expose an application function as a typed Action."
sidebar:
  order: 3
---

Inject an HTTP executor and expose an application function as a typed Action.

## Run a deterministic example

This Node example uses a local mock transport, so it performs no network requests. Save it as `http-action.mjs` in a project with Core installed and run it with Node.

```js title="http-action.mjs"
import { createRegistry, createRuntime, defineCodeAction, defineResourceSet } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const registry = createRegistry();
registry.registerResourceSet(defineResourceSet({
  id: 'projection', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'projection-example', implementation: {},
  }],
}));
const label = defineCodeAction({
  definition: {
    kind: 'Action', id: 'label',
    spec: {
      ports: { name: { kind: 'Value', schema: { type: 'string' }, required: true } },
      output: { schema: { type: 'string' } },
    },
  },
});
registry.registerAction(label.implement(({ inputs }) => `Hello, ${inputs.name}`));
const execute = createHttpExecutor({
  authorize: ({ destination }) => new URL(destination).origin === 'https://api.example.test',
  transport: async () => new Response(JSON.stringify({ title: 'Project' }), {
    headers: { 'content-type': 'application/json' },
  }),
});
const runtime = createRuntime({ registry, requestExecutor: execute });
const view = await runtime.createView({
  queries: { project: { query: {
    sources: { main: {
      datasource: { kind: 'Http', baseUrl: 'https://api.example.test' },
      request: { method: 'GET', path: '/projects/1' },
    } },
    transform: { input: { '@path': '/sources/main/title' } },
  } } },
  render: { id: 'empty', componentRef: 'Empty' },
});
const report = await view.whenSettled(view.initial);
console.log(report.queryErrors.length); // 0
console.log(view.getQuery('project').getSnapshot().data); // Project
console.log(await view.invokeAction({ actionRef: 'label', inputs: { name: 'Viewstem' } }));
// Hello, Viewstem
await runtime.dispose();
```

The Query transforms the response body into `Project`. The code Action receives prepared inputs and returns a schema-checked string. The Action entry pairs its declared contract with a host function. The projection-only Component supplies a binding during View preparation.

## Connect a real transport

Omit `transport` to use `fetch`. For authenticated requests, run secret resolution on a trusted server and supply an explicit destination `authorize` callback. A browser can forward a serialized `HttpExecutionPlan` to that server through `requestExecutor(plan, { signal })`; validate the plan and the actual caller on the server. `caller` is host context, not a value that an untrusted browser should be allowed to assert.

## Limit inputs sent to a remote executor

A direct HTTP source includes the display title (`caption`) in the execution plan even when the request uses only `color`. To keep the title local, move the request into a nested Query that declares only the `color` port. Add the title in the parent transform.

| Source | Plan `inputs` | Final request path |
|---|---|---|
| Direct HTTP | `{"color":"red","caption":"Featured"}` | `/products?color=red` |
| Nested Query | `{"color":"red"}` | `/products?color=red` |

Save this as `query-plan-inputs.mjs` and run it with Node. The example serializes each plan to JSON and reads it back locally, first for the direct source and then for the nested Query. It prints the inputs, mock transport URL and View result for each case. No data leaves the process.

```js title="query-plan-inputs.mjs"
import { createRegistry, createRuntime, defineResourceSet } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const text = { kind: 'Value', schema: { type: 'string' }, required: true };
const products = {
  datasourceRef: 'catalog',
  request: {
    method: 'GET', path: '/products',
    params: { color: { '@path': '/ports/color' } },
  },
};
const registry = createRegistry([
  { kind: 'Datasource', id: 'catalog',
    spec: { kind: 'Http', baseUrl: 'https://api.example.test' } },
  { kind: 'Query', id: 'productsByColor', spec: {
    ports: { color: text },
    sources: { main: products },
    transform: { input: { '@path': '/sources/main' } },
  } },
]);
registry.registerResourceSet(defineResourceSet({
  id: 'preview', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'preview', implementation: {},
  }],
}));

const execute = createHttpExecutor({
  authorize: ({ destination }) => new URL(destination).origin === 'https://api.example.test',
  transport(url) {
    console.log(String(url));
    return Response.json(['shirt']);
  },
});
const runtime = createRuntime({
  registry,
  requestExecutor(plan, context) {
    const copy = JSON.parse(JSON.stringify(plan));
    console.log(JSON.stringify(copy.inputs));
    return execute(copy, context);
  },
});

const nested = {
  queryRef: 'productsByColor',
  inputs: { color: { '@path': '/ports/color' } },
};
for (const source of [products, nested]) {
  const query = {
    ports: { color: text, caption: text },
    sources: { products: source },
    transform: { input: {
      title: { '@path': '/ports/caption' },
      items: { '@path': '/sources/products' },
    } },
  };
  const view = await runtime.createView({
    queries: { list: { query, inputs: { color: 'red', caption: 'Featured' } } },
    render: { id: 'empty', componentRef: 'Empty' },
  });
  const report = await view.whenSettled(view.initial);
  if (report.queryErrors.length) throw report.queryErrors[0].error;
  console.log(JSON.stringify(view.getQuery('list').getSnapshot().data));
}
await runtime.dispose();
```

Both Views return `{"title":"Featured","items":["shirt"]}`. The executor also receives any defaults applied to the nested Query’s ports. Supply any ports its Datasource defaults and Login request read.

Other HTTP sources connected directly to the parent still receive `caption`. Check every source you forward and validate the plan and the caller’s permissions on the server.

## Handle cancellation and errors

Use the Action handler's `signal` for cancellable work. `context.invokeAction()` creates a child call with the parent's cancellation and recursion context. A separate `view.invokeAction({ ... })` is an independent call owned by that View. Cancellation prevents later State writes and Query refreshes but does not undo external effects already completed.

Inspect `report.queryErrors` for initial Query failures; catch the promise returned by `invokeAction` for Action failures. An invalid result schema fails with `TYPE_MISMATCH`; a denied destination fails with `EXECUTION_BLOCKED`.

See [Registry code Actions](../../registry/#code-actions), [Runtime](../../runtime/) and [HTTP](../../http/).
