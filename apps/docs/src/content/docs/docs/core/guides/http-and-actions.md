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

The default transport is `fetch`. If your host forwards plans through `requestExecutor(plan, { signal })`, validate the plan and the authenticated caller's permissions on the server. To allow only server-owned connections, publish a GET endpoint as shown below. The browser then sends no execution plan.

## Publish a product lookup

The user chooses a color. The server controls the upstream address, allowed colors and visible product details. Each Registry resolves the same ID, `catalog`, to a different address.

1. The browser Query sends `GET /data/catalog/products?color=red` to the host.
2. The host derives the caller from an authenticated session, validates the request and passes the lookup and caller context separately to the function returned by [`createServerExecutor`](../../http/#createserverexecutoroptions).
3. The server checks access and the destination before calling the private API. The selector returns only product names for the caller's tenant.

Save this as `catalog-lookup.mjs` and run it with Node. It simulates both transports and authenticated sessions in one file. In production, keep the server code and private Registry out of the browser bundle.

```js title="catalog-lookup.mjs"
import { createRegistry, createRuntime, defineResourceSet } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

// Server
let upstreamCalls = 0;
const execute = createServerExecutor({
  registry: createRegistry([{
    kind: 'Datasource', id: 'catalog',
    spec: { kind: 'Http', baseUrl: 'https://catalog.example.test' },
  }]),
  datasources: {
    catalog: {
      '/products': {
        ports: {
          color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } },
        },
        select: (rows, { caller }) => rows
          .filter(row => row.tenant === caller.tenant)
          .map(({ name }) => ({ name })),
      },
    },
  },
  authorize: ({ caller }) => caller.canReadCatalog,
  requestTimeoutMs: 5000,
  http: {
    maxResponseBodyBytes: 1048576,
    authorize: ({ destination, method }) => method === 'GET'
      && new URL(destination).origin === 'https://catalog.example.test',
    transport(url) {
      upstreamCalls++;
      const rows = [
        { tenant: 'A', color: 'red', name: 'Shirt', cost: 10 },
        { tenant: 'B', color: 'red', name: 'Hat', cost: 5 },
      ];
      return Response.json(rows.filter(row => row.color === url.searchParams.get('color')));
    },
  },
});

async function handle(url, init, session) {
  const headers = { 'Cache-Control': 'private, no-store' };
  const match = /^\?color=([a-z]+)$/.exec(url.search);
  if (init.method !== 'GET' || init.body != null || url.pathname !== '/data/catalog/products' || !match) {
    return new Response(null, { status: 400, headers });
  }
  const caller = Object.freeze({ tenant: session.tenant, canReadCatalog: session.canReadCatalog });
  try {
    const result = await execute(
      { datasourceRef: 'catalog', path: '/products', params: { color: match[1] } },
      { caller, signal: init.signal },
    );
    return Response.json(result, { headers });
  } catch (error) {
    return new Response(null, { status: error.code === 'EXECUTION_BLOCKED' ? 403 : 502, headers });
  }
}

// Browser
const registry = createRegistry([{
  kind: 'Datasource', id: 'catalog',
  spec: { kind: 'Http', baseUrl: 'https://app.example.test/data/catalog' },
}]);
registry.registerResourceSet(defineResourceSet({
  id: 'preview', version: '1',
  components: [{
    contract: { kind: 'Component', id: 'Empty', spec: {} },
    connectorId: 'preview', implementation: {},
  }],
}));
const query = {
  ports: { color: { kind: 'Value', required: true, schema: { type: 'string' } } },
  sources: { products: {
    datasourceRef: 'catalog',
    request: { method: 'GET', path: '/products', params: { color: { '@path': '/ports/color' } } },
  } },
  transform: { input: { '@path': '/sources/products' } },
};

async function lookup(color, transport) {
  const runtime = createRuntime({ registry, http: {
    authorize: ({ destination, method }) => method === 'GET'
      && new URL(destination).origin === 'https://app.example.test',
    transport,
  } });
  try {
    const view = await runtime.createView({
      queries: { list: { query, inputs: { color } } },
      render: { id: 'empty', componentRef: 'Empty' },
    });
    const report = await view.whenSettled(view.initial);
    if (report.queryErrors.length) throw report.queryErrors[0].error;
    console.log(JSON.stringify(view.getQuery('list').getSnapshot().data));
  } finally {
    await runtime.dispose();
  }
}

// Simulate authenticated sessions on the host.
for (const [color, canReadCatalog] of [['red', true], ['red', false], ['green', true]]) {
  const session = { tenant: 'A', canReadCatalog };
  await lookup(color, async (url, init) => {
    const response = await handle(url, init, session);
    console.log(init.method, url.pathname + url.search, response.status);
    return response;
  }).catch(error => console.log(error.code));
}
console.log('Upstream calls:', upstreamCalls);
```

The first request returns `200` and `[{"name":"Shirt"}]`. The other tenant's product and the cost field stay private. The server rejects both the caller without access and the unsupported color (`green`) with `EXECUTION_BLOCKED`. The host maps this to `403`, which the browser Query reports as `HTTP_ERROR`. Only the first of the three requests reaches the private API.

In production, check the raw path and duplicate keys before URL normalization and bound the input size. Derive identity and permissions from the authenticated session. The default HTTP transport uses `credentials: 'omit'`. For cookie sessions, use `fetch(url, { ...init, credentials: 'same-origin' })` in the browser's `http.transport` only for the approved same-origin endpoint. Keep browser cookies out of upstream requests.

## Limit concurrent lookups

Call `createLookup({ transport, authorize })` once at server startup and share the returned function. This example assumes approved users can read all product names. Authenticate and parse HTTP requests at the host first. Reject malformed HTTP input with 400.

While one call runs, the next valid call fails without waiting. To keep route and input validity private, this service returns the same empty 403 response for unpublished routes, denial and saturation. Response times may still differ. Upstream failures return 502.

Before calling `lookup`, [copy the identity and permissions needed for this request](../../http/#keep-the-caller-stable-during-a-lookup) from the authenticated session. Pass that copy as `caller` and keep it unchanged until the lookup finishes.

```js title="bounded-lookup.mjs"
import { createRegistry } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

export function createLookup({ transport, authorize }) {
  const baseUrl = 'https://catalog.example.test';
  const execute = createServerExecutor({
    registry: createRegistry([
      { kind: 'Datasource', id: 'catalog', spec: { kind: 'Http', baseUrl } },
    ]),
    datasources: { catalog: {
      '/products': {
        select: rows => rows.map(({ name }) => {
          if (typeof name !== 'string') throw new Error();
          return { name };
        }),
      },
    } },
    concurrency: { maxActive: 1, maxQueued: 0 },
    requestTimeoutMs: 5000,
    authorize,
    http: {
      transport,
      authorize: ({ method, destination }) =>
        method === 'GET' && new URL(destination).origin === baseUrl,
      maxResponseBodyBytes: 65536,
    },
  });
  const headers = { 'Cache-Control': 'private, no-store' };
  return async function lookup(request, { caller, signal }) {
    try {
      const data = await execute(request, { caller, signal });
      return Response.json(data, { headers });
    } catch (error) {
      const hidden = error.code === 'EXECUTION_BLOCKED' || error.code === 'QUEUE_FULL';
      return new Response(null, { status: hidden ? 403 : 502, headers });
    }
  };
}
```

## Connect the room lookup

For the [room example](../../../../examples/server-lookup/), authenticate callers and execute only published GET requests as in the product example above. Publish `/rooms` with a `room` input limited to `reading` and `media`. Omit the staff note in the selector.

- On approval, return HTTP 200 with `{"room":"Reading room","free":8,"total":12}`.
- For a denied lookup such as the staff room, return HTTP 403 with an empty body. Use a separate status such as 502 for upstream failures.

The default HTTP executor reports both 403 and 502 as `HTTP_ERROR`. Save the following as `room-executor.mjs` and use it only for room lookups. The browser checks the response status so only a 403 becomes a denial. It validates successful responses before showing seats. The browser supplies the View fields `request`, `approved`, `denied` and `seats`.

```js title="room-executor.mjs"
import { createHttpExecutor } from '@viewstem/core/http';

/**
 * @param {(url: URL, signal?: AbortSignal | null) => Promise<Response>} send
 * @returns {import('@viewstem/core').RequestExecutor}
 */
export function createRoomExecutor(send) {
  return async (plan, context) => {
    if (plan.datasource.auth || plan.request.body !== undefined) {
      throw { code: 'EXECUTION_BLOCKED', message: 'Expected a room lookup' };
    }
    let request = '';
    let denied = false;
    const execute = createHttpExecutor({
      maxResponseBodyBytes: 4096,
      authorize: ({ method }) => method === 'GET',
      transport: async (input, init) => {
        const url = new URL(String(input));
        request = 'GET ' + url.pathname + url.search;
        const response = await send(url, init?.signal);
        denied = response.status === 403;
        if (!response.ok) void response.body?.cancel().catch(() => {});
        return response;
      },
    });

    try {
      const { status, body: seats } = await execute(plan, context);
      if (status !== 200 || !seats || typeof seats !== 'object' || Array.isArray(seats) ||
          Object.keys(seats).length !== 3 ||
          typeof seats.room !== 'string' || !seats.room.trim() ||
          !Number.isSafeInteger(seats.free) || !Number.isSafeInteger(seats.total) ||
          seats.free < 0 || seats.total < 1 || seats.free > seats.total) {
        throw { code: 'HTTP_ERROR', message: 'Invalid room response' };
      }
      return { status, headers: {}, body: { request, approved: true, denied: false, seats } };
    } catch (error) {
      if (!denied || error.code !== 'HTTP_ERROR') throw error;
      return { status: 403, headers: {}, body: { request, approved: false, denied: true } };
    }
  };
}
```

Replace the runtime setup in the [Quick Start](../../../quickstart/) with this code. Set the `library-api` base URL in the lesson's `resources.json` to the app origin. Register that array with `runtime.registry.registerResources(resources)` before mounting `view.json`. This example uses a same-origin session cookie.

```js
import { createRuntime } from '@viewstem/core';
import { createRoomExecutor } from './room-executor.mjs';

const requestExecutor = createRoomExecutor((url, signal) => {
  if (url.origin !== location.origin || url.pathname !== '/rooms') {
    throw new Error('Unexpected room endpoint');
  }
  return fetch(url, { signal, credentials: 'same-origin', redirect: 'manual' });
});
const runtime = createRuntime({ requestExecutor });
```

Check the reading room and then the staff room. The previous seats disappear and a denial appears. The Action clears its result before the Query, so server failures or malformed data also clear the last approval. The preview lets the simulated host reject unpublished paths. The browser code above blocks other paths before sending them.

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
