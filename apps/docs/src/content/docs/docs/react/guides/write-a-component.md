---
title: Connect inputs, events and slots
description: Run an Action from a React chart and place Viewstem children in a slot.
---

[Install the React packages](../mount-in-react/) first. This example shares a single progress value between React and the View.

| Connection | Role |
| --- | --- |
| The `value` port of `Progress` | Passes an integer from View State to `inputs.value`. |
| The `finish` event | Connects a click to a `SetState` step in the View. |
| The `legend` slot | Places a built-in badge inside the chart. |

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

If the badge is missing, check that the contract, JSX slot name and View slot all use `legend`. See [slot and Context rules](../../components/) and [recovery by error](../../errors/).
