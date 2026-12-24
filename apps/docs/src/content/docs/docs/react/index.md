---
title: React adapter
description: Display Views in React 19 and connect app components to Viewstem inputs, events and slots.
---

Use `@viewstem/react` to display a View in JSX and register an existing chart or table as a View node. A built-in period filter can update a React chart, and selecting a bar can run a View Action.

## Choose an integration

| Task | API | On unmount |
| --- | --- | --- |
| Create a View for each screen | [`<ViewstemView source={source} />`](./guides/mount-in-react/) | The component disposes the View and its Runtime. |
| Display an existing View in one or more places | [`<ViewstemView view={view} />`](./guides/manage-view-lifecycle/) | Only this display detaches. The app keeps the View and State. |
| Place a React component inside a View | [`reactComponent` and `ViewstemSlot`](./guides/write-a-component/) | The display removes its portals and slot children. |

Choose one of the first two modes. Both support registered React components. [Core](../core/) runs State, Queries and Actions. [DOM](../dom/) places children. React charts render in portals in the app tree and receive the theme from a parent Provider.

## Get started

Use matching 19.x versions of React and React DOM. React 18 and earlier are unsupported. Server rendering produces an empty target and pending UI. View execution and requests start on the client.

1. [Display a View in React](./guides/mount-in-react/) to install the packages and render a badge.
2. [Connect inputs, events and slots](./guides/write-a-component/) to change progress from 70% to 100% with a button.
3. [Update and detach an existing View](./guides/manage-view-lifecycle/) to preserve the selected period across remounts.

## API reference

| Topic | What to look up |
| --- | --- |
| [ViewstemView](./reference/) | Owned and borrowed props, preparation UI and restart conditions |
| [Components and slots](./components/) | `reactComponent`, `ReactComponentProps`, `ViewstemSlot` and Context scope |
| [Display handle](./handle/) | `whenRendered`, `whenSettled`, `retryFailed` |
| [Errors and recovery](./errors/) | Preparation and chart failures, pending inputs and cancellation |
| [Type index](./types/) | Public types and their packages |

## Run the filter and theme example

Run `npm run example:react` from the repository root. The period buttons update a bar through State and Derived. Select the bar to run an Action or change the theme to update app Context.
