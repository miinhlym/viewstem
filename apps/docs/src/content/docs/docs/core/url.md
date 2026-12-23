---
title: "URL adapters"
description: "Synchronize explicitly owned URL keys with State while preserving unrelated URL content."
sidebar:
  order: 14
---

Synchronize explicitly owned URL keys with State while preserving unrelated URL content.

## connectUrl(options)

Call `store.connectUrl(options)` after creating writable State handles. It returns a `UrlConnection`.

| Option | Default | Contract |
|---|---|---|
| `adapter` | Required | Implements the `UrlAdapter` methods below. |
| `bindings` | Required | Readonly array of `{ target: StateHandle, key?: string, history?: 'push' \| 'replace' }`. |
| binding `key` | `p.${target.address.name}` | Unique URL query key owned by this connection. |
| binding `history` | `'replace'` | A settlement containing any push binding requests push history. |
| `restore` | `true` | Initially read the current URL into State. |
| `limits` | Defaults below | Optional positive safe-integer overrides. |
| `onError` | No-op | `(error: PublicError) => void` for URL diagnostics. |

One store can have one active connection. A binding must reference a writable cell in that store. Targets and keys cannot repeat. Connections sharing an adapter cannot claim the same key concurrently.

Values are encoded as JSON and then URL-encoded; a string therefore keeps its JSON quotes. Sets use their supported array representation. Supported State shapes are string, number, boolean, date, time, datetime, and arrays/Sets of strings or numbers; a nullable scalar follows its schema. Objects, Maps, tuple arrays and ambiguous unions are not URL profiles. A missing key restores the baseline. Invalid input is reported through connection diagnostics; inspect the resulting State snapshot rather than assuming a URL value was accepted.

## UrlAdapter

```ts
interface UrlAdapter {
  read(): string;
  subscribe(listener: () => void): () => void;
  writeOwned(
    patch: Readonly<Record<string, string | null>>,
    context: { readonly mode: 'push' | 'replace'; readonly isCurrent: () => boolean },
  ): void | { readonly applied?: boolean } | PromiseLike<void | { readonly applied?: boolean }>;
}
```

`null` removes a query key. Apply only the supplied keys. Subscribe to external navigation and return cleanup. If writing asynchronously, check `isCurrent()` immediately before the actual URL mutation; return `{ applied: false }` when skipping an obsolete write. Returning `void` or an object without `applied: false` indicates an accepted write.

## UrlConnection

| Member | Behavior |
|---|---|
| `ready: Promise<void>` | Resolves after initial synchronization or explicit disposal during startup. Deferred startup failure rejects with a `kind: "connect"` diagnostic. |
| `isReady(): boolean` | Whether the connection is open and initialized successfully. |
| `restore(): void` | Re-read the current URL into bound State. |
| `getDiagnostics(): readonly UrlDiagnostic[]` | Returns connection errors with their phase in `kind` and the URL `key` when applicable. |
| `removeOwned(selected?): Promise<void \| { applied?: boolean }>` | Removes all or selected owned keys with replace history. Preserves pending State writes for keys outside the selection. |
| `dispose(): void` | Stop observation and release key ownership. Does not implicitly remove URL keys. |

## Subscriber feedback and URL failures

URL operations share the [Store's synchronous subscriber feedback limit](../state-store/#synchronous-subscriber-feedback). Connection preparation is checked before key claims or adapter calls. Its immediate initial restore is included in that start. Buffered navigation signals and later restore attempts need their own checks, including retries after baseline readiness or pending work completes. Only public connections buffer pre-start signals. View-owned connections ignore them.

| Refused operation | Result |
|---|---|
| `connectUrl()` preparation or terminal failure before startup returns | Throws `LIMIT_EXCEEDED` and releases partial resources. |
| Explicit `connection.restore()` start on an already ready connection | Reports `kind: 'restore'` and returns void. It preserves the connection, key ownership and pending output. |
| Manual restore before readiness, external navigation, deferred initial restore or an automatic restore retry | Closes the connection, releases observation and key ownership, invalidates pending writes and reports `kind: 'connect'`. Unsettled `ready` rejects. An already ready connection can also close. |
| Nonempty public `removeOwned()` | Resolves `{ applied: false }` and reports `kind: 'replace-cleanup'`. Makes no adapter call and preserves revisions, pending output, initial restore, ownership and `ready`. The refusal schedules no retry. |

Closed/paused `removeOwned()` calls and selections containing no owned keys keep their existing fast returns. Key removal changes URL content, so it is subject to the limit even though disposal itself is allowed.

Each connection reports the same active Store denial once per kind (`restore`, `write`, `replace-cleanup`). For example, if the adapter’s `read()` or `writeOwned()` throws that denial synchronously during repeated URL updates, you receive one `write` diagnostic and one `onError` call. Ordinary adapter failures and denials in later updates are reported separately. A later terminal `connect` report remains independent. Read these errors through `getDiagnostics()` or `onError`. The Store also records its limit once for that drain.

Committed State and synchronous adapter writes are preserved. Remove the feedback source before retrying. Closed connections do not reconnect automatically. If an adapter read lets the active Store limit error escape after a queued restore has started, the connection closes even for a manual restore. Catching the denied write and returning a valid URL lets that restore finish. A View-owned failure affects only its matching URL transition and allows later View/Query work to proceed. URL byte/item limits below are separate from subscriber feedback limits. Sharing the `LIMIT_EXCEEDED` code does not make them the same failure.

## Limits

| Field | Default | Measures |
|---|---:|---|
| `maxOwnedBytes` | 8192 | Encoded owned query content in UTF-8 bytes |
| `maxValueBytes` | 4096 | One encoded query value in UTF-8 bytes |
| `maxItems` | 1000 | Items of an array or Set |
| `maxKeys` | 128 | Number of bindings |

## mergeOwnedUrl(href, patch)

Import from `@viewstem/core`. Returns a URL string after replacing/removing exactly the patched query keys. Unrelated query segments retain their encoding; hash content is preserved. Prefer an absolute `href`; relative input is resolved against the implementation's placeholder base, not the current browser location.

```js title="merge-url.mjs"
import { mergeOwnedUrl } from '@viewstem/core';
const result = mergeOwnedUrl('https://example.test/?campaign=a%20b&filter=all#list', {
  filter: 'active',
});
console.log(result); // https://example.test/?campaign=a%20b&filter=active#list
```

See [State and URL guide](../guides/state-and-url/) and [ViewOptions URL convenience options](../runtime/#viewsource-and-viewoptions).
