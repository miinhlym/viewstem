---
title: Errors and recovery
description: Distinguish preparation and rendering failures and choose how to retry.
---

## Diagnose the display

| Symptom | Check | Next step |
| --- | --- | --- |
| Preparation error UI stays visible | Look for mixed `source` and `view` props or duplicate connector IDs. | Pass corrected settings or change `key` to restart. |
| One chart disappears but other UI remains | Inspect `phase`, `nodeId` and `error.code` in `onError`. | Correct chart errors, undeclared slots or duplicate locations. |
| The chart is visible but disabled | A pending chart can show old values while waiting for inputs. | Check required inputs and Query status. |
| A wait rejects with `CANCELLED` | Check for detachment or a newer application. | Use the current handle and latest application token. |

## Recover a chart

If a chart failed on input A and the input itself later failed, address the input error first. Restoring A preserves the original render failure. A new value or a different State or Query target triggers an automatic retry. An internal change on the same handle does not.

After a corrected theme has committed, use a button like this to retry. Pass the [ref attached to ViewstemView](../guides/manage-view-lifecycle/) as `display`.

```tsx
import type { RefObject } from 'react'
import type { ViewstemHandle } from '@viewstem/react'

export function Retry({ display }: { display: RefObject<ViewstemHandle | null> }) {
  return <button onClick={() => {
    void display.current?.retryFailed().catch(console.error)
  }}>Retry chart</button>
}
```

This does not refetch Queries. Concurrent requests share one attempt. If there were candidates, unresolved errors in other connectors can still reject the wait. See [display handles](../handle/) for result scope.
