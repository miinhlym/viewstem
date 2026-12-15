---
"@viewstem/core": minor
---

HTTP `authorize` callbacks now receive the evaluated request method, so hosts can allow GET and deny POST at the same URL before resolving secrets.
