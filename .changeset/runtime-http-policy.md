---
"@viewstem/core": minor
---

Use `createRuntime({ http: { authorize } })` to require explicit approval for built-in HTTP requests, including automatic Queries. TypeScript users can use `HttpRuntimeOptions` to catch a missing HTTP policy before starting the server.

Runtime options previously skipped on class getters or non-enumerable properties now take effect, including custom executors, timeouts, and concurrency limits.
