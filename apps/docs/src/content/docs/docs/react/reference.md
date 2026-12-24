---
title: ViewstemView
description: Choose props, ownership and restart behavior for a React display.
---

<a id="viewstemview"></a>

## Props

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

`source` uses a default Runtime that sends public HTTP requests through the browser’s `fetch`. To restrict Actions or HTTP destinations, create a Runtime in your app and pass the resulting View through `view`. Use `authorize` for Actions and View updates and `http.authorize` for request destinations. [Configure policies in the app](../guides/manage-view-lifecycle/)

## When the display reconnects

| Change | Result |
| --- | --- |
| New `source`, `inputs` or `url` object | Recreates the owned View even if the contents match. |
| New `view` | Detaches the previous display and attaches the new View. |
| `resourceSets` or `connectors` | Reconnects when entries or order change. A new array with the same entries in order is safe. |
| Callbacks, pending UI or parent theme | Keeps the View. |

An inline object such as `<ViewstemView source={source} inputs={{ days: 7 }} />` recreates the View on each render. See [updating an existing View](../guides/manage-view-lifecycle/).

## reactComponent and ViewstemSlot

See [components and slots](../components/) for inputs, events and Context scope.

## ViewstemHandle

See [display handles](../handle/) for waits and retries and [errors and recovery](../errors/) for failure handling.
