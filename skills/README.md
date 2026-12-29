# Viewstem 소비자용 스킬

외부 앱에서 Viewstem을 설치하고 View, 데이터 흐름, 컴포넌트를 연결하는 작업에 [`viewstem` 스킬](viewstem/SKILL.md)을 사용한다. 패키지와 스킬을 각각 설치한다. 설치 단위는 하나의 리비전으로 고정한 `skills/viewstem/` 폴더 전체다.

## 지원 및 설치

현재 검증 대상은 프로젝트 파일을 읽고 Node.js를 실행할 수 있는 Codex 환경이다. 설치 위치, 발견 확인, 업데이트와 복구 절차는 [Codex 안내](viewstem/integrations/codex.md)가 소유한다. 검증한 CLI 환경의 결과를 다른 Codex 실행 환경에 자동 적용하지 않는다. Claude Code 안내는 [미검증 참고 자료](viewstem/integrations/claude-code.md)다.

## 설계 원칙

- 사용자가 요청한 Viewstem 작업에 필요한 리소스와 호스트 계약만 찾는다. 독립적인 Svelte 작업은 스킬을 활성화하는 근거가 되지 않는다.
- 앱에 설치된 패키지의 export, 타입 및 지원 데이터를 우선한다. 예제·문서와 버전이 다르면 설치된 계약을 확인한다.
- 공통 작업 절차는 한 스킬에 둔다. 호스트별 안내는 설치·발견·실행 차이를 설명한다.
- 반복해서 작성하던 조회·검증 코드는 스킬의 `scripts/`에 포함한다. 앱 의존성이나 별도 npm 배포를 추가하지 않는다. 스킬 폴더 밖의 저장소 파일에 의존하지 않는다.

<a id="cli-checks"></a>
## 로컬 CLI 검증

Node 22·24에서 전체 패키지를 빌드한 다음 저장소 루트에서 실행한다.

```sh
node --test skills/tests/cli.test.mjs skills/tests/cli-consumer.test.mjs
```

실행 예시는 [소비자 스킬](viewstem/SKILL.md#inspect-and-validate-local-json)을 따른다.
조회는 공개 지원 목록만 읽는다. 검증은 신뢰한 앱에 설치된 Core와 그 의존성을 로드한다.
일반 Node ESM 해석을 사용하므로 상위 폴더에 설치된 패키지도 선택될 수 있다.
앱의 실제 등록을 확인한 뒤 기본 UI를 사용할 때만 `--ui`를 지정한다.
번들러 별칭, PnP, 사용자 로더는 지원 범위 밖이다. 전체 파일을 메모리에 읽으므로 대규모 입력은 별도 측정한다.

| 명령 | 결과 |
| --- | --- |
| `ui` | ID와 계열 목록. `--search`는 ID 일부를 대소문자 구분 없이, `--family`는 정확히 일치하는 계열을 찾는다. 두 조건을 함께 쓸 수 있다. |
| `ui ID` | 멤버 이름 목록. `--input`, `--event`, `--slot` 중 하나로 해당 정의를 선택한다. |
| `cel NAME` | 내장 함수와 메서드의 시그니처를 원본 분류별로 표시한다. 호스트 함수는 포함하지 않는다. |
| `validate FILE...` | 이름 있는 리소스를 한 번에 등록한다. `--contracts FILE`로 필요한 컴포넌트 계약을 추가한다. 중복을 덮어쓰지 않는다. |

표준 출력은 JSON 객체 하나다. `ok`, `command`, 확인한 `versions`와 성공 시 `result`, 실패 시 `error`를 읽는다.
정적 검증은 전달한 계약 기준으로만 판단한다. Core의 첫 오류와 제공된 위치를 보존한다.
`source`는 오류 대상이 하나의 입력으로 식별될 때 파일명과 배열 인덱스를 담고, 기본 UI와 사용자 정의의 ID가 겹치는 등 출처가 불명확하면 `null`이다.
등록 성공과 정의 오류에만 `scope`가 `static`으로 표시되고 `contracts`, `unchecked`가 포함된다.
CLI는 리소스와 `--contracts` 파일이 JSON 객체 또는 비어 있지 않은 객체 배열인지 확인한다.
JSON 문법 오류, `[]`, `[null]`은 등록 전 `INVALID_INPUT`으로 처리하므로 세 필드가 없다.
이때 `source.file`은 입력한 파일 경로다. 배열에 객체가 아닌 요소가 있으면 첫 번째 해당 위치를 0부터 세어 `source.index`에 담는다.
객체 내부는 Core가 검사한다. 예를 들어 `{}`와 `{"render":{}}`는 `INVALID_DEFINITION`과 `scope: "static"`을 반환한다.
기본 UI 계약만 원인으로 식별되면 `UNSUPPORTED_PACKAGE`의 `error.cause`에 첫 진단을 담는다.
알 수 없는 Core 오류 코드는 상세 내용을 제외하고 `INTERNAL_ERROR`로 처리한다.
`REFERENCE_NOT_FOUND`는 이 입력에서 참조가 해석되지 않았다는 뜻이다. 오타와 호스트 계약 누락을 구별하려면 앱을 확인한다.

- 종료 0은 조회 또는 등록 성공이다. 설치 버전이 서로 달라도 등록을 시도하며 런타임 호환성은 별도 검증한다.
- 종료 1은 `NO_MATCH`, `INVALID_INPUT` 또는 Core의 정의 오류다.
- 종료 2는 `USAGE`, `FILE_ERROR`, `PACKAGE_MISSING`, `UNSUPPORTED_PACKAGE`, `BROKEN_PACKAGE` 또는 `INTERNAL_ERROR`다. 실행 환경을 확인하고 다시 시도한다.

[기존 스킬 비교 기록](tests/cli-comparison.md)은 Button 수정과 CEL 단독 조회를 각각 한 번씩 비교한 결과다.

## 검증 및 공개

검사는 저장소 밖의 소비 앱과 버전이 확인된 패키지 tarball로 수행한다. 과제마다 새 앱을 준비하고 해당 과제를 구현한 뒤 검사한다. 아래는 첫 View를 검사하는 명령이다. 다른 과제에는 각각 `--scenario form`과 `--scenario native`를 사용한다.

```sh
node skills/tests/consumer.mjs prepare --project /absolute/empty-project --tarballs /absolute/tarballs
node skills/tests/consumer.mjs check --project /absolute/empty-project --scenario first-view
```

비교 실행은 외부 앱, 패키지 버전, 과제와 모델 설정을 고정한다. 기준선에서는 Viewstem 스킬이 로드되지 않았는지, 후보에서는 사용한 스킬 경로와 리비전이 맞는지 확인한다. 첫 View, 폼 입력과 실행 결과, 기본 UI 사용 여부를 실제 산출물과 검사 결과로 판정한다. 스킬 이름을 언급하지 않은 Viewstem 작업과 무관한 작업을 구분해 발견 범위도 확인한다.

공개 안내에는 실제 검증한 호스트, 정확한 패키지 조합, 변경 불가능한 스킬 리비전 및 파일 구성을 기록한다. 검증 가능한 공개 설치 리비전이 정해지기 전에는 현재 후보를 검토한 리비전에서 설치한다.

[당시 상세 설계](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/design_draft.md) · [실험 실행 계약](https://github.com/miinhlym/viewstem/blob/4cc2d048d9c1c6237e62add7057cb595116dc607/docs/designs/viewstem-skills-implementation-2026-11-05.md) · [초기 및 확장 비교 결과](tests/extended-results.json)
