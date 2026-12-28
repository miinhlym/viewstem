# Viewstem conformance v2

These checks compare public JS Core behavior with reviewed expectations. The
[Dart VM experiment](runners/dart-values/bin/probe.dart) runs the same
eleven value inputs, including the leap day 2000-02-29. It has no product
Runtime or CEL implementation. The other nine JS cases are unsupported by that
probe. Existing unit and browser suites still run.

## Replay

Use Node 22 or 24 and Dart 3.13.5. From the repository root run

```sh
npm ci --ignore-scripts
npm run build
(cd conformance/runners/dart-values && dart pub get --enforce-lockfile)
npm run test:conformance
```

The shared value file retains all 109 original rows. For the original JS
and Dart comparison, follow the [historical replay instructions](../docs/verification.md#acceptance-and-historical-evidence).
Only the eleven IDs selected by the v2 manifest run on both platforms. Extend
the file directly and review expected values against the specification.
Never generate expectations from runner output or historical results.

The command checks inputs, invokes the actual Dart probe once and checks the
observations. If those pass, it runs self-tests with simulated Dart responses.
Set `CONFORMANCE_REPORT` to a fresh file path for
a JSON report. No output is written to the experiment's historical results.
CI runs this once after the existing Node 24 build. Inspect SDK installation,
dependency resolution and execution times separately. Compare cold and warm
runs against the same revision without these steps. Keep the [five-minute
CI target](../docs/verification.md#time-budget). Revisit placement if the
compatibility job reaches nine of its ten minutes. On Node 24, failures from
Dart setup through conformance execution upload the `conformance-failure`
artifact for three days. Check the failed step's log if no report is available.

## Contract and selection

[manifest.json](manifest.json) sets required runner IDs before dispatch.
Its spec strings identify repository documents and headings or decision IDs.
Review any reduced coverage or changed source expectation against those
contracts. Record unresolved questions in the issue before adding a case.
Never regenerate expectations from observed results.

[Case schema](schema/case.json) and [result schema](schema/result.json)
use JSON Schema draft 7. [contract.mjs](contract.mjs) resolves three aliases
and checks the fields and checkpoint order for each procedure. An alias
can serve many rows. Each file must have unique IDs and each selected ID
must be globally unique. Additive data retains v2. Changes to meaning,
required fields or checkpoint shape require a coordinated version bump in
the manifest, schemas and adapters. Version 2 adds the required Datasource
fields to the Query request checkpoint. Version 1 reports cannot verify the
destination and must be regenerated. The original Dart value fixture format
is unchanged. Unknown versions fail.

| Source | Input and expectation owner |
| --- | --- |
| values | [Host value fixtures](cases/values.json). Each selected accept row supplies the schema, native input recipe and expected snapshot. |
| cel | [Engine cases](../packages/core/test/cel-golden.json). C01 has empty bindings. Convert its reviewed decimal integer to a JS number only on an exact safe round trip. |
| runtime | [Runtime scenarios](cases/runtime.json). Each row holds the original DSL data and ordered checkpoints for a fixed procedure. |

Each runner receives only `{id, kind, input}` rows. For values, input is
`{op, schema, value}`. The Dart launcher converts each to
`{id, op, schema, input: value}` in the probe's cases array. It checks
for errors even on exit zero. A rejected value retains the probe's validation
category, such as `DATE_INVALID`. Malformed snapshots and internal exceptions
report `internal` without exception text or stack traces. The coordinator adds the runner
identity and version to fresh results. Example envelope

```json
{
  "contractVersion": 2,
  "runner": "js-core",
  "rows": [{
    "id": "D01/null-explicit",
    "observations": [{"step": "snapshot", "actual": {"status": "ready", "value": null}}]
  }]
}
```

[compare.mjs](compare.mjs) joins cases by ID and checks every observation
against its expected counterpart. Arrival order across cases is irrelevant.
Absent batches and missing required rows in valid batches are `not-run`.
Mismatches are `fail`. Invalid envelopes fail all assigned cases. Both statuses fail CI,
as do infrastructure errors, malformed output, duplicates and unknown rows.
Only full matches count as `pass`. Unassigned pairs are `unsupported`.
Observation mismatches include runner, case ID, step, field path, expected and actual.
Batch failures may lack a case ID or step. Reports retain the first 32
diagnostics and 32 runner errors separately. Fields over 1 KiB become marked
previews. The omittedDiagnostics and omittedErrors counts track the rest.
Every mismatch still affects its case and the exit status. If a JSON report
would exceed 1 MiB, it drops the row list first, then runner metrics only
if necessary, recording omittedRows and omittedMetrics respectively.

## Observation boundaries

- State starts missing, accepts an integer, rejects a string and preserves
  the integer. A ready null has a value field. Missing has none.
- The observed Derived must use an inline Variable with a Value port bound
  to the State being written. Its snapshot must change after the write. The cycle
  `control` checkpoint must produce a ready snapshot of 8 before changing
  one path. Only rejection during View creation counts at `apply`.
  For `derived.cycle`, `INVALID_DEFINITION` is a JS regression assertion.
  The portable guarantee is rejection of the cycle.
- CEL compilation must succeed before observing evaluation or cost failure.
- Query records the request count, method, path and the request plan's
  `datasource.kind` and `datasource.baseUrl` before releasing a controlled
  reply. Both success and failure cases declare the destination independently
  in the expected checkpoint. Neither allows a request-level base URL override.
  The runner reports one at `$.baseUrl` if present.
  The final check covers the settled snapshot
  and total count. The first failure must have no data. The runner omits
  `undefined` but preserves `null`, `false` and `0` even on errors.
  Extra requests are rejected immediately.
  A settled Query with extra requests fails at `$.count` and retains its
  observations. The clock is frozen and no live
  transport is used. Action records the invocation outcome and host call count.
- A JS case has a five-second asynchronous watchdog. A synchronous JS loop
  blocks local timers. CI bounds the whole command at two minutes. Dart gets
  60 seconds for the whole batch. Each runner has an 8 MiB result limit.

The [value contract](../docs/spec/10-value-contracts.md) governs equality.
Test-only `$fixture` inputs encode top-level Set and Map at declared schema
positions. Reject duplicates before native conversion. Output uses `$set`
and `$map`. Ignore collection insertion order, retain array order and
distinguish number keys from string keys. The shared subset accepts primitive
members, safe integers, the fractional Map key 1.5 and canonical calendar
dates. Nested tagged objects and identity-sensitive Sets are excluded.
Add membership observations in the native runner before adding object Sets.
These encodings have no meaning in the product wire format.

Before dispatch, the loader checks the original JSON numbers under `input`
and `expected` in selected rows of `values.json` and `runtime.json`. This
includes nested fields and arrays. The separate `schema` field in value
fixtures is outside this check. Equivalent forms such as `15e-1` and `1.5`
pass. A literal such as `1e-400` that rounds to zero fails with its case ID
and field path. In `state.write`, `2e0` passes but `2.0000000000000001`
fails at `input.accepted`. Product number handling is unchanged.

## Extending coverage

To add a runtime case, follow `action.invalid`. Add one row with a unique ID,
the Action and View definitions, a call with invalid input, and expected
`invoke` and `calls` observations. Add its manifest entry with source
`runtime`, kind `action`, the Action spec and required runner `js-core`.
For imported cases select an existing ID without copying its payload.
Update the reviewed coverage count in contract.test.mjs. Replay the command
and deliberately change an expectation in a test to check the reported diff.

To add a language, implement a fixed adapter in runners/, register its ID
in run.mjs and the manifest, and assign the supported cases. Keep a future
Dart Core ID separate from the experiment. Verify missing output fails
and check all assigned cases. Extend the procedure table only for a new
behavior. Do not put runner scripts in cases.

## Historical Dart CEL discrepancies

The following links point to expected and actual observations from the
historical candidate. All seven remain unresolved for that candidate.
They are excluded from current pass counts. Reconcile each against the
specification when a Dart CEL implementation is selected.

[C05](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L59),
[C08](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L96),
[C11](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L132),
[C14](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L171),
[C17](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L219),
[C21](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L270),
[C22](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/t1-values/results/dart.json#L283).
