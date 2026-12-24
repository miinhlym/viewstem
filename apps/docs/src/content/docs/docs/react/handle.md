---
title: ViewstemHandle
description: Wait for display changes or initial Queries and retry failed charts.
---

Pass a ref created with `useRef<ViewstemHandle>(null)` through the React 19 `ref` prop. See the [existing View example](../guides/manage-view-lifecycle/).

`onReady` signals that the View is attached. On first display, both `whenRendered()` and `whenSettled(application)` wait for React to remove the `pending` content of `ViewstemView` before resolving. A Suspense fallback may still be visible.

## whenRendered

`whenRendered(): Promise<void>` waits for the current commit and observed slot placement and removal. A Suspense fallback counts as a commit.

## whenSettled

`whenSettled(application: ViewApplication): Promise<InitialReport>` waits for the first eligible Queries and render for that application. The connection retains its first successful report. Detaching cancels waits with CANCELLED.

Use `whenRendered()` to check the display now. If a theme change breaks a chart after initial success, `whenSettled` still returns the original report for that application while `whenRendered()` rejects until recovery.

Pass `view.initial` only while the initial application is current. After an update use the token returned by `setInputs`. Inspect `report.queryErrors` for individual Query errors.

## retryFailed

`retryFailed(): Promise<void>` retries failed charts with ready inputs. Input errors take priority. Restoring identical inputs requires an explicit retry. Changed values or new State or Query targets trigger recovery. Retry explicitly after correcting a theme. No candidates means success. Otherwise remaining errors across the display affect the result.

[Errors and recovery](../errors/)
