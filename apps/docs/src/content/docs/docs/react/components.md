---
title: Components and slots
description: Register a React function or class and place Viewstem children.
---

## reactComponent

```ts
import type { ComponentType } from 'react'
import type { ComponentBinding, ComponentContract } from '@viewstem/core'
import type { ReactComponentProps } from '@viewstem/react'

declare function reactComponent<const C extends ComponentContract>(
  contract: C,
  component: ComponentType<ReactComponentProps<NoInfer<C>>>
): ComponentBinding
```

Add the binding to `components` in `defineResourceSet`. Use the contract ID for `componentRef`. See the [complete registration example](../guides/write-a-component/).

Pass a function or class to `reactComponent(contract, Chart)`. Wrap memo or lazy objects in a function. Charts receive readonly `inputs`, a `pending` flag and `emit(event, payload)` to trigger Actions. Pending charts retain previous inputs and cannot start events.

## ReactComponentProps

| Prop | Usage |
| --- | --- |
| `inputs: ComponentInputs<C>` | Read Value inputs directly. For State, read the snapshot’s `value` when `getSnapshot().status` is `'ready'`. For Query, check whether `getSnapshot()` has `data` and inspect `stale` before displaying it. |
| `pending: boolean` | The component first appears with ready inputs. Keep the previous values visible and disable actions during later waits. |
| `emit(event, payload): Promise<unknown>` | Sends a declared event to the View's `on` handler. A React click alone will not run an Action. |

## ViewstemSlot

```tsx
<ViewstemSlot name="legend" />
```

Portals receive Context from above ViewstemView. Providers inside a chart do not reach separate portals in its slots. Use one `ViewstemSlot` per declared name. Moving it may reset local child state. Targets, charts and slots use divs. Inside tables, place them in td or th cells.

Declare each slot name in the contract. Two active locations for the same name in one portal fail that chart. Removing a slot disposes its children. Outside a portal, the app's React error boundary handles slot errors.

Supported direct HTML parents for targets, chart hosts and slots include only `div`, `section`, `article`, `main`, `aside`, `header`, `footer`, `nav`, `figure`, `form`, `fieldset`, `li`, `td`, `th`.

Two displays of a View share State but can inherit different themes. A late slot within the same projection updates only its own children.
