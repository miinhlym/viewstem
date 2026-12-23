---
title: "StateStore"
description: "Own typed State outside a View and coordinate changes atomically."
sidebar:
  order: 13
---

Own typed State outside a View and coordinate changes atomically.

```ts
import { createStateStore } from '@viewstem/core';
import type { StateStore, StateScope, StateHandle, ValueSnapshot, StoreObservation, Clock } from '@viewstem/core';
```

## createStateStore()

Returns a `StateStore` with no scopes. A host-created store can be injected into `createRuntime({ registry, stateStore })`; the host owns its disposal.

## Store methods

| Method | Arguments / result | Contract |
|---|---|---|
| `createScope()` | Returns `StateScope` | Creates an independent namespace and lifetime. |
| `transaction(run)` | Synchronous callback; returns its result | Atomic values, structure and scope lifetimes. A thrown exception rolls back. Returning a Promise/thenable is invalid. |
| `writeBatch(changes)` | Readonly `[StateHandle, unknown][]`; returns void | Validates every target and value before committing. Duplicate targets reject the batch. |
| `subscribe(selector, listener)` | `null`, one `StateAddress`, or address array; returns unsubscribe | Delivers the first observation immediately outside a transaction or at commit inside one. `null` observes all State. |
| `registerReaction(owner, reaction)` | Issued `StateScope`; `{ watch: StateHandle[], target: StateHandle, value: unknown }`; returns unregister | Sets a fixed value when watched values change. Watch list must be nonempty; duplicate target reactions and cycles are rejected. |
| `connectUrl(options)` | Returns `UrlConnection` | One active connection per store; see [URL](../url/). |
| `getDiagnostics()` | `readonly PublicError[]` | Collects Store observer and cleanup errors. Read URL errors through `connection.getDiagnostics()`. |
| `dispose()` | Returns void | Ends URL wiring, all scopes, clock subscriptions and observers. |

Reactions are part of the same change settlement. If the caller explicitly writes a reaction's target in that batch, the explicit write wins for that settlement. Listener-triggered writes are queued rather than changing the observation currently being delivered. Listener exceptions are recorded as diagnostics.

## Subscribing inside a transaction

A subscription created in `store.transaction()` starts when the outermost transaction commits. For example, change 0 to 1, subscribe, then restore 0. The new subscriber receives 0 once. Existing subscribers receive nothing because the final value is unchanged. When values change, existing subscribers receive their updates first. New subscribers then receive the committed snapshot with `changes: []` in registration order.

A transaction started by a subscriber returns before its turn in the queue. Even a subscription alone waits for earlier writes. Rolling back, unsubscribing or disposing the Store before the first delivery prevents that subscription from starting.

If you relied on the first callback to see a tentative value, call the State handle’s `read()` inside the transaction body. Put writes that must roll back together in that body too. Writes from the first callback run separately after commit.

## Synchronous subscriber feedback

For subscriber wiring, choose a single writer for each State and keep writes one-way. For example, the host writes `source` and only this subscriber writes `doubled`.

```js
import { createStateStore } from '@viewstem/core';

const store = createStateStore();
const scope = store.createScope();
const source = scope.registerState('source', { schema: { type: 'number' }, initial: 0 });
const doubled = scope.registerState('doubled', { schema: { type: 'number' }, initial: 0 });
const key = JSON.stringify([source.address.scopeId, source.address.name]);
const stop = store.subscribe(source.address, observation => {
  if (!observation.changes.length) return;
  const snapshot = observation.states[key];
  if (snapshot?.status === 'ready') doubled.write(snapshot.value * 2);
});
source.write(3);
console.log(doubled.read()); // 6
stop();
store.dispose();
```

The Store processes writes from subscribers before the original call returns. A listener that writes back to its own input can keep the caller waiting indefinitely. Two fixed limits stop that feedback.

- **512 rounds.** The original change is round 0. All writes its listeners queue form round 1. Writes queued while processing round 1 form round 2, and so on.
- **10,000 follow-up operations.** Counting starts with operations for round 2. One batch or outer transaction counts once, including replay. Independent calls count separately, including Scope and Reaction creation, Clock setup and URL operations. Failed attempts, unchanged writes and read-only transactions still count. The number of listeners and values does not.

A `write()` or `reset()` through nested State ports counts once, even if port validation fails. A cancelled Action handle that rejects the call before it reaches the first port throws `CANCELLED` without using a start.

While the queue drains, independent writes from URL adapter reads or error handlers count even when they run immediately. A transaction started by a replay callback counts once with all its nested writes. Updating a View to reflect a committed change costs no extra start. A new write from a View listener counts separately.

When a listener exceeds either limit, the Store refuses further mutations in that chain. Direct Store calls throw `LIMIT_EXCEEDED` inside the listener. Other listeners still run and accepted work finishes in FIFO order. Reads, subscriptions and disposal remain available. Changes initiated by cleanup face the same limits. During transaction rollback, a Clock stop callback cannot start new mutations on that Store. Such calls throw the current limit error if one exists, or `CANCELLED` otherwise. See [URL failure handling](../url/#subscriber-feedback-and-url-failures).

Check `store.getDiagnostics()` for one limit error per chain, even if a listener caught it. Parse its `location` as JSON. The `reason` is `rounds` or `work` (rounds take precedence), `round` is the attempted round, and optional `state` gives the first observed address or, when no address was observed, a single target known before the operation starts. The address has the form `{ scopeId, name }`. No State values are included.

Counters reset after the queue drains. Subscriptions and diagnostics remain. Remove the feedback source before retrying. A long but finite chain can also reach a limit. These checks cover synchronous writes in one Store. They do not bound the first round's size, elapsed time, asynchronous loops, cross-Store loops or recursion inside host code. Registered pure functions must remain free of side effects even when the runtime reads their return values. See [Share State and synchronize a URL](../guides/state-and-url/) for host wiring.

## StateScope

`scopeId` identifies the namespace. All names below are relative to that scope.

| Method | Contract |
|---|---|
| `registerState<T>(name, { schema, initial? })` | Creates a `StateHandle<T>`. Duplicate names reject. A host declaration accepts only inline `schema` and optional native `initial`; no `typeRef`, Derived or expression evaluation. |
| `replaceState<T>(name, declaration)` | Replaces an existing cell; requires the name to exist. Gives a new generation and invalidates the old handle. |
| `getState(name)` | Returns the existing `StateHandle<unknown>` or throws `REFERENCE_NOT_FOUND`. |
| `removeState(name)` | Removes the cell and affected reactions. |
| `connectClock(target, clock)` | Writes `clock.now()` immediately, subscribes to future epoch-millisecond values, returns unsubscribe. Values must be safe integers accepted by the target schema. |
| `dispose()` | Ends this scope, its cells, owned reactions and clock subscriptions; repeated calls are safe. |

`Clock` supplies `now(): number` and `subscribe(listener: (epochMilliseconds: number) => void): () => void`. It is an explicit application time input. Query timers instead use [TimerClock](../runtime/).

## StateHandle

| Member | Contract |
|---|---|
| `address` | Readonly `{ scopeId: string, name: string }` (`StateAddress`). |
| `generation` | Number identifying this cell incarnation. |
| `read()` | Readonly current value; `undefined` for missing, throws for pending/error. |
| `getSnapshot()` | Discriminated `ValueSnapshot<T>`; inspect this when values may not be ready. |
| `write(value)` | Schema-validated native value. `undefined` and writing a Derived cell are invalid. |
| `reset()` | Restore the initial baseline, including missing if no initial was supplied. It does not write `undefined`. |

`ValueSnapshot<T>` is `{ status: 'missing' }`, `{ status: 'pending' }`, `{ status: 'ready', value: DeepReadonly<T> }` or `{ status: 'error', error: PublicError }`. Native values are isolated and snapshots are readonly, including Set/Map contents. Removed/replaced/disposed handles cannot be reused; obtain the current handle after structural replacement.

## StoreObservation

`states` maps serialized address keys to value snapshots. `values` includes the ready values under those keys. Each key is `JSON.stringify([scopeId, name])`, not a bare State name. `changes` contains `{ kind: 'added' | 'updated' | 'removed' | 'replaced', target: StateAddress, generation: number }` entries. The first subscription delivery has an empty change list. A removal appears in `changes` even though its value is no longer present.

Follow [Share State and synchronize a URL](../guides/state-and-url/) for an executable example. Resource-level State and Derived declarations are in [DSL State and ports](../../dsl/state-and-ports/).
