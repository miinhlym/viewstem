---
"@viewstem/core": patch
---

StateStore now stops excessive synchronous subscriber updates and reports `LIMIT_EXCEEDED` so the initiating call can return.
