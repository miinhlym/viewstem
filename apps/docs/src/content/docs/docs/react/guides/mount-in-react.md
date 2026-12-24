---
title: Display a View in React
description: Render a built-in badge in an existing React app and configure preparation UI.
---

## 1. Install the packages

Use matching React and React DOM 19.x versions and a connected HTML container. Server rendering produces an empty target and the pending UI. View creation and requests start after client commit. Hydrating server-generated View content is unsupported.

```sh
npm install @viewstem/react @viewstem/core @viewstem/ui react@19 react-dom@19
npm install -D @types/react@19 @types/react-dom@19
```

The second command is for TypeScript apps. Omit `@viewstem/ui` if you supply all components yourself.

## 2. Display the first View

Replace `App.tsx` in a React app that supports CSS imports. In an app with Server Components, run this as a Client Component.

```tsx
import { ViewstemView } from '@viewstem/react'
import { ui } from '@viewstem/ui'

const source = {
  render: {
    id: 'greeting',
    componentRef: 'shadcn.Badge',
    inputs: { text: 'Hello, Viewstem' }
  }
}

export default function App() {
  return <main data-viewstem-ui>
    <ViewstemView source={source} resourceSets={[ui]}
      pending={<p>Loading…</p>}
      renderError={error => <p role="alert">{error.message}</p>}
      onError={({ phase, error }) => console.error(phase, error.code)} />
  </main>
}
```

## 3. Check the result

One **Hello, Viewstem** badge appears. `source` defines the node and `resourceSets` registers the implementation of `shadcn.Badge`. Register `ui` explicitly. Fast preparation may finish before you see `pending`.

Keep `source` stable as shown to preserve the display across renders. Unmounting disposes the owned View. Next, [register your own chart](../write-a-component/) or [attach a View owned by your app](../manage-view-lifecycle/).
