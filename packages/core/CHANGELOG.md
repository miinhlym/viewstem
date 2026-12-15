# @viewstem/core

## 0.2.0

### Minor Changes

- HTTP `authorize` callbacks now receive the evaluated request method, so hosts can allow GET and deny POST at the same URL before resolving secrets. ([#28](https://github.com/miinhlym/viewstem/pull/28))

- Set `maxResponseBodyBytes` on `createHttpExecutor` to stop reading a Login or data response when its body exceeds the byte limit. Oversized responses fail with `LIMIT_EXCEEDED`. Omit the option to keep reading without a size limit. ([#36](https://github.com/miinhlym/viewstem/pull/36))

- Set `maxConcurrentQueryRequests` on a Runtime to limit how many Query requests run at once across Views and Actions. Waiting in the queue does not consume the request timeout. ([#34](https://github.com/miinhlym/viewstem/pull/34))

- `createRuntime` now honors inherited and non-enumerable options and supports `http.authorize` to require approval for every built-in HTTP request. ([#38](https://github.com/miinhlym/viewstem/pull/38))

## 0.1.2

### Patch Changes

- Speed up View updates that add or remove components, keep Derived values current, and prevent State initialization from triggering Reactions even when Views share a Store. ([#22](https://github.com/miinhlym/viewstem/pull/22))

## 0.1.1

### Patch Changes

- Speed up View refreshes, State notifications, and Query joins. ([#10](https://github.com/miinhlym/viewstem/pull/10))
