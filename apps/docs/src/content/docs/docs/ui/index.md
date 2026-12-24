---
title: Viewstem UI
description: Render Viewstem JSON in the browser with the framework-independent UI package.
---

`@viewstem/ui` provides a shadcn component catalog as the `ui` ResourceSet, with Basecoat Vega styles and the Neutral palette. [`@viewstem/core`](../core/) runs the View, and [`@viewstem/dom`](../dom/) renders its components into a browser DOM container. Plain JavaScript, React, Vue, and Svelte apps can use the same DOM attachment API.

To use React components alongside built-in UI in one View, [register both sets in the React chart example](../react/guides/write-a-component/).

## Guides

- [Mount a View in the browser](guides/mount-in-browser/) to install the packages, render a button, and unmount the screen.
- [Browse the component catalog](components/) to find examples and check which inputs, slots, and events the DOM renderer supports.

## Reference

- [Browser UI API](api/) covers `mount()`, `attach()`, diagnostics, the stylesheet, and support metadata.
