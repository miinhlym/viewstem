---
title: "Registry"
description: "Register and validate reusable definitions and host implementations before creating a View."
sidebar:
  order: 10
---

Register and validate reusable definitions and host implementations before creating a View.

```ts
import { createRegistry } from '@viewstem/core';
import type { Registry, AnyResource, ComponentContract, CodeActionDefinition } from '@viewstem/core';
```

## createRegistry

`createRegistry(options?) → Registry` accepts either an `AnyResource[]` or `{ resources?: AnyResource[], componentContracts?: ComponentContract[], functions?: CelFunction[] }`. Both lists default to empty. Resources are JSON declarations; custom CEL functions are trusted synchronous functions registered separately. Resource identity is the pair `(kind, id)`, so different kinds can share an ID. IDs must be nonempty strings.

<a id="authoring"></a>

## Authoring lookups

Use the same library release as the host when supplying rules, autocomplete, or contract details to an editor.

```ts
import { getAuthoringRules, getAuthoringContracts } from '@viewstem/core';

const { schema, expressionRules } = getAuthoringRules('Query');
const contracts = getAuthoringContracts(runtime.registry, {
  components: ['app.Button'],
  celFunctions: ['formatLabel'],
});
```

During schema traversal, keep the original field location and the location reached through `$ref`. Match `schemaPointer` against the locations visited at the cursor. Match `contextPointer` against the enclosing locations, starting with the nearest. In a Query's referenced HTTP source, the rule for the whole headers object is attached to the original field. The rule for an individual header value is inside the referenced definition.

```js title="authoring-schema-locations.mjs"
import { getAuthoringRules } from '@viewstem/core';

const { schema, expressionRules } = getAuthoringRules('Query');
const field = '/$defs/HttpRequest/properties/headers';
const definition = schema.$defs.HttpRequest.properties.headers.$ref.slice(1);
const context = '/$defs/ReferencedHttpSource/properties/request';
const ruleAt = schemaPointer => expressionRules.find(rule =>
  rule.schemaPointer === schemaPointer && rule.contextPointer === context);

console.log(ruleAt(field)?.pathRoots.join(', ')); // ports, auth
console.log(ruleAt(definition)); // undefined
console.log(ruleAt(definition + '/anyOf/1/additionalProperties')?.pathRoots.join(', ')); // ports, secrets, auth
```

- `getAuthoringRules(kind)` works independently of the Registry. `schema` is the same structural JSON Schema offered in the [DSL reference](../../dsl/).
- `syntax` distinguishes a template, a direct path and a CEL expression. For example, `/$defs/Transform/properties/input` provides the `ports` and `sources` path roots. Combine these roots with the names in the current declaration. An inline Query has its own ports and sources.
- HTTP rules follow the default executor. A Login request expression takes a path to a request object. For whole headers or params, suggest paths to objects whose entries fit the field. For individual values, suggest paths of the appropriate value type and the listed built-in calls. Secret paths are available in individual header or param values and in the body after destination approval. Include `auth` only where `conditionalRoots` allows it and the selected Datasource declares authentication. Login can use the shared Datasource `baseUrl` before a token exists, so its candidates use ports.
- At a Boolean condition, suggest only paths and calls with a Boolean result. Use the declared output from the host function contract. Inside a host call's arguments, use the argument rule scoped to that condition and the declared input type. For example, a string argument can use `concat` or `formatString` inside a Boolean-returning call.
- In templates, `concat` and `formatString` always refer to the string-returning built-ins, including when the host publishes a CEL function with the same name.
- Suggest array-valued paths and calls for `Join.right`, each entry in `Concat.with`, and `Repeat.items`. `Join.right` needs records containing the join keys. A property inside a row or a value inside a `Concat` or `Repeat` array can use a string expression when it fits. `Repeat.key` takes a string or finite number.
- For a whole [`inputs` mapping](../../dsl/values/#inputexpressions), suggest an object expression whose result includes every required input, contains only declared input names, and supplies values that match the receiving port schemas. For an individual value, use the contract of the receiving port being edited. Bind State and Query handles by name with direct paths.
- `getAuthoringContracts(registry, options?)` returns the specified Component IDs and host CEL names plus the public built-in CEL inventory. The host sets the lists for each recipient. A selected but absent entry has `status: 'notRegistered'`. A name outside the selection has no published contract in that response.
- Component entries describe their named ports, slots and events. Type references are resolved against that Registry. `hasDefault` reports whether the host registered a default for the port. The port default value stays with the host. Schema annotations such as `schema.default` and `schema.examples` remain visible in the response and serve as metadata. Built-in CEL entries describe each overload, including receiver types and macros. Host CEL entries provide input and output schemas as declared on registration.
- Both results include `coreVersion` and are deeply read-only, serializable snapshots. Call again to see Registry updates. A malformed input fails with `INVALID_DEFINITION` and a location. Use the existing Registry to validate completed definitions.

## Registration methods

| Method | Parameters and result | Behavior |
|---|---|---|
| `registerResourceSet(set)` | `ResourceSet`; returns this Registry | Atomically register a set and its dependency sets, definitions, and code bindings. |
| `registerResources(resources)` | Readonly `AnyResource[]`; returns this Registry | Validate and register a batch atomically, including references within that batch. Duplicate identities reject the whole batch. |
| `registerComponentContract(contract)` | `ComponentContract`; returns this Registry | Register a code-backed Component's ports, slots and events. Does not supply rendering or accept a `render` tree. |
| `registerComponentContracts(contracts)` | Readonly `ComponentContract[]`; returns this Registry | Atomic batch form; does not overwrite an existing identity. |
| `registerAction(entry)` | Code Action entry; returns this Registry | Registers inputs, output, implementation, and required host capabilities together. |
| `registerAction(definition, implementation)` | Code Action contract and `ActionHandler`; returns this Registry | Register a host function under an Action ID. See below. |
| `updateResource(definition)` | `RegisteredResource`; returns this Registry | Validate the replacement and its dependencies before committing. Code Actions keep their registered input and output contracts. Keeping a code Component binding also preserves its ports, slots, and events. |
| `replaceResource(entry)` | `ReplaceResourceInput`; returns this Registry | Pass exactly one of `{ resource }`, `{ action }`, or `{ component }` to replace an existing definition or code binding. A code Action keeps its input, output, and required host capability contracts. |

Registration rejects malformed fields, unsupported schemas and invalid references. Validation errors are public diagnostics such as `INVALID_DEFINITION`, `REFERENCE_NOT_FOUND` or `TYPE_CONTRACT_MISMATCH`; inspect `code` rather than parsing `message`. A failed update preserves the previous registry. Definitions are copied at entry: mutating the original object later has no effect.

<a id="registry-fork"></a>

## Preview edits in a separate Registry

`registry.fork(): Registry` synchronously copies the current registrations into a separate Registry. The copy includes set dependencies, code Component bindings, code Action handlers and their required capability declarations, and custom CEL functions. The registries share references to host implementations. Registration and replacement affect only the Registry receiving the call.

For a new settings screen, call `candidate.registerResourceSet(settingsDraftSet)`. A different set object with an existing set ID still conflicts. This example edits an already registered `SettingsView` with a Save button at its root. Its `saveSettings` Action requires `settingsStorage`, so the preview Runtime supplies the editor's preview-only `previewStorage`. The Save button's `click` event takes an empty object as its payload.

```js title="settings-registry-preview.mjs"
import { createRuntime } from '@viewstem/core';

const editingBase = appRegistry.fork();
const candidate = editingBase.fork();
candidate.replaceResource({ action: previewSaveSettings });

const previewRuntime = createRuntime({
  registry: candidate,
  hostCapabilities: { settingsStorage: previewStorage },
});

try {
  const inputs = { account: selectedAccount };
  const previewView = await previewRuntime.createView({ ref: 'SettingsView' }, { inputs });

  // Apply another edit and test the Save button.
  candidate.replaceResource({ resource: revisedSettingsView });
  await previewView.replace({ ref: 'SettingsView' }, { inputs });
  const saveButton = previewView.getSnapshot().roots[0];
  await previewView.emit(saveButton, 'click', {});
} finally {
  await previewRuntime.dispose();
}
```

Fork `editingBase` again to validate another draft against the same registrations. The preview starts with its own View State. This example takes the selected account from the live screen and supplies it as a required `account` input. Supply required inputs each time you call `createView()` or `replace()`. A fork copies the Action's capability requirements. Supply their values through `hostCapabilities` on the preview Runtime and configure its authorization and request execution there.

Install `previewSaveSettings` with the existing Action contract before calling `createView()`. If the preview is already open when you replace the Action, await a successful `previewView.replace({ ref: 'SettingsView' }, { inputs })` before testing the button. The open View uses its previous handler until that replacement succeeds.

When the user applies an edit, compare the starting definition with the current app definition if the editor handles concurrent edits. Apply only the approved changes to the app Registry with its regular registration or replacement methods.

## Read and export

| Method | Result | Semantics |
|---|---|---|
| `get(kind, id)` | Deeply readonly registered resource | Throws `REFERENCE_NOT_FOUND` for a missing identity. |
| `list(filter?)` | `RegisteredResource[]` copies | No filter lists all; a kind string selects that kind; a partial `{ kind, id, name }` matches fields; a predicate receives the readonly resource. |
| `exportResource(kind, id)` | Detached resource declaration | Suitable for editing or serialization. Does not include host implementation functions or live State. |
| `isCode(kind, id)` | `boolean` | Whether the identity was registered as a code Component or Action. |

<a id="resource-sets"></a>

## ResourceSet and ComponentBinding

Create a `ResourceSet` with `defineResourceSet({ id, version, dependencies?, resources?, actions?, components? })` from `@viewstem/core`. A dependency is an already imported set. Registering the same set object again reuses the registration. A different set object with the same set ID is a conflict, even when its version string matches.

Each `components` entry is a `ComponentBinding` with a `contract`, a `connectorId`, and an `implementation`. The ID selects a [connector](../../dom/#componentconnector) that can mount that implementation.

An existing View keeps its current resource configuration. To add a registered set to that View, use [`applyResourceSets()`](../view/#applyresourcesets). To adopt replacements in the current Registry, create a new View or use [`replace()`](../view/#replace).

An independent set package should declare `@viewstem/core` as a peer dependency and externalize it when bundling so its sets use the app's Core module instance. Use `replaceResource({ component })` to change a code Component's contract and binding together, or to add a binding to a previously registered contract.

## Code Actions

Declare the contract and the first implementation in `greet.ts`.

```ts
import { defineCodeAction } from '@viewstem/core';

export const greet = defineCodeAction({
  definition: {
    kind: 'Action', id: 'greet',
    spec: {
      ports: { name: { kind: 'Value', schema: { type: 'string' }, required: true } },
      output: { schema: { type: 'string' } },
    },
  },
});
export const greetAction = greet.implement(({ inputs }) => `Hello, ${inputs.name}`);
```

Register the exported entry from the file that assembles your set.

```ts
import { createRegistry, defineResourceSet } from '@viewstem/core';
import { greetAction } from './greet.js';

const registry = createRegistry();
registry.registerResourceSet(defineResourceSet({
  id: 'greetings', version: '1', actions: [greetAction],
}));
```

TypeScript infers inputs from literal port declarations and the output from its schema. Declare `required: true` for inputs the handler expects on every call. Optional ports, including ports with a `default`, can be absent from `inputs`. The default applies only when the caller omits the key. A binding with a missing value leaves an optional input absent.

Use `defineCodeAction<Inputs, Output>({ definition, requires? })` for explicit types such as a referenced `Type` or a Query result. Each required input must have a matching port with `required: true`. Match explicit types to the registered schemas that the runtime uses for validation. When registering a handler directly, use `registerAction<Inputs, Output>(definition, implementation)`. Put dynamic keys inside a Value port.

| Public type | Contract |
|---|---|
| `CodeActionEntry<D>` | Combines a `definition`, an `implementation`, and optional host capability names in `requires`. |
| `CodeActionContract<D, I, O>` | Returned by `defineCodeAction()`. |
| `ImplementedCodeAction<D, I, O>` | The entry returned by the contract’s `.implement(handler)` for registration or replacement. |
| `CodeActionDefinition<I, O = void>` | Resource envelope with `kind: 'Action'` and `CodeActionSpec<I, O>`. |
| `CodeActionSpec<I, O>` | A port map is required when `I` has required properties. Each of those ports must set `required: true`. Non-void output requires `schema` or `typeRef`. |
| `ActionHandler<I, O = void>` | Receives `ActionContext<I>`; returns `O` or `Promise<O>`, or `void`/`Promise<void>` for a void contract. |
| `ActionContext<I>` | Readonly `inputs`, cancellation `signal: AbortSignal`, `invokeAction(request): Promise<unknown>`, and host `capabilities` declared by the binding. |
| `ChildActionRequest` | Exactly one of `actionRef` and inline `action`, optional native `inputs`. Does not accept `owner` or `id`; inherits the parent's lifetime and recursion context. |

State and Query ports receive issued handles. A pure value input is isolated and deeply readonly. Child calls still pass permission checks. Return values are schema-checked; ending or cancelling the parent cancels unfinished child calls. Already completed effects are not rolled back.

For a complete runnable example, see [Connect HTTP and code Actions](../guides/http-and-actions/). Resource envelopes and declarative Actions are described in [DSL resources](../../dsl/resources/) and [DSL Actions](../../dsl/actions/).

To register a standalone Action, pass the same entry to `registry.registerAction(greetAction)`. The two-argument overload is available for functions with no required host capabilities.

### Updating a code Action

You can update the display name while keeping the Action ID. `updateResource()` validates the candidate and its dependents first. If validation passes, changes to the ports, their order or defaults, or the resolved input or output schemas fail with `TYPE_CONTRACT_MISMATCH`. This also applies when updating a `Type` used by a code Action. For that error, check `error.resource` for the affected Action and `error.location` for the path to the changed field.

Import the same contract and call `.implement()` with the new handler to carry over the input, output, and required host capabilities.

```ts
import { greet } from './greet.js';

registry.replaceResource({
  action: greet.implement(({ inputs }) => `Welcome, ${inputs.name}`),
});
```

Running invocations keep their original implementation. New Views and new Runtime-level invocations can use the replacement, and an open View adopts it after `view.replace()`.

To change the contract, register a new Action ID with its handler. If a shared Type needs a different schema, register it under a new Type ID first. Update the call inputs and `actionRef`, then create a new View or apply the configuration with `view.replace()`.
