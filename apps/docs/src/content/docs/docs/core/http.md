---
title: "HTTP executor"
description: "Execute a versioned HTTP plan with explicit transport, timeout and host authorization."
sidebar:
  order: 15
---

Execute a versioned HTTP plan with explicit transport, timeout and host authorization.

```ts
import { createHttpExecutor } from '@viewstem/core/http';
import type { HttpExecutorOptions, HttpExecutionPlan, HttpResponse, RequestExecutor } from '@viewstem/core/http';
```

Use [Runtime](../runtime/) `http.authorize` to require approval for all built-in HTTP requests, including automatic Queries.

## createHttpExecutor(options?)

Returns `(plan: HttpExecutionPlan, context?: { signal?: AbortSignal }) => Promise<HttpResponse>`. It can be supplied as a Runtime `requestExecutor`.

| HttpExecutorOptions | Type / default | Behavior |
|---|---|---|
| `transport` | `typeof fetch`, global `fetch` | Receives evaluated URL and request options. |
| `requestTimeoutMs` | Positive safe integer, 30000 | One deadline covers authorization, secret resolution, Login and the request. |
| `maxResponseBodyBytes` | Positive safe integer, unlimited by default | Caps each Login and data response body separately, in bytes. |
| `caller` | `unknown`, undefined | Trusted host identity/context passed to authorization and secret resolution. |
| `authorize` | `({ caller, destination, method }) => Awaitable<boolean>`, public requests allowed if absent | Checks the destination before secret use and again after query parameter evaluation. Secret/Login plans require this callback. |
| `resolveSecret` | `(reference, { caller, destination, signal }) => Awaitable<string>` | Resolve a named secret reference; default rejects with `EXECUTION_BLOCKED`. Keep this on a trusted server. |
| `clock` | `{ now(): number, set(callback, milliseconds): unknown, clear(token): void }` | Deadline clock; defaults to performance time and system timers. Its method names differ from Runtime's `TimerClock`. |

For each Login and data request, `authorize` receives the same validated uppercase method before secret resolution and again before sending the final URL. The executor evaluates dynamic methods before the first check. The host decides which methods to allow for each URL. The example below permits only GET at the specified URL.

Use a monotonic millisecond clock whose timers advance with `now()`. Exceptions from `now()` and `set()` use the HTTP error boundary. An exception from `clear()` leaves the settled execution result intact.

The execution context's optional signal aborts the whole operation. Custom transports/resolvers receive cancellation signals; they should stop their own work. An abort or deadline rejects with `CANCELLED` or `TIMEOUT`.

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
