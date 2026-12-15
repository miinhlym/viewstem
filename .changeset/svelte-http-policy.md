---
"@viewstem/svelte": minor
---

Use `createRenderer({ http: { authorize } })` to require approval for built-in HTTP requests. Runtime options previously skipped on class getters or non-enumerable properties now take effect, including Action authorization. When passing an existing Runtime, remove those creation options to avoid a configuration error.
