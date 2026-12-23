---
title: "HTTP executor"
description: "Run HTTP requests in the browser or publish selected GET paths from a server-owned Datasource."
sidebar:
  order: 15
---

Run HTTP requests in the browser or publish selected GET paths from a server-owned Datasource.

```ts
import { createHttpExecutor, createServerExecutor } from '@viewstem/core/http';
import type { HttpExecutorOptions, HttpExecutionPlan, HttpResponse, RequestExecutor } from '@viewstem/core/http';
```

| Goal | API |
| --- | --- |
| Query a public API directly from the browser | `createRuntime()` |
| Require approval for every built-in HTTP request, including automatic Queries | [`createRuntime({ http: { authorize } })`](../runtime/) |
| Execute a trusted plan and return status, headers and body | [`createHttpExecutor()`](#createhttpexecutoroptions) |
| Publish server-owned paths and filters and return selected JSON | [`createServerExecutor()`](#createserverexecutoroptions) |

## createHttpExecutor(options?)

Returns `(plan: HttpExecutionPlan, context?: { signal?: AbortSignal }) => Promise<HttpResponse>`. It can be supplied as a Runtime `requestExecutor`.

| HttpExecutorOptions | Type / default | Behavior |
|---|---|---|
| `transport` | `typeof fetch`, global `fetch` | Receives evaluated URL and request options. |
| `requestTimeoutMs` | Positive safe integer, 30000 | One deadline covers authorization, secret resolution, Login and the request. |
| `maxResponseBodyBytes` | Positive safe integer, unlimited by default | Caps each Login and data response body separately, in bytes. |
| `caller` | `unknown`, undefined | Trusted host identity/context passed to authorization and secret resolution. |
| `authorize` | `({ caller, destination, method }) => Awaitable<boolean>`, public requests allowed if absent | Checks the destination before secret use and again after query parameter evaluation. Secret/Login plans require this callback. |
| `allowUrlCredentials` | Boolean or callback, default `true` | Restrict Secret and Login token references in URLs. |
| `resolveSecret` | `(reference, { caller, destination, signal }) => Awaitable<string>` | Resolve a named secret reference; default rejects with `EXECUTION_BLOCKED`. Keep this on a trusted server. |
| `clock` | `{ now(): number, set(callback, milliseconds): unknown, clear(token): void }` | Deadline clock; defaults to performance time and system timers. Its method names differ from Runtime's `TimerClock`. |

For each Login and data request, `authorize` receives the same validated uppercase method before secret resolution and again before sending the final URL. The executor evaluates dynamic methods before the first check. The host decides which methods to allow for each URL. The [health check example](#example) permits only GET at the specified URL.

Use a monotonic millisecond clock whose timers advance with `now()`. Exceptions from `now()` and `set()` use the HTTP error boundary. An exception from `clear()` leaves the settled execution result intact.

The execution context's optional signal aborts the whole operation. Custom transports/resolvers receive cancellation signals; they should stop their own work. An abort or deadline rejects with `CANCELLED` or `TIMEOUT`.

### Require HTTPS in production

Wrap your existing HTTP destination policy when creating the executor. The host still decides which callers, methods and destinations to allow. Keep the original settings in development.

```ts
import type { Awaitable } from '@viewstem/core';

export function httpsOnly<T extends { destination: string }>(
  authorize: (request: T) => Awaitable<boolean>
) {
  return (request: T) =>
    new URL(request.destination).protocol === 'https:' && authorize(request);
}
```

Use `httpsOnly(authorizeRequest)` in place of your existing destination callback `authorizeRequest`:

- For `createHttpExecutor`, set `authorize`.
- For `createRuntime`, set `http.authorize` to cover automatic Queries too.
- For `createServerExecutor`, set `http.authorize` and keep the separate top-level `authorize` for lookup permissions.

If you omitted `authorize` on the direct executor, define a host policy first. A protocol check alone could allow Login or Secret plans that were previously blocked.

The executor checks Login and data requests separately. An HTTP Login stops before any send. If Login succeeds over HTTPS and the data URL uses HTTP, only Login is sent. The blocked request fails with `EXECUTION_BLOCKED` without rewriting the URL. For automatic Queries, check `report.queryErrors`.

The callback sees the caller, method and destination. It cannot distinguish two otherwise identical requests when only one carries a Secret header. Allow HTTP exceptions only when the host controls the request definitions and can ensure they carry no credentials. Keep URL credential restrictions in place even on HTTPS.

### Restrict credentials in URLs

Set `allowUrlCredentials: false` to block requests that put Secrets or Login tokens in URLs. Header authentication such as `headers: { 'X-API-Key': { '@path': '/secrets/key' } }` still works. Omit the option or set it to `true` to keep existing behavior.

This example creates a Runtime that allows the forecast service to send `weather-key` in query parameters only on the forecast endpoint. Supply `caller` from the authenticated identity on the host. Keep your destination checks in `authorize` and your Secret access checks in `resolveSecret`.

```ts
import { createRuntime, type HttpRuntimeOptions, type Registry } from '@viewstem/core';

type ForecastHost = { registry: Registry } &
  Required<Pick<HttpRuntimeOptions['http'], 'caller' | 'authorize' | 'resolveSecret'>>;

export function createForecastRuntime({ registry, caller, authorize, resolveSecret }: ForecastHost) {
  return createRuntime({
    registry,
    http: {
      caller,
      authorize,
      resolveSecret,
      allowUrlCredentials({ caller, destination, method, source, reference }) {
        const url = new URL(destination);
        return caller === 'forecast-service' &&
          url.origin === 'https://weather.example.com' &&
          url.pathname === '/v1/forecast' && method === 'GET' &&
          source === 'secret' && reference === 'weather-key';
      }
    }
  });
}
```

Pass the Registry that already contains your View’s components as `registry` (for example, `existingRuntime.registry`). Reuse the Runtime returned by `createForecastRuntime`. Set `queries: { forecast: { query: forecastQuery } }` on your View definition to run this Query automatically when you create the View.

```ts
import type { QuerySpec } from '@viewstem/core';

const forecastQuery = {
  sources: {
    weather: {
      datasource: {
        kind: 'Http',
        baseUrl: 'https://weather.example.com',
        secrets: { key: 'weather-key' }
      },
      request: {
        method: 'GET',
        path: '/v1/forecast',
        params: { apiKey: { '@path': '/secrets/key' } }
      }
    }
  },
  transform: { input: { '@path': '/sources/weather' } }
} satisfies QuerySpec;
```

Assume the caller is `forecast-service`, the host authorizes both paths, and key lookup and the API response succeed. Change only `path` and compare the results using `const report = await view.whenSettled(view.initial)`.

| Path | Secret lookups | HTTP sends | `report.queryErrors` |
| --- | --- | --- | --- |
| `/v1/forecast` | 1 | 1 | Empty array |
| `/v1/history` | 0 | 0 | First entry has `error.code` equal to `EXECUTION_BLOCKED` |

With `secrets: { key: 'weather-key' }`, the `reference` is the lookup key `weather-key`. Login tokens have `source: 'login'` and no reference. The policy receives the destination before query parameters. Each Login or data request checks each distinct reference once and the Login token at most once. The callback may be async. Throws, rejections and results other than `true` produce `EXECUTION_BLOCKED`.

Exceptions apply only to query parameters and cover every parameter name using that credential. Shared parameters are checked even if later overridden. Both restricted modes block tokens in the base URL and path. Ordinary inputs are not scanned for secrets. Verify Login issuers and avoid granting access based solely on client-supplied names. Avoid logging the final URL seen by `authorize`, which can contain approved credentials.

### Limit response size

This example allows up to 5 MiB per response. For Login, also pass your existing `authorize` policy to the executor.

```js
import { createRuntime } from '@viewstem/core';
import { createHttpExecutor } from '@viewstem/core/http';

const runtime = createRuntime({
  requestExecutor: createHttpExecutor({ maxResponseBodyBytes: 5 * 1024 * 1024 }),
});
```

The executor counts bytes exposed by Fetch after decompression, regardless of `Content-Length`. Above the limit it stops reading, requests cancellation and fails with `LIMIT_EXCEEDED`. It returns no partial result and skips the data request if Login fails. Received chunks and parsing can use more memory than this limit.

With a limit, a custom `transport` must return an unread Fetch response. A consumed or locked body fails with `HTTP_ERROR`. Invalid limits fail at executor creation with `INVALID_DEFINITION`.

## HttpExecutionPlan

| Field | Required value |
|---|---|
| `version` | Literal `1` |
| `requestId` | Request identifier string |
| `datasource` | `DatasourceSpec` with `kind: 'Http'` |
| `request` | `HttpRequest` with method/path and optional overrides |
| `inputs` | Read-only record of all prepared Value inputs for the current Query in JSON-safe form, including applied defaults and inputs the request never reads. |

[Limit execution plan inputs](../guides/http-and-actions/#limit-inputs-sent-to-a-remote-executor)

A `RequestExecutor` receives `(plan, { signal: AbortSignal })` and may return an `HttpResponse` synchronously or asynchronously. This is the host boundary for remote execution; do not treat a client-provided plan as permission to contact any destination. Runtime converts supported native collections into the transport representation before this boundary.

## Response and request behavior

`HttpResponse` contains `status: number`, `headers: Readonly<Record<string, string>>` and `body: JsonValue`. Query source expressions read the response body, while Login token extraction can read the response envelope.

The built-in executor accepts GET, HEAD, POST, PUT, PATCH, DELETE and OPTIONS. It sends `credentials: 'omit'` and `redirect: 'manual'`. Non-2xx status, invalid JSON, unsupported response content types or invalid Login tokens reject with `HTTP_ERROR`. JSON media types are parsed as JSON, `text/*` as text; HEAD/204/205 produce `null` bodies. Header and parameter merge rules, body expressions and Login fields are described in [DSL Datasources](../../dsl/datasources/).

## Example

```js title="http-executor.mjs"
import { createHttpExecutor } from '@viewstem/core/http';
const execute = createHttpExecutor({
  authorize: ({ destination, method }) =>
    destination === 'https://example.test/health' && method === 'GET',
  transport: async () => new Response('{"ok":true}', {
    headers: { 'content-type': 'application/json' },
  }),
});
const response = await execute({
  version: 1, requestId: 'example', inputs: {},
  datasource: { kind: 'Http', baseUrl: 'https://example.test' },
  request: { method: 'GET', path: '/health' },
});
console.log(response.body); // { ok: true }
```

This example mocks transport and does not make a network request. Follow [Connect HTTP and code Actions](../guides/http-and-actions/) to connect it to a Query.

## createServerExecutor(options)

The server executor restricts URL parameters at registration. `createServerExecutor` does not support `http.allowUrlCredentials`. Omit it from shared settings even when its value is `false`. Do not rely on a creation error to detect this option.

Publish exact GET paths under private server Registry IDs. The returned function receives a lookup and a separate authenticated caller context and returns the selected JSON. Register a separate browser Datasource pointing at the host's public endpoint. Do not use this function as a Runtime `requestExecutor`.

When you create the executor, it checks literal header names and values for both Login and data requests. Invalid declarations fail with `INVALID_DEFINITION` before any secret lookup or network request. The executor checks headers supplied by expressions when they resolve.

See [the product lookup example](../guides/http-and-actions/#publish-a-product-lookup) to connect a browser Query to the server.

`execute({ datasourceRef, path, params? }, { caller, signal? })` returns a promise for the selected JSON. Paths without `ports` accept no filters. Recreate the executor when connections or policies change. To revoke access immediately, also cancel any calls in progress.

| Condition | Error code |
| --- | --- |
| Missing required policy or invalid connection at construction | `INVALID_DEFINITION` |
| Unpublished ID or path, undeclared input, missing required value or denied approval | `EXECUTION_BLOCKED` |
| No execution or waiting space left | `QUEUE_FULL` |
| Non-JSON data response, status 204 or 205, failed Login token extraction or failed selection | `HTTP_ERROR` |
| Login response, data response or selected result exceeds its own byte limit | `LIMIT_EXCEEDED` |
| Cancellation or deadline expiry | `CANCELLED` or `TIMEOUT` |

Core copies synchronous JSON results from `select` before yielding control. For an asynchronous result, Core can only copy the value once it receives it. Return a fresh result per call or share only immutable data, including nested objects and arrays.

Return dense JSON arrays from `select`. Put metadata in an object such as `{ items, total }` instead of attaching properties to the array. Core counts compact UTF-8 JSON bytes, including each occurrence of a shared value. It stops at the first detected failure. An oversized prefix yields `LIMIT_EXCEEDED` without inspecting later values. Invalid JSON, including extra array properties, yields `HTTP_ERROR` if detected first.

### Keep the caller stable during a lookup

Core keeps the `caller` reference, including while a request waits in the queue. Keep the shared executor private to the server module. Route each lookup through a function that copies only the fields it needs from the authenticated session before calling the executor. Read permissions and identity from the callback’s `caller` throughout the lookup.

This example uses a mock transport and session. Freezing the outer object alone would leave the role list shared. Copy and freeze the array of role strings too. If you include nested objects, copy and freeze each of them as well. If the operation only needs one permission, you can instead capture a boolean such as `canReadCatalog: session.roles.includes('catalog:read')` and check `caller.canReadCatalog` in `authorize`.

Before calling `lookupProducts`, verify that the authenticated session has a valid tenant ID and an array of role names. If validation or copying fails, reject the lookup at the host. Never pass the original session to the executor as a fallback.

```js title="server-executor.mjs"
import { createRegistry } from '@viewstem/core';
import { createServerExecutor } from '@viewstem/core/http';

const registry = createRegistry([{
  kind: 'Datasource', id: 'catalog',
  spec: { kind: 'Http', baseUrl: 'https://catalog.example.test' },
}]);

const execute = createServerExecutor({
  registry,
  datasources: {
    catalog: {
      '/products': {
        ports: {
          color: { kind: 'Value', required: true, schema: { type: 'string', enum: ['red', 'blue'] } },
        },
        select: (items, { caller }) => items
          .filter(item => item.tenant === caller.tenant)
          .map(({ name }) => ({ name })),
      },
    },
  },
  authorize: ({ caller }) => caller.roles.includes('catalog:read'),
  http: {
    authorize: ({ method, destination }) => method === 'GET'
      && new URL(destination).origin === 'https://catalog.example.test',
    maxResponseBodyBytes: 1048576,
    transport: async () => Response.json([
      { tenant: 'A', name: 'Keyboard', cost: 40 },
      { tenant: 'B', name: 'Monitor', cost: 90 },
    ]),
  },
  requestTimeoutMs: 5000,
});

function lookupProducts(session, color, signal) {
  const caller = Object.freeze({
    tenant: session.tenant,
    roles: Object.freeze([...session.roles]),
  });
  return execute(
    { datasourceRef: 'catalog', path: '/products', params: { color } },
    { caller, signal },
  );
}

const session = { tenant: 'A', roles: ['catalog:read'] };
const pending = lookupProducts(session, 'red');
session.tenant = 'B';
session.roles.length = 0;
console.log(JSON.stringify(await pending)); // [{"name":"Keyboard"}]
```

The first lookup still returns tenant A’s Keyboard. A new lookup with the updated session fails with `EXECUTION_BLOCKED` because tenant B has no read permission. A snapshot does not enforce later revocations. To revoke access immediately, cancel affected queued and running lookups using their abort signals. Cancellation cannot undo requests already sent upstream. As an additional safeguard, recheck permissions before returning results to prevent disclosure.

A missing Login token returns `HTTP_ERROR` and stops the data request.

Each executor snapshots the registered connections and operations. Use ASCII letters, digits, hyphens and underscores in each path segment. Only declared string parameters are accepted. Ports support a string schema, optional string enum and required flag. Defaults and type references are unsupported. Registration rejects overlap with fixed parameter names. The host must also check case folding and aliases used by the upstream API. Registration rejects unpaired UTF-16 surrogates in port enum values and in fixed parameter names and string values (including array elements) for Login and data requests.

Both operation `authorize` and destination `http.authorize` must explicitly return true. Supply `http.resolveSecret` for configured secrets. Each required `select` must release only permitted rows and fields. Set positive safe integers for `requestTimeoutMs` (preparation through waiting, approval and output validation) and `http.maxResponseBodyBytes` (applied separately to Login, data and selected JSON).

Reject duplicate keys, ambiguous paths, non-GET methods and request bodies at the host. Browser menus cannot distinguish identical HTTP calls. Never accept private definitions or plans as input. Isolate any existing privileged relays. Use `Cache-Control: private, no-store` on successes and sanitized errors.

### Limit concurrent lookups

Share one executor across callers. With `concurrency: { maxActive: 2, maxQueued: 2 }`, two calls can run and two can wait. When both limits are reached, another valid request fails with `QUEUE_FULL` before operation approval, secret lookup or transport. See [the host example](../guides/http-and-actions/#limit-concurrent-lookups) for handling private errors.

Omit the option to keep existing parallel behavior. Supply both limits together. Use a positive safe integer for `maxActive` and a nonnegative safe integer for `maxQueued`. Zero disables waiting. Invalid settings fail at construction with `INVALID_DEFINITION`.

Calls get slots in queue arrival order after input validation. Keep `caller` and its nested permissions immutable from submission through settlement. A waiting position is freed as soon as cancellation or expiry is observed. A delayed timer may leave an expired call counted until detection. Waiting two seconds on a five-second deadline leaves at most three seconds for execution.

One call holds a slot through approval, Login, data retrieval and selection. Avoid awaiting the same executor from its callbacks as this can block until timeout. Settlement releases the slot even if a transport ignores cancellation and keeps running. Replacement executors have separate limits. Enforce physical connection limits, per-user rates and service-wide capacity at the host.
