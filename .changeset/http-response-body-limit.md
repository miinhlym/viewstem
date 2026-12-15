---
"@viewstem/core": minor
---

Set `maxResponseBodyBytes` on `createHttpExecutor` to stop reading a Login or data response when its body exceeds the byte limit. Oversized responses fail with `LIMIT_EXCEEDED`. Omit the option to keep reading without a size limit.
