# Verifying Viewstem

The [CI workflow](../.github/workflows/ci.yml) runs on pushes to `main`, pull
requests, and manual dispatch. A newer run cancels an older run for the same PR.
Pushes are grouped by commit and manual CI runs have a separate group. Required
checks use **CI complete**. Manual dispatch reports **Manual CI complete**.
Pushes to other branches without a pull request do not run CI automatically;
use a pull request or manual dispatch to check them.

## Checks and environments

- Node 22 and 24 build Core, DOM, Svelte, React, and UI. The compatibility jobs check Core, DOM, React, and Svelte types and installed-package consumers, including the independent DOM and mixed-rendering fixtures.
- Chromium runs the Core, DOM, React, and Svelte browser tests and the UI tarball consumer tests. The UI suite covers plain JS, React, Vue and Svelte hosts, the original JSON for all 66 families, and date and table State and events.
- After the build, both Node versions run the [consumer skill checks](../skills/README.md#cli-checks) with a copied skill and installed tarballs.
- Node 24 also runs the release and deployment automation tests and [shared conformance cases](../conformance/README.md). The Dart VM probe checks selected values only. Dart Core remains a separate milestone.
- **CI complete** requires both compatibility and browser jobs to pass.

CI uses Playwright Chromium’s headless shell.

## Choose checks by change

### Assess documentation and examples

1. **At the start**, consider all four areas below for every change, even if
   the proposed diff only touches a package.
2. **During implementation**, update affected material and run the applicable
   package and site checks. Use the [website maintenance guide](../apps/docs/README.md#choose-checks-by-the-changed-boundary)
   for commands and the [lesson criteria](../apps/docs/README.md#lessons-and-playground)
   to decide whether an interactive example would help.
3. **Before completion or PR handoff**, revisit the full diff, including review
   fixes. Report what changed or why no update was needed, which checks ran,
   and any gaps. Reuse evidence only while the code, inputs, build and
   environment it covers still apply.

| Area | Decision |
|---|---|
| Internal documentation | Does the behavior still match the specification, architecture and recorded decisions? |
| Public Docs | Can readers find and use the feature from both English and Korean guides, API references and snippets? Check defaults, limits and migration advice. |
| Examples | Does an existing lesson need a correction or a new interaction? Would a separate lesson teach a distinct use case? |
| Playground | Can users still edit and run supported definitions, recover from errors and keep their drafts? |

Run the full bilingual Examples and Playground preview suite when changing
public APIs, DSL or Runtime behavior, rendering, authorization, runnable lessons
or the preview and Playground execution paths. Serve the same build the suite
inspects. For isolated changes such as wording, internal refactoring or CI
maintenance, select checks by impact. If a shared behavior changes, run the
full suite even when no website files changed.

### Select checks

| Change | Checks |
|---|---|
| Core behavior or contracts | `npm run check`; add `npm run test:browser` for browser behavior |
| Core package contents, declarations, or package README | `npm run build` then `npm run test:package` |
| DOM renderer, connectors, or CSS scoping | `npm run check:dom`. For package exports or independent consumers, build Core, DOM, Svelte, and UI and run `npm run test:dom:package`. |
| React adapter or its example | `npm run check:react` builds the five packages and tests TypeScript, server output and a mixed Chromium consumer with React 19.0 and the pinned current 19.x pair. Run `npm run example:react` for the interactive dashboard. |
| Svelte renderer or its example | `npm run check:svelte` |
| Browser UI catalog, generated contracts, styles, or fixtures | `npm run check:ui` |
| Website UI, content, navigation, or examples | Follow the [website maintenance guide](../apps/docs/README.md#choose-checks-by-the-changed-boundary) for source owners and targeted checks |
| CI configuration | `npm run test:ci`; validate workflow syntax and run the affected browser checks described above |
| Shared cases, runners or comparator | Build Core, restore the locked [Dart probe dependencies](../conformance/README.md#replay), then run `npm run test:conformance`. Review changes to required coverage and expectations against the named specifications. |
| Package metadata or license files only | Build the affected package and run its installed-package check. Use `npm run test:package` for Core, `npm run test:dom:package` for DOM (after building Core, DOM, Svelte, and UI), or `npm run test:svelte:package` for Svelte. For UI, run `npm run check:ui` and inspect `npm pack --dry-run -w @viewstem/ui`. |
| Community documentation or templates only | Check links, examples, JSON/YAML syntax where applicable, and `git diff --check` |

Tests that render Svelte or UI components consume built package exports. Rebuild
the affected packages before running a browser test directly. Report the commands
and results in your pull request, including any checks you could not run. Do not
describe a skipped check or a written scenario as a passing test.

## Contract boundaries

Use the applicable product contract when changing behavior. The Korean table
below pairs major boundaries with the outcomes to verify.

| 변경 경계 | 기준 계약 | 검증할 관찰 결과 |
|---|---|---|
| 등록·스키마·포트 | [공통 계약](VIEWSTEM-SPEC.md), [스키마 프로필](spec/03-variable-type.md) | 종류별 참조·인라인/XOR·타입·원자 등록, 값 전달과 capability 연결의 구분 |
| HTTP·인증 | [요청·인증 계약](spec/01-datasource-auth.md) | 현재 정의 기반 실행, secret 비노출·목적지 권한·취소·오류 위치. 실제 서비스 정책은 서비스에서 검증 |
| 값·날짜·CEL | [값 계약](spec/10-value-contracts.md), [JS CEL 지원 범위](core-cel.md) | missing·정규화·원본 격리·snapshot·native 정체성·명시 시간대·실제 비용 제한 |
| Query·Action | [Query](spec/02-query.md), [Action](spec/04-action.md) | 입력/세대 경합·결과 보존·무관한 실행 유지, 하위 호출/독립 호출·취소·완료 효과 비롤백 |
| Store·URL·화면 수명 | [Store·URL](spec/09-state-store-and-url.md), [화면 계약](spec/05-component-view.md) | reaction·URL 복원·commit 직전 유효성, 부분 변경과 전체 교체, 반복·제거·늦은 결과 |
| 공개 SDK·렌더러 | [호스트 계약](spec/07-host-integration.md), [공개 타입](../packages/core/src/index.d.ts) | 타입 소비자·정의 등록과 인스턴스 생성의 구분·권한·초기 완료, core projection과 렌더러 반영의 구분 |

## Time budget

The target is **at most five minutes**, with **three minutes** as a stretch goal,
for the complete required CI path including setup, build, verification and
report aggregation. GitHub runner allocation delay is tracked separately.
Also inspect total runner time: distributing identical tests twice is not a
speed improvement. Job timeouts are safety limits, not the performance target.

Compare repeated runs of the same revision, retain cold/warm cache and failure
evidence, and keep the full acceptance scope. Record actual observations and
limitations in the [optimization handoff](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/ci-optimization-2026-11-03.md)
(Korean). Do not treat local harness timings as remote CI measurements.

## Acceptance and historical evidence

The [Core acceptance mapping](core-acceptance-coverage.json) combines the
[216 Core requirements](acceptance.md) and [eight deferred chart requirements](spec/11-optional-charts.md)
with the test names recorded under `packages/core/test/`. When a contract row
or test mapping changes, run `node packages/core/scripts/build-coverage.mjs`
and review the generated diff. The coverage check rejects stale mappings
before [matching test names to executed results](../packages/core/scripts/check-coverage.mjs).
Run `npm run test:report` and
`npm run check:coverage` for the current result in
`packages/core/test/results/current.json`. Use the
[November 2 product report](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/handoff/core-verification-results.json)
as a result from its recorded revision. Separate Node/Core checks, browser
consumer checks, and the published-package website checks in the
[release procedure](releasing.md#deploy-the-site).

The [original experiments and archives](https://github.com/miinhlym/viewstem/tree/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments)
preserve the prototypes, reports and [224 historical entries](https://github.com/miinhlym/viewstem/blob/95ae7c22f6829e6acba0a1bf0ed181178fdba090/experiments/verification/coverage.json).
The audit checks source hashes, Markdown row locations and recorded results
at that revision. Current builds and checks use the product tests and
[shared conformance cases](../conformance/README.md) directly.

To reproduce the historical audit and all 109 original Dart VM value cases,
run the following from the repository root with the pinned commit available
locally. Use Node 22 or 24 and Dart 3.13.5. The subshell writes only to a
fresh copy of the historical tree. Keep its path to inspect the reports.

```sh
(
  set -e
  revision=95ae7c22f6829e6acba0a1bf0ed181178fdba090
  replay=$(mktemp -d)
  echo "$replay"
  git archive "$revision" | tar -xf - -C "$replay"
  cd "$replay"
  for area in t1-values t1-cel-patch t4-charts verification t2-url-races; do
    npm ci --prefix "experiments/$area" --ignore-scripts --no-audit --no-fund
  done
  node experiments/verification/audit-evidence.mjs
  (cd experiments/t1-dart-values && dart pub get --enforce-lockfile && dart analyze)
  node experiments/t1-dart-values/run.mjs replay-local.json
)
```

The [support policy](../SUPPORT.md#supported-behavior-and-environments) owns support commitments. The published [package manifests](README.md#use-a-released-package) and CI report identify the package versions and environments checked. Keep benchmark observations with their revisions and inputs. The CI time target above concerns the verification pipeline.
