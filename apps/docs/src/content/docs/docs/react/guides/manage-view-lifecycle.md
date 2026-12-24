---
title: Update and detach an existing View
description: Change inputs and reconnect a display while the app retains the View.
---

To keep a period selection when a tab closes, create the View outside the tab. After [installation](../mount-in-react/), place these two files in the same directory.

`source` uses a default Runtime that sends public HTTP requests through the browser’s `fetch`. To restrict Actions or HTTP destinations, create a Runtime in your app and pass the resulting View through `view`. Use `authorize` for Actions and View updates and `http.authorize` for request destinations.

## 1. Report.tsx

Register `ui` in the app Runtime. `Report` borrows `view` and replaces the complete input set with `setInputs` on a button click.

This report only changes inputs. Its policy allows View updates and denies all Actions and HTTP requests. In a real service, also check permissions on the server for every request.

```tsx
import { useRef, useState } from 'react'
import { createRuntime, type View } from '@viewstem/core'
import { ViewstemView, type ViewstemHandle } from '@viewstem/react'
import { ui } from '@viewstem/ui'

export async function createReport() {
  const runtime = createRuntime({
    authorize: ({ operation }) => operation === 'update',
    http: { authorize: () => false }
  })
  try {
    runtime.registry.registerResourceSet(ui)
    const view = await runtime.createView({
      ports: { period: { kind: 'Value', schema: { type: 'string' }, required: true } },
      render: {
        id: 'period', componentRef: 'shadcn.Badge',
        inputs: { text: { '@path': '/ports/period' } }
      }
    }, { inputs: { period: 'Today' } })
    return { view, close: () => runtime.dispose() }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

export function Report({ view }: { view: View }) {
  const display = useRef<ViewstemHandle>(null)
  const [visible, setVisible] = useState(true)
  async function changePeriod() {
    const handle = display.current
    if (!handle) return
    const application = await view.setInputs({ period: 'Last 7 days' })
    const report = await handle.whenSettled(application)
    if (report.queryErrors.length) console.error(report.queryErrors)
  }
  return <section data-viewstem-ui>
    <button disabled={!visible} onClick={() => void changePeriod().catch(console.error)}>
      Show week
    </button>
    <button onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
    {visible && <ViewstemView ref={display} view={view} />}
  </section>
}
```

## 2. mountReport.tsx

Mount once in an empty, dedicated browser element. If your app already has a React root, render `<Report view={view} />` in that tree and let the View owner handle cleanup.

```tsx
import { createRoot } from 'react-dom/client'
import { createReport, Report } from './Report.js'

export async function mountReport(target: HTMLElement) {
  const { view, close } = await createReport()
  const root = createRoot(target)
  root.render(<Report view={view} />)
  return async () => {
    root.unmount()
    await close()
  }
}
```

The import uses the output extension `.js` for `Report.tsx` so TypeScript projects using NodeNext can resolve it.

## 3. Check that the period persists

Call `const stop = await mountReport(document.getElementById('app')!)` in the browser entry point with a connected `<div id="app"></div>`.

1. When the **Today** badge appears, click **Show week**. The badge changes to **Last 7 days**.
2. Click **Hide**, then **Show**. The display detached but the View kept **Last 7 days**.
3. Call `await stop()` on shutdown. This unmounts the React root and disposes the Runtime and its owned View.

Pass the application token returned by `setInputs` to `whenSettled`. Detaching or superseding the application can reject the wait with `CANCELLED`. Use [whenRendered](../../handle/) for the current display.
