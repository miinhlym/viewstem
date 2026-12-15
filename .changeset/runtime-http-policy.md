---
"@viewstem/core": minor
---

Use `createRuntime({ http: { authorize } })` to require explicit approval for built-in HTTP requests, including automatic Queries. TypeScript users can use `HttpRuntimeOptions` to catch a missing HTTP policy before starting the server.
