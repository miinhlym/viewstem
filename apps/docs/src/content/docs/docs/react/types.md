---
title: Type index
description: Find React exports and related types from Core and DOM.
---

## @viewstem/react

Import components and functions as values. Use `import type` for types.

```ts
import { ViewstemView, ViewstemSlot, reactComponent, REACT_CONNECTOR_ID } from '@viewstem/react'
import type { ReactComponentProps, ViewstemHandle } from '@viewstem/react'
```

| Name | Purpose |
| --- | --- |
| [ViewstemViewProps](../reference/) | Union of owned and borrowed display props |
| `ViewstemSourceProps`, `ViewstemAttachedProps` | Require source and view respectively |
| `ViewstemCommonProps` | Callbacks, preparation UI, connectors and ref shared by both modes |
| [ViewstemHandle](../handle/) | Waits and retries for one display |
| [`ReactComponent<C>`](../components/) | Function or class implementing contract C |
| `ReactComponentProps<C>` | `inputs`, `pending`, `emit` |
| `ViewstemSlotProps` | Slot name `name: string` |
| [RendererDiagnostic](../errors/) | Core renderer diagnostic passed to onError |
| `REACT_CONNECTOR_ID` | Built-in connector ID constant `'react'` |

## Related packages

- [@viewstem/core](../../core/) — `View`, `ViewSource`, `ViewOptions`, `ViewApplication`, `InitialReport`, `ComponentContract`, `ComponentInputs`, `ComponentBinding`, `ResourceSet`, `PublicError`
- [@viewstem/dom](../../dom/) — `ComponentConnector`, `ComponentMountContext`, `MountedComponent`
