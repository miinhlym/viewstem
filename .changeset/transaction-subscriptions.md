---
"@viewstem/core": minor
---

[StateStore subscriptions created inside a transaction](https://viewstem.miinhlym.workers.dev/docs/core/state-store/#subscribing-inside-a-transaction) now start only on commit, so use the State handle’s `read()` inside the transaction to see tentative values.
