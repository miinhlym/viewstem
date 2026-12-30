# @viewstem/core

## 0.2.0

### Minor Changes

- Browser adapters can now wait for asynchronous slot changes, retry failed components without refreshing unrelated siblings, and observe View closure and individual cleanup errors. ([#60](https://github.com/miinhlym/viewstem/pull/60))

- HTTP `authorize` callbacks now receive the evaluated request method, so hosts can allow GET and deny POST at the same URL before resolving secrets. ([#28](https://github.com/miinhlym/viewstem/pull/28))

- Set `maxResponseBodyBytes` on `createHttpExecutor` to stop reading a Login or data response when its body exceeds the byte limit. Oversized responses fail with `LIMIT_EXCEEDED`. Omit the option to keep reading without a size limit. ([#36](https://github.com/miinhlym/viewstem/pull/36))

- Set `maxConcurrentQueryRequests` on a Runtime to limit how many Query requests run at once across Views and Actions. Waiting in the queue does not consume the request timeout. ([#34](https://github.com/miinhlym/viewstem/pull/34))

- `createRuntime` now honors inherited and non-enumerable options and supports `http.authorize` to require approval for every built-in HTTP request. ([#38](https://github.com/miinhlym/viewstem/pull/38))

- Set `concurrency` on `createServerExecutor` to limit active and waiting lookups across callers and handle excess requests with `QUEUE_FULL`. ([#45](https://github.com/miinhlym/viewstem/pull/45))

- Use `createServerExecutor` to authorize GET requests against server-owned Datasources and select which results each caller can see. ([#42](https://github.com/miinhlym/viewstem/pull/42))

- Use `registry.fork()` to validate and preview edits in a separate Registry that inherits your app’s current registrations. ([#71](https://github.com/miinhlym/viewstem/pull/71))

- [StateStore subscriptions created inside a transaction](https://viewstem.miinhlym.workers.dev/docs/core/state-store/#subscribing-inside-a-transaction) now start only on commit, so use the State handle’s `read()` inside the transaction to see tentative values. ([#58](https://github.com/miinhlym/viewstem/pull/58))

- Use `allowUrlCredentials` to block Secrets and Login tokens in HTTP URLs or allow selected credentials in query parameters. ([#47](https://github.com/miinhlym/viewstem/pull/47))

### Patch Changes

- StateStore now stops excessive synchronous subscriber updates and reports `LIMIT_EXCEEDED` so the initiating call can return. ([#53](https://github.com/miinhlym/viewstem/pull/53))

## 0.1.2

### Patch Changes

- Speed up View updates that add or remove components, keep Derived values current, and prevent State initialization from triggering Reactions even when Views share a Store. ([#22](https://github.com/miinhlym/viewstem/pull/22))

## 0.1.1

### Patch Changes

- Speed up View refreshes, State notifications, and Query joins. ([#10](https://github.com/miinhlym/viewstem/pull/10))
