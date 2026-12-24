# @viewstem/react

Use matching React and React DOM 19.x versions and a connected HTML container. Server rendering produces an empty target and the pending UI. View creation and requests start after client commit. Hydrating server-generated View content is unsupported.

To try the workspace version, run `npm ci` and then `npm run example:react` at the repository root. The install commands below target published npm versions.

```sh
npm install @viewstem/react @viewstem/core @viewstem/ui react@19 react-dom@19
npm install -D @types/react@19 @types/react-dom@19
```

If you already use React 19, keep React and React DOM at matching versions. The second command is for TypeScript apps. Omit `@viewstem/ui` if you supply all components yourself.

## Change View State from a React chart

Save this as `Dashboard.tsx` and render `<Dashboard />` in your app. Use a browser bundler that handles CSS imports. In an app with Server Components, run this as a Client Component.

```tsx
import { defineResourceSet, type ViewSpec } from '@viewstem/core'
import { reactComponent, ViewstemSlot, ViewstemView } from '@viewstem/react'
import { ui } from '@viewstem/ui'

const percent = { type: 'integer' } as const
const charts = defineResourceSet({
  id: 'charts', version: '1',
  components: [reactComponent({
    kind: 'Component', id: 'Progress',
    spec: {
      ports: { value: { kind: 'Value', schema: percent, required: true } },
      events: { finish: { schema: true } },
      slots: { legend: {} }
    }
  }, ({ inputs, pending, emit }) => (
    <figure>
      <meter max={100} value={inputs.value} /> {inputs.value}%
      <button disabled={pending || inputs.value === 100}
        onClick={() => void emit('finish', null)}>Finish</button>
      <ViewstemSlot name="legend" />
    </figure>
  ))]
})

const progress = { '@path': '/states/progress' }
const source: ViewSpec = {
  states: { progress: { kind: 'State', schema: percent, initial: 70 } },
  render: {
    id: 'chart', componentRef: 'Progress', inputs: { value: progress },
    on: { finish: {
      action: {
        ports: { target: { kind: 'State', schema: percent, required: true } },
        steps: [{ kind: 'SetState', target: { '@path': '/ports/target' }, value: 100 }]
      },
      inputs: { target: progress }
    } },
    slots: { legend: [
      { id: 'label', componentRef: 'shadcn.Badge', inputs: { text: 'Progress' } }
    ] }
  }
}

export function Dashboard() {
  return <main data-viewstem-ui>
    <ViewstemView source={source} resourceSets={[ui, charts]}
      pending="Loading…" renderError={error => <p role="alert">{error.message}</p>}
      onError={({ phase, error }) => console.error(phase, error.code)} />
  </main>
}
```

The chart starts at 70% with a built-in Progress badge. Click **Finish** to send `emit('finish', null)` to the View Action. The Action sets progress to 100, updating `inputs.value` and disabling the button.

Match `componentRef` to the registered contract ID. Register both sets in the same Registry. The `charts` set supplies the React chart and `ui` supplies the badge in the legend slot. Keeping the definition and sets outside the component avoids recreating the View on each render.

## Attach a View the app already owns

`source` uses a default Runtime that sends public HTTP requests through the browser’s `fetch`. To restrict Actions or HTTP destinations, create a Runtime in your app and pass the resulting View through `view`. Use `authorize` for Actions and View updates and `http.authorize` for request destinations.

If you registered the sets in your own Runtime and created a View, pass it through `view`. This separate example assumes a View whose only input is `days`. Unmounting releases the display. The app remains responsible for disposing the View.

```tsx
import { useRef } from 'react'
import type { View } from '@viewstem/core'
import { ViewstemView, type ViewstemHandle } from '@viewstem/react'

export function Report({ view }: { view: View }) {
  const display = useRef<ViewstemHandle>(null)
  async function refresh() {
    const handle = display.current
    if (!handle) return
    const application = await view.setInputs({ days: 7 })
    const report = await handle.whenSettled(application)
    console.log(report.queryErrors)
  }
  return <section>
    <button onClick={() => void refresh().catch(console.error)}>Last 7 days</button>
    <ViewstemView view={view} ref={display} />
  </section>
}
```

`setInputs` replaces the entire input set. Wait with the application token it returns. A newer application or detachment can cancel an earlier wait with `CANCELLED`.

## Run the filter and theme example

Run `npm run example:react` from the repository root. The period buttons update a bar through State and Derived. Select the bar to run an Action or change the theme to update app Context.

## ViewstemView

| Prop | When to use it |
| --- | --- |
| `source: ViewSource` | Required for an owned View. Optional settings are `inputs`, `url` and `resourceSets`. The default set list is empty. |
| `view: View` | Required for a borrowed View. Omit all creation settings. |
| `onReady(view)` | Called once per successful connection. Wait separately for chart and slot completion. |
| `pending`, `renderError(error)` | React content during preparation and on preparation failure. Both default to empty. |
| `onError(diagnostic)` | Receives `phase`, `error` and, when applicable, `nodeId` and `application`. A chart failure leaves the rest of the display in place. |
| `connectors`, `ref` | Extra connectors and a `ViewstemHandle` ref. Duplicate connector IDs, including built-in IDs, fail preparation. |

Pass `source` to create an owned View and dispose it on unmount. Replacing source, inputs or url, or changing the entries or order of resourceSets or connectors, reconnects the display. To keep State, keep settings stable and call `setInputs` on the View received through `onReady`. Alternatively pass `view` alone with common display props. Unmount only detaches this borrowed View.

When publishing a chart library, declare `@viewstem/react`, `@viewstem/core`, `react` and `react-dom` as peer dependencies and keep them external to the bundle. The library and app must share the same instances. A second adapter copy can cause `REFERENCE_NOT_FOUND` for a registered chart or leave a slot without its chart context.

Change the React `key` or configuration to retry preparation. DOM and React connectors are built in.

## reactComponent and ViewstemSlot

Pass a function or class to `reactComponent(contract, Chart)`. Wrap memo or lazy objects in a function. Charts receive readonly `inputs`, a `pending` flag and `emit(event, payload)` to trigger Actions. Pending charts retain previous inputs and cannot start events.

Portals receive Context from above ViewstemView. Providers inside a chart do not reach separate portals in its slots. Use one `ViewstemSlot` per declared name. Moving it may reset local child state. Targets, charts and slots use divs. Inside tables, place them in td or th cells.

Declare each slot name in the contract. Two active locations for the same name in one portal fail that chart. Removing a slot disposes its children. Outside a portal, the app's React error boundary handles slot errors.

If a chart throws during cleanup when a slot is removed or display settings change, the retiring display reports a `dispose` diagnostic to its own `onError`. Keep an error boundary above `ViewstemView` to handle cleanup exceptions when the entire display unmounts.

Supported direct HTML parents for targets, chart hosts and slots include only `div`, `section`, `article`, `main`, `aside`, `header`, `footer`, `nav`, `figure`, `form`, `fieldset`, `li`, `td`, `th`.

## ViewstemHandle

`onReady` signals that the View is attached. On first display, both `whenRendered()` and `whenSettled(application)` wait for React to remove the `pending` content of `ViewstemView` before resolving. A Suspense fallback may still be visible.

Call these methods on `ref.current` while connected.

- `whenRendered(): Promise<void>` waits for the current commit and observed slot placement and removal. A Suspense fallback counts as a commit.
- `whenSettled(application: ViewApplication): Promise<InitialReport>` waits for the first eligible Queries and render for that application. The connection retains its first successful report. Detaching cancels waits with CANCELLED.
- `retryFailed(): Promise<void>` retries failed charts with ready inputs. Input errors take priority. Restoring identical inputs requires an explicit retry. Changed values or new State or Query targets trigger recovery. Retry explicitly after correcting a theme. No candidates means success. Otherwise remaining errors across the display affect the result.

Use `whenRendered()` to check the display now. If a theme change breaks a chart after initial success, `whenSettled` still returns the original report for that application while `whenRendered()` rejects until recovery.
