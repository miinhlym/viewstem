---
name: viewstem
description: Build and debug consumer apps using Viewstem packages and declarative Viewstem definitions. Use for Viewstem integration, resource composition, Svelte adapters, and Viewstem-provided UI, including changes to existing Viewstem code. Not for unrelated Svelte work or developing the Viewstem library itself.
---

# Viewstem consumer apps

Requires project file access and Node.js 22 or newer. Work from the consumer app's installed packages. In a monorepo, identify the
specific app and its package manifest before resolving dependencies. Follow the
user's requested scope and response language.

## Find the applicable contract

- Read the installed package README and public declarations for the part you
  change. Package versions and exports come from the installed manifest; a
  workspace version does not prove that version has been published to npm.
- Use `@viewstem/core` for DOM-independent work, `@viewstem/svelte` for the
  Svelte adapter for app-owned components, and `@viewstem/ui` for the default browser catalog.
- If a package is missing, use the project's intended released version or a
  supplied local tarball. Do not substitute repository source imports.
- Resolve public JSON files from the target app, not from this skill's install
  directory: `@viewstem/ui/support.json` and
  `@viewstem/core/cel-support.json`. Read JSON as data; no runtime import is
  needed to inspect it. Resolve from the app's `package.json` with Node's
  `createRequire` when the current working directory differs.

## Inspect and validate local JSON

Use the bundled command in a trusted Node 22 or 24 project with ordinary
`node_modules`. Set `skill` to the folder containing this loaded SKILL.md and
`app` to the target app directory. File arguments resolve from that app.
No installation step is needed for the command. Older skill copies without
scripts can use the manual lookup above.

```sh
node "$skill/scripts/viewstem.mjs" ui --search Button --project "$app"
node "$skill/scripts/viewstem.mjs" ui shadcn.Button --event click --project "$app"
node "$skill/scripts/viewstem.mjs" ui shadcn.Button --input text --project "$app"
node "$skill/scripts/viewstem.mjs" cel size --project "$app"
node "$skill/scripts/viewstem.mjs" validate view.json --ui --project "$app"
```

Use `ui --family button` to filter IDs, an exact ID for member names and
`--slot NAME` for a slot. CEL lists installed signatures, including methods.
A miss only means the name is absent from this inventory.

Validate named resources in one batch. Pass one or more JSON files containing
an object or a nonempty array. Add `--ui` only when the app registers the default
catalog. For host components use `--contracts contracts.json` with the same
object or array convention. Supply referenced Types in the resource batch.
Reuse host-owned JSON or a current build snapshot from
`registry.exportResource('Component', id)`. Do not start the app to extract it.
If contracts are missing, report the unresolved reference and ask for context.

Read the JSON result and versions. Exit 0 means a match or static acceptance,
1 a lookup miss or invalid input, 2 a usage, installation or tool failure.
For Button text set to 12, expect `INVALID_DEFINITION` at
`/spec/render/inputs/text`. Check the schema, change it to `"Save"` and rerun.
For resources and `--contracts`, the CLI accepts JSON objects or nonempty
arrays of objects. Malformed JSON, `[]` and `[null]` yield `INVALID_INPUT` (1)
before registration, without `scope`, `contracts` or `unchecked`. Use
`source.file` to locate the input. For an array containing a non-object,
`source.index` gives the first such element's zero-based position.
Core checks the contents of objects. For example, `{}` and `{"render":{}}`
yield `INVALID_DEFINITION` (1) with `scope: "static"`.
For a definition error (1), keep the first diagnostic. A null `source` means
the origin is unknown, including collisions with built-in components.
Unknown Core errors yield `INTERNAL_ERROR` (2) without exception details.
Only a static verdict includes `scope: "static"`. Check `contracts` and
`unchecked` before drawing conclusions. Validation loads installed Core code.
It cannot confirm snapshot freshness, actual host registration, custom CEL
functions, dynamic values, HTTP, Action execution or rendering.

## Rules that change implementation choices

- Use public factories such as `createRegistry`, `createRuntime`, and
  `createRenderer`; `Registry`, `Runtime`, and `View` are types, not constructors.
- For the default catalog, import `ui` from `@viewstem/ui` and call
  `runtime.registry.registerResourceSet(ui)`. Browser bundlers such as Vite include its styles.
  Use `createRenderer({ runtime }).mount({ target, source })` with a connected DOM container.
  Use the Svelte renderer to register and render app-owned adapters.
- For an unknown JSON input, slot or event, find the component by `id` in the
  installed support file and inspect the required entries in `ports`, `slots`
  or `events`. Keep the schema and required flags when explaining a contract.
  Parse the file and select entries by name to avoid printing the full catalog.
- Check the declared event payload schema before writing an Action binding.
  Native DOM events project JSON fields directly, and value callbacks use a
  `{ value: ... }` payload. Read the supported key from `events`.
- Pass a writable State handle explicitly through a State port when an Action
  needs to write it. Value inputs and node snapshots are read-only. Bind UI
  values back to State so changes are visible on the next projection.
- Prefer declarative Query display bindings when no independent State is needed.
  If a subscriber writes State during an active View projection, its current
  callback snapshot remains unchanged; inspect a subsequent projection and the
  rendered result. Check the installed package's subscription contract when
  working with older development artifacts.
- Core initial completion can resolve with `queryErrors`. Renderer completion,
  DOM updates, and browser paint are different observations. Check the relevant
  error channel and the actual rendered result rather than treating resolution
  alone as success.
- Release resources according to ownership. `renderer.mount` owns its View;
  `renderer.attach(view, target)` and `<ViewstemView {renderer} {view} />` borrow one. In a Svelte tree, `<ViewstemView {renderer} {source} />` creates and owns a View for the component lifetime. Await `screen.ready`, `screen.whenSettled(view.initial)` or `attachment.whenSettled(view.initial)` as appropriate; await `unmount()`, `detach()`, and `renderer.dispose()` for cleanup. Dispose resources created by the app
  while preserving resources borrowed from its host.

## Verify the requested outcome

Use the app's existing checks and exercise the behavior you changed: render,
input-to-State round trip, Action result or error, and cleanup as applicable.
Distinguish failures in core from renderer failures. Report what actually ran
and any unverified boundary. Explanation-only requests do not require edits.

This is an initial development skill, not a claim that a released package range
has passed all host and behavior checks. The initial local evaluation uses
Viewstem `0.1.0` tarballs and Svelte `5.57.3`; those mutable development versions
must be identified by their artifact hashes in the evaluation record.

For installing or diagnosing skill discovery, read only the relevant host guide:
[Codex](integrations/codex.md) or [Claude Code](integrations/claude-code.md).
These guides are not prerequisites for ordinary app changes.
